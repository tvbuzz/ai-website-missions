// What a person says reaches us through an assistant, and is outside text. Every string is
// bounded and cleaned here before it is stored, the way the generator treats a brief:
//  - control characters go (the generator drops them too, and a feed breaks on them);
//  - characters that turn text around or hide it (bidirectional overrides, zero-width marks,
//    line and paragraph separators) go, so a stored line reads as it shows;
//  - runs of space fold to one, and a line is cut at a set length, said as cut;
//  - nothing else is changed: the generator escapes every value it puts on a page, and a
//    person's words are kept as they said them.
// A web address is taken only as a full https address that the person gave. It is never
// fetched here: the sites a client names are recorded, not opened.

// The generator's own set (core/foundation/util.js), with tab, line feed and carriage return.
// Character classes are built from code points, so the source holds no invisible characters.
const hex = (n) => `\\u{${n.toString(16)}}`;
const charClass = (ranges, flags) => new RegExp(`[${ranges.map(([a, b]) => (b ? `${hex(a)}-${hex(b)}` : hex(a))).join('')}]`, flags.includes('u') ? flags : `${flags}u`);
const CONTROL = charClass([[0x0, 0x8], [0xB, 0xC], [0xE, 0x1F], [0x7F, 0x9F], [0xFFFE, 0xFFFF]], 'g');
// Characters that reorder, join or hide text, and the two separators that a feed reads as a break.
const HIDDEN = charClass([[0xAD], [0x34F], [0x61C], [0x115F, 0x1160], [0x17B4, 0x17B5], [0x180B, 0x180E], [0x200B, 0x200F], [0x202A, 0x202E], [0x2028, 0x2029], [0x2060, 0x206F], [0x3164], [0xFE00, 0xFE0F], [0xFEFF], [0xFFA0], [0xE0000, 0xE0FFF]], 'gu');
const MARKS = charClass([[0x300, 0x36F]], 'g');

export const LIMITS = {
  word: 80, // a word or a short label: a lens, a role, a site's name
  line: 200, // a line: an offer's name, a reason, a rule
  sentence: 400, // a sentence: what the company does, what a buyer wants
  said: 4000, // the person's own words for one answer
  saidTotal: 40000, // all their words for one question, follow-ups included
};

export class InputError extends Error {
  constructor(message) { super(message); this.code = 'input'; }
}

// One line of text: cleaned, folded, cut. Returns '' for nothing.
export function clean(value, max = LIMITS.line) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new InputError(`expected words, and got ${Array.isArray(value) ? 'a list' : typeof value}`);
  // Looked at before any pattern runs: a very long string is cut first.
  let s = value.length > max * 4 + 64 ? value.slice(0, max * 4 + 64) : value;
  s = s.normalize('NFC').replace(CONTROL, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  if ([...s].length > max) s = `${[...s].slice(0, max - 1).join('').trimEnd()}…`;
  return s;
}

// The person's own words for an answer: kept with their line breaks, which they may have typed.
export function cleanSaid(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new InputError('"said" must be the person\'s own words, as text');
  let s = value.length > LIMITS.said * 4 ? value.slice(0, LIMITS.said * 4) : value;
  s = s.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, ' ').replace(HIDDEN, '')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if ([...s].length > LIMITS.said) s = `${[...s].slice(0, LIMITS.said - 1).join('').trimEnd()}…`;
  return s;
}

// A web address the person gave. "example.com" becomes https://example.com/. Words, a guess
// written as words, another scheme, a user name or password in it, an address on this
// machine or a private network, are not addresses here: null.
export function address(value) {
  const s = clean(value, 300);
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s.replace(/^\/\//, '')}`;
  let u;
  try { u = new URL(withScheme); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  // A name with a dot and letters at its end: a public host as a person would type it.
  if (!/^[a-z0-9.-]+$/.test(host) || !/\.[a-z]{2,63}$/.test(host) || host.split('.').some((p) => !p || p.length > 63 || p.startsWith('-') || p.endsWith('-'))) return null;
  if (/(^|\.)(localhost|local|internal|lan|home|corp|test|invalid|example)$/.test(host) && !/(^|\.)example\.(com|org|net)$/.test(host)) return null;
  if (u.port) return null;
  const out = u.href;
  return out.length <= 300 ? out : null;
}

// Words compared loosely: case, accents, punctuation and spacing aside.
export function fold(s) {
  return String(s ?? '').normalize('NFKD').replace(MARKS, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// True when the quote is in what the person said, as words, and long enough to be a quote.
export function quotes(said, quote, minWords = 2) {
  const q = fold(quote);
  if (!q || q.split(' ').length < minWords) return false;
  return ` ${fold(said)} `.includes(` ${q} `);
}

// An id-like slug for the brief's id: letters and digits, joined by hyphens.
export function slug(s, max = 40) {
  return fold(s).replace(/ /g, '-').slice(0, max).replace(/-+$/, '') || 'x';
}
