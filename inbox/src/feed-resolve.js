// On this machine, the addresses a feed's host leads to, from the system's own
// resolver: a resolve hook that may be passed to the pickup in place of its
// default, which asks a DNS-over-HTTPS resolver and so runs in a Worker too
// (feed-dns.js).
//
// It is a look before the fetch, and the fetch looks the name up again: a host
// that answers one address to the look and another to the fetch is not caught.
import dns from 'node:dns';

export async function nodeResolve(host) {
  const found = await dns.promises.lookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}
