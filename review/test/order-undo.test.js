// Two people can keep asking to move the same two parts of the home page past each other: one
// asks for the questions above the proof bar, the other for the proof bar above the questions,
// and a decision-maker who accepts each in turn flips the order every round until the round
// limit. A line that puts back an order change accepted in an earlier round of the version is
// held for the decision-maker as a settled point: accepted only as a reopening, which the team
// takes back to the brief, never built again on a plain accept. A real second change of mind
// stays possible; it is not dropped. Every example here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesFor, undoneBy } from '../src/lines.js';
import { historyOf } from '../build.js';
import { ADMIN, makeStore, definition, scoreAll } from './helpers.js';

const before = ['hero', 'offers', 'proof_bar', 'faq', 'cta_band'];
const after = ['hero', 'offers', 'faq', 'proof_bar', 'cta_band'];
const faqUp = { round: 1, from: before, to: after, what: 'Move Questions up the home page (asked by Head receptionist)' };
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', ...after, 'footer'] }];
const origin = { looks: { first_screen: 'split_media', lists: 'cards' }, section_order: before };
const version = (history, order = after, over = {}) => ({
  id: 'd1-r1', name: 'Version d1', settings: { '/taste/density': 'airy' }, section_order: order, pages, looks: { ...origin.looks }, origin, addable: ['contact_form'],
  ...(history ? { history: history.map((h) => ({ setting: '/section_order', ...h })) } : {}), ...over,
});
const people = [{ id: 'p1', role: 'Practice owner' }, { id: 'p2', role: 'Head receptionist' }, { id: 'p3', role: 'Marketing lead' }];
const mark = (by, part, verdict, way, at = 0) => ({ by, version: 'd1-r1', page: '/', part, verdict, ...(verdict === 'change' ? { aspect: 'layout', way } : {}), comment: '', at });
const linesOf = (v, marks) => Object.fromEntries(linesFor({ versions: [v], locked: [], rules: [], people }, marks, [], 'd1-r1').map((l) => [l.key, l]));

test('a move that puts back the order accepted last round is held for the decision-maker, either way it is asked', () => {
  for (const m of [mark('p3', 'proof_bar', 'change', 'move_up'), mark('p3', 'faq', 'change', 'move_down')]) {
    const lines = linesOf(version([faqUp]), [m]);
    const l = Object.values(lines)[0];
    assert.equal(l.kind, 'order');
    assert.deepEqual(l.changes[0].to, before, 'it would put the order back');
    assert.deepEqual(l.undoes, [{ round: 1, setting: '/section_order', what: faqUp.what, settled: false, keep: 'Keep the order round 1 settled', change: 'Change the order back' }]);
    assert.equal(l.settles, true, 'the first time it comes back, the decision-maker settles it');
    assert.deepEqual(l.reopens, ['The order of the home page was settled in round 1 ("Move Questions up the home page (asked by Head receptionist)"), and this puts it back']);
  }
});

test('a move of other parts, or the same move with no earlier round, is built as before', () => {
  const other = linesOf(version([faqUp]), [mark('p3', 'cta_band', 'change', 'move_up')])['order:move_up:cta_band'];
  assert.equal(other.undoes, undefined);
  assert.deepEqual(other.reopens, [], 'cta band past the proof bar undoes nothing');
  const first = linesOf(version(undefined), [mark('p3', 'proof_bar', 'change', 'move_up')])['order:move_up:proof_bar'];
  assert.equal(first.undoes, undefined);
  assert.deepEqual(first.reopens, []);
  // The same pair moved again the same way (the questions up past the offers) undoes nothing.
  const further = linesOf(version([faqUp]), [mark('p2', 'faq', 'change', 'move_up')])['order:move_up:faq'];
  assert.deepEqual(further.reopens, []);
});

test('the latest change to the pair counts: a second change of mind that was built is itself what a third would undo', () => {
  // Round 2 put the proof bar back up, as the decision-maker agreed; a round-3 ask for the
  // questions up undoes round 2, not round 1.
  const proofUp = { round: 2, from: after, to: before, what: 'Move Proof bar up the home page (asked by Marketing lead)' };
  const l = linesOf(version([faqUp, proofUp], before), [mark('p2', 'faq', 'change', 'move_up')])['order:move_up:faq'];
  assert.deepEqual(l.undoes.map((u) => [u.round, u.what]), [[2, proofUp.what]]);
  assert.equal(undoneBy({ move: 'faq', by: -1 }, before, [faqUp]), null, 'with round 1 alone, the questions up again is what was accepted');
});

test('leaving out a part added before, or adding a part left out before, is held too', () => {
  const added = { round: 1, from: ['hero', 'offers', 'cta_band'], to: ['hero', 'offers', 'faq', 'cta_band'], what: 'Add Questions to the home page (asked by Head receptionist)' };
  assert.deepEqual(undoneBy({ drop: 'faq' }, added.to, [added]), added);
  assert.equal(undoneBy({ drop: 'offers' }, added.to, [added]), null);
  const dropped = { round: 1, from: ['hero', 'offers', 'faq', 'cta_band'], to: ['hero', 'offers', 'cta_band'], what: 'Leave Questions out of the home page (asked by Marketing lead)' };
  assert.deepEqual(undoneBy({ add: 'faq', where: 'low' }, dropped.to, [dropped]), dropped);
  assert.equal(undoneBy({ add: 'faq', where: 'low' }, dropped.to, [added, dropped].slice(0, 1)), null, 'added, never left out: adding again undoes nothing');
  const lines = linesOf(version([added], added.to, { pages: [{ kind: 'home', path: '/', title: 'Home', parts: ['header', ...added.to, 'footer'] }] }), [mark('p3', 'faq', 'drop')]);
  assert.equal(lines['order:drop:faq'].reopens.length, 1);
});

test('the round says each version\'s earlier order changes, from the brief\'s own rounds', () => {
  const brief = {
    directions: [{ id: 'd1' }, { id: 'd2' }],
    approval: { rounds: [
      { n: 1, version: 'd1-r1', changes: [{ setting: '/taste/type/heading_weight', from: 700, to: 900, what: 'Bolder headings' }, { setting: '/section_order', from: before, to: after, what: faqUp.what }] },
      { n: 2, version: 'd1-r2', changes: [{ setting: '/section_order', from: after, to: before, what: 'Move Proof bar up the home page (asked by Marketing lead)' }, { what: 'A new picture of the waiting room' }] },
    ] },
  };
  const orderOf = (id) => historyOf(brief, id).filter((h) => h.setting === '/section_order').map(({ setting, ...h }) => h);
  assert.deepEqual(historyOf(brief, 'd1'), [], 'the direction as first shown has none');
  assert.deepEqual(historyOf(brief, 'd2'), []);
  assert.deepEqual(orderOf('d1-r1'), [faqUp]);
  assert.deepEqual(orderOf('d1-r2').map((h) => [h.round, h.to]), [[1, after], [2, before]]);
  assert.deepEqual(historyOf(brief, 'd1-r2').map((h) => h.setting), ['/taste/type/heading_weight', '/section_order', '/section_order'], 'every setting, and no record a person makes');
});

test('in the store: a plain accept of the undo is refused; changing it the first time is built and settles it; putting back a settlement goes to the team', async () => {
  for (const settled of [false, true]) {
    const s = await makeStore();
    const order = definition().versions[0].section_order;
    const flipped = ['hero', 'proof_bar', 'problem', 'method', 'offers', 'faq', 'cta_band', 'contact_form'];
    const def = definition({ n: 2 });
    const what = `${settled ? 'Settled by the decision-maker, between the two: ' : ''}Move How a survey works up the home page (asked by Lead energy assessor)`;
    def.versions = [{ ...def.versions[0], id: 'd1-r1', section_order: flipped, history: [{ round: 1, setting: '/section_order', from: order, to: flipped, what, ...(settled ? { settled: true } : {}) }] }];
    const opened = await s.open(def);
    const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
    await office.put('mark', { version: 'd1-r1', page: '/', part: 'offers', verdict: 'change', aspect: 'layout', way: 'move_up', comment: 'What we offer should come before the method.' });
    for (const p of [assessor, office, md]) { await scoreAll(p, [['d1-r1', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
    assert.equal((await md.put('base', { version: 'd1-r1' })).status, 200);
    const line = (await md.state()).data.decide.lines.find((l) => l.key === 'order:move_up:offers');
    assert.deepEqual(line.undoes.map((u) => [u.round, u.what, u.settled]), [[1, what, settled]]);
    assert.equal(line.settles, settled ? undefined : true);
    const plain = await md.put('answer', { line: line.key, answer: 'accept' });
    assert.equal(plain.status, 409);
    assert.equal(plain.data.error, 'reopens');
    assert.match(plain.data.message, settled ? /settled in round 1, by the decision-maker choosing between the two,/ : /settled in round 1 .*Choose between the two once/);
    assert.equal((await md.put('answer', { line: line.key, answer: 'accept', reopen: true })).status, 200);
    assert.equal((await md.post('send')).status, 200);
    const outcome = (await s.manage(opened.manage).get('outcome')).data;
    assert.equal(outcome.changes.length, 1);
    assert.equal(outcome.changes[0].problem, 'Office and marketing manager: What we offer should come before the method.');
    if (settled) {
      assert.equal(outcome.changes[0].setting, undefined, 'a record for the team, not a change the build makes');
      assert.match(outcome.changes[0].what, /^Reopen, with the decision-maker's agreement: The order of the home page was settled in round 1, by the decision-maker choosing between the two, .*Asked: Move What we offer up the home page \(asked by Office and marketing manager\)$/);
    } else {
      assert.deepEqual([outcome.changes[0].setting, outcome.changes[0].from, outcome.changes[0].to], ['/section_order', flipped, ['hero', 'proof_bar', 'problem', 'offers', 'method', 'faq', 'cta_band', 'contact_form']], 'built');
      assert.equal(outcome.changes[0].what, 'Settled by the decision-maker, between the two: Move What we offer up the home page (asked by Office and marketing manager)');
    }
  }
});

test('the store refuses an earlier order change that is not a round, two orders and what was asked', async () => {
  const s = await makeStore();
  const def = definition();
  def.versions[0] = { ...def.versions[0], history: [{ round: 0, setting: '/section_order', from: ['hero'], to: ['hero'], what: '' }] };
  const r = await s.call(ADMIN, 'POST', '/v1/rounds', def);
  assert.equal(r.status, 422, r.text);
  assert.match(r.text, /earlier changes must each be a round, a setting/);
});

test('two moves of one round that would cancel out: the settlement is built, the move that would swap it back is kept for a person', async () => {
  // Round 1 moved How it works up past What we offer, and then What we offer back up past it:
  // the order came out as it went in. Asked again both ways, the settlement wins.
  const s = await makeStore();
  const order = definition().versions[0].section_order;
  const methodUp = ['hero', 'proof_bar', 'problem', 'method', 'offers', 'faq', 'cta_band', 'contact_form'];
  const def = definition({ n: 2 });
  def.versions = [{ ...def.versions[0], id: 'd1-r1', section_order: order, history: [
    { round: 1, setting: '/section_order', from: order, to: methodUp, what: 'Move How it works up the home page (asked by Lead energy assessor)' },
    { round: 1, setting: '/section_order', from: methodUp, to: order, what: 'Move What we offer up the home page (asked by Office and marketing manager)' },
  ] }];
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await office.put('mark', { version: 'd1-r1', page: '/', part: 'offers', verdict: 'change', aspect: 'layout', way: 'move_up', comment: '' });
  await assessor.put('mark', { version: 'd1-r1', page: '/', part: 'method', verdict: 'change', aspect: 'layout', way: 'move_up', comment: '' });
  for (const p of [assessor, office, md]) { await scoreAll(p, [['d1-r1', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await md.put('base', { version: 'd1-r1' })).status, 200);
  const lines = (await md.state()).data.decide.lines;
  const [method, offers] = ['order:move_up:method', 'order:move_up:offers'].map((k) => lines.find((l) => l.key === k));
  assert.equal(method.settles, true);
  assert.equal(offers.undoes, undefined, 'What we offer up past the problem undoes nothing as it stands');
  assert.equal((await md.put('answer', { line: offers.key, answer: 'accept' })).status, 200);
  assert.equal((await md.put('answer', { line: method.key, answer: 'accept', reopen: true })).status, 200);
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.changes.map((c) => [c.setting ?? null, c.to ?? null]), [['/section_order', methodUp], [null, null]]);
  assert.match(outcome.changes[0].what, /^Settled by the decision-maker, between the two: Move How it works up/);
  assert.match(outcome.changes[1].what, /^Kept for a person, as it would put back what the decision-maker settled in this round: Move What we offer up/);
});
