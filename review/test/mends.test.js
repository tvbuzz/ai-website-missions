// What a separate check of the review found, each tried again as it found it: whoever holds the
// round's manage token cannot act as the decision-maker; a decision that moved in the round
// reaches the next build; what a person handed in is kept as they gave it; a locked setting in
// a set taken whole is a point to reopen, never dropped in silence; and nobody, the account
// holder included, sees a person's marks before they hand them in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { buildSite } from '../../core/index.js';
import { loadSite } from '../../core/foundation/load.js';
import { makeStore, definition, scoreAll, sample, siteCopy, readBrief, writeBrief, tmp } from './helpers.js';

const all = [['d1', 4], ['d2', 3], ['d3', 2]];
const approveReady = async (p, version = 'd1') => {
  await p.post('view', { version, width: 'desktop' });
  await p.post('view', { version, width: 'phone' });
  assert.equal((await p.put('tick', { version, rule: 'n3' })).status, 200);
  return (await p.state()).data.decide.approve[version].statement;
};

test('the manage token cannot act as the decision-maker: it gives them no new link, and a link it gives anyone else marks but never decides', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open();
  const holder = s.manage(manage);
  const [md, assessor, office] = [s.as(links.s1), s.as(links.s2), s.as(links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, all); await p.post('hand-in'); }

  // The check's way in: a new link for the decision-maker, then approve with it. Refused, and their own link still works.
  const mint = await holder.post('link', { person: 's1' });
  assert.equal(mint.status, 409);
  assert.match(mint.data.message, /A new link for the decision-maker is not given here: only Managing director acts as the decision-maker/);
  assert.equal(mint.data.link, undefined);
  assert.equal((await md.state()).status, 200);

  // A link given in place of another person's own marks, and cannot be handed the decision.
  const fresh = await holder.post('link', { person: 's2' });
  assert.equal(fresh.status, 200);
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 409);
  assert.match((await md.post('hand-over', { to: 's2' })).data.message, /Lead energy assessor's link was given by the account holder in place of their own, so it cannot decide/);

  // The decision-maker approves from their own link, and the outcome says where that link came from.
  await scoreAll(md, all);
  await md.post('hand-in');
  const statement = await approveReady(md);
  assert.equal((await md.post('approve', { version: 'd1', statement })).status, 200);
  const outcome = (await holder.get('outcome')).data;
  assert.deepEqual([outcome.decision.by, outcome.decision.link, outcome.decision.moves], ['s1', 'opening', []]);

  // An outcome that says it came from a replaced link is refused by the next build too.
  const brief = briefAsOf(readBrief(sample), 1);
  assert.equal(applyOutcome(brief, outcome).brief.approval.approved_by, 's1');
  assert.throws(() => applyOutcome(brief, { ...outcome, decision: { ...outcome.decision, link: 'replaced' } }), /the decision came from a link the account holder gave in place of s1's own/);
  assert.throws(() => applyOutcome(brief, { ...outcome, decision: { ...outcome.decision, link: undefined } }), /its origin not recorded/);
});

test('a decision handed over in the round reaches the next build: the brief names the new decision-maker, and the generator builds the version they sent', async () => {
  const site = siteCopy(sample, (b) => briefAsOf(b, 1));
  const r1 = await buildReview({ siteDir: site, outDir: tmp('r1'), browser: false, quiet: true, previews: false });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The green shouts.' });
  for (const p of [md, assessor, office]) { await scoreAll(p, all); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await assessor.put('base', { version: 'd1' })).status, 200);
  for (const l of (await assessor.state()).data.decide.lines) await assessor.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await assessor.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.by, 's2');
  assert.deepEqual(outcome.decision.moves.map((m) => [m.how, m.from, m.to]), [['hand_over', 's1', 's2']]);

  const { brief, version } = applyOutcome(readBrief(site), outcome);
  assert.equal(version, 'd1-r1');
  assert.deepEqual(brief.stakeholders.filter((x) => x.is_decider).map((x) => x.id), ['s2'], 'the brief names the one who decided');
  writeBrief(site, brief);
  loadSite(site, { allowDraft: true });
  const b = await buildSite({ siteDir: site, outDir: tmp('b'), draft: true, quiet: true });
  assert.equal(b.manifest.theme.direction.version, 'd1-r1');
  assert.equal(b.manifest.theme.settings['/taste/colour/saturation'], 'muted');

  // A move the next build cannot follow is refused: one that does not start at the brief's decision-maker.
  const fresh = briefAsOf(readBrief(sample), 1);
  assert.throws(() => applyOutcome(fresh, { ...outcome, decision: { ...outcome.decision, moves: [{ how: 'hand_over', from: 's3', to: 's2', at: outcome.decision.at }] } }), /the decision moved from s3, and at that point the decision-maker was s1/);
  assert.throws(() => applyOutcome(fresh, { ...outcome, decision: { ...outcome.decision, moves: [] } }), /s2 is not the brief's decision-maker/);
});

test('a decision-maker named by the account holder after five working days decides from the link the naming gave, and the next build checks the five days', async () => {
  const site = siteCopy(sample, (b) => briefAsOf(b, 1));
  const s = await makeStore();
  const opened = await s.open();
  const holder = s.manage(opened.manage);
  const [assessor, office] = [s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, all); await p.post('hand-in'); }
  s.time.ms = Date.parse('2026-03-09T09:00:00Z');
  const named = await holder.post('decider', { to: 's3' });
  assert.equal(named.status, 200, named.text);
  const md = s.as(named.data.link);
  assert.equal((await office.state()).status, 401, 'the person named decides from the new link alone');
  const statement = await approveReady(md);
  assert.equal((await md.post('approve', { version: 'd1', statement })).status, 200);
  const outcome = (await holder.get('outcome')).data;
  assert.equal(outcome.decision.link, 'named');
  assert.deepEqual(outcome.decision.moves.map((m) => [m.how, m.from, m.to, m.by, m.silent_since]), [['named', 's1', 's3', 'account', '2026-03-02T09:00:00.000Z']]);

  const { brief } = applyOutcome(readBrief(site), outcome);
  assert.deepEqual([brief.approval.state, brief.approval.approved_by], ['approved', 's3']);
  assert.deepEqual(brief.stakeholders.filter((x) => x.is_decider).map((x) => x.id), ['s3']);
  writeBrief(site, brief);
  loadSite(site, { allowDraft: true });

  // Named before five working days, or a naming's link used by someone it did not name: refused.
  const fresh = briefAsOf(readBrief(sample), 1);
  const early = { ...outcome.decision.moves[0], at: '2026-03-06T17:00:00.000Z' };
  assert.throws(() => applyOutcome(fresh, { ...outcome, decision: { ...outcome.decision, moves: [early] } }), /s3 was named to decide before s1 had been silent for five working days/);
  const handed = { ...outcome.decision.moves[0], how: 'hand_over' };
  assert.throws(() => applyOutcome(fresh, { ...outcome, decision: { ...outcome.decision, moves: [handed] } }), /s3 decided from a link given with a naming, but the decision did not come to them that way/);
});

// The fourth join's check: right after the decision-maker hands over, the account holder named
// someone else a minute later, since the receiver's silence was counted from an old act, and
// approved with the named link. A hand-over (or a naming) is the receiver's act too, so their
// five working days start there; and the next build refuses a naming whose silence began
// before the move that came before it.
test('the account holder cannot name a decider a minute after a hand-over: the receiver\'s silence starts at the move, and the next build checks it', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const holder = s.manage(opened.manage);
  const [md, office] = [s.as(opened.links.s1), s.as(opened.links.s3)];
  await scoreAll(office, all);
  await office.post('hand-in');
  s.time.ms = Date.parse('2026-03-11T10:00:00Z');
  await scoreAll(md, all);
  await md.post('hand-in');
  assert.equal((await md.post('hand-over', { to: 's3' })).status, 200);
  s.time.ms += 60000;
  const named = await holder.post('decider', { to: 's2' });
  assert.equal(named.status, 409, named.text);
  assert.equal(named.data.error, 'not_silent');
  assert.equal(named.data.link, undefined);
  assert.match(named.data.message, /from 2026-03-18/);
  // After five working days of the new decision-maker's silence, the naming is taken.
  s.time.ms = Date.parse('2026-03-18T10:00:00Z');
  const later = await holder.post('decider', { to: 's2' });
  assert.equal(later.status, 200, later.text);
  // ... and the person named is silent from the naming: naming someone else at once is refused too.
  s.time.ms += 60000;
  assert.equal((await holder.post('decider', { to: 's1' })).status, 409);

  // The person named decides; the outcome's naming counts silence from the hand-over, and applies.
  const decide = s.as(later.data.link);
  await scoreAll(decide, all);
  await decide.post('hand-in');
  const statement = await approveReady(decide);
  assert.equal((await decide.post('approve', { version: 'd1', statement })).status, 200);
  const outcome = (await holder.get('outcome')).data;
  assert.deepEqual(outcome.decision.moves.map((m) => [m.how, m.from, m.to, m.silent_since ?? null]), [['hand_over', 's1', 's3', null], ['named', 's3', 's2', '2026-03-11T10:00:00.000Z']]);
  const brief = briefAsOf(readBrief(sample), 1);
  assert.equal(applyOutcome(brief, outcome).brief.approval.approved_by, 's2');
  // The outcome the fault made (named a minute after the hand-over, silent since the round's
  // first day) is refused by the next build.
  const [handed, naming] = outcome.decision.moves;
  const early = { ...naming, silent_since: '2026-03-02T09:00:00.000Z', at: '2026-03-11T10:01:00.000Z' };
  assert.throws(() => applyOutcome(brief, { ...outcome, decision: { ...outcome.decision, moves: [handed, early] } }), /s2 was named to decide while s3 had held the decision only since 2026-03-11T10:00:00.000Z/);
});

test('what a person handed in is kept as they gave it: no mark, score or set taken changes after, so the outcome carries only words the decision-maker saw', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open();
  const [md, assessor, office] = [s.as(links.s1), s.as(links.s2), s.as(links.s3)];
  const proof = { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' };
  await assessor.put('mark', { ...proof, comment: 'Softer please' });
  await assessor.put('borrow', { into: 'd1', from: 'd2', set: 'colour' });
  for (const p of [md, assessor, office]) { await scoreAll(p, all); await p.post('hand-in'); }
  for (const [r, what] of [
    [await assessor.put('mark', { ...proof, comment: 'Actually make the whole site grey' }), 'change a mark'],
    [await assessor.del('mark', { version: 'd1', page: '/', part: 'proof_bar' }), 'take a mark back'],
    [await assessor.put('mark', { version: 'd2', page: '/', part: 'faq', verdict: 'drop' }), 'add a mark'],
    [await assessor.put('score', { version: 'd1', score: 1 }), 'change a score'],
    [await assessor.put('borrow', { into: 'd1', from: 'd3', set: 'type' }), 'take a set'],
    [await assessor.del('borrow', { into: 'd1', from: 'd2', set: 'colour' }), 'give a set back'],
  ]) {
    assert.equal(r.status, 409, what);
    assert.equal(r.data.message, 'You have handed in: your scores and marks are kept as you gave them. What you think now counts in the next round.');
  }
  // A view still counts: the decision-maker opens versions after handing in, to approve.
  assert.equal((await assessor.post('view', { version: 'd1', width: 'desktop' })).status, 200);
  await md.put('base', { version: 'd1' });
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(manage).get('outcome')).data;
  assert.deepEqual(outcome.changes.map((c) => c.problem).filter(Boolean), ['Lead energy assessor: Softer please']);
  assert.deepEqual(outcome.scores.filter((x) => x.by === 's2').map((x) => x.score), [4, 3, 2]);
});

test('a set taken whole where the brief locked some of it: the locked part is a point to reopen, never dropped in silence or called the same', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open(definition({ locked: ['/taste/type/heading_class', '/taste/type/heading_weight'] }));
  const [md, assessor, office] = [s.as(links.s1), s.as(links.s2), s.as(links.s3)];
  await office.put('borrow', { into: 'd1', from: 'd2', set: 'type' });
  for (const p of [md, assessor, office]) { await scoreAll(p, all); await p.post('hand-in'); }
  await md.put('base', { version: 'd1' });
  const lines = (await md.state()).data.decide.lines;
  assert.deepEqual(lines.map((l) => l.key), ['borrow:d2:type:locked'], 'all of it locked: one line, to reopen');
  const [l] = lines;
  assert.doesNotMatch(l.what, /the same already/);
  assert.equal(l.what, 'Take the type of On site where the brief locked it: heading typeface from a modern serif to a plain sans-serif, weight of headings from 600 to 700');
  assert.equal(l.reopens.length, 2);
  // Accepted only as a reopening, and sent as a record that the build does not make.
  assert.equal((await md.put('answer', { line: l.key, answer: 'accept' })).status, 409);
  assert.equal((await md.put('answer', { line: l.key, answer: 'accept', reopen: true })).status, 200);
  assert.equal((await md.post('send')).status, 200);
  const [change] = (await s.manage(manage).get('outcome')).data.changes;
  assert.equal(change.setting, undefined);
  assert.match(change.what, /^Reopen, with the decision-maker's agreement: The heading typeface was agreed and locked in the brief; The weight of headings was agreed and locked in the brief\. Asked: Take the type of On site where the brief locked it/);

  // Nothing differs at all: then, and only then, the line says so.
  const t = await makeStore();
  const same = await t.open(definition({ versions: definition().versions.map((v) => (v.id === 'd3' ? { ...v, settings: { ...v.settings, '/taste/colour/scheme': 'mixed' } } : v)) }));
  await t.as(same.links.s3).put('borrow', { into: 'd1', from: 'd3', set: 'colour' });
  for (const id of ['s1', 's2', 's3']) { await scoreAll(t.as(same.links[id]), all); await t.as(same.links[id]).post('hand-in'); }
  await t.as(same.links.s1).put('base', { version: 'd1' });
  assert.deepEqual((await t.as(same.links.s1).state()).data.decide.lines.map((x) => [x.key, x.what]), [['borrow:d3:colour', 'Take the colours of Briefing: they are the same already']]);
});

test('the account holder sees a person\'s marks, scores and sets only once they hand them in', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open();
  const holder = s.manage(manage);
  const assessor = s.as(links.s2);
  await assessor.put('mark', { version: 'd1', page: '/', part: 'faq', verdict: 'drop', comment: 'private until hand-in' });
  await assessor.put('borrow', { into: 'd1', from: 'd2', set: 'voice' });
  await scoreAll(assessor, all);
  const before = (await holder.get('round')).data;
  assert.deepEqual([before.round.marks, before.round.scores, before.round.borrows], [[], [], []]);
  const own = before.history.filter((h) => ['mark', 'score', 'borrow'].includes(h.act));
  assert.equal(own.length, 5, 'the account holder sees that they are at work');
  assert.ok(own.every((h) => h.body === null), 'and not what they think yet');
  assert.ok(!JSON.stringify(before).includes('private until hand-in'));
  await assessor.post('hand-in');
  const after = (await holder.get('round')).data;
  assert.deepEqual(after.round.marks.map((m) => m.comment), ['private until hand-in']);
  assert.equal(after.round.scores.length, 3);
  assert.ok(after.history.filter((h) => h.act === 'mark').every((h) => h.body !== null));
});
