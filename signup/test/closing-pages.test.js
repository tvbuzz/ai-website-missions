// What a payment closes, and what it must leave alone. A third look at the late-payment
// mend found three gaps, each shown here by a test that fails when its line is broken:
//
//   a payment closes the pages of its own client only        a late payment closes the pages of its own client only ...
//                                                             a payment closes the other page of its own sign-up only ...
//   the same payment settled again closes what the first     the paying call was cut off before it closed ... (three tests)
//   call could not (it used to wait for the timer)
//   a client is known by the address typed on a sign-up      paid from another address: the new page of the typed address ...
//   too, so a page paid from another address makes no        paid from another address, the other way round ...
//   second account
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js). Every person and address is made up (.example).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, sessionIdFrom, MIRA, JONAS } from './helpers.js';
import { startWorldBehindDoor } from './door.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const INES = 'ines.duarte@quayside-partners.example';
const notes = () => world.all('SELECT kind, ref FROM attention ORDER BY id');
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const closingsSince = (from) => door.seen.slice(from).filter((c) => c.method === 'POST' && /\/expire$/.test(c.url)).map((c) => c.url.split('/')[4]);
const CREATE = /^\/v1\/checkout\/sessions$/;

// A bank payment completed on Stripe's page whose money has not come in two weeks: the
// timer gives it up. Then the client opens a new page. Stripe's events are delivered.
async function newPageAfterGivenUp(b) {
  standIn.state.hold = true;
  const late = await signUpAndPay(world, { browser: b, paysBy: 'bank' });
  standIn.sessions.get(late.sessionId).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups WHERE stripe_session_id = ?', late.sessionId)).state, 'failed');
  standIn.state.hold = false;
  await standIn.deliverHeld();
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  return { late, page: sessionIdFrom(fresh.location), payUrl: fresh.location };
}

// Other clients, each with a page of their own still open.
async function othersWithOpenPages() {
  const pages = [];
  for (const email of [JONAS, INES]) {
    const theirs = await world.browser().signUp({ email, tier: 'team' });
    assert.equal(theirs.status, 303);
    pages.push({ email, page: sessionIdFrom(theirs.location), payUrl: theirs.location });
  }
  return pages;
}

async function stillOpen(others) {
  for (const { email, page } of others) {
    assert.equal(standIn.sessions.get(page).status, 'open', `${email}'s page is still open at Stripe`);
    assert.equal((await world.one('SELECT state FROM signups WHERE stripe_session_id = ?', page)).state, 'open', 'and here');
    assert.equal(await world.one('SELECT 1 AS yes FROM pages_to_close WHERE stripe_session_id = ?', page), null, 'and it is not written down to be closed');
  }
}

// The notice that the late money arrived, sent again by Stripe: as after a delivery whose
// call was cut off. Its claim is left "working", and is taken over after a minute.
async function sendNoticeAgain(sessionId) {
  const notice = standIn.state.events.find((e) => e.type === 'checkout.session.async_payment_succeeded' && e.data.object.id === sessionId);
  await world.run("UPDATE stripe_events SET state = 'working', claimed_at = claimed_at - 120, finished_at = NULL WHERE id = ?", notice.id);
  const again = await standIn.deliver(notice);
  assert.equal(again.status, 200, again.text);
}

// ---- a payment closes the pages of its own client only -----------------------------------------

test('a late payment closes the pages of its own client only: other clients\' open pages are left open, by the payment and by the timer, and can still be paid', async () => {
  const b = world.browser();
  const { late, page } = await newPageAfterGivenUp(b);
  const others = await othersWithOpenPages();
  const from = door.seen.length;
  await standIn.settleBank(late.sessionId, true);
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: MIRA }]);
  assert.deepEqual(closingsSince(from), [page], 'Stripe was asked to close the paying client\'s own page, and no other');
  assert.deepEqual(openPages(), []);
  await stillOpen(others);

  // The timer closes an open page beside a payment for its address: not these.
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  await stillOpen(others);

  // And they are paid as usual: an account each, nothing for a person.
  for (const { email, payUrl } of others) assert.equal((await world.browser().post(payUrl, { pays_by: 'card' })).status, 303, email);
  assert.deepEqual(await world.all('SELECT email FROM accounts ORDER BY email'), [INES, JONAS, MIRA].map((email) => ({ email })));
  assert.deepEqual((await notes()).map((n) => n.kind), ['payment_never_arrived']);
});

test('the late payment settled again (the page the client lands on) leaves other clients\' open pages alone too', async () => {
  const b = world.browser();
  const { late } = await newPageAfterGivenUp(b);
  const others = await othersWithOpenPages();
  await standIn.settleBank(late.sessionId, true);
  const from = door.seen.length;
  assert.equal((await b.get(`/sign-up/done?session=${late.sessionId}`)).status, 200);
  await sendNoticeAgain(late.sessionId);
  assert.deepEqual(closingsSince(from), [], 'nothing was left open of this client, and nothing else is asked to close');
  await stillOpen(others);
});

// Two requests for one sign-up: the first stalls at Stripe and is taken over, and comes
// back to close its own page just as Stripe fails. So the sign-up holds one page, and the
// page of the request that lost its turn stays open for now.
async function loserCannotClose() {
  const a = world.browser(); const b = world.browser();
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });
  const held = await door.waitHeld('A-create');
  const pageA = JSON.parse(held.text).id;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 120');
  const rB = await b.signUp({ tier: 'team' });
  assert.equal(rB.status, 303);
  door.rule({ name: 'expire-fails', method: 'POST', path: /\/expire$/, fail: 503, always: true });
  door.release(held);
  assert.equal((await pendingA).status, 409);
  return { pageA, pageB: sessionIdFrom(rB.location) };
}

test('a payment closes the other page of its own sign-up only: another client\'s open page is left alone', async () => {
  const others = await othersWithOpenPages();
  const { pageA, pageB } = await loserCannotClose();
  door.reset();
  const from = door.seen.length;
  await standIn.pay(pageA);
  assert.equal((await world.one('SELECT stripe_session_id AS page FROM accounts')).page, pageA);
  assert.deepEqual(closingsSince(from), [pageB]);
  assert.deepEqual(openPages(), []);
  await stillOpen(others);
});

// ---- the same payment settled again closes what the first call could not -----------------------

test('the paying call was cut off before it closed the client\'s new page: the notice sent again closes it, without waiting for the timer', async () => {
  const b = world.browser();
  const { late, page } = await newPageAfterGivenUp(b);
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  await standIn.settleBank(late.sessionId, true);
  // As if the call had stopped before it closed the page or wrote it down.
  await world.run('DELETE FROM pages_to_close');
  door.reset();
  assert.deepEqual(openPages().map((s) => s.id), [page]);

  await sendNoticeAgain(late.sessionId);
  assert.deepEqual(openPages(), [], 'closed by the notice sent again; the timer has not run');
  assert.equal(standIn.sessions.get(page).status, 'expired');
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 1 });
});

test('the paying call was cut off before it closed the client\'s new page: the page the client lands on closes it too', async () => {
  const b = world.browser();
  const { late, page } = await newPageAfterGivenUp(b);
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 500 });
  await standIn.settleBank(late.sessionId, true);
  await world.run('DELETE FROM pages_to_close');
  door.reset();
  assert.equal((await b.get(`/sign-up/done?session=${late.sessionId}`)).status, 200);
  assert.deepEqual(openPages(), []);
  assert.equal(standIn.sessions.get(page).status, 'expired');
});

test('the paying call was cut off before it closed the other page of its own sign-up: the notice sent again closes it, and a later one asks Stripe to close nothing', async () => {
  const { pageA, pageB } = await loserCannotClose();
  // Stripe still fails as pageA is paid: the sign-up's own page cannot be closed, and the
  // call stops before it is written down. The sign-up is marked paid by now, so the
  // timer, which looks only at open sign-ups, would not see it either.
  standIn.state.hold = true;
  await standIn.pay(pageA);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  await world.run('DELETE FROM pages_to_close');
  door.reset();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'paid');
  assert.equal(standIn.sessions.get(pageB).status, 'open');

  const notice = standIn.state.events.find((e) => e.type === 'checkout.session.completed' && e.data.object.id === pageA);
  const resend = async () => {
    await world.run("UPDATE stripe_events SET state = 'working', claimed_at = claimed_at - 120, finished_at = NULL WHERE id = ?", notice.id);
    assert.equal((await standIn.deliver(notice)).status, 200);
  };
  await resend();
  assert.equal(standIn.sessions.get(pageB).status, 'expired', 'closed by the notice sent again');
  // Sent once more: the page is read, found closed, and Stripe is asked to close nothing.
  const from = door.seen.length;
  await resend();
  assert.deepEqual(closingsSince(from), []);
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
});

test('the same payment settled again while Stripe cannot be read or close the other page of its sign-up: the page is written down, and the timer closes it', async () => {
  const { pageA, pageB } = await loserCannotClose();
  standIn.state.hold = true;
  await standIn.pay(pageA);
  standIn.state.hold = false;
  await standIn.deliverHeld();
  await world.run('DELETE FROM pages_to_close');
  door.reset();
  // Stripe answers the reading of the paid page, then fails for the other one.
  door.rule({ name: 'no-reading', method: 'GET', path: new RegExp(`^/v1/checkout/sessions/${pageB}$`), fail: 503, always: true });
  door.rule({ name: 'no-closing', method: 'POST', path: /\/expire$/, fail: 503, always: true });
  assert.equal((await world.browser().get(`/sign-up/done?session=${pageA}`)).status, 200);
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), [{ stripe_session_id: pageB }]);
  door.reset();
  await world.tick();
  assert.equal(standIn.sessions.get(pageB).status, 'expired');
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
});

// ---- a page paid from another address than the one typed ---------------------------------------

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

test('paid from another address: the new page of the typed address is paid by card before the late money arrives; that money makes no second account, and a person is told', async () => {
  const b = world.browser();
  const latePage = await givenUpPaidFromAnother(b);
  const fresh = await b.signUp({ email: MIRA, tier: 'firm' });
  assert.equal(fresh.status, 303);
  assert.equal((await b.post(fresh.location, { pays_by: 'card' })).status, 303);
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: MIRA }]);

  await standIn.settleBank(latePage, true);
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: MIRA }], 'no second account');
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 2 });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['payment_never_arrived', latePage], ['second_payment', latePage]]);
  const note = await world.one("SELECT detail FROM attention WHERE kind = 'second_payment'");
  const account = await world.one('SELECT id FROM accounts');
  assert.equal(JSON.parse(note.detail).account, account.id, 'the note names the account of the typed address');
});

test('paid from another address, the other way round: the late money made the account, and a page of the typed address already paid at Stripe makes no second one', async () => {
  const b = world.browser();
  const latePage = await givenUpPaidFromAnother(b);
  // The client opens a page with the typed address and pays it; Stripe's notice of it is
  // held while the late money arrives, and Stripe will not close a paid page.
  const fresh = await b.signUp({ email: MIRA, tier: 'firm' });
  assert.equal(fresh.status, 303);
  const page = sessionIdFrom(fresh.location);
  standIn.state.hold = true;
  assert.equal((await b.post(fresh.location, { pays_by: 'card' })).status, 303);
  await standIn.settleBank(latePage, true);
  await standIn.deliverHeld((events) => events.filter((e) => e.data.object.id === latePage));
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: JONAS }]);

  await standIn.deliverHeld();
  assert.deepEqual(await world.all('SELECT email FROM accounts'), [{ email: JONAS }], 'no second account');
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['payment_never_arrived', latePage], ['second_payment', page]]);
});

test('two clients who share nothing are still two clients: a typed address matches only the sign-up it was typed on', async () => {
  await signUpAndPay(world, { email: MIRA });
  await signUpAndPay(world, { email: JONAS });
  assert.deepEqual(await world.all('SELECT email FROM accounts ORDER BY email'), [{ email: JONAS }, { email: MIRA }]);
  assert.deepEqual(await notes(), []);
});
