// Probes of the whole module, as a stranger or a careless client would try it: money
// that must not move twice, what a browser may not change, what must not leak, and where
// a browser may be sent. First written by the review of this module and taken over from
// it. Every person and address is made up (.example).
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startWorld, signUpAndPay, sessionIdFrom, linkMailedTo, hiddenFields, MIRA, JONAS } from './helpers.js';
import { sessionCookie } from '../src/signin.js';
import { settings } from '../src/settings.js';

let world; let standIn;
before(async () => { world = await startWorld(); standIn = world.standIn; });
after(async () => { await world.stop(); });
beforeEach(async () => { await world.reset(); });

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- money ------------------------------------------------------------------------------------

test('paid, every notice held back, and the client sends the sign-up form again: no second page', async () => {
  const b = world.browser();
  standIn.state.hold = true;
  const started = await b.signUp();
  await standIn.pay(sessionIdFrom(started.location));
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });
  const again = await b.signUp();
  assert.equal(again.status, 303);
  assert.match(again.location, /^\/sign-up\/done\?session=cs_test_/);
  assert.equal(standIn.sessions.size, 1, 'no second payment page was asked for');
  assert.deepEqual(await world.counts(), { accounts: 1, sites: 1, mails: 1, attention: 0 });
  // Another plan, after paying: a sign-in link, not a page.
  const other = await b.signUp({ tier: 'firm' });
  assert.equal(other.status, 200);
  assert.match(other.text, /Check your mail/);
  assert.equal(standIn.sessions.size, 1);
});

test('the browser cannot change a sum, a plan or a price', async () => {
  const b = world.browser();
  const sent = () => standIn.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions').length;
  const soloForm = hiddenFields((await b.get('/sign-up?tier=solo&billing=monthly&yomli_experts=0')).text, '/sign-up');
  const teamForm = hiddenFields((await b.get('/sign-up?tier=team&billing=monthly')).text, '/sign-up');

  // The cheapest plan's sum on the dearest plan.
  let r = await b.post('/sign-up', { ...soloForm, tier: 'firm', email: MIRA });
  assert.equal(r.status, 409); assert.equal(sent(), 0);
  // Team with no Yomli (Team must take one), a monthly sum on yearly, odd numbers.
  for (const change of [{ yomli_experts: '0' }, { billing: 'yearly' }, { yomli_experts: '-1' }, { yomli_experts: '1.5' }, { yomli_experts: '1e1' }, { yomli_experts: '99' }, { tier: '__proto__' }, { tier: 'constructor' }, { shown: '1.1.monthly' }, { shown: '' }]) {
    r = await b.post('/sign-up', { ...teamForm, ...change, email: MIRA });
    const ok = r.status === 409 || r.status === 400 || (r.status === 303 && false);
    if (r.status === 303) {
      // If it went through, it must be at the true Team sum (a value that fell back to the default).
      const s = [...standIn.sessions.values()].at(-1);
      assert.deepEqual(s.lines.map((l) => l.unit_amount * l.quantity), [590000, 39900, 9900], `changed ${JSON.stringify(change)}`);
      await world.reset();
    } else assert.ok(ok, `changed ${JSON.stringify(change)} answered ${r.status}`);
  }
  // Fields a client might add in the hope that we pass them on.
  r = await b.post('/sign-up', { ...teamForm, email: MIRA, setup_fee: '1', unit_amount: '1', amount: '1', price: '1', 'line_items[0][price_data][unit_amount]': '1', trial_period_days: '700', currency: 'jpy', discounts: 'FREE', allow_promotion_codes: 'true' });
  assert.equal(r.status, 303);
  const s = [...standIn.sessions.values()].at(-1);
  assert.deepEqual(s.lines.map((l) => [l.unit_amount, l.quantity, l.currency, l.recurring?.interval ?? 'once']), [[590000, 1, 'usd', 'once'], [39900, 1, 'usd', 'month'], [9900, 1, 'usd', 'month']]);
  assert.equal(String(s.subscription_data.trial_period_days), '45', 'Team: its own 45 days, whatever the form sent');
  // Field by field, and not by searching the whole body: it also holds an id and a point
  // in time, and now and then one of those has "700" in it.
  const asked = [...new URLSearchParams(standIn.state.requests.findLast((q) => q.path === '/v1/checkout/sessions').body)];
  assert.deepEqual(asked.filter(([key]) => /discount|promotion|coupon/.test(key)), []);
  assert.deepEqual(asked.filter(([key]) => key.endsWith('[currency]')).map(([, value]) => value), ['usd', 'usd', 'usd']);
  assert.deepEqual(asked.filter(([key]) => key.includes('trial')), [['subscription_data[trial_period_days]', '45']]);
  assert.equal(asked.some(([, value]) => value === 'FREE'), false);
});

test('"the site went live" told five times at the same moment: every call to Stripe carries the one key of this site\'s first try, one fee is started, and no note is left', async () => {
  const { browser: b } = await signUpAndPay(world);
  await b.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  const answers = await Promise.all([1, 2, 3, 4, 5].map(() => b.post('/dev/site-live')));
  for (const r of answers) assert.equal(r.status, 303);
  const sub = (await world.one('SELECT stripe_subscription_id AS s FROM accounts')).s;
  const site = await world.one('SELECT id, fee_attempt FROM sites');
  const invoices = [...standIn.invoices.values()].filter((i) => i.subscription === sub);
  assert.equal(invoices.length, 2, 'the setup fee and one monthly fee');
  // The key is what makes Stripe run the call once. Without it this test fails: the
  // stand-in, like Stripe by its pages, runs a call with a key once, answers a second
  // one that comes while the first still runs with "still running" (409), and refuses a
  // call with no key outright once the fee has started.
  const calls = standIn.state.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`);
  // This bound cannot fail: each of the five makes one call at most. Whether two of them
  // meet at the stand-in, and one is answered 409, is chance. The guard against a second
  // fee is played for certain in fourteen-lines.test.js (a 409 made up by the door) and
  // in guarded-lines.test.js (a second call that meets the first still running).
  assert.ok(calls.length >= 1 && calls.length <= 5, `calls: ${calls.length}`);
  assert.deepEqual([...new Set(calls.map((c) => c.idempotencyKey))], [`site-live:${site.id}:0`], 'the key names the site and its first try, and nothing else');
  assert.equal(site.fee_attempt, 0, 'no call was taken for refused, so no new key was begun');
  assert.equal((await world.counts()).attention, 0, 'and nobody is asked to look at a fee that did start');
  assert.equal((await world.one('SELECT subscription_status AS s FROM accounts')).s, 'active');
});

test('a true event replayed with a fresh signature, and with its old one, does nothing more', async () => {
  const { sessionId } = await signUpAndPay(world);
  const before = await world.counts();
  const event = standIn.state.events.find((e) => e.type === 'checkout.session.completed');
  for (let i = 0; i < 3; i += 1) assert.equal((await standIn.deliver(event)).status, 200);
  assert.equal((await standIn.deliver(event, { timestamp: now() - 400 })).status, 400, 'older than five minutes: refused');
  // The same content under a new event id, as a forger with the secret could not do but Stripe may: still one account.
  const twin = { ...event, id: `${event.id}twin` };
  assert.equal((await standIn.deliver(twin)).status, 200);
  assert.deepEqual(await world.counts(), before);
  assert.equal(standIn.sessions.get(sessionId).status, 'complete');
});

// ---- sign-in, the session, hostile text, redirects ------------------------------------------

test('neither the link, the cookie, an address nor a secret is written to the Worker\'s log', async () => {
  const { browser: b } = await signUpAndPay(world, { email: MIRA });
  const link = await linkMailedTo(world, MIRA);
  await b.get(`/sign-in/link?t=${link.secret}`);
  await b.post('/sign-in/link', { t: link.secret });
  await b.post('/sign-in', { email: MIRA });
  await b.post('/sign-in', { email: JONAS });
  await b.get('/account'); await b.post('/account/billing'); await b.post('/dev/site-live');
  await world.tick();
  // Some refusals too, so that the log has lines in it.
  await fetch(`${world.origin}/stripe/webhook`, { method: 'POST', body: '{}', headers: { 'stripe-signature': 't=1,v1=00' } });
  await sleep(300);
  const log = world.logs.join('\n');
  const cookie = [...b.jar.values()][0];
  assert.ok(cookie && cookie.length >= 40);
  assert.ok(log.length > 0, 'the log is not empty');
  for (const [what, value] of [['the link\'s secret', link.secret], ['the cookie', cookie], ['the client\'s address', MIRA], ['the other address', JONAS], ['the signing secret', world.webhookSecret], ['the word Bearer', 'Bearer ']]) {
    assert.equal(log.includes(value), false, `${what} is in the log`);
  }
});

test('over https the cookie is bound to the host, kept from scripts and from other sites', () => {
  const c = sessionCookie({ origin: 'https://app.example', settings }, 'VALUE');
  assert.match(c, /^__Host-aiws=VALUE; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600; Secure$/);
});

test('one client never sees another\'s account or billing page', async () => {
  const one = await signUpAndPay(world, { email: MIRA, company: 'Northgate Advisory' });
  const two = await signUpAndPay(world, { email: JONAS, company: 'Harbour Lane' });
  await one.browser.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  await two.browser.post('/sign-in/link', { t: (await linkMailedTo(world, JONAS)).secret });
  const jonas = await world.one('SELECT id, stripe_customer_id AS c FROM accounts WHERE email = ?', JONAS);
  const mira = await world.one('SELECT id, stripe_customer_id AS c FROM accounts WHERE email = ?', MIRA);
  for (const address of ['/account', `/account?account=${jonas.id}`, `/account?id=${jonas.id}&email=${encodeURIComponent(JONAS)}`, `/account/${jonas.id}`]) {
    const page = await one.browser.get(address);
    assert.equal(page.text.includes(JONAS), false, address);
    assert.equal(page.text.includes('Harbour Lane'), false, address);
  }
  const r = await one.browser.post('/account/billing', { customer: jonas.c, account: jonas.id, return_url: 'https://elsewhere.example/' });
  assert.equal(r.status, 303);
  const asked = standIn.state.requests.findLast((q) => q.path === '/v1/billing_portal/sessions');
  assert.equal(decodeURIComponent(asked.body), `customer=${mira.c}&return_url=${world.origin}/account`);
  // Mira's link, pressed in Jonas's browser, signs that browser in as Mira, never the other way round.
  await one.browser.post('/sign-in', { email: MIRA });
  const fresh = await linkMailedTo(world, MIRA);
  const stranger = world.browser();
  await stranger.post('/sign-in/link', { t: fresh.secret });
  assert.ok((await stranger.get('/account')).text.includes(MIRA));
  // No link can be asked for to an address that is not the account's.
  const mailsBefore = (await world.counts()).mails;
  await stranger.post('/sign-in', { email: 'someone.else@elsewhere.example' });
  await stranger.post('/sign-in', { email: `${MIRA}, attacker@elsewhere.example` });
  await stranger.post('/sign-in', { email: `${MIRA}\r\nBcc: attacker@elsewhere.example` });
  await stranger.post('/sign-in', { email: `${MIRA}%0d%0aBcc:attacker@elsewhere.example` });
  const mails = await world.all('SELECT to_address FROM outbox');
  assert.ok(mails.every((m) => m.to_address === MIRA || m.to_address === JONAS), JSON.stringify(mails));
  assert.equal(mails.length, mailsBefore);
});

test('hostile text: nothing typed into a form or an address comes back as a page element', async () => {
  const b = world.browser();
  const bad = '"><script>alert(1)</script><img src=x onerror=alert(2)>';
  const q = encodeURIComponent(bad);
  const teamForm = hiddenFields((await b.get('/sign-up?tier=team&billing=monthly')).text, '/sign-up');
  const answers = [
    await b.get(`/sign-up?tier=${q}&billing=${q}&yomli_experts=${q}`),
    await b.get(`/sign-up/done?session=${q}`),
    await b.get(`/sign-up/done?session=cs_test_${q}`),
    await b.get(`/sign-up/back?signup=${q}`),
    await b.get(`/sign-in/link?t=${q}`),
    await b.get(`/${q}`),
    await b.post('/sign-up', { ...teamForm, email: `${bad}@northgate-advisory.example`, company: bad }),
    await b.post('/sign-up', { ...teamForm, email: MIRA, company: bad, tier: bad }),
    await b.post('/sign-up', { ...teamForm, email: MIRA, company: bad, shown: bad }),
    await b.post('/sign-in', { email: bad }),
    await b.post('/sign-in/link', { t: bad }),
    await b.post('/sign-up/resume', { signup: bad }),
  ];
  for (const [i, r] of answers.entries()) {
    assert.equal(/<script>alert|<img src=x|onerror=alert\(2\)>/.test(r.text), false, `answer ${i} (${r.status}) carries the text as an element`);
    if (r.location) assert.ok(/^\/[^/]/.test(r.location) || r.location.startsWith(world.stripeOrigin), `answer ${i} sends the browser to ${r.location}`);
    const csp = r.headers.get('content-security-policy');
    if ((r.headers.get('content-type') || '').startsWith('text/html')) assert.match(csp || '', /default-src 'none'/, `answer ${i} has no content policy`);
  }
  // A line break in a header value is the classic way to add a header of one's own.
  const res = await b.post('/sign-up', { ...teamForm, email: 'x@northgate-advisory.example\r\nSet-Cookie: a=b', company: 'x\r\nLocation: https://elsewhere.example' });
  assert.equal(res.headers.get('set-cookie'), null);
  // What reached the database and Stripe is plain text of bounded length.
  const row = await world.one('SELECT email, company FROM signups ORDER BY created_at DESC LIMIT 1');
  if (row) { assert.equal(/[\r\n]/.test(row.email + row.company), false); assert.ok(row.company.length <= 120); }
});

test('no answer of ours sends a browser anywhere but to our own pages or Stripe\'s', async () => {
  const { browser: b } = await signUpAndPay(world);
  const link = await linkMailedTo(world, MIRA);
  const evil = 'https://elsewhere.example/x';
  const e = encodeURIComponent(evil);
  const signupId = (await world.one('SELECT id FROM signups')).id;
  const tries = [
    await b.post(`/sign-in/link?next=${e}&return_to=${e}&redirect=${e}`, { t: link.secret, next: evil, return_to: evil, redirect: evil, redirect_uri: evil }),
    await b.get(`/account?next=${e}`),
    await b.post('/account/billing', { return_url: evil, next: evil }),
    await b.post(`/sign-out?next=${e}`, { next: evil }),
    await b.get(`/account?next=${e}`),
    await b.post('/sign-up/resume', { signup: signupId, next: evil, url: evil }),
    await b.get(`//elsewhere.example/%2e%2e`),
    await b.get(`/sign-up/back?signup=${signupId}&cancel_url=${e}`),
  ];
  for (const [i, r] of tries.entries()) {
    if (r.location !== null) assert.ok(/^\/(?!\/)/.test(r.location) || r.location.startsWith(`${world.stripeOrigin}/`), `try ${i} (${r.status}) leads to ${r.location}`);
    assert.equal(r.text.includes('elsewhere.example'), false, `try ${i} shows the other address`);
  }
});

test('the door for events and the forms take no GET', async () => {
  for (const address of ['/stripe/webhook', '/sign-up/resume', '/account/billing', '/sign-out', '/dev/site-live']) {
    const r = await fetch(`${world.origin}${address}`, { redirect: 'manual' });
    assert.equal(r.status, 404, address);
  }
  const unsigned = await fetch(`${world.origin}/stripe/webhook`, { method: 'POST', body: JSON.stringify({ id: 'evt_x', type: 'checkout.session.completed', data: { object: { id: 'cs_test_x', metadata: { product: 'ai-website-signup' }, status: 'complete', payment_status: 'paid' } } }) });
  assert.equal(unsigned.status, 400);
  assert.deepEqual(await world.counts(), { accounts: 0, sites: 0, mails: 0, attention: 0 });
});

test('a session has an end: fourteen days, and after it the cookie opens nothing', async () => {
  const one = await signUpAndPay(world, { email: MIRA, company: 'Northgate Advisory' });
  await one.browser.post('/sign-in/link', { t: (await linkMailedTo(world, MIRA)).secret });
  assert.ok((await one.browser.get('/account')).text.includes(MIRA));
  const row = await world.one('SELECT created_at, expires_at FROM sessions');
  assert.equal(row.expires_at - row.created_at, 14 * 24 * 3600);
  await world.run('UPDATE sessions SET expires_at = ?', now() - 1);
  const after = await one.browser.get('/account');
  assert.equal(after.text.includes(MIRA), false);
  assert.equal(after.status, 303);
  assert.equal(after.location, '/sign-in');
  const billing = await one.browser.post('/account/billing', {});
  assert.equal(billing.location, '/sign-in');
});

test('the page that a link opens passes its address to nobody', async () => {
  await signUpAndPay(world, { email: MIRA, company: 'Northgate Advisory' });
  const link = await linkMailedTo(world, MIRA);
  const b = world.browser();
  const page = await b.get(`/sign-in/link?t=${link.secret}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('cache-control') || '', /no-store/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  // Nothing on the page is fetched from, or links to, another host.
  const outside = [...page.text.matchAll(/(?:href|src|action)="([^"]+)"/g)].map((m) => m[1]).filter((u) => /^(?:https?:)?\/\//.test(u));
  assert.deepEqual(outside, []);
  // The secret is sent on in the body of a POST, not in an address.
  assert.match(page.text, /<form[^>]+method="post"[^>]+action="\/sign-in\/link"|<form[^>]+action="\/sign-in\/link"[^>]+method="post"/i);
  const used = await b.post('/sign-in/link', { t: link.secret });
  assert.equal(used.status, 303);
  assert.equal(used.location.includes(link.secret), false);
});

test('outside stand-in mode the tools stay shut even when someone switches them on', async () => {
  // A made-up string in the shape of a sandbox key: it opens nothing anywhere.
  const shapedKey = ['sk', 'test', 'A'.repeat(32)].join('_');
  const other = await startWorld({ withStandIn: false, env: { STRIPE_MODE: 'sandbox', STRIPE_SECRET_KEY: shapedKey, STRIPE_WEBHOOK_SECRET: ['whsec', 'B'.repeat(32)].join('_'), STRIPE_API_BASE: '', STRIPE_PAGES_ORIGIN: '', PUBLIC_ORIGIN: 'https://signup.example', MAILER: 'stand-in', DEV_TOOLS: 'on' } });
  try {
    const b = other.browser();
    assert.equal((await b.get('/dev/outbox')).status, 404);
    assert.equal((await b.get('/dev/attention')).status, 404);
    assert.equal((await b.post('/dev/site-live', { site: 'anything' })).status, 404);
    // And with the tools on, that set-up takes no sign-up at all.
    const sent = await b.signUp();
    assert.equal(sent.status, 503);
    assert.match(sent.text, /not open yet/);
  } finally { await other.stop(); }
});

test('nothing but a payment makes an account or a site record', async () => {
  const { createHmac } = await import('node:crypto');
  const b = world.browser();
  const started = await b.signUp();
  assert.equal(started.status, 303);
  const sessionId = sessionIdFrom(started.location);
  // The landing page, for the unpaid page and for a made-up one.
  await b.get(`/sign-up/done?session=${sessionId}`);
  await world.browser().get('/sign-up/done?session=cs_test_madeUpByNobody000000000000000');
  // A notice that says "paid" for the unpaid page: unsigned, signed with another secret, and rightly signed.
  const event = { id: 'evt_someone_says_paid', object: 'event', type: 'checkout.session.completed', livemode: false, created: now(),
    data: { object: { id: sessionId, object: 'checkout.session', status: 'complete', payment_status: 'paid', mode: 'subscription', livemode: false, customer_details: { email: MIRA }, metadata: { product: 'ai-website-signup' } } } };
  const body = JSON.stringify(event);
  const send = (headers) => fetch(`${world.origin}/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  assert.equal((await send({})).status, 400);
  const t = now();
  const forged = createHmac('sha256', 'not-the-signing-secret').update(`${t}.${body}`).digest('hex');
  assert.equal((await send({ 'stripe-signature': `t=${t},v1=${forged}` })).status, 400);
  const signed = await standIn.deliver(event);
  assert.ok(signed.status === 200 || signed.status === 500, `status ${signed.status}`);
  await world.tick();
  assert.deepEqual({ accounts: (await world.counts()).accounts, sites: (await world.counts()).sites }, { accounts: 0, sites: 0 });
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM sessions')).n, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM signin_links')).n, 0);
  assert.equal((await world.one('SELECT COUNT(*) AS n FROM outbox')).n, 0);
});

// ---- our own address ------------------------------------------------------------------------------

// A form sent with a Host header of the sender's own choosing, as a plain socket can.
const postUnderHost = (origin, path, host, form) => new Promise((resolve, reject) => {
  const u = new URL(origin);
  const body = new URLSearchParams(form).toString();
  const req = http.request({ host: u.hostname, port: u.port, path, method: 'POST', headers: { host, origin: `http://${host}`, 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), cookies: res.headers['set-cookie'] || [] }));
  });
  req.on('error', reject); req.end(body);
});

test('with our own address set, a sign-in form sent under a made-up host gets a link to our own address', async () => {
  await signUpAndPay(world, { email: MIRA });
  await world.run('DELETE FROM outbox');
  const sent = await postUnderHost(world.origin, '/sign-in', 'elsewhere.example', { email: MIRA });
  assert.equal(sent.status, 200);
  const mails = await world.all('SELECT body FROM outbox');
  assert.equal(mails.length, 1);
  assert.equal((await linkMailedTo(world, MIRA)).url.startsWith(`${world.origin}/sign-in/link?t=`), true);
  assert.equal(mails[0].body.includes('elsewhere.example'), false);
});

for (const [name, value] of [['missing', ''], ['not an address', 'elsewhere'], ['an address with a path', 'https://signup.example/app']]) {
  test(`with our own address ${name}, no sign-in link is written for anyone, and the module says so`, async () => {
    const other = await startWorld({ env: { PUBLIC_ORIGIN: value } });
    try {
      // A client from before the setting was lost: an account, with no link and no mail yet.
      const t = now();
      await other.run("INSERT INTO accounts (id, email, company, stripe_customer_id, stripe_session_id, stripe_subscription_id, tier, billing, created_at) VALUES ('acct_fromBefore0001', ?, 'Northgate Advisory', 'cus_fromBefore', 'cs_test_fromBefore', 'sub_fromBefore', 'team', 'monthly', ?)", MIRA, t - 3600);
      const nothingWritten = async (when) => {
        assert.equal((await other.one('SELECT COUNT(*) AS n FROM signin_links')).n, 0, `no link is written ${when}`);
        assert.equal((await other.one('SELECT COUNT(*) AS n FROM outbox')).n, 0, `no mail is handed over ${when}`);
      };

      // The sign-in form, under our own host and under a made-up one.
      const b = other.browser();
      const asked = await b.post('/sign-in', { email: MIRA });
      assert.equal(asked.status, 503);
      assert.match(asked.text, /We cannot send a sign-in link just now/);
      assert.match(asked.text, /writes no sign-in link/);
      await nothingWritten('by the sign-in form');
      const forged = await postUnderHost(other.origin, '/sign-in', 'elsewhere.example', { email: MIRA });
      assert.equal(forged.status, 503);
      assert.equal(forged.text.includes('elsewhere.example'), false);
      await nothingWritten('under a made-up host');
      // The same answer for an address that is nobody's: the refusal tells nothing.
      assert.equal((await b.post('/sign-in', { email: JONAS })).status, 503);

      // The sign-up form takes no payment, and so leads to no link either.
      const signUp = await b.signUp({ email: JONAS });
      assert.equal(signUp.status, 503);
      assert.match(signUp.text, /Sign-up is not open yet/);
      assert.equal(other.standIn.state.requests.length, 0, 'Stripe was not asked for anything');

      // The timer, which would send the welcome mail that is still owed.
      assert.equal((await other.tick()).outcome, 'ok');
      await nothingWritten('by the timer');
      assert.equal((await other.one('SELECT welcome_mail_at AS at FROM accounts')).at, null, 'the welcome mail stays owed');

      // And each refusal is said in the log, by name.
      await sleep(200);
      const log = other.logs.join('\n');
      assert.match(log, /refused: PUBLIC_ORIGIN is not set to a plain address, so no sign-in link is written/);
      assert.match(log, /"timer":"not set up"/);
      assert.equal(log.includes('elsewhere.example'), false);
    } finally { await other.stop(); }
  });
}
