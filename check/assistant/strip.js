// A stripped copy of a built site: the same pages, layout, links and files, with the facts
// taken out. Used once per test to show that the test measures something: an assistant asked
// the same questions of the stripped copy must score far lower, or the score was never about
// what the site says.
//
// What is taken out:
//   - every word of text a reader sees or a machine reads: page text, titles, descriptions,
//     picture text, labels, the JSON-LD's values, the feeds, llms.txt and pictures' text. Each
//     word becomes a filler word of about the same length ("lorem", "ipsum", ...), each digit 0;
//   - the meaning in the addresses: every page and file gets a neutral path (/page-1/,
//     /assets/file-1.svg), and every link, feed entry and sitemap line follows it. A path such as
//     /energy-audit/ would otherwise tell an assistant what the business does;
//   - the meaning in addresses on other hosts: a link to another site keeps that site's host
//     name, which tells an assistant what kind of link it is (a profile, a register), and loses
//     the rest, which becomes a neutral path (/link-1). A profile address such as
//     /company/larkfield-energy-audits would otherwise carry the business's name and trade.
//     The same address always becomes the same one, so a sameAs on every page still agrees.
//     The addresses of a format's own vocabulary (schema.org, the W3C, the feed formats) stay;
//   - email addresses and phone numbers in links; photos and drawn pictures, which become a
//     one-pixel image of the same format.
// What stays: the site's own address (its host name), the host names of other sites, the HTML
// structure, classes, styles and scripts, so the pages look and behave the same.
import fs from 'node:fs';
import path from 'node:path';

const FILLER = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit', 'sed', 'do', 'eiusmod', 'tempor', 'incididunt', 'ut', 'labore', 'et', 'dolore', 'magna', 'aliqua', 'enim', 'ad', 'minim', 'veniam', 'quis', 'nostrud', 'exercitation', 'ullamco', 'laboris', 'nisi', 'aliquip', 'ex', 'ea', 'commodo', 'consequat'];
const byLength = new Map();
for (const w of FILLER) { if (!byLength.has(w.length)) byLength.set(w.length, []); byLength.get(w.length).push(w); }

// One word for another of about the same length, chosen by a counter so a copy is the same
// every time it is made. The capital letter of the first letter is kept.
export function fillerFor(word, n) {
  let len = Math.min(Math.max(word.length, 2), 12);
  while (!byLength.has(len) && len > 2) len -= 1;
  const list = byLength.get(len) || FILLER;
  const w = list[n % list.length];
  return /^\p{Lu}/u.test(word) ? w[0].toUpperCase() + w.slice(1) : w;
}

// Replace the words and digits of a piece of text, leaving HTML entities as they are.
export function stripText(text, counter = { n: 0 }) {
  return String(text).replace(/&#?\w+;|[\p{L}\p{M}'’]+|\p{N}+/gu, (t) => {
    if (t.startsWith('&') && t.endsWith(';')) return t;
    if (/^\p{N}+$/u.test(t)) return '0'.repeat(t.length);
    counter.n += 1;
    return fillerFor(t, counter.n);
  });
}

// JSON (JSON-LD, the JSON feed): every string value but the "@" keys' and the addresses, every
// number made 0, every date the same date. Addresses keep their host and take the new paths.
export function stripJson(value, rewrite, counter = { n: 0 }, key = '') {
  if (Array.isArray(value)) return value.map((v) => stripJson(v, rewrite, counter, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k.startsWith('@') && k !== '@value' ? (typeof v === 'string' ? rewrite(v) : stripJson(v, rewrite, counter, k)) : stripJson(v, rewrite, counter, k)]));
  if (typeof value === 'number') return 0;
  if (typeof value !== 'string') return value;
  if (/^(https?:)?\/\//.test(value) || (value.startsWith('/') && !value.includes(' '))) return rewrite(value);
  if (/^(mailto|tel):/i.test(value)) return value.replace(/:.*/, ':') + stripText(value.replace(/^[^:]+:/, ''), counter);
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return '2000-01-01T00:00:00Z';
  if (/^(application|text|image)\//.test(value) || /^[a-z]{2}(-[A-Z]{2})?$/.test(value)) return value;
  return stripText(value, counter);
}

const ATTRS_WITH_TEXT = /\b(alt|title|aria-label|aria-description|placeholder|label|data-label)=("[^"]*"|'[^']*')/gi;
const META_WITH_TEXT = /^(description|keywords|author|application-name|apple-mobile-web-app-title|og:title|og:description|og:site_name|og:image:alt|twitter:title|twitter:description|twitter:image:alt|article:author|article:section|article:tag|article:published_time|article:modified_time)$/i;

// One tag: its text attributes stripped; a meta tag's content stripped where it is text; links
// that are addresses rewritten to the new paths; email and phone links emptied of their facts.
function stripTag(tag, rewrite, counter) {
  let t = tag.replace(ATTRS_WITH_TEXT, (m, name, quoted) => `${name}=${quoted[0]}${stripText(quoted.slice(1, -1), counter)}${quoted[0]}`);
  if (/^<meta\b/i.test(t)) {
    const name = (/\b(?:name|property|itemprop)=["']([^"']+)["']/i.exec(t) || [])[1] || '';
    if (META_WITH_TEXT.test(name)) t = t.replace(/\bcontent=("[^"]*"|'[^']*')/i, (m, q) => `content=${q[0]}${/time$/i.test(name) ? '2000-01-01T00:00:00Z' : stripText(q.slice(1, -1), counter)}${q[0]}`);
  }
  // Element ids and the attributes that name them: a heading's id is made from its words.
  if (rewrite.frag) t = t.replace(/\b(id|for|aria-labelledby|aria-describedby|aria-controls|aria-owns|headers|list|form)=("[^"]*"|'[^']*')/gi, (m, name, q) => `${name}=${q[0]}${q.slice(1, -1).split(/(\s+)/).map((x) => (/^\s*$/.test(x) ? x : rewrite.frag(x))).join('')}${q[0]}`);
  // Form values (a hidden field's page and offer names, an option's value): words stripped,
  // a path moved.
  t = t.replace(/\b(value)=("[^"]*"|'[^']*')/gi, (m, name, q) => { const v = q.slice(1, -1); return `${name}=${q[0]}${v.startsWith('/') ? rewrite(v) : stripText(v, counter)}${q[0]}`; });
  t = t.replace(/\b(href|src|srcset|content|action|poster|data-src|imagesrcset)=("[^"]*"|'[^']*')/gi, (m, name, q) => {
    const v = q.slice(1, -1);
    if (/^(mailto|tel):/i.test(v)) return `${name}=${q[0]}${v.replace(/:.*/, ':')}${stripText(v.replace(/^[^:]+:/, ''), counter)}${q[0]}`;
    return `${name}=${q[0]}${rewriteList(v, rewrite)}${q[0]}`;
  });
  return t;
}
const rewriteList = (v, rewrite) => v.split(/(\s*,\s*|\s+)/).map((part) => (/^[\s,]*$/.test(part) ? part : rewrite(part))).join('');

// Addresses inside CSS (fonts, pictures) follow the new paths.
export const rewriteCssUrls = (css, rewrite) => css.replace(/url\((['"]?)([^'")]+)\1\)/g, (m, q, u) => `url(${q}${rewrite(u)}${q})`);

// A whole HTML (or SVG, or XML) file: text between tags stripped, tags as above, scripts and
// styles kept as code, JSON-LD stripped as JSON, CDATA (the RSS feed's full text) stripped as HTML.
export function stripMarkup(html, rewrite, counter = { n: 0 }) {
  const out = [];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/gi;
  let m;
  while ((m = re.exec(html))) {
    const piece = m[0];
    if (piece.startsWith('<![CDATA[')) out.push(`<![CDATA[${stripMarkup(m[1], rewrite, counter)}]]>`);
    else if (/^<script\b/i.test(piece)) {
      const open = /^<script\b[^>]*>/i.exec(piece)[0];
      const body = piece.slice(open.length, -'</script>'.length);
      if (/type=["']application\/(ld\+)?json["']/i.test(open)) {
        let json;
        try { json = JSON.parse(body); } catch { json = null; }
        out.push(json === null ? piece : `${open}${JSON.stringify(stripJson(json, rewrite, counter)).replace(/</g, '\\u003c')}</script>`);
      } else out.push(stripTag(open, rewrite, counter) + body + '</script>');
    } else if (/^<style\b/i.test(piece)) out.push(rewriteCssUrls(piece, rewrite));
    else if (piece.startsWith('<!--')) out.push(piece);
    else if (piece.startsWith('<')) out.push(/^<\?xml|^<!doctype/i.test(piece) ? piece : stripTag(piece, rewrite, counter));
    else out.push(/^\s*$/.test(piece) ? piece : stripPlain(piece, rewrite, counter));
  }
  return out.join('');
}

// llms.txt and other plain text: words stripped, addresses (in brackets or bare) kept and rewritten.
export function stripPlain(text, rewrite, counter = { n: 0 }) {
  return String(text).split(/(https?:\/\/[^\s)\]>]+)/).map((part, i) => (i % 2 ? rewrite(part) : stripText(part, counter))).join('');
}

// The smallest images of each kind, standing in for every photo and drawn picture.
const PIXEL = {
  '.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8+P9/PQAJNAPjm2r0qQAAAABJRU5ErkJggg==', 'base64'),
  '.jpg': Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'),
  '.gif': Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64'),
};
PIXEL['.jpeg'] = PIXEL['.jpg'];
const TEXT_FILES = /\.(html?|xml|json|txt|svg|webmanifest|js|css)$/i;
const PICTURES = /\.(png|jpe?g|gif|webp|avif|ico)$/i;

function walk(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base)); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

// The new path of every page and file. Pages are folders that hold an index.html; the home
// page, the 404 page and the site's own machine files keep their names.
export function pathMap(files) {
  const KEEP = new Set(['index.html', '404.html', 'robots.txt', 'sitemap.xml', 'llms.txt', 'feed.xml', 'feed.json', '_headers', '_redirects', 'manifest.webmanifest', 'site.webmanifest', 'favicon.ico']);
  const map = new Map();
  const pages = files.filter((f) => f.endsWith('/index.html')).map((f) => `/${f.slice(0, -'index.html'.length)}`).sort();
  pages.forEach((p, i) => map.set(p, `/page-${i + 1}/`));
  const others = files.filter((f) => !f.endsWith('index.html') && !KEEP.has(f) && !f.startsWith('_')).sort();
  others.forEach((f, i) => { const ext = path.extname(f); map.set(`/${f}`, `/${path.dirname(f) === '.' ? '' : `${path.dirname(f).split('/')[0]}/`}file-${i + 1}${ext}`); });
  return map;
}

// The hosts whose addresses are a format's vocabulary, not a site's words: schema.org types and
// values, XML and RDF namespaces, the JSON feed's version. Their paths stay as they are.
export const VOCABULARY_HOSTS = new Set(['schema.org', 'www.schema.org', 'www.w3.org', 'w3.org', 'purl.org', 'www.sitemaps.org', 'sitemaps.org', 'jsonfeed.org', 'www.jsonfeed.org', 'ogp.me', 'xmlns.com']);

// An address rewriter for one site: a path of the site (bare, or under its own host) moves to
// its new path; an address on another host keeps its host and takes a neutral path, the same
// one each time (a host alone, or a vocabulary address, is kept); anything else is left alone.
// Longest paths first, so /a/b/ is not taken as /a/.
export function makeRewriter(map, hosts, { keepIds = new Set() } = {}) {
  const entries = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
  const own = new Set(hosts.map((h) => h.toLowerCase()));
  const elsewhere = new Map();
  const otherSite = (scheme, host, rest) => {
    const bareHost = host.toLowerCase().replace(/^[^@]*@/, '').replace(/:\d+$/, '');
    if (!rest || rest === '/' || VOCABULARY_HOSTS.has(bareHost)) return `${scheme}//${host}${rest}`;
    const key = `${bareHost}${rest}`;
    if (!elsewhere.has(key)) elsewhere.set(key, `/link-${elsewhere.size + 1}`);
    return `${scheme}//${host}${elsewhere.get(key)}`;
  };
  // A fragment or id: the same name always becomes the same neutral one, so links and the
  // JSON-LD graph still meet; a name that the site's own scripts or styles use is kept.
  const frags = new Map();
  const frag = (name) => {
    if (!name || keepIds.has(name)) return name;
    if (!frags.has(name)) frags.set(name, `x-${frags.size + 1}`);
    return frags.get(name);
  };
  const movePath = (p) => {
    const [pathPart, query = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(p).slice(1);
    let moved = pathPart;
    if (map.has(pathPart)) moved = map.get(pathPart);
    else for (const [from, to] of entries) if (from.endsWith('/') && pathPart.startsWith(from)) { moved = to + pathPart.slice(from.length); break; }
    return moved + (query || '') + (hash ? `#${frag(hash.slice(1))}` : '');
  };
  const rewrite = (value) => {
    const v = String(value);
    const abs = /^(https?:)?\/\/([^/?#\s]+)([/?#][^\s]*)?$/i.exec(v);
    if (abs) return own.has(abs[2].toLowerCase()) ? `${abs[1] || ''}//${abs[2]}${movePath(abs[3] || '/')}` : otherSite(abs[1] || '', abs[2], abs[3] || '');
    if (v.startsWith('/') || v.startsWith('#')) return movePath(v);
    return v;
  };
  rewrite.frag = frag;
  return rewrite;
}

// The names a site's own code uses (ids its scripts look up, its style rules): kept as they are.
export function codeNames(texts) {
  const names = new Set();
  for (const t of texts) for (const m of String(t).matchAll(/[A-Za-z][\w-]*/g)) names.add(m[0]);
  return names;
}

// Make the stripped copy of a built site folder (the folder with public/ in it) at `to`.
export function stripSite(from, to, { hosts }) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
  const pub = path.join(to, 'public');
  const files = walk(pub);
  const map = pathMap(files);
  const code = [];
  for (const f of files) {
    if (/\.(js|css)$/i.test(f)) code.push(fs.readFileSync(path.join(pub, f), 'utf8'));
    else if (/\.html?$/i.test(f)) for (const m of fs.readFileSync(path.join(pub, f), 'utf8').matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) if (!/application\/(ld\+)?json/i.test(m[2])) code.push(m[3]);
  }
  const rewrite = makeRewriter(map, hosts, { keepIds: codeNames(code) });
  const counter = { n: 0 };
  const moved = [];
  for (const f of files) {
    const src = path.join(pub, f);
    const ext = path.extname(f).toLowerCase();
    if (ext === '.css') fs.writeFileSync(src, rewriteCssUrls(fs.readFileSync(src, 'utf8'), rewrite));
    else if (TEXT_FILES.test(f) && ext !== '.js') {
      const text = fs.readFileSync(src, 'utf8');
      let out;
      if (ext === '.json') { try { out = JSON.stringify(stripJson(JSON.parse(text), rewrite, counter), null, 1); } catch { out = stripPlain(text, rewrite, counter); } }
      else if (ext === '.txt') out = f === 'robots.txt' ? text.split('\n').map((l) => l.replace(/(https?:\/\/\S+|\/\S*)/g, (u) => rewrite(u))).join('\n') : stripPlain(text, rewrite, counter);
      else out = stripMarkup(text, rewrite, counter);
      fs.writeFileSync(src, out);
    } else if (PICTURES.test(f) && PIXEL[ext]) fs.writeFileSync(src, PIXEL[ext]);
    else if (f === '_redirects' || f === '_headers') fs.writeFileSync(src, fs.readFileSync(src, 'utf8').split('\n').map((l) => l.replace(/(^|\s)(\/\S*)/g, (m, sp, p) => sp + rewrite(p))).join('\n'));
    const key = f.endsWith('/index.html') ? `/${f.slice(0, -'index.html'.length)}` : `/${f}`;
    if (map.has(key)) moved.push([key, map.get(key)]);
  }
  // Move the files and folders to their new paths, deepest first.
  const stage = path.join(to, 'public-moved');
  fs.mkdirSync(stage, { recursive: true });
  for (const f of files) {
    const key = f.endsWith('/index.html') ? `/${f.slice(0, -'index.html'.length)}` : `/${f}`;
    let dest = f;
    if (f.endsWith('/index.html') && map.has(key)) dest = `${map.get(key).slice(1)}index.html`;
    else if (map.has(key)) dest = map.get(key).slice(1);
    fs.mkdirSync(path.dirname(path.join(stage, dest)), { recursive: true });
    fs.renameSync(path.join(pub, f), path.join(stage, dest));
  }
  fs.rmSync(pub, { recursive: true, force: true });
  fs.renameSync(stage, pub);
  return { pages: moved.filter(([k]) => k.endsWith('/')).length, files: moved.length, words: counter.n, paths: Object.fromEntries(moved) };
}
