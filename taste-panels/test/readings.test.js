// The three readings the harness once got wrong, each held here: the stand-in reader keeps a
// part of the home page whose name has "and" in it whole, the eyes count a figure with a unit
// after it, and the eyes read the strength of colour by the core's own limits. The browser tests
// open Chromium; set SKIP_BROWSER_TESTS=1 to leave them out on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readAnswer } from '../src/reader.js';
import { FIGURE, perceive, serveFolder } from '../src/eyes.js';

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* told below */ }
const skip = process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false;
const need = () => assert.ok(chromium, 'Playwright is not installed, so the eyes cannot be tried. Install it (see the root read-me), or set SKIP_BROWSER_TESTS=1 to leave these tests out on purpose.');

// --- the reader: "the questions and answers" is one part ---------------------------------------
const rules = (text) => readAnswer(13, text).reading;
const sectionsOf = (items) => items.filter((x) => x.kind === 'section').map((x) => x.section);

test('the reader keeps "the questions and answers" whole, so a wanted FAQ reaches the brief', () => {
  const r = rules('Must have the questions and answers, a price list and the team.');
  assert.deepEqual(r.must_haves.map((x) => x.text), ['the questions and answers', 'a price list', 'the team']);
  assert.deepEqual(sectionsOf(r.must_haves), ['faq', 'pricing', 'team']);
  // In the middle of a list, after a part that is a part on its own, and in a never.
  assert.deepEqual(sectionsOf(rules('Must have prices and questions and answers.').must_haves), ['pricing', 'faq']);
  assert.deepEqual(sectionsOf(rules('Never a newsletter, the questions and answers.').must_nots), ['newsletter', 'faq']);
});

test('the reader still splits at "and" where each half is a part, or neither half joins into one', () => {
  assert.deepEqual(sectionsOf(rules('Must have the team and the results.').must_haves), ['team', 'results']);
  const r = rules('Must have parking details and opening hours.');
  assert.deepEqual(r.must_haves.map((x) => [x.text, x.kind]), [['parking details', 'content'], ['opening hours', 'content']]);
  assert.deepEqual(rules('No pictures of stock handshakes and city skylines.').pictures_never, ['stock handshakes', 'city skylines']);
});

// --- the eyes: a figure with a unit is a figure -------------------------------------------------
test('a number standing alone, with a sign, a share or a unit of time after it, is a figure', () => {
  for (const t of ['9 days', '3,400', '40%', '£12k', '24 hours', '3 weeks', '2 years', '1 month', '15 mins', '98 per cent', '4x', '500+', ' 12 days ']) assert.ok(FIGURE.test(t), `"${t}" is a figure`);
  for (const t of ['9 days sooner', 'Paid 9 days sooner', 'days', 'about 9 days', '9 dayz', 'since 1998, in Leeds', '']) assert.ok(!FIGURE.test(t), `"${t}" is not a figure`);
});

// --- the eyes: strength of colour by the core's own limits --------------------------------------
const core = JSON.parse(fs.readFileSync(new URL('../../core/schema/taste-tokens.json', import.meta.url), 'utf8'));
const limit = (v) => core.settings['/taste/colour/saturation'].values[v].limits.primary_chroma_max;
const page = (colours, sectionBgs = ['rgb(255, 255, 255)']) => ({ vw: 1280, sectionBgs, inkOfSections: [], colours, h1: null, h2: null, bodySize: 16, pictures: 0, hero: null, items: [], radii: [], pads: [], heights: [], sections: sectionBgs.length });

test('the eyes read the strength of colour where the core sets its limits', () => {
  // The core's own limits: muted up to 0.09 of chroma, moderate up to 0.15.
  assert.equal(limit('muted'), 0.09);
  assert.equal(limit('moderate'), 0.15);
  // A clear red (chroma about 0.2) is vivid, a soft orange (about 0.12) moderate, a brown-grey
  // (about 0.045) muted: by the strongest colour on the page, whatever else is there.
  assert.equal(perceive(page(['rgb(224, 65, 79)']))['/taste/colour/saturation'], 'vivid');
  assert.equal(perceive(page(['rgb(240, 179, 106)']))['/taste/colour/saturation'], 'moderate');
  assert.equal(perceive(page(['rgb(122, 106, 79)']))['/taste/colour/saturation'], 'muted');
  assert.equal(perceive(page(['rgb(122, 106, 79)', 'rgb(224, 65, 79)', 'rgb(255, 255, 255)']))['/taste/colour/saturation'], 'vivid');
  // A colour past the core's moderate limit is never read as moderate.
  assert.equal(perceive(page(['rgb(163, 35, 59)']))['/taste/colour/saturation'], 'vivid'); // chroma about 0.163
});

// --- the same in the browser ----------------------------------------------------------------------
async function look(html) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-panels-eyes-'));
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  const served = await serveFolder(dir);
  const { openEyes } = await import('../src/eyes.js');
  const eyes = await openEyes();
  try { return (await eyes.see(`${served.url}/`, ['header', 'hero', 'offers', 'footer'])).seen; } finally { await eyes.close(); await served.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const shell = (hero, { bg = '#ffffff', ink = '#16181d', button = '#1d4ed8' } = {}) => `<!doctype html><html><head><style>
body { margin: 0; font: 16px/1.5 Georgia, serif; background: ${bg}; color: ${ink}; }
section { padding: 80px 40px; } .big { font-size: 48px; } a.button { background: ${button}; color: #fff; padding: 10px 16px; display: inline-block; }
</style></head><body><main>
<section><h1>Invoices paid sooner</h1>${hero}<p>Plain words under the headline.</p><a class="button" href="/start/">Start</a></section>
<section><h2>What we offer</h2><p>Some text so the section has height enough to be seen as one.</p></section>
</main></body></html>`;

test('in the browser: two figures with units in the first screen make a first screen of figures', { skip }, async () => {
  need();
  const seen = await look(shell('<div><span class="big">9 days</span> <span class="big">3,400</span></div>'));
  assert.equal(seen['/taste/layout/hero'], 'data_led');
  // The same words in a sentence are no figures.
  const words = await look(shell('<p class="big">Paid 9 days sooner</p>'));
  assert.equal(words['/taste/layout/hero'], 'statement');
});

test('in the browser: a vivid button is seen vivid, a soft one on a dark page moderate', { skip }, async () => {
  need();
  assert.equal((await look(shell('', { button: '#e0414f' })))['/taste/colour/saturation'], 'vivid');
  assert.equal((await look(shell('', { bg: '#16141f', ink: '#f2f3f5', button: '#f0b36a' })))['/taste/colour/saturation'], 'moderate');
});
