// An expert's feed, fetched with every bound a stranger's server needs:
//
//   - https only, on the usual port, with no user or password (nor an empty
//     "@") in the address, to a named host: no host written as a number in
//     any form (feed-ip.js), no name that only a private network knows
//     (localhost, .local, .internal and the like);
//   - before each hop is fetched, the first and every redirect alike, its
//     name is looked up (feed-dns.js, over https, so in a Worker as here) and
//     refused if any address it leads to is not a public one (feed-ip.js):
//     private, loopback, link-local, shared, reserved, a cloud's metadata
//     service, IPv4 or IPv6, mapped or embedded. A lookup that fails is a
//     refusal. The hosting's own block on private networks is not relied on;
//   - a redirect is followed only to an address that passes every rule above,
//     MOST_REDIRECTS times at most;
//   - at most FEED_MAX_BYTES read, whatever the server says of its length, and
//     the whole fetch, the body's last byte included, within FEED_SECONDS.
//
// It needs only fetch, AbortController and TextDecoder, so it runs in a
// Worker as on this machine. What stays open: the fetch looks the name up
// again on the platform's resolver, so a name that answers a public address
// to the check and a private one to the fetch (DNS rebinding) is caught only
// by the hosting's own refusal of private networks.
import { blockedAddress, hostIsNumber } from './feed-ip.js';
import { dohResolver } from './feed-dns.js';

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
  // An "@" before the host, even with nothing before it, and however many slashes follow the scheme.
  if (u.username || u.password || /^[^/?#\\]*@/.test(a.replace(/^[a-z][a-z0-9+.-]*:[/\\]*/i, ''))) return 'the address holds a user name or password';
  if (u.port && u.port !== '443') return 'a feed is fetched on the usual https port only';
  if (/^https:\/\/[^/?#]*:0\d/i.test(a)) return 'a feed is fetched on the usual https port only';
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || hostIsNumber(host)) return 'the address names its host by number; a feed is fetched from a named host';
  if (!host.includes('.') || host.endsWith('.')) return 'the host is not a public name';
  if (PRIVATE_NAMES.test(host)) return 'the host is a name of a private network';
  return null;
}

// Is this IP address one no feed should be fetched from: private, loopback,
// link-local, shared, unspecified, multicast, reserved or a cloud's metadata
// service, in any form? (feed-ip.js)
export const privateAddress = blockedAddress;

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
// resolve: (host) => the addresses it leads to. Left out, the name is asked of
// a DNS-over-HTTPS resolver through the same fetch (feed-dns.js): there is no
// way to fetch a feed with no look at where its name leads.
export async function fetchFeed(address, { fetch = globalThis.fetch, resolve = null, etag = null, lastModified = null, maxBytes = FEED_MAX_BYTES, seconds = FEED_SECONDS } = {}) {
  const problem = feedAddressProblem(address);
  if (problem) throw new FeedFetchError(problem);
  const lookUp = typeof resolve === 'function' ? resolve : dohResolver(fetch);
  const first = new URL(address);
  first.hash = '';
  const deadline = Date.now() + seconds * 1000;
  const control = new AbortController();
  const stop = setTimeout(() => control.abort(), seconds * 1000 + 50);
  try {
    let url = first;
    for (let hop = 0; ; hop++) {
      // Every hop: its address by the same rules as the first, then where its name leads.
      const hopProblem = hop === 0 ? null : feedAddressProblem(url.href);
      if (hopProblem) throw new FeedFetchError(`the feed's server sent it on to an address that is refused: ${hopProblem}`);
      let addresses;
      try { addresses = await within(Promise.resolve().then(() => lookUp(url.hostname, { signal: control.signal })), deadline, 'to be found'); } catch (e) {
        throw e instanceof FeedFetchError ? e : new FeedFetchError(`the feed's host could not be looked up, so it was not fetched (${String(e?.message || e).slice(0, 100)})`);
      }
      if (!Array.isArray(addresses) || !addresses.length) throw new FeedFetchError('the feed\'s host could not be found');
      if (addresses.some(blockedAddress)) throw new FeedFetchError(`the feed's host${hop ? ' (after a redirect)' : ''} leads to a private address, so it was not fetched`);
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
        // The next hop's address is judged by the same rules as the first, at the top of the loop.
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
    // Whatever is still running for this fetch (a lookup or a body read that lost to the
    // deadline) stops now, so that nothing of it runs on after the answer.
    control.abort();
  }
}
