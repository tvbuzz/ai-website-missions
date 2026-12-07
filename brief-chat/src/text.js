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

// True when the quote is in what the person said, as words, and long enough to be a quote:
// enough words, and one of them a word that carries meaning ("at the" quotes nothing).
const SMALL = new Set(['that', 'this', 'with', 'from', 'have', 'they', 'them', 'their', 'there', 'what', 'when', 'were', 'will', 'would', 'about', 'into', 'than', 'then', 'just', 'like', 'some', 'very', 'been', 'your', 'ours', 'over']);
export function quotes(said, quote, minWords = 3) {
  const q = fold(quote);
  if (!q || q.split(' ').length < minWords) return false;
  if (!q.split(' ').some((w) => w.length >= 4 && !SMALL.has(w))) return false;
  return ` ${fold(said)} `.includes(` ${q} `);
}

// An id-like slug for the brief's id: letters and digits, joined by hyphens.
export function slug(s, max = 40) {
  return fold(s).replace(/ /g, '-').slice(0, max).replace(/-+$/, '') || 'x';
}

// The part of a record's id made from a name: plain a-z, digits and hyphens only, as the
// store's ids are. Letters with a plain form take it (Ø o, Æ ae, ß ss, Ł l); a name with no
// such letters at all (Greek, Cyrillic, Chinese, Japanese) gives `fallback`. The name itself
// is kept elsewhere as it was given: this is only an id.
const PLAIN = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ħ: 'h', ı: 'i', ŀ: 'l', ŧ: 't', ŋ: 'n', ſ: 's' };
export function idPart(s, max = 30, fallback = 'client') {
  const plain = fold(s).replace(/[øæœßłđðþħıŀŧŋſ]/g, (c) => PLAIN[c]).replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '');
  return plain.slice(0, max).replace(/-+$/, '') || fallback;
}

// The figures in a text, as plain digits: "1,200" and "1200" are one figure, "97%" is 97, and
// the words one to twenty, thirty to ninety, are their figures too. Used to tell one claim from
// another however it is worded, and to check that a figure was said at all.
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000 };
export function numbersIn(text) {
  const s = String(text ?? '');
  const out = (s.match(/\d+(?:[.,]\d+)*/g) || []).map((n) => (/^\d{1,3}(,\d{3})+$/.test(n) ? n.replace(/,/g, '') : n.replace(',', '.')).replace(/\.0+$/, ''));
  for (const w of fold(s).split(' ')) if (NUMBER_WORDS[w]) out.push(String(NUMBER_WORDS[w]));
  return [...new Set(out)];
}

// A day as the brief writes one (2025-06-02), and whether a person's words give that day: the
// day written as a date, its year, month and day of the month together, the month by name or
// figure ("2 June 2025", "June 2nd, 2025", "the 2nd of June, 2025", "02/06/2025", "2025/06/02").
// Figures scattered through what they said give no day ("3 projects in 2024 ... it may be
// shown" is not 3 May 2024), and a month and a year alone give none either.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_WORD = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\.?';
const monthOf = (w) => MONTHS.findIndex((m) => m.startsWith(w.replace(/\.$/, '').slice(0, 3))) + 1;
const ORD = '(?:st|nd|rd|th)?';
const DATES = [
  // 2025-06-02, 2025/06/02, 2025.06.02: year first, then month and day.
  { re: /(?<!\d)(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, days: (x) => [[+x[1], +x[3], +x[4]]] },
  // 02/06/2025, 06-02-2025, 2.6.2025: day and month either way round, then the year.
  { re: /(?<!\d)(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?!\d)/g, days: (x) => [[+x[4], +x[3], +x[1]], [+x[4], +x[1], +x[3]]] },
  // 2 June 2025, 2nd of June, 2025, the 2nd June 2025.
  { re: new RegExp(`(?<!\\d)(\\d{1,2})${ORD}(?:\\s+of)?[\\s,]+${MONTH_WORD}[\\s,]+(\\d{4})(?!\\d)`, 'giu'), days: (x) => [[+x[3], monthOf(x[2].toLowerCase()), +x[1]]] },
  // June 2, 2025, June 2nd 2025, June the 2nd, 2025.
  { re: new RegExp(`(?<![\\p{L}])${MONTH_WORD}\\s+(?:the\\s+)?(\\d{1,2})${ORD}(?!\\d)[\\s,]+(\\d{4})(?!\\d)`, 'giu'), days: (x) => [[+x[3], monthOf(x[1].toLowerCase()), +x[2]]] },
];
export function realDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
}
export function dayInWords(day, said) {
  if (!realDay(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  const text = String(said ?? '').normalize('NFKC');
  return DATES.some(({ re, days }) => [...text.matchAll(re)].some((x) => days(x).some(([yy, mm, dd]) => yy === y && mm === m && dd === d)));
}

// The names in a text: words with a capital letter that do not open a sentence (with
// firstToo, those that do as well), and words that mix letters and digits. "I" is no name.
export function namesIn(text, { firstToo = false } = {}) {
  const out = [];
  for (const sentence of String(text ?? '').split(/(?<=[.!?:;])\s+|\n+/)) {
    const words = sentence.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
    words.forEach((w, i) => {
      if (w.length < 2 || /^\d+$/.test(w)) return;
      if (((i > 0 || firstToo) && /^\p{Lu}/u.test(w)) || /\p{L}/u.test(w.slice(1)) && /\p{Lu}/u.test(w.slice(1)) || (/\p{L}/u.test(w) && /\d/.test(w))) out.push(w);
    });
  }
  return [...new Set(out)];
}

// What in a reading's text the person never said: its figures and its names, each looked for
// in their own words. strict also looks at a capital word that opens a sentence.
export function unsaid(text, said, { strict = false } = {}) {
  const heard = new Set(numbersIn(said));
  const words = ` ${fold(said)} `;
  return [...numbersIn(text).filter((n) => !heard.has(n) && !heard.has(n.replace(/\.\d+$/, ''))), ...namesIn(text, { firstToo: strict }).filter((w) => !words.includes(` ${fold(w)} `))];
}
