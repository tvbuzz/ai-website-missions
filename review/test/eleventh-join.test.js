// Where the eleventh join's pieces meet in the review. A choice for a must-have we can't build
// counts only as the present decision-maker's (the tenth look's mend), and a round sent on now
// carries its choices into the brief (the carried-choice line). Together, a stray choice written
// by the old decision-maker as the role moved must stay out of a round sent on, as it stays out of
// approval: the brief refuses an outcome holding a choice by someone who did not decide, and the
// round, decided, could not be acted on again. The company and its people are the sample's, made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOutcome } from '../next-round.js';
import { cannotBuild } from '../src/cannot-build.js';
import { makeStore, scoreAll, definition, sample, readBrief } from './helpers.js';
import { briefAsOf } from '../build.js';

const FEED = 'Our Instagram feed on the home page';

// The sample as round 1 found it, with the feed among its must-haves (as cannot-build.test.js has it).
const withFeed = (b) => {
  const x = briefAsOf(b, 1);
  for (const p of x.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
  x.must_haves.push({ id: 'm8', text: FEED, by: ['s3'], kind: 'integration', scope: 'home_page', check: { type: 'human_review' } });
  return x;
};

test('a round sent on by a new decision-maker leaves out a choice the old one wrote, and the brief takes its outcome', async () => {
  const cannot = [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }];
  const def = definition();
  for (const v of def.versions) v.checks = { ...v.checks, cannot };
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The green shouts.' });
  for (const p of [assessor, office]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1', 5], ['d2', 3], ['d3', 2]]);
  await md.post('hand-in');
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  const round = (await s.db.prepare('SELECT id FROM rounds').first()).id;
  await s.db.prepare("INSERT INTO cannot_build (round_id, rule, choice, by, at) VALUES (?1, 'm8', 'link', 's1', 0)").bind(round).run();
  assert.deepEqual((await assessor.state()).data.decide.cannot, {}, 'the screen does not show it as made');
  await assessor.put('base', { version: 'd1' });
  for (const l of (await assessor.state()).data.decide.lines) await assessor.put('answer', { line: l.key, answer: 'accept' });
  const sent = await assessor.post('send');
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.by, 's2');
  assert.equal(outcome.decision.cannot_build, undefined, 'the old decision-maker\'s choice is not carried');
  const { brief } = applyOutcome(withFeed(readBrief(sample)), outcome);
  assert.equal(brief.approval.cannot_build, undefined);
});

test('a choice the one who sends the round on made is carried as before', async () => {
  const cannot = [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }];
  const def = definition();
  for (const v of def.versions) v.checks = { ...v.checks, cannot };
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The green shouts.' });
  for (const p of [assessor, office, md]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'leave_out' })).status, 200);
  await md.put('base', { version: 'd1' });
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  const sent = await md.post('send');
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.decision.cannot_build.map((c) => [c.rule, c.choice, c.by]), [['m8', 'leave_out', 's1']]);
});
