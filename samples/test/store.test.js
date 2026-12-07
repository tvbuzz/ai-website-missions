// The sample store on the database stand-in: who may do what, what each person sees and when,
// the five working days of silence, and the closed round's record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, definition, reactAll, ADMIN, MONDAY, DAY } from './helpers.js';
import { checkDefinition } from '../src/app.js';

test('a round opens only with the admin token and a definition the store can read; each person gets their own link', async () => {
  const s = await makeStore();
  assert.equal((await s.call(null, 'POST', '/v1/samples/rounds', definition())).status, 401);
  assert.equal((await s.call('not-the-admin-token-at-all-0123456789', 'POST', '/v1/samples/rounds', definition())).status, 401);
  // Five people, a sample of no direction shown, a contrast that changes nothing: refused, each said.
  const five = definition({ people: [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, role: 'Partner', decider: n === 1 })) });
  assert.match((await s.call(ADMIN, 'POST', '/v1/samples/rounds', five)).data.message, /people must list one to 4 people/);
  assert.match(checkDefinition(definition({ samples: [{ id: 'x', label: 'Sample A', direction: 'd9', changes: {}, path: '/samples/x/' }] })).join(), /every sample's direction is among the bases/);
  assert.match(checkDefinition(definition({ samples: [{ id: 'x', label: 'Sample A', direction: 'd1', contrast: 'type', changes: {}, path: '/samples/x/' }] })).join(), /only a contrast has any/);
  assert.match(checkDefinition(definition({ samples: [{ id: 'x', label: 'Sample A', direction: 'd1', changes: {}, path: '//elsewhere.example/' }] })).join(), /its path is \/samples\/x\//);
  const opened = await s.open(definition());
  assert.deepEqual(Object.keys(opened.links), ['s1', 's2', 's3']);
  assert.match(opened.links.s1, /^fs_p_[A-Za-z0-9_-]{43}$/);
  assert.match(opened.manage, /^fs_m_/);
  assert.equal(opened.passed_over_at, '2026-03-09T09:00:00.000Z');
  // No token is kept, only its digest.
  const kept = JSON.stringify((await s.db.prepare('SELECT * FROM people').all()).results) + JSON.stringify((await s.db.prepare('SELECT * FROM rounds').all()).results);
  for (const t of [...Object.values(opened.links), opened.manage]) assert.ok(!kept.includes(t));
});

test('a person sees the samples by letter and look, never by direction; their reactions are their own until they hand in', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open(definition());
  const s1 = s.as(links.s1), s2 = s.as(links.s2);
  const first = (await s1.state()).data;
  assert.deepEqual(first.samples.map((x) => Object.keys(x).sort().join()), Array(4).fill('describe,id,label,path'));
  assert.equal(JSON.stringify(first).includes('d1'), false, 'no direction is named to the person');
  assert.deepEqual(first.me.to_mark, ['fs1', 'fs2', 'fs3', 'fs4']);

  assert.equal((await s1.react('fs1', 'like', '  The figures,\nfirst. ')).data.mine[0].reason, 'The figures, first.');
  await s1.react('fs2', 'dislike', 'Too soft');
  // Nobody else sees them: not another person, not the account holder.
  assert.equal((await s2.state()).data.others, null);
  const round = (await s.manage(manage).get('round')).data;
  assert.deepEqual(round.round.reactions, []);
  assert.ok(round.history.filter((h) => h.act === 'react').every((h) => h.body === null));

  // A hand-in needs every sample marked.
  const early = await s1.handIn();
  assert.equal(early.status, 409);
  assert.deepEqual(early.data.missing, ['fs3', 'fs4']);
  // Changing a mind, and taking a reaction back, before handing in.
  await s1.react('fs2', 'like');
  assert.equal((await s1.unreact('fs2')).status, 200);
  assert.equal((await s1.unreact('fs2')).status, 404);
  for (const [id, v] of [['fs2', 'dislike'], ['fs3', 'dislike'], ['fs4', 'like']]) await s1.react(id, v);
  const handed = (await s1.handIn()).data;
  assert.equal(handed.me.handed_in, true);
  assert.deepEqual(handed.others, [], 'nobody else has handed in yet');
  // Kept as given.
  assert.equal((await s1.react('fs1', 'dislike')).status, 409);

  // Once s2 hands in, each sees the other's, and where they disagree.
  await reactAll(s, { s2: links.s2 }, definition().samples, (p, x) => (x.id === 'fs2' ? 'like' : 'dislike'), { reason: (p, x) => (x.id === 'fs2' ? 'A real building' : '') });
  const after = (await s1.state()).data;
  assert.deepEqual(after.others.find((o) => o.sample === 'fs2'), { by: 's2', sample: 'fs2', verdict: 'like', reason: 'A real building' });
  assert.deepEqual(after.disagreements.map((d) => d.sample), ['fs1', 'fs2', 'fs4']);
  assert.deepEqual(after.disagreements.find((d) => d.sample === 'fs2'), { sample: 'fs2', liked_by: ['s2'], disliked_by: ['s1'] });
});

test('what a person types is cleaned, bounded and refused where it hides something; a link names one person only', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open(definition());
  const s1 = s.as(links.s1);
  assert.equal((await s1.react('fs1', 'love')).status, 422);
  assert.equal((await s1.react('fs9', 'like')).status, 422);
  assert.match((await s1.react('fs1', 'like', 'x'.repeat(201))).data.message, /longer than 200 letters/);
  assert.match((await s1.react('fs1', 'like', 'fine‮enif')).data.message, /shows as nothing or turns the text around/);
  assert.equal((await s1.react('fs1', 'like', '<b>bold</b>')).data.mine[0].reason, '<b>bold</b>', 'kept as text, never read as markup');
  // A body that is not JSON from a page, or too large, is refused.
  assert.equal((await s.call(links.s1, 'PUT', '/api/samples/reaction', 'sample=fs1&verdict=like', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await s.call(links.s1, 'PUT', '/api/samples/reaction', { sample: 'fs1', verdict: 'like', reason: 'y'.repeat(5000) })).status, 413);
  // A body cannot name another person: the reaction is the link's own.
  await s.call(links.s1, 'PUT', '/api/samples/reaction', { sample: 'fs2', verdict: 'dislike', by: 's2' });
  assert.equal((await s.as(links.s2).state()).data.mine.length, 0);
  // The manage token is not a person, and a person's link manages nothing.
  assert.equal((await s.call(manage, 'GET', '/api/samples/state')).status, 401);
  assert.equal((await s.call(links.s1, 'GET', '/v1/samples/round')).status, 403);
  assert.equal((await s.call(links.s1, 'POST', '/v1/samples/rounds', definition())).status, 403);
  // A link of another round reaches nothing of this one.
  const other = await s.open(definition({ site: 'other' }));
  assert.equal((await s.as(other.links.s1).state()).data.mine.length, 0);
});

test('the last person in closes the round; the record holds every counted reaction, and says who reacted', async () => {
  const s = await makeStore();
  const { links, manage } = await s.open(definition());
  const m = s.manage(manage);
  assert.equal((await m.get('outcome')).status, 404);
  await reactAll(s, links, definition().samples, (p, x) => (x.direction === 'd3' ? 'dislike' : 'like'), { reason: (p, x) => (p === 's3' && x.id === 'fs4' ? 'Plainer is better' : '') });
  const rec = (await m.get('outcome')).data;
  assert.equal(rec.format, 'sample-round/1');
  assert.equal(rec.closed_by, 'everyone_in');
  assert.deepEqual(rec.people.map((p) => [p.id, p.state]), [['s1', 'reacted'], ['s2', 'reacted'], ['s3', 'reacted']]);
  assert.equal(rec.reactions.length, 12);
  assert.deepEqual(rec.reactions.find((r) => r.by === 's3' && r.sample === 'fs4'), { by: 's3', sample: 'fs4', verdict: 'like', reason: 'Plainer is better', at: '2026-03-02T09:00:00.000Z' });
  assert.ok(rec.samples.every((x) => !('path' in x)));
  assert.equal((await s.as(links.s1).react('fs1', 'dislike')).status, 409);
});

test('silence: after five working days the round can be closed without whoever has not handed in; late is counted until then', async () => {
  const s = await makeStore({ start: MONDAY });
  const { links, manage } = await s.open(definition());
  const m = s.manage(manage);
  await reactAll(s, { s1: links.s1 }, definition().samples, () => 'like');
  // s3 marks but never hands in: their marks are never seen, never counted.
  await reactAll(s, { s3: links.s3 }, definition().samples, () => 'dislike', { handIn: false });
  const early = await m.close();
  assert.equal(early.status, 409);
  assert.match(early.data.message, /Waiting for Lead energy assessor, Office and marketing manager\. The round can be closed without them from 2026-03-09/);
  // Friday: still within the window.
  s.later(4);
  assert.equal((await m.close()).status, 409);
  // The next Monday at 09:00: the window has passed. s2 hands in now, late, and counts.
  s.later(3);
  assert.equal((await s.as(links.s2).state()).data.me.state, 'passed_over');
  await reactAll(s, { s2: links.s2 }, definition().samples, () => 'dislike');
  assert.equal((await s.as(links.s2).state()).data.me.state, 'handed_in_late');
  const closed = await m.close();
  assert.deepEqual([closed.status, closed.data.closed_by, closed.data.passed_over], [200, 'window', ['s3']]);
  const rec = (await m.get('outcome')).data;
  assert.deepEqual(rec.people.map((p) => [p.id, p.state]), [['s1', 'reacted'], ['s2', 'reacted_late'], ['s3', 'passed_over']]);
  assert.ok(rec.reactions.every((r) => r.by !== 's3'));
  assert.equal(rec.closed_at, new Date(MONDAY + 7 * DAY).toISOString());
  // Closed: a passed-over person can no longer hand in.
  assert.equal((await s.as(links.s3).handIn()).status, 409);
});

test('a round takes a bounded number of changes', async () => {
  const s = await makeStore();
  const { links } = await s.open(definition());
  await s.db.prepare('UPDATE rounds SET acts = 2000').run();
  const r = await s.as(links.s1).react('fs1', 'like');
  assert.equal(r.status, 429);
  // A store that fails keeps nothing of the request, and says so in its own words.
  await s.db.prepare('UPDATE rounds SET acts = 0').run();
  s.db.failNext(/INSERT INTO history/, 1);
  const failed = await s.as(links.s1).react('fs1', 'like');
  assert.equal(failed.status, 500);
  assert.equal((await s.as(links.s1).state()).data.mine.length, 0);
});
