// Bringing a picture in from a web address.
//
// An assistant's tool receives text, not the file a client dropped into the
// chat, so a new picture arrives as an address. Fetching an address a stranger
// chose is dangerous for a server: the address may point back into the server's
// own network. So:
//   - https only, on the standard port;
//   - the host is looked up once, every address it has must be a public one,
//     and the connection goes to exactly the address that was checked;
//   - a redirect is followed by hand, a few times at most, through the same checks;
//   - the answer is read up to a size limit, within a time limit;
//   - the bytes must be a JPEG, PNG, WebP or GIF by their own first bytes (the
//     name and the stated type are ignored), with a readable width and height.
//     SVG is refused: it is a document that can carry script.
// An operator may name whole origins that skip the address checks, for a test
// host on the same machine. Nothing a client or an assistant sends can add one.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import { imageSize } from 'image-size';
import { InputError } from './text.js';

export const LIMITS = { bytes: 8 * 1024 * 1024, ms: 15000, redirects: 3, minWidth: 200, maxSide: 8000 };

function v4Public(a) {
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [x, y] = p;
  if (x === 0 || x === 10 || x === 127 || x >= 224) return false;        // this network, private, loopback, multicast and reserved
  if (x === 100 && y >= 64 && y <= 127) return false;                    // shared address space
  if (x === 169 && y === 254) return false;                              // link-local, cloud metadata
  if (x === 172 && y >= 16 && y <= 31) return false;                     // private
  if (x === 192 && (y === 168 || (y === 0 && (p[2] === 0 || p[2] === 2)))) return false; // private, protocol assignments, documentation
  if (x === 198 && (y === 18 || y === 19 || (y === 51 && p[2] === 100))) return false;   // benchmarking, documentation
  if (x === 203 && y === 0 && p[2] === 113) return false;                // documentation
  return true;
}

export function isPublicAddress(address) {
  if (net.isIPv4(address)) return v4Public(address);
  if (!net.isIPv6(address)) return false;
  const a = address.toLowerCase().split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a) || /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return v4Public(mapped[1]);
  if (a === '::' || a === '::1') return false;
  if (/^::ffff:/.test(a) || /^64:ff9b:/.test(a)) return false;           // a mapped address in a form not read above
  const first = parseInt(a.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return false;                         // unique local
  if ((first & 0xffc0) === 0xfe80) return false;                         // link-local
  if ((first & 0xff00) === 0xff00) return false;                         // multicast
  if (first === 0x2001 && /^2001:(0?db8|0{1,4}):/.test(a)) return false; // documentation, Teredo
  if (first === 0) return false;
  return true;
}

// What the bytes are, by the bytes.
export function sniffImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', type: 'image/jpeg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: '.png', type: 'image/png' };
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { ext: '.webp', type: 'image/webp' };
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return { ext: '.gif', type: 'image/gif' };
  return null;
}

// Checks bytes that claim to be a picture; returns { ext, type, width, height }.
export function inspectImage(buf) {
  const kind = sniffImage(buf);
  if (!kind) throw new InputError('That address did not return a photo this site can use. It must be a JPEG, PNG, WebP or GIF file (not a web page that shows the photo, and not an SVG).');
  let size;
  try { size = imageSize(buf); } catch { throw new InputError('That file looks like a picture but its size cannot be read; it may be damaged.'); }
  const width = Math.round(size.width || 0), height = Math.round(size.height || 0);
  if (!width || !height) throw new InputError('That picture does not state its width and height.');
  if (width > LIMITS.maxSide || height > LIMITS.maxSide) throw new InputError(`That picture is ${width} by ${height} pixels; the most this site takes is ${LIMITS.maxSide} on a side. Send a smaller copy.`);
  if (width < LIMITS.minWidth) throw new InputError(`That picture is only ${width} pixels wide; it would look blurred on a page. It needs at least ${LIMITS.minWidth}.`);
  return { ...kind, width, height };
}

async function vet(url, allowOrigins) {
  if (allowOrigins.includes(url.origin)) return { skip: true };
  if (url.protocol !== 'https:') throw new InputError('The address must start with https://.');
  if (url.port && url.port !== '443') throw new InputError('The address must be a normal web address, without a port number.');
  if (url.username || url.password) throw new InputError('The address cannot carry a user name or password.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (net.isIP(host)) addresses = [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  else {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)) throw new InputError('That is not a public web address.');
    try { addresses = await dns.lookup(host, { all: true }); } catch { throw new InputError(`The host ${host} could not be found.`); }
  }
  if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) throw new InputError('That address is not on the public web, so it is not fetched.');
  return { address: addresses[0].address, family: addresses[0].family };
}

function getOnce(url, pin, deadline, { maxBytes, accept }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const options = { method: 'GET', headers: { accept, 'user-agent': 'site-fetch' }, timeout: Math.max(1, deadline - Date.now()) };
    // Connect to the address that was checked, whatever the name says a moment later.
    // The answer is given a turn later, as a real lookup gives it. Given in the
    // same turn, a connection that fails at once (no route to the address)
    // reports its error before the request listens for one, and an error with
    // no listener ends the whole process.
    if (pin.address) {
      options.lookup = (_host, opts, cb) => {
        const done = typeof opts === 'function' ? opts : cb;
        const all = typeof opts === 'object' && opts !== null && opts.all;
        setImmediate(done, null, all ? [{ address: pin.address, family: pin.family }] : pin.address, pin.family);
      };
    }
    const tooBig = () => new InputError(`That address returned more than ${Math.round(maxBytes / 1024)} KB, which is over the limit.`);
    const req = lib.request(url, options, (res) => {
      const { statusCode: status, headers } = res;
      if (status >= 300 && status < 400 && headers.location) { res.resume(); return resolve({ redirect: headers.location }); }
      if (status !== 200) { res.resume(); return reject(new InputError(`That address answered with status ${status}.`)); }
      if (Number(headers['content-length']) > maxBytes) { req.destroy(); return reject(tooBig()); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > maxBytes) { req.destroy(); reject(tooBig()); } else chunks.push(c); });
      res.on('end', () => resolve({ body: Buffer.concat(chunks), headers }));
      res.on('error', () => reject(new InputError('The answer could not be read to its end.')));
    });
    req.on('timeout', () => { req.destroy(); reject(new InputError('That address took too long to answer.')); });
    req.on('error', (e) => reject(e instanceof InputError ? e : new InputError('That address could not be reached.')));
    req.end();
  });
}

// Fetches one address through the checks above. Returns { body, url, headers }.
// Used for pictures here and for a client's published identity in sign-in.
export async function guardedFetch(address, { allowOrigins = [], maxBytes = LIMITS.bytes, ms = LIMITS.ms, redirects = LIMITS.redirects, accept = '*/*' } = {}) {
  let url;
  try { url = new URL(String(address).trim()); } catch { throw new InputError('That is not a web address. One looks like https://example.com/photo.jpg.'); }
  const deadline = Date.now() + ms;
  for (let hop = 0; hop <= redirects; hop++) {
    const pin = await vet(url, allowOrigins);
    const r = await getOnce(url, pin, deadline, { maxBytes, accept });
    if (r.body) return { body: r.body, url: url.href, headers: r.headers };
    try { url = new URL(r.redirect, url); } catch { throw new InputError('That address forwards to somewhere unreadable.'); }
  }
  throw new InputError('That address forwards too many times.');
}

// Fetches a picture. Returns { bytes, ext, type, width, height, url }.
export async function fetchImage(address, { allowOrigins = [] } = {}) {
  const r = await guardedFetch(address, { allowOrigins, accept: 'image/*' });
  return { bytes: r.body, ...inspectImage(r.body), url: r.url };
}
