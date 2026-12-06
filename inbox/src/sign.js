// How Yomli signs a hand-over, and how the inbox checks it.
//
// One request, one signature. The text that is signed holds everything that
// matters about the request, each on a line of its own:
//
//   v1
//   <timestamp: whole seconds since 1970, as Yomli's clock has it>
//   <nonce: 16 to 64 letters, digits, "-" or "_", new for every request>
//   <method: POST or GET>
//   <path: /yomli/v1/sites/<site>/articles, exactly as sent, no query>
//   <the SHA-256 of the body, as 64 lower-case hex digits; of nothing for a GET>
//
// and the signature is HMAC-SHA256 of that text with the site's own secret,
// sent as "v1=<64 hex digits>". Four headers carry it:
//
//   Yomli-Key        which of the site's keys signed (so a key can be changed
//                    without a gap: the old and the new are both taken for a time)
//   Yomli-Timestamp  the timestamp above
//   Yomli-Nonce      the nonce above
//   Yomli-Signature  v1=<hex>
//
// Replay: a request is taken only within WINDOW_SECONDS of the inbox's clock,
// either way, and each nonce only once for a site (the inbox keeps every nonce
// it took for longer than the window). So a request that is caught and sent
// again is refused, and so is one that is changed in any part the text covers.
//
// Each site has its own secret, so a secret that leaks lets its holder hand
// articles over for that site and no other. A key id is never used again: its
// secret would be the old one. The host is not signed, so each place the inbox
// runs has its own master secret. It is not stored anywhere: it is worked out from the inbox's one
// master secret, the site's id and the key's id (siteSecret). Changing a
// site's key is giving it a new key id.
//
// Only WebCrypto is used (crypto.subtle), so the same code runs in a Cloudflare
// Worker, in Node, and in whatever Yomli runs that has WebCrypto.

export const VERSION = 'v1';
export const WINDOW_SECONDS = 300;
export const HEADERS = { key: 'yomli-key', timestamp: 'yomli-timestamp', nonce: 'yomli-nonce', signature: 'yomli-signature' };
export const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
export const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const SIGNATURE = /^v1=([0-9a-f]{64})$/;

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const bytesOf = (v) => (typeof v === 'string' ? enc.encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v));

export async function sha256Hex(body) {
  return hex(await subtle().digest('SHA-256', bytesOf(body ?? new Uint8Array(0))));
}

async function hmac(secret, text) {
  const key = await subtle().importKey('raw', bytesOf(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', key, enc.encode(text)));
}

// Two strings compared in a time that does not depend on where they differ.
export function same(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export const signedText = ({ timestamp, nonce, method, path, bodySha }) => [VERSION, String(timestamp), nonce, method.toUpperCase(), path, bodySha].join('\n');

// The secret of one site under one key id: what Yomli is given for that site.
// 43 characters of base64url (256 bits).
export async function siteSecret(master, site, keyId) {
  if (typeof master !== 'string' || master.length < 32) throw new Error('The inbox\'s master secret must be at least 32 characters');
  if (!KEY_ID.test(String(keyId))) throw new Error('A key id is 1 to 32 letters, digits, "-" or "_"');
  const raw = await hmac(master, `yomli-inbox ${VERSION}|${site}|${keyId}`);
  let s = '';
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function signature(secret, parts) {
  return `${VERSION}=${hex(await hmac(secret, signedText(parts)))}`;
}

// The headers of one signed request. Yomli's side: see send.js.
export async function signRequest({ secret, keyId, method = 'POST', path, body = '', timestamp, nonce }) {
  if (!NONCE.test(nonce)) throw new Error('A nonce is 16 to 64 letters, digits, "-" or "_"');
  const bodySha = await sha256Hex(body);
  return {
    [HEADERS.key]: String(keyId),
    [HEADERS.timestamp]: String(timestamp),
    [HEADERS.nonce]: nonce,
    [HEADERS.signature]: await signature(secret, { timestamp, nonce, method, path, bodySha }),
  };
}

// The four headers of a request, read and checked for their form; null if one
// is missing or malformed.
export function readHeaders(headers) {
  const get = (n) => headers.get(n);
  const keyId = get(HEADERS.key), timestamp = get(HEADERS.timestamp), nonce = get(HEADERS.nonce), sig = get(HEADERS.signature);
  if (!keyId || !KEY_ID.test(keyId) || !nonce || !NONCE.test(nonce) || !/^\d{1,12}$/.test(timestamp || '') || !SIGNATURE.test(sig || '')) return null;
  return { keyId, timestamp: Number(timestamp), nonce, signature: sig };
}

// Is this request signed with this secret, now? { ok } or { ok: false, why }.
// `why` is one of: 'signature', 'stale'. The inbox answers both the same way
// to the caller, apart from the word "time", so that nothing is learnt from it.
export async function verify({ secret, read, method, path, bodySha, nowSeconds }) {
  const expected = await signature(secret, { timestamp: read.timestamp, nonce: read.nonce, method, path, bodySha });
  if (!same(expected, read.signature)) return { ok: false, why: 'signature' };
  if (Math.abs(nowSeconds - read.timestamp) > WINDOW_SECONDS) return { ok: false, why: 'stale' };
  return { ok: true };
}
