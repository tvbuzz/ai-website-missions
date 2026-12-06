// Opening a round with an Idempotency-Key (src/app.js, openRound): a tool that stopped after
// the store answered 201, and before it kept the answer, asks again with the same key and gets
// the same round, with new links, in place of a second round. The lost answer's links open
// nothing any more. A round in which someone has acted is not opened again, and a key is not
// reused for another round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, definition, ADMIN } from './helpers.js';

const KEY = 'journey-site-abc-round-1-0123456789';
const rounds = async (db) => (await db.prepare('SELECT COUNT(*) AS n FROM rounds').first()).n;

test('the same key again finds the round it opened: no second round, new links that work, and the lost ones that do not', async () => {
  const s = await makeStore();
  const first = await s.call(ADMIN, 'POST', '/v1/rounds', definition(), { 'idempotency-key': KEY });
  assert.equal(first.status, 201, first.text);
  // The answer is lost: the tool asks again with the same key and the same definition.
  const again = await s.call(ADMIN, 'POST', '/v1/rounds', definition(), { 'idempotency-key': KEY });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.data.again, true);
  assert.equal(again.data.round, first.data.round, 'the same round');
  assert.equal(await rounds(s.db), 1, 'no second round was opened');
  assert.deepEqual(Object.keys(again.data.links).sort(), Object.keys(first.data.links).sort());
  for (const [who, link] of Object.entries(again.data.links)) {
    assert.notEqual(link, first.data.links[who]);
    assert.equal((await s.as(link).state()).status, 200, `${who}'s new link opens the round`);
    assert.equal((await s.as(first.data.links[who]).state()).status, 401, `${who}'s lost link opens nothing`);
  }
  assert.equal((await s.manage(again.data.manage).get('outcome')).status, 404, 'the new manage token reads the round (not decided yet)');
  assert.equal((await s.manage(first.data.manage).get('outcome')).status, 401, 'the lost one does not');
  // Without a key, a round is opened as before, every time.
  assert.equal((await s.call(ADMIN, 'POST', '/v1/rounds', definition())).status, 201);
  assert.equal(await rounds(s.db), 2);
});

test('a round someone has acted in is not opened again by its key, and a key does not open another round', async () => {
  const s = await makeStore();
  const first = await s.call(ADMIN, 'POST', '/v1/rounds', definition(), { 'idempotency-key': KEY });
  const someone = Object.values(first.data.links)[0];
  const version = definition().versions[0].id;
  assert.equal((await s.as(someone).post('view', { version, width: 'phone' })).status, 200);
  const again = await s.call(ADMIN, 'POST', '/v1/rounds', definition(), { 'idempotency-key': KEY });
  assert.equal(again.status, 409, again.text);
  assert.equal(again.data.error, 'round_in_use');
  assert.equal((await s.as(someone).state()).status, 200, 'the link in use still opens the round');
  const other = await s.call(ADMIN, 'POST', '/v1/rounds', { ...definition(), n: 2 }, { 'idempotency-key': KEY });
  assert.equal(other.status, 409, other.text);
  assert.equal(other.data.error, 'key_used');
  assert.equal((await s.call(ADMIN, 'POST', '/v1/rounds', definition(), { 'idempotency-key': 'short' })).status, 400);
  assert.equal(await rounds(s.db), 1);
});
