// The whole intake: time limits in working days, briefs that come late, and who may settle what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScript, call } from './helpers.js';
import { exportBriefs } from '../src/intake.js';
import { workingDaysBetween, deadline } from '../src/days.js';
import * as quillmere from './scripts/quillmere.js';

const [md, ac, mk] = quillmere.CONVERSATIONS;
const board = async (srv, code) => (await call(srv.handle, code, 'intake_status')).data;
const cardOn = (st, question) => st.board.find((c) => c.question === question);

test('working days skip the weekend', () => {
  assert.equal(workingDaysBetween('2026-12-04', '2026-12-07'), 1, 'Friday to Monday');
  assert.equal(deadline('2026-12-07'), '2026-12-14');
  assert.equal(deadline('2026-12-10'), '2026-12-17');
});

test('a colleague silent for five working days is passed over; the work goes on; a late brief is kept apart', async () => {
  const run = await runScript({ ...quillmere, CONVERSATIONS: [md, ac] });
  const { srv, codes } = run;
  let st = await board(srv, codes.md);
  assert.equal(st.merged, false, 'still waiting for the marketing manager');
  assert.equal(st.people.find((p) => p.who === 'Marketing manager').passed_over_on, '2026-12-14');

  srv.clock.set('2026-12-11'); // Friday: four working days
  st = await board(srv, codes.md);
  assert.equal(st.merged, false);
  srv.clock.set('2026-12-14'); // Monday: five
  st = await board(srv, codes.md);
  assert.equal(st.merged, true);
  assert.match(st.people.find((p) => p.who === 'Marketing manager').state, /passed over/);
  assert.ok(!st.board.some((c) => c.question === 'Is there a logo to use?'), 'nobody disputes the logo now');

  // The marketing manager answers after all: the brief is kept and compared, and reopens nothing.
  await runScript({ CONVERSATIONS: [{ who: 'mk', turns: mk.turns }] }, { srv, existing: { intake: run.intake, codes } });
  st = await board(srv, codes.md);
  assert.match(st.people.find((p) => p.who === 'Marketing manager').state, /late/);
  const out = exportBriefs(srv.store, run.intake, srv.clock.today());
  assert.ok(out.merged.late_views.length > 0);
  assert.ok(out.merged.late_views.every((v) => v.reopened === false));
  assert.ok(!out.merged.stakeholders.some((s) => s.role === 'Marketing manager' && s.is_decider));
});

test('who may settle what', async () => {
  const run = await runScript({ ...quillmere, CONVERSATIONS: [md, ac, mk] });
  const { srv, codes } = run;
  const st = await board(srv, codes.ac);
  const action = cardOn(st, 'What is the one thing a visitor should do?');
  const logo = cardOn(st, 'Is there a logo to use?');
  const look = cardOn(st, 'A light page, or a dark one?');
  const formality = cardOn(st, 'How formal should the words be?');

  const notTheirs = await call(srv.handle, codes.ac, 'settle_disagreement', { card: action.card, value: 'get_quote' });
  assert.equal(notTheirs.ok, false, 'a priority is the decision-maker\'s');
  const notTheirField = await call(srv.handle, codes.ac, 'settle_disagreement', { card: logo.card, value: 'need' });
  assert.equal(notTheirField.ok, false, 'the logo is the brand lens\'s question of fact, not the acoustician\'s');
  const taste = await call(srv.handle, codes.md, 'settle_disagreement', { card: look.card, value: 'light' });
  assert.equal(taste.ok, false);
  assert.match(taste.message, /pure taste/);
  const between = await call(srv.handle, codes.md, 'settle_disagreement', { card: action.card, value: 'phone_call' });
  assert.equal(between.ok, false, 'only a value a side asked for');
  const noReason = await call(srv.handle, codes.md, 'settle_disagreement', { card: formality.card, value: 4 });
  assert.equal(noReason.ok, false, 'overruling the recommendation needs a reason');
  const withReason = await call(srv.handle, codes.md, 'settle_disagreement', { card: formality.card, value: 4, reason: 'Our clients are councils, and expect it.' });
  assert.equal(withReason.data.how, 'decider');
  const again = await call(srv.handle, codes.md, 'settle_disagreement', { card: formality.card, value: 2 });
  assert.equal(again.ok, false, 'a settled card stays settled');
  const owner = await call(srv.handle, codes.mk, 'settle_disagreement', { card: logo.card, value: 'have' });
  assert.equal(owner.data.how, 'lens_owner');
});

test('a question of fact whose owner took no side: after five working days of silence the decision-maker\'s side stands', async () => {
  // The marketing manager would leave the years off; the acoustician, whose field proof is,
  // said nothing of them. The card waits on the acoustician, then the time limit settles it.
  const mk2 = structuredClone(mk);
  const q6 = mk2.turns.find(([t, a]) => t === 'answer' && a.question === 6)[1];
  q6.said = 'Twelve years in business, but leave it off the site.';
  q6.reading.proof[0].may_show = 'no';
  const run = await runScript({ ...quillmere, CONVERSATIONS: [md, ac, mk2] });
  const { srv, codes } = run;
  let st = await board(srv, codes.md);
  const years = cardOn(st, 'May "Twelve years in business" be shown?');
  assert.equal(years.state, 'open', 'it waits on the person whose field it is');
  assert.equal(exportBriefs(srv.store, run.intake, srv.clock.today()).merged.proof.find((p) => p.text === 'Twelve years in business').may_show, 'no', 'while open, the most careful side stands');
  srv.clock.set('2026-12-14');
  st = await board(srv, codes.md);
  assert.equal(cardOn(st, 'May "Twelve years in business" be shown?').state, 'settled');
  const out = exportBriefs(srv.store, run.intake, srv.clock.today());
  const c = out.merged.conflicts.find((x) => x.question === 'May "Twelve years in business" be shown?');
  assert.equal(c.resolution.method, 'silence');
  assert.equal(out.merged.proof.find((p) => p.text === 'Twelve years in business').may_show, 'yes');
  // A question of fact the decision-maker owns has no time limit: it waits for them.
  assert.equal(cardOn(st, 'Who is the main buyer the site must win over?').state, 'open');
});
