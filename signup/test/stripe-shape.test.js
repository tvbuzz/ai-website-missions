// The shape of what we send to Stripe, checked against things that Stripe published and
// that I did not write:
//   - the API version that Stripe's own Node library pins
//   - Stripe's mock server (github.com/stripe/stripe-mock), which refuses a request that
//     does not fit Stripe's published description of its API. It is used when it is
//     installed (`go install github.com/stripe/stripe-mock@latest`, or STRIPE_MOCK set
//     to its path) and skipped when it is not. It keeps no state and sends no events, so
//     it says nothing about behaviour: only "Stripe would not refuse this request's form".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import Stripe from 'stripe';
import { STRIPE_API_VERSION, formEncode, stripeClient, StripeError } from '../src/stripe.js';
import { STAND_IN_API_VERSION, parseForm } from '../stand-in/stripe.js';
import { settings, quoteFor } from '../src/settings.js';
import { checkoutParams } from '../src/checkout.js';
import { GO_LIVE } from '../src/accounts.js';

// The version that Stripe's library pins. The library needs a key to be made and uses
// none here. Not a key.
const ApiVersion = new Stripe('not-a-key').getApiField('version');

const signup = { id: 'su_shape', email: 'mira.okafor@northgate-advisory.example', attempt_at: Math.floor(Date.now() / 1000) };
const paramsFor = (choice) => checkoutParams({ signup, quote: quoteFor(choice).quote, settings, origin: 'https://app.example' });

test('the module, the stand-in and Stripe\'s own library name the same API version', () => {
  assert.equal(STRIPE_API_VERSION, ApiVersion);
  assert.equal(STAND_IN_API_VERSION, ApiVersion);
});

test('nested fields are written the way Stripe reads them, and read back the same', () => {
  const params = paramsFor({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  const text = formEncode(params);
  assert.match(decodeURIComponent(text), /line_items\[0\]\[price_data\]\[unit_amount\]=590000/);
  assert.match(decodeURIComponent(text), /line_items\[1\]\[price_data\]\[recurring\]\[interval\]=month/);
  assert.match(decodeURIComponent(text), /subscription_data\[trial_period_days\]=45/);
  const back = parseForm(text);
  assert.equal(back.line_items.length, 3);
  assert.equal(back.line_items[2].quantity, '1');
  assert.equal(back.metadata.signup, 'su_shape');
  assert.equal(formEncode({ a: { b: 'x&y=z' }, c: [1, { d: 'é' }], e: null, f: undefined }), 'a%5Bb%5D=x%26y%3Dz&c%5B0%5D=1&c%5B1%5D%5Bd%5D=%C3%A9');
});

test('the request for the payment page says what the client was shown', () => {
  const team = paramsFor({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  assert.equal(team.mode, 'subscription');
  // One one-time line: the setup fee. Two recurring lines: the site, and Yomli.
  assert.deepEqual(team.line_items.map((l) => [l.price_data.unit_amount, l.price_data.recurring?.interval ?? 'once', l.quantity]), [[590000, 'once', 1], [39900, 'month', 1], [9900, 'month', 1]]);
  assert.equal(team.customer_email, signup.email);
  assert.match(team.success_url, /\{CHECKOUT_SESSION_ID\}/);
  assert.equal(team.subscription_data.metadata.product, team.metadata.product);

  const firmYearly = paramsFor({ tier: 'firm', billing: 'yearly', yomli_experts: 4 });
  assert.deepEqual(firmYearly.line_items.map((l) => [l.price_data.unit_amount, l.price_data.recurring?.interval ?? 'once', l.quantity]), [[990000, 'once', 1], [799000, 'year', 1], [118800, 'year', 4]]);
  // Stripe: "You currently can't create mixed interval subscriptions on Checkout Sessions."
  assert.equal(new Set(firmYearly.line_items.filter((l) => l.price_data.recurring).map((l) => l.price_data.recurring.interval)).size, 1);

  const soloNoYomli = paramsFor({ tier: 'solo', billing: 'monthly', yomli_experts: 0 });
  assert.equal(soloNoYomli.line_items.length, 2);
});

test('the payment page is asked to stay open inside Stripe\'s limits, with room on both sides', () => {
  // Stripe: "from 30 minutes to 24 hours after Checkout Session creation", by Stripe's clock.
  const at = signup.attempt_at;
  const lifetime = (minutes) => checkoutParams({ signup, quote: quoteFor({ tier: 'team', billing: 'monthly', yomli_experts: 1 }).quote, settings: { ...settings, payment_page_seconds: minutes * 60 }, origin: 'https://app.example' }).expires_at - at;
  assert.equal(lifetime(1440), 86400 - 300, 'a day in the settings file is five minutes short of Stripe\'s most');
  assert.equal(lifetime(30), 35 * 60, 'half an hour is five minutes over Stripe\'s least');
  assert.equal(lifetime(120), 7200);
});

test('an id that is not an id never reaches an address', async () => {
  const calls = [];
  const client = stripeClient({ base: 'http://stand-in.example', key: 'not-a-key', fetch: async (url) => { calls.push(url); return new Response('{}'); } });
  await assert.rejects(() => client.getCheckoutSession('cs_1/../../v1/customers'), StripeError);
  await assert.rejects(() => client.getSubscription('sub_1?expand[]=x'), StripeError);
  await assert.rejects(() => client.getInvoice(''), StripeError);
  assert.equal(calls.length, 0);
});

test('Stripe\'s error text, which can name a customer, is not carried into our error', async () => {
  const client = stripeClient({ base: 'http://stand-in.example', key: 'not-a-key', fetch: async () => new Response(JSON.stringify({ error: { type: 'card_error', code: 'card_declined', message: 'The card of jo@client.example was declined' } }), { status: 402 }) });
  await assert.rejects(() => client.getInvoice('in_1'), (error) => error.status === 402 && error.code === 'card_declined' && !/client\.example/.test(error.message));
});

// ---- Stripe's published mock, if it is here ---------------------------------------------

function findMock() {
  const candidates = [process.env.STRIPE_MOCK, path.join(os.homedir(), 'go', 'bin', 'stripe-mock')];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) candidates.push(path.join(dir, 'stripe-mock'));
  return candidates.find((file) => file && fs.existsSync(file)) || null;
}

async function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}

const mockPath = findMock();

test('Stripe\'s own mock accepts the form of every request we make', { skip: mockPath ? false : 'stripe-mock is not installed here' }, async (t) => {
  const port = await freePort();
  const mock = spawn(mockPath, ['-http-port', String(port)], { stdio: 'ignore' });
  t.after(() => mock.kill());
  const base = `http://127.0.0.1:${port}`;
  // The mock wants a bearer that looks like a sandbox key. This is the shape and no key:
  // it is put together here so that no key-like text stands in the repository.
  const key = ['sk', 'test', 'shapeonly'].join('_');
  for (let i = 0; i < 50; i += 1) {
    try { await fetch(`${base}/v1/customers`, { headers: { authorization: `Bearer ${key}` } }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const client = stripeClient({ base, key });

  for (const choice of [{ tier: 'team', billing: 'monthly', yomli_experts: 1 }, { tier: 'firm', billing: 'yearly', yomli_experts: 4 }, { tier: 'solo', billing: 'monthly', yomli_experts: 0 }]) {
    const session = await client.createCheckoutSession(paramsFor(choice), `shape:${choice.tier}`);
    assert.equal(session.object, 'checkout.session');
  }
  assert.equal((await client.getCheckoutSession('cs_shape')).object, 'checkout.session');
  assert.equal((await client.expireCheckoutSession('cs_shape')).object, 'checkout.session');
  const sub = await client.getSubscription('sub_shape');
  assert.equal(sub.object, 'subscription');
  assert.equal((await client.updateSubscription('sub_shape', GO_LIVE, 'shape:live')).object, 'subscription');
  const invoice = await client.getInvoice('in_shape');
  assert.equal(invoice.object, 'invoice');
  assert.equal((await client.createPortalSession({ customer: 'cus_shape', return_url: 'https://app.example/account' })).object, 'billing_portal.session');

  // The mock does refuse: a field that Stripe does not know fails. Without this line a
  // mock that accepted everything would pass the test above.
  await assert.rejects(() => client.createCheckoutSession({ ...paramsFor({ tier: 'team', billing: 'monthly', yomli_experts: 1 }), not_a_stripe_field: 1 }), (error) => error.status === 400);

  // And the fields our code reads are where Stripe's description puts them.
  assert.ok('subscription' in invoice.parent.subscription_details, 'invoice.parent.subscription_details.subscription');
  assert.ok('current_period_end' in sub.items.data[0], 'subscription.items.data[].current_period_end');
  assert.equal('current_period_end' in sub, false, 'the period is no longer on the subscription itself');
  for (const field of ['status', 'trial_end', 'cancel_at', 'ended_at', 'cancellation_details', 'latest_invoice', 'metadata']) assert.ok(field in sub, `subscription.${field}`);
  for (const field of ['status', 'attempt_count', 'next_payment_attempt', 'amount_due']) assert.ok(field in invoice, `invoice.${field}`);
  const session = await client.getCheckoutSession('cs_shape');
  for (const field of ['status', 'payment_status', 'customer', 'subscription', 'customer_details', 'amount_total', 'client_reference_id', 'metadata', 'livemode', 'expires_at', 'url']) assert.ok(field in session, `session.${field}`);
  // Money that goes back: the charge and the dispute are read again from Stripe.
  const charge = await client.getCharge('ch_shape');
  assert.equal(charge.object, 'charge');
  for (const field of ['id', 'customer', 'amount', 'amount_refunded', 'refunded', 'livemode']) assert.ok(field in charge, `charge.${field}`);
  const dispute = await client.getDispute('dp_shape');
  assert.equal(dispute.object, 'dispute');
  for (const field of ['id', 'charge', 'amount', 'status', 'reason']) assert.ok(field in dispute, `dispute.${field}`);
});

test('where the mock is missing, the test above says so rather than passing', () => {
  const version = mockPath ? spawnSync(mockPath, ['-version'], { encoding: 'utf8' }) : null;
  assert.ok(mockPath === null || version.status === 0);
});
