// What the head of every page must carry. One list, read twice: by the build,
// on the finished HTML of every page, and by the check, in a real browser, on
// every page again. A tag the head builder stops writing is then a named miss
// in both places, on every page, and not something one test on one page sees.
//
// The list is the head builder's own (see head.js): character set, viewport,
// icons in three sizes and the touch icon, title, description, canonical, both
// feed links, the licence link, Open Graph with site name and image size, the
// Twitter card, the styles, and which core built the page.
//
// Font hints are not in it: sites built here use the reader's own fonts and
// fetch none, so there is nothing to hint at.

const UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const unesc = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => UNESC[m]);

function attributes(tag) {
  const out = {};
  for (const [, name, , value] of tag.matchAll(/\s([a-zA-Z:_-]+)(="([^"]*)")?/g)) out[name.toLowerCase()] = value === undefined ? '' : unesc(value);
  return out;
}

// The head of a finished page, as plain facts. The check builds the same shape from the browser's own reading.
// How long a page's description may be, in characters. The check holds every page to it;
// the build says so when a page is outside it, so that the check is no surprise.
export const DESCRIPTION = { min: 50, max: 170 };

export function headFacts(htmlText) {
  const head = /<head>([\s\S]*?)<\/head>/.exec(htmlText)?.[1] ?? '';
  const outside = head.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');
  return {
    links: (outside.match(/<link\b[^>]*>/g) || []).map(attributes),
    metas: (outside.match(/<meta\b[^>]*>/g) || []).map(attributes),
    titles: [...outside.matchAll(/<title>([\s\S]*?)<\/title>/g)].map((m) => unesc(m[1])),
    styles: (head.match(/<style\b/g) || []).length,
  };
}

const ICONS = [
  ['the SVG icon', (l) => l.rel === 'icon' && l.type === 'image/svg+xml'],
  ['the 48 pixel icon', (l) => l.rel === 'icon' && l.sizes === '48x48'],
  ['the 192 pixel icon', (l) => l.rel === 'icon' && l.sizes === '192x192'],
  ['the touch icon', (l) => l.rel === 'apple-touch-icon'],
];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const filled = (v) => typeof v === 'string' && v.trim() !== '';

// `expect` says what this page should point at. Leave a value out and only the
// tag's presence is asked for, which is how a page of another site is read.
//   url        the page's own address, or null for a page that must name none (not found)
//   origin     the site's origin; social images must be on it
//   rss, jsonFeed, licence   full addresses
//   siteName   the site's name
//   article    true on an article
//   ownFiles   true when icons must be the site's own hashed files
//   noindex    true on a page search engines are asked to leave out, false on one they may list
export function headMisses(facts, expect = {}) {
  const m = [];
  const { links = [], metas = [], titles = [], styles = 0 } = facts || {};
  const one = (list, what) => {
    if (list.length === 0) { m.push(`the head has no ${what}`); return null; }
    if (list.length > 1) m.push(`the head has ${list.length} of ${what}; a page has one`);
    return list[0];
  };
  const meta = (key, value, what = key) => one(metas.filter((x) => x[key] === value), what);
  const content = (key, value, what = value) => {
    const tag = meta(key, value, `${what} tag`);
    if (tag && !filled(tag.content)) m.push(`the ${what} tag is empty`);
    return tag && filled(tag.content) ? tag.content : null;
  };
  const same = (got, want, what) => { if (got !== null && want !== undefined && got !== want) m.push(`${what} is "${got}", and should be "${want}"`); };

  const charset = one(metas.filter((x) => 'charset' in x), 'character set');
  if (charset && charset.charset.toLowerCase() !== 'utf-8') m.push(`the character set is "${charset.charset}", not utf-8`);
  const viewport = content('name', 'viewport');
  if (viewport && !/width=device-width/.test(viewport)) m.push('the viewport tag does not follow the width of the screen');

  for (const [what, is] of ICONS) {
    const icon = one(links.filter(is), what);
    if (!icon) continue;
    if (!filled(icon.href)) m.push(`${what} has no address`);
    else if (expect.ownFiles && !/^\/assets\/[^?#]+\.[0-9a-f]{8}\.[a-z0-9]+$/.test(icon.href)) m.push(`${what} is not one of the site's own files: ${icon.href}`);
  }

  const title = one(titles, 'title');
  if (title !== null && title.trim().length < 5) m.push('the title is under 5 characters');
  content('name', 'description');

  const canonicals = links.filter((l) => l.rel === 'canonical');
  if (expect.url === null) { if (canonicals.length) m.push('a page with no address of its own names a canonical address'); } else {
    const c = one(canonicals, 'canonical link');
    if (c) { if (!filled(c.href)) m.push('the canonical link has no address'); else same(c.href, expect.url, 'the canonical address'); }
  }

  const feed = (type, what, want) => {
    const l = one(links.filter((x) => x.rel === 'alternate' && x.type === type), what);
    if (l) { if (!filled(l.href)) m.push(`${what} has no address`); else same(l.href, want, `the address of ${what}`); }
  };
  feed('application/rss+xml', 'RSS feed link', expect.rss);
  feed('application/feed+json', 'JSON feed link', expect.jsonFeed);
  const licence = one(links.filter((l) => l.rel === 'license'), 'licence link');
  if (licence) { if (!filled(licence.href)) m.push('the licence link has no address'); else same(licence.href, expect.licence, 'the licence address'); }

  // Open Graph: what a shared link shows.
  const ogType = content('property', 'og:type');
  if (ogType && expect.article !== undefined) same(ogType, expect.article ? 'article' : 'website', 'og:type');
  same(content('property', 'og:site_name'), expect.siteName, 'og:site_name');
  content('property', 'og:locale');
  const ogTitle = content('property', 'og:title');
  const ogDescription = content('property', 'og:description');
  if (expect.url === null) { if (metas.some((x) => x.property === 'og:url')) m.push('a page with no address of its own names an og:url'); } else same(content('property', 'og:url'), expect.url, 'og:url');
  const ogImage = content('property', 'og:image');
  if (ogImage && !/^https:\/\/[^/\s]+\/\S+$/.test(ogImage)) m.push(`og:image is not a full https address: ${ogImage}`);
  else if (ogImage && expect.origin && !ogImage.startsWith(`${expect.origin}/`)) m.push(`og:image is not on the site itself: ${ogImage}`);
  for (const side of ['width', 'height']) {
    const v = content('property', `og:image:${side}`);
    if (v && !/^[1-9]\d{1,4}$/.test(v)) m.push(`og:image:${side} is "${v}", not a size in pixels`);
  }
  content('property', 'og:image:alt');

  // The Twitter card repeats it for readers that only know those names.
  same(content('name', 'twitter:card'), 'summary_large_image', 'twitter:card');
  const twTitle = content('name', 'twitter:title');
  if (twTitle && ogTitle) same(twTitle, ogTitle, 'twitter:title');
  const twDescription = content('name', 'twitter:description');
  if (twDescription && ogDescription) same(twDescription, ogDescription, 'twitter:description');
  const twImage = content('name', 'twitter:image');
  if (twImage && ogImage) same(twImage, ogImage, 'twitter:image');
  content('name', 'twitter:image:alt');

  if (expect.article) {
    for (const p of ['article:published_time', 'article:modified_time']) {
      const v = content('property', p);
      if (v && !ISO.test(v)) m.push(`${p} is "${v}", not a full date and time`);
    }
  }

  // Search engines: a page that should be found must not ask to be left out, and the other way round.
  if (expect.noindex !== undefined) {
    const robots = metas.filter((x) => x.name === 'robots');
    const off = robots.some((x) => /\b(noindex|none)\b/i.test(x.content || ''));
    if (robots.length > 1) m.push(`the head has ${robots.length} of robots tag; a page has one at most`);
    if (expect.noindex && !off) m.push('the page should be kept out of search engines, and has no robots tag that says noindex');
    if (!expect.noindex && off) m.push('the page asks search engines to leave it out (robots noindex), and nothing in its settings says so');
  }

  const stylesheets = links.filter((l) => l.rel === 'stylesheet').length;
  if (styles + stylesheets === 0) m.push('the head has no styles');
  if (expect.ownFiles) {
    const generator = content('name', 'generator');
    if (generator && !/^ai-website-core \d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(generator)) m.push(`the generator tag does not name the core's version: ${generator}`);
  }
  return m;
}

// What a full head holds, for a count ("19 of 19") beside another site's.
export const HEAD_PARTS = [
  'character set', 'viewport', 'the SVG icon', 'the 48 pixel icon', 'the 192 pixel icon', 'the touch icon', 'title', 'description',
  'canonical link', 'RSS feed link', 'JSON feed link', 'licence link', 'og:type', 'og:site_name', 'og:locale', 'og:title', 'og:description', 'og:url',
  'og:image', 'og:image:width', 'og:image:height', 'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt',
];
// How many of those a page lacks, whatever they point at: every miss that says "has no ...".
export const headMissing = (facts) => headMisses(facts).filter((x) => /^the head has no /.test(x)).map((x) => x.replace(/^the head has no /, '').replace(/ tag$/, ''));
