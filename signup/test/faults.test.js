// The faults that lose money or open a door, each played against the Worker in
// Cloudflare's local runtime: the same event twice, events out of order, a forged or
// stale signature, a payment with no account, an account with no payment, and a client
// who closes the payment page.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, sessionIdFrom, MIRA, JONAS } from './helpers.js';
import { signPayload } from '../stand-in/stripe.js';

let world;
let standIn;
before(async () => { world = await startWorld(); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { await world.reset(); });

const NOTHING = { accounts: 0, sites: 0, mails: 0, attention: 0 };
const ONE = { accounts: 1, sites: 1, mails: 1, attention: 0 };
const now = () => Math.floor(Date.now() / 1000);
const eventOf = (type) => standIn.state.events.findLast((e) => e.type === type);

// Sign-up, and payment at Stripe with no browser coming back: the client closed the tab
// after paying. Events are sent unless `hold` is set.
async function payWithoutReturning(options = {}) {
  const b = world.browser();
  const started = await b.signUp(options);
  assert.equal(started.status, 303, started.text.slice(0, 200));
  const sessionId = sessionIdFrom(started.location);
  await standIn.pay(sessionId, { paysBy: options.paysBy || 'card' });
  return { browser: b, sessionId, payUrl: started.location };
}

// ---- the same event twice -------------------------------------------------------------

test('the same event twice: each of the three events again, and nothing is made twice', async () => {
  await signUpAndPay(world);
  assert.deepEqual(await world.counts(), ONE);
  const before = await world.one('SELECT * FROM accounts');
  for (const event of [...standIn.state.events]) {
    const again = await standIn.deliver(event);
    assert.deepEqual([again.status, again.text], [200, 'seen before'], event.type);
  }
  assert.deepEqual(await world.counts(), ONE);
  assert.deepEqual(await world.one('SELECT * FROM accounts'), before);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links')).n, 1, 'one sign-in link, not one for each delivery');
});

test('the same event five times at the same moment makes one account and sends one mail', async () => {
  standIn.state.hold = true;
  await payWithoutReturning();
  const completed = eventOf('checkout.session.completed');
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => standIn.deliver(completed)));
  assert.ok(results.some((r) => r.status === 200), 'one delivery did the work');
  for (const r of results) assert.ok([200, 409].includes(r.status), `a delivery was answered ${r.status}`);
  assert.deepEqual(await world.counts(), ONE);
  // Whatever was told to come back later is done by now.
  assert.equal((await standIn.deliver(completed)).text, 'seen before');
});

test('the same payment told three ways at once (two kinds of event and the landing page) is one account', async () => {
  standIn.state.hold = true;
  const { browser: b, sessionId } = await payWithoutReturning();
  const results = await Promise.all([
    standIn.deliver(eventOf('checkout.session.completed')),
    standIn.deliver(eventOf('invoice.paid')),
    standIn.deliver(eventOf('customer.subscription.created')),
    b.get(`/sign-up/done?session=${sessionId}`),
    b.get(`/sign-up/done?session=${sessionId}`),
  ]);
  for (const r of results) assert.ok(r.status < 500, `answered ${r.status}`);
  assert.deepEqual(await world.counts(), ONE);
  assert.equal((await world.one('SELECT subscription_status AS s FROM accounts')).s, 'trialing');
});

// ---- events out of order ---------------------------------------------------------------

test('events out of order: the three events of a payment in every order give the same account', async () => {
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const order of orders) {
    await world.reset();
    standIn.state.hold = true;
    await payWithoutReturning();
    const sent = await standIn.deliverHeld((events) => order.map((i) => events[i]));
    assert.deepEqual(sent.map((d) => d.status), [200, 200, 200], `order ${order}`);
    assert.deepEqual(await world.counts(), ONE, `order ${order}`);
    const account = await world.one('SELECT subscription_status AS s, paid_at_signup_cents AS paid FROM accounts');
    assert.deepEqual([account.s, account.paid], ['trialing', 590000], `order ${order}`);
  }
});

test('events out of order: "payment failed" arriving after "paid" does not bring the notice back', async () => {
  await signUpAndPay(world);
  const sub = (await world.one('SELECT stripe_subscription_id AS id FROM accounts')).id;
  standIn.state.hold = true;
  standIn.cardFails(sub);
  await standIn.renew(sub);              // subscription past_due, invoice.payment_failed
  standIn.cardFails(sub, false);
  await standIn.retry(sub);              // invoice.paid, subscription active
  // Stripe sends the newest first and the failure last.
  const sent = await standIn.deliverHeld((events) => [...events].reverse());
  assert.equal(sent.at(-1).type, 'customer.subscription.updated');
  assert.ok(sent.every((d) => d.status === 200));
  const account = await world.one('SELECT subscription_status AS s, payment_notice AS notice, ended_at FROM accounts');
  assert.deepEqual([account.s, account.notice, account.ended_at], ['active', null, null]);
});

test('events out of order: "updated" arriving after "deleted" does not bring a cancelled subscription back', async () => {
  await signUpAndPay(world);
  const sub = (await world.one('SELECT stripe_subscription_id AS id FROM accounts')).id;
  standIn.state.hold = true;
  await standIn.renew(sub);              // an "updated" that says: active
  await standIn.cancel(sub);             // then "deleted"
  await standIn.deliverHeld((events) => [...events].reverse());
  const account = await world.one('SELECT subscription_status AS s, ended_at, ended_reason FROM accounts');
  assert.equal(account.s, 'canceled');
  assert.ok(account.ended_at > 0);
  assert.equal(account.ended_reason, 'cancellation_requested');
});

// ---- a forged or stale signature ---------------------------------------------------------

test('a forged or stale signature is refused at the door, and nothing is written', async () => {
  standIn.state.hold = true;
  await payWithoutReturning();
  const event = eventOf('checkout.session.completed');
  const body = JSON.stringify(event);
  const t = now();
  const refused = async (what, options) => {
    const r = await standIn.deliver(event, options);
    assert.deepEqual([r.status, r.text], [400, 'refused'], what);
  };
  await refused('signed with another secret', { secret: 'not-the-secret' });
  await refused('no signature at all', { header: '' });
  await refused('a made-up signature', { header: `t=${t},v1=${'a'.repeat(64)}` });
  assert.ok(body.includes(MIRA));
  await refused('a true signature on a body changed afterwards', { header: `t=${t},v1=${signPayload(world.webhookSecret, body, t)}`, body: body.replace(MIRA, JONAS) });
  await refused('only a v0 entry', { header: `t=${t},v0=${'0'.repeat(64)}` });
  await refused('stale: a true delivery, replayed ten minutes later', { timestamp: t - 600 });
  await refused('stale by one second past the five minutes', { timestamp: t - 302 });
  await refused('dated in the future', { timestamp: t + 600 });
  // The timestamp moved to now, with the old signature kept.
  const old = t - 3600;
  await refused('an old signature under a new timestamp', { header: `t=${t},v1=${signPayload(world.webhookSecret, body, old)}` });

  assert.deepEqual(await world.counts(), NOTHING);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM stripe_events')).n, 0, 'a refused delivery leaves no trace that would block the true one');
  assert.ok(world.logs.some((line) => line.includes('"webhook":"refused"')), 'each refusal is logged');

  // The true delivery, afterwards, is taken.
  assert.equal((await standIn.deliver(event)).status, 200);
  assert.deepEqual(await world.counts(), ONE);
});

test('a rightly signed event that is not an event, or is for live money, is refused', async () => {
  const event = standIn.makeEvent('checkout.session.completed', { id: 'cs_test_x', metadata: { product: 'ai-website-signup' } });
  assert.equal((await standIn.deliver(event, { body: 'not json' })).status, 400);
  assert.equal((await standIn.deliver(event, { body: JSON.stringify({ id: 'evt/../x', type: 'x' }) })).status, 400);
  assert.equal((await standIn.deliver(event, { body: JSON.stringify({ ...event, livemode: true }) })).status, 400);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM stripe_events')).n, 0);
  // The door takes a POST from Stripe only: a browser's GET finds nothing there.
  assert.equal((await world.browser().get('/stripe/webhook')).status, 404);
});

// ---- a payment with no account -----------------------------------------------------------

test('a payment with no account: every event lost and the client gone, and the timer makes the account', async () => {
  standIn.state.hold = true;
  await payWithoutReturning({ email: JONAS, tier: 'solo', yomli_experts: 1 });
  assert.deepEqual(await world.counts(), NOTHING, 'the money is at Stripe and we know nothing of it');

  // The timer leaves a page alone for its first five minutes: the client may still be on it.
  await world.tick();
  assert.deepEqual(await world.counts(), NOTHING);

  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.deepEqual(await world.counts(), ONE);
  const account = await world.one('SELECT email, tier, subscription_status AS s FROM accounts');
  assert.deepEqual([account.email, account.tier, account.s], [JONAS, 'solo', 'trialing']);
  assert.equal((await world.one('SELECT to_address AS t FROM outbox')).t, JONAS);

  await world.tick();
  assert.deepEqual(await world.counts(), ONE, 'the next round makes nothing more');
});

test('a payment with no account: the event comes while Stripe cannot be read, and is taken when sent again', async () => {
  standIn.state.hold = true;
  await payWithoutReturning();
  const completed = eventOf('checkout.session.completed');
  standIn.state.failApi = () => 503;
  const first = await standIn.deliver(completed);
  assert.equal(first.status, 500, 'not a 200: Stripe will send it again');
  assert.deepEqual(await world.counts(), NOTHING);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM stripe_events')).n, 0, 'the claim was given back');

  standIn.state.failApi = null;
  assert.equal((await standIn.deliver(completed)).status, 200);
  assert.deepEqual(await world.counts(), ONE);
});

test('a payment with no account: a paid page whose sign-up we have no record of still gets its account, and a person is told', async () => {
  const b = world.browser();
  const started = await b.signUp();
  await world.run('DELETE FROM signups');
  await b.post(started.location, { pays_by: 'card' });
  const counts = await world.counts();
  assert.deepEqual([counts.accounts, counts.sites, counts.mails], [1, 1, 1], 'money taken means an account, whatever our records say');
  assert.equal((await world.one('SELECT kind FROM attention')).kind, 'paid_without_signup');
});

test('a payment with no account: the account belongs to the address that paid, not the one typed first', async () => {
  const b = world.browser();
  const started = await b.signUp({ email: MIRA });
  const sessionId = sessionIdFrom(started.location);
  // As if Stripe's page had let the client change the address before paying.
  standIn.sessions.get(sessionId).customer_email = null;
  await standIn.pay(sessionId, { email: JONAS });
  const account = await world.one('SELECT email FROM accounts');
  assert.equal(account.email, JONAS);
  assert.equal((await world.one('SELECT to_address AS t FROM outbox')).t, JONAS);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM outbox WHERE to_address = ?', MIRA)).n, 0);
});

test('a payment with no account: paid twice by the same client is one account, and the second payment goes to a person', async () => {
  const b = world.browser();
  const first = await b.signUp({ email: MIRA });
  // Our record of the first page is lost, so a second page is opened beside it.
  await world.run("UPDATE signups SET state = 'failed'");
  const second = await b.signUp({ email: MIRA });
  assert.notEqual(first.location, second.location);
  // Both pages are paid at Stripe before either payment is told of. The account that the
  // first payment makes closes the other pages of its address, but this one is paid already.
  standIn.state.hold = true;
  await b.post(first.location, { pays_by: 'card' });
  const paidTwice = await b.post(second.location, { pays_by: 'card' });
  await standIn.deliverHeld();
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 1 });
  const flagged = await world.one('SELECT kind, ref, detail FROM attention');
  assert.equal(flagged.kind, 'second_payment');
  assert.equal(flagged.ref, sessionIdFrom(second.location));
  assert.equal(JSON.parse(flagged.detail).amount_cents, 590000);
  // The note names the second subscription, which would bill beside the first if left.
  const secondSub = standIn.view.session(sessionIdFrom(second.location)).subscription;
  assert.equal(JSON.parse(flagged.detail).subscription, secondSub);
  assert.notEqual(secondSub, (await world.one('SELECT stripe_subscription_id AS s FROM accounts')).s);
  const landing = await b.get(paidTwice.location);
  assert.match(landing.text, /You already have an account/);
  // Sent again, the second payment is still one flag.
  for (const event of standIn.state.events.filter((e) => e.type === 'checkout.session.completed')) await standIn.deliver(event);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 1 });
});

test('a client who has an account is not led to pay again from the sign-up form', async () => {
  await signUpAndPay(world, { email: MIRA });
  const sessionsBefore = standIn.sessions.size;
  const again = await world.browser().signUp({ email: MIRA, tier: 'firm' });
  assert.equal(again.status, 200);
  assert.match(again.text, /Check your mail/);
  assert.equal(standIn.sessions.size, sessionsBefore, 'no second payment page was opened');
  assert.equal((await world.counts()).mails, 2, 'they get a sign-in link instead');
});

// ---- an account with no payment ------------------------------------------------------------

test('an account with no payment: a signed event that says "paid" for a page nobody paid makes nothing', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  const lie = { ...standIn.view.session(sessionId), status: 'complete', payment_status: 'paid', customer: 'cus_made_up', subscription: 'sub_made_up', customer_details: { email: MIRA } };
  const sent = await standIn.deliver(standIn.makeEvent('checkout.session.completed', lie));
  assert.equal(sent.status, 200);
  assert.deepEqual(await world.counts(), NOTHING, 'the page is read from Stripe, and Stripe says: open');
  assert.equal((await world.one('SELECT outcome FROM stripe_events')).outcome, 'session: open');
});

test('an account with no payment: an event for a page Stripe does not know makes nothing', async () => {
  const lie = { id: 'cs_test_madeup0001', object: 'checkout.session', status: 'complete', payment_status: 'paid', metadata: { product: 'ai-website-signup' }, customer_details: { email: MIRA } };
  const sent = await standIn.deliver(standIn.makeEvent('checkout.session.completed', lie));
  assert.equal(sent.status, 500, 'Stripe is asked to send it again rather than told it was handled');
  assert.deepEqual(await world.counts(), NOTHING);
});

test('an account with no payment: a made-up address of the landing page makes nothing', async () => {
  const b = world.browser();
  for (const address of ['/sign-up/done', '/sign-up/done?session=', '/sign-up/done?session=cs_test_madeup0001', '/sign-up/done?session=../../v1/customers', `/sign-up/done?session=${'cs_'.padEnd(400, 'x')}`]) {
    const page = await b.get(address);
    assert.equal(page.status, 404, address);
    assert.match(page.text, /We could not confirm a payment/);
  }
  assert.equal(standIn.state.requests.length, 0, 'a made-up address costs Stripe no call');
  // A page that exists and is still open: no account either.
  const started = await b.signUp();
  const open = await b.get(`/sign-up/done?session=${sessionIdFrom(started.location)}`);
  assert.equal(open.status, 404);
  assert.deepEqual(await world.counts(), NOTHING);
});

test('an account with no payment: a bank debit opens the account only when the money arrives', async () => {
  const { browser: b, landing, sessionId } = await signUpAndPay(world, { paysBy: 'bank' });
  assert.deepEqual(await world.counts(), NOTHING, 'the page is complete, the money is not there');
  const waiting = await b.get(landing);
  assert.equal(waiting.status, 200);
  assert.match(waiting.text, /We are waiting for your payment/);
  assert.deepEqual(await world.counts(), NOTHING);
  // Signing up again meanwhile opens no second payment.
  const again = await b.signUp();
  assert.equal(again.location, `/sign-up/done?session=${sessionId}`);

  await standIn.settleBank(sessionId, true);
  assert.deepEqual(await world.counts(), ONE);
});

test('an account with no payment: a bank debit that bounces opens nothing', async () => {
  const { sessionId } = await signUpAndPay(world, { paysBy: 'bank' });
  await standIn.settleBank(sessionId, false);
  assert.deepEqual(await world.counts(), { ...NOTHING, attention: 1 });
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');
  // A person is told, with the subscription that Stripe made beside the failed payment.
  const flagged = await world.one('SELECT kind, detail FROM attention');
  assert.equal(flagged.kind, 'bank_payment_failed');
  assert.match(JSON.parse(flagged.detail).subscription, /^sub_/);
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.deepEqual(await world.counts(), { ...NOTHING, attention: 1 });
  // And the address is free to sign up again.
  assert.equal((await world.browser().signUp()).status, 303);
});

test('an account with no payment: the payment of another product on the same Stripe account is passed over', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  standIn.sessions.get(sessionId).metadata = { product: 'something-else' };
  const paid = await b.post(started.location, { pays_by: 'card' });
  assert.deepEqual(standIn.state.deliveries.map((d) => d.status), [200, 200, 200]);
  assert.equal((await world.one("SELECT outcome FROM stripe_events WHERE type = 'checkout.session.completed'")).outcome, 'not ours');
  assert.equal((await b.get(paid.location)).status, 404);
  assert.deepEqual(await world.counts(), NOTHING);
});

// ---- a client who closes the payment page ---------------------------------------------------

test('a client who closes the payment page: nothing is made, and they can come back to the same page', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const payPage = await b.get(started.location);
  const backLink = /href="([^"]+)">Back, without paying/.exec(payPage.text)[1].replace(/&amp;/g, '&');
  assert.ok(backLink.startsWith(`${world.origin}/sign-up/back?signup=su_`));

  const back = await b.get(backLink);
  assert.equal(back.status, 200);
  assert.match(back.text, /Nothing was charged/);
  assert.match(back.text, /Back to the payment page/);
  assert.deepEqual(await world.counts(), NOTHING);
  assert.equal((await world.one('SELECT state FROM signups')).state, 'open');

  // Back to the same page, by the button and by signing up again: no second page at Stripe.
  const signupId = new URL(backLink).searchParams.get('signup');
  assert.equal((await b.post('/sign-up/resume', { signup: signupId })).location, started.location);
  assert.equal((await b.signUp()).location, started.location);
  assert.equal(standIn.sessions.size, 1);
  assert.equal(standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions').length, 1);
});

test('a client who closes the payment page and picks another plan: the old page is closed before a new one opens', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  const second = await b.signUp({ tier: 'solo', yomli_experts: 0 });
  assert.equal(second.status, 303);
  assert.notEqual(second.location, first.location);
  assert.equal(standIn.view.session(sessionIdFrom(first.location)).status, 'expired');
  // The old page, still open in another tab, takes no money.
  assert.equal((await b.post(first.location, { pays_by: 'card' })).status, 410);
  assert.deepEqual(await world.counts(), NOTHING);

  await b.post(second.location, { pays_by: 'card' });
  assert.deepEqual(await world.counts(), ONE);
  const account = await world.one('SELECT tier, paid_at_signup_cents AS paid FROM accounts');
  assert.deepEqual([account.tier, account.paid], ['solo', 290000]);
});

test('a client who closes the payment page for good: it runs out, and nothing is ever made', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  await standIn.expire(sessionId);
  assert.equal((await world.one('SELECT state FROM signups')).state, 'expired');
  await world.run('UPDATE signups SET attempt_at = attempt_at - 90000');
  await world.tick();
  assert.deepEqual(await world.counts(), NOTHING);
  assert.equal((await b.get(`/sign-up/done?session=${sessionId}`)).status, 404);
  // The way back offers a fresh start, not the dead page.
  const back = await b.get(`/sign-up/back?signup=${(await world.one('SELECT id FROM signups')).id}`);
  assert.match(back.text, /Start again/);
  // And a fresh start works.
  const again = await b.signUp();
  assert.equal(again.status, 303);
  assert.notEqual(again.location, started.location);
});

test('a double click on the sign-up form opens one payment page, not two', async () => {
  const b = world.browser();
  const results = await Promise.all([b.signUp(), b.signUp(), b.signUp()]);
  for (const r of results) assert.ok([303, 409].includes(r.status), `answered ${r.status}`);
  assert.ok(results.some((r) => r.status === 303));
  const open = [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === MIRA);
  assert.equal(open.length, 1, 'one open payment page at Stripe for this address');
  assert.equal((await world.one("SELECT COUNT(*) AS n FROM signups WHERE state IN ('new', 'open')")).n, 1);
});

test('when Stripe cannot be reached, the client is told that nothing was charged, and can try again', async () => {
  const b = world.browser();
  standIn.state.failApi = () => 503;
  const down = await b.signUp();
  assert.equal(down.status, 503);
  assert.match(down.text, /Nothing was charged/);
  assert.equal(standIn.sessions.size, 0);
  assert.deepEqual(await world.counts(), NOTHING);
  standIn.state.failApi = null;
  assert.equal((await b.signUp()).status, 303);
});

test('a sign-up form sent from another site is refused', async () => {
  const res = await fetch(`${world.origin}/sign-up`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://elsewhere.example' }, body: `email=${encodeURIComponent(MIRA)}&tier=team&billing=monthly` });
  assert.equal(res.status, 403);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signups')).n, 0);
});

test('a sign-up whose request died before its payment page was recorded can be taken up again, once', async () => {
  const b = world.browser();
  // What a request that died leaves behind: a sign-up with no payment page.
  await world.run("INSERT INTO signups (id, email, company, tier, billing, yomli_experts, quote, attempt, attempt_at, state, created_at, updated_at) VALUES ('su_leftbehind00001', ?, '', 'team', 'monthly', 1, '{}', 1, ?, 'new', ?, ?)", MIRA, now(), now(), now());
  const tooSoon = await b.signUp();
  assert.equal(tooSoon.status, 409, 'for half a minute it counts as being opened by another request');
  assert.equal(standIn.sessions.size, 0);

  await world.run("UPDATE signups SET attempt_at = attempt_at - 120");
  const results = await Promise.all([b.signUp(), b.signUp()]);
  assert.ok(results.some((r) => r.status === 303));
  assert.equal([...standIn.sessions.values()].filter((s) => s.status === 'open').length, 1);
  assert.equal((await world.one('SELECT attempt FROM signups')).attempt, 2);
});

test('more open payment pages than the timer takes in one round: a paid one behind them still gets its account', async () => {
  standIn.state.hold = true;
  // 27 clients, each at their own desk: forms are counted for each network address.
  let last;
  for (let i = 0; i < 27; i += 1) last = await world.browser().signUp({ email: `client${i}@many-clients.example`, tier: 'solo', yomli_experts: 0 });
  // The newest of them pays, its events are lost, and the client is gone.
  await standIn.pay(sessionIdFrom(last.location));
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600 - (27 - rowid)');
  await world.tick();
  await world.tick();
  assert.equal((await world.counts()).accounts, 1, 'within two rounds, not after the 26 older pages have run out');
  assert.equal((await world.one('SELECT email FROM accounts')).email, 'client26@many-clients.example');
});

test('a bank payment that never arrives, and whose failure we were never told: after two weeks the address is free and a person is told', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world, { paysBy: 'bank' });
  const b = world.browser();
  assert.equal((await b.signUp()).location, `/sign-up/done?session=${sessionId}`, 'while it waits, no second payment is opened');
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'open', 'a young one waits');

  standIn.sessions.get(sessionId).created -= 15 * 86400;
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');
  assert.equal((await world.one('SELECT kind FROM attention')).kind, 'payment_never_arrived');
  assert.deepEqual(await world.counts(), { ...NOTHING, attention: 1 });
  assert.equal((await b.signUp()).status, 303);
  // If the money does come after all, the account is still made.
  await standIn.deliverHeld(() => []);
  standIn.state.hold = false;
  await standIn.settleBank(sessionId, true);
  assert.equal((await world.counts()).accounts, 1);
});

test('a paid page that cannot become an account: a person is told, and the client is not led to pay again', async () => {
  standIn.state.hold = true;
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  await standIn.pay(sessionId);
  standIn.sessions.get(sessionId).paid_email = null;       // Stripe reports no address for the payer
  await standIn.deliverHeld();
  assert.deepEqual(await world.counts(), { ...NOTHING, attention: 1 });
  assert.equal((await world.one('SELECT kind FROM attention')).kind, 'paid_but_unusable');

  const again = await b.signUp();
  assert.equal(again.location, `/sign-up/done?session=${sessionId}`, 'no new payment page');
  const page = await b.get(again.location);
  assert.match(page.text, /You do not need to pay again/);
  assert.equal(standIn.sessions.size, 1);
});

test('a completed page on which nothing was due makes no account, and a person is told', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  standIn.sessions.get(sessionId).payment_status = 'no_payment_required';
  await standIn.deliverHeld();
  assert.deepEqual(await world.counts(), { ...NOTHING, attention: 1 });
  assert.equal((await world.one('SELECT kind FROM attention')).kind, 'nothing_was_due');
});

test('the prices change while a sign-up page is open: the client sees the new sum before anything is asked of Stripe', async () => {
  const b = world.browser();
  // The form still carries the old sum, or a plan that is gone.
  const stale = await b.signUp({ change: { shown: '100.100.monthly' } });
  assert.equal(stale.status, 409);
  assert.match(stale.text, /Our prices or plans changed while this page was open/);
  assert.match(stale.text, /Go to payment: \$5,900 today/);
  assert.ok(stale.text.includes(MIRA), 'the address they typed is kept');
  const gone = await b.signUp({ change: { tier: 'platinum' } });
  assert.equal(gone.status, 409);
  const none = await b.signUp({ change: { shown: '' } });
  assert.equal(none.status, 409);
  assert.equal(standIn.state.requests.length, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signups')).n, 0);
});

test('someone else starts a sign-up with a client\'s address: the account carries what the client typed, not the stranger', async () => {
  const stranger = world.browser();
  const seeded = await stranger.signUp({ email: MIRA, company: 'Not Her Company' });
  const mira = world.browser();
  const hers = await mira.signUp({ email: MIRA, company: 'Northgate Advisory' });
  assert.equal(hers.location, seeded.location, 'one payment page for one address');
  await mira.post(hers.location, { pays_by: 'card' });
  assert.equal((await world.one('SELECT company FROM accounts')).company, 'Northgate Advisory');
});

test('a form whose browser will not say where it comes from is refused', async () => {
  const post = (headers) => fetch(`${world.origin}/sign-in`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: `email=${encodeURIComponent(MIRA)}` });
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'cross-site', origin: world.origin })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'same-origin', origin: 'null' })).status, 200);
  assert.equal((await post({ origin: world.origin })).status, 200);
});

test('a body larger than a form or an event can be is cut off, whatever length it claims', async () => {
  const big = (bytes) => new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(`email=${'a'.repeat(bytes)}`)); controller.close(); } });
  // The Worker answers and stops reading while the body is still on its way. On a busy
  // machine the sender then sometimes sees the connection close before it has read the
  // answer ("fetch failed"). That is the cut-off too, but it shows no status, so the
  // body is sent again until an answer is read: the status is what is checked.
  const send = async (address, headers, bytes) => {
    for (let i = 0; i < 12; i += 1) {
      try { return await fetch(`${world.origin}${address}`, { method: 'POST', duplex: 'half', headers, body: big(bytes) }); } catch (error) { if (error?.message !== 'fetch failed') throw error; }
      await world.reset();
    }
    throw new Error('twelve tries, and the answer could not be read once');
  };
  const form = await send('/sign-in', { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin }, 200_000);
  assert.equal(form.status, 400);
  const event = await send('/stripe/webhook', { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=00' }, 900_000);
  assert.equal(event.status, 413);
});
