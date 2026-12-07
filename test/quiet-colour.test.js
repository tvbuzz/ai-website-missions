// Strength of colour with no colour given, the quiet side: a brief that asks for muted or
// moderate colour and names no brand colour gets a main colour no stronger than the token
// table's own limit for that strength, on light, dark and mixed pages, at every warmth and
// formality, and its links and buttons still read. Every brief here is made up.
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
const limit = { muted: strength.muted.limits.primary_chroma_max, moderate: strength.moderate.limits.primary_chroma_max };
const chroma = { muted: limit.muted, floor: limit.moderate, cap: strength.vivid.limits.primary_chroma_max };
const brief = () => JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8'));
// warmth 1 is the cool blue that was too strong for both strengths on a light page.
const noColour = (b, saturation, scheme, warmth = 1) => {
  delete b.taste.colour.palette;
  b.taste.colour.brand_colours.value = { policy: 'none_exist', colours: [] };
  b.taste.colour.saturation.value = saturation;
  for (const d of b.directions) {
    delete d.settings['/taste/colour/palette'];
    if (scheme) d.settings['/taste/colour/scheme'] = scheme;
    d.settings['/taste/tone/warmth'] = warmth;
  }
  return b;
};
const hueTurn = (a, b) => Math.abs(((oklch(a).h - oklch(b).h + 540) % 360) - 180);

test('muted and moderate with no colour given: within their limits, readable, buttons in the main colour', () => {
  assert.ok(limit.muted > 0 && limit.moderate > limit.muted, 'the token table states both limits');
  for (const saturation of ['muted', 'moderate']) for (const scheme of ['light', 'dark', 'mixed']) for (const warmth of [undefined, 1, 2, 3, 4, 5]) for (const formality of [undefined, 1, 2, 3, 4, 5]) {
    const at = `${saturation}, ${scheme}, warmth ${warmth}, formality ${formality}`;
    const p = completePalette(null, scheme, null, { warmth, formality, saturation, chroma });
    const { C } = oklch(p.primary);
    assert.ok(C <= limit[saturation], `${at}: ${p.primary} has chroma ${C.toFixed(3)}, above the ${saturation} limit ${limit[saturation]}`);
    assert.ok(contrast(p.primary, p.background) >= 4.5, `${at}: a link in ${p.primary} reads on ${p.background}`);
    assert.equal(p.button, p.primary, `${at}: the button is the main colour itself`);
    assert.ok(contrast(p.on_button, p.button) >= 4.5, `${at}: a button's words read`);
  }
});

test('the limits hold with no limits passed, from the core\'s own fallback', () => {
  for (const saturation of ['muted', 'moderate']) for (const warmth of [undefined, 1, 5]) {
    const c = defaultPrimary('light', { warmth, saturation }, '#ffffff', '#16181d');
    assert.ok(oklch(c).C <= limit[saturation], `${saturation} ${warmth}: ${c}`);
  }
});

test('the colours that were too strong come down at their own hue, and those within stay as they were', () => {
  // Before 0.21.1: light muted warmth 1 #3c5cb5 (0.146), formal #334b8f (0.116);
  // light moderate warmth 1 #1d4ed8 (0.217), formal #1b41a9 (0.172), warmth 5 #a3233b (0.163).
  const was = [
    [{ warmth: 1, saturation: 'muted', formality: 3 }, '#3c5cb5'],
    [{ warmth: 1, saturation: 'muted', formality: 4 }, '#334b8f'],
    [{ warmth: 1, saturation: 'moderate', formality: 3 }, '#1d4ed8'],
    [{ warmth: 1, saturation: 'moderate', formality: 4 }, '#1b41a9'],
    [{ warmth: 5, saturation: 'moderate', formality: 3 }, '#a3233b'],
  ];
  for (const [tone, before] of was) {
    const now = defaultPrimary('light', { ...tone, chroma }, '#ffffff', '#16181d');
    assert.notEqual(now, before, JSON.stringify(tone));
    assert.ok(oklch(now).C <= limit[tone.saturation], `${now}`);
    assert.ok(oklch(now).C <= limit[tone.saturation] - 0.005, `${now} is clearly within its limit`);
    assert.ok(oklch(now).C >= limit[tone.saturation] - 0.015, `${now} sits just under its limit, not greyer than it must be`);
    assert.ok(hueTurn(now, before) <= 3, `${now} keeps the hue of ${before}`);
  }
  // Within their limits already: unchanged.
  assert.equal(defaultPrimary('light', { warmth: 4, saturation: 'moderate', chroma }, '#ffffff', '#16181d'), '#9a4a0c');
  assert.equal(defaultPrimary('dark', { warmth: 4, saturation: 'moderate', chroma }, '#0f1115', '#f2f3f5'), '#f0b36a');
  assert.equal(defaultPrimary('light', { warmth: 2, saturation: 'muted', chroma }, '#ffffff', '#16181d'), '#346e7c');
});

test('muted stays quieter than moderate, and moderate quieter than vivid', () => {
  for (const scheme of ['light', 'dark']) for (const warmth of [1, 2, 3, 4, 5]) {
    const [m, mo, v] = ['muted', 'moderate', 'vivid'].map((saturation) => oklch(completePalette(null, scheme, null, { warmth, formality: 3, saturation, chroma }).primary).C);
    assert.ok(m <= mo && mo < v, `${scheme} ${warmth}: ${m.toFixed(3)} ${mo.toFixed(3)} ${v.toFixed(3)}`);
  }
});

test('within the limit on a background the brief gave', () => {
  for (const [scheme, background, ink] of [['light', '#f6f1e7', '#1c1a17'], ['light', '#eef3f8', '#0d1b2a'], ['dark', '#1a1a2e', '#f4f1ea']]) {
    for (const saturation of ['muted', 'moderate']) for (const warmth of [1, 2, 3, 4, 5]) {
      const p = completePalette({ background, ink }, scheme, null, { warmth, saturation, chroma });
      assert.ok(oklch(p.primary).C <= limit[saturation], `${background} ${saturation} ${warmth}: ${p.primary}`);
      assert.ok(contrast(p.primary, background) >= 4.5, `${background} ${saturation} ${warmth}: a link in ${p.primary} reads`);
      assert.ok(contrast(p.on_button, p.button) >= 4.5, `${background} ${saturation} ${warmth}: a button's words read`);
    }
  }
});

test('colours the brief gives are never changed, however strong', () => {
  assert.equal(completePalette({ primary: '#1d4ed8' }, 'light', null, { warmth: 1, saturation: 'muted', chroma }).primary, '#1d4ed8');
  assert.equal(completePalette(null, 'light', { colours: ['#e0115f'], policy: 'keep_exact' }, { warmth: 5, saturation: 'muted', chroma }).primary, '#e0115f');
  assert.equal(completePalette(null, 'light', { colours: ['#0047ff'], policy: 'evolve' }, { warmth: 1, saturation: 'moderate', chroma }).primary, '#0047ff');
});

test('through the theme and a built site: the limits come from the token table, and every contrast check passes', async () => {
  for (const saturation of ['muted', 'moderate']) for (const scheme of ['light', 'dark', 'mixed']) {
    const t = resolveTheme(noColour(brief(), saturation, scheme), table, 'd1');
    assert.deepEqual(t.problems, [], `${saturation} ${scheme}`);
    assert.ok(oklch(t.vars['--primary']).C <= limit[saturation], `${saturation} ${scheme}: ${t.vars['--primary']}`);
    for (const c of t.contrasts) assert.ok(c.ratio >= c.needs, `${saturation} ${scheme}: ${c.label} ${c.ratio}`);
  }
  const dir = copyOf(sample, (edit) => edit('brief.json', (b) => noColour(b, 'moderate')));
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await buildSite({ siteDir: dir, outDir: tmp('quiet'), quiet: true, direction });
    for (const c of b.manifest.theme.contrasts) assert.ok(c.ratio >= c.needs, `${direction}: ${c.label} ${c.ratio}`);
    const primary = read(b, 'index.html').match(/--primary:\s*(#[0-9a-f]{6})/i)[1];
    assert.ok(oklch(primary).C <= limit.moderate, `${direction}: the page's main colour ${primary}`);
  }
});
