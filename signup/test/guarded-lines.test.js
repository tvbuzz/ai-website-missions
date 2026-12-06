// Twenty-seven lines of sign-up that a review could break, one at a time, with every
// test still passing; and three small mends that the same review asked for. The code was
// right in each of the twenty-seven; now a test fails when one is broken.
//
// Twenty-five tests below were first written by that review, as trials beside it, and
// are taken over here as they ran there. Two lines it checked by reading only have a
// test of their own; so does each mend. Which test guards which line:
//
//   the fee counts as started when it is billed and overdue, not only paid      the fee starts, overdue, between ...
//   a reading closes that client's note, and only "fee could not be started"     two clients are refused ...; a fee that starts closes ...
//   refused, then unreadable: the note stands and the caller gets the refusal    go-live refused, and the reading ... (two tests)
//   a dispute's state, not the notice, says open or closed; won is over          a dispute that was won ...
//   a kept notice of money back: kept while Stripe fails, three days not three
//     hours, not made young by a repeat, a repeat taken, no customer set aside   a refund told of before its account ...; told of twice ...; a charge with no customer ...
//   "back to the payment page" and the billing form are counted                  after twenty forms ...; once a visitor has sent too many forms ...
//   closing refused and the old page open: no new page, not the "paid" page     a change of plan: Stripe refuses to close ...
//   "back" for a closed sign-up asks about the account and a paid sign-up        the page for a closed sign-up says "paid ..."
//   "back" takes a newer sign-up only if its page is open                        ... whose newer sign-up has run out too
//   the tools open only under this machine's address                             the tools open only under ...
//   after "too many calls" at a closing, the page is not read in that round      a written-down page whose closing meets ... (429)
//   a written-down page that Stripe will neither close nor show is kept          a written-down page whose closing and reading ...
//   closed notes in front do not keep an open one from the mail                  twenty-five notes that a person closed ...
//   the service for real money notes real money back                            the service for real money ...
//   the last check before a link refuses an address with a path                  the last check before a link ...
//   no way back with less than a minute left on the page                         "Back, without paying" with 45 seconds left ...
//   a taken-over sign-up takes the new number of experts                         a hanging sign-up taken over ...
//
// The three mends:
//   1  a bank payment given up after two weeks may still arrive: no back page of that
//      address offers a new payment, whichever sign-up the client comes back from, and
//      even beside a page already open; after the bank's own "no", "Start again" is back
//   2  a kept notice of money back for a client of ours that Stripe will not let us read
//      for three days becomes a note; one of a second payment (a customer at Stripe with
//      no account of its own) is noted against the client's account; only a customer who
//      is ours by no record is let go, and the log counts it; a spoiled note does not
//      stop the timer
//   3  a "fee could not be started" note is mailed only once it is a minute old, so that
//      a round of the timer between the refusal and the reading after it cannot mail a
//      note that the reading is about to close
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js), and in this process on the same database where a
// test plays Stripe's answers itself. Every person and address is made up (.example, and
// the network ranges kept for examples).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startWorld, signUpAndPay, sessionIdFrom, linkMailedTo, MIRA, JONAS } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { handle, tick, wentLive, needsAPerson, dealtWith } from '../src/app.js';
import { handleEvent, FEE_NOTE_HELD_SECONDS } from '../src/accounts.js';
import { requestLink, sendWelcome } from '../src/signin.js';
import { standInMailer } from '../src/mail.js';
import { settings } from '../src/settings.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const OFFICE = 'office@northgate-advisory.example';
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = () => world.all('SELECT id, kind, ref, detail, told_at, closed_at FROM attention ORDER BY id');
const mailsTo = (address) => world.all('SELECT subject, body FROM outbox WHERE to_address = ? ORDER BY id', address);
const invoicesOf = (sub) => [...standIn.invoices.values()].filter((inv) => inv.subscription === sub);
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const createCalls = () => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
const feeCallsAtStripe = (sub) => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`);
const feeCallsAtDoor = (sub) => door.seen.filter((c) => c.method === 'POST' && c.url === `/v1/subscriptions/${sub}`);
const waiting = () => world.all('SELECT object_id, type, customer, noted_at FROM money_back_waiting ORDER BY object_id');
const feeCall = (sub) => new RegExp(`^/v1/subscriptions/${sub}$`);
const chargeOf = (sessionId) => standIn.charges.get(standIn.invoices.get(standIn.sessions.get(sessionId).invoice).charge);
const CREATE = /^\/v1\/checkout\/sessions$/;

async function client(options = {}) {
  const { browser: b, sessionId } = await signUpAndPay(world, options);
  const email = options.email || MIRA;
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, email)).secret });
  const a = await world.one('SELECT * FROM accounts WHERE email = ?', email);
  const site = await world.one('SELECT id FROM sites WHERE account_id = ?', a.id);
  return { b, sessionId, sub: a.stripe_subscription_id, customer: a.stripe_customer_id, id: a.id, site: site.id };
}

const envHere = (more = {}) => ({
  DB: world.db, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: world.stripeOrigin, STRIPE_PAGES_ORIGIN: world.stripeOrigin,
  STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: world.webhookSecret, MAILER: 'stand-in', PUBLIC_ORIGIN: world.origin, ...more,
});

// ---- a second go-live call while the first is truly still running at Stripe ---------------------
// The module's own tests play a 409 that the door makes up, or one that timing may or may
// not bring. Here the first call is kept running at the stand-in for certain: its notices
// go to a receiver that waits before it passes them on. The second call has asked "in a
// trial?" before, and sends its call while the first runs.
test('a second go-live call that arrives while the first is still running at Stripe: answered 409 there, same key, no new key, no note, one monthly fee', async () => {
  const { sub, site } = await client();
  const slow = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    await sleep(900);
    const passed = await fetch(`${world.origin}/stripe/webhook`, { method: 'POST', headers: { 'content-type': req.headers['content-type'], 'stripe-signature': req.headers['stripe-signature'] }, body: Buffer.concat(chunks) });
    res.writeHead(passed.status); res.end(await passed.text());
  });
  await new Promise((resolve) => slow.listen(0, '127.0.0.1', resolve));
  standIn.setReceiver(`http://127.0.0.1:${slow.address().port}`);
  try {
    // The second caller: asks its question at once, then holds its call until told.
    let letGo; const gate = new Promise((resolve) => { letGo = resolve; });
    let asked; const hasAsked = new Promise((resolve) => { asked = resolve; });
    const heldLine = async (url, init) => {
      if (init.method === 'POST' && String(url).endsWith(`/v1/subscriptions/${sub}`)) { asked(); await gate; }
      return fetch(url, init);
    };
    const second = wentLive(envHere(), site, { fetch: heldLine, log() {} }).then((value) => ({ value }), (error) => ({ error }));
    await hasAsked;                                           // Stripe told it "in a trial"; its call waits
    const first = wentLive(envHere(), site, { log() {} }).then((value) => ({ value }), (error) => ({ error }));
    for (let i = 0; i < 300 && feeCallsAtStripe(sub).length === 0; i += 1) await sleep(10);
    assert.equal(feeCallsAtStripe(sub).length, 1, 'the first call is at Stripe');
    await sleep(100);
    letGo();                                                  // the second call goes out while the first runs
    const [one, two] = await Promise.all([first, second]);

    assert.deepEqual(one.value, { result: 'fee_started' }, JSON.stringify(one.error?.message));
    assert.equal(two.error?.status, 409, `the second call met the running first: ${JSON.stringify(two.value)}`);
    assert.equal(two.error?.code, 'idempotency_key_in_use');
    const calls = feeCallsAtStripe(sub);
    assert.deepEqual(calls.map((c) => c.idempotencyKey), [`site-live:${site}:0`, `site-live:${site}:0`], 'both under the one key');
    assert.equal((await world.one('SELECT fee_attempt FROM sites WHERE id = ?', site)).fee_attempt, 0, 'no new key was begun');
    assert.deepEqual(await notes(), [], 'no note: nothing was refused');
    assert.equal(invoicesOf(sub).length, 2, 'the setup fee and one monthly fee');
    // The timer afterwards: nothing to do, and still one fee.
    await world.tick();
    await world.tick();
    assert.equal(invoicesOf(sub).length, 2);
    assert.equal(feeCallsAtStripe(sub).length, 2, 'the timer asked for no third call');
    assert.equal((await world.one('SELECT subscription_status AS s FROM accounts')).s, 'active');
  } finally {
    standIn.setReceiver(`${world.origin}/stripe/webhook`);
    slow.closeAllConnections?.(); await new Promise((resolve) => slow.close(resolve));
  }
});

// ---- refused again and again, then let through ---------------------------------------------------
test('go-live refused three times, then let through: a new key each time, one note that closes, and one monthly fee in all', async () => {
  const { b, sub, site } = await client();
  door.rule({ name: 'refused', method: 'POST', path: feeCall(sub), fail: 402, type: 'card_error', code: 'card_declined', always: true });
  await b.post('/dev/site-live');
  await world.tick();
  await world.tick();
  assert.deepEqual(feeCallsAtDoor(sub).map((c) => c.key), [0, 1, 2].map((n) => `site-live:${site}:${n}`));
  assert.equal(feeCallsAtStripe(sub).length, 0, 'none of them reached Stripe');
  let all = await notes();
  assert.deepEqual(all.map((n) => [n.kind, n.ref, n.closed_at]), [['fee_not_started', site, null]]);
  assert.equal(invoicesOf(sub).length, 1, 'only the setup fee so far');

  door.reset();
  await world.tick();
  assert.deepEqual(feeCallsAtDoor(sub).map((c) => c.key), [`site-live:${site}:3`]);
  all = await notes();
  assert.equal(all.length, 1);
  assert.ok(all[0].closed_at, 'the note closes when the fee starts');
  assert.equal(invoicesOf(sub).length, 2);
  await world.tick();
  await b.post('/dev/site-live');
  assert.equal(invoicesOf(sub).length, 2, 'told again and timed again: still one monthly fee');
  assert.equal(feeCallsAtDoor(sub).length, 1, 'and Stripe was not asked to start it again');
});

// ---- refused, and then Stripe cannot be read ----------------------------------------------------
test('go-live refused, and the reading that follows fails: the note stands, a new key is taken, no fee; the next round starts the fee once and closes the note', async () => {
  const { b, sub, site } = await client();
  door.rule({ name: 'question', method: 'GET', path: feeCall(sub) });                                  // "in a trial?" passes
  door.rule({ name: 'refused', method: 'POST', path: feeCall(sub), fail: 403, type: 'invalid_request_error', code: 'made_up_reason' });
  door.rule({ name: 'reading-fails', method: 'GET', path: feeCall(sub), fail: 500 });
  await b.post('/dev/site-live');
  assert.deepEqual(door.seen.filter((c) => c.rule).map((c) => c.rule), ['question', 'refused', 'reading-fails']);
  const [note] = await notes();
  assert.deepEqual([note.kind, note.ref, note.closed_at, JSON.parse(note.detail).status], ['fee_not_started', site, null, 403]);
  assert.equal((await world.one('SELECT fee_attempt FROM sites WHERE id = ?', site)).fee_attempt, 1);
  assert.equal(invoicesOf(sub).length, 1);
  assert.equal((await world.one('SELECT subscription_status AS s FROM accounts')).s, 'trialing');

  door.reset();
  await world.tick();
  assert.equal(invoicesOf(sub).length, 2);
  assert.ok((await notes())[0].closed_at);
  await world.tick();
  assert.equal(invoicesOf(sub).length, 2);
});

// ---- the reading closes this client's note and nobody else's -------------------------------------
test('two clients are refused; one fee then starts: that client\'s note closes, the other\'s stays open', async () => {
  const mira = await client();
  const jonas = await client({ email: JONAS, company: 'Harbour Lane' });
  door.rule({ name: 'refused-m', method: 'POST', path: feeCall(mira.sub), fail: 403, always: true });
  door.rule({ name: 'refused-j', method: 'POST', path: feeCall(jonas.sub), fail: 403 });
  await mira.b.post('/dev/site-live');
  await jonas.b.post('/dev/site-live');
  assert.deepEqual((await notes()).map((n) => [n.ref, n.closed_at]), [[mira.site, null], [jonas.site, null]]);
  await world.tick();                                        // Jonas's call passes now, Mira's is refused again
  const after = await notes();
  assert.equal(after.find((n) => n.ref === mira.site).closed_at, null, 'the client whose fee did not start keeps the note');
  assert.ok(after.find((n) => n.ref === jonas.site).closed_at);
  assert.equal(invoicesOf(mira.sub).length, 1);
  assert.equal(invoicesOf(jonas.sub).length, 2);
});

// ---- a kept notice of money back, and Stripe down when the timer reads it -------------------------
test('a refund told of before its account exists, with Stripe failing at the timer\'s reading: the notice is kept, and noted once Stripe answers', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  await standIn.refund(sessionId, { amount: 5000 });
  const charge = [...standIn.charges.values()][0];
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded'));
  await standIn.deliverHeld();                               // the payment's notices: the account is made
  assert.equal((await world.counts()).accounts, 1);
  assert.equal((await waiting()).length, 1);

  door.rule({ name: 'charges-down', method: 'GET', path: /^\/v1\/charges\//, fail: 500, always: true });
  await world.tick();
  await world.tick();
  assert.equal((await waiting()).length, 1, 'kept while Stripe cannot be read');
  assert.deepEqual(await notes(), []);
  door.reset();
  await world.tick();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['money_refunded', `${charge.id}:5000`]]);
  assert.deepEqual(await waiting(), []);
});

test('a kept notice that Stripe will not let us read (403) becomes a note "look in Stripe"; a kept refund of nothing makes no note; both rows are gone', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  await standIn.refund(sessionId, { amount: 0 });
  const dispute = await standIn.dispute(sessionId, { reason: 'fraudulent' });
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded' || e.type === 'charge.dispute.created'));
  assert.equal((await waiting()).length, 2);
  await standIn.deliverHeld();
  door.rule({ name: 'no-leave', method: 'GET', path: /^\/v1\/disputes\//, fail: 403, always: true });
  await world.tick();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['money_went_back_unread', dispute.id]]);
  assert.deepEqual(await waiting(), []);
});

// ---- a change of plan whose closing is refused while the old page is still open -----------------
test('a change of plan: Stripe refuses to close the old page (403) and the page is still open: no new page, the old one is the only one; later the change goes through', async () => {
  const b = world.browser();
  const first = await b.signUp({ tier: 'team' });
  const firstPage = sessionIdFrom(first.location);
  door.rule({ name: 'no-leave', method: 'POST', path: /\/expire$/, fail: 403 });
  const answer = await b.signUp({ tier: 'firm' });
  assert.equal(answer.status, 503);
  assert.deepEqual(openPages().map((s) => s.id), [firstPage]);
  assert.equal(createCalls().length, 1);
  assert.deepEqual(await world.all("SELECT state, stripe_session_id AS page, tier FROM signups"), [{ state: 'open', page: firstPage, tier: 'team' }]);
  const again = await b.signUp({ tier: 'firm' });
  assert.equal(again.status, 303);
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(again.location)]);
  assert.equal(standIn.sessions.get(firstPage).status, 'expired');
});

// ---- two tabs change the plan, many times over ----------------------------------------------------
test('two tabs change the plan at the same moment, 25 times without any hold: always one page that can be paid, never a 503', { timeout: 120000 }, async () => {
  const seen = {};
  for (let round = 0; round < 25; round += 1) {
    await world.reset(); door.reset();
    const a = world.browser(); const b = world.browser();
    await a.signUp({ tier: 'team' });
    const answers = await Promise.all([a.signUp({ tier: 'firm' }), b.signUp({ tier: 'solo', yomli_experts: 0 })]);
    const key = answers.map((r) => r.status).sort().join(',');
    seen[key] = (seen[key] || 0) + 1;
    assert.ok(answers.every((r) => r.status === 303 || r.status === 409), `round ${round}: ${key}`);
    assert.ok(answers.some((r) => r.status === 303), `round ${round}: ${key}`);
    assert.equal(openPages().length, 1, `round ${round}: one page can be paid (${key})`);
    const rows = await world.all("SELECT stripe_session_id AS page FROM signups WHERE state IN ('new', 'open')");
    assert.deepEqual(rows.map((r) => r.page), openPages().map((s) => s.id), `round ${round}: and the sign-up holds it`);
    assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0);
  }
});

// ---- forms that set something off are still counted ----------------------------------------------
test('after twenty forms from one address, "back to the payment page" and asking for a link are held back, and using a link is not', { timeout: 60000 }, async () => {
  const left = 600 - (Date.now() / 1000) % 600;
  if (left < 8) await sleep((left + 0.5) * 1000);
  const office = '198.51.100.77';
  const b = world.browser({ address: office });
  const started = await b.signUp();
  const signup = await world.one('SELECT id FROM signups');
  for (let i = 0; i < 19; i += 1) assert.equal((await b.post('/sign-in', { email: `nobody${i}@elsewhere.example` })).status, 200);
  const seenBefore = door.seen.length;
  assert.equal((await b.post('/sign-up/resume', { signup: signup.id })).status, 429);
  assert.equal((await b.post('/sign-in', { email: MIRA })).status, 429);
  assert.equal(door.seen.length, seenBefore, 'and Stripe was asked nothing for them');
  assert.equal((await b.post('/sign-in/link', { t: 'not-a-link' })).status, 410, 'using a link is answered, not held back');
  assert.ok(started.location);
});

// ---- a closed note of another kind is not brought back ------------------------------------------
test('only the "fee could not be started" note comes back after closing: a closed refund note stays closed when the same notice is sent again', async () => {
  const { sessionId } = await client();
  await standIn.refund(sessionId, { amount: 5000 });
  const [note] = await needsAPerson(envHere());
  assert.equal(note.kind, 'money_refunded');
  assert.equal(await dealtWith(envHere(), note.id), true);
  await standIn.deliver(standIn.makeEvent('charge.refunded', { id: [...standIn.charges.values()][0].id, object: 'charge' }));
  assert.deepEqual(await needsAPerson(envHere()), []);
  assert.equal((await world.counts()).attention, 1);
});

// ---- the service for real money, and money that went back on the real side ----------------------
test('the service for real money notes a refund of real money; the test side\'s it sets aside', async () => {
  const { id, customer } = await client();
  const charge = (livemode) => ({ live: true, db: world.db, now, log() {}, stripe: { async getCharge(chargeId) { return { id: chargeId, livemode, customer, amount: 590000, amount_refunded: 5000, refunded: false }; } } });
  assert.equal(await handleEvent(charge(false), { type: 'charge.refunded', data: { object: { id: 'ch_reviewerFromTheTestArea' } } }), 'money back: the other mode');
  assert.deepEqual(await notes(), []);
  assert.equal(await handleEvent(charge(true), { type: 'charge.refunded', data: { object: { id: 'ch_reviewerRealMoney' } } }), 'money back: refund noted');
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail).account]), [['money_refunded', 'ch_reviewerRealMoney:5000', id]]);
});

// ---- refused at go-live because the fee had started and is overdue -------------------------------
// The days run out between our question and our call, and the card fails: the fee is
// billed and overdue. Our call is refused. That is no "fee could not be started".
test('the fee starts, overdue, between our question and our call: the refusal is read as "fee already running", its note closes, and nothing more is asked of Stripe', async () => {
  const { sub, site } = await client();
  let done = false;
  const overdueFirst = async (url, init) => {
    if (!done && init.method === 'POST' && String(url).endsWith(`/v1/subscriptions/${sub}`)) { done = true; standIn.cardFails(sub); await standIn.renew(sub); }
    return fetch(url, init);
  };
  const answer = await wentLive(envHere(), site, { fetch: overdueFirst, log() {} }).then((value) => ({ value }), (error) => ({ error }));
  assert.deepEqual(answer.value, { result: 'fee_already_running', status: 'past_due' }, `refused with ${answer.error?.status} ${answer.error?.code}`);
  const all = await notes();
  assert.deepEqual(all.map((n) => [n.kind, n.ref]), [['fee_not_started', site]]);
  assert.ok(all[0].closed_at, 'the note that the refusal wrote is closed by the reading');
  assert.equal(invoicesOf(sub).length, 2, 'the setup fee and the one monthly fee that Stripe began');
  assert.equal((await world.one('SELECT subscription_status AS s FROM accounts')).s, 'past_due');
  const before = standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`).length;
  await world.tick();
  await world.tick();
  assert.equal(standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`).length, before, 'the timer asks for no start again');
  assert.equal(invoicesOf(sub).length, 2);
  assert.equal((await notes()).filter((n) => !n.closed_at).length, 0);
});

// ---- refused, then unreadable: what the caller is told -------------------------------------------
test('go-live refused and the reading after it fails: the caller gets the refusal itself (not "already running", not the reading\'s failure)', async () => {
  const { sub, site } = await client();
  // This call runs in this process and goes to the stand-in directly, so the refusal and
  // the failed reading are played here: the question passes, the call is refused, and
  // every reading after it fails.
  let readings = 0; const played = [];
  const json = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
  const play = async (url, init = {}) => {
    const mine = String(url).split('?')[0].endsWith(`/v1/subscriptions/${sub}`);
    const method = init.method || 'GET';
    if (mine && method === 'POST') { played.push('refused'); return json(403, { type: 'invalid_request_error', code: 'made_up_reason', message: 'made up by the reviewer' }); }
    if (mine && method === 'GET' && (readings += 1) > 1) { played.push('reading-fails'); return json(500, { type: 'api_error', message: 'made up by the reviewer' }); }
    return fetch(url, init);
  };
  const answer = await wentLive(envHere(), site, { fetch: play, log() {} }).then((value) => ({ value }), (error) => ({ error }));
  assert.equal(answer.value, undefined, `answered ${JSON.stringify(answer.value)}`);
  assert.equal(answer.error?.status, 403, `the error passed on: ${answer.error?.status} ${answer.error?.message}`);
  assert.deepEqual(played.slice(0, 2), ['refused', 'reading-fails']);
  assert.deepEqual((await notes()).map((n) => [n.kind, n.closed_at]), [['fee_not_started', null]]);
  assert.equal(invoicesOf(sub).length, 1);
});

// ---- disputes whose notice and state disagree -----------------------------------------------------
test('a dispute that was won, told of only by its late opening notice, is noted as closed; a closing notice for a dispute that Stripe shows open is noted as open', async () => {
  const { sessionId, customer } = await client();
  standIn.state.hold = true;
  const dispute = await standIn.dispute(sessionId);
  await standIn.closeDispute(dispute.id, 'won');
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.dispute.created'));
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail).status]), [['dispute_closed', dispute.id, 'won']]);

  const open = { live: false, db: world.db, now, log() {}, stripe: {
    async getDispute(id) { return { id, charge: 'ch_reviewerDisputed', amount: 590000, status: 'needs_response', reason: 'fraudulent' }; },
    async getCharge(id) { return { id, livemode: false, customer, amount: 590000, amount_refunded: 0, refunded: false }; } } };
  assert.equal(await handleEvent(open, { type: 'charge.dispute.closed', data: { object: { id: 'dp_reviewerStillOpen' } } }), 'money back: dispute noted');
  assert.deepEqual((await notes()).map((n) => n.kind), ['dispute_closed', 'payment_disputed']);
});

// ---- a notice kept for an account that does not exist yet ------------------------------------
test('a refund told of twice before its account exists: both notices are taken, one row is kept, four hours do not age it away, the second notice does not make it young again, and it is noted once the account is there', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  await standIn.refund(sessionId, { amount: 5000 });
  const charge = chargeOf(sessionId);
  const [first] = await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded'));
  assert.equal(first.status, 200);
  await world.run('UPDATE money_back_waiting SET noted_at = noted_at - ?', 4 * 3600);
  const [kept] = await waiting();
  const again = await standIn.deliver(standIn.makeEvent('charge.refunded', { id: charge.id, object: 'charge' }));
  assert.equal(again.status, 200, 'the second notice is taken too');
  assert.deepEqual(await waiting(), [kept], 'one row, as old as it was');
  await world.tick();
  assert.deepEqual(await waiting(), [kept], 'four hours old: still kept');
  assert.deepEqual(await notes(), []);

  await standIn.deliverHeld();                               // the payment's notices: the account is made
  await world.tick();
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref]), [['money_refunded', `${charge.id}:5000`]]);
  assert.deepEqual(await waiting(), []);
});

test('a refund of a charge with no customer on it: taken, set aside, nothing kept', async () => {
  const { sessionId } = await client();
  chargeOf(sessionId).customer = null;
  await standIn.refund(sessionId, { amount: 5000 });
  assert.deepEqual(await world.all("SELECT outcome FROM stripe_events WHERE type = 'charge.refunded'"), [{ outcome: 'money back: no customer on it' }]);
  assert.equal(standIn.state.deliveries.at(-1).status, 200);
  assert.deepEqual(await waiting(), []);
  assert.deepEqual(await notes(), []);
});

// ---- a sign-up that is taken over takes the new request's choice whole ----------------------------
test('a hanging sign-up taken over by a request with another number of experts: the sign-up, the page and the account all hold the new number', async () => {
  const a = world.browser(); const b = world.browser();
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });               // one expert, the form's start
  const heldA = await door.waitHeld('A-create');
  await world.run('UPDATE signups SET attempt_at = attempt_at - 120');
  const taker = await b.signUp({ tier: 'team', yomli_experts: 3 });
  assert.equal(taker.status, 303);
  const row = await world.one("SELECT yomli_experts AS experts, quote, stripe_session_id AS page FROM signups WHERE state = 'open'");
  assert.equal(row.experts, 3);
  assert.equal(JSON.parse(row.quote).yomli_experts, 3);
  assert.equal(row.page, sessionIdFrom(taker.location));
  door.release(heldA);
  assert.equal((await pendingA).status, 409);
  assert.equal((await b.post(taker.location, { pays_by: 'card' })).status, 303);
  assert.equal((await world.one('SELECT yomli_experts AS experts FROM accounts')).experts, 3);
});

// ---- the tools for one's own machine ------------------------------------------------------------
test('the tools open only under an address of this machine: not at 10.0.0.x, not at a name that begins like this machine\'s', async () => {
  // Our own address is a setting; the request below always names this machine, as any
  // caller can. Only the setting may open the tools.
  const at = async (origin) => (await handle(new Request('http://127.0.0.1:8787/dev/outbox'), envHere({ PUBLIC_ORIGIN: origin, DEV_TOOLS: 'on' }), { log() {} })).status;
  assert.equal(await at('http://127.0.0.1:8787'), 200, 'the positive control: here they open');
  assert.equal(await at('http://localhost:8787'), 200);
  for (const origin of ['http://10.0.0.5', 'http://10.0.0.5:8787', 'http://127.0.0.1.attacker.example', 'http://localhost.attacker.example', 'https://signup.northgate.example']) {
    assert.notEqual(await at(origin), 200, origin);
  }
});

// ---- the last door, with an address that has a path ------------------------------------------------
test('the last check before a link is written also refuses an address with a path, not only an empty one', async () => {
  await signUpAndPay(world);
  await world.run('UPDATE accounts SET welcome_mail_at = NULL');
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  const stale = await world.one('SELECT * FROM accounts');
  const links = async () => (await world.one('SELECT COUNT(*) AS n FROM signin_links')).n;
  const mails = () => world.all('SELECT to_address FROM outbox');
  const gettingAPath = () => {
    let changed = false;
    return { db: world.db, settings, mailer: standInMailer(world.db, now), log() {},
      now() { changed = true; return now(); },
      get origin() { return changed ? `${world.origin}/somewhere/else` : world.origin; } };
  };
  assert.equal(await sendWelcome(gettingAPath(), stale), false);
  await requestLink(gettingAPath(), MIRA);
  assert.equal(await links(), 0);
  assert.deepEqual(await mails(), []);
  // The positive control: the same two calls with an address that stays plain write links.
  const plain = { db: world.db, settings, mailer: standInMailer(world.db, now), log() {}, now, origin: world.origin };
  await requestLink(plain, MIRA);
  assert.equal(await links(), 1);
});

// ---- the way back, at three quarters of a minute ---------------------------------------------------
test('"Back, without paying" with 45 seconds left on the page: no way back is offered', async () => {
  const b = world.browser();
  await b.signUp();
  const signup = await world.one('SELECT id FROM signups');
  await world.run('UPDATE signups SET session_expires_at = ? WHERE id = ?', now() + 45, signup.id);
  const page = await b.get(`/sign-up/back?signup=${signup.id}`);
  assert.equal(page.status, 200);
  assert.equal(/action="\/sign-up\/resume"|Back to the payment page/.test(page.text), false);
});

// ---- the reading closes notes of one kind only ----------------------------------------------------
test('a fee that starts closes the "fee could not be started" note of that site, and no note of another kind about the same site', async () => {
  const { b, sub, site } = await client();
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('live_without_subscription', ?, '{}', ?)", site, now());
  door.rule({ name: 'refused', method: 'POST', path: feeCall(sub), fail: 403 });
  await b.post('/dev/site-live');
  assert.deepEqual((await notes()).map((n) => [n.kind, n.closed_at]), [['live_without_subscription', null], ['fee_not_started', null]]);
  await world.tick();
  const all = await notes();
  assert.equal(invoicesOf(sub).length, 2);
  assert.ok(all.find((n) => n.kind === 'fee_not_started').closed_at);
  assert.equal(all.find((n) => n.kind === 'live_without_subscription').closed_at, null);
});

// ---- a written-down page that Stripe will neither close nor show (403 both) ------------------------
test('a written-down page whose closing and reading are both refused (403) is kept for the next round, not forgotten', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const page = sessionIdFrom(started.location);
  await world.run("INSERT INTO pages_to_close (stripe_session_id, signup_id, why, noted_at) VALUES (?, NULL, 'the reviewer wrote it down', ?)", page, now());
  door.rule({ name: 'no-close', method: 'POST', path: /\/expire$/, fail: 403, always: true });
  door.rule({ name: 'no-read', method: 'GET', path: new RegExp(`^/v1/checkout/sessions/${page}`), fail: 403, always: true });
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page, tries FROM pages_to_close'), [{ page, tries: 1 }]);
  door.reset();
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page FROM pages_to_close'), []);
  assert.equal(standIn.sessions.get(page).status, 'expired');
});

// ---- the billing form is counted like the others ---------------------------------------------------
test('once a visitor has sent too many forms, the form that leads to Stripe\'s billing pages is held back too', { timeout: 60000 }, async () => {
  const left = 600 - (Date.now() / 1000) % 600;
  if (left < 8) await sleep((left + 0.5) * 1000);
  const { b } = await client();
  let held = false;
  for (let i = 0; i < 25 && !held; i += 1) held = (await b.post('/sign-in', { email: `nobody${i}@elsewhere.example` })).status === 429;
  assert.ok(held, 'the limit was reached');
  const seen = door.seen.length;
  assert.equal((await b.post('/account/billing')).status, 429);
  assert.equal(door.seen.length, seen, 'and Stripe was not asked');
});

// ---- "Back, without paying" for a closed sign-up, when money has arrived another way -----------------
test('the page for a closed sign-up says "paid, do not pay again" when an account exists for the address, and also when only a paid sign-up does', async () => {
  const b = world.browser();
  await b.signUp({ tier: 'team' });
  const old = (await world.one('SELECT id FROM signups')).id;
  const changed = await b.signUp({ tier: 'firm' });            // the first sign-up is closed, a second begun
  assert.equal((await b.post(changed.location, { pays_by: 'card' })).status, 303);
  assert.equal((await world.counts()).accounts, 1);
  const back = async () => (await b.get(`/sign-up/back?signup=${old}`)).text;
  assert.match(await back(), /A payment for this address has arrived/);

  // An account with no paid sign-up beside it, as when a payment arrives that this
  // service holds no sign-up for: the account alone must be enough.
  await world.run("UPDATE signups SET state = 'expired' WHERE state = 'paid'");
  const text = await back();
  assert.match(text, /A payment for this address has arrived/);
  assert.equal(/Start again|Nothing was charged/.test(text), false);

  // And a paid sign-up with no account yet: the sign-up alone must be enough.
  await world.run("UPDATE signups SET state = 'paid' WHERE id != ?", old);
  await world.run("UPDATE accounts SET email = 'someone.else@elsewhere.example'");
  const other = await back();
  assert.match(other, /A payment for this address has arrived/);
  assert.equal(/Start again|Nothing was charged/.test(other), false);
});

// ---- many closed notes in front do not keep an open one from the mail -------------------------------
test('twenty-five notes that a person closed before any mail went out do not keep the open note behind them from being mailed', async () => {
  for (let i = 0; i < 25; i += 1) await world.run("INSERT INTO attention (kind, ref, detail, created_at, closed_at) VALUES ('money_refunded', ?, '{}', ?, ?)", `ch_reviewerClosed${i}:100`, now(), now());
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('payment_disputed', 'dp_reviewerOpen', '{}', ?)", now());
  await world.run('DELETE FROM outbox');
  const round = await tick(envHere({ ATTENTION_MAIL_TO: 'office@northgate-advisory.example' }));
  assert.equal(round.told, 1);
  const sent = await world.all('SELECT subject, body FROM outbox');
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /dp_reviewerOpen/);
  assert.equal(/ch_reviewerClosed/.test(sent[0].body), false);
});

// ---- The two lines the review checked by reading only ------------------------------------------------

test('"Back, without paying" for a sign-up closed by a change of plan whose newer sign-up has run out too: the way to start again keeps the plan of the page the client came from', async () => {
  const b = world.browser();
  await b.signUp({ tier: 'team' });
  const old = (await world.one('SELECT id FROM signups')).id;
  const changed = await b.signUp({ tier: 'firm' });              // the first is closed, a second begun
  assert.equal(changed.status, 303);
  // The newer one runs out unpaid. Only a sign-up whose page is still open stands in for
  // an older one; one that has run out is no newer choice of the client's than this one.
  await world.run("UPDATE signups SET state = 'expired' WHERE id != ?", old);
  const page = await b.get(`/sign-up/back?signup=${old}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Nothing was charged<\/h1>/);
  assert.match(page.text, /href="\/sign-up\?tier=team&amp;billing=monthly/);
  assert.equal(/tier=firm/.test(page.text), false);
});

test('a written-down page whose closing meets "too many calls" (429) is not read in the same round: Stripe is asked nothing more about it, the row is kept, and the next round closes it', async () => {
  const b = world.browser();
  const page = sessionIdFrom((await b.signUp()).location);
  await world.run("INSERT INTO pages_to_close (stripe_session_id, signup_id, why, noted_at) VALUES (?, NULL, 'its request lost its turn', ?)", page, now());
  door.rule({ name: 'busy', method: 'POST', path: /\/expire$/, fail: 429 });
  await world.tick();
  const readings = door.seen.filter((c) => c.method === 'GET' && c.url.startsWith(`/v1/checkout/sessions/${page}`));
  assert.deepEqual(readings, [], 'told to slow down, the round does not read the page at once');
  assert.deepEqual(await world.all('SELECT stripe_session_id AS page, tries FROM pages_to_close'), [{ page, tries: 1 }]);
  await world.tick();
  assert.deepEqual(await world.all('SELECT stripe_session_id FROM pages_to_close'), []);
  assert.equal(standIn.sessions.get(page).status, 'expired');
});

// ---- Mend 1: a bank payment that may still arrive is offered no second payment --------------------------

test('"Back, without paying" for a bank payment given up after two weeks offers no new payment; once the bank turns it down, it offers one', async () => {
  standIn.state.hold = true;
  const b = world.browser();
  const late = await signUpAndPay(world, { browser: b, paysBy: 'bank' });
  const id = (await world.one('SELECT id FROM signups')).id;
  standIn.sessions.get(late.sessionId).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');

  const givenUp = (await b.get(`/sign-up/back?signup=${id}`)).text;
  assert.match(givenUp, /<h1>This payment has not arrived<\/h1>/);
  assert.match(givenUp, /If the money does arrive, your account opens then/);
  assert.match(givenUp, /Please do not pay a second time/);
  assert.equal(/Start again|Back to the payment page|Change your plan|href="\/sign-up\?/.test(givenUp), false, 'no way to a second payment');

  // The bank's own "no" arrives: now nothing can come, and starting again is safe.
  standIn.state.hold = false;
  await standIn.deliverHeld();
  await standIn.settleBank(late.sessionId, false);
  assert.ok((await notes()).some((n) => n.kind === 'bank_payment_failed'));
  const bounced = (await b.get(`/sign-up/back?signup=${id}`)).text;
  assert.match(bounced, /<h1>This payment has not arrived<\/h1>/);
  assert.match(bounced, /your bank turned it down/);
  assert.match(bounced, /Start again/);
});

test('"Back, without paying" for an older sign-up, when the newer one\'s bank payment was given up but may still arrive: not "no money has moved", and no new payment', async () => {
  standIn.state.hold = true;
  const b = world.browser();
  await b.signUp({ tier: 'team' });
  const old = (await world.one('SELECT id FROM signups')).id;
  const changed = await b.signUp({ tier: 'firm' });
  const newer = sessionIdFrom(changed.location);
  assert.equal((await b.post(changed.location, { pays_by: 'bank' })).status, 303);
  standIn.sessions.get(newer).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups WHERE id != ?', old)).state, 'failed');

  const text = (await b.get(`/sign-up/back?signup=${old}`)).text;
  assert.match(text, /<h1>This payment has not arrived<\/h1>/);
  assert.equal(/no money has moved|Nothing was charged/.test(text), false);
  assert.equal(/Start again|href="\/sign-up\?/.test(text), false);
});

test('a bank payment given up after two weeks outweighs a page that is open: come back from it, or from the newer open page beside it, and no new payment is offered', async () => {
  standIn.state.hold = true;
  const b = world.browser();
  const late = await signUpAndPay(world, { browser: b, paysBy: 'bank' });
  const given = (await world.one('SELECT id FROM signups')).id;
  standIn.sessions.get(late.sessionId).created -= 15 * 86400;
  await world.run('UPDATE signups SET attempt_at = attempt_at - 600');
  await world.tick();
  assert.equal((await world.one('SELECT state FROM signups')).state, 'failed');
  // The address is free again, and the client opens a new page from the form.
  const fresh = await b.signUp({ tier: 'firm' });
  assert.equal(fresh.status, 303);
  const open = (await world.one("SELECT id FROM signups WHERE state = 'open'")).id;

  for (const from of [given, open]) {
    const text = (await b.get(`/sign-up/back?signup=${from}`)).text;
    assert.match(text, /<h1>This payment has not arrived<\/h1>/, from);
    assert.match(text, /Please do not pay a second time/, from);
    assert.equal(/no money has moved|Nothing was charged|Start again|Back to the payment page|Change your plan|href="\/sign-up\?/.test(text), false, from);
  }
});

// ---- Mend 2: a kept notice of money back is not let go unsaid ----------------------------------------

test('a kept notice of money back for a client of ours that Stripe will not let us read for three days: a person is told to look in Stripe, and the row goes', async () => {
  standIn.state.hold = true;
  const { sessionId } = await signUpAndPay(world);
  await standIn.refund(sessionId, { amount: 5000 });
  const charge = chargeOf(sessionId);
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded'));
  await standIn.deliverHeld();                               // the payment's notices: the account is made
  door.rule({ name: 'charges-down', method: 'GET', path: /^\/v1\/charges\//, fail: 500, always: true });
  await world.tick();
  assert.equal((await waiting()).length, 1, 'kept while Stripe cannot be read');
  assert.deepEqual(await notes(), []);

  await world.run('UPDATE money_back_waiting SET noted_at = noted_at - ?', 3 * 86400 + 60);
  await world.tick();
  const all = await notes();
  assert.deepEqual(all.map((n) => [n.kind, n.ref]), [['money_went_back_unread', charge.id]]);
  assert.deepEqual(JSON.parse(all[0].detail), { event: 'charge.refunded', status: null, kept_days: 3 });
  assert.deepEqual(await waiting(), []);
});

test('a kept notice of money back for a customer who is no client of ours by any record is let go after three days, with a line in the log and no note; a younger one stays', async () => {
  const old = now() - 3 * 86400 - 60;
  await world.run("INSERT INTO money_back_waiting (object_id, type, customer, noted_at) VALUES ('ch_madeUpOtherProduct', 'charge.refunded', 'cus_madeUpOtherProduct', ?)", old);
  await world.run("INSERT INTO money_back_waiting (object_id, type, customer, noted_at) VALUES ('ch_madeUpYounger', 'charge.refunded', 'cus_madeUpYounger', ?)", now() - 3600);
  const lines = [];
  const round = await tick(envHere(), { log: (line) => lines.push(line) });
  assert.equal(round.failed, 0);
  assert.deepEqual((await waiting()).map((w) => w.object_id), ['ch_madeUpYounger']);
  assert.deepEqual(await notes(), []);
  assert.ok(lines.some((l) => l.count === 1 && /let go after three days/.test(l.reconcile || '')), JSON.stringify(lines));
});

test('money back on a second payment of a client, who got no second account: noted against the client\'s account, also when the refund is told of before the second payment', async () => {
  const b = world.browser();
  const first = await b.signUp({ email: MIRA });
  // Our record of the first page is lost, so a second page is opened beside it.
  await world.run("UPDATE signups SET state = 'failed'");
  const second = await b.signUp({ email: MIRA });
  const firstPage = sessionIdFrom(first.location);
  const secondPage = sessionIdFrom(second.location);
  // Both pages are paid at Stripe before either payment is told of. The account that the
  // first payment makes closes the other pages of its address, but this one is paid already.
  standIn.state.hold = true;
  await b.post(first.location, { pays_by: 'card' });
  await b.post(second.location, { pays_by: 'card' });
  await standIn.deliverHeld((events) => events.filter((e) => e.data.object.id === firstPage));
  const mine = await world.one('SELECT id, stripe_customer_id AS customer FROM accounts');
  assert.ok(mine, 'the first payment made the account');
  await standIn.refund(secondPage, { amount: 5000 });
  const charge = chargeOf(secondPage);
  assert.notEqual(charge.customer, mine.customer, 'the second payment has a customer of its own at Stripe');
  // The refund's notice comes before the payment's.
  await standIn.deliverHeld((events) => events.filter((e) => e.type === 'charge.refunded'));
  assert.equal((await waiting()).length, 1);
  await standIn.deliverHeld();
  assert.deepEqual((await notes()).map((n) => n.kind), ['second_payment']);
  await world.tick();
  let all = await notes();
  assert.deepEqual(all.map((n) => [n.kind, n.ref]), [['second_payment', secondPage], ['money_refunded', `${charge.id}:5000`]]);
  const detail = JSON.parse(all[1].detail);
  assert.equal(detail.account, mine.id);
  assert.equal(detail.second_payment, true);
  assert.deepEqual(await waiting(), []);

  // A further refund, told of at once, is noted at once.
  standIn.state.hold = false;
  await standIn.refund(secondPage, { amount: 5000 });
  all = await notes();
  assert.deepEqual(all.map((n) => n.ref).at(-1), `${charge.id}:10000`);
  assert.deepEqual(await waiting(), []);
  // The client's own first payment is still told apart: no "second payment" mark on it.
  await standIn.refund(sessionIdFrom(first.location), { amount: 100 });
  const own = (await notes()).at(-1);
  assert.equal(JSON.parse(own.detail).second_payment, undefined);
});

test('a note about a second payment whose detail is not JSON (spoiled by hand, say) does not stop the timer: the round runs to its end and still mails what waits', async () => {
  await world.run("INSERT INTO attention (kind, ref, detail, created_at, closed_at) VALUES ('second_payment', 'cs_madeUpSpoiled', 'not json at all', ?, ?)", now(), now());
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('payment_disputed', 'dp_madeUpWaiting', '{}', ?)", now());
  await world.run("INSERT INTO money_back_waiting (object_id, type, customer, noted_at) VALUES ('ch_madeUpKept', 'charge.refunded', 'cus_madeUpKept', ?)", now());
  const round = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} });
  assert.equal(round.failed, 0);
  assert.equal(round.told, 1);
  assert.deepEqual((await waiting()).map((w) => w.object_id), ['ch_madeUpKept']);
});

// ---- Mend 3: no mail about a fee that is about to be found running --------------------------------------

test('a go-live call refused because the fee started a moment ago, with the reading after it slow: a round of the timer in between mails nothing, and the reading closes the note', async () => {
  const { sub, site } = await client();
  let release; const gate = new Promise((resolve) => { release = resolve; });
  let held; const isHeld = new Promise((resolve) => { held = resolve; });
  let readings = 0;
  const play = async (url, init = {}) => {
    const mine = String(url).split('?')[0].endsWith(`/v1/subscriptions/${sub}`);
    const method = init.method || 'GET';
    // The days run out, and the card fails, between our question and our call.
    if (mine && method === 'POST') { standIn.cardFails(sub); await standIn.renew(sub); }
    if (mine && method === 'GET' && (readings += 1) === 2) { held(); await gate; }
    return fetch(url, init);
  };
  const going = wentLive(envHere(), site, { fetch: play, log() {} });
  await isHeld;
  assert.deepEqual((await notes()).map((n) => [n.kind, n.closed_at]), [['fee_not_started', null]], 'the note is written, the reading waits');

  // A round of the timer now, with Stripe out of its reach, so that it cannot close the
  // note itself: it must not mail it either.
  const down = async () => new Response(JSON.stringify({ error: { type: 'api_error', message: 'made up for the test' } }), { status: 500, headers: { 'content-type': 'application/json' } });
  const round = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { fetch: down, log() {} });
  assert.equal(round.told, 0);
  assert.deepEqual(await mailsTo(OFFICE), []);

  release();
  assert.deepEqual(await going, { result: 'fee_already_running', status: 'past_due' });
  assert.ok((await notes())[0].closed_at, 'the reading closed it');
  await world.run('UPDATE attention SET created_at = created_at - 120');
  assert.equal((await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} })).told, 0);
  assert.deepEqual(await mailsTo(OFFICE), [], 'never mailed');
});

test('a "fee could not be started" note that stays open is mailed once it is a minute old; a note of another kind at the next round', async () => {
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('fee_not_started', 'site_madeUpForTheTest', '{}', ?)", now());
  await world.run("INSERT INTO attention (kind, ref, detail, created_at) VALUES ('payment_disputed', 'dp_madeUpForTheTest', '{}', ?)", now());
  const first = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} });
  assert.equal(first.told, 1);
  assert.match((await mailsTo(OFFICE))[0].body, /dp_madeUpForTheTest/);
  assert.equal(/site_madeUpForTheTest/.test((await mailsTo(OFFICE))[0].body), false);

  await world.run("UPDATE attention SET created_at = created_at - ? WHERE kind = 'fee_not_started'", FEE_NOTE_HELD_SECONDS + 1);
  const second = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }), { log() {} });
  assert.equal(second.told, 1);
  assert.match((await mailsTo(OFFICE))[1].body, /site_madeUpForTheTest/);
});
