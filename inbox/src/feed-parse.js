// An expert's article feed, read: RSS 2.0, Atom or JSON Feed, made into a list
// of plain items. Nothing here fetches, cleans or keeps anything: the pickup
// (feed-pickup.js) fetches the feed, and every item goes through the inbox's
// own path (the core's cleaning, a trial build, the hold, the credit), as a
// hand-over from Yomli does.
//
//   parseFeed(text) -> { kind: 'rss' | 'atom' | 'json', title, items: [item] }
//   item: { key, title, html, summary, published, updated, link, tags }
//           key: the item's own id (guid, id), else its link; null if it has neither
//           html: the body as HTML (a text-only body is escaped into paragraphs)
//
// A feed is a stranger's text. The reader is built for that:
//   - no recursion: elements are read with a stack, at most MOST_DEPTH deep and
//     MOST_ELEMENTS in all, and a feed past either is refused (FeedError);
//   - no entity of a document type is ever expanded (an "entity bomb" is words);
//     only XML's five and numbered characters are read;
//   - JSON is parsed by the platform, and only the fields named below are read,
//     each as a string of bounded length: nothing nested is walked.
// It runs where a Worker runs (no DOM, no Node module) and on this machine.

export class FeedError extends Error {}

export const MOST_DEPTH = 64;
export const MOST_ELEMENTS = 60000;
export const MOST_ITEMS = 200;
const MOST_FIELD = 400000; // an article's body: the core takes at most this many characters
const MOST_SHORT = 4000;

// ---- XML ------------------------------------------------------------------------

const XML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function xmlText(s) {
  return s.replace(/&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|lt|gt|amp|quot|apos);/g, (m, e) => {
    if (e[0] !== '#') return XML_ENTITIES[e];
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(n) || n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '';
    return String.fromCodePoint(n);
  });
}

const ATTR = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
function attrsOf(s) {
  const out = {};
  for (const m of s.matchAll(ATTR)) {
    const name = m[1];
    if (Object.hasOwn(out, name)) continue;
    out[name] = xmlText(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

// The first character of a name, as the tag pattern below takes it: [A-Za-z_].
const isNameStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

// The element tree of an XML text: { name, attrs, children: [element | string] }.
// Strings are character data, entities read. Throws FeedError on what it will not read.
export function readXml(text) {
  const s = String(text);
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  let count = 0;
  let i = 0;
  const lastGt = s.lastIndexOf('>');
  const top =() => stack[stack.length - 1];
  const addText = (t) => { if (t) top().children.push(t); };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { addText(xmlText(s.slice(i))); break; }
    if (lt > i) addText(xmlText(s.slice(i, lt)));
    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      if (end === -1) throw new FeedError('a CDATA section is not closed');
      addText(s.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end === -1) throw new FeedError('a comment is not closed');
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end === -1) throw new FeedError('a processing instruction is not closed');
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', lt)) {
      // A document type, with or without its own list of entities: skipped, never read.
      let j = lt + 2;
      let inSubset = false;
      for (; j < s.length; j++) {
        const c = s[j];
        if (c === '[') inSubset = true;
        else if (c === ']') inSubset = false;
        else if (c === '>' && !inSubset) break;
      }
      if (j >= s.length) throw new FeedError('a document type is not closed');
      i = j + 1;
      continue;
    }
    // A "<" that starts neither an end tag nor a name is character data. It is told from its
    // next character alone: looking for a ">" first, from every such "<" to the end of the
    // text, read a feed of "<" in time that grew with the square of its length.
    const next = s.charCodeAt(lt + 1);
    if (next !== 47 /* / */ && !isNameStart(next)) {
      if (lastGt < lt) throw new FeedError('a tag is not closed');
      addText('<');
      i = lt + 1;
      continue;
    }
    const gt = s.indexOf('>', lt);
    if (gt === -1) throw new FeedError('a tag is not closed');
    const inner = s.slice(lt + 1, gt);
    if (inner[0] === '/') {
      const name = inner.slice(1).trim();
      // Close to the matching open element; an end tag that matches none is passed over.
      let at = stack.length - 1;
      while (at > 0 && stack[at].name !== name) at--;
      if (at > 0) stack.length = at;
      i = gt + 1;
      continue;
    }
    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const m = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(body);
    if (!m) { addText('<'); i = lt + 1; continue; }
    count += 1;
    if (count > MOST_ELEMENTS) throw new FeedError(`the feed has more than ${MOST_ELEMENTS} elements`);
    const element = { name: m[1], attrs: attrsOf(m[2]), children: [] };
    top().children.push(element);
    if (!selfClosing) {
      if (stack.length > MOST_DEPTH) throw new FeedError(`the feed nests elements more than ${MOST_DEPTH} deep`);
      stack.push(element);
    }
    i = gt + 1;
  }
  return root;
}

const local = (name) => name.slice(name.indexOf(':') + 1);
const kids = (el) => el.children.filter((c) => typeof c !== 'string');
const child = (el, ...names) => kids(el).find((c) => names.includes(c.name)) || null;
const childLocal = (el, name) => kids(el).find((c) => local(c.name) === name) || null;
// The text of an element and all inside it, without the tags.
function textOf(el) {
  if (!el) return '';
  let out = '';
  const todo = [el];
  while (todo.length) {
    const n = todo.pop();
    if (typeof n === 'string') { out += n; if (out.length > MOST_FIELD) break; continue; }
    for (let k = n.children.length - 1; k >= 0; k--) todo.push(n.children[k]);
  }
  return out.slice(0, MOST_FIELD);
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// An element's children written back as HTML: Atom's type="xhtml". The inbox's cleaning reads it after.
function htmlOf(el) {
  let out = '';
  const todo = [...el.children].reverse().map((n) => ({ n }));
  while (todo.length) {
    const { n, close } = todo.pop();
    if (close) { out += `</${close}>`; continue; }
    if (typeof n === 'string') { out += escapeHtml(n); continue; }
    const name = local(n.name);
    const attrs = Object.entries(n.attrs).filter(([k]) => !/^xmlns/.test(k)).map(([k, v]) => ` ${local(k)}="${escapeHtml(v)}"`).join('');
    out += `<${name}${attrs}>`;
    todo.push({ close: name });
    for (let k = n.children.length - 1; k >= 0; k--) todo.push({ n: n.children[k] });
    if (out.length > MOST_FIELD) break;
  }
  return out.slice(0, MOST_FIELD);
}

// Plain text as HTML paragraphs.
const textToHtml = (t) => String(t).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');

const short = (s, n = MOST_SHORT) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// An Atom text construct (title, summary, content) as HTML, by its type.
function atomHtml(el) {
  if (!el) return '';
  const type = (el.attrs.type || 'text').toLowerCase();
  if (type === 'xhtml') {
    const div = kids(el).find((c) => local(c.name) === 'div');
    return div ? htmlOf(div) : htmlOf(el);
  }
  const t = textOf(el);
  return type === 'html' || type === 'text/html' ? t : textToHtml(t);
}
const atomText = (el) => {
  if (!el) return '';
  const type = (el.attrs.type || 'text').toLowerCase();
  // An html title holds markup as text: the inbox reads only its words (plainText).
  return type === 'xhtml' ? htmlOf(el) : textOf(el);
};

// An RSS field that holds HTML: escaped or in CDATA, as it should be, or written as tags
// where a feed did not escape it (then the tags are read as elements, and written back).
const htmlField = (el) => (el && kids(el).length ? htmlOf(el) : textOf(el));

function rssItem(el) {
  const guid = child(el, 'guid');
  const link = textOf(child(el, 'link')).trim();
  const encoded = child(el, 'content:encoded') || childLocal(el, 'encoded');
  const description = htmlField(child(el, 'description'));
  const html = encoded ? htmlField(encoded) : description;
  return {
    key: short(textOf(guid), 2000) || link || null,
    title: short(textOf(child(el, 'title')), 1000),
    html,
    summary: encoded ? short(description) : '',
    published: short(textOf(child(el, 'pubDate') || child(el, 'dc:date') || childLocal(el, 'date')), 100),
    updated: short(textOf(child(el, 'atom:updated') || child(el, 'dcterms:modified')), 100),
    link,
    tags: kids(el).filter((c) => c.name === 'category').map((c) => short(textOf(c), 100)).filter(Boolean).slice(0, 20),
  };
}

function atomEntry(el) {
  const links = kids(el).filter((c) => local(c.name) === 'link');
  const alternate = links.find((l) => !l.attrs.rel || l.attrs.rel === 'alternate') || links[0];
  const content = childLocal(el, 'content');
  const summary = childLocal(el, 'summary');
  // Content given only by an address (src) is not fetched: the summary stands in.
  const body = content && !content.attrs.src ? atomHtml(content) : atomHtml(summary);
  return {
    key: short(textOf(childLocal(el, 'id')), 2000) || alternate?.attrs.href || null,
    title: short(atomText(childLocal(el, 'title')), 1000),
    html: body,
    summary: content && summary ? short(atomText(summary)) : '',
    published: short(textOf(childLocal(el, 'published') || childLocal(el, 'issued')), 100),
    updated: short(textOf(childLocal(el, 'updated') || childLocal(el, 'modified')), 100),
    link: alternate?.attrs.href || '',
    tags: kids(el).filter((c) => local(c.name) === 'category').map((c) => short(c.attrs.label || c.attrs.term || textOf(c), 100)).filter(Boolean).slice(0, 20),
  };
}

// ---- JSON Feed ----------------------------------------------------------------------

const str = (v, n = MOST_SHORT) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

function jsonItem(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
  const html = str(it.content_html, MOST_FIELD) || (str(it.content_text, MOST_FIELD) ? textToHtml(str(it.content_text, MOST_FIELD)) : '');
  return {
    key: short(str(it.id, 2000), 2000) || str(it.url, 2000) || null,
    title: short(str(it.title, 1000), 1000),
    html,
    summary: short(str(it.summary)),
    published: short(str(it.date_published, 100), 100),
    updated: short(str(it.date_modified, 100), 100),
    link: str(it.url, 2000),
    tags: Array.isArray(it.tags) ? it.tags.slice(0, 20).map((t) => short(str(t, 100), 100)).filter(Boolean) : [],
  };
}

// ---- the feed -------------------------------------------------------------------------

export function parseFeed(text) {
  const s = String(text).replace(/^﻿/, '');
  const start = s.trimStart()[0];
  if (start === '{') {
    let data;
    try { data = JSON.parse(s); } catch (e) { throw new FeedError(`the feed is not JSON that can be read: ${short(e.message, 200)}`); }
    if (!data || typeof data !== 'object' || !/^https?:\/\/jsonfeed\.org\/version\//.test(str(data.version, 200))) throw new FeedError('the JSON is not a JSON Feed (its "version" names no jsonfeed.org version)');
    if (!Array.isArray(data.items)) throw new FeedError('the JSON Feed has no list of items');
    return { kind: 'json', title: short(str(data.title, 300), 300), items: data.items.slice(0, MOST_ITEMS).map(jsonItem).filter(Boolean) };
  }
  if (start !== '<') throw new FeedError('the answer is neither XML nor JSON');
  const root = readXml(s);
  const top = kids(root)[0];
  if (!top) throw new FeedError('the XML has no element');
  if (local(top.name) === 'rss') {
    const channel = child(top, 'channel');
    if (!channel) throw new FeedError('the RSS feed has no channel');
    return { kind: 'rss', title: short(textOf(child(channel, 'title')), 300), items: kids(channel).filter((c) => c.name === 'item').slice(0, MOST_ITEMS).map(rssItem) };
  }
  if (local(top.name) === 'feed') {
    return { kind: 'atom', title: short(atomText(childLocal(top, 'title')), 300), items: kids(top).filter((c) => local(c.name) === 'entry').slice(0, MOST_ITEMS).map(atomEntry) };
  }
  throw new FeedError(`the XML is not a feed this reads (RSS 2.0, Atom or JSON Feed): its first element is <${short(top.name, 40)}>`);
}

// A feed's date (RFC 822 in RSS, RFC 3339 in Atom and JSON Feed) as an ISO time, or null.
export function feedDate(s) {
  const t = String(s ?? '').trim();
  if (!t) return null;
  // RSS writes zones by name; the platform reads GMT and UT, and these.
  const zoned = t.replace(/\b(EST|EDT|CST|CDT|MST|MDT|PST|PDT)$/, (z) => ({ EST: '-0500', EDT: '-0400', CST: '-0600', CDT: '-0500', MST: '-0700', MDT: '-0600', PST: '-0800', PDT: '-0700' })[z]);
  const ms = Date.parse(zoned);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (d.getUTCFullYear() < 1990 || d.getUTCFullYear() > 2200) return null;
  return d.toISOString();
}
