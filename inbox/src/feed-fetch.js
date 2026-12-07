// An expert's feed, fetched with every bound a stranger's server needs:
//
//   - https only, to a named host on the usual port: no address written as
//     numbers, no name that only a private network knows (localhost, .local,
//     .internal and the like), no user or password in the address;
//   - the feed's own host only: a redirect is followed (at most MOST_REDIRECTS)
//     only to the same host, and refused to any other;
//   - where a resolve hook is given (on this machine: feed-resolve.js), a host
//     whose name leads to a private, loopback or link-local address is refused;
//   - at most FEED_MAX_BYTES read, whatever the server says of its length, and
//     the whole fetch, the body's last byte included, within FEED_SECONDS.
//
// It needs only fetch, AbortController and TextDecoder, so it runs in a
// Worker as on this machine. In a Worker there is no resolver to ask: the
// pickup there leans on the address rules above, and on a Worker's fetch not
// reaching a private network, which rests on memory of Cloudflare's pages
// (out of reach when this was written).

export const FEED_MAX_BYTES = 2 * 1024 * 1024;
export const FEED_SECONDS = 15;
export const MOST_REDIRECTS = 3;

export class FeedFetchError extends Error {}

const PRIVATE_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa|localdomain|test|invalid|onion)$/i;

// Why this address may not be a feed's, or null if it may.
export function feedAddressProblem(address) {
  const a = String(address ?? '').trim();
  if (!a) return 'no address was given';
  if (a.length > 2000) return 'the address is longer than 2,000 characters';
  if (/[\s\\<>"'`\u0000-\u001f\u007f]/.test(a)) return 'the address holds a space or a character an address does not';
  let u;
  try { u = new URL(a); } catch { return 'it is not a web address'; }
  if (u.protocol !== 'https:') return 'a feed is fetched over https only';
  if (u.username || u.password) return 'the address holds a user name or password';
  if (u.port && u.port !== '443') return 'a feed is fetched on the usual https port only';
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return 'the address names its host by number; a feed is fetched from a named host';
  if (!host.includes('.') || host.endsWith('.')) return 'the host is not a public name';
  if (PRIVATE_NAMES.test(host)) return 'the host is a name of a private network';
  return null;
}

// Is this IP address one no feed should be fetched from: private, loopback,
// link-local, shared, unspecified, multicast or reserved?
export function privateAddress(ip) {
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s) || /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return privateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (!s.includes(':')) return true; // not an address this knows: refused
  return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s) || /^64:ff9b:/.test(s) || /^2001:db8:/.test(s) || /^::(\d|$)/.test(s);
}

// A promise that loses to the deadline.
function within(promise, deadline, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new FeedFetchError(`the feed's server took longer than ${FEED_SECONDS} seconds ${what}`)), Math.max(0, deadline - Date.now())); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function charsetOf(contentType, head) {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType || '')?.[1];
  if (fromHeader) return fromHeader;
  const fromXml = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1];
  return fromXml || 'utf-8';
}

function decode(bytes, contentType) {
  // A byte-order mark says the encoding before anything else does.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const head = String.fromCharCode(...bytes.subarray(0, 200));
  const label = charsetOf(contentType, head);
  try { return new TextDecoder(label).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

async function boundedRead(response, { maxBytes, deadline }) {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await within(reader.read(), deadline, 'to send the feed');
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new FeedFetchError(`the feed is larger than ${maxBytes} bytes`);
      parts.push(value);
    }
  } catch (e) {
    try { await reader.cancel(); } catch { /* gone already */ }
    throw e;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

// Fetches a feed. Returns { status: 'ok', text, etag, lastModified, url }, or
// { status: 'unchanged' } when the server says it has not changed since the
// etag or date given. Throws FeedFetchError with the reason in words.
export async function fetchFeed(address, { fetch = globalThis.fetch, resolve = null, etag = null, lastModified = null, maxBytes = FEED_MAX_BYTES, seconds = FEED_SECONDS } = {}) {
  const problem = feedAddressProblem(address);
  if (problem) throw new FeedFetchError(problem);
  const first = new URL(address);
  first.hash = '';
  const deadline = Date.now() + seconds * 1000;
  const control = new AbortController();
  const stop = setTimeout(() => control.abort(), seconds * 1000 + 50);
  try {
    let url = first;
    for (let hop = 0; ; hop++) {
      if (resolve) {
        let addresses;
        try { addresses = await within(Promise.resolve(resolve(url.hostname)), deadline, 'to be found'); } catch (e) {
          throw e instanceof FeedFetchError ? e : new FeedFetchError(`the feed's host could not be found (${String(e?.message || e).slice(0, 100)})`);
        }
        if (!addresses?.length) throw new FeedFetchError('the feed\'s host could not be found');
        if (addresses.some(privateAddress)) throw new FeedFetchError('the feed\'s host leads to a private address');
      }
      const headers = {
        accept: 'application/feed+json, application/json;q=0.9, application/atom+xml, application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1',
        'user-agent': 'site-article-feed/1',
      };
      if (hop === 0 && etag) headers['if-none-match'] = etag;
      if (hop === 0 && lastModified) headers['if-modified-since'] = lastModified;
      let response;
      try {
        response = await within(fetch(url.href, { method: 'GET', redirect: 'manual', headers, signal: control.signal }), deadline, 'to answer');
      } catch (e) {
        throw e instanceof FeedFetchError ? e : new FeedFetchError(`the feed could not be fetched (${String(e?.message || e).slice(0, 160)})`);
      }
      if (response.type === 'opaqueredirect') throw new FeedFetchError('the feed\'s server sent it elsewhere, and where to cannot be read');
      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        try { await response.body?.cancel(); } catch { /* nothing to cancel */ }
        const location = response.headers.get('location');
        if (!location) throw new FeedFetchError(`the feed's server answered ${response.status} and named no address`);
        let next;
        try { next = new URL(location, url); } catch { throw new FeedFetchError('the feed\'s server sent it to an address that cannot be read'); }
        next.hash = '';
        if (next.protocol !== 'https:' || next.hostname.toLowerCase() !== first.hostname.toLowerCase() || (next.port && next.port !== '443')) {
          throw new FeedFetchError(`the feed's server sent it to another host (${next.protocol === 'https:' ? next.hostname.slice(0, 100) : next.protocol}); a feed is fetched from its own address only`);
        }
        if (hop + 1 > MOST_REDIRECTS) throw new FeedFetchError(`the feed's server sent it on more than ${MOST_REDIRECTS} times`);
        url = next;
        continue;
      }
      if (response.status === 304) {
        try { await response.body?.cancel(); } catch { /* nothing to cancel */ }
        return { status: 'unchanged' };
      }
      if (response.status < 200 || response.status > 299) {
        try { await response.body?.cancel(); } catch { /* nothing to cancel */ }
        throw new FeedFetchError(`the feed's server answered ${response.status}`);
      }
      const length = response.headers.get('content-length');
      if (length !== null && /^\d+$/.test(length) && Number(length) > maxBytes) {
        try { await response.body?.cancel(); } catch { /* nothing to cancel */ }
        throw new FeedFetchError(`the feed is larger than ${maxBytes} bytes`);
      }
      const bytes = await boundedRead(response, { maxBytes, deadline });
      return {
        status: 'ok',
        text: decode(bytes, response.headers.get('content-type')),
        etag: response.headers.get('etag')?.slice(0, 200) || null,
        lastModified: response.headers.get('last-modified')?.slice(0, 100) || null,
        url: url.href,
      };
    }
  } finally {
    clearTimeout(stop);
  }
}
