#!/usr/bin/env node
// Draws the pictures a site needs but nobody should have to make by hand, and
// saves them into the site's assets folder, to be committed with the site:
//   - icons in the three sizes the head links, from assets/icon.svg
//   - a social image for the site and one per article (1200 x 630)
//   - two sizes of each drawing in art/*.svg, for the image helper's source set
// Uses the Chromium that Playwright already has on this machine. Run it when
// the icon, the theme or an article's title changes: npm run assets
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadSite, tokenTable } from '../core/foundation/load.js';
import { resolveTheme } from '../core/theme/resolve.js';
import { esc } from '../core/foundation/util.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.error('Playwright is not installed here. It is only needed for this script and for the check.'); process.exit(2); }

const siteDir = path.resolve(process.argv[2] || 'sites/sample');
const input = loadSite(siteDir, { allowDraft: true });
const theme = resolveTheme(input.brief, tokenTable());
const v = theme.vars;
const dark = { bg: v['--band-background'] || v['--bg'], ink: v['--band-ink'] || v['--ink'], muted: v['--band-muted'] || v['--muted'] };
const assets = path.join(siteDir, 'assets');
const save = (rel, buf) => { const f = path.join(assets, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); console.log(`  ${rel}  ${(buf.length / 1024).toFixed(1)} KB`); };
const dataUri = (file) => `data:image/svg+xml;base64,${fs.readFileSync(file).toString('base64')}`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

const icon = path.join(assets, 'icon.svg');
for (const [name, size] of [['icons/icon-48.png', 48], ['icons/icon-192.png', 192], ['icons/apple-touch-icon.png', 180]]) {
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
const cards = [['social/default.jpg', input.brief.company.based_in || '', input.brief.company.one_liner],
  ...input.articles.map((a) => [`social/${a.slug}.jpg`, topics.get(a.topics[0]), a.title])];
for (const [name, kicker, title] of cards) {
  await page.setContent(card(kicker, title));
  save(name, await page.screenshot({ type: 'jpeg', quality: 82 }));
}

const art = path.join(siteDir, 'art');
for (const f of fs.existsSync(art) ? fs.readdirSync(art).filter((n) => n.endsWith('.svg')).sort() : []) {
  const svg = fs.readFileSync(path.join(art, f), 'utf8');
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg) || [];
  if (!w) { console.error(`  ${f}: no viewBox, skipped`); continue; }
  for (const width of [640, 1280]) {
    const height = Math.round((width * h) / w);
    await page.setViewportSize({ width, height });
    await page.setContent(`<body style="margin:0"><img src="${dataUri(path.join(art, f))}" width="${width}" height="${height}" style="display:block">`);
    save(`img/${path.basename(f, '.svg')}-${width}w.jpg`, await page.screenshot({ type: 'jpeg', quality: 78 }));
  }
}
await browser.close();
