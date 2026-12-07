// A choice the decision-maker makes in one round, for a must-have no site here can have, holds in
// the next until they change it: the brief keeps it, the next round starts from it, and approval
// does not ask for it again. The company, its people and their words are the sample's, made up,
// with an invented Instagram feed added to its must-haves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReview, briefAsOf, carriedChoices } from '../build.js';
import { applyOutcome, cannotBuildLeft } from '../next-round.js';
import { cannotBuild } from '../src/cannot-build.js';
import { loadSite } from '../../core/foundation/load.js';
import { ADMIN, makeStore, scoreAll, definition, sample, siteCopy, readBrief, writeBrief, tmp, browser } from './helpers.js';

const FEED = 'Our Instagram feed on the home page';
const CANNOT = [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }];

// The sample before round 1, its proof confirmed, with the feed among its must-haves.
const withFeed = (b) => {
  const x = briefAsOf(b, 1);
  for (const p of x.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
  x.must_haves.push({ id: 'm8', text: FEED, by: ['s3'], kind: 'integration', scope: 'home_page', check: { type: 'human_review' } });
  return x;
};

// Round 1, decided: the decision-maker chooses a link in place of the feed, and sends changes on.
async function roundOne(site, { choose = 'link' } = {}) {
  const r1 = await buildReview({ siteDir: site, outDir: tmp('carry-r1'), browser: false, quiet: true, previews: false });
  assert.deepEqual(r1.definition.versions.map((v) => v.checks.cannot.map((r) => r.id)), [['m8'], ['m8'], ['m8']]);
  assert.equal(r1.definition.cannot_chosen, undefined, 'round 1 carries nothing');
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The green shouts.' });
  for (const [p, sc] of [[assessor, [4, 3, 2]], [office, [3, 5, 2]], [md, [5, 3, 1]]]) {
    await scoreAll(p, [['d1', sc[0]], ['d2', sc[1]], ['d3', sc[2]]]);
    assert.equal((await p.post('hand-in')).status, 200);
  }
  if (choose) assert.equal((await md.put('cannot', { rule: 'm8', choice: choose })).status, 200);
  await md.put('base', { version: 'd1' });
  for (const l of (await md.state()).data.decide.lines) assert.equal((await md.put('answer', { line: l.key, answer: 'accept' })).status, 200, l.key);
  assert.equal((await md.post('send')).status, 200);
  return (await s.manage(opened.manage).get('outcome')).data;
}

test('a choice made in round 1 holds through round 2\'s approval: not asked again, named in the approval\'s words, kept in the brief with its round', { skip: browser.skip }, async () => {
  browser.need();
  const site = siteCopy(sample, withFeed);
  const outcome1 = await roundOne(site);
  // The outcome of a round sent on carries the choice, and the brief keeps it.
  assert.deepEqual(outcome1.decision.cannot_build.map((c) => [c.rule, c.text, c.kind, c.choice, c.by, c.round]), [['m8', FEED, 'social_feed', 'link', 's1', 1]]);
  const { brief } = applyOutcome(readBrief(site), outcome1);
  assert.deepEqual(brief.approval.cannot_build.map((c) => [c.rule, c.text, c.kind, c.choice, c.by, c.round]), [['m8', FEED, 'social_feed', 'link', 's1', 1]]);
  assert.match(brief.approval.cannot_build[0].instead, /^A link to your Instagram page/);
  writeBrief(site, brief);
  loadSite(site, { allowDraft: true }); // still a brief the generator reads, in its locked format
  // Looking at round 1 again, the brief as it stood before it has no choice yet.
  assert.equal(briefAsOf(brief, 1).approval.cannot_build, undefined);
  assert.equal(briefAsOf(brief, 2).approval.cannot_build.length, 1);

  // Round 2 starts from the choice.
  const r2 = await buildReview({ siteDir: site, outDir: tmp('carry-r2'), quiet: true, previews: false });
  assert.equal(r2.definition.n, 2);
  assert.deepEqual(r2.definition.cannot_chosen, [{ rule: 'm8', choice: 'link', by: 's1', at: brief.approval.cannot_build[0].at, round: 1 }]);
  const s = await makeStore();
  const opened = await s.open(r2.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1-r1', 4]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1-r1', 5]]);
  await md.post('view', { version: 'd1-r1', width: 'desktop' });
  await md.post('view', { version: 'd1-r1', width: 'phone' });
  await md.post('hand-in');
  const d = (await md.state()).data.decide;
  assert.deepEqual(d.cannot.m8, { choice: 'link', by: 's1', at: Date.parse(`${brief.approval.cannot_build[0].at}T00:00:00Z`) / 1000, from_round: 1 });
  for (const h of d.approve['d1-r1'].human) assert.equal((await md.put('tick', { version: 'd1-r1', rule: h.id })).status, 200, h.id);
  const { why, statement } = (await md.state()).data.decide.approve['d1-r1'];
  // Nothing asks for the feed again: approval waits for nothing.
  assert.deepEqual(why, []);
  assert.match(statement, /as I chose: "Our Instagram feed on the home page" \(in its place: a link to your Instagram page/);
  assert.equal((await md.post('approve', { version: 'd1-r1', statement })).status, 200);
  const outcome2 = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome2.decision.cannot_build.map((c) => [c.rule, c.choice, c.by, c.round]), [['m8', 'link', 's1', 1]]);
  const approved = applyOutcome(brief, outcome2).brief;
  assert.equal(approved.approval.state, 'approved');
  assert.deepEqual(approved.approval.cannot_build.map((c) => [c.rule, c.choice, c.round]), [['m8', 'link', 1]]);
  // Round 2 looked at again starts from the choice made in round 1, as it did; round 1 from none.
  assert.deepEqual(briefAsOf(approved, 2).approval.cannot_build.map((c) => [c.rule, c.round]), [['m8', 1]]);
  assert.equal(briefAsOf(approved, 1).approval.cannot_build, undefined);
  // The history says the choice came from round 1, and that nobody chose again.
  const history = (await s.manage(opened.manage).get('round')).data.history;
  assert.deepEqual(history.filter((h) => h.act === 'cannot-carried').map((h) => h.body), [{ rule: 'm8', choice: 'link', by: 's1', round: 1 }]);
  assert.equal(history.filter((h) => h.act === 'cannot').length, 0);
});

test('a carried choice is the decision-maker\'s to change, or to clear, and what they leave is what the brief keeps', async () => {
  const at = '2026-03-02';
  const def = definition({ n: 2 });
  for (const v of def.versions) v.checks = { ...v.checks, cannot: CANNOT };
  def.cannot_chosen = [{ rule: 'm8', choice: 'link', by: 's1', at, round: 1 }];
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office, md]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  assert.equal((await md.state()).data.decide.cannot.m8.from_round, 1);
  assert.doesNotMatch((await md.state()).data.decide.approve.d1.why.join(' '), /something we can't build/);
  // Changed: the choice is now this round's.
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'leave_out' })).status, 200);
  assert.equal((await md.state()).data.decide.cannot.m8.from_round, undefined);
  assert.match((await md.state()).data.decide.approve.d1.statement, /"Our Instagram feed on the home page" \(left out\)/);
  // Cleared: approval asks again.
  assert.equal((await md.del('cannot', { rule: 'm8' })).status, 200);
  assert.match((await md.state()).data.decide.approve.d1.why.join(' '), /something we can't build/);

  // Handed to another person, a carried choice is theirs to make again, as one made in the round is.
  const s2 = await makeStore();
  const again = await s2.open(def);
  const md2 = s2.as(again.links.s1);
  assert.equal((await md2.post('hand-over', { to: 's2' })).status, 200);
  const assessor2 = s2.as(again.links.s2);
  for (const p of [assessor2, s2.as(again.links.s3), md2]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  assert.deepEqual((await assessor2.state()).data.decide.cannot, {});
});

test('the store refuses a carried choice that is not one offered, not the decision-maker\'s, or not from an earlier round', async () => {
  const s = await makeStore();
  const base = () => { const def = definition({ n: 2 }); for (const v of def.versions) v.checks = { ...v.checks, cannot: CANNOT }; return def; };
  for (const [carried, said] of [
    [{ rule: 'm8', choice: 'feed', by: 's1', at: '2026-03-02', round: 1 }, /not one of the ways offered/],
    [{ rule: 'm2', choice: 'link', by: 's1', at: '2026-03-02', round: 1 }, /not one of the ways offered/],
    [{ rule: 'm8', choice: 'link', by: 's2', at: '2026-03-02', round: 1 }, /made by s2, who does not decide this round/],
    [{ rule: 'm8', choice: 'link', by: 's1', at: '2026-03-02', round: 2 }, /not from an earlier round/],
    [{ rule: 'm8', choice: 'link', by: 's1', at: 'yesterday', round: 1 }, /no day it was made/],
    [{ rule: 'm8', choice: 'link', by: 's1', at: '2026-02-30', round: 1 }, /no day it was made/],
  ]) {
    const def = base();
    def.cannot_chosen = [carried];
    const r = await s.call(ADMIN, 'POST', '/v1/rounds', def);
    assert.equal(r.status, 422, JSON.stringify(carried));
    assert.match(r.data.message, said);
  }
  // A must-have listed without its ways is refused, and the choice carried for it is not read.
  for (const instead of ['x', [null]]) {
    const def = base();
    def.versions[0].checks.cannot = [{ ...CANNOT[0], instead }];
    def.cannot_chosen = [{ rule: 'm8', choice: 'link', by: 's1', at: '2026-03-02', round: 1 }];
    const r = await s.call(ADMIN, 'POST', '/v1/rounds', def);
    assert.equal(r.status, 422, JSON.stringify(instead));
  }
});

test('what the next round carries: only a choice that still fits the must-have, the ways offered, and the one who decides', () => {
  const def = definition({ n: 3 });
  for (const v of def.versions) v.checks = { ...v.checks, cannot: CANNOT };
  const kept = { rule: 'm8', text: FEED, kind: 'social_feed', choice: 'link', by: 's1', at: '2026-03-02', round: 1 };
  const carry = (c) => carriedChoices({ approval: { cannot_build: [c] } }, def);
  assert.deepEqual(carry(kept), [{ rule: 'm8', choice: 'link', by: 's1', at: '2026-03-02', round: 1 }]);
  assert.deepEqual(carry({ ...kept, text: 'Our Instagram feed on every page' }), [], 'the must-have says other words now');
  assert.deepEqual(carry({ ...kept, by: 's2' }), [], 'another person decides now');
  assert.deepEqual(carry({ ...kept, choice: 'form' }), [], 'no longer a way offered');
  assert.deepEqual(carry({ ...kept, round: 3 }), [], 'not from an earlier round');
});

test('the brief keeps what the decision-maker left: a choice cleared, or one a new decision-maker never made, is no longer kept', () => {
  const site = siteCopy(sample, withFeed);
  const brief = readBrief(site);
  brief.approval.cannot_build = [{ rule: 'm8', text: FEED, kind: 'social_feed', choice: 'link', instead: 'x', by: 's1', at: '2026-03-02', round: 1 }];
  const outcome = {
    format: 'review-outcome/1', site: 'sample', brief_id: brief.brief_id, round: 1,
    decision: { kind: 'next_round', by: 's1', account: 'a1', link: 'opening', moves: [], at: '2026-03-03T09:00:00Z', version: 'd1' },
    changes: [{ setting: '/taste/colour/saturation', from: 'moderate', to: 'muted', what: 'Calmer colours (asked by Lead energy assessor)', asked_by: 's2' }],
    facts: [], later: [], declined: [], scores: [],
  };
  const cleared = applyOutcome(brief, outcome).brief;
  assert.equal(cleared.approval.cannot_build, undefined);
  assert.equal(cleared.approval.rounds[0].cannot_build, undefined);
  // Changed in round 2: the brief keeps the new choice, and round 2 looked at again starts from round 1's.
  const changed = structuredClone(outcome);
  changed.decision.cannot_build = [{ rule: 'm8', text: FEED, kind: 'social_feed', choice: 'link', by: 's1', at: '2026-03-03', round: 1 }];
  const r1 = applyOutcome(brief, changed).brief;
  assert.deepEqual(r1.approval.rounds[0].cannot_build.map((c) => [c.choice, c.round]), [['link', 1]]);
  const r2out = structuredClone(changed);
  r2out.round = 2;
  r2out.decision.version = 'd1-r1';
  r2out.changes = [{ setting: '/taste/colour/saturation', from: 'muted', to: 'moderate', what: 'Warmer colours again (asked by Lead energy assessor)', asked_by: 's2' }];
  r2out.decision.cannot_build = [{ rule: 'm8', text: FEED, kind: 'social_feed', choice: 'leave_out', by: 's1', at: '2026-03-10', round: 2 }];
  const after = applyOutcome(r1, r2out).brief;
  assert.deepEqual(after.approval.cannot_build.map((c) => [c.choice, c.round]), [['leave_out', 2]]);
  assert.deepEqual(briefAsOf(after, 2).approval.cannot_build.map((c) => [c.choice, c.round]), [['link', 1]], 'round 2 started from the link');
  assert.deepEqual(briefAsOf(after, 3).approval.cannot_build.map((c) => [c.choice, c.round]), [['leave_out', 2]]);
  assert.equal(briefAsOf(after, 1).approval.cannot_build, undefined);
  // Only an approval leaves the team work; a round sent on leaves the choice to the brief.
  assert.deepEqual(cannotBuildLeft(r2out), []);
  // A day that is no day is refused.
  const noDay = structuredClone(changed);
  noDay.decision.cannot_build[0].at = '2026-02-30';
  assert.throws(() => applyOutcome(brief, noDay), /has no day it was made/);
  // A choice by someone who did not decide, or not one offered, is refused.
  const notTheirs = structuredClone(outcome);
  notTheirs.decision.cannot_build = [{ rule: 'm8', text: FEED, choice: 'link', by: 's2', at: '2026-03-03', round: 1 }];
  assert.throws(() => applyOutcome(brief, notTheirs), /made by s2, who did not decide this round/);
  const notOffered = structuredClone(outcome);
  notOffered.decision.cannot_build = [{ rule: 'm8', text: FEED, choice: 'feed', by: 's1', at: '2026-03-03', round: 1 }];
  assert.throws(() => applyOutcome(brief, notOffered), /not one of the ways offered/);
});
