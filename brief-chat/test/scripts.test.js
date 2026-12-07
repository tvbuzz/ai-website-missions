// The two scripted conversations, end to end: three people, each in their own conversation, and
// one person alone. Each must end in a merged brief that the generator's own check accepts and
// that builds, in every direction, with no edit to the brief.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runScript, call, tempDir } from './helpers.js';
import { writeSite } from './site.js';
import { exportBriefs } from '../src/intake.js';
import { validate, loadSite } from '../../core/foundation/load.js';
import { buildSite } from '../../core/build.js';
import * as quillmere from './scripts/quillmere.js';
import * as kestrel from './scripts/kestrel.js';

async function endToEnd(script) {
  const run = await runScript(script);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  const dir = writeSite(path.join(tempDir('brief-chat-site-'), 'site'), out.merged, script.SITE);
  return { run, out, dir };
}

async function buildsEveryDirection(t, dir, brief) {
  const before = fs.readFileSync(path.join(dir, 'brief.json'), 'utf8');
  const loaded = loadSite(dir);
  assert.equal(loaded.brief.kind, 'merged');
  for (const d of brief.directions) {
    const outDir = path.join(path.dirname(dir), `dist-${d.id}`);
    const built = await buildSite({ siteDir: dir, outDir, direction: d.id, quiet: true });
    assert.equal(built.draft, false, `${d.id} is a full build, not a draft`);
    assert.ok(fs.existsSync(path.join(outDir, 'public/index.html')), `${d.id} wrote a home page`);
    const home = fs.readFileSync(path.join(outDir, 'public/index.html'), 'utf8');
    assert.match(home, new RegExp(brief.goals.primary_action.label), `${d.id}: the main button says what the brief says`);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'), before, 'the build did not need the brief changed');
}

test('three stakeholders, each in their own conversation, end in a brief the generator builds', async (t) => {
  const { run, out, dir } = await endToEnd(quillmere);
  const b = out.merged;
  assert.equal(b.kind, 'merged');
  assert.equal(b.status, 'ready');
  assert.deepEqual(validate('brief.schema.json', b), [], 'the merged brief fits the format');
  assert.equal(b.stakeholders.length, 3);
  assert.equal(b.stakeholders.filter((s) => s.is_decider).length, 1);
  assert.ok(b.stakeholders.every((s) => s.simulated), 'invented people are marked as such');
  assert.equal(b.provenance.test_data, true);
  assert.equal(out.own.length, 3);
  for (const own of out.own) assert.deepEqual(validate('brief.schema.json', own), [], `${own.brief_id} fits the format`);

  // Every disagreement is settled by the person the rules name, or carried into the directions.
  const byField = Object.fromEntries(b.conflicts.map((c) => [c.field, c]));
  const roleOf = (id) => b.stakeholders.find((s) => s.id === id).role;
  const settledBy = (f) => [byField[f].resolution.method, roleOf(byField[f].resolution.settled_by)];
  assert.deepEqual(settledBy('/goals/primary_action'), ['decider', 'Managing director']);
  assert.deepEqual(settledBy('/content/assets/logo'), ['lens_owner', 'Marketing manager']);
  assert.deepEqual(settledBy('/content/assets/photos'), ['lens_owner', 'Marketing manager']);
  assert.deepEqual(settledBy('/proof/0/may_show'), ['lens_owner', 'Principal acoustician']);
  assert.deepEqual(settledBy('/taste/tone/formality'), ['audience_evidence', 'Managing director']);
  assert.equal(b.proof[0].may_show, 'confirm_first', 'the acoustician\'s caution stands on the figure');
  assert.equal(b.content.assets.logo, 'have');
  for (const f of ['/taste/colour/scheme', '/taste/layout/hero', '/taste/density']) assert.equal(byField[f].resolution.state, 'carried_into_directions', `${f} is carried, not settled in words`);
  assert.ok(b.conflicts.every((c) => c.resolution.state !== 'open'));
  // The action that lost the priority card is kept, as a second action.
  assert.equal(b.goals.primary_action.type, 'book_call');
  assert.ok(b.goals.secondary_actions.some((a) => a.type === 'get_quote'));

  // Three directions, each carrying somebody's look; the marketing manager's strong view on
  // pictures, which neither of the first two shows, is the stretch's.
  assert.deepEqual(b.directions.map((d) => d.role), ['closest_to_brief', 'other_side', 'stretch']);
  const hero = (d) => d.settings['/taste/layout/hero'];
  assert.deepEqual(b.directions.map(hero), ['statement', 'data_led', 'split_media']);
  assert.equal(b.directions[1].settings['/taste/colour/scheme'], 'dark', 'the acoustician\'s dark page is carried');
  assert.deepEqual(b.directions[2].settings['/taste/imagery/kind'], ['photo_places_things']);

  // Sites named in the chat are kept as said, never fetched: each own brief has them, by words.
  const ac = out.own.find((x) => x.stakeholders[0].role === 'Principal acoustician');
  assert.equal(ac.references.liked[0].url, undefined);
  assert.match(ac.references.liked[0].description, /chart of their measurements/);

  // The status board, as the decision-maker sees it at the end.
  const st = await call(run.srv.handle, run.codes.md, 'intake_status');
  assert.match(st.data.state, /^ready/);
  assert.equal(st.data.directions.length, 3);

  await buildsEveryDirection(t, dir, b);
});

test('one person alone ends in a brief the generator builds', async (t) => {
  const { run, out, dir } = await endToEnd(kestrel);
  const b = out.merged;
  assert.equal(b.status, 'ready');
  assert.deepEqual(validate('brief.schema.json', b), []);
  assert.equal(b.stakeholders.length, 1);
  assert.equal(b.conflicts.length, 0);
  assert.equal(b.offers.length, 3, 'the offer added on going back to question 5 is there');
  assert.equal(b.proof[0].may_show, 'confirm_first');
  assert.deepEqual(b.taste.colour.brand_colours.value, { policy: 'keep_exact', colours: ['#2E6B4F'] });
  // A reading between the lines, agreed at the playback: an inferred view in the person's own
  // brief, with their words as its evidence, and adopted, never locked, in the merged one.
  assert.deepEqual(out.own[0].taste.layout.nav, { value: 'minimal', strength: 'mild', state: 'inferred', evidence: ['the opening hours right at the top'] });
  assert.equal(b.taste.layout.nav.value, 'minimal');
  assert.equal(b.taste.layout.nav.locked, false);
  assert.ok(b.directions.length >= 2);
  // Each follow-up in the script was asked once, and the resume found question 7.
  const followUps = run.transcript.filter((x) => x.result?.follow_up).length;
  assert.equal(followUps, 6, 'the five as before, and question 7\'s on the facts only the company can give');
  await buildsEveryDirection(t, dir, b);
});
