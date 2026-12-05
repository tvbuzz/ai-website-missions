// What a review of the follow-ups to lead capture found, from reading, in the moment where a
// lead is marked as seen while a run has its notice in hand. Each with the test that fails
// when the mend is taken out:
//   - a notice stopped on its way to an address that is no longer the site's was put in line
//     for the site's addresses of now, also for a lead that had just been marked as seen;
//   - the run's counts and its log said "waiting" or "failed for good" of a notice that the
//     database had refused to put back, because it had been set aside.
// (The third, the count of withdrawn notices, is held in second-review.test.js, where the
// test of that moment already stood.) Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, lead } from './helpers.js';

const OLD = 'enquiries@harbourlane.example';
const NEW = 'workshop@harbourlane.example';
const notices = (s) => s.db.peek("SELECT target, status, last_error FROM deliveries WHERE kind = 'notice' ORDER BY target").map((d) => [d.target, d.status]);
const mailsTo = (s) => s.mailer.sent.map((m) => m.to);
const unannounced = async (s, token) => (await s.call(token, 'GET', '/v1/leads/unannounced')).data;

// A store with one lead whose notice waits for its second try, due now.
async function waiting() {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(1);
  const one = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.deepEqual(notices(s), [[OLD, 'waiting']]);
  s.forward(120);
  return { s, a, one };
}

test('a notice stopped on its way to an old address is not put in line again for a lead marked as seen in that moment', async () => {
  for (const seen of [true, false]) {
    const { s, a, one } = await waiting();
    // The site's address changes past the notices' own step, as a change does that lands
    // while a run is at work: the run finds a notice for an address the site no longer has.
    s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([NEW]));
    // The run has claimed the notice. Before it writes the move down, the client marks the lead.
    const batch = s.db.batch.bind(s.db);
    let answer = null;
    s.db.batch = async (statements) => {
      if (seen && !answer && statements.some((st) => /^INSERT INTO deliveries[\s\S]*FROM leads AS l, json_each\(\?3\) AS a WHERE l\.site_id = \?1 AND l\.id = \?2/.test(st.sql))) {
        assert.deepEqual(notices(s), [[OLD, 'sending']]);
        answer = { asked: true };
        answer = (await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [one.id] })).data;
      }
      return batch(statements);
    };
    const { delivered } = (await s.admin('POST', '/maintain')).data;
    s.db.batch = batch;
    if (seen) {
      assert.deepEqual(answer, { ok: true, marked: 1, notices_withdrawn: 0 });
      // Nothing waits for the new address, the row stays aside as the record, and the run
      // says that it dropped one and moved none.
      assert.deepEqual(notices(s), [[OLD, 'skipped']]);
      assert.deepEqual(delivered, { sent: 0, waiting: 0, failed: 0, dropped: 1, moved: 0 });
    } else {
      // With no mark in between it is moved as before.
      assert.deepEqual(notices(s), [[NEW, 'waiting']]);
      assert.deepEqual(delivered, { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 1 });
    }
    // And later: no mail for the lead that was read, one to the new address for the other.
    s.forward(86400);
    await s.tick();
    assert.equal((await s.admin('POST', '/retry-failed')).data.requeued, 0);
    s.forward(86400);
    await s.tick();
    assert.deepEqual(mailsTo(s), seen ? [] : [NEW]);
    assert.deepEqual(notices(s), seen ? [[OLD, 'skipped']] : [[NEW, 'sent']]);
    assert.equal((await unannounced(s, a.manage)).count, 0);
  }
});

test('a row that went out to an old address after all is kept as the record that it did', async () => {
  // The move may take away only a row that is still the run's own. One that says "sent" is
  // the record that a mail went, and a move that comes late must leave it.
  const { s, one } = await waiting();
  s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([NEW]));
  const batch = s.db.batch.bind(s.db);
  let landed = false;
  s.db.batch = async (statements) => {
    if (!landed && statements.some((st) => /^INSERT INTO deliveries[\s\S]*FROM leads AS l, json_each\(\?3\) AS a WHERE l\.site_id = \?1 AND l\.id = \?2/.test(st.sql))) {
      landed = true;
      s.db.peek("UPDATE deliveries SET status = 'sent', claimed_at = NULL WHERE lead_id = ?1", one.id);
    }
    return batch(statements);
  };
  const { delivered } = (await s.admin('POST', '/maintain')).data;
  s.db.batch = batch;
  assert.ok(landed);
  assert.deepEqual(notices(s), [[OLD, 'sent']]);
  assert.deepEqual(delivered, { sent: 0, waiting: 0, failed: 0, dropped: 1, moved: 0 });
});

test('the run counts and logs what was written down: a notice set aside while it was being sent is neither waiting nor failed', async () => {
  for (const fault of [{ temporary: true, message: 'the provider is busy' }, { temporary: false, message: 'recipient refused' }, null]) {
    for (const seen of [true, false]) {
      const { s, a, one } = await waiting();
      const send = s.mailer.send.bind(s.mailer);
      s.mailer.send = async (message) => {
        if (seen) await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [one.id] });
        if (fault) s.mailer.failNext(1, fault);
        return send(message);
      };
      const before = s.logs.length;
      const { delivered } = (await s.admin('POST', '/maintain')).data;
      s.mailer.send = send;
      const said = s.logs.slice(before).filter((l) => /failed for good/.test(l));
      const what = `${fault ? fault.message : 'the mail goes'}, ${seen ? 'marked as seen meanwhile' : 'not marked'}`;
      if (!fault) {
        // A mail that went is a mail that went, set aside or not.
        assert.deepEqual([delivered, notices(s), said], [{ sent: 1, waiting: 0, failed: 0, dropped: 0, moved: 0 }, [[OLD, 'sent']], []], what);
      } else if (seen) {
        // The database refused to put the row back or to mark it failed: it had been set
        // aside. The run says so, and the log does not speak of a failure for good.
        assert.deepEqual([delivered, notices(s), said], [{ sent: 0, waiting: 0, failed: 0, dropped: 1, moved: 0 }, [[OLD, 'skipped']], []], what);
      } else if (fault.temporary) {
        assert.deepEqual([delivered, notices(s), said], [{ sent: 0, waiting: 1, failed: 0, dropped: 0, moved: 0 }, [[OLD, 'waiting']], []], what);
      } else {
        assert.deepEqual([delivered, notices(s)], [{ sent: 0, waiting: 0, failed: 1, dropped: 0, moved: 0 }, [[OLD, 'failed']]], what);
        assert.equal(said.length, 1, what);
        assert.ok(said[0].includes(one.id) && said[0].includes('recipient refused'));
      }
    }
  }
});

test('a write that the database loses twice is still counted as it was meant: the row waits for a later run', async () => {
  // The count goes down only when the database answered and changed nothing. When it did
  // not answer at all, the row stays claimed and a later run releases it, as before.
  const { s } = await waiting();
  s.mailer.failNext(1);
  s.db.failNext(/^UPDATE deliveries SET status = 'waiting', next_try_at = \?5/, 2);
  const { delivered } = (await s.admin('POST', '/maintain')).data;
  assert.deepEqual(delivered, { sent: 0, waiting: 1, failed: 0, dropped: 0, moved: 0 });
  assert.ok(s.logs.some((l) => /delivery not put back in line/.test(l)));
  assert.deepEqual(notices(s), [[OLD, 'sending']]);
});
