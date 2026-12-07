// On this machine, the addresses a feed's host leads to, so that the pickup
// can refuse one that leads into a private network (feed-fetch.js). A Worker
// has no resolver to ask; there the pickup runs without this (worker.js).
//
// It is a look before the fetch, and the fetch looks the name up again: a host
// that answers one address to the look and another to the fetch is not caught.
import dns from 'node:dns';

export async function nodeResolve(host) {
  const found = await dns.promises.lookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}
