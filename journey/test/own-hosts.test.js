// Two invented clients on one Cloudflare account. Client A's old site sends its visitors on to
// client B's domain (an agency's old site that redirects to the agency, say, when the agency is a
// client too). B's site is in review, not live, so B's domain is attached to nothing yet: the
// moment at which A's go-live could take it. A goes live on its own host alone; A's old site's
// hosts wait for a person; B's hosts stay unattached even when someone at A, or our own team,
// confirms them for A; and B, going live, gets its own hosts. Site control and the go-live
// module are real; Cloudflare is the fake. Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { startServer } from '../../mcp-server/src/server.js';
import { GoLivePublisher } from '../../mcp-server/src/golive.js';
import { buildOnlyCheck } from '../../mcp-server/src/build.js';
import { memoryMailer } from '../../mcp-server/src/mail.js';
import { seedSite, goLive } from '../../mcp-server/src/admin.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { crawlSite } from '../../old-site/src/crawl.js';
import { createConductor, siteControlIds } from '../src/conductor.js';
import { factId, hostFact, hostsToConfirm, hostsPlan, HOST_FACT_PREFIX } from '../src/hosts.js';
import { waitingFacts } from '../../core/foundation/unconfirmed.js';
import { checkFacts } from '../../review/src/facts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const SAMPLE = path.join(root, 'sites', 'sample');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `journey-${name}-`));
const schemaOf = (folder) => fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');

const A_OWN = ['www.client-a-test.example', 'client-a-test.example'];
const A_OLD = ['client-a-old.example', 'www.client-a-old.example'];
const B_OWN = ['www.client-b-test.example', 'client-b-test.example'];
const sorted = (xs) => [...xs].sort();

// A's old site, as the network answers it: both its names send every visitor on to B's domain.
const PAGE = '<!doctype html><html><head><title>Client A</title></head><body><h1>Our work</h1><p>Hello.</p></body></html>';
function network(url) {
  const u = new URL(url);
  if (A_OLD.includes(u.hostname)) return Promise.resolve({ status: 301, location: 'https://www.client-b-test.example/', type: '', ms: 0 });
  if (u.hostname === 'www.client-b-test.example' && u.pathname === '/') return Promise.resolve({ status: 200, type: 'text/html', headers: {}, body: PAGE, ms: 0 });
  return Promise.resolve({ status: 404, type: 'text/html', headers: {}, body: '', ms: 0 });
}

async function world(t) {
  const cfAccount = crypto.randomBytes(16).toString('hex');
  const cfKey = madeUpKey();
  const cloudflare = await startFakeCloudflare({ apiToken: cfKey, accountId: cfAccount });
  const siteControl = await startServer({
    dataDir: tmp('site-control'), check: buildOnlyCheck, mailer: memoryMailer(),
    publisher: ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: cfAccount, subdomain: cloudflare.subdomain, apiBase: cloudflare.apiBase, env: { CLOUDFLARE_API_TOKEN: cfKey }, fetch: localOnlyFetch, sleep: noWait }),
  });
  t.after(async () => { await siteControl.close(); await cloudflare.close(); });
  // Both clients' sites in site control: A's live, B's seeded (B goes live later in the test).
  // Under the ids the conductor derives from sign-up's.
  const stores = {};
  for (const [client, signupSite, signupAccount] of [['client-a', 'site_a', 'acct_a_signup'], ['client-b', 'site_b', 'acct_b_signup']]) {
    const ids = siteControlIds(signupSite, signupAccount);
    stores[client] = await seedSite(siteControl, { id: ids.site, account: ids.account, accountName: client, email: `${client}@example.test`, from: SAMPLE, name: client });
    stores[client].ids = ids;
  }
  await goLive({ store: stores['client-a'], publisher: siteControl.publisher, check: buildOnlyCheck });
  const signupDb = d1Standin();
  await signupDb.exec(schemaOf(path.join(root, 'signup', 'migrations')));
  const dataDir = tmp('own-hosts');
  fs.mkdirSync(path.join(dataDir, 'clients'), { recursive: true });
  const outcomes = new Map(); // manage token -> the round's outcome, once decided
  const reviewFetch = async (request) => {
    const token = String(request.headers.get('authorization') || '').replace(/^Bearer /, '');
    const out = outcomes.get(token);
    return out ? Response.json(out) : Response.json({ error: 'not_decided' }, { status: 404 });
  };
  const logs = [];
  const conductor = createConductor({
    dataDir,
    signup: { env: { DB: signupDb } },
    brief: { store: null, address: 'https://brief.example/mcp', today: () => '2026-12-07' },
    review: { fetch: reviewFetch, adminToken: 'unused', address: 'https://review.example' },
    siteControl: { server: siteControl, check: buildOnlyCheck },
    words: async () => null,
    log: (l) => logs.push(l),
  });
  const write = (rec) => fs.writeFileSync(path.join(dataDir, 'clients', `${rec.site}.json`), `${JSON.stringify(rec, null, 2)}\n`);
  const workerOf = async (client) => (await siteControl.publisher.hostingOf(stores[client].ids.site)).worker;
  const controlOf = (client) => ({ site: stores[client].ids.site, account: stores[client].ids.account });
  return { cloudflare, siteControl, stores, conductor, write, outcomes, workerOf, controlOf, logs, dataDir };
}

test('client A\'s old site redirects to client B\'s domain: A goes live on its own host, and B\'s hosts stay unattached until B goes live', { timeout: 10 * 60 * 1000 }, async (t) => {
  const w = await world(t);
  const crawl = await crawlSite({ start: 'https://client-a-old.example/', delayMs: 0, fetcher: network });

  // A as the conductor keeps it once live: its own origin, and the old site as read.
  w.write({
    site: 'site_a', account: 'acct_a_signup', email: 'a@example.test', state: 'live', rounds: [], history: [],
    origin: `https://${A_OWN[0]}`,
    old_site: { address: 'https://client-a-old.example/', read: true, origin: crawl.site.origin, hosts: crawl.site.hosts, moved_hosts: crawl.site.movedHosts },
    site_control: w.controlOf('client-a'), fee: { result: 'fee_started', settled: true },
  });
  // B: in review, with its own origin from the studio's words; nothing of B is live.
  w.write({
    site: 'site_b', account: 'acct_b_signup', email: 'b@example.test', state: 'review', history: [],
    origin: `https://${B_OWN[0]}`, rounds: [{ n: 1, manage: 'manage-b-1', versions: ['d1'] }],
  });

  await w.conductor.tick();
  let a = w.conductor.record('site_a');
  const workerA = await w.workerOf('client-a');
  assert.deepEqual(sorted(a.hosts.attached), sorted(A_OWN), `A's record: ${JSON.stringify(a.hosts)}`);
  assert.deepEqual(sorted(w.cloudflare.hostsOf(workerA)), sorted(A_OWN), 'A\'s Worker answers on A\'s own host and its twin, and on nothing else');
  for (const h of B_OWN) assert.equal((await w.cloudflare.siteFetch(`https://${h}/`)).status, 404, `${h} is attached to nothing`);
  // The old site's hosts wait for a person: A's own old names, and B's, which A's old site led to.
  assert.deepEqual(sorted(a.hosts.waiting), sorted([...A_OLD, ...B_OWN]));

  // Someone at A, or our own team, confirms B's domain for A by mistake: it is still not routed,
  // since our records give it to B. A's own old name, confirmed, is.
  w.conductor.confirmHosts('site_a', ['client-b-test.example', 'www.client-a-old.example'], { by: 'a person of the team' });
  await w.conductor.tick();
  a = w.conductor.record('site_a');
  assert.deepEqual(sorted(a.hosts.attached), sorted([...A_OWN, ...A_OLD]));
  assert.deepEqual(sorted(a.hosts.held.map((x) => x.host)), sorted(B_OWN));
  assert.ok(a.hosts.held.every((x) => x.site === 'site_b'), JSON.stringify(a.hosts.held));
  assert.deepEqual(sorted(w.cloudflare.hostsOf(workerA)), sorted([...A_OWN, ...A_OLD]));
  assert.ok(w.logs.some((l) => /held/.test(l.journey) && l.site === 'site_a'));

  // B goes live, and its own hosts are B's.
  await goLive({ store: w.stores['client-b'], publisher: w.siteControl.publisher, check: buildOnlyCheck });
  const b = w.conductor.record('site_b');
  w.write({ ...b, state: 'live', site_control: w.controlOf('client-b'), fee: { result: 'fee_started', settled: true } });
  await w.conductor.tick();
  assert.deepEqual(sorted(w.conductor.record('site_b').hosts.attached), sorted(B_OWN), JSON.stringify(w.conductor.record('site_b').hosts));
  const workerB = await w.workerOf('client-b');
  assert.deepEqual(sorted(w.cloudflare.hostsOf(workerB)), sorted(B_OWN));
  assert.deepEqual(sorted(w.cloudflare.hostsOf(workerA)), sorted([...A_OWN, ...A_OLD]), 'A\'s Worker is as it was');
});

test('the decision-maker answers each old host on the review screen: a confirmed one is routed, a dropped one is not, and another client\'s is held whatever they answer', { timeout: 10 * 60 * 1000 }, async (t) => {
  const w = await world(t);
  const crawl = await crawlSite({ start: 'https://client-a-old.example/', delayMs: 0, fetcher: network });
  const rec = { site: 'site_a', origin: `https://${A_OWN[0]}`, old_site: { read: true, hosts: crawl.site.hosts, moved_hosts: crawl.site.movedHosts } };
  const asked = hostsToConfirm(rec);
  assert.deepEqual(asked.map((q) => q.host).sort(), ['client-a-old.example', 'client-b-test.example']);

  // A's site folder at approval: the brief approved, so the outcome is found already in.
  const siteDir = tmp('site-a');
  fs.writeFileSync(path.join(siteDir, 'brief.json'), JSON.stringify({ approval: { state: 'approved', approved_version: 'd1' } }));
  w.write({
    site: 'site_a', account: 'acct_a_signup', email: 'a@example.test', state: 'review', history: [], site_dir: siteDir,
    origin: rec.origin, old_site: { address: 'https://client-a-old.example/', ...rec.old_site, origin: crawl.site.origin },
    rounds: [{ n: 1, manage: 'manage-a-1', versions: ['d1'] }], site_control: w.controlOf('client-a'),
  });
  w.write({ site: 'site_b', account: 'acct_b_signup', email: 'b@example.test', state: 'review', history: [], origin: `https://${B_OWN[0]}`, rounds: [{ n: 1, manage: 'manage-b-1', versions: ['d1'] }] });
  const at = '2026-12-07T09:00:00.000Z';
  w.outcomes.set('manage-a-1', {
    round: 1, decision: { kind: 'approved', version: 'd1', by: 'Decider', at },
    facts: [
      { id: `settings:${factId('client-a-old.example')}`, from: 'settings', kind: 'fact', answer: 'drop', was: 'x', by: 'Decider', at },
      { id: `settings:${factId('client-b-test.example')}`, from: 'settings', kind: 'fact', answer: 'confirm', was: 'x', by: 'Decider', at },
    ],
  });
  await w.conductor.tick();
  const a = w.conductor.record('site_a');
  assert.equal(a.state, 'live', JSON.stringify(a.problem));
  assert.deepEqual(a.host_answers.map((x) => [x.host, x.answer]).sort(), [['client-a-old.example', 'drop'], ['client-b-test.example', 'confirm']]);
  assert.deepEqual(sorted(a.hosts.attached), sorted(A_OWN), 'the dropped old host is not routed, and B\'s is held');
  assert.deepEqual(sorted(a.hosts.held.map((x) => x.host)), sorted(B_OWN));
  assert.deepEqual(sorted(w.cloudflare.hostsOf(await w.workerOf('client-a'))), sorted(A_OWN));
  assert.deepEqual(hostsPlan(a, w.conductor.records()).waiting, [], 'nothing waits once each host is answered');
});

test('a question about an old host is a fact the build and the review screen take: it marks no page, and is answered confirm or drop', () => {
  const q = { id: factId('client-a-old.example'), host: 'client-a-old.example' };
  assert.ok(q.id.startsWith(HOST_FACT_PREFIX) && /^[a-z0-9][a-z0-9-]*$/.test(q.id) && q.id.length <= 64, q.id);
  assert.equal(factId('client-a-old.example'), q.id, 'the same host is the same question in every round');
  assert.notEqual(factId('client-a-old.example'), factId('client-a-old-example'));
  const entry = hostFact(q, 'https://client-a-old.example/');
  const waiting = waitingFacts({ proof: [] }, { unconfirmed: [entry] });
  assert.deepEqual(waiting.problems, []);
  assert.equal(waiting.facts.length, 1);
  assert.equal(waiting.facts[0].origin, 'settings');
  assert.deepEqual(checkFacts([{ id: `settings:${q.id}`, from: 'settings', kind: 'fact', says: entry.words.join(' · '), may: ['confirm', 'drop'], source: entry.source }]), []);
  // The site's own host, and its twin, are never asked: they are routed at go-live.
  assert.deepEqual(hostsToConfirm({ origin: 'https://www.client-a-old.example', old_site: { read: true, hosts: A_OLD, moved_hosts: [] } }), []);
});
