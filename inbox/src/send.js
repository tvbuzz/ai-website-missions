// Yomli's side of a hand-over, as a reference: what a sender does, in a few
// lines that any language with HMAC-SHA256 can copy. Nothing on Yomli's side
// calls it yet; the tests use it to hand articles over as Yomli would.
//
//   const answer = await handOver({ url, site, keyId, secret, articles });
//   // answer.status 202: { receipt }; ask later with receiptOf(...)
//
// A sender that gets no answer (a lost connection, a timeout, a 5xx) sends the
// same articles again with a new nonce and the time now: the inbox knows the
// same body for the same site within a day, and answers with the first
// receipt. A 409 means the nonce was used before; a 401 that the key, the
// secret or the clock is wrong.
import { signRequest } from './sign.js';

const newNonce = () => {
  const b = new Uint8Array(18);
  globalThis.crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export async function handOver({ url, site, keyId, secret, articles, fetch = globalThis.fetch, now = () => Date.now(), nonce = newNonce() }) {
  const path = `/yomli/v1/sites/${site}/articles`;
  const body = JSON.stringify(Array.isArray(articles) ? { articles } : articles);
  const headers = await signRequest({ secret, keyId, method: 'POST', path, body, timestamp: Math.floor(now() / 1000), nonce });
  const response = await fetch(new URL(path, url), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  return { status: response.status, body: await response.json().catch(() => null), nonce };
}

export async function receiptOf({ url, site, keyId, secret, receipt, fetch = globalThis.fetch, now = () => Date.now(), nonce = newNonce() }) {
  const path = `/yomli/v1/sites/${site}/receipts/${receipt}`;
  const headers = await signRequest({ secret, keyId, method: 'GET', path, body: '', timestamp: Math.floor(now() / 1000), nonce });
  const response = await fetch(new URL(path, url), { method: 'GET', headers });
  return { status: response.status, body: await response.json().catch(() => null) };
}
