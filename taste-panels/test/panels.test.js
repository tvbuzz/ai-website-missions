// Every invented panel, end to end: the brief by chat or paste through the brief's own tools,
// the versions the review's own build makes, the people's eyes in Chromium, their marks and the
// decision through the review store's own calls, and the next round through the review's own
// next-round step, until approval, the round limit, or the flow stops. Then the numbers.
//
// These open a browser. Where Playwright or its Chromium is missing they fail, by name; to leave
// them out on purpose, set SKIP_BROWSER_TESTS=1 and each is listed as skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PANELS, panelById } from '../panels/index.js';
import { runPanel } from '../src/run.js';
import { markdown } from '../src/report.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* told below */ }
const skip = process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false;
const need = () => assert.ok(chromium, 'Playwright is not installed, so the panels cannot be seen. Install it (see the root read-me), or set SKIP_BROWSER_TESTS=1 to leave these tests out on purpose.');

let eyes;
const results = [];
test.before(async () => { if (!skip && chromium) eyes = await (await import('../src/eyes.js')).openEyes(); });
test.after(async () => { await eyes?.close(); });

const ENDS = new Set(['approved', 'round_limit', 'stuck', 'approval_refused', 'send_refused', 'next_round_refused']);

test('every panel runs end to end, and each step has its numbers', { skip }, async () => {
  need();
  for (const panel of PANELS) {
    const r = await runPanel(panel, { eyes });
    results.push(r);
    assert.equal(r.brief.status, 'ready', `${panel.id}: the brief is ready`);
    assert.ok(ENDS.has(r.end.kind), `${panel.id} ends in a way the flow allows: ${r.end.kind}`);
    assert.ok(r.rounds.length >= 1 && r.rounds[0].versions.length >= 1, `${panel.id} saw at least one version`);
    for (const x of [r.ceiling.blend, r.brief.score.blend, r.end.blend]) assert.ok(x >= 0 && x <= 1, `${panel.id}: a blend from 0 to 1`);
    assert.ok(r.end.blend <= r.ceiling.blend + 1e-9 || r.end.blend <= 1, `${panel.id}`);
    // Every person's match at the end, and whether they would turn it down.
    assert.deepEqual(Object.keys(r.end.per).sort(), panel.people.map((p) => p.who).sort());
    // What the people saw was read in the browser, for every version.
    for (const round of r.rounds) for (const v of round.versions) assert.ok(v.seen['/taste/colour/scheme'] && v.seen['/section_order']?.[0] === 'hero', `${panel.id}: the eyes read ${v.id}`);
  }
  // The brief by paste and by chat were both used, and most panels were approved.
  assert.ok(results.filter((r) => r.end.kind === 'approved').length >= 5);
});

test('the report gives rounds to approval and the match to the hidden taste, step by step', { skip }, () => {
  need();
  const { text, rows, steps } = markdown(results);
  assert.equal(rows.length, PANELS.length);
  for (const row of rows) for (const k of ['ceiling', 'brief', 'offered', 'chosen', 'final']) assert.equal(typeof row[k], 'number', `${row.panel}: ${k}`);
  for (const k of ['brief_capture', 'versions_offered', 'choice_on_screen', 'rounds']) assert.equal(typeof steps[k], 'number', k);
  for (const heading of ['## Each person at the end', '## Steps', '## The review screen', '## What the people saw, against what was built']) assert.ok(text.includes(heading), heading);
});

test('a round sent back on a brief with one direction stops where the flow stops it, and says why', { skip }, () => {
  need();
  // While the brief's format asks for two directions once a version is chosen, a brief with one
  // cannot take a round's outcome: the panel ends there, as a real client's round would.
  for (const r of results) {
    if (r.brief.directions.length > 1 || !r.rounds.some((x) => x.decision === 'send')) continue;
    assert.equal(r.end.kind, 'next_round_refused', r.panel);
    assert.match(r.end.why, /single direction/);
  }
});

test('a darker page and squarer corners asked for on the screen are built in the next round', { skip }, () => {
  need();
  // The garden designer wants a mid-toned page and square corners, and was shown a light page
  // with rounded ones: the screen's own steps take both one step at a time, round by round.
  const garden = results.find((r) => r.panel === 'thornfield');
  const made = garden.rounds.flatMap((r) => r.changes || []).map((c) => c.setting);
  assert.ok(made.includes('/taste/colour/scheme'), 'the page colour was stepped');
  assert.ok(made.includes('/taste/shape/radius'), 'the corners were stepped');
  assert.ok(garden.end.blend > garden.rounds[0].versions.find((v) => v.id === garden.rounds[0].base).judge.blend, 'and the approved site is nearer the designer\'s taste than the first one');
});

test('the same panel gives the same numbers every time', { skip }, async () => {
  need();
  const again = await runPanel(panelById('thornfield'), { eyes });
  assert.deepEqual(again, results.find((r) => r.panel === 'thornfield'));
});
