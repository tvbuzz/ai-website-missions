// What a page of an old site holds, read from its HTML without a browser: its title and
// description, its canonical address, its headings, its links (and where on the page each
// stands: the menu, the header, the footer or the page's own words), its blocks of words, and
// its structured data. Old sites are rarely well formed, so nothing here throws: what cannot be
// read as markup is taken as words.
import { decodeEntities } from '../../core/foundation/inbound/clean.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'svg', 'xmp']);
// Blocks of words: each is kept as one piece of text, under the heading it stands under.
const BLOCK = new Set(['p', 'li', 'tr', 'dd', 'dt', 'address', 'blockquote', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'cite', 'caption', 'pre', 'label', 'summary']);
// Elements that break a line of words without being a block of their own.
const BREAKS = new Set(['br', 'div', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'main', 'ul', 'ol', 'table', 'form', 'hr']);
const ZONE_TAGS = { nav: 'nav', header: 'header', footer: 'footer', aside: 'aside', main: 'main' };
// An old site's divs often say what they are only in their id or class.
const ZONE_WORDS = [['footer', /(^|[\s_-])(footer|site-?info|colophon|copyright)([\s_-]|$)/i], ['nav', /(^|[\s_-])(nav|navbar|navigation|menu|topmenu|mainmenu|breadcrumbs?)([\s_-]|$)/i], ['header', /(^|[\s_-])(masthead|site-?header|header|banner|topbar)([\s_-]|$)/i], ['aside', /(^|[\s_-])(sidebar|widget-?area)([\s_-]|$)/i]];

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
function attrsOf(s) {
  const a = {};
  for (const m of s.matchAll(ATTR)) { const k = m[1].toLowerCase(); if (!(k in a)) a[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''); }
  return a;
}

export const squash = (s) => String(s ?? '').replace(/[  -​  　]/g, ' ').replace(/\s+/g, ' ').trim();

// Cloudflare's email obfuscation hides each address behind a code in the page (data-cfemail),
// which a browser's script turns back into the address. The code is the address, each byte
// XOR'd with the first: it is read back here, as the browser would.
export function cfDecode(hex) {
  try {
    const key = parseInt(hex.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    return decodeURIComponent(escape(out));
  } catch { return ''; }
}
// Each hidden address is found by its code, then its element's start and end are looked for
// near it: a page of unclosed tags costs no more than its length.
function unhideEmails(s) {
  if (!s.includes('cfemail') && !s.includes('/cdn-cgi/l/email-protection')) return s;
  const out = [];
  let from = 0;
  const closes = { span: { from: -1, at: -1 }, a: { from: -1, at: -1 } }; // the last search for each closing tag
  const closeAfter = (t, k) => {
    const c = closes[t];
    if (c.from >= 0 && c.from <= k && (c.at === -1 || c.at >= k)) return c.at;
    const at = indexOfCi(s, `</${t}>`, k);
    closes[t] = { from: k, at };
    return at;
  };
  for (let k = s.indexOf('data-cfemail="', from); k !== -1; k = s.indexOf('data-cfemail="', k + 1)) {
    const near = Math.max(from, k - 2000);
    const back = s.slice(near, k).lastIndexOf('<');
    const lt = back === -1 ? -1 : near + back;
    const tag = lt === -1 ? null : /^<(span|a)\b/i.exec(s.slice(lt, lt + 6))?.[1]?.toLowerCase();
    if (!tag || s.slice(lt, k).includes('>')) continue;
    const hex = /^data-cfemail="([0-9a-f]{1,1000})"/i.exec(s.slice(k, k + 1100))?.[1];
    const ahead = s.slice(k, k + 2000).indexOf('>');
    if (!hex || ahead === -1) continue;
    const gt = k + ahead;
    const end = closeAfter(tag, gt);
    if (end === -1) continue;
    out.push(s.slice(from, lt), cfDecode(hex));
    from = end + tag.length + 3;
    k = from - 1;
  }
  out.push(s.slice(from));
  return out.join('').replace(/href="\/cdn-cgi\/l\/email-protection#([0-9a-f]+)"/gi, (m, hex) => `href="mailto:${cfDecode(hex)}"`);
}
// indexOf, with no regard to capitals in the text.
function indexOfCi(s, what, from) {
  const re = new RegExp(what.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi');
  re.lastIndex = from;
  return re.exec(s)?.index ?? -1;
}

export function readPage(htmlText, baseUrl) {
  const s = unhideEmails(String(htmlText ?? ''));
  const page = { lang: null, title: '', description: '', canonical: null, robots: '', meta: {}, headings: [], links: [], blocks: [], jsonld: [], images: [], forms: 0, words: 0 };
  // Open elements: { tag, zone, at }, at being the zone it stands in. A page of open tags costs
  // no more than its length: the zone, whether the body is open and which tags are open are kept
  // as elements open and close, never found by walking the stack.
  const stack = [];
  const open = new Map(); // tag -> how many are open
  const opened = (e) => { stack.push(e); open.set(e.tag, (open.get(e.tag) || 0) + 1); };
  const closeFrom = (k) => { for (let n = k; n < stack.length; n++) open.set(stack[n].tag, open.get(stack[n].tag) - 1); stack.length = k; };
  let text = []; // the words of the block being read
  let wordy = false; // whether text holds anything but white space
  const say = (w) => { text.push(w); if (!wordy && /[^\s\u200b]/.test(w)) wordy = true; };
  let blockTag = null;
  let lastHeading = '';
  let link = null; // { href, text: [], zone }
  const zoneNow = () => stack.at(-1)?.at || 'body';
  const inBody = () => open.get('body') > 0 || !(open.get('head') > 0);
  const endBlock = () => {
    const t = squash(text.join(''));
    text = [];
    wordy = false;
    if (!t) { blockTag = null; return; }
    const tag = blockTag || 'text';
    if (/^h[1-6]$/.test(tag)) { page.headings.push({ level: Number(tag[1]), text: t, zone: zoneNow() }); lastHeading = t; }
    page.blocks.push({ tag, text: t, under: /^h[1-6]$/.test(tag) ? null : lastHeading, zone: zoneNow() });
    blockTag = null;
  };
  let base = baseUrl;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { if (inBody()) say(decodeEntities(s.slice(i))); break; }
    if (lt > i && inBody()) { const w = decodeEntities(s.slice(i, lt)); say(w); if (link) link.text.push(w); }
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e === -1 ? s.length : e + 3; continue; }
    if (s[lt + 1] === '!' || s[lt + 1] === '?') { const e = s.indexOf('>', lt); i = e === -1 ? s.length : e + 1; continue; }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/.exec(s.slice(lt, lt + 16000));
    if (!m) { if (inBody()) say('<'); i = lt + 1; continue; }
    i = lt + m[0].length;
    const tag = m[2].toLowerCase();
    const closing = m[1] === '/';
    if (closing) {
      if (BLOCK.has(tag) || BREAKS.has(tag)) { if (BLOCK.has(tag) || blockTag === null) endBlock(); else say(' '); }
      if (tag === 'a' && link) {
        page.links.push({ href: link.href, text: squash(link.text.join('')), zone: link.zone, rel: link.rel });
        link = null;
      }
      if (open.get(tag) > 0) closeFrom(stack.findLastIndex((e) => e.tag === tag));
      continue;
    }
    const a = attrsOf(m[3]);
    if (RAW.has(tag) && !m[4]) {
      const closer = new RegExp(`</${tag}`, 'gi');
      closer.lastIndex = i;
      const end = closer.exec(s)?.index ?? -1;
      const inner = end === -1 ? s.slice(i) : s.slice(i, end);
      i = end === -1 ? s.length : (s.indexOf('>', end) + 1 || s.length);
      if (tag === 'title' && !page.title) page.title = squash(decodeEntities(inner));
      if (tag === 'script' && /ld\+json/i.test(a.type || '')) {
        try { const j = JSON.parse(inner.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '')); page.jsonld.push(...(Array.isArray(j) ? j : [j])); } catch { page.jsonld.push({ unreadable: true }); }
      }
      continue;
    }
    if (tag === 'base' && a.href) { try { base = new URL(a.href, baseUrl).href; } catch { /* keep */ } }
    if (tag === 'html' && a.lang) page.lang = a.lang.trim();
    if (tag === 'meta') {
      const key = (a.name || a.property || a['http-equiv'] || '').toLowerCase();
      if (key && a.content != null) page.meta[key] = squash(a.content);
      if (key === 'description') page.description = squash(a.content);
      if (key === 'robots') page.robots = (a.content || '').toLowerCase();
      continue;
    }
    if (tag === 'link') {
      const rel = (a.rel || '').toLowerCase().split(/\s+/);
      if (rel.includes('canonical') && a.href) { try { page.canonical = new URL(a.href, base).href; } catch { /* none */ } }
      if (rel.includes('alternate') && a.href && /rss|atom|feed/.test(a.type || '')) { try { (page.feeds ||= []).push(new URL(a.href, base).href); } catch { /* none */ } }
      continue;
    }
    if (tag === 'img') { if (inBody()) page.images.push({ src: a.src || '', alt: squash(a.alt || ''), zone: zoneNow() }); continue; }
    if (tag === 'form') page.forms += 1;
    if (VOID.has(tag) || m[4]) { if (tag === 'br' || tag === 'hr') say(' '); continue; }
    let zone = ZONE_TAGS[tag] || null;
    if (!zone && /^(div|section|ul|ol|table|td|span|p|aside)$/.test(tag)) {
      const words = `${a.id || ''} ${a.class || ''} ${a.role || ''}`;
      for (const [z, re] of ZONE_WORDS) if (re.test(words)) { zone = z; break; }
      if (/\bcontentinfo\b/.test(a.role || '')) zone = 'footer';
      if (/\bnavigation\b/.test(a.role || '')) zone = 'nav';
    }
    opened({ tag, zone, at: zone || zoneNow() });
    if (BLOCK.has(tag)) { endBlock(); blockTag = tag; } else if (BREAKS.has(tag)) { if (blockTag === null) endBlock(); else say(' '); }
    // A table's row is one block, its cells set apart.
    if ((tag === 'td' || tag === 'th') && wordy) say(' · ');
    if (tag === 'a' && a.href != null) {
      let href = null;
      try { href = new URL(a.href.trim(), base).href; } catch { href = null; }
      if (link) page.links.push({ href: link.href, text: squash(link.text.join('')), zone: link.zone, rel: link.rel });
      link = href ? { href, text: [], zone: zoneNow(), rel: (a.rel || '').toLowerCase() } : null;
      if (link && a.title && !squash(a['aria-label'] || '')) link.title = a.title;
    }
  }
  endBlock();
  if (link) page.links.push({ href: link.href, text: squash(link.text.join('')), zone: link.zone, rel: link.rel });
  page.words = page.blocks.filter((b) => !['nav', 'header', 'footer', 'aside'].includes(b.zone)).reduce((n, b) => n + b.text.split(' ').length, 0);
  return page;
}

// The page's own words, without its menu, header, footer and sidebars: what makes two
// addresses the same page.
export const ownWords = (page) => page.blocks.filter((b) => !['nav', 'header', 'footer', 'aside'].includes(b.zone)).map((b) => b.text).join('\n');

// Every node of the page's structured data, flattened: @graph opened, nested objects walked.
export function nodesOf(jsonld) {
  const out = [];
  const walk = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, depth + 1)); return; }
    if (o['@type']) out.push(o);
    for (const [k, v] of Object.entries(o)) if (k !== '@context' && v && typeof v === 'object') walk(v, depth + 1);
  };
  walk(jsonld);
  return out;
}
export const typesOf = (node) => [].concat(node?.['@type'] || []).map(String);
