// Two requests for one sign-up. One address has one payment page that can be paid, and
// three lines of the code keep it so: a sign-up whose request died is taken over by ONE
// of the requests that find it, a request that lost its turn may NOT record the page it
// made, and it CLOSES that page. Each has a test here that fails when its line is taken
// out. Most of them were first written by the review of this module and are taken over
// from it; "the door" stands between the Worker and the stand-in and holds answers back.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, sessionIdFrom, hiddenFields, MIRA } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { handle } from '../src/app.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const now = () => Math.floor(Date.now() / 1000);
const openPages = (email = MIRA) => [...standIn.sessions.values()].filter((s) => s.status === 'open' && s.customer_email === email);
const createCalls = () => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
const CREATE = /^\/v1\/checkout\/sessions$/;
// Half a minute and more goes by: the sign-up's request is taken for dead.
const halfAMinuteLater = () => world.run('UPDATE signups SET attempt_at = attempt_at - 120');

// ---- a request that stalls, and one that takes its place ------------------------------------

test('a request that stalls at Stripe is taken over; when it comes back it closes its own page', async () => {
  const a = world.browser(); const b = world.browser();
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });
  const held = await door.waitHeld('A-create');          // Stripe has made A's page; A has not heard
  const pageA = JSON.parse(held.text).id;
  assert.equal(openPages().length, 1);
  await halfAMinuteLater();

  const rB = await b.signUp({ tier: 'firm' });            // a second tab, another plan
  assert.equal(rB.status, 303, rB.text.slice(0, 200));
  const pageB = sessionIdFrom(rB.location);
  assert.notEqual(pageB, pageA);
  assert.equal(openPages().length, 2, 'for this moment two pages are open at Stripe; only B has an address');

  door.release(held);
  const rA = await pendingA;
  assert.equal(rA.status, 409, 'the request that lost its turn sends its browser nowhere');
  assert.equal(rA.location, null);
  assert.equal(rA.text.includes(pageA), false, 'and does not show the address of its page');
  assert.deepEqual(openPages().map((s) => s.id), [pageB], 'its page is closed at Stripe: one page can be paid');
  const rows = await world.all('SELECT state, attempt, stripe_session_id, tier FROM signups');
  assert.deepEqual(rows, [{ state: 'open', attempt: 2, stripe_session_id: pageB, tier: 'firm' }], 'and the sign-up holds the page of the request that took over');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0, 'nothing is left for the timer to close');

  // The page that is left makes one account, at the plan that was last chosen.
  const paid = await b.post(rB.location, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.deepEqual(await world.one('SELECT tier, paid_at_signup_cents FROM accounts'), { tier: 'firm', paid_at_signup_cents: 990000 });
});

test('the stalled request comes back first, between the take-over and the taker\'s own page: it is still the loser', async () => {
  const a = world.browser(); const b = world.browser();
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  door.rule({ name: 'B-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });
  const heldA = await door.waitHeld('A-create');
  const pageA = JSON.parse(heldA.text).id;
  await halfAMinuteLater();
  const pendingB = b.signUp({ tier: 'team' });
  const heldB = await door.waitHeld('B-create');          // B has taken over and asked Stripe
  assert.equal((await world.one('SELECT attempt FROM signups')).attempt, 2, 'the turn is counted, not timed');
  door.release(heldA);
  const rA = await pendingA;
  assert.equal(rA.status, 409);
  assert.equal((await world.one('SELECT stripe_session_id AS page FROM signups')).page, null, 'the loser has not recorded its page');
  assert.equal(standIn.sessions.get(pageA).status, 'expired', 'and has closed it');
  door.release(heldB);
  const rB = await pendingB;
  assert.equal(rB.status, 303);
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(rB.location)]);
  assert.deepEqual(await world.all('SELECT state, attempt, stripe_session_id FROM signups'), [{ state: 'open', attempt: 2, stripe_session_id: sessionIdFrom(rB.location) }]);
});

// One round of the scene: A's page is made at Stripe and A hangs, half a minute goes by,
// and three more tabs send three plans at the same moment. Then A comes back.
//
// How many of the three are sent on to pay is left to chance, and is not asked: mostly
// one, since the two others meet a sign-up that is being taken over and are told "one
// moment". Now and then a taker arrives when another has already finished, and then the
// module does what it does for any change of plan: it closes that page and opens a new
// one, so two are sent on (or all three). When two tabs come that late together, both
// set out to close the same page and Stripe lets one of them. The other reads the page,
// finds it closed, and goes on like a tab that found its page run out: one of the two
// opens the new page and the other is told "one moment". No tab is told that payment
// cannot be opened: Stripe is not down. (That meeting is held still, and not left to
// chance, in second-look.test.js: "two tabs change the plan at the same moment".)
//
// What must hold, however they fall: one page that can be paid, the one of the taker that
// was sent on last; one sign-up, which holds that page; every other page closed at
// Stripe; nothing written down for the timer; and one account when the page is paid.
// The scene is played three times in the test, and as often as TAKER_ROUNDS says.
async function threeTakers() {
  const plans = [{ tier: 'team' }, { tier: 'solo', yomli_experts: 0 }, { tier: 'firm' }];
  const a = world.browser(); const tabs = plans.map(() => world.browser());
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });
  const heldA = await door.waitHeld('A-create');
  const pageA = JSON.parse(heldA.text).id;
  const first = (await world.one('SELECT id FROM signups')).id;
  await halfAMinuteLater();

  const takers = await Promise.all(plans.map((plan, i) => tabs[i].signUp(plan)));
  const seen = `takers ${takers.map((r) => r.status)}`;
  for (const r of takers) assert.ok([303, 409].includes(r.status), `sent on, or "one moment"; never "cannot be opened": ${seen}`);
  const sentOn = takers.map((r, i) => ({ r, i })).filter(({ r }) => r.status === 303).map(({ r, i }) => ({ page: sessionIdFrom(r.location), pay: r.location, plan: plans[i], tab: tabs[i] }));
  assert.ok(sentOn.length >= 1, `at least one taker is sent on to pay: ${seen}`);
  const given = new Set(sentOn.map((t) => t.page));
  assert.equal(given.has(pageA), false, 'nobody is sent to the page of the request that hangs');

  // While A still hangs: its page is open at Stripe, and one more, which the sign-up holds.
  const live = await world.all("SELECT state, stripe_session_id AS page, tier FROM signups WHERE state IN ('new', 'open')");
  assert.equal(live.length, 1, `one sign-up: ${seen} ${JSON.stringify(live)}`);
  assert.equal(live[0].state, 'open');
  const last = sentOn.find((t) => t.page === live[0].page);
  assert.ok(last, `the sign-up holds a page that a taker was sent to: ${seen}`);
  assert.equal(live[0].tier, last.plan.tier, 'at the plan that taker chose');
  assert.deepEqual(openPages().map((s) => s.id).sort(), [pageA, last.page].sort(), `beside A's page one page is open: ${seen}`);
  // The turn guard of the take-over: the sign-up A began was taken over once, and no
  // page was asked of Stripe that nobody was sent to. (Whether the takers truly meet at
  // that guard is chance here; the test "one winner" below holds them there.)
  assert.equal((await world.one('SELECT attempt FROM signups WHERE id = ?', first)).attempt, 2, `A's sign-up was taken over once: ${seen}`);
  assert.equal(createCalls().length, 1 + given.size, `Stripe was asked for A's page and one for each taker sent on: ${seen}`);

  door.release(heldA);
  const rA = await pendingA;
  assert.equal(rA.status, 409, 'the request that lost its turn sends its browser nowhere');
  assert.equal(rA.location, null);
  assert.equal(rA.text.includes(pageA), false);
  assert.deepEqual(openPages().map((s) => s.id), [last.page], `one page can be paid: ${seen}`);
  for (const s of standIn.sessions.values()) if (s.id !== last.page) assert.equal(s.status, 'expired', `every other page is closed at Stripe: ${seen}`);
  assert.deepEqual(await world.all("SELECT state, stripe_session_id AS page, tier FROM signups WHERE state IN ('new', 'open')"), live, 'A coming back changed nothing in the sign-up');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0, 'nothing is left for the timer to close');

  // A taker that was sent on before the last one cannot pay its page any more.
  for (const t of sentOn) if (t.page !== last.page) assert.equal((await t.tab.post(t.pay, { pays_by: 'card' })).status, 410, `a page that was closed takes no payment: ${seen}`);
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });
  // The one page that is left makes one account, at the plan that was sent on last.
  assert.equal((await last.tab.post(last.pay, { pays_by: 'card' })).status, 303);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.deepEqual(await world.one('SELECT tier, stripe_session_id AS page FROM accounts'), { tier: last.plan.tier, page: last.page });
  assert.equal(openPages().length, 0, 'and nothing is left that can be paid');
}

test('three takers at the same moment while the first request still hangs: one page that can be paid, one sign-up, nothing left over', async () => {
  const rounds = Number(process.env.TAKER_ROUNDS || 3);
  for (let i = 0; i < rounds; i += 1) {
    if (i > 0) { door.reset(); await world.reset(); }
    await threeTakers();
  }
});

// ---- the first line alone: one winner of a take-over ---------------------------------------------
//
// With this line gone, the two others still end with one page that can be paid, so a test
// through the Worker cannot see it. This one runs the same code in this process, on the
// same database, behind a gate that lets every taker READ the dead sign-up before any of
// them writes: the very moment the line is for. What it then counts is the turn, and how
// many pages Stripe was asked for.

function gated(db, pattern, readers) {
  let arrived = 0; let open;
  const all = new Promise((resolve) => { open = resolve; });
  const giveUp = setTimeout(open, 8000);
  return new Proxy(db, {
    get(target, prop) {
      if (prop !== 'prepare') { const value = target[prop]; return typeof value === 'function' ? value.bind(target) : value; }
      return (sql) => {
        const statement = target.prepare(sql);
        if (!pattern.test(sql)) return statement;
        return { bind: (...args) => { const bound = statement.bind(...args); return { first: async () => { const row = await bound.first(); arrived += 1; if (arrived >= readers) { clearTimeout(giveUp); open(); } await all; return row; } }; } };
      };
    },
  });
}

test('one winner: of three requests that read the same dead sign-up at the same moment, one takes it over and one page is asked of Stripe', async () => {
  // A sign-up whose request died before its page was recorded, a minute ago.
  const b = world.browser();
  const form = hiddenFields((await b.get('/sign-up?tier=team&billing=monthly')).text, '/sign-up');
  const quote = JSON.stringify({ stand: 'in' });
  await world.run("INSERT INTO signups (id, email, company, tier, billing, yomli_experts, quote, attempt, attempt_at, state, created_at, updated_at) VALUES ('su_deadRequest0001', ?, '', 'team', 'monthly', 1, ?, 1, ?, 'new', ?, ?)", MIRA, quote, now() - 60, now() - 60, now() - 60);

  const env = {
    DB: gated(world.db, /FROM signups WHERE email = \? AND state IN \('new', 'open'\)/, 3),
    STRIPE_MODE: 'stand-in', STRIPE_API_BASE: world.stripeOrigin, STRIPE_PAGES_ORIGIN: world.stripeOrigin,
    STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: world.webhookSecret, MAILER: 'stand-in', PUBLIC_ORIGIN: world.origin,
  };
  const send = (n) => handle(new Request(`${world.origin}/sign-up`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: world.origin, 'cf-connecting-ip': `198.51.100.${n}` },
    body: new URLSearchParams({ ...form, email: MIRA, company: `Tab ${n}` }).toString(),
  }), env, { log() {} });
  const answers = await Promise.all([send(1), send(2), send(3)]);

  assert.deepEqual(answers.map((r) => r.status).sort(), [303, 409, 409], 'one is sent on to pay, two are told "one moment"');
  assert.equal((await world.one('SELECT attempt FROM signups')).attempt, 2, 'the sign-up was taken over once: its turn went from 1 to 2');
  assert.equal(createCalls().length, 1, 'Stripe was asked for one page');
  assert.deepEqual(createCalls().map((r) => r.idempotencyKey), ['signup:su_deadRequest0001:2']);
  assert.equal(openPages().length, 1);
  const winner = answers.find((r) => r.status === 303);
  assert.deepEqual(await world.all('SELECT state, stripe_session_id FROM signups'), [{ state: 'open', stripe_session_id: sessionIdFrom(winner.headers.get('location')) }]);
});

// ---- when the loser cannot close its page ------------------------------------------------------

// Sets the scene of the next three tests: A's page is made and A hangs, B takes over and
// gets its own page, and when A comes back Stripe fails just as A tries to close its page.
async function loserCannotClose() {
  const a = world.browser(); const b = world.browser();
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const pendingA = a.signUp({ tier: 'team' });
  const held = await door.waitHeld('A-create');
  const pageA = JSON.parse(held.text).id;
  await halfAMinuteLater();
  const rB = await b.signUp({ tier: 'team' });
  assert.equal(rB.status, 303);
  door.rule({ name: 'expire-fails', method: 'POST', path: /\/expire$/, fail: 503, always: true });
  door.release(held);
  const rA = await pendingA;
  assert.equal(rA.status, 409);
  assert.equal(rA.text.includes(pageA), false, 'nobody is given the address of the page');
  assert.equal(openPages().length, 2, 'the page stays open at Stripe for now');
  return { b, pageA, pageB: sessionIdFrom(rB.location), payB: rB.location };
}

test('the loser cannot close its page because Stripe fails: the page is written down, and the timer closes it', async () => {
  const { pageA, pageB } = await loserCannotClose();
  const noted = await world.all('SELECT stripe_session_id, why, tries FROM pages_to_close');
  assert.deepEqual(noted, [{ stripe_session_id: pageA, why: 'its request lost its turn', tries: 0 }], 'our database knows the page that must not stay open');

  await world.tick();                                     // Stripe still fails
  assert.equal(openPages().length, 2);
  assert.deepEqual(await world.all('SELECT stripe_session_id, tries FROM pages_to_close'), [{ stripe_session_id: pageA, tries: 1 }], 'kept, to be tried again');

  door.reset();                                           // Stripe is back
  const round = await world.tick();
  assert.equal(round.outcome, 'ok');
  assert.deepEqual(openPages().map((s) => s.id), [pageB], 'one page can be paid');
  assert.equal(standIn.sessions.get(pageA).status, 'expired');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0);
  assert.deepEqual(await world.all('SELECT state, stripe_session_id FROM signups'), [{ state: 'open', stripe_session_id: pageB }], 'and the sign-up still holds its own page');
});

test('the page that could not be closed is paid before the timer comes: one account, and the sign-up\'s own page is closed at once', async () => {
  const { b, pageA, pageB, payB } = await loserCannotClose();
  door.reset();
  // Someone pays the page nobody was sent to (they would need its address from Stripe).
  await standIn.pay(pageA);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.equal((await world.one('SELECT stripe_session_id AS page FROM accounts')).page, pageA);
  assert.equal(standIn.sessions.get(pageB).status, 'expired', 'the other page of the same sign-up cannot be paid any more');
  assert.equal(openPages().length, 0);
  // Stripe says "expired" for that page, after the sign-up was marked paid: it stays paid.
  assert.ok(standIn.state.deliveries.some((d) => d.type === 'checkout.session.expired' && d.status === 200));
  assert.equal((await world.one('SELECT state FROM signups')).state, 'paid', 'a sign-up marked paid is not marked again');
  // The client, in the tab that was sent to the other page, cannot pay a second time.
  const second = await b.post(payB, { pays_by: 'card' });
  assert.equal(second.status, 410);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  // The timer finds the written-down page paid, and has nothing left to close.
  await world.tick();
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM pages_to_close')).n, 0);
  assert.equal((await world.counts()).accounts, 1);
});

test('both pages are paid before anything could be closed: still one account, and a person is told of the second payment', async () => {
  const { b, pageA, payB } = await loserCannotClose();
  // Stripe goes on failing to close pages, so the sign-up's own page stays open too.
  await standIn.pay(pageA);
  assert.equal(openPages().length, 1);
  const paid = await b.post(payB, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  const counts = await world.counts();
  assert.equal(counts.accounts, 1, 'still one account');
  const notes = await world.all('SELECT kind FROM attention');
  assert.ok(notes.some((n) => n.kind === 'second_payment'), `a person is told of the second payment: ${JSON.stringify(notes)}`);
});

// ---- time ----------------------------------------------------------------------------------------

test('slow answers from Stripe do not age a sign-up: its half minute starts when it is written, not when the request arrived', { timeout: 60000 }, async () => {
  const a = world.browser(); const b = world.browser();
  const first = await a.signUp({ tier: 'team' });         // an open page, plan Team
  assert.equal(first.status, 303);
  const oldPage = sessionIdFrom(first.location);
  // The same client now picks Firm. Stripe is slow: reading the old page takes 3 s, closing it 3 s.
  door.rule({ name: 'slow-read', method: 'GET', path: new RegExp(`/v1/checkout/sessions/${oldPage}$`), delayBeforeMs: 3000 });
  door.rule({ name: 'slow-close', method: 'POST', path: /\/expire$/, delayBeforeMs: 3000 });
  door.rule({ name: 'A-create', method: 'POST', path: CREATE, hold: true });
  const arrived = now();
  const pendingA = a.signUp({ tier: 'firm' });
  await door.waitHeld('A-create', 30000);
  const row = await world.one("SELECT attempt_at FROM signups WHERE state = 'new'");
  assert.ok(row.attempt_at - arrived >= 5, `the new sign-up carries the time it was written (${row.attempt_at - arrived} s after the request arrived), not the time the request came in`);
  // A second tab, sent right now, finds a young sign-up and opens nothing.
  const rB = await b.signUp({ tier: 'firm' });
  assert.equal(rB.status, 409, 'the second tab is told "one moment"');
  assert.match(rB.text, /already being opened/);
  door.reset();
  const rA = await pendingA;
  assert.equal(rA.status, 303);
  assert.deepEqual(openPages().map((s) => s.id), [sessionIdFrom(rA.location)], 'one open page');
  assert.equal(standIn.sessions.get(oldPage).status, 'expired');
});

// ---- no hand on anything: many rounds ---------------------------------------------------------

test('three plans sent at the same moment for one address, round after round: never more than one page that can be paid', { timeout: 300000 }, async () => {
  const rounds = Number(process.env.ROUNDS || 12);
  const odd = [];
  for (let i = 0; i < rounds; i += 1) {
    await world.reset();
    const results = await Promise.all([world.browser().signUp({ tier: 'team' }), world.browser().signUp({ tier: 'firm' }), world.browser().signUp({ tier: 'solo', yomli_experts: 0 })]);
    // One, or now and then two, are sent on: when one request has finished before the
    // next begins, the later plan closes the earlier page and opens its own. What must
    // hold is one page that can be paid and one sign-up.
    const sentOn = results.filter((r) => r.status === 303).length;
    const pages = openPages().length;
    const rows = await world.all("SELECT id FROM signups WHERE state IN ('new', 'open')");
    if (sentOn < 1 || pages !== 1 || rows.length !== 1) odd.push({ round: i, statuses: results.map((r) => r.status), pages, signups: rows.length });
  }
  assert.deepEqual(odd, []);
});
