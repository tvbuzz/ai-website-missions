// A person's eyes: what a version looks like on the screen, read from the page as a browser
// draws it, at a desktop's width. Colours, sizes, corners and where things stand are measured
// from the drawn page (computed styles and boxes), never from the names in its markup, which
// carry the generator's own setting names, and never from the build's record.
//
// What comes out is in the same terms as a hidden taste (taste.js), so a person can hold what
// they see against what they like. The eyes are a rule, the same for everyone; how far they
// agree with what was built is measured on every run (the calibration in the report), and a
// setting they misread is a setting the simulated people react to wrongly.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Typefaces a person recognises, by name, and the family each looks like. Matched on the first
// name in a page's list of fonts that is on this list; the generic names last.
const FACES = [
  [/iowan|palatino|book antiqua|georgia|garamond|baskerville|times|charter|cambria|minion/, 'serif_classic'],
  [/didot|bodoni|playfair|didone/, 'serif_modern'],
  [/rockwell|slab|clarendon|museo slab|zilla/, 'slab'],
  [/gill sans|frutiger|seravek|optima|segoe|source sans|fira sans|open sans|myriad|lucida grande|calibri|candara/, 'sans_humanist'],
  [/futura|avenir|century gothic|montserrat|poppins|gilroy|questrial|nunito|trebuchet/, 'sans_geometric'],
  [/menlo|monaco|consolas|courier|sf mono|cascadia|dejavu sans mono|liberation mono|monospace/, 'mono'],
  [/helvetica|arial|inter\b|roboto|sf pro|-apple-system|system-ui|neue haas|franklin|liberation sans/, 'sans_grotesque'],
  [/^serif$/, 'serif_classic'],
  [/^sans-serif$/, 'sans_grotesque'],
];
export function faceOf(stack) {
  const names = String(stack || '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '').toLowerCase());
  for (const n of names) for (const [re, face] of FACES) if (re.test(n)) return face;
  return null;
}

// sRGB to OKLCH chroma and lightness: how strong a colour looks, and how light.
function oklch([r, g, b]) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, bb) };
}
const rgb = (css) => { const m = /rgba?\(([^)]+)\)/.exec(css || ''); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return p.length >= 4 && p[3] === 0 ? null : p.slice(0, 3); };

// A figure as people read one: a number standing alone, with a sign, a share or a unit of time
// after it ("9 days", "40%", "3,400", "£12k", "24 hours"), not a number inside a sentence.
// Handed to the page as its source, since the measuring runs there.
export const FIGURE = /^\s*[£$€]?\d[\d,.]*\s*(%|x|k|m|\+|per ?cent|(?:days?|weeks?|months?|years?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b)?\s*$/i;

// What is measured on the page, in the page. Plain DOM and geometry: element kinds a person sees
// (pictures, buttons, headings, quotes, figures), never class names.
function measure(figure) {
  const vw = window.innerWidth;
  const cs = (el) => getComputedStyle(el);
  const box = (el) => el.getBoundingClientRect();
  const visible = (el) => { const b = box(el); const s = cs(el); return b.width > 2 && b.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = cs(e).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
  const main = document.querySelector('main') || document.body;
  const sections = [...main.children].filter((el) => visible(el) && box(el).height > 40);
  const h1 = document.querySelector('h1');
  const h2s = [...document.querySelectorAll('main h2')].filter(visible);
  const body = document.querySelector('main p') || document.body;
  const pictures = [...document.querySelectorAll('main img, main svg, main picture, main video, main canvas')].filter((el) => {
    if (!visible(el) || (el.tagName.toLowerCase() === 'svg' && el.closest('picture, a.button, button'))) return false;
    const b = box(el); return b.width >= 120 && b.height >= 90;
  }).filter((el, i, all) => !all.some((o) => o !== el && o.contains(el)));
  const buttons = [...document.querySelectorAll('main a, main button')].filter((el) => visible(el) && !/rgba\(0, 0, 0, 0\)|transparent/.test(cs(el).backgroundColor));
  const colours = [
    ...buttons.map((el) => cs(el).backgroundColor),
    ...[...document.querySelectorAll('main a')].filter(visible).map((el) => cs(el).color),
    ...sections.map((el) => bgOf(el)),
    ...(h1 ? [cs(h1).color] : []),
  ];
  // The first screen: the first section, and what stands in it.
  const FIGURE = new RegExp(figure.source, figure.flags);
  const hero = sections[0];
  const hb = hero ? box(hero) : null;
  const inHero = (el) => hero && hero.contains(el);
  const heroPics = pictures.filter(inHero).map((el) => { const b = box(el); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const h1b = h1 ? box(h1) : null;
  const bigFigures = hero ? [...hero.querySelectorAll('*')].filter((el) => visible(el) && el.children.length === 0 && FIGURE.test(el.textContent || '') && parseFloat(cs(el).fontSize) >= 1.6 * parseFloat(cs(body).fontSize)).length : 0;
  const quotes = hero ? [...hero.querySelectorAll('blockquote, q')].filter(visible).length : 0;
  const heroLinksWithHeadings = hero ? [...hero.querySelectorAll('a')].filter((a) => visible(a) && a.querySelector('h2, h3')).length + [...hero.querySelectorAll('article')].filter(visible).length : 0;
  // Proof that is no quotation, as a person sees it beside or under the words (the h1's own block
  // left out): a list of plain lines, none a link or a heading, as the names behind a company are
  // listed; and a link that is no button and no figure's source, naming a story the figures are from.
  const words = h1 && inHero(h1) ? h1.parentElement : null;
  const apart = (el) => !(words && words.contains(el));
  const plainLists = hero ? [...hero.querySelectorAll('ul, ol')].filter((l) => visible(l) && apart(l) && l.children.length > 0 && ![...l.children].some((li) => li.querySelector('a, h2, h3, h4'))).length : 0;
  const namedLinks = hero ? [...hero.querySelectorAll('a')].filter((a) => visible(a) && apart(a) && !a.closest('dl, blockquote, figure') && /rgba\(0, 0, 0, 0\)|transparent/.test(cs(a).backgroundColor)).length : 0;
  // The list of offers: the section that holds the most links to inside pages with headings in them.
  // Items that lead nowhere (the steps of a method, the points of a problem) are a list too, but
  // not one a page's way of setting out lists draws: they count only where no list leads anywhere.
  const leads = (el) => [...el.querySelectorAll('a[href]')].some((a) => !/^(?:#|mailto:|tel:|https?:)/i.test(a.getAttribute('href')));
  const listsOf = (linked) => sections.map((sec) => {
    const items = [...sec.querySelectorAll('li, article')].filter((el) => visible(el) && el.querySelector('h2, h3, h4') && !el.parentElement.closest('li, article') && (!linked || leads(el)));
    return { sec, items };
  }).filter((x) => x.items.length >= 2);
  const lists = listsOf(true).length ? listsOf(true) : listsOf(false);
  const offers = lists.sort((a, b) => b.items.length - a.items.length)[0];
  const itemBoxes = offers ? offers.items.map((el) => { const b = box(el); const s = cs(el); return { x: b.left, y: b.top, w: b.width, h: b.height, boxed: !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor) && s.backgroundColor !== cs(offers.sec).backgroundColor || parseFloat(s.borderTopWidth) + parseFloat(s.borderLeftWidth) + parseFloat(s.borderRightWidth) >= 2 && s.borderLeftStyle !== 'none' || (s.boxShadow && s.boxShadow !== 'none'), ruled: (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none') || (parseFloat(s.borderLeftWidth) > 0 && s.borderLeftStyle !== 'none') }; }) : [];
  const radiusEls = [...buttons, ...(offers ? offers.items : [])];
  const radii = radiusEls.map((el) => { const r = cs(el).borderTopLeftRadius; return r.endsWith('%') ? 999 : parseFloat(r) || 0; });
  const pads = sections.slice(1).map((el) => parseFloat(cs(el).paddingTop) + parseFloat(cs(el).paddingBottom));
  const gaps = sections.slice(1).map((el) => box(el).height);
  return {
    vw,
    sectionBgs: sections.map((el) => bgOf(el)),
    inkOfSections: sections.map((el) => cs(el.querySelector('h2, h1, p') || el).color),
    colours,
    h1: h1 ? { family: cs(h1).fontFamily, weight: cs(h1).fontWeight, transform: cs(h1).textTransform, size: parseFloat(cs(h1).fontSize), align: cs(h1).textAlign, x: h1b.left, w: h1b.width, text: h1.textContent.trim().slice(0, 80) } : null,
    h2: h2s.length ? { family: cs(h2s[0]).fontFamily, weight: cs(h2s[0]).fontWeight, transform: cs(h2s[0]).textTransform, size: parseFloat(cs(h2s[0]).fontSize) } : null,
    bodySize: parseFloat(cs(body).fontSize),
    pictures: pictures.length,
    hero: hb ? { x: hb.left, y: hb.top, w: hb.width, h: hb.height, pics: heroPics, h1: h1b && inHero(h1) ? { x: h1b.left, y: h1b.top, w: h1b.width, h: h1b.height } : null, bigFigures, quotes, articles: heroLinksWithHeadings, plainLists, namedLinks } : null,
    items: itemBoxes,
    radii,
    pads,
    heights: gaps,
    sections: sections.length,
  };
}

// What the measurements look like to a person, in a taste's terms.
export function perceive(m, parts = null) {
  const out = {};
  // Page colour: the lightness of each section's background.
  const dark = m.sectionBgs.map((c) => { const p = rgb(c); return p ? oklch(p).L < 0.5 : false; });
  const darkShare = dark.filter(Boolean).length / Math.max(1, dark.length);
  out['/taste/colour/scheme'] = darkShare >= 0.6 ? 'dark' : dark[0] && darkShare < 0.6 ? 'mixed' : 'light';
  // Strength of colour: the strongest colour on the page that is not black, white or grey.
  const chroma = Math.max(0, ...m.colours.map(rgb).filter(Boolean).map((p) => oklch(p).C));
  out['/taste/colour/saturation'] = chroma < 0.085 ? 'muted' : chroma < 0.145 ? 'moderate' : 'vivid';
  if (m.h1) {
    out['/taste/type/heading_class'] = faceOf(m.h1.family) ?? undefined;
    out['/taste/type/heading_case'] = m.h1.transform === 'uppercase' ? 'upper' : m.h1.transform === 'capitalize' ? 'title' : 'sentence';
    const w = Number((m.h2 || m.h1).weight);
    out['/taste/type/heading_weight'] = [300, 400, 500, 600, 700, 800, 900].reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
    // Where the words stand: centred, or from the left edge.
    const mid = m.h1.x + m.h1.w / 2;
    out['/taste/layout/align'] = m.h1.align === 'center' || (Math.abs(mid - m.vw / 2) < m.vw * 0.04 && m.h1.x > m.vw * 0.15) ? 'centre' : 'left';
    // The size of the main claim: the headline against the text.
    const ratio = m.h1.size / m.bodySize;
    out['/taste/tone/assertiveness'] = ratio >= 4.2 ? 5 : ratio >= 3.4 ? 4 : ratio >= 2.8 ? 3 : 2;
  }
  // Room on a screen: the space above and below each section.
  const pad = m.pads.length ? m.pads.reduce((a, b) => a + b, 0) / m.pads.length : 0;
  out['/taste/density'] = pad >= 170 ? 'airy' : pad >= 110 ? 'balanced' : 'dense';
  // Pictures on the home page.
  out['/taste/imagery/amount'] = m.pictures === 0 ? 'none' : m.pictures <= 2 ? 'sparse' : m.pictures <= 5 ? 'moderate' : 'rich';
  // The first screen.
  const h = m.hero;
  if (h) {
    const big = h.pics.filter((p) => p.w * p.h >= 0.12 * h.w * h.h);
    // A customer's words, or the names behind the company, are proof; figures under the name of
    // the case they come from are a client's result, also proof; figures alone are figures.
    if (h.quotes || h.plainLists) out['/taste/layout/hero'] = 'proof_led';
    else if (h.articles >= 1) out['/taste/layout/hero'] = 'editorial_lead';
    else if (h.bigFigures >= 2) out['/taste/layout/hero'] = h.namedLinks ? 'proof_led' : 'data_led';
    else if (big.length && h.h1 && big.some((p) => p.w >= h.w * 0.3)) out['/taste/layout/hero'] = 'split_media';
    else out['/taste/layout/hero'] = 'statement';
  }
  // How lists are set out: boxes in a row, columns with lines, one under another, or uneven.
  if (m.items.length >= 2) {
    const rows = new Set(m.items.map((b) => Math.round(b.y / 40))).size;
    const widths = m.items.map((b) => b.w);
    const uneven = Math.max(...widths) > 1.35 * Math.min(...widths);
    const oneUnderAnother = rows === m.items.length;
    // Boxes are boxes, in a row or one under another (an airy page has one column).
    out['/taste/layout/grid'] = uneven && !oneUnderAnother ? 'asymmetric' : m.items.every((b) => b.boxed) ? 'cards' : oneUnderAnother ? 'single_column' : 'ruled_columns';
  }
  // Corners: of the buttons and the boxes.
  if (m.radii.length) {
    const r = m.radii.sort((a, b) => a - b)[Math.floor(m.radii.length / 2)];
    out['/taste/shape/radius'] = r >= 40 ? 'pill' : r >= 7 ? 'medium' : r >= 1.5 ? 'small' : 'none';
  }
  // The order of the home page, as the review screen lists its parts.
  if (parts) out['/section_order'] = parts.filter((p) => p !== 'header' && p !== 'footer');
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

// A folder served on this machine, for the browser to read: the round's own files.
export function serveFolder(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml', '.woff2': 'font/woff2' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(dir, url);
    if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) })));
}

// The eyes: one browser for a whole run. see(url) reads one page.
export async function openEyes() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  // A page read here asks no host but this machine.
  await ctx.route(/^(?!http:\/\/127\.0\.0\.1[:/])/, (route) => route.abort());
  const page = await ctx.newPage();
  return {
    // A drawing of a layout change is read as the screen shows it: from its top, without the
    // line its own script adds when it is opened on its own (drawing: true).
    async see(url, parts, { drawing = false } = {}) {
      await page.goto(url, { waitUntil: 'load' });
      if (drawing) await page.evaluate(() => { document.querySelector('.review-preview-note')?.remove(); window.scrollTo(0, 0); });
      const m = await page.evaluate(measure, { source: FIGURE.source, flags: FIGURE.flags });
      return { measured: m, seen: perceive(m, parts) };
    },
    close: () => browser.close(),
  };
}
