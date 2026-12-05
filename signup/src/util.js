// Small helpers. Nothing here knows about Stripe or the database.

const encoder = new TextEncoder();

export const nowSeconds = () => Math.floor(Date.now() / 1000);

// ---- text -----------------------------------------------------------------------

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

// A value that is already HTML, made only by `html` below.
class Safe {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

// html`<p>${anything}</p>`: every value is escaped unless `html` itself made it.
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, i) => {
    out += render(value) + strings[i + 1];
  });
  return new Safe(out);
}
function render(value) {
  if (value instanceof Safe) return value.text;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(value);
}

// An email address as we keep it: trimmed, small letters, one @, no spaces or control
// characters, at most 254 characters. Returns null for anything else.
//
// A domain that is not written in plain Latin letters (bücher.example) is kept in the
// form that mail servers and Stripe's records use for it, xn--bcher-kva.example, so the
// same firm is one address however it was typed. The part before the @ is kept as typed.
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
export function cleanEmail(value) {
  if (typeof value !== 'string') return null;
  const typed = value.trim().toLowerCase();
  if (typed.length < 3 || typed.length > 254) return null;
  const at = typed.lastIndexOf('@');
  if (at < 1) return null;
  const local = typed.slice(0, at);
  let domain = typed.slice(at + 1);
  if (!/^[^\s@<>"',;:\\()[\]\u0000-\u001f\u007f]+$/.test(local)) return null;
  if (!DOMAIN.test(domain)) {
    // Only letters, digits, dots and hyphens of any script may reach the converter:
    // nothing that an address parser reads as a port, a path, a user or a number.
    if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(domain)) return null;
    try { domain = new URL(`http://${domain}`).hostname; } catch { return null; }
    if (!DOMAIN.test(domain)) return null;
  }
  // No part of a domain is longer than 63 characters: mail to such a name goes nowhere.
  if (domain.split('.').some((part) => part.length > 63)) return null;
  // A name whose last part is a number is no name but a network address, and the
  // converter above writes every number-like host as one: "1" comes back as 0.0.0.1,
  // "2130706433" and "0x7f" as 127.0.0.1. No mail goes to such an address, and an
  // address that was not typed is never kept: refused, typed or converted.
  if (/^\d+$/.test(domain.slice(domain.lastIndexOf('.') + 1))) return null;
  const email = `${local}@${domain}`;
  return email.length > 254 ? null : email;
}

// One line of plain text, cut to size, with control characters taken out.
export function cleanLine(value, max = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// "j•••@northgate.example", for a page that anyone holding the address of it can open.
export function maskEmail(email) {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}

// ---- network addresses -----------------------------------------------------------------

// The eight numbers of an IPv6 address, or null if the text is not one.
function ipv6Groups(text) {
  let address = text.split('%')[0];
  // The last two numbers may be written as an IPv4 address (::ffff:203.0.113.9).
  const tail4 = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (tail4) {
    const n = tail4.slice(2).map(Number);
    if (n.some((byte) => byte > 255)) return null;
    address = `${tail4[1]}${((n[0] << 8) | n[1]).toString(16)}:${((n[2] << 8) | n[3]).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parts = (half) => (half === '' ? [] : half.split(':'));
  const head = parts(halves[0]);
  const tail = halves.length === 2 ? parts(halves[1]) : [];
  if ([...head, ...tail].some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  return [...head, ...Array(halves.length === 2 ? gap : 0).fill('0'), ...tail].map((group) => parseInt(group, 16));
}

// Whom a network address stands for when forms are counted. An IPv4 address is one
// visitor. An IPv6 address is not: one line is handed a whole block of them, as a rule
// the 2^64 that share their first half, and a sender who took a new one for every form
// would never be counted twice. So an IPv6 address counts as its first half. Anything
// that is not an address is counted as it was written.
export function visitorOf(address) {
  const text = String(address || '').trim().toLowerCase();
  if (!text) return 'no-address';
  if (!text.includes(':')) return text;
  const groups = ipv6Groups(text);
  if (!groups) return text;
  // An IPv4 address in IPv6 dress is that IPv4 address.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
}

// ---- randomness and hashes ----------------------------------------------------------

export function randomToken(bytes = 32) {
  const buffer = crypto.getRandomValues(new Uint8Array(bytes));
  let text = '';
  for (const b of buffer) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const newId = (prefix) => `${prefix}_${randomToken(16)}`;

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return hex(new Uint8Array(digest));
}

export function hex(bytes) {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return hex(new Uint8Array(signature));
}

// Compares two texts in a time that does not depend on where they differ.
export function sameText(a, b) {
  const x = encoder.encode(String(a));
  const y = encoder.encode(String(b));
  let difference = x.length ^ y.length;
  const length = Math.max(x.length, y.length);
  for (let i = 0; i < length; i += 1) difference |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return difference === 0;
}

// ---- requests and answers -------------------------------------------------------------

export function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

// Reads a form post, at most `limit` bytes of it.
export async function readForm(request, limit = 16 * 1024) {
  const type = request.headers.get('content-type') || '';
  if (!type.toLowerCase().startsWith('application/x-www-form-urlencoded')) return null;
  const text = await readText(request, limit);
  if (text === null) return null;
  const form = {};
  for (const [key, value] of new URLSearchParams(text)) form[key] = value;
  return form;
}

// Reads a body as text, or null when it is larger than `limit`.
export async function readText(request, limit) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) return null;
  if (!request.body) return '';
  // Counted as it arrives: a body that claims no length, or a false one, is dropped at
  // the limit and not held whole first.
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { try { await reader.cancel(); } catch { /* already closed */ } return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(all);
}

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self' https:; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

export function page(body, { status = 200, headers = {}, cache = 'no-store' } = {}) {
  return new Response(String(body), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cache, ...SECURITY_HEADERS, ...headers },
  });
}

export function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...headers } });
}

export function plain(text, status = 200, headers = {}) {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

// A form post must come from our own pages. A browser says so itself, in Sec-Fetch-Site
// where it knows that header and in Origin otherwise.
export function fromOurOwnPage(request) {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = request.headers.get('origin');
  // "null" is what a browser sends when it will not say: nobody's origin, so not ours.
  if (origin) return origin === new URL(request.url).origin;
  // Neither header: not a browser. The cookie is SameSite=Lax, so another site's form
  // could not carry it anyway.
  return true;
}
