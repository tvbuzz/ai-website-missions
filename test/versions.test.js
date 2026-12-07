// A version of a direction: the direction with the changes of the approval's rounds that
// worked on it, as the client's review accepted them (core/theme/versions.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildSite } from '../core/index.js';
import { versionOf, defaultVersion, parseVersion } from '../core/theme/versions.js';
import { built, copyOf, read, sample, tmp } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('version'), quiet: true, ...options });
// The sample's brief before its approval, with the rounds a test gives it.
const withRounds = (rounds, approval = {}) => copyOf(sample, (edit) => edit('brief.json', (b) => {
  b.status = 'directions_shown';
  b.approval = { state: 'direction_chosen', brief_confirmed_by: b.approval.brief_confirmed_by, chosen_direction: 'd1', rounds, ...approval };
}));
const calmer = { setting: '/taste/colour/saturation', from: 'moderate', to: 'muted', what: 'Calmer colours', asked_by: 's2' };
const noFaq = (order) => ({ setting: '/section_order', from: order, to: order.filter((s) => s !== 'faq'), what: 'Leave the questions out of the home page', asked_by: 's3' });

test('a version is its direction with the changes of each round on it, in order; the direction alone is still the direction', async () => {
  const d1 = await built(sample, { direction: 'd1', draft: true });
  const order = d1.manifest.theme.section_order;
  const site = withRounds([
    { n: 1, version: 'd1-r1', changes: [calmer, { what: 'Shorter words on About', asked_by: 's3' }] },
    { n: 2, version: 'd1-r2', changes: [{ ...calmer, from: 'muted', to: 'moderate', what: 'Back to the first colours' }, noFaq(order)] },
  ]);
  const r1 = await build(site, { direction: 'd1-r1', draft: true });
  assert.deepEqual(r1.manifest.theme.direction, { id: 'd1', name: 'Measured', version: 'd1-r1' });
  assert.equal(r1.manifest.theme.settings['/taste/colour/saturation'], 'muted');
  assert.deepEqual(r1.manifest.theme.section_order, order);
  assert.equal(r1.manifest.draft_mark, 'Draft · Direction 1 of 3: Measured · Version d1-r1');
  assert.match(read(r1, 'index.html'), /<p class="draft-strip__mark">Draft · Direction 1 of 3: Measured · Version d1-r1<\/p>/);
  // With no direction named, the newest version of the chosen direction.
  const r2 = await build(site, { draft: true });
  assert.equal(r2.manifest.theme.direction.version, 'd1-r2');
  assert.equal(r2.manifest.theme.settings['/taste/colour/saturation'], 'moderate');
  assert.deepEqual(r2.manifest.theme.section_order, order.filter((s) => s !== 'faq'));
  assert.doesNotMatch(read(r2, 'index.html'), /data-section="faq"/);
  // A record changes nothing the build makes, and is listed.
  const brief = JSON.parse(fs.readFileSync(`${site}/brief.json`, 'utf8'));
  assert.deepEqual(versionOf(brief, 'd1-r2').records, [{ round: 1, what: 'Shorter words on About', asked_by: 's3' }]);
  assert.deepEqual(versionOf(brief, 'd1-r2').applied.map((a) => [a.round, a.setting]), [[1, '/taste/colour/saturation'], [2, '/taste/colour/saturation'], [2, '/section_order']]);
  const plain = await build(site, { direction: 'd1', draft: true });
  assert.equal(plain.manifest.theme.direction.version, undefined);
  assert.equal(plain.manifest.draft_mark, 'Draft · Direction 1 of 3: Measured');
});

test('a change made on top of something else than what the person saw, on a locked setting, or on no setting the brief has, stops the build and names it', async () => {
  const stops = (changes) => build(withRounds([{ n: 1, version: 'd1-r1', changes }]), { draft: true });
  await assert.rejects(stops([{ ...calmer, from: 'vivid' }]), /the approval's round 1, change 1 \("Calmer colours"\) changes \/taste\/colour\/saturation from "vivid", but at that point this version has "moderate"/);
  await assert.rejects(stops([{ setting: '/taste/layout/width', from: 'standard', to: 'wide', what: 'Wider', asked_by: 's2' }]), /changes \/taste\/layout\/width, which the brief has locked: that reopens a settled point/);
  await assert.rejects(stops([{ setting: '/taste/colour/glow', from: 1, to: 2, what: 'Glow', asked_by: 's2' }]), /names \/taste\/colour\/glow, which is not a setting of the brief/);
  await assert.rejects(stops([{ setting: '/section_order', from: ['hero'], to: ['hero', 'pricing'], what: 'Prices', asked_by: 's2' }]), /changes the order of the home page's sections from \["hero"\]/);
  await assert.rejects(stops([{ setting: '/content/headline', from: 'a', to: 'b', what: 'Headline', asked_by: 's2' }]), /a round changes a taste setting \(\/taste\/\.\.\.\), the order of the home page's sections \(\/section_order\) or the version's arrangement/);
  await assert.rejects(build(sample, { direction: 'd1-r2' }), /The brief's approval has no round 2 that worked on direction "d1", so there is no version "d1-r2" to build/);
  await assert.rejects(build(sample, { direction: 'd9' }), /The brief has no direction "d9" \(it has: d1, d2, d3\), nor a version of one by that name/);
});

test('with no direction named, the build takes the approved version, then the chosen direction\'s newest, then the chosen direction', () => {
  const brief = { directions: [{ id: 'd1' }, { id: 'd2' }], approval: { state: 'direction_chosen', chosen_direction: 'd2' } };
  assert.equal(defaultVersion(brief), 'd2');
  brief.approval.rounds = [{ n: 1, version: 'd2-r1' }, { n: 2, version: 'd2-r2' }, { n: 3, version: 'd1-r3' }];
  assert.equal(defaultVersion(brief), 'd2-r2', 'a round that names another direction\'s version is not this one\'s');
  brief.approval = { ...brief.approval, state: 'approved', approved_version: 'd2-r1' };
  assert.equal(defaultVersion(brief), 'd2-r1');
  assert.equal(defaultVersion({ directions: [{ id: 'd1' }], approval: { state: 'brief_confirmed' } }), null);
  assert.deepEqual(parseVersion(brief, 'd2-r12'), { direction: 'd2', round: 12 });
  assert.deepEqual(parseVersion({ directions: [{ id: 'x-r1' }] }, 'x-r1'), { direction: 'x-r1', round: 0 }, 'a direction\'s own id is that direction');
  assert.equal(parseVersion(brief, 'd3-r1'), null);
});

test('the sample, approved as version d1-r1 whose one change is a record, builds the same pages as direction d1, and its draft names the version', async () => {
  const [approved, d1] = [await built(sample), await built(sample, { direction: 'd1' })];
  assert.deepEqual(approved.manifest.theme.direction, { id: 'd1', name: 'Measured', version: 'd1-r1' });
  assert.deepEqual(approved.manifest.pages.map((p) => p.sha), d1.manifest.pages.map((p) => p.sha));
  assert.equal((await built(sample, { draft: true })).manifest.draft_mark, 'Draft · Direction 1 of 3: Measured · Version d1-r1');
});
