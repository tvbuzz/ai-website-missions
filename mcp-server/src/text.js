// The door every word passes before it is stored.
//
// A client or an assistant gives text in two forms only: plain fields and
// Markdown. Neither may carry markup or script. The generator escapes raw HTML
// again when it builds, so this is the first of two locks, not the only one.
//
// The door also bounds what a text is built into, not only what is sent: the
// links it writes out in full, the cells of its tables and the depth of its
// nesting. Those are the forms that were found to cost far more than the text
// is long. They are not the boundary. Reading a text with the Markdown
// library can cost more memory and time than any count made beforehand
// foresees, so this module is loaded by the work process only (see work.js),
// which has a memory limit, a stack limit and a time limit of its own. The
// server's own process never loads it.
import { Marked } from 'marked';
import { InputError } from './input-error.js';
import { LIMITS } from './limits.js';

export { InputError };

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u2028\u2029\uFEFF]/;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/;
// The start of a tag, a comment, a doctype or a processing instruction.
const TAG = /<(?:[/?]?[A-Za-z]|!)/;
// Where a Markdown link may lead.
const SAFE_LINK = /^(https:\/\/|http:\/\/|mailto:|tel:|\/(?!\/)|#)/i;
// A file in the site's image library, as list_images names it.
export const LIBRARY_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

const lexer = new Marked({ gfm: true });

// ---- how long one reading may take --------------------------------------------
//
// The Markdown library reads some texts in a time that grows with the square
// of their length: a run of emphasis marks that are never closed (*, _, ~,
// each followed by a letter and a bracket, say) is looked for its end again
// from every mark. A text of 60,000 such characters took 35 seconds to read
// once, and a change reads a text twice (here, and again in the build).
// Honest writing reads in a few hundredths of a second, also at the most a
// text may be long. So every reading of a client's text here is held to
// `read-seconds`: a clock in the work process (work-process.js) ends the
// process when one reading runs past it, and the request is refused in plain
// words. Outside a work process (tests, the studio's tools) there is no clock.
let readMs = LIMITS['read-seconds'].is * 1000;
let clock = null;
// The work process hands in its clock: start(ms) before a reading, stop() after.
export function setReadClock(c) { clock = c; }
function read(fn) {
  if (!clock) return fn();
  clock.start(readMs);
  try { return fn(); } finally { clock.stop(); }
}
const lexBlocks = (s) => read(() => lexer.lexer(s));
const lexInline = (s) => read(() => lexer.Lexer.lexInline(s));

// Spaces and tabs at the end of every line taken off, in one pass. (The
// pattern /[ \t]+$/gm did the same in a time that grows with the square of a
// run of spaces: 59,000 of them took five seconds.)
export function stripLineEnds(s) {
  let out = '', from = 0;
  for (let i = 0; i <= s.length; i++) {
    if (i < s.length && s[i] !== '\n') continue;
    let end = i;
    while (end > from && (s[end - 1] === ' ' || s[end - 1] === '\t')) end -= 1;
    out += s.slice(from, end) + (i < s.length ? '\n' : '');
    from = i + 1;
  }
  return out;
}

function clean(value, name, max) {
  if (typeof value !== 'string') throw new InputError(`"${name}" must be text.`);
  const s = value.replace(/\r\n?/g, '\n').normalize('NFC');
  if (s.length > max) throw new InputError(`"${name}" is ${s.length} characters long; the most it can be is ${max}.`);
  if (CONTROL.test(s) || BIDI.test(s)) throw new InputError(`"${name}" holds a control character that cannot be shown. Send it as plain text.`);
  return s;
}

function walk(tokens, visit) {
  for (const t of tokens || []) {
    visit(t);
    if (t.tokens) walk(t.tokens, visit);
    if (t.items) walk(t.items, visit);
    if (t.header) for (const c of t.header) walk(c.tokens, visit);
    if (t.rows) for (const r of t.rows) for (const c of r) walk(c.tokens, visit);
  }
}

function refuseMarkup(tokens, name, { images }) {
  // The words outside code, in order. A code sample is shown as text by every
  // Markdown renderer, so it stands in as a space here.
  let words = '';
  walk(tokens, (t) => {
    if (!t.tokens && !t.items && !t.rows) words += t.type === 'text' ? t.raw : ' ';
    if ((t.type === 'link' || t.type === 'image') && t.title && TAG.test(t.title)) throw new InputError(`"${name}" has a link or image title that looks like an HTML tag. HTML and script are never accepted.`);
    if (t.type === 'html') throw new InputError(`"${name}" holds HTML (${JSON.stringify(String(t.raw).trim().slice(0, 60))}). HTML and script are never accepted: write the text as Markdown or plain words.`);
    if (t.type === 'link' && !SAFE_LINK.test(t.href || '')) throw new InputError(`"${name}" has a link to ${JSON.stringify(String(t.href).slice(0, 80))}. A link leads to a page of the site (/about/), a web address (https://…), an email (mailto:) or a phone number (tel:).`);
    if (t.type === 'link' && /["'<>`\\\s]/.test(t.href || '')) throw new InputError(`"${name}" has a link whose address holds a quote, a space, a backslash or an angle bracket (${JSON.stringify(String(t.href).slice(0, 80))}). Write such a character in its percent form, for example %22 for a double quote.`);
    if (t.type === 'image') {
      if (!images) throw new InputError(`"${name}" cannot hold an image; only a page's or a post's main text can.`);
      const rel = String(t.href || '').replace(/^\/?(assets\/)?/, '');
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(t.href || '') || !LIBRARY_PATH.test(rel)) throw new InputError(`"${name}" shows an image from ${JSON.stringify(String(t.href).slice(0, 80))}. An image must be in the site's library first: add it with swap_image, then use the library name it returns.`);
    }
  });
  // What the Markdown reader did not take for HTML, but a browser would: a tag
  // written loosely (<svg/onload=...>), cut short (<script src=...), or a comment
  // left open. A renderer shows these as text; they are refused all the same.
  if (TAG.test(words)) throw new InputError(`"${name}" holds what looks like an HTML tag (${JSON.stringify(words.slice(Math.max(0, words.search(TAG) - 10), words.search(TAG) + 30).trim())}). HTML and script are never accepted: write the text as Markdown or plain words. For "less than" before a word, put a space after the sign, or show code between \`backticks\`.`);
}

// One short field: a title, a label, a question. Emphasis with *stars* is
// allowed where the design shows it; markup is not.
export function plainText(value, name, { max = 300, min = 0, multiline = false } = {}) {
  let s = clean(value, name, max);
  if (!multiline) s = s.replace(/\s*\n\s*/g, ' ');
  s = s.trim();
  if (s.length < min) throw new InputError(min === 1 ? `"${name}" cannot be empty.` : `"${name}" is ${s.length} characters long; it needs at least ${min}.`);
  if (TAG.test(s)) throw new InputError(`"${name}" holds what looks like an HTML tag (${JSON.stringify(s.slice(Math.max(0, s.search(TAG) - 10), s.search(TAG) + 30))}). HTML and script are never accepted: write plain words, without angle brackets around a word.`);
  refuseMarkup(lexInline(s), name, { images: false });
  return s;
}

// Markdown lets a text name a link or an image once, as [label]: address "title",
// and use it by its label any number of times. Every use is built into the
// whole link, address and title included, so a text of a few thousand
// characters could be built into pages of hundreds of megabytes. The addresses
// and titles of a text's links and images, counted at every place they are
// used, may therefore come to no more than the text itself may be long.
function refuseWhatGrows(tokens, subject, max) {
  let n = 0;
  walk(tokens, (t) => {
    if (t.type !== 'link' && t.type !== 'image') return;
    n += String(t.href || '').length + String(t.title || '').length;
    if (n > max) throw new InputError(`${subject} links and images whose addresses and titles, counted at every place they are used, come to more than ${max} characters. A link named once ("[label]: address") is written out in full wherever its label stands: use it in fewer places, or shorten its address and title.`);
  });
}

// ---- two bounds that cost one pass over the lines ---------------------------
//
// Both are checked before the Markdown library reads the text, and both err on
// the side of refusing: they count at least what the library would make.

const bounds = { tableCells: LIMITS['table-cells'].is, nesting: LIMITS.nesting.is };
// The work process sets the figures the server was started with.
export function setTextLimits({ tableCells, nesting, readSeconds } = {}) {
  if (Number.isFinite(tableCells)) bounds.tableCells = tableCells;
  if (Number.isFinite(nesting)) bounds.nesting = nesting;
  if (Number.isFinite(readSeconds)) readMs = readSeconds * 1000;
}

// A line with its quote marks and indentation taken off, as the library sees
// it inside a quote or a list.
const inner = (line) => line.replace(/^[ \t>]+/, '');
// The second line of a table: only bars, hyphens, colons and spaces, with a
// hyphen and a bar or a colon among them.
const TABLE_RULE = /^[|:\- \t]+$/;

// A table is as wide as its first two lines say, and every row below them is
// filled up to that width, however short it was written. A wide first line
// over many short rows is therefore built into columns times rows cells, from
// a text of a few thousand characters. The cells of all tables of a text,
// empty ones included, may come to no more than a set number.
//
// The count: from a line that can be a table's second line, every line down
// to the next empty one is taken as a row of that width; where such lines
// come again before an empty one, the widest so far counts. That is never
// less than the library makes, and it counts a line once: a table written
// with a line of dashes under every row is counted as twice its rows, not as
// its rows squared.
function tableCells(lines, most = Infinity, over = () => {}) {
  let cells = 0, width = 0, from = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = inner(lines[i]);
    if (line === '') { width = 0; continue; }
    if (i > 0 && line.includes('-') && /[|:]/.test(line) && TABLE_RULE.test(line)) {
      const columns = line.replace(/^\|/, '').replace(/\|[ \t]*$/, '').split('|').length;
      if (columns > width) { width = columns; from = i; }
    }
    cells += width;
    if (cells > most) over(from);
  }
  return cells;
}
function refuseWideTables(lines, subject) {
  tableCells(lines, bounds.tableCells, (i) => {
    throw new InputError(`${subject} a table, or tables, of more than ${bounds.tableCells} cells in all (columns times rows, counted from line ${i + 1} on). Every row of a table is filled up to the width of its first line, also where the row is written shorter, so a wide first line over many rows grows very large when the page is built. Make the table narrower or shorter, or split it over several pages.`);
  });
}

// What the start of one line nests: its quote marks (>) and list marks (-, +,
// *, 1.), each with the one space that belongs to it, and the indentation in
// front of a mark besides, of which two columns can open one more level of a
// list. Indentation behind the last mark opens nothing. Four spaces or more
// behind a list mark's own space make the rest of the line a code sample, in
// which nothing nests. (Not so behind a quote mark: there they can be the
// indentation of a list that an earlier line of the quote began.) A rule
// across the page (- - - or * * *) looks like list marks and nests nothing.
function nestingOf(line) {
  let marks = 0, columns = 0, indent = 0, i = 0;
  const gap = (at) => at >= line.length || line[at] === ' ' || line[at] === '\t';
  // Counts a mark with the indentation in front of it. For a list mark it
  // says whether a code sample follows.
  const mark = (next) => { marks += 1; columns += indent; indent = 0; i = line[next] === ' ' ? next + 1 : next; return line.startsWith('    ', i); };
  // Whether the line from here on is such a rule: nothing but its mark and
  // spaces, three marks or more. Each look goes on to the first other
  // character and remembers where that was, so that a line of thirty thousand
  // list marks is read once and not thirty thousand times.
  const other = { '-': 0, '*': 0 };
  const rule = (c) => {
    if (i < other[c]) return false;
    let n = 0, j = i;
    for (; j < line.length; j++) { const d = line[j]; if (d === c) n += 1; else if (d !== ' ' && d !== '\t') break; }
    if (j < line.length) { other[c] = j; return false; }
    return n >= 3;
  };
  for (;;) {
    const c = line[i];
    if (c === ' ') { indent += 1; i += 1; } else if (c === '\t') { indent += 4; i += 1; } else if (c === '>') mark(i + 1);
    else if ((c === '-' || c === '*') && rule(c)) break;
    else if ((c === '-' || c === '+' || c === '*') && gap(i + 1)) { if (mark(i + 1)) break; } else if (c >= '0' && c <= '9') {
      let j = i;
      while (j < line.length && j - i < 9 && line[j] >= '0' && line[j] <= '9') j += 1;
      if (!(line[j] === '.' || line[j] === ')') || !gap(j + 1) || mark(j + 1)) break;
    } else break;
  }
  return marks ? marks + Math.floor(columns / 2) : 0;
}

// A quote inside a quote inside a quote, or lists likewise, a thousand deep on
// one line: the library reads the rest of the text once more for every level,
// so the cost is the depth times the length. One line may nest only so deep.
// (Depth that is built up over several lines, and nesting inside a line, such
// as emphasis within emphasis, are not counted here: the work process's limits
// hold those.)
function refuseDeepNesting(lines, subject) {
  for (let i = 0; i < lines.length; i++) {
    const depth = nestingOf(lines[i]);
    if (depth > bounds.nesting) throw new InputError(`${subject} line ${i + 1} nested ${depth} levels deep, counting its quote marks (>), its list marks and its indentation; the most is ${bounds.nesting}. Write it with less nesting.`);
  }
}

function refuseShape(s, subject) {
  const lines = s.split('\n');
  refuseDeepNesting(lines, subject);
  refuseWideTables(lines, subject);
}

// What the two bounds count in a text, for the tests: neither count may ever
// be less than what the library then makes of the text.
export function shapeOf(s) {
  const lines = String(s).split('\n');
  return { nesting: lines.reduce((most, line) => Math.max(most, nestingOf(line)), 0), tableCells: tableCells(lines) };
}

// A longer text in Markdown: headings, lists, links, emphasis, images from the
// library. Raw HTML in any form is refused.
export function markdownText(value, name, { max = 60000, images = true } = {}) {
  const s = stripLineEnds(clean(value, name, max)).trim();
  refuseShape(s, `"${name}" has`);
  const tokens = lexBlocks(s);
  refuseWhatGrows(tokens, `"${name}" has`, max);
  refuseMarkup(tokens, name, { images });
  return s;
}

// The limits of markdownText again, for a text that this module rewrote
// itself, so that no text is stored that the door would not have taken.
// `what` names the text in the refusal ("The text of /about/").
export function markdownFits(md, what, { max = 60000 } = {}) {
  if (md.length > max) throw new InputError(`${what} would be ${md.length} characters long; the most it can be is ${max}.`);
  refuseShape(md, `${what} would have`);
  refuseWhatGrows(lexBlocks(md), `${what} would have`, max);
}

// Every image a Markdown text shows, as { raw, href, rel, alt }.
export function markdownImages(md) {
  const out = [];
  walk(lexBlocks(md || ''), (t) => { if (t.type === 'image') out.push({ raw: t.raw, href: t.href, rel: String(t.href || '').replace(/^\/?(assets\/)?/, ''), alt: t.text || '' }); });
  return out;
}

// Every address a Markdown text links to.
export function markdownLinks(md) {
  const out = [];
  walk(lexBlocks(md || ''), (t) => { if (t.type === 'link') out.push({ raw: t.raw, href: t.href, text: t.text || '' }); });
  return out;
}

// Words for an image's description, safe inside ![...](...)
export const altForMarkdown = (s) => String(s).replace(/[\[\]\\]/g, '').replace(/\s+/g, ' ').trim();

export function slugify(s) {
  return String(s).normalize('NFKD').replace(/[\u0300-\u036F]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/g, '');
}

// A page address in the one form the generator uses: /lower-case-words/.
export function pageAddress(value, name = 'path') {
  if (typeof value !== 'string') throw new InputError(`"${name}" must be a page address such as /about/.`);
  const s = `/${value.trim()}/`.replace(/\/+/g, '/');
  if (!/^\/([a-z0-9][a-z0-9-]*\/)*$/.test(s) || s.length > 120) throw new InputError(`"${value}" is not a page address. Use lower-case letters, digits and hyphens between slashes, such as /spring-offer/.`);
  return s;
}

// Where a menu entry or a button may lead.
export function linkTarget(value, name = 'href') {
  if (typeof value !== 'string') throw new InputError(`"${name}" must be an address.`);
  const s = value.trim();
  if (CONTROL.test(s) || /\s/.test(s) || s.length > 500) throw new InputError(`"${name}" is not a usable address.`);
  if (/^\/([a-z0-9][a-z0-9-]*\/)*(#[a-z0-9-]+)?$/.test(s)) return s;
  if (/^https:\/\/[^\s"'<>`\\]+$/i.test(s)) { try { if (new URL(s).protocol === 'https:') return s; } catch { /* refused below */ } }
  if (/^mailto:[^\s"'<>`\\]+@[^\s"'<>`\\]+$/i.test(s) || /^tel:\+?[0-9().-]+$/i.test(s)) return s;
  throw new InputError(`"${s.slice(0, 80)}" cannot be linked. A link leads to a page of the site (/about/), a web address that starts with https://, an email (mailto:) or a phone number (tel:).`);
}
