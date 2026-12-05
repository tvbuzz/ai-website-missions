// Fourteen lines that a review could break, one at a time, with every test still passing.
// The code was right in each; no test would have noticed if it stopped being so. Each has
// a test now that fails when its line is broken:
//
//    1  "another request with this key is still running" (409) at go-live keeps the key   here; probes.test.js (five at once)
//    2  the page that was just paid is not itself sent for closing                         here
//    3  a written-down page still open at Stripe is kept, and tried again                  here
//    4  a written-down page that no longer exists is forgotten                             here
//    5  a written-down page that was paid is settled by the timer                          here
//    6  money that went back on the other side of Stripe (test or real) is not noted       here
//    7  a dispute notice is read again from Stripe, not believed                           second-look.test.js (two tests)
//    8  a refund of nothing is not noted                                                   here
//    9  notes whose mail failed are mailed at the next round                               here
//   10  a note that a person closed is not mailed                                          here
//   11  the sign-in cookie is marked Secure under an https address                         here
//   12  the function behind the sign-in form writes no link without our own address        here
//   13  the last check before a link is written holds by itself                            here
//   14  "Back to the payment page" is not offered for a page about to run out              here
//
// Seven was caught by the time these were written: two tests of the second look fail
// without its line. One was caught too, by the five calls at once in probes.test.js, but
// not in every run: that test meets a 409 only if two of its five calls overlap at the
// stand-in, and in one whole run of the suite with the line broken it passed. The test
// here plays the 409 itself.
//
// Twelve and thirteen are doors behind other doors. With the doors in front standing,
// neither can be seen from outside, so their tests come in from behind: twelve calls the
// function itself, and thirteen takes our address away after the first door has let the
// call through. Each says so where it does.
//
// Played against the Worker in Cloudflare's local runtime, with the door between it and
// the stand-in for Stripe (see door.js), and in this process on the same database where
// a test needs a mailer that fails or a set-up the Worker was not started with. Every
// person and address is made up (.example, and the network ranges kept for examples).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, sessionIdFrom, linkMailedTo, MIRA } from './helpers.js';
import { startWorldBehindDoor } from './door.js';
import { handle, tick, needsAPerson, dealtWith } from '../src/app.js';
import { handleEvent, reconcile } from '../src/accounts.js';
import { requestLink, sendWelcome } from '../src/signin.js';
import { standInMailer } from '../src/mail.js';
import { settings } from '../src/settings.js';

let world; let standIn; let door;
before(async () => { ({ world, door } = await startWorldBehindDoor(startWorld)); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { door.reset(); await world.reset(); });

const now = () => Math.floor(Date.now() / 1000);
const account = () => world.one('SELECT * FROM accounts');
const notes = () => world.all('SELECT id, kind, ref, detail, told_at, closed_at FROM attention ORDER BY id');
const mails = () => world.all('SELECT to_address, subject, body FROM outbox ORDER BY id');
const links = async () => (await world.one('SELECT COUNT(*) AS n FROM signin_links')).n;
const invoicesOf = (sub) => [...standIn.invoices.values()].filter((inv) => inv.subscription === sub);
const feeCalls = (sub) => door.seen.filter((c) => c.method === 'POST' && c.url === `/v1/subscriptions/${sub}`);
const closings = () => door.seen.filter((c) => c.method === 'POST' && c.url.endsWith('/expire'));
const written = () => world.all('SELECT stripe_session_id, tries FROM pages_to_close ORDER BY stripe_session_id');
const writeDown = (sessionId, signupId = null) => world.run("INSERT INTO pages_to_close (stripe_session_id, signup_id, why, noted_at) VALUES (?, ?, 'its request lost its turn', ?)", sessionId, signupId, now());
const moneyBack = () => world.all("SELECT type, outcome FROM stripe_events WHERE type LIKE 'charge.%' ORDER BY type, id");
// The charge that the payment of a page made, as the stand-in holds it.
const chargeOf = (sessionId) => standIn.charges.get(standIn.invoices.get(standIn.sessions.get(sessionId).invoice).charge);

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

// The address the notes for a person are mailed to, where a test sets one.
const OFFICE = 'office@owner-firm.example';

// A Stripe that must not be asked: any call fails the test that made it.
const noStripe = new Proxy({}, { get: (_, name) => () => { throw new Error(`Stripe was asked (${String(name)}) where nothing called for it`); } });

// ---- 1: 409 at go-live ---------------------------------------------------------------------------------

test('Stripe says "another request with this key is still running" (409) at go-live: the key stays, nobody is called, and the next try starts one fee under the same key', async () => {
  const { b, sub, site } = await client();
  door.rule({ name: 'still-running', method: 'POST', path: new RegExp(`^/v1/subscriptions/${sub}$`), fail: 409, type: 'idempotency_error', code: 'idempotency_key_in_use' });
  await b.post('/dev/site-live');
  assert.deepEqual(await world.one('SELECT state, fee_attempt FROM sites'), { state: 'live', fee_attempt: 0 }, 'the site is live, and the key of its first try still stands');
  assert.deepEqual(await notes(), [], 'a call that is still running is no refusal: nobody is asked to look');
  assert.equal(invoicesOf(sub).length, 1, 'only the setup fee so far');
  // The timer tries again. Under a new key Stripe would run the call a second time,
  // beside the one it is still at work on: that is the second monthly fee.
  await world.tick();
  assert.deepEqual(feeCalls(sub).map((c) => c.key), [`site-live:${site}:0`, `site-live:${site}:0`]);
  assert.equal((await account()).subscription_status, 'active');
  assert.equal(invoicesOf(sub).length, 2, 'the setup fee and one monthly fee');
  assert.equal((await world.counts()).attention, 0);
  assert.equal((await world.one('SELECT fee_attempt AS n FROM sites')).n, 0);
});

// ---- 2: the page that was just paid ---------------------------------------------------------------------

test('the payment of a sign-up\'s own page closes nothing: Stripe is not asked to close the page that was just paid, and nothing is written down for the timer', async () => {
  const { sessionId } = await signUpAndPay(world);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.deepEqual(closings(), [], 'no closing was asked of Stripe');
  assert.deepEqual(await written(), [], 'and no page waits for the timer to close it');
  assert.equal(standIn.sessions.get(sessionId).status, 'complete');
  // Told again by Stripe, and looked at by the timer: still nothing to close.
  const completed = standIn.state.events.find((e) => e.type === 'checkout.session.completed');
  assert.equal((await standIn.deliver({ ...completed, id: `${completed.id}again` })).status, 200);
  const round = await tick(envHere());
  assert.equal(round.closed, 0);
  assert.equal(round.failed, 0);
  assert.deepEqual(closings(), []);
  // The round above ran in this process and went to the stand-in past the door, so the
  // door saw none of its calls: the stand-in's own list is asked as well.
  assert.deepEqual(standIn.state.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/expire')), []);
  assert.deepEqual(await written(), []);
});

// ---- 3, 4, 5: pages written down for closing --------------------------------------------------------------

test('a written-down page that Stripe will not close while it is still open is kept and tried again, round after round, until Stripe closes it', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  const signup = await world.one('SELECT id FROM signups');
  await writeDown(sessionId, signup.id);
  // Stripe refuses the closing, for a reason of its own, and says of the page: open.
  door.rule({ name: 'refuse-close', method: 'POST', path: /\/expire$/, fail: 403, type: 'invalid_request_error', code: 'permission_denied', always: true });
  await world.tick();
  assert.deepEqual(await written(), [{ stripe_session_id: sessionId, tries: 1 }], 'still open at Stripe: the row stays, or nobody would watch the page');
  await world.tick();
  assert.deepEqual(await written(), [{ stripe_session_id: sessionId, tries: 2 }]);
  assert.equal(standIn.sessions.get(sessionId).status, 'open');
  assert.equal(closings().length, 2, 'asked once in each round');
  // Whatever stood in the way is gone.
  door.reset();
  await world.tick();
  assert.deepEqual(await written(), [], 'closed, and only then forgotten');
  assert.equal(standIn.sessions.get(sessionId).status, 'expired');
  assert.equal((await world.counts()).accounts, 0);
});

test('a written-down page that no longer exists at Stripe is forgotten at the first round; one that Stripe will neither close nor show is kept', async () => {
  await writeDown('cs_test_standinGoneForGood');
  await world.tick();
  assert.deepEqual(await written(), [], 'Stripe says "no such page" to the closing and to the reading: nothing is left to close');
  assert.equal(closings().length, 1, 'asked once, and never again');
  await world.tick();
  assert.equal(closings().length, 1);

  // The other way round: the page is there and open, the closing is refused, and the
  // reading fails. What is not known is not forgotten.
  const started = await world.browser().signUp();
  const sessionId = sessionIdFrom(started.location);
  await writeDown(sessionId);
  door.rule({ name: 'refuse-close', method: 'POST', path: /\/expire$/, fail: 403, always: true });
  door.rule({ name: 'no-reading', method: 'GET', path: new RegExp(`^/v1/checkout/sessions/${sessionId}$`), fail: 500, always: true });
  await world.tick();
  assert.deepEqual(await written(), [{ stripe_session_id: sessionId, tries: 1 }]);
  door.reset();
  await world.tick();
  assert.deepEqual(await written(), []);
  assert.equal(standIn.sessions.get(sessionId).status, 'expired');
});

test('a written-down page that was paid, with every notice lost: the timer finds the payment, makes the account, and forgets the row', async () => {
  standIn.state.hold = true;                       // Stripe's notices never arrive
  const { sessionId } = await signUpAndPay(world);
  const signup = await world.one('SELECT id, state FROM signups');
  assert.equal(signup.state, 'open');
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });
  await writeDown(sessionId, signup.id);
  // The sign-up is minutes too young for the timer's own look at open pages: the
  // written-down row is the only thing that leads the timer to this payment.
  await world.tick();
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 }, 'money and no account would be the fault');
  assert.equal((await account()).stripe_session_id, sessionId);
  assert.equal((await world.one('SELECT state FROM signups')).state, 'paid');
  assert.deepEqual(await written(), [], 'a paid page needs no closing');
  assert.equal(standIn.sessions.get(sessionId).status, 'complete');
  await world.tick();
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 }, 'once');
});

// ---- 6, 8: money that went back, and is not ours to note --------------------------------------------------

test('money that went back on the other side of Stripe (real money, read by a trial set-up) is noted nowhere: a refund, a dispute and its closing', async () => {
  const { sessionId, id } = await client();
  chargeOf(sessionId).livemode = true;              // the charge stands on the real-money side
  await standIn.refund(sessionId, { amount: 5000 });
  const dispute = await standIn.dispute(sessionId);
  await standIn.closeDispute(dispute.id, 'lost');
  assert.deepEqual(await moneyBack(), [
    { type: 'charge.dispute.closed', outcome: 'money back: the other mode' },
    { type: 'charge.dispute.created', outcome: 'money back: the other mode' },
    { type: 'charge.refunded', outcome: 'money back: the other mode' },
  ], 'each notice was taken, read again, and set aside');
  assert.deepEqual(await notes(), [], 'no note about money that is not this set-up\'s');
  assert.deepEqual(await world.all('SELECT * FROM money_back_waiting'), [], 'and nothing kept for later');

  // The same charge on our own side is noted: the silence above was the mode's.
  chargeOf(sessionId).livemode = false;
  await standIn.refund(sessionId, { amount: 1000 });
  assert.deepEqual((await notes()).map((n) => [n.kind, JSON.parse(n.detail).account, JSON.parse(n.detail).refunded_cents]), [['money_refunded', id, 6000]]);

  // And the other way round, which no set-up of the Worker can play today: the service
  // for real money is told of a refund in Stripe's test area.
  const asked = [];
  const real = { live: true, db: world.db, now, log() {}, stripe: { async getCharge(chargeId) { asked.push(chargeId); return { id: chargeId, livemode: false, customer: 'cus_standinSomeClient', amount: 590000, amount_refunded: 590000, refunded: true }; } } };
  assert.equal(await handleEvent(real, { type: 'charge.refunded', data: { object: { id: 'ch_standinFromTheTestArea' } } }), 'money back: the other mode');
  assert.deepEqual(asked, ['ch_standinFromTheTestArea']);
  assert.equal((await notes()).length, 1);
});

test('a notice of a refund for a charge that, read again, has nothing refunded is noted nowhere', async () => {
  const { sessionId, id } = await client();
  const charge = chargeOf(sessionId);
  await standIn.refund(sessionId, { amount: 0 });    // the notice comes; the charge says: nothing went back
  assert.equal(standIn.state.events.at(-1).type, 'charge.refunded');
  assert.equal(standIn.state.events.at(-1).data.object.amount_refunded, 0);
  assert.deepEqual(await moneyBack(), [{ type: 'charge.refunded', outcome: 'money back: nothing refunded' }]);
  assert.deepEqual(await notes(), [], 'a note would say "money was refunded" of money that was not');

  // A notice that lies the other way is read again too: it names a sum, the charge names none.
  const lie = structuredClone(standIn.state.events.at(-1));
  lie.id = `${lie.id}lie`; lie.data.object.amount_refunded = 590000; lie.data.object.refunded = true;
  assert.equal((await standIn.deliver(lie)).status, 200);
  assert.deepEqual(await notes(), []);

  // The first cent that does go back is noted.
  await standIn.refund(sessionId, { amount: 1 });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.ref, JSON.parse(n.detail).account]), [['money_refunded', `${charge.id}:1`, id]]);
});

// ---- 9, 10: the mail of notes ---------------------------------------------------------------------------

test('notes whose mail could not be sent are not counted as told: the next round mails them, once', async () => {
  const { sessionId } = await client();
  await standIn.refund(sessionId, { amount: 5000 });
  const dispute = await standIn.dispute(sessionId);
  await world.run('DELETE FROM outbox');
  assert.deepEqual((await notes()).map((n) => n.told_at), [null, null]);

  // A round of the timer whose mailer refuses. Only a stand-in mailer exists, and it
  // cannot fail, so this round runs in this process with a mailer that can.
  const lines = [];
  const tried = [];
  const broken = { env: { ATTENTION_MAIL_TO: OFFICE }, db: world.db, now, settings, stripe: noStripe, log: (line) => lines.push(line),
    mailer: { async send(mail) { tried.push(mail); throw new Error('the mail service is down'); } } };
  const round = await reconcile(broken);
  assert.equal(tried.length, 1, 'the mail was handed to the mailer');
  assert.equal(tried[0].to, OFFICE);
  assert.equal(round.told, 0, 'nobody was told');
  assert.equal(round.waiting_for_a_person, 2);
  assert.deepEqual((await notes()).map((n) => n.told_at), [null, null], 'so the notes do not say that somebody was');
  assert.ok(lines.some((line) => line.mail === 'the notes for a person could not be mailed'), 'and the log says why');
  assert.deepEqual(await mails(), []);

  // The mail service is back: the Worker's own timer mails both, in one mail.
  const next = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }));
  assert.equal(next.told, 2);
  const sent = await mails();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to_address, OFFICE);
  assert.match(sent[0].subject, /2 things wait for a person/);
  assert.match(sent[0].body, /refunded/);
  assert.match(sent[0].body, new RegExp(dispute.id));
  assert.ok((await notes()).every((n) => Number.isInteger(n.told_at)));
  assert.equal((await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }))).told, 0);
  assert.equal((await mails()).length, 1, 'once');
});

test('a note that a person closed before it was mailed is not mailed; an open one beside it is', async () => {
  const { sessionId } = await client();
  await standIn.refund(sessionId, { amount: 5000 });
  await world.run('DELETE FROM outbox');
  const [refund] = await needsAPerson(envHere());
  assert.equal(refund.kind, 'money_refunded');
  assert.equal(await dealtWith(envHere(), refund.id), true);

  // Only a closed note: no mail at all.
  const quiet = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }));
  assert.equal(quiet.told, 0);
  assert.equal(quiet.waiting_for_a_person, 0);
  assert.deepEqual(await mails(), [], 'a mail about something that is dealt with is noise');

  // A second note, open, beside it: one mail, about that one alone.
  const dispute = await standIn.dispute(sessionId);
  const round = await tick(envHere({ ATTENTION_MAIL_TO: OFFICE }));
  assert.equal(round.told, 1);
  const sent = await mails();
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /one thing waits for a person/);
  assert.match(sent[0].body, new RegExp(dispute.id));
  assert.equal(/money_refunded/.test(sent[0].body), false, 'the closed note is not in it');
  const after = await notes();
  assert.deepEqual(after.map((n) => [n.kind, n.told_at === null, n.closed_at === null]), [['money_refunded', true, false], ['payment_disputed', false, true]]);
});

// ---- 11: the cookie -------------------------------------------------------------------------------------

test('the sign-in cookie under an https address of our own is bound to the host and marked Secure, when it is set and when it is taken away; under plain http on one\'s own machine it is neither', async () => {
  await signUpAndPay(world);
  // The Worker's code in this process, on the same database, told that its own address
  // is an https one. The requests themselves arrive over plain http, as they do behind
  // a proxy: the setting decides, not the request.
  const HTTPS = 'https://signup.example';
  const env = envHere({ PUBLIC_ORIGIN: HTTPS });
  const post = (path, form, cookie) => handle(new Request(`http://127.0.0.1${path}`, { method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1', 'cf-connecting-ip': '198.51.100.91', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(form) }), env);
  assert.equal((await post('/sign-in', { email: MIRA })).status, 200);
  const link = await linkMailedTo(world, MIRA);
  assert.ok(link.url.startsWith(`${HTTPS}/sign-in/link?t=`), 'the mailed link leads to the https address');

  const used = await post('/sign-in/link', { t: link.secret });
  assert.equal(used.status, 303);
  const set = used.headers.getSetCookie();
  assert.equal(set.length, 1);
  assert.match(set[0], /^__Host-aiws=[A-Za-z0-9_-]{40,64}; /, 'the name a browser takes only from the host itself, over https');
  const attributes = set[0].split('; ').slice(1);
  assert.ok(attributes.includes('Secure'), 'never sent over plain http');
  assert.ok(attributes.includes('HttpOnly'));
  assert.ok(attributes.includes('SameSite=Lax'));
  assert.ok(attributes.includes('Path=/'));
  assert.equal(attributes.some((a) => /^domain=/i.test(a)), false, '__Host- allows no Domain');

  // That cookie signs in; the name for one's own machine does not, here.
  const pair = set[0].split(';')[0];
  const page = (cookie) => handle(new Request('http://127.0.0.1/account', { headers: { cookie } }), env);
  assert.equal((await page(pair)).status, 200);
  assert.equal((await page(pair.replace('__Host-aiws', 'aiws_local'))).status, 303);

  // Signing out takes away the same cookie, Secure as well: a browser would not
  // let a cookie without it overwrite a __Host- one.
  const out = await post('/sign-out', {}, pair);
  assert.equal(out.status, 303);
  assert.match(out.headers.getSetCookie()[0], /^__Host-aiws=; .*Max-Age=0; Secure$/);
  assert.equal((await page(pair)).status, 303, 'signed out');

  // On one's own machine, plain http: the Worker itself, as the other tests start it.
  const b = world.browser();
  await b.post('/sign-in', { email: MIRA });
  const local = await b.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  assert.equal(local.status, 303);
  const plainCookie = local.headers.getSetCookie();
  assert.equal(plainCookie.length, 1);
  assert.match(plainCookie[0], /^aiws_local=[A-Za-z0-9_-]{40,64}; /);
  assert.equal(/secure/i.test(plainCookie[0]), false, 'a Secure cookie would not come back over http, and nobody could sign in there');
});

test('with no address of our own set, how the request came decides the cookie\'s name: https takes away the Secure one, plain http the other', async () => {
  const env = envHere({ PUBLIC_ORIGIN: undefined });
  const signOut = (base) => handle(new Request(`${base}/sign-out`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: '' }), env);
  const overHttps = await signOut('https://signup.example');
  assert.equal(overHttps.status, 303);
  assert.match(overHttps.headers.getSetCookie()[0], /^__Host-aiws=; .*Max-Age=0; Secure$/);
  const overHttp = await signOut('http://127.0.0.1:8787');
  assert.match(overHttp.headers.getSetCookie()[0], /^aiws_local=; .*Max-Age=0$/);
});

// ---- 12, 13: no link without our own address ---------------------------------------------------------------

// The two tests below call the functions of sign-in themselves, with a context made here.
// Through the Worker neither line can be reached while the checks in front of it stand:
// the sign-in form refuses first, and so does the set-up.

test('the function behind the sign-in form, asked for a link with no plain address of our own: no link is written, nothing is mailed, and the log names the setting', async () => {
  await signUpAndPay(world);
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  for (const origin of ['', undefined, 'https://signup.example/a-path', 'ftp://signup.example']) {
    const lines = [];
    const ctx = { db: world.db, now, settings, origin, mailer: standInMailer(world.db, now), log: (line) => lines.push(line) };
    await requestLink(ctx, MIRA);
    assert.equal(await links(), 0, `no link row for ${origin}`);
    assert.deepEqual(await mails(), []);
    // Said as what it is, a setting that is missing, and not as a mail that failed.
    assert.equal(lines.length, 1);
    assert.match(String(lines[0].sign_in), /PUBLIC_ORIGIN is not set to a plain address/);
    assert.equal('mail' in lines[0], false);
  }
  // With the address, the same call mails a link built on it.
  const ctx = { db: world.db, now, settings, origin: world.origin, mailer: standInMailer(world.db, now), log() {} };
  await requestLink(ctx, MIRA);
  assert.equal(await links(), 1);
  assert.ok((await linkMailedTo(world, MIRA)).url.startsWith(`${world.origin}/sign-in/link?t=`));
});

test('the last check before a link is written holds by itself: if our address is lost after the check in front has passed, no link row is written and no mail goes out, for the welcome and for the sign-in form alike', async () => {
  await signUpAndPay(world);
  await world.run('UPDATE accounts SET welcome_mail_at = NULL');
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  const stale = await account();
  // A context whose address is there when the first check reads it, and gone from the
  // moment the clock is read, which both callers do between their own check and the
  // writing of the link. Nothing in the module loses its address this way today. It is
  // how the last door is reached with the doors in front of it open, as they would be
  // if one of them were ever taken out or got wrong.
  const losingItsAddress = () => {
    let lost = false;
    const lines = [];
    return { lines, ctx: { db: world.db, settings, mailer: standInMailer(world.db, now), log: (line) => lines.push(line),
      now() { lost = true; return now(); },
      get origin() { return lost ? '' : world.origin; } } };
  };

  const welcome = losingItsAddress();
  assert.equal(await sendWelcome(welcome.ctx, stale), false);
  assert.equal(await links(), 0, 'no link row');
  assert.deepEqual(await mails(), [], 'and no mail with a link that leads nowhere');
  assert.equal((await account()).welcome_mail_at, null, 'the welcome stays owed');
  assert.deepEqual(welcome.lines.map((line) => line.mail), ['welcome failed']);

  const form = losingItsAddress();
  await requestLink(form.ctx, MIRA);
  assert.equal(await links(), 0);
  assert.deepEqual(await mails(), []);
  assert.deepEqual(form.lines.map((line) => line.mail), ['sign-in link failed']);

  // The owed welcome is sent once the address is there again: the timer's own round.
  await world.run('UPDATE accounts SET created_at = created_at - 120');
  await world.tick();
  const sent = await mails();
  assert.equal(sent.length, 1);
  assert.ok((await linkMailedTo(world, MIRA)).url.startsWith(`${world.origin}/sign-in/link?t=`));
});

// ---- 14: back to a page that is about to run out -----------------------------------------------------------

test('"Back, without paying" offers the way back to the payment page only while that page has more than a minute left; after that it offers a new start', async () => {
  const b = world.browser();
  const started = await b.signUp();
  const sessionId = sessionIdFrom(started.location);
  const signup = await world.one('SELECT id, session_expires_at FROM signups');
  const back = () => b.get(`/sign-up/back?signup=${signup.id}`);

  const early = await back();
  assert.equal(early.status, 200);
  assert.match(early.text, /<h1>Nothing was charged<\/h1>/);
  assert.match(early.text, /<form method="post" action="\/sign-up\/resume">/);
  assert.match(early.text, /Back to the payment page/);
  assert.equal(/Start again/.test(early.text), false);

  // Half a minute left, by our own record. At Stripe the page is still open: only the
  // time decides here.
  await world.run('UPDATE signups SET session_expires_at = ? WHERE id = ?', now() + 30, signup.id);
  const late = await back();
  assert.equal(late.status, 200);
  assert.equal(standIn.sessions.get(sessionId).status, 'open');
  assert.match(late.text, /<h1>Nothing was charged<\/h1>/, 'still true, and still said');
  assert.equal(/action="\/sign-up\/resume"|Back to the payment page/.test(late.text), false, 'no way back to a page that closes while the client walks to it');
  assert.match(late.text, /Start again/);

  // The time put back: offered again, and the way back leads to the same page.
  await world.run('UPDATE signups SET session_expires_at = ? WHERE id = ?', signup.session_expires_at, signup.id);
  assert.match((await back()).text, /Back to the payment page/);
  const resumed = await b.post('/sign-up/resume', { signup: signup.id });
  assert.equal(resumed.status, 303);
  assert.equal(resumed.location, started.location);
});
