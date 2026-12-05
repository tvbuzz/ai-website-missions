// When the module may run at all. Each rule stops a quiet fault: a real key on a trial
// set-up, real money taken with no terms, tools for one's own machine left on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupProblems } from '../src/app.js';
import { settings } from '../src/settings.js';
import { startWorld, MIRA } from './helpers.js';

// Shapes of keys, put together here so that no key-like text stands in the repository.
// None of them is a key.
const shaped = (...parts) => `${parts.join('_')}_notakeyjustashape`;
const SANDBOX = shaped('sk', 'test');
const SANDBOX_NARROW = shaped('rk', 'test');
const LIVE = shaped('sk', 'live');
const LIVE_NARROW = shaped('rk', 'live');
const db = {};
const standInEnv = { DB: db, STRIPE_MODE: 'stand-in', STRIPE_SECRET_KEY: 'standin-not-a-key', STRIPE_WEBHOOK_SECRET: 'standin-signing', STRIPE_API_BASE: 'http://127.0.0.1:9', STRIPE_PAGES_ORIGIN: 'http://127.0.0.1:9', MAILER: 'stand-in', DEV_TOOLS: 'on' };
const sandboxEnv = { DB: db, STRIPE_MODE: 'sandbox', STRIPE_SECRET_KEY: SANDBOX, STRIPE_WEBHOOK_SECRET: 'whsec_shape', PUBLIC_ORIGIN: 'https://signup.example', MAILER: 'stand-in' };
const problems = (env, s = settings) => setupProblems(env, s);
const has = (list, pattern) => list.some((line) => pattern.test(line));

test('the stand-in set-up is ready, and each missing piece is named', () => {
  assert.deepEqual(problems(standInEnv), []);
  assert.ok(has(problems({ ...standInEnv, DB: undefined }), /database/));
  assert.ok(has(problems({ ...standInEnv, STRIPE_MODE: undefined }), /STRIPE_MODE/));
  assert.ok(has(problems({ ...standInEnv, STRIPE_MODE: 'test' }), /STRIPE_MODE/));
  assert.ok(has(problems({ ...standInEnv, STRIPE_SECRET_KEY: '' }), /STRIPE_SECRET_KEY/));
  assert.ok(has(problems({ ...standInEnv, STRIPE_WEBHOOK_SECRET: '' }), /STRIPE_WEBHOOK_SECRET/));
});

test('stand-in mode never talks to Stripe and never holds a real key', () => {
  assert.ok(has(problems({ ...standInEnv, STRIPE_API_BASE: undefined }), /address of the stand-in/));
  assert.ok(has(problems({ ...standInEnv, STRIPE_API_BASE: 'https://api.stripe.com/' }), /address of the stand-in/));
  for (const key of [SANDBOX, SANDBOX_NARROW, LIVE, LIVE_NARROW]) assert.ok(has(problems({ ...standInEnv, STRIPE_SECRET_KEY: key }), /must not be given a real Stripe key/), key.slice(0, 7));
});

test('a trial in Stripe\'s test area takes a test key only, talks to Stripe only, and has the tools off', () => {
  assert.deepEqual(problems(sandboxEnv), []);
  assert.deepEqual(problems({ ...sandboxEnv, STRIPE_SECRET_KEY: SANDBOX_NARROW }), []);
  for (const key of [LIVE, LIVE_NARROW, 'anything-else']) assert.ok(has(problems({ ...sandboxEnv, STRIPE_SECRET_KEY: key }), /sandbox mode needs a sandbox key/), 'a live key is refused in a trial');
  assert.ok(has(problems({ ...sandboxEnv, STRIPE_API_BASE: 'http://127.0.0.1:9' }), /must talk to Stripe itself/));
  assert.ok(has(problems({ ...sandboxEnv, DEV_TOOLS: 'on' }), /DEV_TOOLS must be off/));
  assert.ok(has(problems({ ...sandboxEnv, PUBLIC_ORIGIN: undefined }), /PUBLIC_ORIGIN/));
});

test('real money: refused without terms, a privacy notice and a real mailer, so today it cannot be switched on', () => {
  const liveEnv = { ...sandboxEnv, STRIPE_MODE: 'live', STRIPE_SECRET_KEY: LIVE };
  const today = problems(liveEnv);
  assert.ok(has(today, /terms and privacy/));
  assert.ok(has(today, /real mailer/));
  assert.ok(has(problems({ ...liveEnv, STRIPE_SECRET_KEY: SANDBOX }), /live mode needs a live key/));
  // With the owner's pages in the settings file, the mailer still stands in the way.
  const withLegal = { ...settings, legal: { terms_url: 'https://owner.example/terms', privacy_url: 'https://owner.example/privacy' } };
  const then = problems(liveEnv, withLegal);
  assert.equal(has(then, /terms and privacy/), false);
  assert.ok(has(then, /real mailer/));
  assert.ok(has(problems({ ...liveEnv, MAILER: undefined }, withLegal), /real mailer/));
});

test('not set up: the sales page still shows, sign-up takes nothing, and the door for events answers "not set up"', async () => {
  const world = await startWorld({ env: { STRIPE_WEBHOOK_SECRET: '' } });
  try {
    const b = world.browser();
    assert.equal((await b.get('/')).status, 200);
    assert.equal((await b.get('/sign-up')).status, 200);
    const tried = await b.signUp({ email: MIRA });
    assert.equal(tried.status, 503);
    assert.match(tried.text, /Sign-up is not open yet/);
    assert.match(tried.text, /Nothing was charged/);
    assert.equal(world.standIn.state.requests.length, 0, 'Stripe was not asked for anything');
    assert.equal((await world.one('SELECT COUNT(*) AS n FROM signups')).n, 0);
    const event = world.standIn.makeEvent('checkout.session.completed', { id: 'cs_test_x', metadata: { product: 'ai-website-signup' } });
    assert.equal((await world.standIn.deliver(event, { secret: '' })).status, 503, 'an empty secret opens nothing');
    assert.equal((await world.tick()).outcome, 'ok', 'the timer does nothing, and does not crash');
    assert.ok(world.logs.some((line) => line.includes('"timer":"not set up"')));
  } finally { await world.stop(); }
});

test('a key shaped like a real one in the stand-in set-up shuts sign-up, before any call', async () => {
  const world = await startWorld({ env: { STRIPE_SECRET_KEY: LIVE } });
  try {
    const tried = await world.browser().signUp({ email: MIRA });
    assert.equal(tried.status, 503);
    assert.equal(world.standIn.state.requests.length, 0);
  } finally { await world.stop(); }
});

test('the tools for one\'s own machine are not there unless switched on', async () => {
  const world = await startWorld({ env: { DEV_TOOLS: 'off' } });
  try {
    const b = world.browser();
    assert.equal((await b.get('/dev/outbox')).status, 404);
    assert.equal((await b.post('/dev/site-live')).status, 404);
    // Everything else works without them.
    assert.equal((await b.signUp({ email: MIRA })).status, 303);
  } finally { await world.stop(); }
});

test('with the tools on, the stand-in mailbox shows the mail, and an unknown address is a plain 404', async () => {
  const world = await startWorld();
  try {
    const b = world.browser();
    const empty = await b.get('/dev/outbox');
    assert.equal(empty.status, 200);
    assert.match(empty.text, /No mail was sent/);
    assert.equal((await b.get('/admin')).status, 404);
    assert.equal((await b.get('/.env')).status, 404);
    const res = await fetch(`${world.origin}/account`, { method: 'DELETE' });
    assert.equal(res.status, 405);
  } finally { await world.stop(); }
});
