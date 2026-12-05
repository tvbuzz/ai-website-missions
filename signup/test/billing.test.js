// After sign-up: the fee starts when the site goes live, a paid invoice keeps the site
// active, a failed payment shows a notice, and an ended or unpaid subscription starts the
// policy of the settings file. Played in Cloudflare's local runtime against the stand-in.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, linkMailedTo, MIRA } from './helpers.js';

let world;
let standIn;
before(async () => { world = await startWorld(); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { await world.reset(); });

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const account = () => world.one('SELECT * FROM accounts');

// A client who has paid and is signed in.
async function client(options = {}) {
  const { browser: b } = await signUpAndPay(world, options);
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, options.email || MIRA)).secret });
  const a = await account();
  return { b, sub: a.stripe_subscription_id, customer: a.stripe_customer_id };
}
const invoicesOf = (sub) => [...standIn.invoices.values()].filter((inv) => inv.subscription === sub);

test('the fee starts the day the site goes live, and only once', async () => {
  const { b, sub } = await client();
  assert.equal((await account()).subscription_status, 'trialing');
  assert.equal(invoicesOf(sub).length, 1, 'so far one invoice: the setup fee');

  assert.equal((await b.post('/dev/site-live')).status, 303);
  const a = await account();
  assert.equal(a.subscription_status, 'active');
  assert.ok(Math.abs(a.period_end - (now() + 30 * DAY)) < 120, 'the next payment is a month from today');
  const site = await world.one('SELECT state, went_live_at FROM sites');
  assert.equal(site.state, 'live');
  const fee = invoicesOf(sub).at(-1);
  assert.deepEqual([invoicesOf(sub).length, fee.amount_due, fee.status], [2, 49800, 'paid'], 'the first monthly fee: $399 and $99');
  const call = standIn.state.requests.find((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`);
  assert.equal(call.body, 'trial_end=now&proration_behavior=always_invoice&off_session=true');
  assert.match(call.idempotencyKey, /^site-live:site_[A-Za-z0-9_-]+:0$/);

  // Told again, and twice at once: no second fee.
  await b.post('/dev/site-live');
  await Promise.all([b.post('/dev/site-live'), b.post('/dev/site-live')]);
  assert.equal(invoicesOf(sub).length, 2);
  assert.equal((await world.one('SELECT went_live_at FROM sites')).went_live_at, site.went_live_at);

  const page = await b.get('/account');
  assert.ok(page.text.includes(`Running. Next payment on ${day(a.period_end)}`));
  assert.ok(page.text.includes('Live.'));
});

test('a client who stalls: when the plan\'s days for changes are over Stripe starts the fee by itself, and we follow', async () => {
  const { b, sub } = await client();
  await standIn.renew(sub);              // what Stripe does when the days are over
  const a = await account();
  assert.equal(a.subscription_status, 'active');
  assert.equal((await world.one('SELECT state FROM sites')).state, 'empty', 'the site is not live, the fee runs all the same');
  assert.match((await b.get('/account')).text, /Running\. Next payment on/);
});

test('an invoice paid keeps the site active', async () => {
  const { b, sub } = await client();
  await b.post('/dev/site-live');
  const first = (await account()).period_end;
  await world.run('UPDATE accounts SET period_end = 0');
  await standIn.renew(sub);
  assert.equal(standIn.state.deliveries.at(-1).type, 'invoice.paid');
  const a = await account();
  assert.deepEqual([a.subscription_status, a.payment_notice, a.ended_at], ['active', null, null]);
  assert.ok(a.period_end >= first, 'the paid period is written down again');
  const page = await b.get('/account');
  assert.equal(/did not go through|has stopped|has ended/.test(page.text), false);
});

test('a failed payment shows a notice and changes nothing else; a later payment takes it away', async () => {
  const { b, sub } = await client();
  await b.post('/dev/site-live');
  standIn.cardFails(sub);
  await standIn.renew(sub);
  assert.equal(standIn.state.deliveries.at(-1).type, 'invoice.payment_failed');

  let a = await account();
  assert.equal(a.subscription_status, 'past_due');
  assert.equal(a.ended_at, null, 'the policy has not started: Stripe is still trying');
  const notice = JSON.parse(a.payment_notice);
  assert.equal(notice.amount_due_cents, 49800);
  let page = await b.get('/account');
  assert.match(page.text, /Your last payment did not go through\./);
  assert.ok(page.text.includes(`It will be tried again on ${day(notice.next_try_at)}`));
  assert.match(page.text, /Nothing else has changed\./);

  await standIn.retry(sub);              // fails again
  assert.equal(JSON.parse((await account()).payment_notice).tries, 2);

  standIn.cardFails(sub, false);
  await standIn.retry(sub);              // paid
  a = await account();
  assert.deepEqual([a.subscription_status, a.payment_notice, a.ended_at], ['active', null, null]);
  page = await b.get('/account');
  assert.equal(page.text.includes('did not go through'), false);
});

for (const outcome of ['unpaid', 'canceled']) {
  test(`when the payments finally fail (Stripe set to "${outcome}"): editing stops first, the site stays up 30 days`, async () => {
    const { b, sub } = await client();
    await b.post('/dev/site-live');
    standIn.cardFails(sub);
    await standIn.renew(sub);
    await standIn.retry(sub);
    await standIn.retriesEnd(sub, outcome);

    const a = await account();
    assert.equal(a.subscription_status, outcome);
    assert.ok(Math.abs(a.ended_at - now()) < 120, 'the day it ended is written down');
    const page = await b.get('/account');
    assert.match(page.text, /Your payments failed and your subscription has stopped\./);
    assert.match(page.text, /Editing is switched off\./);
    assert.ok(page.text.includes(`Your site stays up until ${day(a.ended_at + 30 * DAY)}`));
    assert.ok(page.text.includes(`Its content is kept until ${day(a.ended_at + 120 * DAY)}`));

    // The 30 days start once. Told again ten days later, the date does not move.
    await world.run('UPDATE accounts SET ended_at = ended_at - ?, subscription_read_at = 0', 10 * DAY);
    const started = (await account()).ended_at;
    await standIn.deliver(standIn.makeEvent('customer.subscription.updated', standIn.view.subscription(sub)));
    await world.tick();
    assert.equal((await account()).ended_at, started);
    assert.ok((await b.get('/account')).text.includes(`Your site stays up until ${day(started + 30 * DAY)}`));
  });
}

test('if the client then pays what is owed, the policy is called off', async () => {
  const { b, sub } = await client();
  await b.post('/dev/site-live');
  standIn.cardFails(sub);
  await standIn.renew(sub);
  await standIn.retriesEnd(sub, 'unpaid');
  assert.ok((await account()).ended_at > 0);
  // The client pays the open invoice on the billing page: Stripe makes the subscription active.
  standIn.cardFails(sub, false);
  await standIn.retry(sub);
  const a = await account();
  assert.deepEqual([a.subscription_status, a.ended_at, a.ended_reason, a.payment_notice], ['active', null, null, null]);
});

test('a limit, shown: if Stripe is set to leave an unpaid subscription "past due", the policy never starts', async () => {
  const { b, sub } = await client();
  await b.post('/dev/site-live');
  standIn.cardFails(sub);
  await standIn.renew(sub);
  await standIn.retriesEnd(sub, 'past_due');
  const a = await account();
  assert.deepEqual([a.subscription_status, a.ended_at], ['past_due', null]);
  assert.match((await b.get('/account')).text, /Your last payment did not go through\./);
});

test('a client who cancels on Stripe\'s billing page: the subscription ends, and the same policy runs', async () => {
  const { b, sub } = await client();
  await b.post('/dev/site-live');
  const billing = await b.post('/account/billing');
  const cancelled = await b.post(billing.location, { do: 'cancel' });
  assert.equal(cancelled.status, 200);
  assert.equal(standIn.state.deliveries.at(-1).type, 'customer.subscription.deleted');
  const a = await account();
  assert.deepEqual([a.subscription_status, a.ended_reason], ['canceled', 'cancellation_requested']);
  const page = await b.get('/account');
  assert.match(page.text, /Your subscription has ended\./);
  assert.ok(page.text.includes(`Your site stays up until ${day(a.ended_at + 30 * DAY)}`));
  assert.equal(standIn.view.subscription(sub).status, 'canceled');
});

test('every event about a subscription lost: the timer reads it again within a day', async () => {
  const { sub } = await client();
  standIn.state.hold = true;
  await standIn.cancel(sub, 'payment_failed');
  assert.equal((await account()).subscription_status, 'trialing', 'we have not heard');
  await world.tick();
  assert.equal((await account()).subscription_status, 'trialing', 'a reading younger than a day is left alone');
  await world.run('UPDATE accounts SET subscription_read_at = subscription_read_at - ?', 2 * DAY);
  await world.tick();
  const a = await account();
  assert.equal(a.subscription_status, 'canceled');
  assert.ok(a.ended_at > 0);
});

test('events of a subscription that is not ours are passed over', async () => {
  await client();
  const before = await account();
  const foreign = { id: 'sub_of_another_product', object: 'subscription', status: 'canceled', metadata: {} };
  const sent = await standIn.deliver(standIn.makeEvent('customer.subscription.deleted', foreign));
  assert.equal(sent.status, 200);
  assert.equal((await world.one("SELECT outcome FROM stripe_events WHERE type = 'customer.subscription.deleted'")).outcome, 'subscription: no_account');
  assert.deepEqual(await account(), before);
  // And a kind of event we do not act on is taken and set aside.
  assert.equal((await standIn.deliver(standIn.makeEvent('customer.updated', { id: 'cus_x' }))).status, 200);
});

test('when Stripe cannot be reached, the billing button says so and the account page still opens', async () => {
  const { b } = await client();
  standIn.state.failApi = () => 503;
  const billing = await b.post('/account/billing');
  assert.equal(billing.status, 503);
  assert.match(billing.text, /We could not open the billing page/);
  assert.equal((await b.get('/account')).status, 200);
});

test('Stripe fails when the site is published: the site is live, and the timer starts the fee', async () => {
  const { b, sub } = await client();
  // Stripe answers 500 after its work began, and keeps that answer under the request's key.
  standIn.state.failSaved = (method, path) => (method === 'POST' && path === `/v1/subscriptions/${sub}` ? 500 : 0);
  await b.post('/dev/site-live');
  assert.equal((await world.one('SELECT state FROM sites')).state, 'live');
  assert.equal((await account()).subscription_status, 'trialing', 'the fee has not started');
  assert.equal(invoicesOf(sub).length, 1);

  // Stripe is well again. The same request under the same key would get the kept 500
  // back, for a day: the next try takes a new key.
  standIn.state.failSaved = null;
  await world.tick();
  assert.equal((await account()).subscription_status, 'active');
  assert.equal(invoicesOf(sub).length, 2);
  const keys = standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`).map((r) => r.idempotencyKey.split(':').pop());
  assert.deepEqual(keys, ['0', '1']);

  await world.tick();
  assert.equal(invoicesOf(sub).length, 2, 'and the next round starts nothing more');
});

// Stripe answers "503": an answer, though a failed one. Stripe keeps no result for a call
// it turned away at the door, but it does keep a failure that came after its work began,
// and we cannot tell the two apart. So the next try takes a new key. (The case where no
// answer comes at all, and the key must stay, is in gaps.test.js.)
test('Stripe answers "unavailable" when the site is published: the timer starts the fee later, under a new key', async () => {
  const { b, sub } = await client();
  standIn.state.failApi = (method) => (method === 'POST' ? 503 : 0);
  await b.post('/dev/site-live');
  assert.equal((await account()).subscription_status, 'trialing');
  standIn.state.failApi = null;
  await world.tick();
  assert.equal((await account()).subscription_status, 'active');
  assert.equal(invoicesOf(sub).length, 2);
  const keys = standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`).map((r) => r.idempotencyKey.split(':').pop());
  assert.deepEqual(keys, ['0', '1'], 'the first try and the timer\'s: two keys');
  assert.equal((await world.counts()).attention, 0, 'an outage is no reason to call a person');
});

test('a client who cancelled while the site was built: going live starts no fee, and a person is told', async () => {
  const { b, sub } = await client();
  await standIn.cancel(sub);
  await b.post('/dev/site-live');
  assert.equal(invoicesOf(sub).length, 1, 'no fee was started');
  assert.equal(standIn.state.requests.some((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`), false);
  const flagged = await world.one('SELECT kind, detail FROM attention');
  assert.equal(flagged.kind, 'live_without_subscription');
  assert.equal(JSON.parse(flagged.detail).status, 'canceled');
  await world.tick();
  assert.equal((await world.counts()).attention, 1);
});

test('"invoice created" is answered at once, even when Stripe cannot be read', async () => {
  const { sub } = await client();
  // Stripe holds an invoice back until this event is answered with success.
  standIn.state.failApi = () => 503;
  const invoice = standIn.view.invoice(standIn.view.subscription(sub).latest_invoice);
  const sent = await standIn.deliver(standIn.makeEvent('invoice.created', invoice));
  assert.deepEqual([sent.status, sent.text], [200, 'ok']);
  // "Payment failed" in the same outage is not swallowed: Stripe is asked to send it again.
  assert.equal((await standIn.deliver(standIn.makeEvent('invoice.payment_failed', invoice))).status, 500);
});
