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

const item = (h, href, style) => `<li style="${style}"><h3>${h}</h3><p>Words about ${h}.</p>${href ? `<a href="${href}">More</a>` : ''}</li>`;
const page = (offers) => `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif} section{padding:60px 40px} ul{list-style:none;padding:0;display:flex;gap:20px} .rows{display:block} li{flex:1}</style></head><body><main>
<section><h1>A plain first screen</h1><p>One sentence.</p></section>
<section><h2>How it works</h2><ul>${['Call', 'Visit', 'Measure', 'Report'].map((h) => item(h, null, 'border:1px solid #333;background:#eee')).join('')}</ul></section>
<section><h2>What we offer</h2><ul class="${offers}">${['Audit', 'Plan', 'Certificate'].map((h, i) => item(h, `../offer-${i}/`, offers === 'rows' ? 'border-top:1px solid #333' : 'border:1px solid #333;background:#f4f4f4')).join('')}</ul></section>
</main></body></html>`;

test('the lists are read from the one that leads to other pages, not from a longer one that leads nowhere', { skip }, async () => {
  assert.ok(chromium, 'Playwright is not installed: set SKIP_BROWSER_TESTS=1 to leave this test out on purpose.');
  const { openEyes, serveFolder } = await import('../src/eyes.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-panels-eyes-'));
  fs.mkdirSync(path.join(dir, 'cards'));
  fs.mkdirSync(path.join(dir, 'rows'));
  fs.writeFileSync(path.join(dir, 'cards', 'index.html'), page(''));
  fs.writeFileSync(path.join(dir, 'rows', 'index.html'), page('rows'));
  const served = await serveFolder(dir);
  const eyes = await openEyes();
  try {
    // The method's four boxed steps stand the same on both pages; only the offers change.
    assert.equal((await eyes.see(`${served.url}/cards/`)).seen['/taste/layout/grid'], 'cards');
    assert.equal((await eyes.see(`${served.url}/rows/`)).seen['/taste/layout/grid'], 'single_column');
  } finally { await eyes.close(); await served.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
