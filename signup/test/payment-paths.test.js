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
// One more path, the same look's finding, was a fault and not a gap: a bank payment given
// up after two weeks arrives after the client has opened a new page. The last ten tests
// play it and what can stand in the way of its mend (see their comment).
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js). Every person and address is made up (.example).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, sessionIdFrom, MIRA, JONAS } from './helpers.js';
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
  // Both pages are paid at Stripe before either payment is told of. The account that the
  // first payment makes closes the other pages of its address, but this one is paid already.
  standIn.state.hold = true;
  await b.post(first.location, { pays_by: 'card' });
  await b.post(second.location, { pays_by: 'card' });
  await standIn.deliverHeld();
  standIn.state.hold = false;
  const mine = await world.one('SELECT id, stripe_customer_id AS customer FROM accounts');
  assert.equal(mine.customer, standIn.view.session(sessionIdFrom(first.location)).customer, 'the first payment made the account');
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

// ---- a given-up bank payment that arrives after a new page was opened -------------------------------------
// A bank payment given up after two weeks, a new page opened by the client, and then the
// old payment's money arrives: an account is made. Until the mend, the new page stayed
// open at Stripe, and its back page still offered "Back to the payment page": paying it
// would have been a second payment. Now the account closes every other open page of its
// address, and the back page and its button answer that a payment has arrived. The tests
// after the first play what can stand in the way: Stripe cannot close the page at once,
// and the client may pay it before the timer does; the page is already paid at Stripe,
// by card or by bank; the page is being opened, or led back to, at that very moment; the
// late payment came from another address than the one typed; the call that made the
// account was cut off before it closed the page.

const ARRIVED = /<h1>A payment for this address has arrived<\/h1>/;

// The client's second sign-up, opened after the bank payment was given up. Returns its
// id and its page.
async function newPageAfterGivenUp(b) {
  const late = await givenUp(b);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = await world.one("SELECT id, stripe_session_id AS page FROM signups WHERE state = 'open'");
  assert.equal(open.page, sessionIdFrom(fresh.location));
  return { late, open, fresh };
}

test('a given-up bank payment that arrives after the client opened a new page: the new page is closed, and its back page offers no payment', async () => {
  const b = world.browser();
  const { late, open, fresh } = await newPageAfterGivenUp(b);
  // The old payment's money arrives.
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);

  assert.deepEqual(openPages().map((s) => s.id), [], 'no page of this address is left open at Stripe');
  const text = (await b.get(`/sign-up/back?signup=${open.id}`)).text;
  assert.equal(NEW_PAYMENT.test(text), false, 'no way to a second payment');
  assert.equal(/No account was made/.test(text), false);
  assert.match(text, ARRIVED);
  assert.match(text, /The payment page you came from was closed without a payment/);
  // The button of a back page shown before the money came leads to no payment either:
  // the page is closed, so it leads to the sign-up form, and the form of an address with
  // an account opens no page. The page itself takes no payment.
  const pagesBefore = standIn.sessions.size;
  const resumed = await b.post('/sign-up/resume', { signup: open.id });
  assert.equal(resumed.status, 303);
  assert.match(resumed.location, /^\/sign-up\?tier=firm&/);
  const again = await b.signUp({ tier: 'firm' });
  assert.equal(again.status, 200);
  assert.match(again.text, /Check your mail/);
  assert.equal(standIn.sessions.size, pagesBefore, 'no new page was opened');
  assert.equal((await b.post(fresh.location, { pays_by: 'card' })).status, 410);
  // Two mails: the welcome, and the sign-in link that the form sent in place of a page.
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 2, attention: 1 });
  assert.deepEqual((await notes()).map((n) => n.kind), ['payment_never_arrived']);
});

test('the late payment arrives while Stripe cannot close the new page: its back page and its button offer no payment meanwhile, and the timer closes it', async () => {
  const b = world.browser();
  const { late, open, fresh } = await newPageAfterGivenUp(b);
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);
  assert.deepEqual(openPages().map((s) => s.id), [open.page], 'still open at Stripe');
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page FROM pages_to_close'), [{ page: open.page }]);

  const text = (await b.get(`/sign-up/back?signup=${open.id}`)).text;
  assert.match(text, ARRIVED);
  assert.match(text, /please do not pay on it/);
  assert.equal(/was closed/.test(text), false, 'the page is not said to be closed before Stripe has closed it');
  assert.equal(NEW_PAYMENT.test(text), false, 'no way to a second payment');
  const resumed = await b.post('/sign-up/resume', { signup: open.id });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.location, null, 'not sent to Stripe');
  assert.match(resumed.text, ARRIVED);

  await world.tick();
  assert.deepEqual(openPages(), []);
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
  assert.match((await b.get(`/sign-up/back?signup=${open.id}`)).text, /The payment page you came from was closed without a payment/);
});

test('the late payment arrives while Stripe cannot close the new page, and the client pays that page before the timer closes it: one account, and a person is told of the second payment', async () => {
  const b = world.browser();
  const { late, open, fresh } = await newPageAfterGivenUp(b);
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  await standIn.settleBank(late.sessionId, true);
  assert.deepEqual(openPages().map((s) => s.id), [open.page], 'still open at Stripe');
  // The client still has the page open in another tab, and pays on it.
  const paid = await b.post(fresh.location, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 2 });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['payment_never_arrived', late.sessionId], ['second_payment', open.page]]);
  assert.match((await b.get(paid.location)).text, /You already have an account/);
  // The timer finds the written-down page paid, and lets the row go.
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
  assert.equal((await world.counts()).accounts, 1);
});

test('the new page is already paid at Stripe, by card, when the late payment arrives: Stripe will not close it, and it is settled as a second payment, with one account', async () => {
  const b = world.browser();
  const { late, open, fresh } = await newPageAfterGivenUp(b);
  // The client pays the new page; Stripe has not told us yet when the old money arrives.
  standIn.state.hold = true;
  const paid = await b.post(fresh.location, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  await standIn.settleBank(late.sessionId, true);
  await standIn.deliverHeld((events) => events.filter((e) => e.data.object.id === late.sessionId));
  assert.equal((await world.one('SELECT stripe_session_id AS page FROM accounts')).page, late.sessionId);
  assert.ok(door.seen.some((c) => c.method === 'POST' && c.url === `/v1/checkout/sessions/${open.page}/expire`), 'its closing was asked for');
  assert.equal(standIn.sessions.get(open.page).status, 'complete', 'and refused: the page stays paid');
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page FROM pages_to_close'), [{ page: open.page }]);

  await standIn.deliverHeld();
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 2 });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['payment_never_arrived', late.sessionId], ['second_payment', open.page]]);
  assert.match((await b.get(paid.location)).text, /You already have an account/);
  // The timer finds the page paid, and lets the row go.
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
  assert.equal((await world.counts()).accounts, 1);
});

test('the new page is completed at Stripe with a bank payment of its own when the late payment arrives: the timer lets the row go, and that money, when it comes, is a second payment', async () => {
  const b = world.browser();
  const { late, open, fresh } = await newPageAfterGivenUp(b);
  assert.equal((await b.post(fresh.location, { pays_by: 'bank' })).status, 303);
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.one('SELECT stripe_session_id AS page FROM accounts')).page, late.sessionId);
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page FROM pages_to_close'), [{ page: open.page }]);
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), [], 'completed, so there is nothing to close');

  await standIn.settleBank(open.page, true);
  assert.equal((await world.counts()).accounts, 1);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['payment_never_arrived', late.sessionId], ['second_payment', open.page]]);
});

test('the late payment arrives while the client\'s new page is being opened: that page is closed too, and the client is sent to the mail, not to Stripe', async () => {
  const b = world.browser();
  const late = await givenUp(b);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  // Stripe has made the new page; its answer is held back while the old money arrives.
  door.rule({ name: 'opening', method: 'POST', path: /^\/v1\/checkout\/sessions$/, hold: true });
  const going = b.signUp({ tier: 'firm' });
  const held = await door.waitHeld('opening');
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);
  assert.equal(openPages().length, 1, 'the page being opened was not yet recorded: the payment could not see it');
  door.release(held);
  const answer = await going;
  assert.equal(answer.status, 200);
  assert.match(answer.text, /Check your mail/);
  assert.deepEqual(openPages(), [], 'the request closed the page it had just recorded');
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);
});

// A bank payment for a sign-up typed with MIRA's address, paid on Stripe's page from
// JONAS's (as if the page had let the client change it), and given up after two weeks.
async function givenUpPaidFromAnother(b) {
  standIn.state.hold = true;
  const started = await b.signUp({ email: MIRA });
  const latePage = sessionIdFrom(started.location);
  standIn.sessions.get(latePage).customer_email = null;
  assert.equal((await b.post(started.location, { email: JONAS, pays_by: 'bank' })).status, 303);
  standIn.sessions.get(latePage).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  standIn.state.hold = false;
  await standIn.deliverHeld();
  assert.equal((await world.one('SELECT state FROM signups WHERE stripe_session_id = ?', latePage)).state, 'failed');
  return latePage;
}

test('the late payment was made from another address than the one typed on its sign-up: the new page of the typed address is closed too, and its form opens no other', async () => {
  const b = world.browser();
  const latePage = await givenUpPaidFromAnother(b);
  const fresh = await b.signUp({ email: MIRA, tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = await world.one("SELECT id FROM signups WHERE state = 'open'");

  await standIn.settleBank(latePage, true);
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: JONAS }]);
  assert.deepEqual(openPages(MIRA), [], 'the page of the address typed on the paid sign-up is closed');
  const text = (await b.get(`/sign-up/back?signup=${open.id}`)).text;
  assert.match(text, ARRIVED);
  assert.equal(NEW_PAYMENT.test(text), false, 'no way to a second payment');
  // Nor does the sign-up form open a page for the typed address, which would make a
  // second account when paid: the back page has just told it that it need not pay again.
  const pagesBefore = standIn.sessions.size;
  const again = await b.signUp({ email: MIRA, tier: 'firm' });
  assert.equal(again.status, 200);
  assert.match(again.text, /Check your mail/);
  assert.equal(standIn.sessions.size, pagesBefore, 'no new page was opened');
});

test('the late payment from another address arrives while a page of the typed address is being opened: that page is closed too', async () => {
  const b = world.browser();
  const latePage = await givenUpPaidFromAnother(b);
  door.rule({ name: 'opening', method: 'POST', path: /^\/v1\/checkout\/sessions$/, hold: true });
  const going = b.signUp({ email: MIRA, tier: 'firm' });
  const held = await door.waitHeld('opening');
  await standIn.settleBank(latePage, true);
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: JONAS }]);
  door.release(held);
  const answer = await going;
  assert.equal(answer.status, 200);
  assert.match(answer.text, /Check your mail/);
  assert.deepEqual(openPages(MIRA), []);
});

test('the late payment arrives while the client is sent back to the open page of the same plan, and Stripe cannot close that page: the client is not sent to it', async () => {
  const b = world.browser();
  const { late, open } = await newPageAfterGivenUp(b);
  // The form is sent again with the same plan: that leads back to the open page, after
  // Stripe is asked about it. The answer is held back while the old money arrives, and
  // the closing that the money asks for fails.
  door.rule({ name: 'reading', method: 'GET', path: new RegExp(`^/v1/checkout/sessions/${open.page}$`), hold: true });
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  const going = b.signUp({ tier: 'firm' });
  const held = await door.waitHeld('reading');
  await standIn.settleBank(late.sessionId, true);
  assert.equal((await world.all('SELECT id FROM accounts')).length, 1);
  assert.deepEqual(openPages().map((s) => s.id), [open.page], 'still open at Stripe');
  door.release(held);
  const answer = await going;
  assert.equal(answer.status, 200, `sent to ${answer.location}`);
  assert.match(answer.text, /Check your mail/);
});

test('an open page beside an account whose payment was cut off before it could close it: the timer closes it', async () => {
  const b = world.browser();
  const { late, open } = await newPageAfterGivenUp(b);
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  await standIn.settleBank(late.sessionId, true);
  // As if the call that made the account had stopped before it closed the page or wrote
  // it down: no row is left to close it by.
  await world.run('DELETE FROM pages_to_close');
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600 WHERE id = ?', open.id);
  assert.deepEqual(openPages().map((s) => s.id), [open.page]);
  await world.tick();
  assert.deepEqual(openPages(), [], 'the timer closed it');
  assert.equal((await world.counts()).accounts, 1);
});
