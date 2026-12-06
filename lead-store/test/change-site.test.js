// A change of a site's settings, as statements on the store's database (src/direct.js,
// changeSite), for the owner's command on Cloudflare, where the admin interface answers
// nobody (publisher/src/lead-store-jobs.js).
//
// The job is run here on the store's own tables, one statement at a time and with every
// value as text, as Cloudflare's interface takes them, and held against the admin interface
// changing the same settings on a second store that holds the same things (PUT
// /v1/admin/sites/<id>, which does it in one step). It is cut off after every statement and
// run again, and must then end where the admin interface ends. Between the cut and the run
// again, enquiries come in, mail fails and the timer runs, and no notice may go to an
// address that was not the site's when it went. Every name and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';
import { changeSite, checkChange, settingsState, savingSite, followingNotices, keepingTimes } from '../src/direct.js';

const seconds = (s) => Math.floor(s.time.ms / 1000);
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const QUIET = { name: 'Quiet Workshop', origin: 'https://www.quietworkshop.example', notify_to: [] };

// One statement on the store's database, as Cloudflare's interface runs it: its text and its
// values, every value as text. Cut off: the statement numbered `cut` (from 0) and every one
// after it never reach the database.
const runner = (s, { cut = Infinity, before = () => {}, nothingFor = null } = {}) => {
  let count = 0;
  const sent = [];
  const run = async (statement) => {
    assert.ok(statement.params.every((value) => typeof value === 'string'), 'every value goes as text');
    assert.deepEqual(Object.keys(statement).sort(), ['params', 'sql'], 'a statement is its text and its values, nothing more');
    if (count >= cut) throw new Error('cut off');
    await before(count, statement);
    count += 1;
    sent.push(statement.sql);
    // Cloudflare answers yes, and the statement did nothing.
    if (nothingFor && nothingFor(statement.sql)) return [];
    return (await s.db.prepare(statement.sql).bind(...statement.params).all()).results;
  };
  return { run, count: () => count, sent };
};

const contents = (s) => ({
  sites: s.db.peek('SELECT * FROM sites ORDER BY id'),
  tokens: s.db.peek('SELECT site_id, scope, label, created_at, revoked_at FROM tokens ORDER BY site_id, scope, label'),
  leads: s.db.peek('SELECT * FROM leads ORDER BY site_id, id'),
  deliveries: s.db.peek('SELECT * FROM deliveries ORDER BY site_id, lead_id, kind, target'),
  sends: s.db.peek('SELECT * FROM sends ORDER BY site_id, sender, at'),
});

// Three sites and their enquiries: a notice given up for good, notices that went, a site with
// no address for notices. Built the same way twice, it holds the same rows twice.
async function filled() {
  const s = await makeStore();
  const sites = {};
  for (const [id, settings] of [['harbour-lane', joinery], ['northfield', dental], ['quiet-workshop', QUIET]]) sites[id] = await s.addSite(id, settings);
  const send = async (site, n, over = {}) => {
    const answer = await s.call(sites[site].write, 'POST', '/v1/leads', lead({ id: ID(n), message: `Enquiry number ${n}, made up.`, sender: `sender-${n}`, ...over }));
    assert.equal(answer.status, 201, answer.text);
  };
  s.mailer.failNext(1, { temporary: false, message: 'the stand-in refused it' });
  await send('harbour-lane', 1);
  await send('harbour-lane', 2);
  // A notice that waits: the mail failed for a while, and its next try is later.
  s.mailer.failNext(1, { temporary: true });
  await send('harbour-lane', 3);
  s.forward(30);
  await send('northfield', 4);
  s.mailer.failNext(1, { temporary: true });
  await send('northfield', 7);
  await send('quiet-workshop', 5);
  await send('quiet-workshop', 6);
  s.forward(2 * 3600);
  return { s, sites, send };
}
async function closed() {
  const made = await filled();
  made.s.env.ADMIN_TOKEN_SHA256 = undefined;
  assert.equal((await made.s.admin('GET', '/health')).status, 401);
  return made;
}

// The changes the tests make, each against the admin interface.
const CHANGES = [
  // New addresses and a shorter keeping time, where notices wait and one was given up.
  ['harbour-lane', { notify_to: ['workshop@harbourlane.example', 'Office@HarbourLane.example'], retention_days: 30 }],
  // Addresses for a site that had none: its two leads were told to nobody.
  ['quiet-workshop', { notify_to: ['studio@quietworkshop.example'] }],
  // A longer keeping time and a new name; the addresses stay.
  ['harbour-lane', { name: 'Harbour Lane Joinery and Stairs', retention_days: 730 }],
  // No address any more: what waits goes, and nothing is put in line.
  ['northfield', { notify_to: [] }],
  // An address kept and one added: the notice that waits for the kept one stays.
  ['northfield', { notify_to: ['frontdesk@northfield.example', 'manager@northfield.example'], limits: { per_site_hour: 50 } }],
];

test('a change of settings ends where the admin interface ends, for each kind of change', async () => {
  for (const [id, change] of CHANGES) {
    const viaAdmin = (await filled()).s;
    const was = (await viaAdmin.admin('GET', `/sites/${id}`)).data.site;
    const answer = await viaAdmin.admin('PUT', `/sites/${id}`, change);
    assert.equal(answer.status, 200, answer.text);
    const { s } = await closed();
    const result = await changeSite(id, change, seconds(s), runner(s).run);
    assert.equal(result.finished, true, JSON.stringify(result.left));
    assert.deepEqual(result.site, answer.data.site, id);
    assert.deepEqual(contents(s), contents(viaAdmin), `${id} ${JSON.stringify(change)}`);
    assert.deepEqual([...result.changed].sort(), Object.keys(answer.data.site).filter((key) => JSON.stringify(answer.data.site[key]) !== JSON.stringify(was[key])).sort());
  }
});

test('cut off after any statement and run again with the same settings, it ends where the admin interface ends', async () => {
  for (const [id, change] of CHANGES) {
    const viaAdmin = (await filled()).s;
    assert.equal((await viaAdmin.admin('PUT', `/sites/${id}`, change)).status, 200);
    const whole = runner((await closed()).s);
    await changeSite(id, change, seconds(viaAdmin), whole.run);
    for (let cut = 0; cut < whole.count(); cut += 1) {
      const { s } = await closed();
      await assert.rejects(() => changeSite(id, change, seconds(s), runner(s, { cut }).run), /cut off/);
      // Whatever the cut, no lead is kept longer than the site's settings say.
      assert.equal(s.db.peek(`SELECT count(*) AS n FROM leads AS l JOIN sites AS x ON x.id = l.site_id WHERE l.expires_at > l.received_at + x.retention_days * 86400`)[0].n, 0, `${id}, cut after ${cut}`);
      const again = await changeSite(id, change, seconds(s), runner(s).run);
      assert.equal(again.finished, true, `${id}, cut after ${cut}: ${again.left}`);
      assert.equal(again.without_notice, 0, `${id}, cut after ${cut}`);
      assert.deepEqual(contents(s), contents(viaAdmin), `${id} ${JSON.stringify(change)}, cut after ${cut}`);
      // And again: nothing more changes.
      const third = await changeSite(id, change, seconds(s), runner(s).run);
      assert.equal(third.finished, true);
      assert.deepEqual(contents(s), contents(viaAdmin), `${id}, run a third time after a cut after ${cut}`);
    }
  }
});

for (const [id, change, old, domain] of [[...CHANGES[0], joinery.notify_to, 'harbourlane.example'], [...CHANGES[4], dental.notify_to, 'northfield.example']]) test(`enquiries, failed mail and the timer between any two statements: no notice goes to an address that was not the site's, and a run again finishes the change (${id})`, async () => {
  const now = change.notify_to.map((a) => a.toLowerCase());
  const days = change.retention_days ?? 365;
  const whole = runner((await closed()).s);
  await changeSite(id, change, seconds((await closed()).s), whole.run);
  const saveAt = whole.sent.findIndex((sql) => sql.trim().startsWith('UPDATE sites'));
  for (let cut = 0; cut <= whole.count(); cut += 1) {
    const { s, send } = await closed();
    let n = 100;
    // Before each statement: an enquiry whose notice fails for a while, and a timed run with
    // every notice due. What was sent is held against the site's addresses as they stood.
    const busy = async (index) => {
      s.mailer.failNext(1, { temporary: true });
      await send(id, (n += 1));
      s.db.peek(`UPDATE deliveries SET next_try_at = 0 WHERE site_id = '${id}' AND status = 'waiting'`);
      const from = s.mailer.sent.length;
      await s.tick();
      const addresses = index > saveAt ? now : old;
      for (const mail of s.mailer.sent.slice(from).filter((m) => m.to.endsWith(domain))) assert.ok(addresses.includes(mail.to), `mail to ${mail.to} before statement ${index}, cut after ${cut}`);
    };
    const first = changeSite(id, change, seconds(s), runner(s, { cut, before: busy }).run);
    if (cut < whole.count()) await assert.rejects(() => first, /cut off/);
    else assert.equal((await first).finished, true);
    const again = await changeSite(id, change, seconds(s), runner(s).run);
    assert.equal(again.finished, true, `cut after ${cut}: ${again.left}`);
    assert.equal(again.without_notice, 0);
    // Every lead that nobody was told of waits for each address of now; nothing waits for an old one.
    const state = await changeSite(id, {}, seconds(s), runner(s).run);
    assert.equal(state.finished, true);
    const open = s.db.peek(`SELECT DISTINCT target FROM deliveries WHERE site_id = '${id}' AND kind = 'notice' AND status IN ('waiting', 'failed')`).map((r) => r.target).sort();
    for (const target of open) assert.ok(now.includes(target), `${target} is open, cut after ${cut}`);
    const unannounced = s.db.peek(`SELECT id FROM leads WHERE site_id = '${id}' AND announced_at IS NULL`).map((r) => r.id);
    for (const lead of unannounced) {
      const targets = s.db.peek(`SELECT target FROM deliveries WHERE site_id = '${id}' AND lead_id = '${lead}' AND kind = 'notice'`).map((r) => r.target).sort();
      for (const address of now) assert.ok(targets.includes(address), `lead ${lead}, cut after ${cut}`);
    }
    // Every lead has the new keeping time, those that came in during the run too.
    assert.equal(s.db.peek(`SELECT count(*) AS n FROM leads WHERE site_id = '${id}' AND expires_at <> received_at + ${days} * 86400`)[0].n, 0);
    // The timer from here on mails the addresses of now and nothing else.
    s.db.peek("UPDATE deliveries SET next_try_at = 0 WHERE status = 'waiting'");
    const from = s.mailer.sent.length;
    await s.tick();
    const later = s.mailer.sent.slice(from).filter((mail) => mail.to.endsWith(domain));
    for (const mail of later) assert.ok(now.includes(mail.to), mail.to);
  }
});

test('a site that had no address: what no read can tell after a cut is counted, and the job told to makes the notices follow', async () => {
  const id = 'quiet-workshop';
  const change = { notify_to: ['studio@quietworkshop.example'] };
  const whole = runner((await closed()).s);
  await changeSite(id, change, seconds((await closed()).s), whole.run);
  const saveAt = whole.sent.findIndex((sql) => sql.trim().startsWith('UPDATE sites'));
  const { s, send } = await closed();
  // An enquiry in the moment before the save, and a cut right after it.
  const first = changeSite(id, change, seconds(s), runner(s, { cut: saveAt + 1, before: async (index) => { if (index === saveAt) await send(id, 200); } }).run);
  await assert.rejects(() => first, /cut off/);
  const again = await changeSite(id, change, seconds(s), runner(s).run);
  assert.equal(again.finished, true);
  assert.equal(again.without_notice, 1);
  assert.equal(again.notices_followed, false);
  const told = await changeSite(id, change, seconds(s), runner(s).run, { noticesFollow: true });
  assert.equal(told.finished, true);
  assert.equal(told.notices_followed, true);
  assert.equal(told.without_notice, 0);
  assert.deepEqual(s.db.peek(`SELECT lead_id, target, status FROM deliveries WHERE site_id = '${id}' AND lead_id = '${ID(200)}'`), [{ lead_id: ID(200), target: 'studio@quietworkshop.example', status: 'waiting' }]);
});

test('a statement that Cloudflare answers yes for and that did nothing is caught, and the old notices stay until a run again', async () => {
  const [id, change] = CHANGES[0];
  const viaAdmin = (await filled()).s;
  assert.equal((await viaAdmin.admin('PUT', `/sites/${id}`, change)).status, 200);
  for (const [what, nothingFor] of [
    ['the notices put in line', (sql) => sql.trim().startsWith('INSERT INTO deliveries')],
    ['the old notices taken out', (sql) => sql.trim().startsWith('DELETE FROM deliveries')],
    ['the save', (sql) => sql.trim().startsWith('UPDATE sites')],
    ['the keeping times', (sql) => sql.trim().startsWith('UPDATE leads')],
  ]) {
    const { s } = await closed();
    const waiting = () => s.db.peek(`SELECT count(*) AS n FROM deliveries WHERE site_id = '${id}' AND status IN ('waiting', 'failed') AND target = 'enquiries@harbourlane.example'`)[0].n;
    assert.ok(waiting() > 0);
    const result = await changeSite(id, change, seconds(s), runner(s, { nothingFor }).run);
    assert.equal(result.finished, false, what);
    assert.ok(result.left.length > 0, what);
    if (what === 'the notices put in line') {
      assert.match(result.left.join(' '), /did not get their notices to the addresses of now/);
      assert.ok(waiting() > 0, 'the old notices are left in line');
    }
    const again = await changeSite(id, change, seconds(s), runner(s).run);
    assert.equal(again.finished, true, `${what}: ${again.left}`);
    assert.deepEqual(contents(s), contents(viaAdmin), what);
  }
  // A read that answers no row: the job goes no further on it, and a run again finishes.
  const whole = runner((await closed()).s);
  await changeSite(id, change, seconds(viaAdmin), whole.run);
  for (const which of ['SELECT count', 'SELECT coalesce']) {
    const reads = whole.sent.filter((sql) => sql.trim().startsWith(which)).length;
    assert.ok(reads >= 2);
    for (let skip = 0; skip < reads; skip += 1) {
      const { s } = await closed();
      let seen = 0;
      const blank = (sql) => sql.trim().startsWith(which) && (seen += 1) > skip;
      await assert.rejects(() => changeSite(id, change, seconds(s), runner(s, { nothingFor: blank }).run), /answered no number/);
      const again = await changeSite(id, change, seconds(s), runner(s).run);
      assert.equal(again.finished, true, `${which}, after ${skip}: ${again.left}`);
      assert.deepEqual(contents(s), contents(viaAdmin), `${which}, after ${skip}`);
    }
  }
});

test('the notices put in line before the save are held back, so that no timed run before the save takes one up, and are let go once they have followed', async () => {
  const id = 'quiet-workshop';
  const change = { notify_to: ['studio@quietworkshop.example'] };
  const { s } = await closed();
  const rows = () => s.db.peek(`SELECT lead_id, status, next_try_at FROM deliveries WHERE site_id = '${id}' AND kind = 'notice' ORDER BY lead_id`);
  let ticked = false;
  const result = await changeSite(id, change, seconds(s), runner(s, { before: async (index, statement) => {
    if (statement.sql.trim().startsWith('UPDATE sites')) {
      // Between the early notices and the save: a timed run, with everything else due.
      assert.deepEqual(rows().map((r) => [r.lead_id, r.status, r.next_try_at > seconds(s)]), [[ID(5), 'waiting', true], [ID(6), 'waiting', true]]);
      const sent = s.mailer.sent.length;
      await s.tick();
      ticked = true;
      assert.deepEqual(s.mailer.sent.slice(sent).filter((mail) => mail.to.endsWith('quietworkshop.example')), []);
      assert.deepEqual(rows().map((r) => r.status), ['waiting', 'waiting']);
    }
  } }).run);
  assert.equal(ticked, true);
  assert.equal(result.finished, true);
  assert.deepEqual(rows(), [{ lead_id: ID(5), status: 'waiting', next_try_at: seconds(s) }, { lead_id: ID(6), status: 'waiting', next_try_at: seconds(s) }]);
  const sent = s.mailer.sent.length;
  await s.tick();
  assert.deepEqual(s.mailer.sent.slice(sent).map((mail) => mail.to).filter((to) => to.endsWith('quietworkshop.example')), ['studio@quietworkshop.example', 'studio@quietworkshop.example']);
});

test('settings the store would refuse, and a site it does not have, write nothing; a deleted site is not made again', async () => {
  const { s } = await closed();
  const at = seconds(s);
  const held = contents(s);
  for (const bad of [{ notify_to: ['not an address'] }, { retention_days: 0 }, { retention_days: 5000 }, { origin: 'http://www.harbourlane.example' }, { crm: { adapter: 'x', settings: { api_key: 'k' } } }, 'not an object', [1]]) {
    const r = runner(s);
    const result = await changeSite('harbour-lane', bad, at, r.run);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.ok(Object.keys(result.errors).length > 0);
    assert.ok(r.sent.every((sql) => sql.trim().startsWith('SELECT')), 'only reads were sent');
  }
  // The store's own words, as the admin interface answers them.
  const viaAdmin = await (await filled()).s.admin('PUT', '/sites/harbour-lane', { notify_to: ['not an address'] });
  assert.deepEqual((await changeSite('harbour-lane', { notify_to: ['not an address'] }, at, runner(s).run)).errors, viaAdmin.data.fields);
  assert.deepEqual(await changeSite('no-such-site', { name: 'X' }, at, runner(s).run), { missing: true });
  assert.deepEqual(contents(s), held);
  // Deleted between the first read and the save: the save adds no site.
  const r = runner(s, { before: (index, statement) => { if (statement.sql.trim().startsWith('UPDATE sites')) s.db.peek("DELETE FROM sites WHERE id = 'northfield'"); } });
  assert.deepEqual(await changeSite('northfield', { name: 'Northfield Dental Care' }, at, r.run), { missing: true, deleted_meanwhile: true });
  assert.equal(s.db.peek("SELECT count(*) AS n FROM sites WHERE id = 'northfield'")[0].n, 0);
  // Deleted after the save: said so, and not made again.
  let saved = false;
  const late = runner(s, { before: (index, statement) => {
    if (saved && statement.sql.trim().startsWith('SELECT * FROM sites')) s.db.peek("DELETE FROM sites WHERE id = 'quiet-workshop'");
    if (statement.sql.trim().startsWith('UPDATE sites')) saved = true;
  } });
  assert.deepEqual(await changeSite('quiet-workshop', { name: 'Quiet Workshop Studio' }, at, late.run), { missing: true, deleted_meanwhile: true });
  assert.equal(s.db.peek("SELECT count(*) AS n FROM sites WHERE id = 'quiet-workshop'")[0].n, 0);
  assert.throws(() => settingsState('../x'), /is not a site id/);
  assert.throws(() => savingSite('Harbour Lane', joinery, at), /is not a site id/);
});

test('each statement binds the site, and what the job checks is the store\'s own rule', () => {
  const at = 1_800_000_000;
  const before = { id: 'harbour-lane', name: 'A', origin: 'https://a.example', notify_to: ['a@a.example'], offers: {}, crm: null, retention_days: 365, limits: {} };
  const checked = checkChange({ notify_to: ['B@a.example', 'a@a.example'] }, before);
  assert.equal(checked.moved, true);
  assert.deepEqual(checked.site.notify_to, ['b@a.example', 'a@a.example']);
  assert.deepEqual(checked.changed, ['notify_to']);
  assert.equal(checkChange({ notify_to: ['a@a.example'] }, before).moved, false);
  assert.equal(checkChange({ retention_days: 30 }, before).shorter, true);
  const follow = followingNotices('harbour-lane', ['a@a.example'], at);
  for (const statement of [...settingsState('harbour-lane').statements, savingSite('harbour-lane', checked.site, at), follow.putInLine, follow.missed, follow.takeOld, keepingTimes('harbour-lane', 30)]) {
    assert.equal(statement.params[0], 'harbour-lane', statement.sql);
    assert.ok(statement.params.every((value) => typeof value === 'string'));
  }
});
