// The capitals in headings and where the words stand can be asked for on the review screen, as
// the heading typeface can: chosen by name, a line the build makes on every page. Before, they
// had no way there, so an ask for them was a record nobody builds, and a decision-maker who
// accepted it sent the round back for a version that came back the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { linesFor } from '../src/lines.js';
import { outcomeOf } from '../src/outcome.js';
import { ASPECTS } from '../src/vocab.js';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { buildSite } from '../../core/index.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, writeBrief, tmp, here } from './helpers.js';

const CASE = '/taste/type/heading_case';
const ALIGN = '/taste/layout/align';
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', 'hero', 'offers', 'cta_band', 'footer'] }];
const order = ['hero', 'offers', 'cta_band'];
const version = (id, settings = {}) => ({
  id, name: `Version ${id}`, settings: { [CASE]: 'sentence', [ALIGN]: 'left', '/taste/layout/hero': 'statement', '/taste/layout/grid': 'cards', ...settings },
  section_order: order, pages, looks: { first_screen: 'statement', lists: 'cards' }, origin: { looks: { first_screen: 'statement', lists: 'cards' }, section_order: order },
});
const def = (versions = [version('d1')], locked = []) => ({ versions, locked, rules: [], people: [{ id: 'p1', role: 'Owner' }, { id: 'p2', role: 'Designer' }] });
let at = 0;
const mark = (by, part, aspect, way, v = 'd1') => ({ by, version: v, page: '/', part, verdict: 'change', aspect, way, comment: '', at: at++ });
const byKey = (lines) => Object.fromEntries(lines.map((l) => [l.key, l]));

test('the screen offers the capitals in headings under Type, and where the words stand under Layout', () => {
  assert.deepEqual(Object.keys(ASPECTS.type.ways), ['quieter', 'bolder', 'larger', 'smaller', 'sentence_case', 'title_case', 'capitals', 'other']);
  assert.deepEqual([ASPECTS.type.ways.sentence_case.step, ASPECTS.type.ways.title_case.step, ASPECTS.type.ways.capitals.step], [{ setting: CASE, to: 'sentence' }, { setting: CASE, to: 'title' }, { setting: CASE, to: 'upper' }]);
  assert.deepEqual(ASPECTS.layout.ways.words_left.step, { setting: ALIGN, to: 'left' });
  assert.deepEqual(ASPECTS.layout.ways.words_centred.step, { setting: ALIGN, to: 'centre' });
  // The values are the core's own, and the screen names every way the store takes.
  const tokens = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'core', 'schema', 'taste-tokens.json'), 'utf8'));
  const values = (s) => Object.keys((tokens.tokens ?? tokens)[s]?.values ?? tokens.settings?.[s]?.values ?? {});
  for (const w of ['sentence_case', 'title_case', 'capitals']) assert.ok(values(CASE).includes(ASPECTS.type.ways[w].step.to), w);
  for (const w of ['words_left', 'words_centred']) assert.ok(values(ALIGN).includes(ASPECTS.layout.ways[w].step.to), w);
  const screen = fs.readFileSync(path.join(here, '..', 'screen', 'screen.js'), 'utf8');
  for (const [aspect, ways] of [['type', ['sentence_case', 'title_case', 'capitals']], ['layout', ['words_left', 'words_centred']]]) {
    const row = screen.split('\n').find((l) => l.trimStart().startsWith(`${aspect}: [`));
    for (const w of ways) assert.match(row, new RegExp(`\\b${w}: '`), `the screen labels ${aspect}/${w}`);
  }
});

test('headings in capitals and centred words are lines the build makes, on every page', () => {
  const lines = byKey(linesFor(def(), [mark('p1', 'hero', 'type', 'capitals'), mark('p2', 'offers', 'layout', 'words_centred')], [], 'd1'));
  const caps = lines['set:/taste/type/heading_case:"upper"'];
  assert.equal(caps.kind, 'setting');
  assert.deepEqual(caps.changes, [{ setting: CASE, from: 'sentence', to: 'upper' }]);
  assert.equal(caps.what, 'All in capitals: capitals in headings from as in a sentence to all capitals, on every page');
  const centred = lines['set:/taste/layout/align:"centre"'];
  assert.deepEqual(centred.changes, [{ setting: ALIGN, from: 'left', to: 'centre' }]);
  assert.equal(centred.what, 'Words centred: alignment of the words from left to centred, on every page');
  // Neither is a structural point: the version keeps its first screen and lists, by name.
  assert.deepEqual([caps.alternatives, centred.alternatives], [[], []]);
});

test('what the version has already is a record, and two asks for other capitals are alternatives', () => {
  const lines = linesFor(def(), [mark('p1', 'hero', 'layout', 'words_left'), mark('p1', 'offers', 'type', 'title_case'), mark('p2', 'cta_band', 'type', 'capitals')], [], 'd1');
  const [left, title, upper] = lines;
  assert.equal(left.kind, 'record');
  assert.match(left.what, /The alignment of the words is already so, so a person decides what to do$/);
  assert.deepEqual(title.alternatives, [upper.key]);
  assert.deepEqual(upper.alternatives, [title.key]);
});

test('a locked capitals setting is a line that reopens it, never a change made on the quiet', () => {
  const [line] = linesFor(def([version('d1')], [CASE]), [mark('p2', 'hero', 'type', 'capitals')], [], 'd1');
  assert.equal(line.kind, 'setting');
  assert.deepEqual(line.reopens, ['The capitals in headings was agreed and locked in the brief']);
});

test('asked on another version, centred words reach the version the decision-maker chose', () => {
  const lines = linesFor(def([version('d1'), version('d2', { [ALIGN]: 'centre' })]), [mark('p2', 'hero', 'layout', 'words_centred', 'd2')], [], 'd1');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].changes, [{ setting: ALIGN, from: 'left', to: 'centre' }]);
  assert.deepEqual(lines[0].on, ['d2']);
});

test('the outcome carries both, and the next build draws headings in capitals and centred words', async () => {
  // The sample's brief agreed its capitals and locked them: this copy leaves them open.
  const site = siteCopy(sample, (b) => { const x = briefAsOf(b, 1); x.taste.type.heading_case.locked = false; return x; });
  const r1 = await buildReview({ siteDir: site, outDir: tmp('caps-r1'), browser: false, quiet: true });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  assert.equal((await assessor.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'type', way: 'capitals', comment: '' })).status, 200);
  assert.equal((await office.put('mark', { version: 'd1', page: '/', part: 'offers', verdict: 'change', aspect: 'layout', way: 'words_centred', comment: '' })).status, 200);
  for (const [p, sc] of [[assessor, [4, 3, 2]], [office, [3, 5, 2]], [md, [5, 3, 1]]]) {
    await scoreAll(p, [['d1', sc[0]], ['d2', sc[1]], ['d3', sc[2]]]);
    assert.equal((await p.post('hand-in')).status, 200);
  }
  await md.put('base', { version: 'd1' });
  const lines = (await md.state()).data.decide.lines;
  assert.deepEqual(lines.map((l) => l.key).sort(), ['set:/taste/layout/align:"centre"', 'set:/taste/type/heading_case:"upper"']);
  for (const l of lines) assert.equal((await md.put('answer', { line: l.key, answer: 'accept' })).status, 200, l.key);
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.changes.map((c) => [c.setting, c.from, c.to]).sort(), [[ALIGN, 'left', 'centre'], [CASE, 'sentence', 'upper']]);

  const { brief, version: v } = applyOutcome(readBrief(site), outcome);
  writeBrief(site, brief);
  const before = await buildSite({ siteDir: site, outDir: tmp('caps-d1'), direction: 'd1', draft: true, quiet: true });
  const after = await buildSite({ siteDir: site, outDir: tmp('caps-r'), direction: v, draft: true, quiet: true });
  const t = after.manifest.theme;
  assert.equal(t.settings[CASE], 'upper');
  assert.equal(t.settings[ALIGN], 'centre');
  assert.equal(t.structure.centred, true);
  assert.equal(before.manifest.theme.structure.centred, false);
  // The page's own styles say so: headings set in capitals, words centred.
  const css = fs.readdirSync(path.join(after.pub, 'assets')).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(after.pub, 'assets', f), 'utf8')).join('\n')
    + fs.readFileSync(path.join(after.pub, 'index.html'), 'utf8');
  assert.match(css, /--head-case:\s*uppercase/);
  assert.match(css, /--align:\s*center/);
  // Its direction stays its own.
  assert.equal(t.structure.family, before.manifest.theme.structure.family);
});
