// The door every word passes before it is stored.
//
// A client or an assistant gives text in two forms only: plain fields and
// Markdown. Neither may carry markup or script. The generator escapes raw HTML
// again when it builds, so this is the first of two locks, not the only one.
//
// The door also bounds what a text is built into, not only what is sent. The
// generator builds inside the server's own process, so a text that is small as
// sent and enormous as built would take the memory of every client's site.
import { Marked } from 'marked';

// A fault in what the caller sent. Its message goes back to the assistant as
// the tool's answer, so it says what to do instead.
export class InputError extends Error {
  constructor(message, extra) { super(message); this.extra = extra; }
}

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u2028\u2029\uFEFF]/;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/;
// The start of a tag, a comment, a doctype or a processing instruction.
const TAG = /<(?:[/?]?[A-Za-z]|!)/;
// Where a Markdown link may lead.
const SAFE_LINK = /^(https:\/\/|http:\/\/|mailto:|tel:|\/(?!\/)|#)/i;
// A file in the site's image library, as list_images names it.
export const LIBRARY_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

const lexer = new Marked({ gfm: true });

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
  refuseMarkup(lexer.Lexer.lexInline(s), name, { images: false });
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

// A longer text in Markdown: headings, lists, links, emphasis, images from the
// library. Raw HTML in any form is refused.
export function markdownText(value, name, { max = 60000, images = true } = {}) {
  const s = clean(value, name, max).replace(/[ \t]+$/gm, '').trim();
  const tokens = lexer.lexer(s);
  refuseWhatGrows(tokens, `"${name}" has`, max);
  refuseMarkup(tokens, name, { images });
  return s;
}

// The two limits of markdownText again, for a text that this module rewrote
// itself, so that no text is stored that the door would not have taken.
// `what` names the text in the refusal ("The text of /about/").
export function markdownFits(md, what, { max = 60000 } = {}) {
  if (md.length > max) throw new InputError(`${what} would be ${md.length} characters long; the most it can be is ${max}.`);
  refuseWhatGrows(lexer.lexer(md), `${what} would have`, max);
}

// Every image a Markdown text shows, as { raw, href, rel, alt }.
export function markdownImages(md) {
  const out = [];
  walk(lexer.lexer(md || ''), (t) => { if (t.type === 'image') out.push({ raw: t.raw, href: t.href, rel: String(t.href || '').replace(/^\/?(assets\/)?/, ''), alt: t.text || '' }); });
  return out;
}

// Every address a Markdown text links to.
export function markdownLinks(md) {
  const out = [];
  walk(lexer.lexer(md || ''), (t) => { if (t.type === 'link') out.push({ raw: t.raw, href: t.href, text: t.text || '' }); });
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
