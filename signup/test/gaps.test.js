// The guards that had no test of their own: a review planted one fault into each line
// and all the tests still passed. Each test here fails when its guard is taken out.
// Then the mends that followed the same review: what happens when Stripe never answers
// or refuses at go-live, money that goes back, what waits for a person, how often a form
// may be sent, and the page behind "Back, without paying".
//
// Played against the Worker in Cloudflare's local runtime, with a door between it and
// the stand-in that can hold, fail or drop a call (see door.js).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startWorld, signUpAndPay, sessionIdFrom, linkMailedTo, hiddenFields, MIRA, JONAS } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { handle, needsAPerson, dealtWith } from '../src/app.js';
import { checkSignature } from '../src/signature.js';
import { checkSettings, quoteFor } from '../src/settings.js';
import { checkoutParams } from '../src/checkout.js';
import { cleanEmail } from '../src/util.js';
import raw from '../settings.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const account = () => world.one('SELECT * FROM accounts');
const notes = () => world.all('SELECT kind, ref, detail, closed_at FROM attention ORDER BY id');
const invoicesOf = (sub) => [...standIn.invoices.values()].filter((inv) => inv.subscription === sub);
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const createCalls = () => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
const feeCalls = (sub) => door.seen.filter((c) => c.method === 'POST' && c.url === `/v1/subscriptions/${sub}`);
const keyTurns = (sub) => feeCalls(sub).map((c) => c.key.split(':').pop());

// A client who has paid and is signed in.
async function client(options = {}) {
  const { browser: b, sessionId } = await signUpAndPay(world, options);
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, options.email || MIRA)).secret });
  const a = await account();
  return { b, sessionId, sub: a.stripe_subscription_id, customer: a.stripe_customer_id, id: a.id };
}

// The Worker's own settings, for running its code in this process on the same database.
const envHere = (more = {}) => ({
  DB: world.db, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: world.stripeOrigin, STRIPE_PAGES_ORIGIN: world.stripeOrigin,
  STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: world.webhookSecret, MAILER: 'stand-in', PUBLIC_ORIGIN: world.origin, ...more,
});

// ---- notices -------------------------------------------------------------------------------------

test('a notice that another delivery is still handling is answered "busy", and handled once that delivery is given up', async () => {
  standIn.state.hold = true;
  const b = world.browser();
  const started = await b.signUp();
  await standIn.pay(sessionIdFrom(started.location));
  const event = standIn.state.events.find((e) => e.type === 'checkout.session.completed');
  // Another delivery of the same notice took it a moment ago, and has not finished.
  await world.run("INSERT INTO stripe_events (id, type, state, claimed_at) VALUES (?, ?, 'working', ?)", event.id, event.type, now());
  const busy = await standIn.deliver(event);
  assert.equal(busy.status, 409, 'Stripe is asked to come back');
  assert.equal(busy.text, 'busy');
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 }, 'and nothing was done a second time');
  // A minute and more later that delivery is taken for dead, and the notice is handled.
  await world.run('UPDATE stripe_events SET claimed_at = claimed_at - 120 WHERE id = ?', event.id);
  assert.equal((await standIn.deliver(event)).status, 200);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
});

test('the time limit on a notice cannot be switched off: no limit, or a limit that is no number, refuses every notice', async () => {
  const secret = 'standin-signing-for-this-test';
  const body = '{"id":"evt_x"}';
  const t = 1_800_000_000;
  const header = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  assert.deepEqual(await checkSignature({ header, body, secrets: [secret], now: t }), { ok: true });
  // A notice signed this very second is the one a limit of 0 would let through.
  for (const tolerance of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, null, '300']) {
    assert.deepEqual(await checkSignature({ header, body, secrets: [secret], now: t, tolerance }), { ok: false, why: 'no tolerance set' }, String(tolerance));
  }
  assert.equal((await checkSignature({ header, body, secrets: [secret], now: t + 10 ** 9, tolerance: Number.NaN })).ok, false, 'an old notice with a limit that is no number');
});

// ---- what makes an account ----------------------------------------------------------------------

test('a payment page from the real-money side of Stripe is not taken by a trial set-up: no account, and a person is told', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  standIn.sessions.get(sessionId).livemode = true;       // the page stands on the other side of Stripe
  const paid = await b.post(started.location, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 1 });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [['wrong_mode', sessionId, { livemode: true }]]);
  const landing = await b.get(paid.location);
  assert.match(landing.text, /needs a person to look at it/);
  await world.tick();
  assert.equal((await world.counts()).accounts, 0, 'the timer does not take it either');
});

test('a client who paid less than the form showed gets the account, and a person is told the two sums', async () => {
  const b = world.browser();
  const started = await b.signUp({ tier: 'team' });
  const sessionId = sessionIdFrom(started.location);
  standIn.sessions.get(sessionId).amount_total = 500000;   // Stripe took less: a coupon set at Stripe, say
  await b.post(started.location, { pays_by: 'card' });
  const a = await account();
  assert.equal(a.paid_at_signup_cents, 500000);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [['paid_less_than_quoted', sessionId, { account: a.id, paid_cents: 500000, quoted_cents: 590000 }]]);
  // Paid in full, or more: nobody is called.
  await world.reset();
  const other = world.browser();
  const again = await other.signUp({ tier: 'team', email: JONAS });
  standIn.sessions.get(sessionIdFrom(again.location)).amount_total = 640000;   // with tax added, say
  await other.post(again.location, { pays_by: 'card' });
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
});

// ---- the subscription ----------------------------------------------------------------------------

for (const [status, kind] of [['paused', 'customer.subscription.paused'], ['incomplete_expired', 'customer.subscription.updated']]) {
  test(`a subscription that Stripe reports as "${status}" has ended: the policy of the settings file starts`, async () => {
    const { b, sub } = await client();
    standIn.subscriptions.get(sub).status = status;
    assert.equal((await standIn.deliver(standIn.makeEvent(kind, standIn.view.subscription(sub)))).status, 200);
    const a = await account();
    assert.equal(a.subscription_status, status);
    assert.ok(a.ended_at >= now() - 5, 'the day it ended is kept: the policy counts from it');
    assert.equal(a.ended_reason, status);
    const page = await b.get('/account');
    assert.match(page.text, /your subscription has stopped/);
    assert.match(page.text, /Editing is switched off/);
    assert.match(page.text, /Your site stays up until/);
  });
}

test('a slow, older reading of a subscription does not overwrite a newer one', { timeout: 30000 }, async () => {
  const { sub } = await client();
  assert.equal((await account()).subscription_status, 'trialing');
  // A first reading: Stripe has answered "trialing", and the answer is still on its way.
  door.rule({ name: 'old-reading', method: 'GET', path: new RegExp(`^/v1/subscriptions/${sub}$`), hold: true });
  const older = standIn.deliver(standIn.makeEvent('customer.subscription.updated', standIn.view.subscription(sub)));
  const held = await door.waitHeld('old-reading');
  assert.equal(JSON.parse(held.text).status, 'trialing');
  await sleep(1200);                                     // readings are told apart to the second
  // Meanwhile the client cancels, and that is read and written.
  await standIn.cancel(sub);
  assert.equal((await account()).subscription_status, 'canceled');
  // Now the old answer arrives.
  door.release(held);
  assert.equal((await older).status, 200);
  const a = await account();
  assert.equal(a.subscription_status, 'canceled', 'the newer reading stands');
  assert.ok(a.ended_at, 'and the day it ended is still there');
});

// ---- going live ----------------------------------------------------------------------------------

test('going live while a payment is overdue asks Stripe to start nothing: the fee is already running', async () => {
  const { b, sub } = await client();
  standIn.cardFails(sub);
  await standIn.renew(sub);                               // the days ran out, and the card failed
  assert.equal((await account()).subscription_status, 'past_due');
  const before = invoicesOf(sub).length;
  assert.equal((await b.post('/dev/site-live')).status, 303);
  assert.equal((await world.one('SELECT state FROM sites')).state, 'live');
  assert.equal(feeCalls(sub).length, 0, 'no call that would end a trial');
  assert.equal(invoicesOf(sub).length, before, 'and no second invoice');
  assert.equal((await account()).subscription_status, 'past_due');
  assert.equal((await world.counts()).attention, 0);
});

test('no answer at all at go-live, and Stripe never saw the call: the timer tries again under the SAME key, and one fee starts', async () => {
  const { b, sub } = await client();
  door.rule({ name: 'lost', method: 'POST', path: new RegExp(`^/v1/subscriptions/${sub}$`), drop: 'before' });
  assert.equal((await b.post('/dev/site-live')).status, 303);
  assert.equal((await world.one('SELECT state FROM sites')).state, 'live', 'the site is live whatever Stripe did');
  assert.equal((await account()).subscription_status, 'trialing');
  assert.equal((await world.one('SELECT fee_attempt AS n FROM sites')).n, 0, 'no answer is no reason for a new key: Stripe may still be at work on the first');
  await world.tick();
  assert.equal((await account()).subscription_status, 'active');
  assert.deepEqual(keyTurns(sub), ['0', '0'], 'both calls carry the same key');
  assert.equal(invoicesOf(sub).length, 2, 'the setup fee and one monthly fee');
  assert.equal((await world.counts()).attention, 0);
});

test('no answer at all at go-live, though Stripe did the work: nothing is asked twice, and one fee was started', async () => {
  const { b, sub } = await client();
  standIn.state.hold = true;                              // and every notice about it is lost too
  door.rule({ name: 'lost', method: 'POST', path: new RegExp(`^/v1/subscriptions/${sub}$`), drop: 'after' });
  assert.equal((await b.post('/dev/site-live')).status, 303);
  assert.equal((await account()).subscription_status, 'trialing', 'we have heard nothing');
  assert.equal(invoicesOf(sub).length, 2, 'Stripe has started the fee');
  assert.equal((await world.one('SELECT fee_attempt AS n FROM sites')).n, 0);
  await world.tick();                                     // the timer asks Stripe before it would call again
  await b.post('/dev/site-live');                         // and so does a second "went live"
  assert.equal((await account()).subscription_status, 'active');
  assert.deepEqual(keyTurns(sub), ['0'], 'the one call, under the one key');
  assert.equal(invoicesOf(sub).length, 2, 'still one monthly fee');
});

test('Stripe refuses to start the fee at go-live: a person is told once, each new try takes a new key, and the note closes when the fee starts', async () => {
  const { b, sub } = await client();
  // A refusal that will not pass by itself: a key that lacks the permission, say. (A
  // declined card is none: by Stripe's pages the call then goes through and the fee is
  // overdue. See "a card that fails when the fee starts" in second-look.test.js.)
  door.rule({ name: 'refused', method: 'POST', path: new RegExp(`^/v1/subscriptions/${sub}$`), fail: 403, type: 'invalid_request_error', code: 'permission_denied', always: true });
  await b.post('/dev/site-live');
  const site = await world.one('SELECT id, state, fee_attempt FROM sites');
  assert.deepEqual([site.state, site.fee_attempt], ['live', 1]);
  const a = await account();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail), n.closed_at]), [['fee_not_started', site.id, { account: a.id, status: 403, code: 'permission_denied' }, null]]);
  await world.tick();
  await world.tick();
  assert.deepEqual(keyTurns(sub), ['0', '1', '2'], 'a refusal is kept by Stripe under its key, so each try takes a new one');
  assert.equal((await notes()).length, 1, 'one note, however often Stripe refuses');
  assert.equal((await needsAPerson(envHere())).length, 1);
  // Whatever stood in the way is put right at Stripe.
  door.reset();
  await world.tick();
  assert.equal((await account()).subscription_status, 'active');
  assert.equal(invoicesOf(sub).length, 2);
  assert.ok((await notes())[0].closed_at, 'the note is closed: its reason is gone');
  assert.deepEqual(await needsAPerson(envHere()), []);
});

test('Stripe says "too many calls" at go-live: the call was not run, so the key stays and nobody is called', async () => {
  const { b, sub } = await client();
  door.rule({ name: 'too-many', method: 'POST', path: new RegExp(`^/v1/subscriptions/${sub}$`), fail: 429, type: 'rate_limit_error' });
  await b.post('/dev/site-live');
  assert.equal((await world.one('SELECT fee_attempt AS n FROM sites')).n, 0);
  await world.tick();
  assert.deepEqual(keyTurns(sub), ['0', '0']);
  assert.equal((await account()).subscription_status, 'active');
  assert.equal((await world.counts()).attention, 0);
});

// ---- the sum -------------------------------------------------------------------------------------

test('with the deposit switched on, Stripe is asked for the deposit and not for the whole setup fee', () => {
  const changed = structuredClone(raw);
  changed.setup_fee.deposit.on = true;
  const s = checkSettings(changed);
  const { quote } = quoteFor({ tier: 'team', billing: 'monthly', yomli_experts: 1 }, s);
  const asked = checkoutParams({ signup: { id: 'su_x', email: MIRA, attempt_at: now() }, quote, settings: s, origin: 'https://app.example' });
  assert.equal(asked.line_items[0].price_data.unit_amount, 150000, 'the deposit');
  assert.match(asked.line_items[0].price_data.product_data.name, /deposit/);
  assert.equal(asked.line_items.filter((l) => !l.price_data.recurring).reduce((sum, l) => sum + l.price_data.unit_amount * l.quantity, 0), quote.due_today_cents, 'what is charged today is what the form showed');
});

// ---- one payment page ----------------------------------------------------------------------------

test('another plan is chosen and the old payment page cannot be closed: no new page is opened', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  const oldPage = sessionIdFrom(first.location);
  door.rule({ name: 'close-fails', method: 'POST', path: /\/expire$/, fail: 503, always: true });
  const second = await b.signUp({ tier: 'firm' });
  assert.equal(second.status, 503);
  assert.match(second.text, /Nothing was charged/);
  assert.equal(second.location, null);
  assert.equal(createCalls().length, 1, 'Stripe was not asked for a second page');
  assert.deepEqual(openPages().map((s) => s.id), [oldPage]);
  assert.deepEqual(await world.all('SELECT state, tier, stripe_session_id FROM signups'), [{ state: 'open', tier: 'team', stripe_session_id: oldPage }]);
  // Stripe is back: now the old page is closed first, and then the new one opens.
  door.reset();
  const third = await b.signUp({ tier: 'firm' });
  assert.equal(third.status, 303);
  assert.equal(standIn.sessions.get(oldPage).status, 'expired');
  assert.equal(openPages().length, 1);
});

test('a payment page or a billing page whose address is not Stripe\'s: no browser is sent there, and the page is closed', async () => {
  const b = world.browser();
  const form = hiddenFields((await b.get('/sign-up?tier=team&billing=monthly')).text, '/sign-up');
  const calls = [];
  // Something between us and Stripe answers with a page of its own.
  const strangeStripe = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    if (init.method === 'POST' && path === '/v1/checkout/sessions') return Response.json({ id: 'cs_test_fromElsewhere', object: 'checkout.session', status: 'open', url: 'https://pay.elsewhere.example/c/pay/cs_test_fromElsewhere', expires_at: now() + 3600 });
    if (init.method === 'POST' && path === '/v1/billing_portal/sessions') return Response.json({ id: 'bps_fromElsewhere', object: 'billing_portal.session', url: 'https://billing.elsewhere.example/p/session/x' });
    if (path.endsWith('/expire')) return Response.json({ id: 'cs_test_fromElsewhere', object: 'checkout.session', status: 'expired' });
    return new Response('{}', { status: 404 });
  };
  const sent = await handle(new Request(`${world.origin}/sign-up`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin },
    body: new URLSearchParams({ ...form, email: MIRA, company: '' }).toString(),
  }), envHere(), { fetch: strangeStripe, log() {} });
  assert.equal(sent.status, 503);
  assert.equal(sent.headers.get('location'), null);
  assert.equal((await sent.text()).includes('elsewhere.example'), false);
  assert.deepEqual(calls, ['POST /v1/checkout/sessions', 'POST /v1/checkout/sessions/cs_test_fromElsewhere/expire'], 'the page is closed, not left open');
  assert.deepEqual(await world.all('SELECT state, stripe_session_id FROM signups'), [{ state: 'failed', stripe_session_id: null }]);

  // The billing button of a signed-in client.
  await world.reset();
  const { b: signedIn } = await client();
  const cookie = [...signedIn.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const billing = await handle(new Request(`${world.origin}/account/billing`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin, cookie }, body: '' }), envHere(), { fetch: strangeStripe, log() {} });
  assert.equal(billing.status, 503);
  assert.equal(billing.headers.get('location'), null);
  assert.equal((await billing.text()).includes('elsewhere.example'), false);
});

// ---- addresses -----------------------------------------------------------------------------------

test('an address typed in capital letters is one client: kept in small letters, and signed in either way', async () => {
  const typed = 'Mira.Okafor@Northgate-Advisory.EXAMPLE';
  const b = world.browser();
  const started = await b.signUp({ email: typed });
  assert.equal(started.status, 303);
  assert.equal((await world.one('SELECT email FROM signups')).email, MIRA);
  assert.equal(standIn.sessions.get(sessionIdFrom(started.location)).customer_email, MIRA, 'Stripe is given the same form');
  // The same client, typed otherwise, in another tab: the same page, not a second one.
  assert.equal((await world.browser().signUp({ email: MIRA.toUpperCase() })).location, started.location);
  assert.equal(createCalls().length, 1);
  await b.post(started.location, { pays_by: 'card' });
  assert.equal((await account()).email, MIRA);
  await world.run('DELETE FROM outbox');
  assert.equal((await world.browser().post('/sign-in', { email: `  ${typed}  ` })).status, 200);
  assert.deepEqual(await world.all('SELECT to_address FROM outbox'), [{ to_address: MIRA }]);
});

test('an address whose domain is not in plain Latin letters is taken, in the form that mail and Stripe use for it', async () => {
  // Checked here in this process and below in the Worker's own runtime: both must agree.
  assert.equal(cleanEmail('Anna@Bücher-Haus.example'), 'anna@xn--bcher-haus-9db.example');
  assert.equal(cleanEmail('anna@xn--bcher-haus-9db.example'), 'anna@xn--bcher-haus-9db.example');
  assert.equal(cleanEmail('ilya@пример.example'), 'ilya@xn--e1afmkfd.example');
  for (const bad of ['anna@bücher', 'anna@bücher.example:25', 'anna@bücher.example/x', 'anna@bücher.example?x', 'anna@bü cher.example', 'anna@user:pw@bücher.example', 'anna@[::1]', 'anna@bücher..example', 'anna@.bücher.example', `anna@${'ü'.repeat(70)}.example`]) {
    assert.equal(cleanEmail(bad), null, bad);
  }
  const b = world.browser();
  const started = await b.signUp({ email: 'Anna@Bücher-Haus.example' });
  assert.equal(started.status, 303, started.text.slice(0, 200));
  assert.equal((await world.one('SELECT email FROM signups')).email, 'anna@xn--bcher-haus-9db.example');
  // Typed in the other form, it is the same client and the same page.
  assert.equal((await world.browser().signUp({ email: 'anna@xn--bcher-haus-9db.example' })).location, started.location);
  await b.post(started.location, { pays_by: 'card' });
  assert.equal((await account()).email, 'anna@xn--bcher-haus-9db.example');
  assert.ok(await linkMailedTo(world, 'anna@xn--bcher-haus-9db.example'));
});

// ---- how often a form may be sent ------------------------------------------------------------------

// The count starts anew when a stretch of time ends, by the clock. A test that counts must
// not straddle that moment: within a few seconds of it, it waits until it has passed.
async function clearOfTheTurn(seconds) {
  const left = seconds - (Date.now() / 1000) % seconds;
  if (left < 6) await sleep((left + 0.5) * 1000);
}

test('one visitor may send a form twenty times in ten minutes; then they are asked to wait, and Stripe is asked for nothing', { timeout: 60000 }, async () => {
  await clearOfTheTurn(600);
  const b = world.browser();
  for (let i = 0; i < 20; i += 1) assert.equal((await b.post('/sign-in', { email: `nobody${i}@elsewhere.example` })).status, 200, `send ${i + 1}`);
  const over = await b.post('/sign-in', { email: MIRA });
  assert.equal(over.status, 429);
  assert.match(over.text, /Too many tries/);
  assert.match(over.text, /Nothing was charged by this page/);
  const wait = Number(over.headers.get('retry-after'));
  assert.ok(wait >= 1 && wait <= 600, `the answer says how long to wait: ${wait} s`);
  // The sign-up form is counted with the others: no payment page is asked of Stripe.
  const signUp = await b.signUp({ email: MIRA });
  assert.equal(signUp.status, 429);
  assert.equal(createCalls().length, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signups')).n, 0);
  // Another visitor is not held up.
  const other = world.browser();
  assert.equal((await other.signUp({ email: MIRA })).status, 303);
  // What is kept is a count under a fingerprint, not the visitor's address.
  const rows = await world.all('SELECT who, n FROM form_sends ORDER BY n DESC');
  assert.equal(rows[0].n, 22);
  for (const row of rows) { assert.match(row.who, /^[0-9a-f]{32}$/); assert.equal(row.who.includes('203.0.113'), false); }
  // The next stretch of time starts a new count, and the timer clears the old ones.
  await world.run('UPDATE form_sends SET period = period - 1');
  assert.equal((await b.post('/sign-in', { email: MIRA })).status, 200);
  await world.run('UPDATE form_sends SET period = period - 5');
  await world.tick();
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM form_sends')).n, 0);
});

test('Stripe\'s notices are not counted as forms: thirty in a row are all taken', async () => {
  for (let i = 0; i < 30; i += 1) {
    const event = standIn.makeEvent('invoice.created', { id: `in_none${i}`, object: 'invoice' });
    assert.equal((await standIn.deliver(event)).status, 200);
  }
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM form_sends')).n, 0);
});

test('the limit is a setting: with two sends allowed, the third waits', async () => {
  const changed = structuredClone(raw);
  changed.forms = { sends_at_most: 2, within_minutes: 1 };
  const send = () => handle(new Request(`${world.origin}/sign-in`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin, 'cf-connecting-ip': '198.51.100.77' }, body: 'email=nobody%40elsewhere.example' }), envHere(), { settings: checkSettings(changed), log() {} });
  await clearOfTheTurn(60);
  assert.deepEqual([(await send()).status, (await send()).status, (await send()).status], [200, 200, 429]);
});

// ---- the page behind "Back, without paying" ---------------------------------------------------------

test('"Nothing was charged" is said only where it is known: not for a sign-up that has been paid, and not when Stripe cannot be asked', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const signupId = (await world.one('SELECT id FROM signups')).id;
  const back = () => b.get(`/sign-up/back?signup=${signupId}`);

  // Stripe cannot be asked: the page claims nothing, and offers no way back to a page it could not check.
  door.rule({ name: 'down', method: 'GET', path: /^\/v1\/checkout\/sessions\//, fail: 503 });
  const unsure = await back();
  assert.equal(unsure.status, 200);
  assert.match(unsure.text, /<h1>You left the payment page<\/h1>/);
  assert.match(unsure.text, /If you left the payment page before paying, nothing was charged/);
  assert.equal(/No account was made, and no money has moved/.test(unsure.text), false);
  assert.equal(/Back to the payment page/.test(unsure.text), false);

  // Paid in another tab, every notice lost: the page finds the payment and says so.
  standIn.state.hold = true;
  await standIn.pay(sessionIdFrom(started.location));
  const found = await back();
  assert.equal(found.status, 303);
  assert.equal(found.location, `/sign-up/done?session=${sessionIdFrom(started.location)}`);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });

  // And from then on.
  const after = await back();
  assert.equal(after.status, 200);
  assert.match(after.text, /This sign-up is paid/);
  assert.match(after.text, /You do not need to pay again/);
  assert.equal(/Nothing was charged|no money has moved|Back to the payment page|Start again/.test(after.text), false);

  // A sign-up nobody knows: nothing is claimed either way.
  const unknown = await b.get('/sign-up/back?signup=su_nobodyKnowsThisOne00');
  assert.match(unknown.text, /<h1>You left the payment page<\/h1>/);
  assert.match(unknown.text, /Start again/);
});

test('a bank payment on its way is not told "nothing was charged", and a page that ran out is', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const signupId = (await world.one('SELECT id FROM signups')).id;
  await b.post(started.location, { pays_by: 'bank' });
  const waiting = await b.get(`/sign-up/back?signup=${signupId}`);
  assert.equal(waiting.status, 303);
  assert.match((await b.get(waiting.location)).text, /We are waiting for your payment/);

  await world.reset();
  const other = world.browser();
  const again = await other.signUp({ email: JONAS });
  const otherId = (await world.one('SELECT id FROM signups')).id;
  await standIn.expire(sessionIdFrom(again.location));
  const ranOut = await other.get(`/sign-up/back?signup=${otherId}`);
  assert.match(ranOut.text, /<h1>Nothing was charged<\/h1>/);
  assert.match(ranOut.text, /Start again/);
  assert.equal(/Back to the payment page/.test(ranOut.text), false);
});

// ---- money that goes back ------------------------------------------------------------------------

test('a refund of a client\'s payment is noted for a person, once for each new total, and the account is left as it is', async () => {
  const { b, sessionId, id } = await client();
  const charge = standIn.sessions.get(sessionId) && [...standIn.charges.values()][0];
  assert.equal(charge.amount, 590000);
  await standIn.refund(sessionId, { amount: 100000 });
  await standIn.refund(sessionId);                        // and then the rest
  assert.deepEqual(standIn.state.deliveries.filter((d) => d.type === 'charge.refunded').map((d) => d.status), [200, 200]);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [
    ['money_refunded', `${charge.id}:100000`, { account: id, charge: charge.id, refunded_cents: 100000, of_cents: 590000, in_full: false }],
    ['money_refunded', `${charge.id}:590000`, { account: id, charge: charge.id, refunded_cents: 590000, of_cents: 590000, in_full: true }],
  ]);
  // The same notice again adds nothing.
  await standIn.deliver(standIn.state.events.findLast((e) => e.type === 'charge.refunded'));
  assert.equal((await notes()).length, 2);
  // No rule is set for what a refund does to an account, so it does nothing by itself.
  const a = await account();
  assert.deepEqual([a.subscription_status, a.ended_at], ['trialing', null]);
  assert.match((await b.get('/account')).text, /Signed in as/);
});

test('a dispute by the client\'s bank is noted when it opens and when it closes, with what Stripe says of it', async () => {
  const { sessionId, id } = await client();
  const charge = [...standIn.charges.values()][0];
  const dispute = await standIn.dispute(sessionId, { reason: 'product_not_received' });
  await standIn.closeDispute(dispute.id, 'lost');
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [
    ['payment_disputed', dispute.id, { account: id, charge: charge.id, amount_cents: 590000, status: 'needs_response', reason: 'product_not_received' }],
    ['dispute_closed', dispute.id, { account: id, charge: charge.id, amount_cents: 590000, status: 'lost', reason: 'product_not_received' }],
  ]);
  assert.equal((await account()).ended_at, null);
});

test('money that went back on another product of the same Stripe account is passed over', async () => {
  await client();
  standIn.charges.set('ch_anotherProduct', { id: 'ch_anotherProduct', customer: 'cus_anotherProduct', amount: 4200, amount_refunded: 4200, disputed: false, currency: 'usd', created: now() });
  const told = await standIn.deliver(standIn.makeEvent('charge.refunded', { id: 'ch_anotherProduct', object: 'charge', customer: 'cus_anotherProduct', amount_refunded: 4200 }));
  assert.equal(told.status, 200);
  // The notice's own copy is not believed: a charge Stripe does not know makes no note of a refund.
  const made = await standIn.deliver(standIn.makeEvent('charge.refunded', { id: 'ch_madeUp', object: 'charge', customer: (await account()).stripe_customer_id, amount_refunded: 590000, refunded: true }));
  assert.equal(made.status, 200);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['money_went_back_unread', 'ch_madeUp']], 'only "look in Stripe", for the one that could not be read');
});

test('a key that may not read charges: the notice is still taken, and a person is told to look in Stripe', async () => {
  const { sessionId } = await client();
  const charge = [...standIn.charges.values()][0];
  door.rule({ name: 'no-permission', method: 'GET', path: /^\/v1\/charges\//, fail: 403, type: 'invalid_request_error', always: true });
  await standIn.refund(sessionId);
  assert.deepEqual(standIn.state.deliveries.filter((d) => d.type === 'charge.refunded').map((d) => d.status), [200], 'not sent again for three days');
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail)]), [['money_went_back_unread', charge.id, { event: 'charge.refunded', status: 403 }]]);
  // Stripe being down is another matter: the notice is sent again.
  await world.run('DELETE FROM attention');
  door.reset();
  door.rule({ name: 'down', method: 'GET', path: /^\/v1\/charges\//, fail: 503 });
  assert.equal((await standIn.deliver(standIn.makeEvent('charge.refunded', standIn.view.session(sessionId) && { id: charge.id, object: 'charge' }))).status, 500);
  assert.equal((await notes()).length, 0);
});

// ---- what waits for a person -------------------------------------------------------------------------

test('what waits for a person is counted in the log on every round of the timer, listed with plain words, and stays until someone closes it', async () => {
  const { sessionId } = await client();
  await standIn.refund(sessionId, { amount: 5000 });
  // Only the lines of this test's own rounds are read: the log is one for the whole
  // file, and earlier tests wrote such lines too. A line names the time of the oldest
  // open note, and this test's note is the only one in the database.
  const from = world.logs.length;
  const mine = `"oldest_at":${(await world.one('SELECT created_at AS at FROM attention')).at}`;
  const counted = () => world.logs.slice(from).filter((line) => line.includes('"needs_a_person":"open notes"') && line.includes(mine));
  await world.tick();
  for (let i = 0; i < 100 && counted().length < 1; i += 1) await sleep(20);
  assert.equal(counted().length, 1, 'said in the first round');
  await world.tick();
  for (let i = 0; i < 100 && counted().length < 2; i += 1) await sleep(20);
  assert.equal(counted().length, 2, 'and again in the second: on every round, not once');
  for (const line of counted()) assert.match(line, /"count":1/);

  const list = await needsAPerson(envHere());
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'money_refunded');
  assert.match(list[0].what, /refunded.*The account and its site are unchanged/);
  const page = await world.browser().get('/dev/attention');
  assert.equal(page.status, 200);
  assert.match(page.text, /Money of a client with an account was refunded/);

  assert.equal(await dealtWith(envHere(), list[0].id), true);
  assert.equal(await dealtWith(envHere(), list[0].id), false, 'closed once');
  assert.deepEqual(await needsAPerson(envHere()), []);
  assert.match((await world.browser().get('/dev/attention')).text, /Nothing is waiting/);
  assert.equal((await world.counts()).attention, 1, 'a closed note is kept, not deleted');
});

test('with an address for it set, new notes are mailed to the person who looks: one mail, once, naming no client', async () => {
  const other = await startWorld({ env: { ATTENTION_MAIL_TO: 'Office@Owner-Firm.example' } });
  try {
    const { sessionId } = await signUpAndPay(other, { email: MIRA });
    await other.standIn.refund(sessionId, { amount: 5000 });
    const dispute = await other.standIn.dispute(sessionId);
    await other.run('DELETE FROM outbox');
    assert.equal((await other.tick()).outcome, 'ok');
    const mails = await other.all('SELECT to_address, subject, body FROM outbox');
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to_address, 'office@owner-firm.example');
    assert.match(mails[0].subject, /2 things wait for a person/);
    assert.match(mails[0].body, /refunded/);
    assert.match(mails[0].body, new RegExp(dispute.id));
    assert.equal(mails[0].body.includes(MIRA), false, 'the mail names no client');
    assert.equal(/sign-in\/link/.test(mails[0].body), false, 'and carries no link');
    await other.tick();
    assert.equal((await other.one('SELECT COUNT(*) AS n FROM outbox')).n, 1, 'not mailed again on the next round');
    await other.standIn.closeDispute(dispute.id, 'lost');
    await other.tick();
    const next = await other.all('SELECT subject FROM outbox ORDER BY id');
    assert.equal(next.length, 2);
    assert.match(next[1].subject, /one thing waits for a person/);
  } finally { await other.stop(); }
});
