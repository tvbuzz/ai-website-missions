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
export function toDate(v, what = 'date') {
  const s = String(v).trim();
  const d = v instanceof Date ? v
    : /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`)
    : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? new Date(`${s.replace(' ', 'T')}Z`)
    : new Date(s);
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
