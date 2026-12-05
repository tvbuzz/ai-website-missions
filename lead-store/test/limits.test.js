// How often one sender can send, and what counts as the same lead twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';

test('a flood from one sender is refused after five in ten minutes, and the sixth is not kept', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const statuses = [];
  for (let i = 0; i < 12; i += 1) statuses.push((await s.call(a.write, 'POST', '/v1/leads', lead())).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429, 429, 429, 429, 429, 429]);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 5);
  assert.equal(s.mailer.sent.length, 5, 'and the client is told of five, not twelve');

  // The refusal says when to come back, and another sender is not held up by this one.
  const refused = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(refused.data.error, 'rate_limited');
  assert.equal(refused.headers.get('retry-after'), '600');
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ sender: 'sender-fingerprint-bbbb' }))).status, 201);

  // The window moves: nine minutes later still full, after ten the sender may send again.
  s.forward(9 * 60);
  const later = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(later.status, 429);
  assert.equal(later.headers.get('retry-after'), '60');
  s.forward(61);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
});

test('one sender has a limit for the day as well, and a site has one for the hour', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, limits: { per_sender_day: 7, per_site_hour: 9 } });
  let kept = 0;
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 5; i += 1) if ((await s.call(a.write, 'POST', '/v1/leads', lead())).status === 201) kept += 1;
    s.forward(11 * 60);
  }
  assert.equal(kept, 7, 'five, then two more, then none');
  const refused = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get('retry-after')) > 23 * 3600, 'come back tomorrow, not in ten minutes');

  // Many senders, each within their own limit: the site's own limit for the hour still holds.
  s.forward(2 * 3600);
  const statuses = [];
  for (let i = 0; i < 12; i += 1) statuses.push((await s.call(a.write, 'POST', '/v1/leads', lead({ sender: `sender-number-${String(i).padStart(4, '0')}` }))).status);
  assert.equal(statuses.filter((x) => x === 201).length, 9);
  assert.equal(statuses.at(-1), 429);
  assert.match((await s.call(a.write, 'POST', '/v1/leads', lead({ sender: 'sender-number-9999' }))).data.message, /site/);
});

test('one site\'s flood does not use up another site\'s allowance', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  for (let i = 0; i < 8; i += 1) await s.call(a.write, 'POST', '/v1/leads', lead());
  // The same sender fingerprint on the other site starts from nothing.
  assert.equal((await s.call(b.write, 'POST', '/v1/leads', lead())).status, 201);
});

test('leads with no sender known are counted together as one sender', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const statuses = [];
  for (let i = 0; i < 7; i += 1) statuses.push((await s.call(a.write, 'POST', '/v1/leads', lead({ sender: undefined }))).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429], 'so a leaked token without a sender is no way round the limit');
  // A sender that is not a fingerprint (an address, a script) is not kept as given.
  const odd = await s.call(a.write, 'POST', '/v1/leads', lead({ sender: '203.0.113.7' }));
  assert.equal(odd.status, 429, 'it counts with the unknown ones');
  assert.ok(!JSON.stringify(s.db.peek('SELECT * FROM sends')).includes('203.0.113'));
});

test('two forms that arrive at the same moment cannot both slip under the limit', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, limits: { per_sender_10_minutes: 3 } });
  const answers = await Promise.all(Array.from({ length: 10 }, () => s.call(a.write, 'POST', '/v1/leads', lead())));
  assert.equal(answers.filter((r) => r.status === 201).length, 3);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 3);
});

test('the same lead arriving twice is kept once and told once', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  // The form's function tries again when it got no answer: same id.
  const again = await s.call(a.write, 'POST', '/v1/leads', one);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { ok: true, id: one.id, duplicate: true });
  // A double press or a reload: a new id, the same words, within two minutes.
  const { id: _old, ...same } = one;
  const twin = await s.call(a.write, 'POST', '/v1/leads', lead(same));
  assert.equal(twin.status, 200);
  assert.equal(twin.data.id, one.id);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 1);
  assert.equal(s.mailer.sent.length, 1);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 1, 'and a repeat does not count against the sender');

  // The same words three minutes later are a new enquiry; so are different words at once.
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ ...same, message: 'Something else' }))).status, 201);
  s.forward(180);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead(same))).status, 201);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 3);
});

test('limits are whole numbers from 1, and only the ones the store knows', async () => {
  const s = await makeStore();
  for (const limits of [{ per_sender_day: 0 }, { per_sender_day: 2.5 }, { per_sender_day: '5' }, { unknown: 5 }, []]) {
    const res = await s.admin('PUT', '/sites/harbour-lane', { ...joinery, limits });
    assert.equal(res.status, 422, JSON.stringify(limits));
    assert.ok(res.data.fields.limits);
  }
});
