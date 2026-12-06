// The store's other admin jobs, as statements on its database (src/direct.js), for the
// owner's command that runs them through Cloudflare's interface while the store's admin
// interface has no address and answers nobody (publisher/src/lead-store-jobs.js).
//
// Each job is run here on the store's own tables, one statement at a time and with every
// value as text, as Cloudflare's interface takes them, and held against the admin interface
// doing the same job on a second store that holds the same things. Where a job is several
// statements, it is also cut off after each one and run again, and must end where the admin
// interface ends. Every name and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';
import {
  overview, siteSettings, leads, unannouncedLeads, markSeen, stillUnannounced, openNotices, retryFailed, failedCount,
  erase, leadsOf, deleteSite, holdings, newToken, listTokens, addSite,
} from '../src/direct.js';

const seconds = (s) => Math.floor(s.time.ms / 1000);
const runOn = async (s, statement) => {
  assert.ok(statement.params.every((value) => typeof value === 'string'), 'every value goes as text');
  assert.deepEqual(Object.keys(statement).sort(), ['params', 'sql'], 'a statement is its text and its values, nothing more');
  return (await s.db.prepare(statement.sql).bind(...statement.params).all()).results;
};
// A job's statements, one at a time, in their order; then its answer.
const runJob = async (s, job, { upTo = Infinity } = {}) => {
  const answers = [];
  for (const statement of job.statements.slice(0, upTo)) answers.push(await runOn(s, statement));
  return job.shape ? job.shape(answers) : answers;
};

// Everything the store holds, table by table, but a token's hash (each store makes its own).
const contents = (s) => ({
  sites: s.db.peek('SELECT * FROM sites ORDER BY id'),
  tokens: s.db.peek('SELECT site_id, scope, label, created_at, revoked_at FROM tokens ORDER BY site_id, scope, label'),
  leads: s.db.peek('SELECT * FROM leads ORDER BY site_id, id'),
  deliveries: s.db.peek('SELECT * FROM deliveries ORDER BY site_id, lead_id, kind, target'),
  sends: s.db.peek('SELECT * FROM sends ORDER BY site_id, sender, at'),
});

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const QUIET = { name: 'Quiet Workshop', origin: 'https://www.quietworkshop.example', notify_to: [] };

// A store with three sites and their enquiries: a notice given up for good, notices that
// went, a site with no address for notices, and a person who wrote to two sites. Built the
// same way twice, it holds the same rows twice.
async function filled(options = {}) {
  const s = await makeStore(options);
  const sites = {};
  for (const [id, settings] of [['harbour-lane', joinery], ['northfield', dental], ['quiet-workshop', QUIET]]) sites[id] = await s.addSite(id, settings);
  const send = async (site, n, over = {}) => {
    const answer = await s.call(sites[site].write, 'POST', '/v1/leads', lead({ id: ID(n), message: `Enquiry number ${n}, made up.`, sender: `sender-${n}`, ...over }));
    assert.equal(answer.status, 201, answer.text);
  };
  s.mailer.failNext(1, { temporary: false, message: 'the stand-in refused it' });
  await send('harbour-lane', 1, { email: 'ines.varga@visitor.example' });
  await send('harbour-lane', 2);
  await send('harbour-lane', 3, { email: 'ines.varga@visitor.example' });
  s.forward(30);
  await send('northfield', 4, { email: 'ines.varga@visitor.example' });
  await send('quiet-workshop', 5);
  await send('quiet-workshop', 6);
  // Past the hour that a notice on its way is given.
  s.forward(2 * 3600);
  return { s, sites };
}

// The same store with its admin interface closed afterwards, as on Cloudflare.
async function closed() {
  const made = await filled();
  made.s.env.ADMIN_TOKEN_SHA256 = undefined;
  assert.equal((await made.s.admin('GET', '/health')).status, 401);
  assert.equal((await made.s.admin('GET', '/unannounced')).status, 401);
  return made;
}

test('the overview answers what the admin interface answers for health, the leads nobody was told of, and the sites', async () => {
  const viaAdmin = (await filled()).s;
  const { s } = await closed();
  const health = (await viaAdmin.admin('GET', '/health')).data;
  const unannounced = (await viaAdmin.admin('GET', '/unannounced')).data;
  const sites = (await viaAdmin.admin('GET', '/sites')).data.sites;
  const seen = await runJob(s, overview(seconds(s)));
  assert.equal(seen.sites, health.sites);
  assert.equal(seen.leads, health.leads);
  assert.deepEqual(seen.deliveries, health.deliveries);
  assert.equal(seen.oldest_waiting_seconds, health.oldest_waiting_seconds);
  assert.equal(seen.unannounced.total, health.unannounced);
  assert.deepEqual(seen.unannounced, { total: unannounced.total, sites: unannounced.sites });
  assert.deepEqual(seen.site_list, sites);
  // What it found: the notice given up, and the two of the site with no address.
  assert.deepEqual(seen.unannounced.sites.map((x) => [x.id, x.count]), [['harbour-lane', 1], ['quiet-workshop', 2]]);
  assert.equal(seen.deliveries.failed, 1);
  // Counts and times only: no name, address or word of a lead is in the answer.
  const text = JSON.stringify(seen);
  for (const word of ['visitor.example', 'Enquiry number', 'Mira', 'Ines']) assert.equal(text.includes(word), false, word);
});

test("a site's settings and its leads that nobody was told of answer as the admin interface's do", async () => {
  const viaAdmin = (await filled()).s;
  const { s } = await closed();
  for (const id of ['harbour-lane', 'northfield', 'quiet-workshop']) {
    assert.deepEqual(await runJob(s, siteSettings(id)), (await viaAdmin.admin('GET', `/sites/${id}`)).data.site);
    for (const limit of [1, 50]) {
      const { ok: _ok, ...expected } = (await viaAdmin.admin('GET', `/sites/${id}/leads/unannounced?limit=${limit}`)).data;
      assert.deepEqual(await runJob(s, unannouncedLeads(id, seconds(s), limit)), expected);
    }
  }
  assert.equal(await runJob(s, siteSettings('no-such-site')), null);
  const quiet = await runJob(s, unannouncedLeads('quiet-workshop', seconds(s)));
  assert.deepEqual(quiet.leads.map((l) => [l.id, l.why]), [[ID(5), 'no_address'], [ID(6), 'no_address']]);
  assert.deepEqual((await runJob(s, unannouncedLeads('harbour-lane', seconds(s)))).leads.map((l) => [l.id, l.why]), [[ID(1), 'failed']]);
});

test("a site's leads, page by page, answer as the admin interface lists them", async () => {
  const viaAdmin = (await filled()).s;
  const { s } = await closed();
  for (const id of ['harbour-lane', 'quiet-workshop']) {
    let before = '';
    let pages = 0;
    do {
      const { ok: _ok, ...expected } = (await viaAdmin.admin('GET', `/sites/${id}/leads?limit=2&before=${encodeURIComponent(before)}`)).data;
      const page = await runJob(s, leads(id, { limit: 2, before }));
      assert.deepEqual(page, expected);
      before = page.next ?? '';
      pages += 1;
    } while (before);
    assert.equal(pages, id === 'harbour-lane' ? 2 : 1);
  }
  assert.deepEqual((await runJob(s, leads('northfield'))).leads.map((l) => l.id), [ID(4)]);
});

test('marking leads as seen ends where the admin interface ends, also when it is cut off after any statement and run again', async () => {
  const ids = [ID(1), ID(5), ID(2)];
  const viaAdmin = (await filled()).s;
  assert.equal((await viaAdmin.admin('POST', '/sites/harbour-lane/leads/seen', { ids: [ID(1), ID(2)] })).status, 200);
  assert.equal((await viaAdmin.admin('POST', '/sites/quiet-workshop/leads/seen', { ids: [ID(5)] })).status, 200);
  const job = (site, named, s) => markSeen(site, named, seconds(s));
  for (let cut = 0; cut <= 3; cut += 1) {
    const { s } = await closed();
    // A lead of another site, named under this one, is not touched.
    assert.equal(await runJob(s, stillUnannounced('harbour-lane', ids)), 1);
    await runJob(s, job('harbour-lane', [ID(1), ID(2), ID(5)], s), { upTo: cut });
    await runJob(s, job('harbour-lane', [ID(1), ID(2), ID(5)], s));
    await runJob(s, job('quiet-workshop', [ID(5)], s));
    assert.equal(await runJob(s, stillUnannounced('harbour-lane', ids)), 0);
    assert.equal(await runJob(s, stillUnannounced('quiet-workshop', [ID(5), ID(6)])), 1);
    assert.deepEqual(contents(s), contents(viaAdmin), `cut after ${cut}`);
  }
  const { s } = await closed();
  assert.throws(() => markSeen('harbour-lane', [], seconds(s)), /at most 500/);
  assert.throws(() => openNotices('harbour-lane', ['not-an-id']), /at most 500/);
  assert.throws(() => markSeen('harbour-lane', ['1; DROP TABLE leads'], seconds(s)), /at most 500/);
  assert.throws(() => markSeen('harbour-lane', Array.from({ length: 501 }, (_, i) => ID(i)), seconds(s)), /at most 500/);
});

test('a notice being sent while leads are marked as seen, and one that comes back to wait between two statements, does not go out afterwards', async () => {
  const lead1 = (s) => s.db.peek(`SELECT status FROM deliveries WHERE site_id = 'harbour-lane' AND lead_id = '${ID(1)}' AND kind = 'notice'`).map((row) => row.status);
  const sending = (s) => s.db.peek(`UPDATE deliveries SET status = 'sending', claimed_at = ${seconds(s)} WHERE site_id = 'harbour-lane' AND lead_id = '${ID(1)}' AND kind = 'notice'`);
  // Being sent as the job runs: it is set aside, as the store's own one step sets it aside.
  {
    const { s } = await closed();
    sending(s);
    await runJob(s, markSeen('harbour-lane', [ID(1)], seconds(s)));
    assert.deepEqual(lead1(s), ['skipped']);
    assert.equal(await runJob(s, openNotices('harbour-lane', [ID(1)])), 0);
  }
  // Being sent when the first statement runs, and back to wait (its send failed for a
  // while) before the second: the store's three statements alone would leave it waiting,
  // to go out later for a lead marked as seen. The first two, run again, take it.
  for (const all of [false, true]) {
    const { s } = await closed();
    sending(s);
    const job = markSeen('harbour-lane', [ID(1)], seconds(s));
    await runOn(s, job.statements[0]);
    s.db.peek(`UPDATE deliveries SET status = 'waiting', claimed_at = NULL WHERE site_id = 'harbour-lane' AND lead_id = '${ID(1)}' AND kind = 'notice'`);
    for (const statement of job.statements.slice(1, all ? 5 : 3)) await runOn(s, statement);
    assert.equal(await runJob(s, stillUnannounced('harbour-lane', [ID(1)])), 0);
    assert.equal(await runJob(s, openNotices('harbour-lane', [ID(1)])), all ? 0 : 1);
    assert.deepEqual(lead1(s), all ? [] : ['waiting']);
  }
});

test('putting given-up notices back in line, for one site or for all, ends where the admin interface ends, and the next timed run sends them', async () => {
  for (const only of [null, 'harbour-lane', 'northfield']) {
    const viaAdmin = (await filled()).s;
    assert.equal((await viaAdmin.admin('POST', `/retry-failed${only ? `?site=${only}` : ''}`)).status, 200);
    const { s } = await closed();
    assert.equal(await runJob(s, failedCount(only)), only === 'northfield' ? 0 : 1);
    await runJob(s, retryFailed(seconds(s), only));
    await runJob(s, retryFailed(seconds(s), only));
    assert.equal(await runJob(s, failedCount(only)), 0);
    assert.deepEqual(contents(s), contents(viaAdmin), `site ${only}`);
    if (only !== 'northfield') {
      const before = s.mailer.sent.length;
      await s.tick();
      assert.equal(s.mailer.sent.length, before + 1);
      assert.equal((await runJob(s, overview(seconds(s)))).unannounced.sites.some((x) => x.id === 'harbour-lane'), false);
    }
  }
});

test("erasing a person's leads at one site ends where the admin interface ends, cut off or not, and leaves the other sites alone", async () => {
  const viaAdmin = (await filled()).s;
  const answer = await viaAdmin.admin('POST', '/sites/harbour-lane/leads/erase', { email: ' Ines.Varga@visitor.example ' });
  assert.equal(answer.data.deleted, 2);
  for (let cut = 0; cut <= 2; cut += 1) {
    const { s } = await closed();
    assert.equal(await runJob(s, leadsOf('harbour-lane', 'ines.varga@visitor.example')), 2);
    const job = erase('harbour-lane', ' Ines.Varga@visitor.example ');
    assert.equal(job.address, 'ines.varga@visitor.example');
    await runJob(s, job, { upTo: cut });
    await runJob(s, job);
    assert.equal(await runJob(s, leadsOf('harbour-lane', 'ines.varga@visitor.example')), 0);
    assert.equal(await runJob(s, leadsOf('northfield', 'ines.varga@visitor.example')), 1);
    assert.deepEqual(contents(s), contents(viaAdmin), `cut after ${cut}`);
  }
  assert.throws(() => erase('harbour-lane', 'not an address'), /Name the address/);
});

test('deleting a site ends where the admin interface ends; cut off after any statement, no lead can be added and running it again finishes it', async () => {
  const viaAdmin = (await filled()).s;
  assert.equal((await viaAdmin.admin('DELETE', '/sites/harbour-lane?confirm=harbour-lane')).status, 200);
  for (let cut = 0; cut <= 5; cut += 1) {
    const { s, sites } = await closed();
    assert.deepEqual(await runJob(s, holdings('harbour-lane')), { site: 1, tokens: 2, leads: 3, deliveries: 3, sends: 3 });
    await runJob(s, deleteSite('harbour-lane'), { upTo: cut });
    if (cut >= 1) {
      // From the first statement on, the site's tokens open nothing, and no lead is kept.
      const refused = await s.call(sites['harbour-lane'].write, 'POST', '/v1/leads', lead({ id: ID(90), message: 'After the cut, made up.' }));
      assert.equal(refused.status, 401);
      assert.equal((await s.call(sites['harbour-lane'].manage, 'GET', '/v1/leads')).status, 401);
    }
    if (cut >= 1 && cut < 5) {
      // What a cut leaves shows, so that the command can say to run it again.
      const left = await runJob(s, holdings('harbour-lane'));
      assert.ok(Object.values(left).some((n) => n > 0));
      // A timed run sends nothing for a site that is going, even for notices due right now
      // (before the cut after two, what was to go out is still there): it reads no row of a
      // site that is not there, and leaves them for the run that finishes the deletion.
      // A site of the same id is not added while leads, notices or tokens of the old one are
      // left: they would become the new site's. Counts of sends alone (cut after four) are
      // no one's leads, and go with time.
      const { sql, params } = addSite('harbour-lane', joinery, seconds(s));
      assert.equal((await runOn(s, { sql, params })).length, cut < 4 ? 0 : 1, `add after a cut after ${cut}`);
      if (cut === 4) s.db.peek("DELETE FROM sites WHERE id = 'harbour-lane'");
      if (cut === 2) s.db.peek("UPDATE deliveries SET status = 'waiting', next_try_at = 0 WHERE site_id = 'harbour-lane'");
      const due = s.db.peek("SELECT count(*) AS n FROM deliveries WHERE site_id = 'harbour-lane' AND status = 'waiting'")[0].n;
      if (cut === 2) assert.equal(due, 3);
      const before = s.mailer.sent.length;
      await s.tick();
      assert.equal(s.mailer.sent.length, before);
      assert.equal(s.db.peek("SELECT count(*) AS n FROM deliveries WHERE site_id = 'harbour-lane' AND status = 'waiting'")[0].n, due);
    }
    await runJob(s, deleteSite('harbour-lane'));
    assert.deepEqual(await runJob(s, holdings('harbour-lane')), { site: 0, tokens: 0, leads: 0, deliveries: 0, sends: 0 });
    if (cut < 1 || cut === 5) assert.deepEqual(contents(s), contents(viaAdmin), `cut after ${cut}`);
    // The other sites keep everything they had, and still take enquiries.
    assert.equal((await s.call(sites.northfield.write, 'POST', '/v1/leads', lead({ id: ID(91), message: 'Still open, made up.' }))).status, 201);
    assert.deepEqual(await runJob(s, holdings('northfield')), { site: 1, tokens: 2, leads: 2, deliveries: 2, sends: 2 });
  }
});

test('a manage token made by its statement is the one the admin interface makes, and opens that one site only', async () => {
  const { s } = await filled();
  const at = seconds(s);
  const made = await newToken('northfield', 'manage', 'client <portal> made-up', at);
  assert.match(made.token, /^ls_m_[A-Za-z0-9_-]{43}$/);
  assert.equal(`${made.sql}\n${made.params.join('\n')}`.includes(made.token), false);
  assert.deepEqual(await runOn(s, { sql: made.sql, params: made.params }), [{ id: made.id }]);
  const viaAdmin = (await s.admin('POST', '/sites/northfield/tokens', { scope: 'manage', label: 'client <portal> made-up' })).data;
  const row = (id) => s.db.peek('SELECT site_id, scope, label, created_at, revoked_at FROM tokens WHERE substr(hash, 1, 12) = ?1', id)[0];
  assert.deepEqual(row(made.id), row(viaAdmin.id));
  assert.equal((await s.call(made.token, 'GET', '/v1/leads')).data.leads.length, 1);
  assert.equal((await s.call(made.token, 'POST', '/v1/leads', lead())).status, 403);
  assert.equal((await s.call(made.token, 'GET', '/v1/admin/sites')).status, 403);
  assert.ok((await runOn(s, listTokens('northfield'))).some((t) => t.id === made.id && t.scope === 'manage'));
  await assert.rejects(() => newToken('northfield', 'admin', 'x', at), /"write" or "manage"/);
});

test("every job's statements bind the site, and a value that is not one is refused before any statement", async () => {
  const at = 1_800_000_000;
  const jobs = [siteSettings('harbour-lane'), leads('harbour-lane', { before: '1800000000.x' }), unannouncedLeads('harbour-lane', at), markSeen('harbour-lane', [ID(1)], at), stillUnannounced('harbour-lane', [ID(1)]), openNotices('harbour-lane', [ID(1)]), retryFailed(at, 'harbour-lane'), failedCount('harbour-lane'), erase('harbour-lane', 'a@b.example'), leadsOf('harbour-lane', 'a@b.example'), deleteSite('harbour-lane'), holdings('harbour-lane')];
  for (const job of jobs) for (const statement of job.statements) assert.equal(statement.params[0] === 'harbour-lane' || statement.params.includes('harbour-lane'), true, statement.sql);
  for (const bad of ['../sites', 'Harbour Lane', "x' OR 1=1 --", '']) {
    for (const make of [siteSettings, leads, deleteSite, holdings, failedCount, (id) => unannouncedLeads(id, at), (id) => retryFailed(at, id), (id) => erase(id, 'a@b.example')]) {
      assert.throws(() => make(bad), /is not a site id/, bad);
    }
  }
  assert.throws(() => overview(1.5), /whole seconds/);
});
