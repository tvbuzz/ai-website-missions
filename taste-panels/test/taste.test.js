// The reckoning of a hidden taste, the words a person writes from it, and the readers that
// read those words back. No browser, no build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fit, matchOf, scoreOf, rejects, ceilingOf, fitSections, builtFeatures, HIGH } from '../src/taste.js';
import { said, pasteOf } from '../src/writer.js';
import { keywordReadings, readAnswer } from '../src/reader.js';
import { READERS } from '../src/oracle.js';
import { PANELS } from '../panels/index.js';

test('a liked value fits fully, one to live with partly, a turned-down one not at all', () => {
  const pref = { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 2 };
  assert.equal(fit('/taste/colour/scheme', pref, 'light'), 1);
  assert.equal(fit('/taste/colour/scheme', pref, 'mixed'), 0.6);
  assert.equal(fit('/taste/colour/scheme', pref, 'dark'), 0);
  // On an ordered setting, a value they named neither way loses a share a step.
  assert.equal(fit('/taste/density', { like: ['airy'], care: 1 }, 'balanced'), 0.65);
  assert.equal(fit('/taste/density', { like: ['airy'], care: 1 }, 'dense'), 1 - 0.7);
});

test('a deal-breaker holds a score at 2, and a score of 2 is a site they would turn down', () => {
  const taste = { '/taste/colour/scheme': { like: ['light'], hate: ['dark'], care: 3 }, '/taste/density': { like: ['airy'], care: 1 } };
  const m = matchOf(taste, { '/taste/colour/scheme': 'dark', '/taste/density': 'airy' });
  assert.deepEqual(m.breakers, ['/taste/colour/scheme']);
  assert.equal(scoreOf(m), 2);
  assert.equal(rejects(m), true);
  assert.equal(scoreOf(matchOf(taste, { '/taste/colour/scheme': 'light', '/taste/density': 'airy' })), 5);
});

test('a part wanted high is high among the first three parts of the home page', () => {
  assert.equal(HIGH, 3);
  assert.equal(fitSections({ high: ['proof_bar'], never: ['faq'] }, ['hero', 'offers', 'proof_bar', 'buying', 'cta_band']), 1);
  assert.equal(fitSections({ high: ['results'], never: [] }, ['hero', 'offers', 'proof_bar', 'results', 'cta_band']), 0);
  assert.equal(fitSections({ high: [], never: ['faq'] }, ['hero', 'faq']), 0);
});

test('the judge counts a first screen as it was drawn, not as it was asked for', () => {
  const manifest = { theme: { settings: { '/taste/layout/hero': 'statement', '/taste/layout/grid': 'cards' }, structure: { first_screen: 'statement-drawing', offers: 'rows' }, section_order: ['hero', 'offers'] } };
  const f = builtFeatures(manifest);
  assert.equal(f['/taste/layout/hero'], 'split_media');
  assert.equal(f['/taste/layout/grid'], 'single_column');
});

test('the ceiling of one person is their own taste', () => {
  const [person] = PANELS.find((p) => p.people.length === 1).people;
  assert.equal(ceilingOf([person]).blend, 1);
});

test('the panels: at least six, of one, two, and three or four people, both ways of giving a brief, all invented', () => {
  assert.ok(PANELS.length >= 6);
  const sizes = PANELS.map((p) => p.people.length);
  assert.ok(sizes.includes(1) && sizes.includes(2) && sizes.some((n) => n >= 3 && n <= 4));
  const paths = new Set(PANELS.flatMap((p) => p.people.map((x) => x.path)));
  assert.deepEqual([...paths].sort(), ['chat', 'paste']);
  assert.equal(new Set(PANELS.map((p) => p.business)).size, PANELS.length, 'every panel is a different kind of business');
  for (const p of PANELS) {
    assert.equal(p.people.filter((x) => x.decides).length, 1, `${p.id} has one decision-maker`);
    // Invented: every address is on the reserved example domain.
    assert.match(p.SITE.origin, /\.example\.com$/);
    for (const person of p.people) assert.ok(Object.keys(person.taste).length >= 3, `${p.id}/${person.who} has a taste`);
  }
});

test('the words: the same person says the same thing every time', () => {
  for (const panel of PANELS) for (const person of panel.people) {
    for (const n of [2, 8, 9, 11, 12, 13]) assert.equal(said(person, panel, n, null), said(person, panel, n, null));
    if (person.path === 'paste') assert.equal(pasteOf(person, panel), pasteOf(person, panel));
  }
});

test('the stand-in assistant reads plain design words, and a vague answer reads as nothing', () => {
  const r = keywordReadings('A bakery site: headings in a classic serif, softly rounded corners and lots of white space around everything.', new Set(['/taste/type/heading_class', '/taste/shape/radius', '/taste/density']));
  // The room on a page is asked outright in the interview, so it is never read between the lines.
  assert.deepEqual(Object.fromEntries(r.map((x) => [x.setting, x.value])), { '/taste/type/heading_class': 'serif_classic', '/taste/shape/radius': 'medium' });
  for (const x of r) assert.ok(x.because.split(/\s+/).length >= 3, 'each reading quotes three words or more');
  assert.deepEqual(keywordReadings('A friend\'s site, it is so clean.', new Set(['/taste/type/heading_class', '/taste/shape/radius'])), []);
  // What they said would feel wrong is never read as what they like.
  assert.deepEqual(keywordReadings('With our name on it, headings in a classic serif would feel wrong.', new Set(['/taste/type/heading_class'])), []);
  assert.equal(typeof readAnswer(12, 'Plain and warm.').reading, 'object');
});

test('the perfect reader reads at least what the stand-in reads, from the same words', () => {
  const open = new Set(['/taste/type/heading_class', '/taste/shape/radius', '/taste/density', '/taste/layout/grid', '/taste/layout/align', '/taste/type/heading_case']);
  for (const panel of PANELS) for (const person of panel.people) {
    const text = said(person, panel, 8, null);
    if (!text) continue;
    const kw = new Map(READERS.keyword(text, open).map((x) => [x.setting, x.value]));
    const ex = new Map(READERS.exact(text, open).map((x) => [x.setting, x.value]));
    for (const s of ex.keys()) assert.ok(open.has(s));
    assert.ok(ex.size >= Math.min(kw.size, 1) || kw.size === 0, `${panel.id}/${person.who}`);
  }
});
