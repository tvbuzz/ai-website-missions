// A version's own arrangement: a review round may ask for another kind of first screen, or
// another way of setting out lists, and the build draws it with the core's fixed blocks while
// the version keeps its direction's family (core/theme/structure.js, core/theme/versions.js).
// A version with no arrangement builds exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { built, copyOf, read, sample, tmp } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('arranged'), quiet: true, ...options });
const withRounds = (rounds, lock) => copyOf(sample, (edit) => edit('brief.json', (b) => {
  b.status = 'directions_shown';
  b.approval = { state: 'direction_chosen', brief_confirmed_by: b.approval.brief_confirmed_by, chosen_direction: 'd1', rounds };
  if (lock) b.taste.layout.hero.locked = true;
}));
const screen = (from, to) => ({ setting: '/arrangement/first_screen', from, to, what: 'One strong sentence', asked_by: 's2' });
const lists = (from, to) => ({ setting: '/arrangement/lists', from, to, what: 'In ruled columns', asked_by: 's3' });

test('a version asked for one strong sentence and ruled lists draws them, and stays its direction', async () => {
  const d1 = await built(sample, { direction: 'd1', draft: true });
  const site = withRounds([{ n: 1, version: 'd1-r1', changes: [screen(null, 'statement'), lists(null, 'ruled_columns')] }]);
  const r1 = await build(site, { direction: 'd1-r1', draft: true });
  const t = r1.manifest.theme;
  assert.deepEqual(t.arrangement, { first_screen: 'statement', lists: 'ruled_columns' });
  assert.equal(t.structure.first_screen, 'statement');
  assert.deepEqual([t.structure.offers, t.structure.insights], ['ruled', 'ruled']);
  // Its family, its settings and its home page's parts are still the direction's.
  assert.equal(t.structure.family, d1.manifest.theme.structure.family);
  assert.equal(t.settings['/taste/layout/hero'], d1.manifest.theme.settings['/taste/layout/hero']);
  assert.deepEqual(t.section_order, d1.manifest.theme.section_order);
  assert.match(read(r1, 'index.html'), /data-section="hero"/);
  // A later round can take the arrangement back to none.
  const back = withRounds([{ n: 1, version: 'd1-r1', changes: [screen(null, 'statement')] }, { n: 2, version: 'd1-r2', changes: [screen('statement', null)] }]);
  const r2 = await build(back, { direction: 'd1-r2', draft: true });
  assert.equal(r2.manifest.theme.arrangement, undefined);
  assert.equal(r2.manifest.theme.structure.first_screen, d1.manifest.theme.structure.first_screen);
});

test('the direction alone has no arrangement and builds the same pages as before', async () => {
  const d1 = await built(sample, { direction: 'd1' });
  assert.equal(d1.manifest.theme.arrangement, undefined);
});

test('an arrangement the core does not draw, one made on top of another, or one a locked first screen forbids, stops the build and names it', async () => {
  const stops = (changes, lock) => build(withRounds([{ n: 1, version: 'd1-r1', changes }], lock), { draft: true });
  await assert.rejects(stops([screen(null, 'carousel')]), /asks \/arrangement\/first_screen for "carousel", which the core does not draw/);
  await assert.rejects(stops([lists('cards', 'ruled_columns')]), /changes \/arrangement\/lists from "cards", but at that point this version has null/);
  await assert.rejects(stops([screen(null, 'statement')], true), /changes \/arrangement\/first_screen, which would change how \/taste\/layout\/hero looks, and the brief has locked it/);
  // The locked value's own look keeps what was agreed: figures, on a first screen locked as figures.
  const own = await build(withRounds([{ n: 1, version: 'd1-r1', changes: [screen(null, 'data_led')] }], true), { direction: 'd1-r1', draft: true });
  assert.deepEqual(own.manifest.theme.arrangement, { first_screen: 'data_led' });
});
