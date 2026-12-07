// The eyes read how a page sets out its lists from a list that leads somewhere (offers, case
// studies, articles), as a page's way of setting out lists draws them, not from the steps of a
// method, which lead nowhere. In a browser, on a page made here; the page is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* told below */ }
const skip = process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false;

// The offers as boxes in a row; as rows one under another, each reading across (its words beside
// its heading); and as blocks one under another, each under a rule with its heading over its words.
const STYLE = { cards: 'border:1px solid #333;background:#f4f4f4', rows: 'border-top:1px solid #333;display:grid;grid-template-columns:1fr 2fr;column-gap:20px', blocks: 'border-top:2px solid #333' };
const item = (h, href, style) => `<li style="${style}"><h3>${h}</h3><p>Words about ${h}.</p>${href ? `<a href="${href}">More</a>` : ''}</li>`;
const page = (offers) => `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif} section{padding:60px 40px} ul{list-style:none;padding:0;display:flex;gap:20px} .rows{display:block} li{flex:1}</style></head><body><main>
<section><h1>A plain first screen</h1><p>One sentence.</p></section>
<section><h2>How it works</h2><ul>${['Call', 'Visit', 'Measure', 'Report'].map((h) => item(h, null, 'border:1px solid #333;background:#eee')).join('')}</ul></section>
<section><h2>What we offer</h2><ul class="${offers === 'cards' ? '' : 'rows'}">${['Audit', 'Plan', 'Certificate'].map((h, i) => item(h, `../offer-${i}/`, STYLE[offers])).join('')}</ul></section>
</main></body></html>`;

test('the lists are read from the one that leads to other pages, not from a longer one that leads nowhere', { skip }, async () => {
  assert.ok(chromium, 'Playwright is not installed: set SKIP_BROWSER_TESTS=1 to leave this test out on purpose.');
  const { openEyes, serveFolder } = await import('../src/eyes.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-panels-eyes-'));
  for (const way of Object.keys(STYLE)) {
    fs.mkdirSync(path.join(dir, way));
    fs.writeFileSync(path.join(dir, way, 'index.html'), page(way));
  }
  const served = await serveFolder(dir);
  const eyes = await openEyes();
  try {
    // The method's four boxed steps stand the same on every page; only the offers change.
    assert.equal((await eyes.see(`${served.url}/cards/`)).seen['/taste/layout/grid'], 'cards');
    assert.equal((await eyes.see(`${served.url}/rows/`)).seen['/taste/layout/grid'], 'single_column');
    assert.equal((await eyes.see(`${served.url}/blocks/`)).seen['/taste/layout/grid'], 'ruled_columns');
  } finally { await eyes.close(); await served.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one list, from its items\' boxes: what tells the four ways apart', async () => {
  const { listLook } = await import('../src/eyes.js');
  const at = (y, more = {}) => ({ x: 80, y, w: 1120, h: 120, boxed: false, ruled: false, across: false, ...more });
  // The first one large: one item far wider than the other, also when the two stand one under another.
  assert.equal(listLook([at(0, { boxed: true }), at(160, { w: 540, boxed: true })]), 'asymmetric');
  assert.equal(listLook([at(0, { boxed: true }), at(160, { w: 540, boxed: true }), at(160, { x: 660, w: 540, boxed: true })]), 'asymmetric');
  // Boxes, in a row or one under another.
  assert.equal(listLook([at(0, { w: 355, boxed: true }), at(0, { x: 463, w: 355, boxed: true })]), 'cards');
  assert.equal(listLook([at(0, { boxed: true }), at(160, { boxed: true })]), 'cards');
  // Unboxed, one under another: rows when each reads across, ruled columns when each is a block under a rule.
  assert.equal(listLook([at(0, { ruled: true, across: true }), at(80, { ruled: true, across: true })]), 'single_column');
  assert.equal(listLook([at(0, { ruled: true }), at(160, { ruled: true })]), 'ruled_columns');
  assert.equal(listLook([at(0), at(160)]), 'single_column');
  // Unboxed, side by side: columns.
  assert.equal(listLook([at(0, { w: 355, ruled: true }), at(0, { x: 463, w: 355, ruled: true })]), 'ruled_columns');
});
