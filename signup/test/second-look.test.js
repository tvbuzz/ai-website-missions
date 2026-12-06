// What a second look at the mends found: eleven small faults in code and wording, and
// one unkind answer to a client's second tab. None moved money wrongly or made a wrong
// account. Each has a test here, or in the file its line belongs to, that fails when its
// mend is taken out:
//
//    1  an address whose domain is a number                       here
//    2  a closed "fee could not be started" note, Stripe refusing on   here
//    3  that note, when the fee starts another way                here, and probes.test.js (five at once)
//    4  the form limit before a sign-in link; IPv6 blocks         here
//    5  "Back, without paying" for an older sign-up, a bank payment    here
//    6  a dispute's opening notice after its closing              here
//    7  a refund notice before the account exists                 here
//    8  a card that fails at go-live is no refusal                here (what the module does), README (the words)
//    9  the database's first file, and a file for what came after  here
//   10  two test titles                                           probes.test.js, gaps.test.js
//   11  the tools for one's own machine                           here, and setup.test.js
//   and two late tabs that both change the plan                   here, and races.test.js (three takers)
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js). Every person and address is made up (.example,
// and the network ranges kept for examples).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startWorld, signUpAndPay, sessionIdFrom, linkMailedTo, hiddenFields, migrationFiles, migrationStatements, MIRA, JONAS } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { handle, wentLive, needsAPerson, dealtWith } from '../src/app.js';
import { checkSettings } from '../src/settings.js';
import { cleanEmail, visitorOf } from '../src/util.js';
import raw from '../settings.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const account = () => world.one('SELECT * FROM accounts');
const notes = () => world.all('SELECT id, kind, ref, detail, told_at, closed_at FROM attention ORDER BY id');
const invoicesOf = (sub) => [...standIn.invoices.values()].filter((inv) => inv.subscription === sub);
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const createCalls = () => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
const feeCalls = (sub) => door.seen.filter((c) => c.method === 'POST' && c.url === `/v1/subscriptions/${sub}`);
const closings = () => door.seen.filter((c) => c.method === 'POST' && c.url.endsWith('/expire'));
const waiting = () => world.all('SELECT object_id, type, customer FROM money_back_waiting ORDER BY object_id');
const feeCall = (sub) => new RegExp(`^/v1/subscriptions/${sub}$`);

// A client who has paid and is signed in.
async function client(options = {}) {
  const { browser: b, sessionId } = await signUpAndPay(world, options);
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, options.email || MIRA)).secret });
  const a = await account();
  const site = await world.one('SELECT id FROM sites');
  return { b, sessionId, sub: a.stripe_subscription_id, customer: a.stripe_customer_id, id: a.id, site: site.id };
}

// The Worker's own settings, for running its code in this process on the same database.
const envHere = (more = {}) => ({
  DB: world.db, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: world.stripeOrigin, STRIPE_PAGES_ORIGIN: world.stripeOrigin,
  STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: world.webhookSecret, MAILER: 'stand-in', PUBLIC_ORIGIN: world.origin, ...more,
});

// The count of forms starts anew when a stretch of time ends, by the clock. A test that
// counts must not straddle that moment: within a few seconds of it, it waits.
async function clearOfTheTurn(seconds) {
  const left = seconds - (Date.now() / 1000) % seconds;
  if (left < 6) await sleep((left + 0.5) * 1000);
}

// ---- 1: an address whose domain is a number ---------------------------------------------------------

test('an address whose domain is a number is refused, however the number is written, and is never rewritten into a network address', async () => {
  // Each of the first four was taken, and kept as 0.0.0.1 or 127.0.0.1, before the mend.
  for (const bad of ['a@1', 'a@2130706433', 'a@0x7f', 'a@１２７.0.0.1', 'a@0x7f.1', 'a@127.0.0.1', 'a@1.2', 'a@①', 'a@northgate.123', 'a@bücher.42']) {
    assert.equal(cleanEmail(bad), null, bad);
  }
  // A number in a name is no number for a name.
  for (const good of ['a@4winds.example', 'a@123.example', 'a@1.example']) assert.equal(cleanEmail(good), good);

  // And in the Worker's own runtime, where the converter is another one: both forms refuse.
  const b = world.browser();
  for (const bad of ['a@1', 'a@2130706433', 'a@0x7f']) {
    const signUp = await b.signUp({ email: bad });
    assert.equal(signUp.status, 422, bad);
    assert.match(signUp.text, /Please give an email address we can write to/);
    assert.equal((await b.post('/sign-in', { email: bad })).status, 422, bad);
  }
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signups')).n, 0);
  assert.equal(createCalls().length, 0, 'Stripe was asked for nothing');
});

// ---- 2: a note that a person closed, while Stripe goes on refusing --------------------------------------

test('a "fee could not be started" note that a person closes is written again when Stripe refuses once more: still one note, open, and to be mailed anew', async () => {
  const { b, sub, site, id } = await client();
  door.rule({ name: 'refused', method: 'POST', path: feeCall(sub), fail: 403, type: 'invalid_request_error', code: 'first_reason', always: true });
  await b.post('/dev/site-live');
  const [first] = await needsAPerson(envHere());
  assert.deepEqual([first.kind, first.ref], ['fee_not_started', site]);
  // The person who looks was mailed about it.
  await world.run('UPDATE attention SET told_at = ?, created_at = created_at - 3600 WHERE id = ?', now(), first.id);

  // While the note is open, a further refusal changes nothing about it.
  await world.tick();
  const [open] = await notes();
  assert.ok(open.told_at, 'not marked for a second mail while it is open');
  assert.equal(JSON.parse(open.detail).code, 'first_reason');

  // A person closes it. The reason has not gone: Stripe refuses again, for another reason.
  assert.equal(await dealtWith(envHere(), first.id), true);
  assert.deepEqual(await needsAPerson(envHere()), []);
  door.reset();
  door.rule({ name: 'refused-again', method: 'POST', path: feeCall(sub), fail: 400, type: 'invalid_request_error', code: 'second_reason', always: true });
  await world.tick();

  const again = await needsAPerson(envHere());
  assert.equal(again.length, 1, 'the note is open again');
  assert.equal(again[0].id, first.id, 'the same note, not a second one');
  assert.equal(again[0].told_at, null, 'and it is mailed like a new one');
  assert.ok(again[0].created_at > first.created_at - 3600, 'counted from this refusal, not from the first');
  assert.deepEqual(JSON.parse(again[0].detail), { account: id, status: 400, code: 'second_reason' }, 'with what Stripe said this time');
  assert.equal((await world.counts()).attention, 1);
  assert.equal(invoicesOf(sub).length, 1, 'and no fee was started');
});

// ---- 3: the fee starts another way -------------------------------------------------------------------

test('the fee starts by itself after a refusal was noted (the days for changes ran out): Stripe\'s notice closes the note', async () => {
  const { b, sub } = await client();
  door.rule({ name: 'refused', method: 'POST', path: feeCall(sub), fail: 403, type: 'invalid_request_error' });
  await b.post('/dev/site-live');
  assert.equal((await needsAPerson(envHere())).length, 1);
  // No go-live call follows: the plan's days are over, Stripe starts the fee and says so.
  await standIn.renew(sub);
  assert.equal((await account()).subscription_status, 'active');
  assert.deepEqual(await needsAPerson(envHere()), [], 'nobody is asked to look at a fee that runs');
  assert.ok((await notes())[0].closed_at);
  assert.equal(feeCalls(sub).length, 1, 'the one refused call; the note was not closed by a later call of ours');
});

test('the fee starts between our question and our call, and every notice is lost: Stripe\'s refusal of the late call leaves no open note, and is answered "the fee runs"', async () => {
  const { sub, site } = await client();
  standIn.state.hold = true;
  // This process plays the Worker, and its line to Stripe lets the days run out at the
  // one moment that matters: after Stripe said "in a trial", before it is asked to end it.
  let ranOut = false;
  const line = async (url, init) => {
    if (!ranOut && init.method === 'POST' && String(url).endsWith(`/v1/subscriptions/${sub}`)) { ranOut = true; await standIn.renew(sub); }
    return fetch(url, init);
  };
  const answer = await wentLive(envHere(), site, { fetch: line, log() {} });
  assert.equal(ranOut, true);
  assert.deepEqual(answer, { result: 'fee_already_running', status: 'active' });
  assert.deepEqual(await needsAPerson(envHere()), [], 'no note is left open for a fee that did start');
  assert.equal((await account()).subscription_status, 'active');
  assert.equal(invoicesOf(sub).length, 2, 'the setup fee and one monthly fee');
  // And the timer has nothing left to try.
  await world.tick();
  assert.equal(invoicesOf(sub).length, 2);
  assert.deepEqual(await needsAPerson(envHere()), []);
});

// ---- 4: how often a form may be sent -------------------------------------------------------------------

test('behind a busy shared address, a client can still use the sign-in link they were mailed, and sign out; the forms that set something off stay held back', { timeout: 60000 }, async () => {
  await clearOfTheTurn(600);
  const office = '198.51.100.23';
  await signUpAndPay(world, { browser: world.browser({ address: office }) });
  // Colleagues at the same address send forms until the address is held back.
  const colleague = world.browser({ address: office });
  let sent = 1;                                           // the sign-up form above
  let last;
  do { last = await colleague.post('/sign-in', { email: `nobody${sent}@elsewhere.example` }); sent += 1; } while (last.status === 200 && sent < 40);
  assert.equal(last.status, 429);
  assert.equal(sent, 21, 'the twenty-first form is the first to wait');
  const counted = async () => (await world.one('SELECT MAX(n) AS n FROM form_sends')).n;
  assert.equal(await counted(), 21);

  // The client's link was mailed before that, and lives a quarter of an hour.
  const mine = world.browser({ address: office });
  const used = await mine.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  assert.equal(used.status, 303, 'the link is taken');
  assert.equal(used.location, '/account');
  assert.match((await mine.get('/account')).text, /Signed in as/);
  const out = await mine.post('/sign-out');
  assert.equal(out.status, 303);
  assert.equal((await mine.get('/account')).status, 303, 'signed out');
  assert.equal(await counted(), 21, 'neither was counted as a form');

  // What a stranger's form can set off is still held back: a mail, a payment page.
  await world.run('DELETE FROM outbox');
  assert.equal((await mine.post('/sign-in', { email: MIRA })).status, 429);
  assert.equal((await mine.signUp({ email: JONAS })).status, 429);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM outbox')).n, 0);
  assert.equal(createCalls().length, 1, 'only the client\'s own page was ever asked of Stripe');
});

test('a sender who takes a new address inside one IPv6 block for every form is one visitor; another block, and an IPv4 address in IPv6 dress, are others', async () => {
  assert.equal(visitorOf('2001:db8:5:7::1'), '2001:db8:5:7::/64');
  assert.equal(visitorOf('2001:DB8:5:7:ffff:1:2:3'), '2001:db8:5:7::/64');
  assert.equal(visitorOf('2001:db8:5:8::1'), '2001:db8:5:8::/64');
  assert.equal(visitorOf('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(visitorOf('203.0.113.9'), '203.0.113.9');
  assert.equal(visitorOf(''), 'no-address');
  assert.equal(visitorOf(null), 'no-address');
  assert.equal(visitorOf('no address at all:x'), 'no address at all:x', 'what is no address is counted as it was written');

  const changed = structuredClone(raw);
  changed.forms = { sends_at_most: 2, within_minutes: 1 };
  const send = (address) => handle(new Request(`${world.origin}/sign-in`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin, 'cf-connecting-ip': address }, body: 'email=nobody%40elsewhere.example' }), envHere(), { settings: checkSettings(changed), log() {} });
  await clearOfTheTurn(60);
  const statuses = [];
  for (const address of ['2001:db8:5:7::1', '2001:db8:5:7:aaaa::2', '2001:DB8:5:7:1:2:3:4']) statuses.push((await send(address)).status);
  assert.deepEqual(statuses, [200, 200, 429], 'three addresses of one block: the third form waits');
  assert.equal((await send('2001:db8:5:8::1')).status, 200, 'the block beside it is another visitor');
  assert.equal((await send('::ffff:198.51.100.61')).status, 200);
  assert.equal((await send('198.51.100.61')).status, 200);
  assert.equal((await send('198.51.100.61')).status, 429, 'and is the same visitor as its plain IPv4 address');
  for (const row of await world.all('SELECT who FROM form_sends')) assert.match(row.who, /^[0-9a-f]{32}$/);
});

// ---- 5: the page behind "Back, without paying" -------------------------------------------------------

const NO_MONEY = /Nothing was charged|no money has moved/;

test('"Back, without paying" for an older sign-up, after the same client paid on a newer one: it says a payment has arrived, and not that no money moved', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  const oldId = (await world.one('SELECT id FROM signups')).id;
  const second = await b.signUp({ tier: 'firm' });        // another plan: the first page is closed
  assert.equal(standIn.sessions.get(sessionIdFrom(first.location)).status, 'expired');
  await b.post(second.location, { pays_by: 'card' });
  assert.deepEqual((await world.all('SELECT state FROM signups ORDER BY created_at, state')).map((r) => r.state).sort(), ['expired', 'paid']);

  const old = await b.get(`/sign-up/back?signup=${oldId}`);
  assert.equal(old.status, 200);
  assert.match(old.text, /<h1>A payment for this address has arrived<\/h1>/);
  assert.match(old.text, /You do not need to pay again/);
  assert.equal(NO_MONEY.test(old.text), false, 'money has moved');
  assert.equal(/Start again|Back to the payment page/.test(old.text), false, 'and nobody is invited to pay a second time');
});

test('"Back, without paying" for an older sign-up while a newer one is open: it answers for the newer one, whose page it leads back to', async () => {
  const b = world.browser();
  await b.signUp({ tier: 'team' });
  const oldId = (await world.one('SELECT id FROM signups')).id;
  const second = await b.signUp({ tier: 'firm' });
  const newId = (await world.one("SELECT id FROM signups WHERE state = 'open'")).id;
  assert.notEqual(newId, oldId);

  // Nothing is paid: "nothing was charged" is true, and is said after asking Stripe about the newer page.
  const unpaid = await b.get(`/sign-up/back?signup=${oldId}`);
  assert.match(unpaid.text, /<h1>Nothing was charged<\/h1>/);
  assert.match(unpaid.text, /Back to the payment page/);
  const resume = hiddenFields(unpaid.text, '/sign-up/resume');
  assert.equal(resume.signup, newId, 'the way back is to the page that is open, at the plan chosen last');
  assert.equal((await b.post('/sign-up/resume', resume)).location, second.location);

  // A bank payment is made on the newer page, and is on its way.
  await b.post(second.location, { pays_by: 'bank' });
  const onItsWay = await b.get(`/sign-up/back?signup=${oldId}`);
  assert.equal(onItsWay.status, 303);
  assert.equal(onItsWay.location, `/sign-up/done?session=${sessionIdFrom(second.location)}`);
  const shown = await b.get(onItsWay.location);
  assert.match(shown.text, /We are waiting for your payment/);
  assert.equal(NO_MONEY.test(shown.text), false);
});

test('"Back, without paying" after a bank payment that bounced, or was given up after two weeks: not "you left before paying", and not "no money has moved"', async () => {
  // Bounced.
  const b = world.browser();
  const { sessionId } = await signUpAndPay(world, { browser: b, paysBy: 'bank' });
  const id = (await world.one('SELECT id FROM signups')).id;
  await standIn.settleBank(sessionId, false);
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');
  const bounced = await b.get(`/sign-up/back?signup=${id}`);
  assert.equal(bounced.status, 200);
  assert.match(bounced.text, /<h1>This payment has not arrived<\/h1>/);
  assert.match(bounced.text, /completed with a bank payment/);
  assert.equal(/You left the payment page before paying/.test(bounced.text), false);
  assert.equal(NO_MONEY.test(bounced.text), false);
  assert.match(bounced.text, /Start again/);

  // Given up after two weeks, with no word from the bank: the money may still come.
  await world.reset();
  standIn.state.hold = true;
  const other = world.browser();
  const late = await signUpAndPay(world, { browser: other, paysBy: 'bank', email: JONAS });
  const lateId = (await world.one('SELECT id FROM signups')).id;
  standIn.sessions.get(late.sessionId).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');
  const givenUp = await other.get(`/sign-up/back?signup=${lateId}`);
  assert.match(givenUp.text, /<h1>This payment has not arrived<\/h1>/);
  assert.match(givenUp.text, /If the money does arrive, your account opens then/);
  assert.equal(NO_MONEY.test(givenUp.text), false);

  // A sign-up that failed with no page at all (Stripe was down) took no payment: unchanged.
  await world.run("UPDATE signups SET stripe_session_id = NULL, stripe_session_url = NULL WHERE id = ?", lateId);
  const noPage = await other.get(`/sign-up/back?signup=${lateId}`);
  assert.match(noPage.text, /<h1>Nothing was charged<\/h1>/);
});

// ---- 6: a dispute whose notices come in the wrong order ------------------------------------------------

test('a dispute\'s opening notice that arrives after its closing writes no "Stripe expects an answer": the note goes by what Stripe says of the dispute now', async () => {
  const { sessionId, id } = await client();
  const charge = [...standIn.charges.values()][0];
  standIn.state.hold = true;
  const dispute = await standIn.dispute(sessionId, { reason: 'fraudulent' });
  await standIn.closeDispute(dispute.id, 'lost');
  const sent = await standIn.deliverHeld((events) => events.filter((e) => e.type.startsWith('charge.dispute.')).reverse());
  assert.deepEqual(sent.map((d) => [d.type, d.status]), [['charge.dispute.closed', 200], ['charge.dispute.created', 200]]);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [
    ['dispute_closed', dispute.id, { account: id, charge: charge.id, amount_cents: 590000, status: 'lost', reason: 'fraudulent' }],
  ], 'one note, and it says the dispute is over');

  // A dispute that is open is noted as open whichever notice tells of it, and its closing as closed.
  standIn.state.hold = false;
  await world.run('DELETE FROM attention');
  const second = await standIn.dispute(sessionId, { reason: 'duplicate' });
  await standIn.closeDispute(second.id, 'won');
  assert.deepEqual((await notes()).map((n) => [n.kind, JSON.parse(n.detail).status]), [['payment_disputed', 'needs_response'], ['dispute_closed', 'won']]);
});

// ---- 7: money that went back before the account was made -----------------------------------------------

test('a refund notice that arrives before the account exists is kept, and noted for a person once the account is made', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);           // paid; no notice has reached us, no account yet
  await standIn.refund(sessionId, { amount: 120000 });
  const charge = [...standIn.charges.values()][0];
  const [told] = await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded'));
  assert.equal(told.status, 200, 'taken, so Stripe does not send it for three days');
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });
  assert.deepEqual(await waiting(), [{ object_id: charge.id, type: 'charge.refunded', customer: charge.customer }], 'two ids of Stripe\'s and the kind of notice: no name, no address, no sum');

  // The same notice again adds nothing, and the timer leaves it while there is no account.
  await standIn.deliver(standIn.state.events.find((e) => e.type === 'charge.refunded'));
  await world.tick();
  assert.equal((await waiting()).length, 1);
  assert.equal((await world.counts()).attention, 0);

  // The notices of the payment arrive: the account is made. The next round of the timer reads the charge again.
  await standIn.deliverHeld();
  const a = await account();
  assert.equal(a.stripe_customer_id, charge.customer);
  await world.tick();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [
    ['money_refunded', `${charge.id}:120000`, { account: a.id, charge: charge.id, refunded_cents: 120000, of_cents: 590000, in_full: false }],
  ]);
  assert.deepEqual(await waiting(), [], 'and the kept row has done its work');
  await world.tick();
  assert.equal((await world.counts()).attention, 1, 'noted once');
  assert.deepEqual([a.subscription_status, (await account()).ended_at], ['trialing', null], 'the account is left as it is: no rule is set');
});

test('a dispute before the account exists is kept the same way; money that went back on another product is dropped after three days, and noted nowhere', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  const dispute = await standIn.dispute(sessionId, { reason: 'fraudulent' });
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.dispute.created'));
  // Another product on the same Stripe account: its customer never gets an account here.
  standIn.charges.set('ch_anotherProduct', { id: 'ch_anotherProduct', customer: 'cus_anotherProduct', amount: 4200, amount_refunded: 4200, disputed: false, currency: 'usd', created: now() });
  await standIn.deliver(standIn.makeEvent('charge.refunded', { id: 'ch_anotherProduct', object: 'charge' }));
  assert.deepEqual((await waiting()).map((w) => [w.object_id, w.type]), [['ch_anotherProduct', 'charge.refunded'], [dispute.id, 'charge.dispute.created']]);

  await standIn.deliverHeld();
  const a = await account();
  await world.tick();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail).account]), [['payment_disputed', dispute.id, a.id]]);
  assert.deepEqual((await waiting()).map((w) => w.object_id), ['ch_anotherProduct'], 'the other product\'s notice waits its three days');

  await world.run('UPDATE money_back_waiting SET noted_at = noted_at - ?', 3 * 86400 + 60);
  await world.tick();
  assert.deepEqual(await waiting(), []);
  assert.equal((await world.counts()).attention, 1, 'and it made no note');
});

// ---- 8: a card that fails at go-live is no refusal -----------------------------------------------------

test('a card that fails when the fee starts is not a refused go-live: the call goes through, the fee is overdue, the client is told, nobody is called and nothing is tried again', async () => {
  const { b, sub } = await client();
  standIn.cardFails(sub);
  await b.post('/dev/site-live');
  const a = await account();
  assert.equal(a.subscription_status, 'past_due', 'Stripe started the fee and could not collect it');
  const notice = JSON.parse(a.payment_notice);
  assert.equal(notice.amount_due_cents, invoicesOf(sub)[1].amount_due);
  assert.equal((await world.counts()).attention, 0, 'no "fee could not be started": it was started');
  assert.equal((await world.one('SELECT fee_attempt AS n FROM sites')).n, 0);
  assert.match((await b.get('/account')).text, /Your last payment did not go through/);

  await world.tick();
  await world.tick();
  assert.deepEqual(feeCalls(sub).map((c) => c.key.split(':').pop()), ['0'], 'the one call: collecting an overdue fee is Stripe\'s work, by its own retries');
  assert.equal(invoicesOf(sub).length, 2, 'the setup fee and one monthly fee');
  assert.equal((await world.counts()).attention, 0);
});

// ---- 9: the files that make the database ---------------------------------------------------------------

test('the database\'s first file stands as it was before the mends, and what the mends added is in a file of its own, applied after it', () => {
  const files = migrationFiles();
  assert.deepEqual(files.slice(0, 2).map((file) => path.basename(file)), ['0001_init.sql', '0002_notes_pages_forms.sql']);
  // A file is never edited once a database was made from it. This is the first file's
  // fingerprint; a change of the tables is a new file, not a new fingerprint here.
  assert.equal(createHash('sha256').update(fs.readFileSync(files[0])).digest('hex'), '5a7abe29b2db5f16416c67148699de69aa13c13e9bfaba8118d92ce926d1f8a7');

  const tablesOf = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  const columnsOf = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  // A database made from the first file alone, as one made before the mends would be.
  const db = new DatabaseSync(':memory:');
  for (const statement of migrationStatements([files[0]])) db.exec(statement);
  for (const table of ['pages_to_close', 'form_sends', 'money_back_waiting']) assert.equal(tablesOf(db).includes(table), false, `${table} is not in the first file`);
  for (const column of ['told_at', 'closed_at']) assert.equal(columnsOf(db, 'attention').includes(column), false, `attention.${column} is not in the first file`);
  db.exec("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('money_refunded', 'ch_old:1', '{}', 1)");

  // The later files bring such a database, with what it holds, to what the code needs.
  for (const statement of migrationStatements(files.slice(1))) db.exec(statement);
  for (const table of ['pages_to_close', 'form_sends', 'money_back_waiting']) assert.ok(tablesOf(db).includes(table), table);
  assert.deepEqual(db.prepare('SELECT kind, told_at, closed_at FROM attention').all().map((row) => ({ ...row })), [{ kind: 'money_refunded', told_at: null, closed_at: null }], 'a note written before is open, and not yet mailed');
  db.close();
});

// ---- 11: the tools for one's own machine ---------------------------------------------------------------

test('the tools for one\'s own machine open only where our own address is this machine: switched on by mistake elsewhere, the page of notes, the page of mails and "went live" are not there', async () => {
  // In this process, address by address.
  const page = async (origin, where) => (await handle(new Request(`${origin}${where}`), envHere({ DEV_TOOLS: 'on', PUBLIC_ORIGIN: origin }), { log() {} })).status;
  for (const here of ['http://127.0.0.1:8787', 'http://localhost:8787', 'http://localhost', 'http://[::1]:8787']) {
    assert.equal(await page(here, '/dev/attention'), 200, here);
    assert.equal(await page(here, '/dev/outbox'), 200, here);
  }
  for (const elsewhere of ['https://signup.example', 'http://signup.example:8787', 'http://127.0.0.1.signup.example', 'http://localhost.signup.example:8787', 'http://192.0.2.10:8787']) {
    assert.equal(await page(elsewhere, '/dev/attention'), 404, elsewhere);
    assert.equal(await page(elsewhere, '/dev/outbox'), 404, elsewhere);
  }

  // And in the Worker's own runtime: stand-in mode, the tools on, a note waiting, and an address that is not this machine.
  const other = await startWorld({ env: { PUBLIC_ORIGIN: 'https://signup.example' } });
  try {
    const { sessionId } = await signUpAndPay(other);
    await other.standIn.refund(sessionId, { amount: 5000 });
    assert.equal((await other.counts()).attention, 1);
    const b = other.browser();
    assert.equal((await b.get('/dev/attention')).status, 404);
    assert.equal((await b.get('/dev/outbox')).status, 404);
    assert.equal((await b.post('/dev/site-live')).status, 404);
    assert.equal((await other.one('SELECT state FROM sites')).state, 'empty');
    // Everything else works without them.
    assert.equal((await b.get('/')).status, 200);
    assert.equal((await needsAPerson({ DB: other.db })).length, 1, 'the note is still there for the owner\'s own view');
  } finally { await other.stop(); }
});

// ---- two late tabs that both change the plan -----------------------------------------------------------

test('two tabs change the plan at the same moment and both set out to close the same page: one is sent on to pay, the other is told "one moment", and nobody that payment cannot be opened', async () => {
  const a = world.browser(); const b = world.browser();
  const first = await a.signUp({ tier: 'team' });
  const firstPage = sessionIdFrom(first.location);
  // Both closings wait at the door, so that both tabs have asked before Stripe answers either.
  door.rule({ name: 'close-1', method: 'POST', path: /\/expire$/, delayBeforeMs: 500 });
  door.rule({ name: 'close-2', method: 'POST', path: /\/expire$/, delayBeforeMs: 500 });
  const answers = await Promise.all([a.signUp({ tier: 'firm' }), b.signUp({ tier: 'solo', yomli_experts: 0 })]);
  const seen = `answers ${answers.map((r) => r.status)}`;
  assert.deepEqual(closings().map((c) => c.url), [`/v1/checkout/sessions/${firstPage}/expire`, `/v1/checkout/sessions/${firstPage}/expire`], `both asked Stripe to close the first page: ${seen}`);
  assert.deepEqual(answers.map((r) => r.status).sort(), [303, 409], seen);

  const sentOn = answers.find((r) => r.status === 303);
  const told = answers.find((r) => r.status === 409);
  assert.match(told.text, /<h1>One moment<\/h1>/);
  assert.match(told.text, /Your payment page is already being opened\. Nothing was charged\./);
  assert.equal(standIn.sessions.get(firstPage).status, 'expired');
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(sentOn.location)], 'one page can be paid');
  assert.deepEqual(await world.all("SELECT state, stripe_session_id AS page FROM signups WHERE state IN ('new', 'open')"), [{ state: 'open', page: sessionIdFrom(sentOn.location) }]);
  assert.equal(createCalls().length, 2, 'the first page and one more: the tab that was told to wait asked Stripe for none');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0);

  // "Try again" on that tab is an ordinary change of plan, and the page left in the end makes one account.
  const again = await (told === answers[0] ? a : b).signUp({ tier: 'team' });
  assert.equal(again.status, 303);
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(again.location)]);
  await a.post(again.location, { pays_by: 'card' });
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
});

test('a change of plan whose old page is paid at that very moment: Stripe refuses the closing, the payment is found, and no second page is opened', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  const firstPage = sessionIdFrom(first.location);
  standIn.state.hold = true;                                // and no notice of the payment reaches us
  door.rule({ name: 'slow-close', method: 'POST', path: /\/expire$/, delayBeforeMs: 600 });
  const pending = b.signUp({ tier: 'firm' });
  for (let i = 0; i < 200 && closings().length === 0; i += 1) await sleep(10);
  assert.equal(closings().length, 1, 'the change of plan has asked Stripe to close the old page');
  await standIn.pay(firstPage);                             // paid in another tab, before Stripe hears of the closing
  const answer = await pending;
  assert.equal(answer.status, 303, answer.text.slice(0, 200));
  assert.equal(answer.location, `/sign-up/done?session=${firstPage}`, 'the page that says "paid", not "nothing was charged"');
  assert.equal(standIn.sessions.size, 1, 'no second payment page');
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.equal((await account()).tier, 'team', 'at the plan that was paid for');
});

test('Stripe cannot be asked to close the old page at all: the change of plan still opens no new page, and says so', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  door.rule({ name: 'down', method: 'POST', path: /\/expire$/, fail: 503 });
  const answer = await b.signUp({ tier: 'firm' });
  assert.equal(answer.status, 503);
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(first.location)], 'the old page is the one page');
  assert.equal(createCalls().length, 1);
  // Refused, and then Stripe cannot be read either: the same. (A rule of the door is
  // used once, in the order the rules were made: the first lets the reading before the
  // closing pass, the last fails the reading after it.)
  door.rule({ name: 'read-before', method: 'GET', path: /^\/v1\/checkout\/sessions\// });
  door.rule({ name: 'refused', method: 'POST', path: /\/expire$/, fail: 400 });
  door.rule({ name: 'read-after', method: 'GET', path: /^\/v1\/checkout\/sessions\//, fail: 503 });
  const second = await b.signUp({ tier: 'firm' });
  assert.deepEqual(door.seen.filter((c) => c.rule).map((c) => c.rule), ['down', 'read-before', 'refused', 'read-after']);
  assert.equal(second.status, 503);
  assert.equal(createCalls().length, 1);
});
