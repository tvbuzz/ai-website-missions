// Five paths of money in sign-up whose code was right, but where no test noticed when the
// line that keeps them right was broken. Two looks at the module found them, each by
// breaking one line and seeing every test still pass. Three of the tests below were first
// written by the first of those looks, as trials beside it, and are taken over as they ran
// there. Which test guards which line:
//
//   "may still arrive" leaves out a bank payment that the bank has turned down    an older bank payment that bounced ...
//   "may still arrive" is asked also when Stripe cannot be read                    Stripe cannot be read on the back page ...
//   "may still arrive" is asked also on the back page of a bounced payment         the back page of a bank payment that bounced ...
//   a dispute on a second payment is marked as the second payment                  a dispute on a second payment ...
//   the "fee could not be started" note is held a minute, not a second             the hold on a "fee could not be started" note ...
//
// One more path, the same look's finding, is a fault and not a gap: a bank payment given
// up after two weeks arrives after the client has opened a new page. The last test plays
// it, and is marked "todo" until the code is mended (see its comment).
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js). Every person and address is made up (.example).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, sessionIdFrom, MIRA } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { tick } from '../src/app.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const OFFICE = 'office@northgate-advisory.example';
const now = () => Math.floor(Date.now() / 1000);
const notes = () => world.all('SELECT id, kind, ref, detail, told_at, closed_at FROM attention ORDER BY id');
const mailsTo = (address) => world.all('SELECT subject, body FROM outbox WHERE to_address = ? ORDER BY id', address);
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const NEW_PAYMENT = /Start again|Back to the payment page|Change your plan|href="\/sign-up\?/;

const envHere = (more = {}) => ({
  DB: world.db, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: world.stripeOrigin, STRIPE_PAGES_ORIGIN: world.stripeOrigin,
  STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: world.webhookSecret, MAILER: 'stand-in', PUBLIC_ORIGIN: world.origin, ...more,
});

// A bank payment completed on Stripe's page whose money has not come in two weeks: the
// timer gives it up, and the sign-up is "failed" with its page. The money may still come.
// Stripe's events are held back, so that nothing settles before the test says so.
async function givenUp(b, options = {}) {
  standIn.state.hold = true;
  const late = await signUpAndPay(world, { browser: b, paysBy: 'bank', ...options });
  standIn.sessions.get(late.sessionId).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups WHERE stripe_session_id = ?', late.sessionId)).state, 'failed');
  return late;
}

// ---- "may still arrive" on the back page ---------------------------------------------------------------

test('an older bank payment that bounced does not block the back page of a new open sign-up: the client may go back to the new page', async () => {
  const b = world.browser();
  const late = await givenUp(b);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  await standIn.settleBank(late.sessionId, false);
  assert.equal((await notes()).filter((n) => n.kind === 'bank_payment_failed').length, 1);
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = (await world.one("SELECT id FROM signups WHERE state = 'open'")).id;
  const text = (await b.get(`/sign-up/back?signup=${open}`)).text;
  assert.match(text, /Nothing was charged/);
  assert.match(text, /Back to the payment page/);
  // And from the bounced page itself: the bank said no, so starting again is safe.
  const old = (await world.one('SELECT id FROM signups WHERE stripe_session_id = ?', late.sessionId)).id;
  const fromOld = (await b.get(`/sign-up/back?signup=${old}`)).text;
  assert.equal(/This payment has not arrived[\s\S]*Please do not pay a second time/.test(fromOld), false);
});

test('Stripe cannot be read on the back page of an open sign-up beside a bank payment given up: still no new payment, not even the open page', async () => {
  const b = world.browser();
  await givenUp(b);
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = (await world.one("SELECT id FROM signups WHERE state = 'open'")).id;
  door.rule({ name: 'sessions-down', method: 'GET', path: /^\/v1\/checkout\/sessions\//, fail: 500, always: true });
  const text = (await b.get(`/sign-up/back?signup=${open}`)).text;
  assert.match(text, /<h1>This payment has not arrived<\/h1>/);
  assert.match(text, /Please do not pay a second time/);
  assert.equal(NEW_PAYMENT.test(text), false);
});

test('the back page of a bank payment that bounced, while an older bank payment given up may still arrive: that one is told of, and no new payment is offered', async () => {
  const b = world.browser();
  await givenUp(b);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  // A new sign-up, paid by bank too, and this time the bank says no.
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const bouncedPage = sessionIdFrom(fresh.location);
  assert.equal((await b.post(fresh.location, { pays_by: 'bank' })).status, 303);
  await standIn.settleBank(bouncedPage, false);
  const bounced = await world.one('SELECT id, state FROM signups WHERE stripe_session_id = ?', bouncedPage);
  assert.equal(bounced.state, 'failed');
  assert.deepEqual((await notes()).filter((n) => n.kind === 'bank_payment_failed').map((n) => n.ref), [bouncedPage]);

  const text = (await b.get(`/sign-up/back?signup=${bounced.id}`)).text;
  assert.match(text, /<h1>This payment has not arrived<\/h1>/);
  assert.match(text, /If the money does arrive, your account opens then/);
  assert.match(text, /Please do not pay a second time/);
  assert.equal(/your bank turned it down/.test(text), false, 'the page speaks of the payment that may arrive');
  assert.equal(NEW_PAYMENT.test(text), false, 'no way to a second payment');
});

// ---- a dispute on a second payment ---------------------------------------------------------------------

test('a dispute on a second payment is noted against the client\'s account, marked as the second payment; one on the first payment is not so marked', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  // Our record of the first page is lost, so a second page is opened beside it.
  await world.run("UPDATE signups SET state = 'expired'");
  const second = await b.signUp({ tier: 'team' });
  await b.post(first.location, { pays_by: 'card' });
  const mine = await world.one('SELECT id FROM accounts');
  await b.post(second.location, { pays_by: 'card' });
  assert.deepEqual((await notes()).map((n) => n.kind), ['second_payment']);
  await standIn.dispute(sessionIdFrom(second.location));
  let disputes = (await notes()).filter((n) => n.kind === 'payment_disputed');
  assert.equal(disputes.length, 1);
  let d = JSON.parse(disputes[0].detail);
  assert.equal(d.account, mine.id);
  assert.equal(d.second_payment, true);

  await standIn.dispute(sessionIdFrom(first.location));
  disputes = (await notes()).filter((n) => n.kind === 'payment_disputed');
  assert.equal(disputes.length, 2);
  d = JSON.parse(disputes[1].detail);
  assert.equal(d.account, mine.id);
  assert.equal(d.second_payment, undefined);
});

// ---- the minute's hold on a "fee could not be started" note ---------------------------------------------

test('the hold on a "fee could not be started" note lasts a minute: at 50 seconds old it is not mailed, at 70 seconds it is', async () => {
  // Margins of ten seconds either side, so that a slow round cannot cross the line.
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('fee_not_started', 'site_madeUpHeldAMinute', '{}', ?)", now() - 50);
  const early = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} });
  assert.equal(early.told, 0);
  assert.deepEqual(await mailsTo(OFFICE), []);
  assert.equal((await notes())[0].told_at, null);

  await world.run("UPDATE attention SET created_at = ? WHERE kind = 'fee_not_started'", now() - 70);
  const late = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} });
  assert.equal(late.told, 1);
  assert.match((await mailsTo(OFFICE))[0].body, /site_madeUpHeldAMinute/);
});

// ---- a fault: a given-up bank payment that arrives after a new page was opened ---------------------------
// A bank payment given up after two weeks, a new page opened by the client, and then the
// old payment's money arrives: an account is made. The new page stays open at Stripe, and
// its back page still offers "Back to the payment page". Paying it would be a second
// payment (a person is told, the client is charged twice until someone refunds it).
// Marked "todo" until the code is mended: it fails today, and the run says so without
// failing. The smallest mend is in two places: when an account is made, close every other
// open page of that address, as is done for the sign-up's own other page; and on the back
// page, a page found closed at Stripe whose address has an account is answered with the
// page "A payment for this address has arrived". The second payment that the module's
// other tests make (by losing our record of the first page) would then need another way.

test('a given-up bank payment that arrives after the client opened a new page: the new page is closed, and its back page offers no payment', { todo: 'a fault the look of 2026-12-05 found; not mended here' }, async () => {
  const b = world.browser();
  const late = await givenUp(b);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = (await world.one("SELECT id FROM signups WHERE state = 'open'")).id;
  // The old payment's money arrives.
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);

  assert.deepEqual(openPages().map((s) => s.id), [], 'no page of this address is left open at Stripe');
  const text = (await b.get(`/sign-up/back?signup=${open}`)).text;
  assert.equal(NEW_PAYMENT.test(text), false, 'no way to a second payment');
  assert.equal(/No account was made/.test(text), false);
});
