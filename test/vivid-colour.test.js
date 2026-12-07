// Strength of colour with no colour given: a brief that asks for vivid colour and names no
// brand colour gets a main colour that is really vivid (above the token table's own moderate
// limit), on light, dark and mixed pages, and its links and buttons still read. Every brief
// here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveTheme, buildSite } from '../core/index.js';
import { tokenTable } from '../core/foundation/load.js';
import { completePalette, defaultPrimary, contrast, oklch } from '../core/theme/colour.js';
import { sample, tmp, copyOf, read } from './helpers.js';

const table = tokenTable();
const strength = table.settings['/taste/colour/saturation'].values;
const floor = strength.moderate.limits.primary_chroma_max;
const cap = strength.vivid.limits.primary_chroma_max;
const chroma = { floor, cap };
const brief = () => JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8'));

// The sample's brief with no palette and no brand colour, so the main colour comes from the tone.
const noColour = (b, saturation, scheme) => {
  delete b.taste.colour.palette;
  b.taste.colour.brand_colours.value = { policy: 'none_exist', colours: [] };
  b.taste.colour.saturation.value = saturation;
  for (const d of b.directions) {
    delete d.settings['/taste/colour/palette'];
    if (scheme) d.settings['/taste/colour/scheme'] = scheme;
  }
  return b;
};

test('vivid with no colour given: stronger than the moderate limit, within the vivid one, and readable', () => {
  assert.ok(floor > 0 && cap > floor, 'the token table states both limits');
  for (const scheme of ['light', 'dark', 'mixed']) for (const warmth of [undefined, 1, 2, 3, 4, 5]) for (const formality of [1, 2, 3, 4, 5]) {
    const at = `${scheme}, warmth ${warmth}, formality ${formality}`;
    const p = completePalette(null, scheme, null, { warmth, formality, saturation: 'vivid', chroma });
    const { C } = oklch(p.primary);
    assert.ok(C > floor, `${at}: ${p.primary} has chroma ${C.toFixed(3)}, not above the moderate limit ${floor}`);
    assert.ok(C <= cap, `${at}: ${p.primary} has chroma ${C.toFixed(3)}, above the vivid limit ${cap}`);
    assert.ok(contrast(p.primary, p.background) >= 4.5, `${at}: a link in ${p.primary} reads on ${p.background}`);
    assert.equal(p.button, p.primary, `${at}: the button is the main colour itself, not a greyer shade of it`);
    assert.ok(contrast(p.on_button, p.button) >= 4.5, `${at}: a button's words read`);
  }
});

test('vivid is the moderate colour made stronger: same family, more chroma, every warmth', () => {
  for (const scheme of ['light', 'dark']) for (const warmth of [1, 2, 3, 4, 5]) {
    const moderate = completePalette(null, scheme, null, { warmth, formality: 3, saturation: 'moderate', chroma }).primary;
    const vivid = completePalette(null, scheme, null, { warmth, formality: 3, saturation: 'vivid', chroma }).primary;
    assert.ok(oklch(vivid).C > oklch(moderate).C, `${scheme} ${warmth}: ${vivid} is stronger than ${moderate}`);
    const turn = Math.abs(((oklch(vivid).h - oklch(moderate).h + 540) % 360) - 180);
    assert.ok(turn <= 60, `${scheme} ${warmth}: ${vivid} stays near the hue of ${moderate} (${turn.toFixed(0)} degrees apart)`);
  }
  // Five warmths still give five colours.
  for (const scheme of ['light', 'dark']) {
    const five = [1, 2, 3, 4, 5].map((warmth) => completePalette(null, scheme, null, { warmth, saturation: 'vivid', chroma }).primary);
    assert.equal(new Set(five).size, 5, `${scheme}: ${five.join(' ')}`);
  }
});

test('vivid reads on a background the brief gave, light or dark', () => {
  for (const [scheme, background, ink] of [['light', '#f6f1e7', '#1c1a17'], ['light', '#eef3f8', '#0d1b2a'], ['dark', '#1a1a2e', '#f4f1ea'], ['dark', '#22201c', '#f2efe9']]) {
    for (const warmth of [1, 2, 3, 4, 5]) {
      const p = completePalette({ background, ink }, scheme, null, { warmth, saturation: 'vivid', chroma });
      assert.ok(oklch(p.primary).C > floor, `${background} ${warmth}: ${p.primary}`);
      assert.ok(contrast(p.primary, background) >= 4.5, `${background} ${warmth}: a link in ${p.primary} reads (${contrast(p.primary, background).toFixed(2)})`);
      assert.ok(contrast(p.on_button, p.button) >= 4.5, `${background} ${warmth}: a button's words read`);
    }
  }
});

test('colours the brief gives are never changed by vivid, and muted and moderate within their limits draw as before', () => {
  assert.equal(completePalette({ primary: '#5a6b7c' }, 'light', null, { warmth: 4, saturation: 'vivid', chroma }).primary, '#5a6b7c');
  assert.equal(completePalette(null, 'light', { colours: ['#4f6d5a'], policy: 'keep_exact' }, { warmth: 4, saturation: 'vivid', chroma }).primary, '#4f6d5a');
  assert.equal(completePalette(null, 'dark', { colours: ['#7a6a58'], policy: 'evolve' }, { warmth: 1, saturation: 'vivid', chroma }).primary, '#7a6a58');
  // The quieter strengths: the colours they drew at 0.18.0, where those lay within their limits
  // (0.21.1 brought the ones above them down: quiet-colour.test.js).
  assert.equal(defaultPrimary('light', { warmth: 4, saturation: 'moderate' }, '#ffffff', '#16181d'), '#9a4a0c');
  assert.equal(defaultPrimary('dark', { warmth: 4, saturation: 'moderate' }, '#0f1115', '#f2f3f5'), '#f0b36a');
  assert.equal(defaultPrimary('light', { warmth: 2, saturation: 'muted' }, '#ffffff', '#16181d'), '#346e7c');
  assert.equal(defaultPrimary('light', { warmth: 3, saturation: 'moderate', formality: 4 }, '#ffffff', '#16181d'), '#1d6241');
  assert.equal(defaultPrimary('dark', { warmth: 1, saturation: 'muted' }, '#0f1115', '#f2f3f5'), '#7e9acc');
});

test('through the theme: a vivid brief with no colour draws a vivid main colour, a moderate one does not', () => {
  for (const scheme of ['light', 'dark', 'mixed']) {
    const vivid = resolveTheme(noColour(brief(), 'vivid', scheme), table, 'd1');
    const moderate = resolveTheme(noColour(brief(), 'moderate', scheme), table, 'd1');
    assert.deepEqual(vivid.problems, [], scheme);
    assert.ok(oklch(vivid.vars['--primary']).C > floor, `${scheme}: ${vivid.vars['--primary']}`);
    assert.notEqual(vivid.vars['--primary'], moderate.vars['--primary'], `${scheme}: vivid and moderate differ`);
    assert.equal(vivid.vars['--link'], vivid.vars['--primary'], `${scheme}: links are in the main colour`);
    for (const c of vivid.contrasts) assert.ok(c.ratio >= c.needs, `${scheme}: ${c.label} ${c.ratio}`);
  }
});

test('a built site: the stylesheet carries the vivid main colour and the build passes its contrast checks', async () => {
  // The sample's three directions are mixed, light and dark.
  const dir = copyOf(sample, (edit) => edit('brief.json', (b) => noColour(b, 'vivid')));
  for (const [direction, scheme] of [['d1', 'mixed'], ['d2', 'light'], ['d3', 'dark']]) {
    const b = await buildSite({ siteDir: dir, outDir: tmp('vivid'), quiet: true, direction });
    assert.equal(b.manifest.theme.settings['/taste/colour/scheme'], scheme);
    for (const c of b.manifest.theme.contrasts) assert.ok(c.ratio >= c.needs, `${scheme}: ${c.label} ${c.ratio}`);
    const primary = read(b, 'index.html').match(/--primary:\s*(#[0-9a-f]{6})/i)[1];
    assert.ok(oklch(primary).C > floor, `${scheme}: the page's main colour ${primary} is vivid`);
    assert.equal(b.manifest.theme.settings['/taste/colour/saturation'], 'vivid');
  }
});
