// Small shared pieces: answers, hashing, tokens, reading a body up to a limit.

const utf8 = new TextEncoder();

export const now = (clock) => Math.floor(clock() / 1000);
export const iso = (seconds) => new Date(seconds * 1000).toISOString();

const OWN_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
};

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...OWN_HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers } });
}
export const refuse = (status, error, message, extra = {}) => json(status, { ok: false, error, message, ...extra });

export async function sha256hex(text) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Compares in the same time whether the first or the last character differs.
export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// rv_p_ a person's link, rv_m_ the account holder's, rv_r_ a round's id (no secret).
export const randomToken = (kind) => `rv_${kind}_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
export const randomId = (kind) => `rv_${kind}_${b64url(crypto.getRandomValues(new Uint8Array(12)))}`;

// Reads a JSON body up to a limit in bytes, and stops reading there, whatever the request
// said its length was.
export async function readJson(request, max) {
  if (Number(request.headers.get('content-length')) > max) return { tooLarge: true };
  if (!request.body) return { value: null };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return { tooLarge: true }; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  try { return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }; } catch { return { broken: true }; }
}
