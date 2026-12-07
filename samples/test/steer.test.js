// The rules by which reactions steer the brief, one at a time, on the sample's own brief as it
// stood before the first look, with a round made by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { steer } from '../src/steer.js';
import { planSamples, peopleOf, describe, ASPECTS } from '../src/plan.js';
import { beforeTheFirstLook } from '../build.js';
import { tokenTable } from '../../core/foundation/load.js';
import { effectiveSettings, directionsDistinct } from '../../core/theme/resolve.js';
import { directionsBuilt } from '../../core/theme/samples.js';
import { sample } from './helpers.js';

const table = tokenTable();
const brief = () => beforeTheFirstLook(JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8')));
// d1 as it stands, d1 with sans headings, d2 as it stands, d2 with a dark first screen, d3 as it stands.
const SAMPLES = [
  { id: 'a', label: 'Sample A', direction: 'd1', changes: {} },
  { id: 'b', label: 'Sample B', direction: 'd1', contrast: 'type', changes: { '/taste/type/heading_class': 'sans_grotesque' } },
  { id: 'c', label: 'Sample C', direction: 'd2', changes: {} },
  { id: 'd', label: 'Sample D', direction: 'd2', contrast: 'colour', changes: { '/taste/colour/scheme': 'mixed' } },
  { id: 'e', label: 'Sample E', direction: 'd3', changes: {} },
];
const PEOPLE = ['s1', 's2', 's3'];
// marks: { s1: 'LLDDD' } gives s1's verdicts on a..e in order (L like, D dislike).
function round(marks, states = {}) {
  const people = PEOPLE.map((id) => ({ id, state: states[id] ?? 'reacted' }));
  const reactions = Object.entries(marks).flatMap(([by, m]) => [...m].map((v, i) => ({ by, sample: SAMPLES[i].id, verdict: v === 'L' ? 'like' : 'dislike' })));
  return { samples: SAMPLES, people, reactions };
}

test('a direction nobody liked, and somebody disliked, is set aside, with why; one that one person liked stays', () => {
  const { outcome } = steer(brief(), round({ s1: 'LDLDD', s2: 'LDDDD', s3: 'DDLDD' }), table);
  assert.deepEqual(outcome.built, ['d1', 'd2']);
  assert.deepEqual(outcome.set_aside.map((s) => s.direction), ['d3']);
  assert.deepEqual(outcome.set_aside[0].disliked_by, ['s1', 's2', 's3']);
  assert.match(outcome.set_aside[0].why, /^Nobody liked it: 3 of 3 people who reacted disliked Sample E/);
  // d2 was liked by two of three as it stands: it stays, and the split is shown, not averaged away.
  assert.deepEqual(outcome.disagreements.find((d) => d.sample === 'c'), { sample: 'c', liked_by: ['s1', 's3'], disliked_by: ['s2'] });
  assert.equal(outcome.none_liked, false);
});

test('a sample with one thing changed, liked more than its direction as it stands, changes the direction; a tie changes nothing', () => {
  const b = brief();
  const { outcome, directions } = steer(b, round({ s1: 'DLLLD', s2: 'DLLLD', s3: 'LLDLD' }), table);
  // d1: sans headings liked by 3, the direction as it stands by 1: the headings change.
  assert.deepEqual(outcome.changes.map((c) => [c.direction, c.setting, c.from, c.to, c.sample]), [
    ['d1', '/taste/type/heading_class', 'serif_modern', 'sans_grotesque', 'b'],
    // d2: a dark first screen liked by 3, the direction as it stands by 2 (and disliked by 1): it changes too.
    ['d2', '/taste/colour/scheme', 'light', 'mixed', 'd'],
  ]);
  const d1 = directions.find((d) => d.id === 'd1');
  assert.equal(effectiveSettings({ ...b, directions }, d1).settings['/taste/type/heading_class'], 'sans_grotesque');
  // Who liked it is written where the direction says what it took from whom.
  assert.deepEqual(d1.takes_from.slice(-3).map((t) => t.by), ['s1', 's2', 's3']);
  assert.match(d1.takes_from.at(-1).what, /^Plain sans-serif headings: liked in the sample first screens \(Sample B\)$/);
  // The directions the brief did not change are given back as they were.
  assert.deepEqual(directions.find((d) => d.id === 'd3'), b.directions.find((d) => d.id === 'd3'));

  // The same likes for both: no change.
  const tie = steer(b, round({ s1: 'LLLLD', s2: 'LLLLD', s3: 'DDDDD' }), table).outcome;
  assert.deepEqual(tie.changes, []);
});

test('nobody liked anything: nothing is set aside and nothing changes, and the outcome says so', () => {
  const b = brief();
  const { outcome, directions } = steer(b, round({ s1: 'DDDDD', s2: 'DDDDD', s3: 'DDDDD' }), table);
  assert.equal(outcome.none_liked, true);
  assert.deepEqual(outcome.built, ['d1', 'd2', 'd3']);
  assert.deepEqual([outcome.set_aside, outcome.changes], [[], []]);
  assert.deepEqual(directions, b.directions);
});

test('a person passed over for silence counts for nothing; one who handed in late counts', () => {
  // s3 liked d3, but was passed over: d3 has no like that counts, and is set aside.
  const silent = steer(brief(), round({ s1: 'LDLDD', s2: 'LDLDD', s3: 'DDDDL' }, { s3: 'passed_over' }), table).outcome;
  assert.deepEqual(silent.set_aside.map((s) => s.direction), ['d3']);
  assert.deepEqual(silent.set_aside[0].disliked_by, ['s1', 's2']);
  assert.match(silent.set_aside[0].why, /2 of 2 people who reacted/);
  // Late, the same like keeps d3.
  const late = steer(brief(), round({ s1: 'LDLDD', s2: 'LDLDD', s3: 'DDDDL' }, { s3: 'reacted_late' }), table).outcome;
  assert.deepEqual(late.built, ['d1', 'd2', 'd3']);
  // Nobody counted: the round changes nothing, and does not say that nobody liked anything.
  const none = steer(brief(), round({}, { s1: 'passed_over', s2: 'passed_over', s3: 'passed_over' }), table).outcome;
  assert.deepEqual([none.built, none.none_liked], [['d1', 'd2', 'd3'], false]);
});

test('a liked change that would make two directions built look like one site is held, with why', () => {
  // d2 given d1's headings and spacing: the two then differ on four of the seven dials (first
  // screen, grid, page colour, kind of picture), the fewest allowed, and d1's page colour would make it three.
  const b = brief();
  const d2 = b.directions.find((d) => d.id === 'd2');
  d2.settings['/taste/type/heading_class'] = 'serif_modern';
  d2.settings['/taste/density'] = 'balanced';
  assert.deepEqual(directionsDistinct(b, table).filter((p) => /"d1" and "d2"/.test(p)), [], 'd1 and d2 still differ enough before');
  const { outcome } = steer(b, round({ s1: 'LDDLD', s2: 'LDDLD', s3: 'LDDLD' }), table);
  assert.deepEqual(outcome.changes, []);
  assert.equal(outcome.held.length, 1);
  assert.equal(outcome.held[0].sample, 'd');
  assert.match(outcome.held[0].why, /would make two directions look like one site: Directions "d1" and "d2" are too alike/);
});

test('a direction set aside is not built, and two directions must differ only where both are built', () => {
  const b = brief();
  b.sample_round = { outcome: { set_aside: [{ direction: 'd2', why: 'test' }] } };
  assert.deepEqual(directionsBuilt(b).map((d) => d.id), ['d1', 'd3']);
  // d2 made a copy of d1 would fail the check, but d2 is set aside.
  b.directions[1].settings = { ...b.directions[0].settings };
  assert.deepEqual(directionsDistinct(b, table), []);
  delete b.sample_round;
  assert.equal(directionsDistinct(b, table).length, 1);
  // A round that set every direction aside builds them all rather than none.
  b.sample_round = { outcome: { set_aside: b.directions.map((d) => ({ direction: d.id, why: 'test' })) } };
  assert.deepEqual(directionsBuilt(b).map((d) => d.id), ['d1', 'd2', 'd3']);
});

test('the plan: each direction as it stands, and a contrast for each of type, colour, spacing and pictures that the theme can draw', () => {
  const b = brief();
  const plan = planSamples(b, table);
  assert.deepEqual(plan.own.map((o) => o.direction), ['d1', 'd2', 'd3']);
  assert.deepEqual(plan.contrasts.map((c) => c.aspect), Object.keys(ASPECTS));
  for (const c of plan.contrasts) {
    for (const o of c.options) {
      // Each option changes only the settings of its aspect, and something.
      assert.ok(Object.keys(o.changes).length > 0);
      for (const k of Object.keys(o.changes)) assert.ok(ASPECTS[c.aspect].settings.includes(k), `${c.aspect} changes ${k}`);
    }
  }
  // A contrast of pictures never takes a first screen another direction has.
  for (const o of plan.contrasts.find((c) => c.aspect === 'imagery').options) {
    const hero = o.changes['/taste/layout/hero'];
    if (hero) assert.ok(!b.directions.some((d) => d.id !== o.direction && effectiveSettings(b, d).settings['/taste/layout/hero'] === hero), `${o.direction} -> ${hero}`);
  }
  // The look in plain words, for a screen reader and the record.
  assert.equal(describe(effectiveSettings(b, b.directions[0]).settings), 'figures first, a dark first screen on a light page, modern serif headings, even spacing, few pictures');
});

test('the plan keeps to what the brief locks, and to one to four people', () => {
  const b = brief();
  b.taste.type.heading_class.locked = true;
  // A brief that locks its headings for every direction gets no contrast of type.
  for (const d of b.directions) delete d.settings['/taste/type/heading_class'];
  const plan = planSamples(b, table);
  assert.ok(!plan.contrasts.some((c) => c.aspect === 'type'));
  assert.match(plan.notes.join(' '), /no contrast of headings: the brief has locked \/taste\/type\/heading_class/);

  const five = brief();
  for (const n of [4, 5]) five.stakeholders.push({ ...five.stakeholders[1], id: `s${n}`, brief_id: `x-s${n}` });
  assert.throws(() => peopleOf(five), /one to 4 people, and the brief names 5/);
  const passed = brief();
  passed.stakeholders[2].status = 'passed_over';
  assert.deepEqual(peopleOf(passed).map((p) => p.id), ['s1', 's2']);
});
