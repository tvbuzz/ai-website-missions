// Small shared pieces: answers, hashing, cleaning of text that came from outside.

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
export const refuse = (status, error, message, headers) => json(status, { ok: false, error, message }, headers);
export const ownHeaders = (extra = {}) => ({ ...OWN_HEADERS, ...extra });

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

export const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const randomToken = (scope) => `ls_${scope[0]}_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;

// Every control character but the line feed; carriage returns become line feeds first.
// With them go the characters that turn the direction of the text around, which can make
// a line read as something it is not.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim().slice(0, max);
// One line: for anything that ends up in a mail header or a table cell's label.
export const oneLine = (v, max) => clean(v, max * 2).replace(/\s*\n\s*/g, ' ').slice(0, max);

// The same rule as the form function's (core/foundation/forms/lead-handler.js), kept the
// same by a test. An address is in small letters by the time it is checked.
// Its first part may hold letters of any script, but nothing that shows as nothing: no blank
// of any kind, no control or unseen mark (zero-width, turning, soft hyphen, the fillers and
// selectors that take no room), no braille blank, and no character that has no meaning yet
// or only a private one. Such an address is refused, not mended: with the letters taken out
// it would no longer be the address that was typed.
export const EMAIL = /^[^\s@<>",;:\\()[\]\p{C}\p{Default_Ignorable_Code_Point}\u2800]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/u;
// What may stand at either end of a pasted address and is taken off, as a blank is: blanks,
// controls, unseen marks (zero-width, turning, soft hyphen, the fillers and selectors that take
// no room) and the braille blank. A copy from a page or a chat often brings one along, and the
// visitor cannot see it to take it out. Only at the ends: inside, such a mark is refused.
export const EMAIL_EDGES = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]+|[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]+$/gu;
// The address as it is checked and kept: the ends taken off, cut, in small letters.
export const tidyEmail = (v) => String(v ?? '').replace(EMAIL_EDGES, '').slice(0, 255).toLowerCase();
export const isEmail = (v) => typeof v === 'string' && v.length <= 254 && EMAIL.test(v);

// A reason that may be written down: one line, with no address of a person and no link
// left in it. It is cut first, so a very long message costs no more than a short one.
export const safeReason = (e) => String(e?.message || e || 'unknown')
  .slice(0, 400)
  .replace(CONTROL, ' ')
  .replace(/\s+/g, ' ')
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(a link)')
  .replace(/[^\s@<>"]*@[^\s@<>"]*/g, '(an address)')
  .slice(0, 200);

// Reads a body up to a limit in bytes, and stops reading there, whatever the request said its length was.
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
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  try { return { value: JSON.parse(new TextDecoder().decode(all)) }; } catch { return { broken: true }; }
}

export const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
export const parse = (textValue, fallback) => { try { return JSON.parse(textValue); } catch { return fallback; } };
