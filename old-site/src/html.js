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
const unhideEmails = (s) => (s.includes('cfemail') || s.includes('/cdn-cgi/l/email-protection')
  ? s.replace(/<(span|a)\b[^>]*\bdata-cfemail="([0-9a-f]+)"[^>]*>[\s\S]*?<\/\1>/gi, (m, t, hex) => cfDecode(hex))
    .replace(/href="\/cdn-cgi\/l\/email-protection#([0-9a-f]+)"/gi, (m, hex) => `href="mailto:${cfDecode(hex)}"`)
  : s);

export function readPage(htmlText, baseUrl) {
  const s = unhideEmails(String(htmlText ?? ''));
  const page = { lang: null, title: '', description: '', canonical: null, robots: '', meta: {}, headings: [], links: [], blocks: [], jsonld: [], images: [], forms: 0, words: 0 };
  const stack = []; // open elements: { tag, zone }
  let text = []; // the words of the block being read
  let blockTag = null;
  let lastHeading = '';
  let link = null; // { href, text: [], zone }
  const zoneNow = () => { for (let n = stack.length - 1; n >= 0; n--) if (stack[n].zone) return stack[n].zone; return 'body'; };
  const inBody = () => stack.some((e) => e.tag === 'body') || !stack.some((e) => e.tag === 'head');
  const endBlock = () => {
    const t = squash(text.join(''));
    text = [];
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
    if (lt === -1) { if (inBody()) text.push(decodeEntities(s.slice(i))); break; }
    if (lt > i && inBody()) { const w = decodeEntities(s.slice(i, lt)); text.push(w); if (link) link.text.push(w); }
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e === -1 ? s.length : e + 3; continue; }
    if (s[lt + 1] === '!' || s[lt + 1] === '?') { const e = s.indexOf('>', lt); i = e === -1 ? s.length : e + 1; continue; }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/.exec(s.slice(lt, lt + 16000));
    if (!m) { if (inBody()) text.push('<'); i = lt + 1; continue; }
    i = lt + m[0].length;
    const tag = m[2].toLowerCase();
    const closing = m[1] === '/';
    if (closing) {
      if (BLOCK.has(tag) || BREAKS.has(tag)) { if (BLOCK.has(tag) || blockTag === null) endBlock(); else text.push(' '); }
      if (tag === 'a' && link) {
        page.links.push({ href: link.href, text: squash(link.text.join('')), zone: link.zone, rel: link.rel });
        link = null;
      }
      const k = stack.findLastIndex((e) => e.tag === tag);
      if (k !== -1) stack.length = k;
      continue;
    }
    const a = attrsOf(m[3]);
    if (RAW.has(tag) && !m[4]) {
      const end = s.toLowerCase().indexOf(`</${tag}`, i);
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
    if (VOID.has(tag) || m[4]) { if (tag === 'br' || tag === 'hr') text.push(' '); continue; }
    let zone = ZONE_TAGS[tag] || null;
    if (!zone && /^(div|section|ul|ol|table|td|span|p|aside)$/.test(tag)) {
      const words = `${a.id || ''} ${a.class || ''} ${a.role || ''}`;
      for (const [z, re] of ZONE_WORDS) if (re.test(words)) { zone = z; break; }
      if (/\bcontentinfo\b/.test(a.role || '')) zone = 'footer';
      if (/\bnavigation\b/.test(a.role || '')) zone = 'nav';
    }
    stack.push({ tag, zone });
    if (BLOCK.has(tag)) { endBlock(); blockTag = tag; } else if (BREAKS.has(tag)) { if (blockTag === null) endBlock(); else text.push(' '); }
    // A table's row is one block, its cells set apart.
    if ((tag === 'td' || tag === 'th') && squash(text.join(''))) text.push(' · ');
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
