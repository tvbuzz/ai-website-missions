// Small helpers the whole core shares. No site knows about this file.
import { createHash } from 'node:crypto';

const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// Only text and ordinary numbers are written into a page or a feed. A list, a group of
// fields, a function, a yes-or-no, or a sum that went wrong would print as "[object Object]",
// "true", "NaN" and the like, so it stops the build instead.
export function esc(s) {
  const t = typeof s;
  if ((t === 'object' && s !== null && !(s instanceof Raw)) || t === 'function' || t === 'symbol' || t === 'boolean' || t === 'bigint' || (t === 'number' && !Number.isFinite(s))) {
    let shown;
    try { shown = t === 'object' ? JSON.stringify(s) : String(s); } catch { shown = Object.prototype.toString.call(s); }
    const e = new BuildError(`a value that is not text was about to be written into a page: ${String(shown).slice(0, 120)}`);
    e.unplaced = true; // the build adds which page it was
    throw e;
  }
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENT[c]);
}

// Text that is already safe HTML. Everything else that enters a template is escaped.
export class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(String(s ?? ''));

function render(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

// Tagged template: html`<p>${text}</p>` escapes text. Words from a brief or a
// Markdown file can therefore never become markup or script.
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += render(vals[i]); });
  return new Raw(out);
}

export const attrs = (o) => raw(Object.entries(o)
  .filter(([, v]) => v != null && v !== false)
  .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join(''));

export const hash = (data, n = 10) => createHash('sha256').update(data).digest('hex').slice(0, n);
export const sha256b64 = (data) => createHash('sha256').update(data).digest('base64');

export function slugify(s) {
  return String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Dates. Content files carry plain days (2026-11-03) or full timestamps; both are read as UTC.
// JavaScript's own reading moves a day that does not exist into the next month without a
// word (30 February becomes 2 March), and reads a date in words by the clock of the machine
// that builds. So only these forms are taken, and the day each names must be on the calendar.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysInMonth = (y, m) => (m === 2 ? (leap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
// What is wrong with the day a text names, in words an author can act on, or null if it is a real day.
export function dayProblem(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s).trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12) return `${m[0]} names month ${m[2]}, and a year has months 01 to 12`;
  const last = daysInMonth(y, mo);
  if (d < 1 || d > last) return `${m[0]} is not a day on the calendar: ${MONTHS[mo - 1]} ${y} has days 01 to ${last}`;
  return null;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
export function toDate(v, what = 'date') {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new Error(`Not a date (${what}): an invalid date`);
    return v;
  }
  const s = String(v).trim();
  if (!DAY.test(s) && !LOCAL.test(s) && !ZONED.test(s)) throw new Error(`Not a date (${what}): ${v}; write the day as 2026-11-03, or a time as 2026-11-03T09:30:00Z`);
  const wrong = dayProblem(s);
  if (wrong) throw new Error(`Not a date (${what}): ${wrong}`);
  const d = DAY.test(s) ? new Date(`${s}T00:00:00Z`) : LOCAL.test(s) ? new Date(`${s.replace(' ', 'T')}Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a date (${what}): ${v}`);
  return d;
}
export const isoDay = (d) => toDate(d).toISOString().slice(0, 10);
export const isoFull = (d) => toDate(d).toISOString().replace('.000Z', 'Z');
export const rfc822 = (d) => toDate(d).toUTCString().replace('GMT', '+0000');
export function longDate(d, lang = 'en') {
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(toDate(d));
}

export const stripTags = (h) => String(h).replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
export const wordCount = (h) => { const t = stripTags(h); return t ? t.split(' ').length : 0; };
export const readingMinutes = (words) => Math.max(1, Math.round(words / 230));

// Addresses inside feed items must be absolute.
export function absolutize(h, origin) {
  return String(h).replace(/\b(href|src)="\/(?!\/)/g, `$1="${origin}/`)
    .replace(/\bsrcset="([^"]+)"/g, (m, set) => `srcset="${set.split(',').map((p) => p.trim().replace(/^\/(?!\/)/, `${origin}/`)).join(', ')}"`);
}

// A pattern that opens with a run of one class of characters ("[a-z]+@…"), read in time that
// grows with the text and not with its square. Tried from every character of a long run that
// holds no match (a megabyte of letters in an article's code box), such a pattern reads the rest
// of the run from each one. A start inside a run, one character after a start that was tried and
// failed, fails too: the run could have taken that character as well. So this tries the place the
// last search stopped, and after it only the places where a run begins, and finds exactly the
// matches the plain pattern finds. `cls` is the class the pattern opens with, written as in it.
// It works with replace (with a function) and matchAll, as the pattern itself does.
export function fromRunStarts(source, flags, cls) {
  const here = new RegExp(source, `${flags.replace('g', '')}y`);
  const later = new RegExp(`(?<!${cls})(?:${source})`, flags.includes('g') ? flags : `${flags}g`);
  function* all(text) {
    for (let at = 0; at <= text.length;) {
      here.lastIndex = at;
      let m = here.exec(text);
      if (!m) {
        later.lastIndex = at + 1;
        m = at < text.length ? later.exec(text) : null;
        if (!m) return;
      }
      yield m;
      at = m.index + Math.max(1, m[0].length);
    }
  }
  return {
    source,
    flags,
    [Symbol.matchAll]: (text) => all(String(text)),
    [Symbol.replace](text, by) {
      const t = String(text);
      let out = '';
      let from = 0;
      for (const m of all(t)) {
        out += t.slice(from, m.index) + (typeof by === 'function' ? by(...m, m.index, t) : by);
        from = m.index + m[0].length;
      }
      return out + t.slice(from);
    },
  };
}

// XML allows a tab, a line feed and a carriage return, and no other control character. A
// bell or a form feed pasted into an article leaves a feed that strict readers refuse whole.
export const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g;
export const xmlSafe = (s) => String(s).replace(CONTROL, '');

export class BuildError extends Error {
  constructor(problems) {
    const list = [].concat(problems);
    super(`The build stopped:\n${list.map((p) => `  - ${p}`).join('\n')}`);
    this.problems = list;
  }
}
