// On this machine, the addresses a feed's host leads to, from the system's own
// resolver: a resolve hook that may be passed to the pickup in place of its
// default, which asks a DNS-over-HTTPS resolver and so runs in a Worker too
// (feed-dns.js).
//
// It is a look before the fetch, and the fetch looks the name up again: a host
// that answers one address to the look and another to the fetch is not caught.
import dns from 'node:dns';

// The fetch's signal ends the wait (the system's lookup itself cannot be stopped,
// but nothing waits on it after). Note too that the fetch on this machine asks
// the same system resolver; the default lookup over https may differ from it.
export async function nodeResolve(host, { signal } = {}) {
  const lookup = dns.promises.lookup(host, { all: true, verbatim: true });
  const stopped = new Promise((_, reject) => { signal?.addEventListener('abort', () => reject(new Error('the lookup took too long')), { once: true }); });
  const found = await Promise.race([lookup, stopped]);
  return found.map((a) => a.address);
}
