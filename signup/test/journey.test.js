// The way a client goes, in Cloudflare's local runtime with a local database, against
// the stand-in for Stripe: sales page, sign-up, payment page, account with an empty site
// record, sign-in link, account page, billing page. Nobody here is real.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startWorld, signUpAndPay, linkMailedTo, sessionIdFrom, MIRA, JONAS } from './helpers.js';
import { parseForm, STAND_IN_API_VERSION } from '../stand-in/stripe.js';

let world;
before(async () => { world = await startWorld(); });
after(async () => { await world.stop(); });
beforeEach(async () => { await world.reset(); });

test('a made-up client gets from the sales page to an account, an empty site record and a sign-in link', async () => {
  const b = world.browser();

  // 1. The sales page: three tiers at the working prices.
  const sales = await b.get('/');
  assert.equal(sales.status, 200);
  for (const text of ['Solo', 'Team', 'Firm', '$2,900', '$5,900', '$9,900', '$199', '$399', '$799', '$99']) assert.ok(sales.text.includes(text), `the sales page shows ${text}`);
  assert.match(sales.text, /href="\/sign-up\?tier=team/);

  // 2. The sign-up page says what is due today and what starts later.
  const form = await b.get('/sign-up?tier=team&billing=monthly');
  assert.equal(form.status, 200);
  assert.match(form.text, /Go to payment: \$5,900 today/);
  assert.equal(/name="(card|number|cvc|expiry)/i.test(form.text), false, 'no page of ours asks for a card');

  // 3. Sign-up leads to the payment page, which is not ours.
  const started = await b.signUp({ email: MIRA, tier: 'team', billing: 'monthly' });
  assert.equal(started.status, 303);
  assert.ok(started.location.startsWith(`${world.stripeOrigin}/c/pay/cs_test_`), 'the browser is sent to the payment page');
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 }, 'nothing exists before the payment');

  const payPage = await b.get(started.location);
  assert.equal(payPage.status, 200);
  assert.match(payPage.text, /Pay \$5,900 today/);
  assert.match(payPage.text, /STAND-IN for Stripe/);

  // 4. The client pays. The stand-in sends its three events, then sends the browser back.
  const paid = await b.post(started.location, { pays_by: 'card' });
  assert.equal(paid.status, 303);
  assert.ok(paid.location.startsWith(`${world.origin}/sign-up/done?session=cs_test_`));
  assert.deepEqual(world.standIn.state.deliveries.map((d) => [d.type, d.status]), [
    ['customer.subscription.created', 200], ['invoice.paid', 200], ['checkout.session.completed', 200],
  ]);

  // 5. One account, one empty site record, one mail.
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  const account = await world.one('SELECT * FROM accounts');
  assert.equal(account.email, MIRA);
  assert.equal(account.tier, 'team');
  assert.equal(account.paid_at_signup_cents, 590000);
  assert.equal(account.setup_still_due_cents, 0);
  assert.equal(account.subscription_status, 'trialing', 'the monthly fee has not started');
  // Team has 45 days for changes: that is the latest day the fee starts.
  assert.ok(account.trial_end > account.created_at + 44 * 86400 && account.trial_end <= account.created_at + 45 * 86400 + 60);
  const site = await world.one('SELECT * FROM sites');
  assert.deepEqual([site.account_id, site.state, site.went_live_at], [account.id, 'empty', null]);
  assert.equal((await world.one('SELECT state FROM signups')).state, 'paid');

  // 6. The page the client lands on names the address only in part.
  const landing = await b.get(paid.location);
  assert.equal(landing.status, 200);
  assert.match(landing.text, /Your account is open/);
  assert.equal(landing.text.includes(MIRA), false, 'the landing page does not print the whole address');
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 }, 'landing makes nothing twice');

  // 7. The mail went to the address that paid, and holds the link.
  const mail = await world.one('SELECT * FROM outbox');
  assert.equal(mail.to_address, MIRA);
  const link = await linkMailedTo(world, MIRA);
  assert.ok(link.url.startsWith(`${world.origin}/sign-in/link?t=`));
  // Only the link's fingerprint is kept.
  const row = await world.one('SELECT * FROM signin_links');
  assert.equal(row.token_hash, createHash('sha256').update(link.secret).digest('hex'));
  assert.equal(JSON.stringify(await world.all('SELECT * FROM signin_links')).includes(link.secret), false);

  // 8. Not signed in yet.
  assert.equal((await b.get('/account')).location, '/sign-in');

  // 9. Opening the link shows a button; pressing it signs in.
  const opened = await b.get(link.url);
  assert.equal(opened.status, 200);
  assert.match(opened.text, /<button type="submit">Sign in<\/button>/);
  const signedIn = await b.post('/sign-in/link', { t: link.secret });
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.location, '/account');
  const cookie = signedIn.headers.getSetCookie()[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);

  // 10. The account page.
  const page = await b.get('/account');
  assert.equal(page.status, 200);
  for (const text of [MIRA, 'Northgate Advisory', 'Team, paid monthly', '$5,900', 'Starts the day your site goes live', 'Not started yet']) assert.ok(page.text.includes(text), `the account page shows: ${text}`);

  // 11. The billing page is Stripe's own, opened for this client's own customer record.
  const billing = await b.post('/account/billing');
  assert.equal(billing.status, 303);
  assert.ok(billing.location.startsWith(`${world.stripeOrigin}/p/session/bps_`));
  const portalCall = world.standIn.state.requests.find((r) => r.path === '/v1/billing_portal/sessions');
  assert.equal(parseForm(portalCall.body).customer, account.stripe_customer_id);
  assert.equal((await b.get(billing.location)).status, 200);
});

test('what Stripe is asked to charge is what the client was shown', async () => {
  const b = world.browser();
  const started = await b.signUp({ email: MIRA, tier: 'firm', billing: 'yearly', yomli_experts: 5 });
  assert.equal(started.status, 303);
  const call = world.standIn.state.requests.find((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
  assert.equal(call.version, STAND_IN_API_VERSION);
  assert.match(call.idempotencyKey, /^signup:su_[A-Za-z0-9_-]+:1$/);
  const asked = parseForm(call.body);
  assert.equal(asked.mode, 'subscription');
  // Setup $9,900 once; the site at ten months of $799; Yomli at twelve months of $99, five times.
  assert.deepEqual(asked.line_items.map((l) => [l.price_data.unit_amount, l.price_data.recurring?.interval ?? 'once', l.quantity]), [['990000', 'once', '1'], ['799000', 'year', '1'], ['118800', 'year', '5']]);
  assert.equal(asked.subscription_data.trial_period_days, '60', 'Firm: the fee starts after its 60 days for changes at the latest');
  assert.equal(asked.customer_email, MIRA);
  const session = world.standIn.view.session(sessionIdFrom(started.location));
  assert.equal(session.amount_total, 990000, 'today: the setup fee and nothing else');

  const shown = await b.get('/sign-up?tier=firm&billing=yearly&yomli_experts=5');
  assert.match(shown.text, /Go to payment: \$9,900 today/);
  assert.ok(shown.text.includes('$13,930'), 'the yearly sum shown is the sum asked for: 7,990 + 5 x 1,188');
});

test('the events may be late: the page the client lands on makes the account by itself', async () => {
  world.standIn.state.hold = true;
  const { browser: b, landing } = await signUpAndPay(world, { email: JONAS, tier: 'solo', yomli_experts: 0, company: 'Harbour Lane' });
  assert.equal(world.standIn.state.deliveries.length, 0);
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });

  const page = await b.get(landing);
  assert.equal(page.status, 200);
  assert.match(page.text, /Your account is open/);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  assert.equal((await world.one('SELECT paid_at_signup_cents AS paid FROM accounts')).paid, 290000);

  // The late events then change nothing.
  const late = await world.standIn.deliverHeld();
  assert.deepEqual(late.map((d) => d.status), [200, 200, 200]);
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
});

test('where terms and a privacy notice belong, the pages say that they are missing', async () => {
  const b = world.browser();
  assert.match((await b.get('/')).text, /\[Terms: the owner's page is not linked yet\]/);
  assert.match((await b.get('/')).text, /\[Privacy notice: /);
  assert.match((await b.get('/sign-up')).text, /\[Left to the owner: the sentence on terms and privacy/);
});

test('what a client types is shown as text, never run as a page', async () => {
  const { browser: b } = await signUpAndPay(world, { email: MIRA, company: '<script>alert(1)</script> & Sons' });
  const link = await linkMailedTo(world, MIRA);
  await b.post('/sign-in/link', { t: link.secret });
  const page = await b.get('/account');
  assert.equal(page.text.includes('<script>alert(1)</script>'), false);
  assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; Sons'));
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
});
