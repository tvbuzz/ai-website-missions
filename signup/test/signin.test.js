// Sign-in by a link in the mail: single use, short-lived, and bound to the address that
// paid. Played against the Worker in Cloudflare's local runtime.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, signUpAndPay, linkMailedTo, MIRA, JONAS } from './helpers.js';
import { sendWelcome } from '../src/signin.js';
import { standInMailer } from '../src/mail.js';
import { settings } from '../src/settings.js';

let world;
before(async () => { world = await startWorld(); });
after(async () => { await world.stop(); });
beforeEach(async () => { await world.reset(); });

const signedInAs = async (b) => {
  const page = await b.get('/account');
  return page.status === 200 ? /Signed in as<\/dt><dd>([^<]+)</.exec(page.text)?.[1] : null;
};

test('a sign-in link used twice works once', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const first = world.browser();
  const second = world.browser();

  assert.equal((await first.post('/sign-in/link', { t: link.secret })).status, 303);
  assert.equal(await signedInAs(first), MIRA);

  const again = await second.post('/sign-in/link', { t: link.secret });
  assert.equal(again.status, 410);
  assert.match(again.text, /This link no longer works/);
  assert.equal(again.headers.getSetCookie().length, 0, 'no cookie is handed out');
  assert.equal(await signedInAs(second), null);
  assert.equal((await second.get(link.url)).status, 410, 'and the link now says so when opened');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM sessions')).n, 1);
});

test('a sign-in link pressed in two places at the same moment signs in one of them', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const browsers = [world.browser(), world.browser(), world.browser(), world.browser()];
  const results = await Promise.all(browsers.map((b) => b.post('/sign-in/link', { t: link.secret })));
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 410, 410, 410]);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM sessions')).n, 1);
});

test('opening a link does not use it up: a mail scanner may open it first', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const scanner = world.browser();
  for (let i = 0; i < 5; i += 1) assert.equal((await scanner.get(link.url)).status, 200);
  assert.equal(await signedInAs(scanner), null, 'opening signs nobody in');
  const reader = world.browser();
  assert.equal((await reader.post('/sign-in/link', { t: link.secret })).status, 303);
  assert.equal(await signedInAs(reader), MIRA);
});

test('a sign-in link is short-lived: after its minutes it opens nothing', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const row = await world.one('SELECT created_at, expires_at FROM signin_links');
  assert.equal(row.expires_at - row.created_at, 15 * 60, 'fifteen minutes, from the settings file');
  await world.run('UPDATE signin_links SET expires_at = ?', Math.floor(Date.now() / 1000) - 1);
  const b = world.browser();
  assert.equal((await b.get(link.url)).status, 410);
  assert.equal((await b.post('/sign-in/link', { t: link.secret })).status, 410);
  assert.equal(await signedInAs(b), null);
});

test('a link by another address: nobody can have a link sent anywhere but to the address that paid', async () => {
  await signUpAndPay(world, { email: MIRA });
  const b = world.browser();
  // Asking for another address: the same page as for a real one, and no mail.
  const stranger = await b.post('/sign-in', { email: JONAS });
  const known = await b.post('/sign-in', { email: MIRA });
  assert.equal(stranger.status, 200);
  assert.equal(stranger.text, known.text, 'the form tells nobody who is a client');
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM outbox WHERE to_address != ?', MIRA)).n, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links WHERE email != ?', MIRA)).n, 0);
  // Extra fields do not steer the mail elsewhere.
  await b.post('/sign-in', { email: MIRA, to: JONAS, account: 'acct_x', 'email[]': JONAS });
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM outbox WHERE to_address != ?', MIRA)).n, 0);
});

test('a link by another address: one client\'s link opens that client\'s account and no other', async () => {
  await signUpAndPay(world, { email: MIRA, company: 'Northgate Advisory' });
  await signUpAndPay(world, { email: JONAS, company: 'Harbour Lane', tier: 'solo', yomli_experts: 0 });
  const mira = world.browser();
  await mira.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  const page = await mira.get('/account');
  assert.ok(page.text.includes(MIRA) && page.text.includes('Northgate Advisory'));
  assert.equal(page.text.includes(JONAS) || page.text.includes('Harbour Lane'), false);
  // The billing page is opened for her customer record at Stripe, whatever the form says.
  const jonasCustomer = (await world.one('SELECT stripe_customer_id AS c FROM accounts WHERE email = ?', JONAS)).c;
  const miraCustomer = (await world.one('SELECT stripe_customer_id AS c FROM accounts WHERE email = ?', MIRA)).c;
  await mira.post('/account/billing', { customer: jonasCustomer, account: 'x' });
  const call = world.standIn.state.requests.findLast((r) => r.path === '/v1/billing_portal/sessions');
  assert.ok(call.body.includes(miraCustomer));
  assert.equal(call.body.includes(jonasCustomer), false);
});

test('a link by another address: a link stops working if the account no longer has the address it was sent to', async () => {
  await signUpAndPay(world, { email: MIRA });
  const link = await linkMailedTo(world, MIRA);
  await world.run('UPDATE accounts SET email = ?', JONAS);
  const b = world.browser();
  assert.equal((await b.post('/sign-in/link', { t: link.secret })).status, 410);
  assert.equal(await signedInAs(b), null);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM sessions')).n, 0);
});

test('a link that was changed, cut short or made up opens nothing', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const b = world.browser();
  const flipped = link.secret.slice(0, -1) + (link.secret.endsWith('A') ? 'B' : 'A');
  for (const t of [flipped, link.secret.slice(0, 20), '', 'x'.repeat(43), `${link.secret}'--`, "' OR 1=1 --"]) {
    assert.equal((await b.post('/sign-in/link', { t })).status, 410, JSON.stringify(t));
  }
  assert.equal(await signedInAs(b), null);
  // The true link still works after all that.
  assert.equal((await b.post('/sign-in/link', { t: link.secret })).status, 303);
});

test('asking for a new link: the newest signs in, the older ones are spent with it, and three is the most', async () => {
  await signUpAndPay(world);
  const welcome = await linkMailedTo(world, MIRA);
  const b = world.browser();
  await b.post('/sign-in', { email: MIRA });
  const newer = await linkMailedTo(world, MIRA);
  assert.notEqual(newer.secret, welcome.secret);
  for (let i = 0; i < 6; i += 1) await b.post('/sign-in', { email: MIRA });
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links')).n, 3, 'no more than three open at a time');
  assert.equal((await world.counts()).mails, 3);

  const newest = await linkMailedTo(world, MIRA);
  assert.equal((await b.post('/sign-in/link', { t: newest.secret })).status, 303);
  assert.equal((await world.browser().post('/sign-in/link', { t: welcome.secret })).status, 410);
  assert.equal((await world.browser().post('/sign-in/link', { t: newer.secret })).status, 410);
});

test('signing out ends it, and a made-up cookie signs nobody in', async () => {
  await signUpAndPay(world);
  const b = world.browser();
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  assert.equal(await signedInAs(b), MIRA);
  const cookie = [...b.jar][0];
  await b.post('/sign-out');
  assert.equal((await b.get('/account')).location, '/sign-in');
  // The old cookie, kept by a thief, is dead too.
  const thief = world.browser();
  thief.jar.set(cookie[0], cookie[1]);
  assert.equal((await thief.get('/account')).location, '/sign-in');
  thief.jar.set(cookie[0], 'A'.repeat(43));
  assert.equal((await thief.get('/account')).location, '/sign-in');
  assert.equal((await thief.post('/account/billing')).location, '/sign-in');
  assert.equal(world.standIn.state.requests.some((r) => r.path === '/v1/billing_portal/sessions'), false);
});

test('only fingerprints are kept: neither a link nor a cookie can be read out of the database', async () => {
  await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const b = world.browser();
  await b.post('/sign-in/link', { t: link.secret });
  const cookie = [...b.jar][0][1];
  const everything = JSON.stringify([await world.all('SELECT * FROM signin_links'), await world.all('SELECT * FROM sessions'), await world.all('SELECT * FROM accounts')]);
  assert.equal(everything.includes(link.secret), false);
  assert.equal(everything.includes(cookie), false);
});

test('the welcome mail is claimed in the database: three senders who all believe it unsent send one mail', async () => {
  await signUpAndPay(world);
  // Back to the moment before the mail: three deliveries each hold a copy of the account
  // that says "no welcome mail yet".
  await world.run('UPDATE accounts SET welcome_mail_at = NULL');
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  const stale = await world.one('SELECT * FROM accounts');
  const clock = () => Math.floor(Date.now() / 1000);
  const ctx = { db: world.db, now: clock, settings, origin: world.origin, mailer: standInMailer(world.db, clock), log() {} };
  const sent = await Promise.all([sendWelcome(ctx, stale), sendWelcome(ctx, stale), sendWelcome(ctx, stale)]);
  assert.deepEqual(sent.sort(), [false, false, true]);
  assert.equal((await world.counts()).mails, 1);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links')).n, 1);
});

test('a welcome mail that could not be sent is tried again by the next delivery', async () => {
  await signUpAndPay(world);
  await world.run('UPDATE accounts SET welcome_mail_at = NULL');
  await world.run('DELETE FROM outbox');
  const stale = await world.one('SELECT * FROM accounts');
  const clock = () => Math.floor(Date.now() / 1000);
  const broken = { db: world.db, now: clock, settings, origin: world.origin, mailer: { async send() { throw new Error('the mail service is down'); } }, log() {} };
  assert.equal(await sendWelcome(broken, stale), false);
  assert.equal((await world.one('SELECT welcome_mail_at AS at FROM accounts')).at, null, 'the claim was given back');
  // The same payment, told again by Stripe, sends it.
  const completed = world.standIn.state.events.find((e) => e.type === 'checkout.session.completed');
  await world.run('DELETE FROM stripe_events');
  assert.equal((await world.standIn.deliver(completed)).status, 200);
  assert.equal((await world.counts()).mails, 1);
});

test('a welcome mail that could not be sent when the payment was settled is sent by the timer', async () => {
  await signUpAndPay(world);
  // As it stands after a mail service's outage: the account is there, the mail is not.
  await world.run('UPDATE accounts SET welcome_mail_at = NULL, created_at = created_at - 120');
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  await world.tick();
  assert.equal((await world.counts()).mails, 1);
  const link = await linkMailedTo(world, MIRA);
  assert.ok(link.url.startsWith(`${world.origin}/sign-in/link?t=`), 'and its link leads to us');
  await world.tick();
  assert.equal((await world.counts()).mails, 1, 'once');
  const b = world.browser();
  assert.equal((await b.post('/sign-in/link', { t: link.secret })).status, 303);
  assert.equal(await signedInAs(b), MIRA);
});

test('with no address of our own to put in it, no link is mailed, and the mail stays owed', async () => {
  await signUpAndPay(world);
  await world.run('UPDATE accounts SET welcome_mail_at = NULL');
  await world.run('DELETE FROM outbox');
  await world.run('DELETE FROM signin_links');
  const stale = await world.one('SELECT * FROM accounts');
  const clock = () => Math.floor(Date.now() / 1000);
  const ctx = { db: world.db, now: clock, settings, origin: '', mailer: standInMailer(world.db, clock), log() {} };
  assert.equal(await sendWelcome(ctx, stale), false);
  assert.equal((await world.counts()).mails, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links')).n, 0);
  assert.equal((await world.one('SELECT welcome_mail_at AS at FROM accounts')).at, null);
});
