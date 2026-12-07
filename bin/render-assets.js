#!/usr/bin/env node
// Draws the pictures a site needs but nobody should have to make by hand, and
// saves them into the site's assets folder, to be committed with the site:
//   - icons in the three sizes the head links, from assets/icon.svg
//   - a social image for the site and one per article (1200 x 630)
//   - two sizes of each drawing in art/*.svg, for the image helper's source set
// Uses the Chromium that Playwright already has on this machine. Run it when
// the icon, the theme or an article's title changes: npm run assets
//
//   node bin/render-assets.js <site folder> [--articles <slug>,<slug>...] [--missing-article-cards]
//
// --missing-photo-sizes draws, for each photo the pages show (a JPEG, PNG or WebP in assets/img
// with no smaller copies beside it, wider than 640 pixels, such as one a client sent through site
// control), a copy 640 and one 1280 pixels wide, as photo-640w.jpg beside photo.jpg, in the
// photo's own format and turned upright. The image helper then offers the copies in the page's
// source set, so a phone is not sent a camera's full-size file. Site control runs it with
// --missing-article-cards on its copy of a site before the check. Alone or together, the two draw
// nothing else.
//
// With --articles it draws the social images of those articles alone, and nothing else: the
// import of Yomli's articles (bin/yomli.js) asks for the ones it wrote.
//
// --missing-article-cards draws only the social image of each article that has
// none (no assets/social/<slug>.jpg and no picture of its own named in the
// article), and nothing else. Site control runs it on its copy of a site
// before the check, so that a post written by conversation can go out without
// the studio drawing its card first. Given both, it draws the named articles'
// cards that are missing.
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadSite, tokenTable } from '../core/foundation/load.js';
import { resolveTheme } from '../core/theme/resolve.js';
import { esc, BuildError } from '../core/foundation/util.js';
import { siteRoot, readInside, writeInside, listInside, existsInside } from '../core/foundation/files.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.error('Playwright is not installed here. It is only needed for this script and for the check.'); process.exit(2); }

// This script writes into the site's own folder. It reads and writes there through the same
// guard as the build: a shortcut (symbolic link) named like a picture is refused, not written through.
let siteDir, input;
try {
  siteDir = siteRoot(process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--articles') || 'sites/sample');
  input = loadSite(siteDir, { allowDraft: true });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message); process.exit(1);
}
const theme = resolveTheme(input.brief, tokenTable());
const v = theme.vars;
const dark = { bg: v['--band-background'] || v['--bg'], ink: v['--band-ink'] || v['--ink'], muted: v['--band-muted'] || v['--muted'] };
const save = (rel, buf) => { writeInside(siteDir, `assets/${rel}`, buf); console.log(`  ${rel}  ${(buf.length / 1024).toFixed(1)} KB`); };
const dataUri = (rel) => `data:image/svg+xml;base64,${readInside(siteDir, rel).toString('base64')}`;

const at = process.argv.indexOf('--articles');
const named = at === -1 ? null : new Set(String(process.argv[at + 1] || '').split(',').filter(Boolean));
if (named) for (const slug of named) if (!input.articles.some((a) => a.slug === slug)) { console.error(`The site has no article "${slug}" (content/articles/${slug}.md)`); process.exit(1); }
const onlyMissingCards = process.argv.includes('--missing-article-cards');
const photoSizes = process.argv.includes('--missing-photo-sizes');
const only = named || onlyMissingCards || photoSizes;
// --missing-photo-sizes alone draws no article's card.
const chosen = !photoSizes || named || onlyMissingCards ? input.articles.filter((a) => (!named || named.has(a.slug))
  && (!onlyMissingCards || (!a.image && !existsInside(siteDir, `assets/social/${a.slug}.jpg`)))) : [];

// The photos that need smaller copies: shown somewhere in the site's words, without copies yet.
const PHOTO_WIDTHS = [640, 1280];
const PHOTO_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function photosToSize() {
  if (!photoSizes) return [];
  const files = listInside(siteDir, 'assets/img').filter((e) => !e.dir).map((e) => e.name);
  const words = JSON.stringify([input.home, input.pages, input.articles, input.settings.people || []]);
  const out = [];
  for (const f of files) {
    // The copies keep the photo's ending as it is written (photo.JPG has
    // photo-640w.JPG): the image helper finds them by that very ending.
    const ext = path.extname(f);
    if (!PHOTO_TYPES[ext.toLowerCase()] || /-\d+w\.[A-Za-z0-9]+$/.test(f)) continue;
    const stem = f.slice(0, -ext.length);
    if (files.some((g) => g !== f && g.startsWith(`${stem}-`) && /^-\d+w$/.test(g.slice(stem.length, -path.extname(g).length)) && path.extname(g).toLowerCase() === ext.toLowerCase())) continue;
    if (!words.includes(`img/${f}`)) continue;
    out.push({ file: f, ext, stem });
  }
  return out;
}
const photos = photosToSize();
if (only && !named && !chosen.length && !photos.length) { console.log(onlyMissingCards ? 'Every article has its social image.' : 'Every photo shown has its smaller copies.'); process.exit(0); }

const browser = await chromium.launch();
try {
const page = await browser.newPage({ deviceScaleFactor: 1 });

const icon = 'assets/icon.svg';
if (!only) for (const [name, size] of [['icons/icon-48.png', 48], ['icons/icon-192.png', 192], ['icons/apple-touch-icon.png', 180]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0"><img src="${dataUri(icon)}" width="${size}" height="${size}" style="display:block">`);
  save(name, await page.screenshot({ omitBackground: true }));
}

const card = (kicker, title) => `<body style="margin:0;width:1200px;height:630px;box-sizing:border-box;padding:72px 80px;display:flex;flex-direction:column;justify-content:space-between;background:${dark.bg};color:${dark.ink};font-family:${v['--font-head'].replace(/"/g, "'")}">
<div style="display:flex;align-items:center;gap:22px"><img src="${dataUri(icon)}" width="72" height="72"><span style="font-size:34px;font-weight:700">${esc(input.settings.site_name || input.brief.company.name)}</span></div>
<div><p style="margin:0 0 20px;font-family:${v['--font-mono'].replace(/"/g, "'")};font-size:22px;letter-spacing:.14em;text-transform:uppercase;color:${dark.muted}">${esc(kicker)}</p>
<p style="margin:0;font-size:${title.length > 60 ? 54 : 66}px;line-height:1.12;font-weight:${v['--head-weight']};max-width:1000px">${esc(title)}</p></div>
<div style="height:8px;width:160px;background:${v['--primary']}"></div>`;
await page.setViewportSize({ width: 1200, height: 630 });
const topics = new Map(input.settings.topics.map((t) => [t.slug, t.name]));
const cards = [...(only ? [] : [['social/default.jpg', input.brief.company.based_in || '', input.brief.company.one_liner]]),
  ...chosen.map((a) => [`social/${a.slug}.jpg`, topics.get(a.topics[0]), a.title])];
for (const [name, kicker, title] of cards) {
  await page.setContent(card(kicker, title));
  save(name, await page.screenshot({ type: 'jpeg', quality: 82 }));
}

// Each photo is decoded once by the browser, which turns it upright as a page would, and drawn
// smaller on a canvas; widths the photo does not reach are left out.
for (const { file, ext, stem } of photos) {
  const type = PHOTO_TYPES[ext.toLowerCase()];
  const src = `data:${type};base64,${readInside(siteDir, `assets/img/${file}`).toString('base64')}`;
  const drawn = await page.evaluate(async ({ src, type, widths }) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const out = [];
    for (const width of widths.filter((w) => w < img.naturalWidth)) {
      const height = Math.round((img.naturalHeight * width) / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = width; c.height = height;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, width, height);
      const blob = await new Promise((resolve) => c.toBlob(resolve, type, 0.82));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      out.push({ width, data: btoa(bin), type: blob.type });
    }
    return out;
  }, { src, type, widths: PHOTO_WIDTHS });
  // A browser that cannot write this format answers with a PNG: such a copy is not kept.
  for (const d of drawn) if (d.type === type) save(`img/${stem}-${d.width}w${ext}`, Buffer.from(d.data, 'base64'));
}

if (!only) for (const f of listInside(siteDir, 'art').filter((e) => !e.dir && e.name.endsWith('.svg')).map((e) => e.name)) {
  const svg = readInside(siteDir, `art/${f}`, 'utf8');
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg) || [];
  if (!w) { console.error(`  ${f}: no viewBox, skipped`); continue; }
  for (const width of [640, 1280]) {
    const height = Math.round((width * h) / w);
    await page.setViewportSize({ width, height });
    await page.setContent(`<body style="margin:0"><img src="${dataUri(`art/${f}`)}" width="${width}" height="${height}" style="display:block">`);
    save(`img/${path.basename(f, '.svg')}-${width}w.jpg`, await page.screenshot({ type: 'jpeg', quality: 78 }));
  }
}
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message); process.exitCode = 1;
} finally {
  await browser.close();
}
