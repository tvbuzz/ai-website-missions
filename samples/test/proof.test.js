// The proof that the reactions steer the generator. Two invented briefs, each run the whole way
// twice, with its people reacting differently: the samples built from the brief, the round
// opened in the store (on the database stand-in), each person reacting from their own link,
// the round closed, its record written into the brief, and then the generator's first look,
// hand-over and builds read from that brief.
//
//   Larkfield Energy Audits   the sample site: three people, who all hand in.
//   Tidewater Bookkeeping     the small test site, given a fourth person, who reacts and never
//                             hands in: passed over after five working days, counted for nothing.
//
// Each run changes which directions are built and what they look like, differently. The last
// test fails if the reactions are ignored: the same round with its verdicts turned round must
// give another outcome, and the brief must keep the reactions it was steered by.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSamples } from '../build.js';
import { applySampleRound } from '../apply.js';
import { steer } from '../src/steer.js';
import { buildSite } from '../../core/build.js';
import { handOver } from '../../core/handover.js';
import { roundPlan } from '../../review/build.js';
import { tokenTable } from '../../core/foundation/load.js';
import { effectiveSettings } from '../../core/theme/resolve.js';
import { sample, minimal, siteBefore, withFourth, makeStore, reactAll, readBrief, writeBrief, tmp } from './helpers.js';

const table = tokenTable();
const HEADING = '/taste/type/heading_class', SCHEME = '/taste/colour/scheme', DENSITY = '/taste/density';

// A whole round on a copy of a site: returns what the store recorded and what the brief became.
async function run(from, verdict, { edit, silent = [], reason = () => '' } = {}) {
  const siteDir = siteBefore(from, edit);
  const before = readBrief(siteDir);
  const { definition } = await buildSamples({ siteDir, outDir: tmp('round'), quiet: true });
  const store = await makeStore();
  const { links, manage } = await store.open(definition);
  const people = Object.keys(links);
  await reactAll(store, links, definition.samples, verdict, { reason, people: people.filter((p) => !silent.includes(p)) });
  // The silent mark every sample, and never hand in.
  if (silent.length) {
    await reactAll(store, links, definition.samples, verdict, { people: silent, handIn: false });
    assert.equal((await store.manage(manage).close()).status, 409, 'not before the window has passed');
    store.later(7);
    assert.equal((await store.manage(manage).close()).data.closed_by, 'window');
  }
  const record = (await store.manage(manage).get('outcome')).data;
  const { brief, outcome } = applySampleRound(before, record, table);
  writeBrief(siteDir, brief);
  return { siteDir, before, definition, record, outcome, brief };
}
// What the generator does with the brief: the first look's versions, the hand-over's directions,
// and each built direction's look as its build records it.
async function generated(siteDir) {
  const brief = readBrief(siteDir);
  const look = roundPlan(brief).versions.map((v) => v.id);
  const handed = await handOver({ siteDir, outDir: tmp('handover'), quiet: true });
  const themes = {};
  for (const id of look) themes[id] = (await buildSite({ siteDir, outDir: tmp(`build-${id}`), direction: id, draft: true, quiet: true })).manifest.theme.settings;
  return { look, handed: handed.directions.map((d) => d.id ?? d.direction ?? d), themes };
}
const is = (s, direction, contrast) => s.direction === direction && (contrast === undefined ? !s.contrast : s.contrast === contrast);

const runs = {};
before(async () => {
  // Larkfield, people who want the figures, in plainer type.
  runs.larkFigures = await run(sample, (p, s) => {
    if (is(s, 'd1', 'type')) return 'like';
    if (is(s, 'd1')) return p === 's1' ? 'like' : 'dislike';
    return 'dislike';
  }, { reason: (p, s) => (is(s, 'd1', 'type') ? 'Plainer headings read faster' : '') });
  // Larkfield, people who want the building and the articles, with a dark first screen.
  runs.larkSite = await run(sample, (p, s) => {
    if (is(s, 'd2', 'colour')) return 'like';
    if (is(s, 'd2')) return p === 's2' ? 'dislike' : 'like';
    if (is(s, 'd3')) return p === 's3' ? 'like' : 'dislike';
    return 'dislike';
  });
  // Tidewater, four people: the articles, with more space. The fourth stays silent.
  runs.tideJournal = await run(minimal, (p, s) => {
    if (p === 's4') return 'like';
    if (is(s, 'd3', 'density')) return 'like';
    if (is(s, 'd3')) return p === 's3' ? 'dislike' : 'like';
    return 'dislike';
  }, { edit: withFourth, silent: ['s4'] });
  // Tidewater, four people: the figures and the office, the office darker at the top. The
  // fourth likes only the articles, and stays silent: the articles are set aside all the same.
  runs.tideFigures = await run(minimal, (p, s) => {
    if (p === 's4') return s.direction === 'd3' ? 'like' : 'dislike';
    if (s.direction === 'd1') return 'like';
    if (is(s, 'd2', 'colour')) return 'like';
    if (is(s, 'd2')) return p === 's3' ? 'like' : 'dislike';
    return 'dislike';
  }, { edit: withFourth, silent: ['s4'] });
});

test('Larkfield: people who liked the figures get one direction, in plainer type', async () => {
  const { outcome, brief, before: was, siteDir } = runs.larkFigures;
  assert.deepEqual(outcome.built, ['d1']);
  assert.deepEqual(outcome.set_aside.map((s) => s.direction), ['d2', 'd3']);
  assert.deepEqual(outcome.changes.map((c) => [c.direction, c.setting, c.from, c.to]), [['d1', HEADING, 'serif_modern', 'sans_grotesque']]);
  // Saved with the brief: what was shown, who reacted, every reaction and its reason.
  assert.equal(brief.sample_round.people.length, 3);
  assert.equal(brief.sample_round.reactions.length, 3 * brief.sample_round.shown.length);
  assert.ok(brief.sample_round.reactions.some((r) => r.reason === 'Plainer headings read faster'));
  assert.equal(effectiveSettings(was, was.directions[0]).settings[HEADING], 'serif_modern');
  const g = await generated(siteDir);
  assert.deepEqual(g.look, ['d1']);
  assert.deepEqual(g.handed, ['d1']);
  assert.equal(g.themes.d1[HEADING], 'sans_grotesque');
});

test('Larkfield: people who liked the building and the articles get two others, the first darker at the top', async () => {
  const { outcome, siteDir } = runs.larkSite;
  assert.deepEqual(outcome.built, ['d2', 'd3']);
  assert.deepEqual(outcome.set_aside.map((s) => s.direction), ['d1']);
  assert.deepEqual(outcome.changes.map((c) => [c.direction, c.setting, c.from, c.to]), [['d2', SCHEME, 'light', 'mixed']]);
  // One person liked d3 and two did not: it stays, and the split is on record.
  assert.deepEqual(outcome.disagreements.find((d) => runs.larkSite.definition.samples.find((s) => s.id === d.sample && is(s, 'd3'))), { sample: runs.larkSite.definition.samples.find((s) => is(s, 'd3')).id, liked_by: ['s3'], disliked_by: ['s1', 's2'] });
  const g = await generated(siteDir);
  assert.deepEqual(g.look, ['d2', 'd3']);
  assert.deepEqual(g.handed, ['d2', 'd3']);
  assert.equal(g.themes.d2[SCHEME], 'mixed');
  assert.equal(g.themes.d3[SCHEME], 'dark');
});

test('Tidewater, four people: the articles with more room; the silent fourth is passed over', async () => {
  const { outcome, record, brief, siteDir } = runs.tideJournal;
  assert.deepEqual(record.people.map((p) => [p.id, p.state]), [['s1', 'reacted'], ['s2', 'reacted'], ['s3', 'reacted'], ['s4', 'passed_over']]);
  assert.equal(brief.sample_round.closed_by, 'window');
  assert.ok(brief.sample_round.reactions.every((r) => r.by !== 's4'), 'nothing of the silent fourth is kept');
  assert.deepEqual(outcome.built, ['d3']);
  assert.deepEqual(outcome.changes.map((c) => [c.direction, c.setting, c.to]), [['d3', DENSITY, 'airy']]);
  const g = await generated(siteDir);
  assert.deepEqual(g.look, ['d3']);
  assert.equal(g.themes.d3[DENSITY], 'airy');
});

test('Tidewater, four people: the figures and the office instead; the silent fourth\'s likes save nothing', async () => {
  const { outcome, siteDir } = runs.tideFigures;
  assert.deepEqual(outcome.built, ['d1', 'd2']);
  assert.deepEqual(outcome.set_aside, [{ direction: 'd3', why: outcome.set_aside[0].why, disliked_by: ['s1', 's2', 's3'] }]);
  assert.match(outcome.set_aside[0].why, /^Nobody liked it: 3 of 3 people who reacted/);
  assert.deepEqual(outcome.changes.map((c) => [c.direction, c.setting, c.to]), [['d2', SCHEME, 'mixed']]);
  const g = await generated(siteDir);
  assert.deepEqual(g.look, ['d1', 'd2']);
  assert.equal(g.themes.d2[SCHEME], 'mixed');
});

test('two briefs whose people reacted differently get different directions and looks, and the same brief differently again', () => {
  // Which directions are built differs in every run.
  const built = Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.outcome.built.join(',')]));
  assert.equal(new Set(Object.values(built)).size, 4, JSON.stringify(built));
  // And so does what changed in them, within each brief.
  const changes = (k) => JSON.stringify(runs[k].outcome.changes.map((c) => [c.direction, c.setting, c.to]));
  assert.notEqual(changes('larkFigures'), changes('larkSite'));
  assert.notEqual(changes('tideJournal'), changes('tideFigures'));
});

test('the reactions decide: the same round with its verdicts turned round gives another outcome, and the brief keeps the reactions it was steered by', () => {
  for (const [name, r] of Object.entries(runs)) {
    // Without a round, every direction is built as the merge proposed it.
    assert.notDeepEqual(r.outcome.built, r.before.directions.map((d) => d.id), `${name}: the round changed which directions are built`);
    assert.ok(r.outcome.changes.length > 0, `${name}: the round changed a direction's look`);
    // The record's verdicts, turned round, steer elsewhere.
    const flipped = r.record.reactions.map((x) => ({ ...x, verdict: x.verdict === 'like' ? 'dislike' : 'like' }));
    const other = steer(r.before, { samples: r.record.samples, people: r.record.people, reactions: flipped }, table).outcome;
    assert.notDeepEqual(other.built, r.outcome.built, `${name}: other reactions, other directions`);
    // What was written is what the reactions were.
    assert.deepEqual(r.brief.sample_round.reactions.map((x) => [x.by, x.sample, x.verdict]), r.record.reactions.map((x) => [x.by, x.sample, x.verdict]));
    assert.deepEqual(r.brief.sample_round.outcome, r.outcome);
  }
});

test('a record is written once, onto the brief the samples were drawn from', () => {
  const r = runs.larkFigures;
  assert.throws(() => applySampleRound(r.brief, r.record, table), /holds the outcome of its sample round/);
  const moved = structuredClone(r.before);
  moved.directions[0].settings[HEADING] = 'slab';
  assert.throws(() => applySampleRound(moved, r.record, table), /direction d1 has changed since the samples were drawn/);
  assert.throws(() => applySampleRound({ ...r.before, brief_id: 'another' }, r.record, table), /it is a round of brief sample-larkfield, and this is brief another/);
  const forged = { ...r.record, reactions: [...r.record.reactions, { by: 's9', sample: r.record.samples[0].id, verdict: 'like' }] };
  assert.throws(() => applySampleRound(r.before, forged, table), /a reaction of s9, who did not hand in/);
  const short = { ...r.record, reactions: r.record.reactions.slice(1) };
  assert.throws(() => applySampleRound(r.before, short, table), /handed in without a reaction/);
  // The brief as written is one the generator takes.
  assert.ok(fs.existsSync(path.join(r.siteDir, 'brief.json')));
});
