// The signature check, held against Stripe's own library in both directions, and
// against forged and stale deliveries. No real secret is used: each test makes its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import { checkSignature, TOLERANCE_SECONDS } from '../src/signature.js';
import { signPayload } from '../stand-in/stripe.js';

// Stripe's library needs a key to be made, and uses none for signatures. Not a key.
const lib = new Stripe(`not-a-key-${randomBytes(6).toString('hex')}`);
const secret = () => `whsec_${randomBytes(24).toString('hex')}`;
const now = 1_800_000_000;
const body = JSON.stringify({ id: 'evt_test', object: 'event', type: 'invoice.paid', data: { object: { id: 'in_1', note: 'ünïcode, and a "quote"' } } });

test('a header made by Stripe\'s own library passes our check', async () => {
  const s = secret();
  const header = lib.webhooks.generateTestHeaderString({ payload: body, secret: s, timestamp: now });
  assert.deepEqual(await checkSignature({ header, body, secrets: [s], now }), { ok: true });
});

test('what the stand-in signs passes Stripe\'s own library', () => {
  const s = secret();
  const header = `t=${now},v1=${signPayload(s, body, now)}`;
  const event = lib.webhooks.constructEvent(body, header, s, TOLERANCE_SECONDS, undefined, now);
  assert.equal(event.id, 'evt_test');
});

test('our check and Stripe\'s library agree on a body changed by one character', async () => {
  const s = secret();
  const header = lib.webhooks.generateTestHeaderString({ payload: body, secret: s, timestamp: now });
  const changed = body.replace('in_1', 'in_2');
  assert.equal((await checkSignature({ header, body: changed, secrets: [s], now })).ok, false);
  // The unchanged body passes the library, so the refusal below is for the change alone.
  assert.equal(lib.webhooks.constructEvent(body, header, s, TOLERANCE_SECONDS, undefined, now).id, 'evt_test');
  assert.throws(() => lib.webhooks.constructEvent(changed, header, s, TOLERANCE_SECONDS, undefined, now), /signature/i);
});

test('forged: no header, the wrong secret, a made-up signature', async () => {
  const s = secret();
  assert.equal((await checkSignature({ header: null, body, secrets: [s], now })).ok, false);
  assert.equal((await checkSignature({ header: '', body, secrets: [s], now })).ok, false);
  const other = lib.webhooks.generateTestHeaderString({ payload: body, secret: secret(), timestamp: now });
  assert.deepEqual(await checkSignature({ header: other, body, secrets: [s], now }), { ok: false, why: 'signature does not match' });
  assert.equal((await checkSignature({ header: `t=${now},v1=${'a'.repeat(64)}`, body, secrets: [s], now })).ok, false);
  assert.equal((await checkSignature({ header: `t=${now},v1=`, body, secrets: [s], now })).ok, false);
  assert.equal((await checkSignature({ header: `v1=${signPayload(s, body, now)}`, body, secrets: [s], now })).ok, false);
});

test('forged: the timestamp moved forward without signing again', async () => {
  const s = secret();
  const old = now - 3600;
  const header = `t=${now},v1=${signPayload(s, body, old)}`;
  assert.equal((await checkSignature({ header, body, secrets: [s], now })).ok, false);
});

test('stale: a true delivery replayed after the tolerance is refused', async () => {
  const s = secret();
  const at = (t) => checkSignature({ header: `t=${t},v1=${signPayload(s, body, t)}`, body, secrets: [s], now });
  assert.equal((await at(now - TOLERANCE_SECONDS)).ok, true);
  assert.deepEqual(await at(now - TOLERANCE_SECONDS - 1), { ok: false, why: 'timestamp too old' });
  assert.deepEqual(await at(now - 86400), { ok: false, why: 'timestamp too old' });
  // Stripe's library lets a timestamp from the future through. We do not.
  assert.deepEqual(await at(now + TOLERANCE_SECONDS + 1), { ok: false, why: 'timestamp in the future' });
});

test('only v1 counts: a v0 entry alone, even a right one, is refused', async () => {
  const s = secret();
  // "To prevent downgrade attacks, ignore signature schemes other than v1."
  assert.deepEqual(await checkSignature({ header: `t=${now},v0=${signPayload(s, body, now)}`, body, secrets: [s], now }), { ok: false, why: 'no v1 signature' });
});

test('unknown entries, any order, and several v1 are accepted, as Stripe asks', async () => {
  const s = secret();
  const good = signPayload(s, body, now);
  const header = `destination=we_1, v0=${'0'.repeat(64)}, v1=${'b'.repeat(64)}, payload=a25aefc6, v1=${good}, t=${now}`;
  assert.deepEqual(await checkSignature({ header, body, secrets: [s], now }), { ok: true });
});

test('while a secret is being replaced, the old and the new one both pass', async () => {
  const oldSecret = secret();
  const newSecret = secret();
  const header = `t=${now},v1=${signPayload(oldSecret, body, now)},v1=${signPayload(newSecret, body, now)}`;
  assert.equal((await checkSignature({ header, body, secrets: [newSecret, undefined], now })).ok, true);
  assert.equal((await checkSignature({ header, body, secrets: [oldSecret], now })).ok, true);
  assert.equal((await checkSignature({ header: `t=${now},v1=${signPayload(oldSecret, body, now)}`, body, secrets: [newSecret, oldSecret], now })).ok, true);
});

test('no secret, an empty secret or no tolerance never passes anything', async () => {
  const header = `t=${now},v1=${signPayload('', body, now)}`;
  assert.equal((await checkSignature({ header, body, secrets: [], now })).ok, false);
  assert.equal((await checkSignature({ header, body, secrets: ['', undefined, null], now })).ok, false);
  const s = secret();
  const true1 = `t=${now - 9999},v1=${signPayload(s, body, now - 9999)}`;
  // Stripe: "Using a tolerance value of 0 disables the recency check entirely."
  assert.equal((await checkSignature({ header: true1, body, secrets: [s], now, tolerance: 0 })).ok, false);
});
