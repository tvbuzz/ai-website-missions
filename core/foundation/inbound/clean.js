// Text that comes from outside the site (an expert's article handed over by another system)
// is cleaned here before it is written into a site's folder: no script, no element that runs
// or frames anything, no attribute at all, no picture from another host, and no link but a
// plain https one. What is left is Markdown, which the build then renders by its own rules
// (raw HTML escaped, every value escaped). The two layers are on purpose: this one keeps the
// page whole and readable, the build's own keeps it safe whatever reaches it.
//
// Nothing here throws on odd input: a text that cannot be read as markup is taken as words.
import { Marked } from 'marked';

// Elements whose content is never words for a reader: dropped whole, content and all.
const DROP_WHOLE = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'template', 'svg', 'math', 'form', 'select', 'textarea', 'button', 'video', 'audio', 'canvas', 'head', 'title', 'noembed', 'noframes', 'xmp', 'plaintext', 'dialog', 'map']);
// Elements with no end tag.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'figure', 'figcaption', 'table', 'tr', 'dl', 'dt', 'dd', 'address', 'details', 'summary', 'center', 'nav']);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', pound: '£', euro: '€', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ouml: 'ö', uuml: 'ü', auml: 'ä', ccedil: 'ç', ntilde: 'ñ', times: '×', deg: '°', frac12: '½', shy: '' };
export function decodeEntities(s) {
  return String(s).replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(n) || n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '';
      return String.fromCodePoint(n);
    }
    return Object.hasOwn(NAMED, e) ? NAMED[e] : m;
  });
}

// A link that stays a link: https, to a named host, read by a browser as it is written. Any
// other (a script, data, a file, an address of the other system's that means nothing on the
// client's site) keeps its words and loses the link. The address comes back with the marks
// that Markdown reads in a link's address ("(", ")", "[", "]") written as %-codes, so that it
// can stand in a Markdown link and end where it should.
export function safeHttps(href) {
  const h = String(href ?? '').trim();
  if (!/^https:\/\//i.test(h) || /[\s\\<>"'`\u0000-\u001f\u007f]/.test(h) || h.length > 2000) return null;
  try {
    const u = new URL(h);
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) return null;
    return u.href.replace(/[()[\]<>`\\ ]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  } catch { return null; }
}

// Words that Markdown would read as marks are escaped, so that the reader sees them as typed:
// emphasis, code, links, raw HTML, tables, entities, and the addresses that the build would
// otherwise make into links of their own (http://, www., an email address).
const escInline = (s) => s.replace(/([\\`*_[\]<>|~&@])/g, '\\$1').replace(/\b(https?|ftp|mailto):/gi, '$1\\:').replace(/\b(www)\./gi, '$1\\.');
// At a line's start: a heading, a quote, a list item, a heading's underline.
const escLineStart = (s) => s.replace(/^(\s*)([#>+=-])/, '$1\\$2').replace(/^(\s*\d+)([.)])/, '$1\\$2');
// A run of backticks longer than any in the text: a code span or a fence that the text cannot end.
const ticks = (text, least) => { let n = least; for (const m of String(text).matchAll(/`+/g)) n = Math.max(n, m[0].length + 1); return '`'.repeat(n); };

const PLAIN_DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'noscript']);
// Plain words for a field that takes no Markdown (a title, a question): no tag, no link, no
// mark, one line.
export function plainText(s) {
  // A field of plain words is a line or a short paragraph: what lies far beyond that is cut before it is read.
  let t = String(s ?? '').slice(0, 20000);
  // Tags are read as the body's are (tokens below): a broken one goes whole, its words stay.
  const words = [];
  const list = tokens(t, { unended: 'text' });
  for (let k = 0; k < list.length; k++) {
    const x = list[k];
    if (x.text != null) { words.push(x.text); continue; }
    words.push(' ');
    if (PLAIN_DROP.has(x.tag) && !x.end && !x.self) while (++k < list.length && !(list[k].tag === x.tag && list[k].end));
  }
  t = decodeEntities(words.join(''));
  t = t.replace(/!?\[([^\]\n]{0,500})\]\([^()\n]{0,2000}\)/g, '$1'); // [words](address) and ![picture](address): the words alone
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|\s)[*_]([^*_\s][^*_]*?)[*_](?=\s|[.,;:!?]|$)/g, '$1$2');
  return t.replace(/\s+/g, ' ').trim();
}

// ---- HTML to Markdown -------------------------------------------------------------------

// A tag reader that keeps only what this file needs: the name, whether it ends, and href.
//
// A tag is read the way a browser reads one, so that a broken or hostile tag is a tag, and
// dropped, never left as words: "<" then a letter starts a tag, which ends at the first ">"
// outside a quoted value. A quoted value may hold "<" and ">" (an address with a script in
// it, a title with a tag in it), and runs to its closing quote. A value whose quote never
// closes makes a broken tag, which ends at the first ">" after that quote: the tag goes, and
// the words after it stay. "/>" closes no element but a void one, as in a browser. "<" that
// starts no tag ("3 < 4", "<3", "<£5") is words. "</" then something other than a letter,
// and "<!" and "<?", are notes for no reader: dropped to their ">". A tag that no ">" ends
// goes with the rest of the text (a browser shows none of it), unless `unended` says that the
// text is words there (plainText: a field that is often not HTML at all).
//
// The reading only goes forward: what was read is never read again, so a stranger's text
// costs time in proportion to its length, whatever it holds.
const SPACE = /[\t\n\f\r ]/;
function tokens(htmlText, { unended = 'drop' } = {}) {
  const out = [];
  const s = String(htmlText);
  const lastGt = s.lastIndexOf('>');
  // Where the next quote of each kind is, kept as the reading goes forward: each search costs once.
  const nextAt = { '"': -2, "'": -2 };
  const nextQuote = (q, from) => {
    if (nextAt[q] === -1 || nextAt[q] >= from) return nextAt[q];
    nextAt[q] = s.indexOf(q, from);
    return nextAt[q];
  };
  const after = (from) => { const gt = s.indexOf('>', from); return gt === -1 ? s.length : gt + 1; };
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { out.push({ text: s.slice(i) }); break; }
    if (lt > i) out.push({ text: s.slice(i, lt) });
    if (s.startsWith('<!--', lt)) {
      // "<!-->" and "<!--->" end at once; else at "-->" or "--!>", or the text's end.
      if (s.startsWith('<!-->', lt)) { i = lt + 5; continue; }
      if (s.startsWith('<!--->', lt)) { i = lt + 6; continue; }
      const a = s.indexOf('-->', lt + 4);
      const b = s.indexOf('--!>', lt + 4);
      const end = a === -1 ? b : b === -1 ? a : Math.min(a, b);
      i = end === -1 ? s.length : end + (end === b ? 4 : 3);
      continue;
    }
    const c = s[lt + 1] ?? '';
    if (c === '!' || c === '?' || (c === '/' && !/[a-zA-Z]/.test(s[lt + 2] ?? ''))) {
      if (c === '/' && s[lt + 2] === undefined) { out.push({ text: '</' }); i = s.length; continue; }
      i = after(lt + 1);
      continue;
    }
    const closing = c === '/';
    const nameAt = lt + (closing ? 2 : 1);
    if (!/[a-zA-Z]/.test(s[nameAt] ?? '')) { out.push({ text: '<' }); i = lt + 1; continue; }
    // No ">" anywhere after it: a tag that never ends.
    if (lastGt < lt) {
      if (unended === 'text') { out.push({ text: s.slice(lt) }); i = s.length; break; }
      i = s.length; break;
    }
    let j = nameAt;
    while (j < s.length && !SPACE.test(s[j]) && s[j] !== '/' && s[j] !== '>') j++;
    const name = s.slice(nameAt, j).toLowerCase();
    let href = null;
    let ended = false;
    // The attributes: names, "=", values quoted or not, to the ">" that ends the tag.
    while (j < s.length) {
      const ch = s[j];
      if (ch === '>') { ended = true; j += 1; break; }
      if (SPACE.test(ch) || ch === '/') { j++; continue; }
      let k = j;
      while (k < s.length && !SPACE.test(s[k]) && s[k] !== '/' && s[k] !== '>' && (s[k] !== '=' || k === j)) k++;
      const attr = s.slice(j, Math.min(k, j + 64)).toLowerCase();
      j = k;
      while (j < s.length && SPACE.test(s[j])) j++;
      let value = null;
      if (s[j] === '=') {
        j++;
        while (j < s.length && SPACE.test(s[j])) j++;
        const q = s[j];
        if (q === '"' || q === "'") {
          const close = nextQuote(q, j + 1);
          // A quote that never closes: a broken tag, which ends at the first ">" after it.
          if (close === -1) { j = after(j + 1); break; }
          if (attr === 'href' && href === null) value = s.slice(j + 1, close);
          j = close + 1;
        } else {
          let k2 = j;
          while (k2 < s.length && !SPACE.test(s[k2]) && s[k2] !== '>') k2++;
          if (attr === 'href' && href === null) value = s.slice(j, k2);
          j = k2;
        }
      }
      if (attr === 'href' && href === null && value !== null) href = decodeEntities(value); // the first href is the one a browser reads
    }
    i = j;
    if (!ended) continue; // a broken tag: dropped, and nothing of it is words
    // A name a browser would not know is still a tag: it is dropped, and its words stay.
    out.push({ tag: name, end: closing, self: !closing && VOID.has(name), href: closing ? null : href });
  }
  return out;
}

// Where an element that is dropped whole has no end tag, it ends with the block it stands in;
// one that holds no blocks of its own (a script, a frame) ends where the next block starts.
const ENDS_A_DROP = new Set(['p', 'li', 'div', 'blockquote', 'td', 'th', 'section', 'article', 'body']);
const HOLDS_BLOCKS = new Set(['form', 'svg', 'math', 'template', 'dialog', 'map', 'head', 'frameset', 'object']);
const STARTS_A_BLOCK = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'section', 'article', 'hr']);

// Code as written, in a fence that no line of it can close.
const fence = (code) => { const c = code.replace(/^\n+|\n+$/g, ''); if (!c.trim()) return []; const f = ticks(c, 3); return [f, ...c.split('\n'), f, '']; };

export function htmlToMarkdown(htmlText, notes = {}) {
  const list = tokens(htmlText);
  const blocks = []; // finished lines of Markdown
  let parts = []; // the inline text being gathered, in pieces: a piece is never copied again but by its own mark
  let prefix = ''; // the start of the next block: "## ", "- ", "> "
  let quote = 0;
  const lists = []; // 'ul' | 'ol' with a counter
  let link = null; // { href, at }
  let pre = null;
  const marks = []; // open emphasis: { mark, at }
  // The last character written, for the "!" that would make a link a picture.
  const lastPiece = () => { for (let n = parts.length - 1; n >= 0; n--) if (parts[n]) return n; return -1; };
  const closeLink = () => {
    if (!link) return;
    while (marks.length && marks.at(-1).at > link.at) close(marks.at(-1).mark);
    const words = parts.slice(link.at + 1).join('');
    parts.length = link.at;
    parts.push(words.trim() ? `[${words}](${link.href})` : words);
    link = null;
  };
  // A few at a time: deeper nesting says nothing more to a reader, and would cost a pass over the line for each.
  const open = (mark) => { if (marks.length < 6) { marks.push({ mark, at: parts.length }); parts.push(''); } };
  // An emphasis is written only round words, with no blank inside its marks; with nothing in it, it goes.
  // Marks opened inside it close with it, and so does a link that it would cut in two.
  function close(mark) {
    const k = marks.findLastIndex((m) => m.mark === mark);
    if (k === -1) return;
    while (marks.length - 1 > k) close(marks.at(-1).mark);
    const { at } = marks.pop();
    if (link && link.at > at) closeLink();
    let inner = parts.slice(at + 1).join('');
    parts.length = at;
    const lead = inner.slice(0, inner.length - inner.trimStart().length);
    const trail = inner.slice(inner.trimEnd().length);
    inner = inner.trim();
    if (!inner) { parts.push(lead); return; }
    if (mark === '`') {
      inner = inner.replace(/\\([\\`*_[\]<>|~&@:.])/g, '$1');
      const t = ticks(inner, 1);
      const pad = inner.startsWith('`') || inner.endsWith('`') ? ' ' : '';
      parts.push(`${lead}${t}${pad}${inner}${pad}${t}${trail}`);
      return;
    }
    parts.push(`${lead}${mark}${inner}${mark}${trail}`);
  }
  let inItem = false;
  const flush = () => {
    closeLink();
    while (marks.length) close(marks.at(-1).mark);
    const words = parts.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
    if (words) {
      const q = '> '.repeat(quote);
      words.split('\n').forEach((w, n) => blocks.push(q + (n === 0 ? prefix : prefix.replace(/\S/g, ' ')) + escLineStart(w)));
      // Items of one list stand line under line, so that the list stays tight.
      if (!inItem) blocks.push(quote ? '>'.repeat(quote) : '');
      inItem = false; prefix = '';
    }
    parts = []; // with no words yet, a heading's or an item's start waits for them
  };
  const end = () => { flush(); inItem = false; prefix = ''; };
  for (let k = 0; k < list.length; k++) {
    const t = list[k];
    if (pre) { // inside <pre>: the words as they stand, tags left out
      if (t.tag === 'pre' && t.end) { blocks.push(...fence(pre.join(''))); pre = null; } else if (t.text != null) pre.push(decodeEntities(t.text));
      continue;
    }
    if (t.text != null) { parts.push(escInline(decodeEntities(t.text).replace(/\s+/g, ' '))); continue; }
    if (DROP_WHOLE.has(t.tag) && !t.end && !t.self) {
      let depth = 1, inside = 0;
      while (depth && ++k < list.length) {
        const x = list[k];
        if (x.tag === t.tag) depth += x.end ? -1 : x.self ? 0 : 1;
        else if (!x.end && STARTS_A_BLOCK.has(x.tag) && !HOLDS_BLOCKS.has(t.tag)) { k -= 1; break; }
        else if (ENDS_A_DROP.has(x.tag) && !x.self) { if (!x.end) inside += 1; else if (inside) inside -= 1; else { k -= 1; break; } }
      }
      notes.dropped = (notes.dropped || 0) + 1;
      continue;
    }
    if (DROP_WHOLE.has(t.tag)) { notes.dropped = (notes.dropped || 0) + (t.end ? 0 : 1); continue; }
    switch (t.tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        end(); if (!t.end) prefix = `${'#'.repeat(Math.min(4, Math.max(2, Number(t.tag[1]))))} `; break;
      case 'ul': case 'ol':
        end();
        if (t.end) { lists.pop(); if (!lists.length) blocks.push(quote ? '>'.repeat(quote) : ''); } else lists.push({ kind: t.tag, n: 0 });
        break;
      case 'li':
        end();
        if (!t.end) { const l = lists.at(-1) || { kind: 'ul', n: 0 }; l.n += 1; prefix = `${'   '.repeat(Math.min(1, Math.max(0, lists.length - 1)))}${l.kind === 'ol' ? `${l.n}. ` : '- '}`; inItem = true; }
        break;
      case 'blockquote':
        end(); quote = Math.max(0, quote + (t.end ? -1 : 1));
        if (t.end) { while (blocks.length && /^>*$/.test(blocks.at(-1))) blocks.pop(); blocks.push(quote ? '>'.repeat(quote) : ''); }
        break;
      case 'br': parts.push('\n'); break;
      case 'hr': flush(); break;
      case 'pre': flush(); if (!t.end) pre = []; break;
      case 'strong': case 'b': if (t.end) close('**'); else open('**'); break;
      case 'em': case 'i': if (t.end) close('*'); else open('*'); break;
      case 'code': if (t.end) close('`'); else open('`'); break;
      case 'td': case 'th': if (!t.end && parts.join('').trim()) parts.push(' · '); break;
      case 'img': notes.pictures = (notes.pictures || 0) + 1; break;
      case 'a':
        if (!t.end && !t.self) {
          closeLink();
          const href = safeHttps(t.href);
          if (t.href && !href) notes.links = (notes.links || 0) + 1;
          if (href) {
            // "!" just before a link would make it a picture.
            const n = lastPiece();
            if (n !== -1 && parts[n].endsWith('!')) parts[n] = `${parts[n].slice(0, -1)}\\!`;
            link = { href, at: parts.length };
            parts.push('[');
          }
        } else if (t.end) closeLink();
        break;
      default:
        if (BLOCK.has(t.tag)) flush();
    }
  }
  if (pre) blocks.push(...fence(pre.join('')));
  end();
  return tidy(blocks.join('\n'));
}

// ---- Markdown that came from outside -----------------------------------------------------

// Markdown is read by the same library the build uses, into HTML, and that HTML is cleaned like
// any other. So a link, a picture or a block of code is found exactly where the build would
// find one, and what comes back is Markdown written afresh, in which nothing of the outside
// text's own marks is left to be read a second time.
export function cleanMarkdown(md, notes = {}) {
  const text = String(md ?? '').replace(/\r\n?/g, '\n');
  let htmlText;
  try { htmlText = new Marked({ gfm: true, breaks: false }).parse(text, { async: false }); } catch { htmlText = `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`; }
  return htmlToMarkdown(htmlText, notes);
}

// Trailing blanks go; a line at a time, since one pattern over a long run of blanks costs a pass for each.
const tidy = (md) => md.split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

// Is this text HTML? Block tags at the start of a line say so; a stray <b> in Markdown does not.
export const looksLikeHtml = (s) => /<(p|div|h[1-6]|ul|ol|li|blockquote|article|section|br|table)\b[^>]*>/i.test(String(s ?? '')) && (String(s).match(/<\/?(p|div|h[1-6]|ul|ol|li|blockquote|article|section|table)\b/gi) || []).length >= 2;

// A body, cleaned, as Markdown. `format` is "html", "markdown", or left out to be told from the text.
export function cleanBody(body, format, notes = {}) {
  const asHtml = format === 'html' || (format !== 'markdown' && looksLikeHtml(body));
  notes.format = asHtml ? 'html' : 'markdown';
  return asHtml ? htmlToMarkdown(body, notes) : cleanMarkdown(body, notes);
}
