// The command "store-admin": the lead store's other admin jobs on Cloudflare,
// where the store's admin interface has no address and answers nobody
// (lead-store-jobs.js; the store's read-me, "The boundary").
//
// The store here is the lead store's own code and its own tables, on its
// database stand-in, with its admin interface closed (ADMIN_TOKEN_SHA256
// unset) once its sites and enquiries are in. The fake Cloudflare holds that
// database for the call that runs a statement on it, and the store's Worker,
// whose live version reads it as "DB". Everything is on this machine, and
// every name, address and value is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setUp, localOnlyFetch, noWait } from './helpers.js';
import { STORE, WITH_STORE } from './with-store.js';
import { cutWhere, holds, AT_STORE } from './with-store-token.js';
import { DATABASE_BINDING, ADMIN_TOKEN_VARIABLE, createLeadStoreDatabase, createCloudflareClient, createFetchTransport, LeadStoreError } from '../src/index.js';
import { run as commandLine } from '../src/cli.js';

let outside = null;
let whyNot = null;
try {
  const helpers = await import('../../lead-store/test/helpers.js');
  outside = helpers;
} catch (error) {
  whyNot = error;
}
const need = () => assert.ok(outside, `These tests need the lead store's own code beside the publisher (lead-store/ in this repository). It could not be loaded (${whyNot?.message}).`);

const pathOf = (input) => new URL(String(input)).pathname;
const bodyOf = (init) => (init?.body === undefined ? '' : Buffer.from(init.body).toString('utf8'));
const isQuery = (input, init) => (init?.method ?? 'GET').toUpperCase() === 'POST' && /\/d1\/database\/[^/]+\/query$/.test(pathOf(input));
const isStatement = (start) => (input, init) => isQuery(input, init) && JSON.parse(bodyOf(init)).sql.trim().startsWith(start);

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const joinery = () => outside.joinery;
const QUIET = { name: 'Quiet Workshop', origin: 'https://www.quietworkshop.example', notify_to: [] };

async function setUpStore(t) {
  need();
  const made = await setUp(t);
  const kept = await outside.makeStore();
  const sites = {};
  for (const [id, settings] of [['harbour-lane', joinery()], ['northfield', outside.dental], ['quiet-workshop', QUIET]]) sites[id] = await kept.addSite(id, settings);
  const send = async (site, n, over = {}) => {
    const answer = await kept.call(sites[site].write, 'POST', '/v1/leads', outside.lead({ id: ID(n), message: `Enquiry number ${n}, made up.`, sender: `sender-${n}`, ...over }));
    assert.equal(answer.status, 201, answer.text);
  };
  kept.mailer.failNext(1, { temporary: false, message: 'the stand-in refused it' });
  await send('harbour-lane', 1, { email: 'ines.varga@visitor.example', name: 'Ines Varga' });
  await send('harbour-lane', 2);
  await send('harbour-lane', 3, { email: 'ines.varga@visitor.example', name: 'Ines Varga' });
  await send('northfield', 4, { email: 'ines.varga@visitor.example', name: 'Ines Varga' });
  await send('quiet-workshop', 5, { name: 'Tomas Reyes', email: 'tomas.reyes@visitor.example' });
  await send('quiet-workshop', 6);
  kept.forward(2 * 3600);
  // From here on, as on Cloudflare: no admin at all.
  kept.env.ADMIN_TOKEN_SHA256 = undefined;
  assert.equal((await kept.call(outside.ADMIN, 'GET', '/v1/admin/health')).status, 401);

  const databaseId = randomBytes(16).toString('hex');
  made.fake.addDatabase(databaseId, kept.db);
  made.fake.addWorker(STORE, { handler: (request) => kept.store.fetch(request, kept.env, { waitUntil() {} }) });
  made.fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: DATABASE_BINDING, database_id: databaseId }] });

  const wire = [];
  const printed = [];
  // An admin token left in the environment is neither read nor sent.
  const leftOver = `made-up-admin-token-${randomBytes(18).toString('base64url')}`;
  const cli = async (args, { fetch = localOnlyFetch, input } = {}) => {
    const out = [];
    const err = [];
    const watched = async (input, init = {}) => {
      const entry = { method: (init.method ?? 'GET').toUpperCase(), url: String(input), headers: JSON.stringify(init.headers ?? {}), body: bodyOf(init) };
      wire.push(entry);
      return fetch(input, init);
    };
    const code = await commandLine(['store-admin', ...args, '--settings', WITH_STORE, '--api-base', made.fake.apiBase], {
      env: { CLOUDFLARE_API_TOKEN: made.key, [ADMIN_TOKEN_VARIABLE]: leftOver },
      fetch: watched,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      ...(input === undefined ? {} : { input: async () => input }),
    });
    printed.push(out.join('\n'), err.join('\n'));
    return { code, out: out.join('\n'), err: err.join('\n'), json: code === 0 ? JSON.parse(out.join('\n')) : null };
  };
  // Every call went to Cloudflare (the fake) and nowhere else; the key is in
  // one header and nothing else; no admin token went anywhere.
  const searched = () => {
    for (const entry of wire) {
      assert.equal(new URL(entry.url).origin, new URL(made.fake.apiBase).origin);
      assert.equal(holds(`${entry.url}\n${entry.body}`, made.key), false);
      assert.equal(holds(`${entry.url}\n${entry.headers}\n${entry.body}`, leftOver), false);
    }
    for (const text of printed) {
      assert.equal(holds(text, made.key), false);
      assert.equal(holds(text, leftOver), false);
    }
    // The store's admin interface was never called: only statements and the
    // reads that find the database.
    assert.equal(wire.some((entry) => entry.url.includes('/v1/admin')), false);
  };
  return { ...made, kept, sites, cli, wire, searched, databaseId };
}

test('the overview, then the leads nobody was told of, then marked as seen: the daily round with the admin interface closed', async (t) => {
  const ctx = await setUpStore(t);
  const first = await ctx.cli(['overview']);
  assert.equal(first.code, 0, first.err);
  assert.equal(first.json.sites, 3);
  assert.equal(first.json.leads, 6);
  assert.equal(first.json.unannounced.total, 3);
  assert.deepEqual(first.json.unannounced.sites.map((s) => [s.id, s.count]), [['harbour-lane', 1], ['quiet-workshop', 2]]);
  assert.deepEqual(first.json.site_list.map((s) => s.id), ['harbour-lane', 'northfield', 'quiet-workshop']);
  for (const word of ['visitor.example', 'Enquiry number', 'Varga', 'Reyes']) assert.equal(first.out.includes(word), false, word);

  const quiet = await ctx.cli(['unannounced', 'quiet-workshop']);
  assert.equal(quiet.code, 0, quiet.err);
  assert.deepEqual(quiet.json.leads.map((l) => [l.id, l.why]), [[ID(5), 'no_address'], [ID(6), 'no_address']]);
  assert.equal(quiet.json.leads[0].name, 'Tomas Reyes');
  assert.equal((await ctx.cli(['unannounced', 'quiet-workshop', '--limit', '1'])).json.leads.length, 1);

  // Every lead of a site, a page at a time, newest first.
  const page = await ctx.cli(['leads', 'harbour-lane', '--limit', '2']);
  assert.equal(page.code, 0, page.err);
  assert.equal(page.json.leads.length, 2);
  const rest = await ctx.cli(['leads', 'harbour-lane', '--limit', '2', '--before', page.json.next]);
  assert.deepEqual([...page.json.leads, ...rest.json.leads].map((l) => l.id).sort(), [ID(1), ID(2), ID(3)]);
  assert.equal(rest.json.next, null);

  const seen = await ctx.cli(['seen', 'quiet-workshop', ID(5), ID(6), ID(1)]);
  assert.equal(seen.code, 0, seen.err);
  assert.deepEqual(seen.json, { site: 'quiet-workshop', marked: 2 });
  // The lead of another site, named under this one, is untouched.
  const after = await ctx.cli(['overview']);
  assert.deepEqual(after.json.unannounced.sites.map((s) => [s.id, s.count]), [['harbour-lane', 1]]);
  // Run again, it marks nothing more and says so.
  assert.deepEqual((await ctx.cli(['seen', 'quiet-workshop', ID(5)])).json, { site: 'quiet-workshop', marked: 0 });
  ctx.searched();
});

test('given-up notices back in line, and the next timed run of the store sends them', async (t) => {
  const ctx = await setUpStore(t);
  const one = await ctx.cli(['retry-failed', '--site', 'northfield']);
  assert.deepEqual(one.json, { site: 'northfield', requeued: 0, failed_now: 0 });
  const all = await ctx.cli(['retry-failed']);
  assert.equal(all.code, 0, all.err);
  assert.deepEqual(all.json, { requeued: 1, failed_now: 0 });
  // The command writes the time of this machine's clock, and the store's
  // timer reads its own; here the store's clock is a test's, so it is set
  // to now.
  ctx.kept.time.ms = Date.now() + 60_000;
  const before = ctx.kept.mailer.sent.length;
  await ctx.kept.tick();
  assert.equal(ctx.kept.mailer.sent.length, before + 1);
  assert.equal((await ctx.cli(['overview'])).json.unannounced.total, 2);
  ctx.searched();
});

test("a site's settings and tokens; a token withdrawn stops working at the store", async (t) => {
  const ctx = await setUpStore(t);
  const site = await ctx.cli(['site', 'harbour-lane']);
  assert.equal(site.code, 0, site.err);
  assert.equal(site.json.site.id, 'harbour-lane');
  assert.deepEqual(site.json.site.notify_to, joinery().notify_to);
  const none = await ctx.cli(['site', 'no-such-site']);
  assert.equal(none.code, 1);
  assert.match(none.err, /has no site "no-such-site"/);

  const tokens = (await ctx.cli(['tokens', 'northfield'])).json.tokens;
  // Made in the same second, they are listed by id, which is random: compared by scope.
  assert.deepEqual(tokens.map((x) => [x.scope, x.label, x.revoked_at]).sort(), [['manage', 'client', null], ['write', 'form function', null]]);
  const write = tokens.find((x) => x.scope === 'write');
  const gone = await ctx.cli(['withdraw-token', 'northfield', write.id]);
  assert.deepEqual(gone.json, { site: 'northfield', withdrawn: write.id });
  assert.equal((await ctx.kept.call(ctx.sites.northfield.write, 'POST', '/v1/leads', outside.lead({ id: ID(80) }))).status, 401);
  const again = await ctx.cli(['withdraw-token', 'northfield', write.id]);
  assert.equal(again.code, 1);
  assert.match(again.err, /no token .* in use/);
  // A token of another site is not withdrawn under this one.
  const other = (await ctx.cli(['tokens', 'harbour-lane'])).json.tokens[0];
  assert.equal((await ctx.cli(['withdraw-token', 'northfield', other.id])).code, 1);
  assert.equal((await ctx.kept.call(ctx.sites['harbour-lane'].write, 'POST', '/v1/leads', outside.lead({ id: ID(81) }))).status, 201);
  ctx.searched();
});

test("erasing a person's leads at one site, and only there", async (t) => {
  const ctx = await setUpStore(t);
  const gone = await ctx.cli(['erase', 'harbour-lane', '--email', 'Ines.Varga@visitor.example']);
  assert.equal(gone.code, 0, gone.err);
  assert.deepEqual(gone.json, { site: 'harbour-lane', deleted: 2 });
  assert.deepEqual(ctx.kept.db.peek("SELECT site_id FROM leads WHERE email = 'ines.varga@visitor.example'"), [{ site_id: 'northfield' }]);
  assert.equal(ctx.kept.db.peek("SELECT count(*) AS n FROM deliveries WHERE site_id = 'harbour-lane'")[0].n, 1);
  assert.deepEqual((await ctx.cli(['erase', 'harbour-lane', '--email', 'ines.varga@visitor.example'])).json, { site: 'harbour-lane', deleted: 0 });
  // Typed after the command, the address stays out of the shell's history.
  assert.deepEqual((await ctx.cli(['erase', 'northfield', '--email', '-'], { input: 'ines.varga@visitor.example\n' })).json, { site: 'northfield', deleted: 1 });
  const bad = await ctx.cli(['erase', 'harbour-lane', '--email', 'not an address']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Name the address .* nothing was sent/);
  ctx.searched();
});

test('deleting a site asks for its id twice, takes everything of it, and when cut off on the way says so, opens nothing of it, and is finished by running it again', async (t) => {
  const ctx = await setUpStore(t);
  const count = (table, column = 'site_id') => ctx.kept.db.peek(`SELECT count(*) AS n FROM ${table} WHERE ${column} = 'harbour-lane'`)[0].n;
  for (const args of [['delete-site', 'harbour-lane'], ['delete-site', 'harbour-lane', '--confirm', 'northfield']]) {
    const refused = await ctx.cli(args);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /Say --confirm harbour-lane to go on\. Nothing was sent\./);
  }
  assert.equal(ctx.wire.length, 0, 'nothing was sent before the confirmation');
  assert.equal(count('sites', 'id'), 1);

  // The connection goes as the statement that deletes what was to go out is sent.
  const cut = cutWhere(isStatement('DELETE FROM deliveries'), 'before');
  const stopped = await ctx.cli(['delete-site', 'harbour-lane', '--confirm', 'harbour-lane'], { fetch: cut.fetch });
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /stopped after 2 of its 5 statements\. Each may be run again: the same command, run again, finishes it\./);
  // What it left: no tokens, no settings, and so nothing of the site is open,
  // and no lead can be kept for it.
  assert.equal(count('tokens'), 0);
  assert.equal(count('sites', 'id'), 0);
  assert.equal(count('leads'), 3);
  assert.equal((await ctx.kept.call(ctx.sites['harbour-lane'].write, 'POST', '/v1/leads', outside.lead({ id: ID(70) }))).status, 401);
  assert.equal((await ctx.kept.call(ctx.sites['harbour-lane'].manage, 'GET', '/v1/leads')).status, 401);
  // The timer sends nothing for what is left: the notices still waiting there
  // are read by nothing, as their site is gone.
  ctx.kept.db.peek("UPDATE deliveries SET status = 'waiting', next_try_at = 0 WHERE site_id = 'harbour-lane' AND kind = 'notice'");
  const waiting = count('deliveries');
  assert.ok(ctx.kept.db.peek("SELECT count(*) AS n FROM deliveries WHERE site_id = 'harbour-lane' AND status = 'waiting'")[0].n > 0);
  const mailed = ctx.kept.mailer.sent.length;
  ctx.kept.forward(600);
  await ctx.kept.tick();
  assert.equal(ctx.kept.mailer.sent.length, mailed);
  assert.equal(count('deliveries'), waiting);
  // The overview names the site among the leftovers.
  assert.deepEqual((await ctx.cli(['overview'])).json.leftovers, ['harbour-lane']);
  // And the go-live step will not add a site of that id while they are there:
  // its leads would become the new site's.
  const client = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: ctx.fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: ctx.key }, fetch: localOnlyFetch, sleep: noWait }) });
  const goLive = createLeadStoreDatabase({ client, accountId: ctx.settings.accountId, storeWorker: STORE });
  await assert.rejects(goLive.putSite('harbour-lane', AT_STORE), (error) => error instanceof LeadStoreError && error.status === 409 && /Finish the deletion first/.test(error.message));
  assert.equal(count('sites', 'id'), 0);
  assert.equal(count('leads'), 3);

  const finished = await ctx.cli(['delete-site', 'harbour-lane', '--confirm', 'harbour-lane']);
  assert.equal(finished.code, 0, finished.err);
  assert.deepEqual(finished.json, { site: 'harbour-lane', deleted: { site: 0, tokens: 0, leads: 3, deliveries: 3, sends: 3 }, there: true });
  assert.deepEqual((await ctx.cli(['overview'])).json.leftovers, []);
  for (const table of ['leads', 'deliveries', 'sends', 'tokens']) assert.equal(count(table), 0, table);
  const nothing = await ctx.cli(['delete-site', 'harbour-lane', '--confirm', 'harbour-lane']);
  assert.deepEqual(nothing.json, { site: 'harbour-lane', deleted: { site: 0, tokens: 0, leads: 0, deliveries: 0, sends: 0 }, there: false });
  // Once it is finished, a site of that id may be added again, with nothing of the old one.
  assert.deepEqual(await goLive.putSite('harbour-lane', AT_STORE), { added: true });
  assert.equal(count('leads'), 0);
  assert.deepEqual(await goLive.putSite('harbour-lane', AT_STORE), { added: false });

  // The other sites keep all they had.
  const left = (await ctx.cli(['overview'])).json;
  assert.deepEqual(left.site_list.map((s) => s.id), ['harbour-lane', 'northfield', 'quiet-workshop']);
  assert.equal(left.leads, 3);
  ctx.searched();
});

test('a store whose live version reads no database as "DB" gets no statement, and the command takes no word that is not its own', async (t) => {
  const ctx = await setUpStore(t);
  ctx.fake.deployVersion(STORE, { bindings: [{ type: 'kv_namespace', name: DATABASE_BINDING, namespace_id: 'made-up' }] });
  const refused = await ctx.cli(['overview']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /reads no D1 database as "DB"/);
  assert.equal(ctx.wire.some((entry) => isQuery(entry.url, { method: entry.method })), false);

  for (const [args, pattern] of [
    [['nonsense'], /store-admin needs a job/],
    [[], /store-admin needs a job/],
    [['overview', 'extra'], /one too many/],
    [['site'], /needs the site's id/],
    [['seen', 'harbour-lane'], /ids of the leads/],
    [['overview', '--email', 'a@b.example'], /--email does not go with "store-admin overview"/],
    [['unannounced', 'harbour-lane', '--before', 'x'], /--before does not go with "store-admin unannounced"/],
    [['unannounced', 'harbour-lane', '--limit', '0'], /--limit is a whole number/],
    [['unannounced', 'harbour-lane', '--limit', '501'], /--limit is a whole number/],
    [['site', '../sites'], /is not a site id/],
  ]) {
    const answer = await ctx.cli(args);
    assert.equal(answer.code, 1, args.join(' '));
    assert.match(answer.err, pattern, args.join(' '));
  }
  // The words of the jobs belong to store-admin alone.
  const out = [];
  const err = [];
  const code = await commandLine(['list', '--settings', WITH_STORE, '--state', ctx.stateDir, '--confirm', 'x'], { env: {}, out: (x) => out.push(x), err: (x) => err.push(x) });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /--confirm goes with "store-admin" only/);
  // Without --real (or the tests' own address) nothing is sent.
  const noReal = [];
  assert.equal(await commandLine(['store-admin', 'overview', '--settings', WITH_STORE], { env: { CLOUDFLARE_API_TOKEN: ctx.key }, fetch: () => assert.fail('nothing may be sent'), out: () => {}, err: (x) => noReal.push(x) }), 1);
  assert.match(noReal.join('\n'), /Add --real to mean it/);
  // A store on this machine is reached at its own admin interface, not here.
  const local = [];
  assert.equal(await commandLine(['store-admin', 'overview', '--settings', WITH_STORE, '--store-url', 'http://127.0.0.1:9'], { env: {}, out: () => {}, err: (x) => local.push(x) }), 1);
  assert.match(local.join('\n'), /--store-url goes with "store-token", "live" and "back" only/);
  ctx.searched();
});

test('a job cut off on the way, or answered yes by Cloudflare for a statement that did nothing, is caught by its read back and finished by running it again', async (t) => {
  const ctx = await setUpStore(t);
  // A yes with no rows, for a statement that never reached the database.
  const emptyYes = async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ results: [], success: true, meta: {} }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const unread = () => ctx.kept.db.peek("SELECT count(*) AS n FROM leads WHERE site_id = 'quiet-workshop' AND announced_at IS NULL")[0].n;

  const cut = await ctx.cli(['seen', 'quiet-workshop', ID(5)], { fetch: cutWhere(isStatement('UPDATE leads SET announced_at'), 'before').fetch });
  assert.equal(cut.code, 1);
  assert.match(cut.err, /stopped after 2 of its 5 statements/);
  assert.equal(unread(), 2);
  const said = await ctx.cli(['seen', 'quiet-workshop', ID(5)], { fetch: cutWhere(isStatement('UPDATE leads SET announced_at'), emptyYes).fetch });
  assert.equal(said.code, 1);
  assert.match(said.err, /1 of the named leads are still on the list .* Running the same command again finishes it/);
  assert.deepEqual((await ctx.cli(['seen', 'quiet-workshop', ID(5)])).json, { site: 'quiet-workshop', marked: 1 });
  assert.equal(unread(), 1);

  // The statements that take a lead's notices out of line answered yes and did
  // nothing (as when a notice being sent came back to wait in between): the
  // lead is marked, and its given-up notice could still be put back and go
  // out. The read back finds it, and the same command, run again, takes it.
  const notices = () => ctx.kept.db.peek(`SELECT count(*) AS n FROM deliveries WHERE lead_id = '${ID(1)}' AND status IN ('waiting', 'failed')`)[0].n;
  assert.equal(notices(), 1);
  const open = await ctx.cli(['seen', 'harbour-lane', ID(1)], { fetch: cutWhere(isStatement('DELETE FROM deliveries'), emptyYes).fetch });
  assert.equal(open.code, 1);
  assert.match(open.err, /After the run 0 of the named leads are still on the list .* and 1 notices of them could still go out, so it is not finished/);
  assert.equal(notices(), 1);
  assert.deepEqual((await ctx.cli(['seen', 'harbour-lane', ID(1)])).json, { site: 'harbour-lane', marked: 0 });
  assert.equal(notices(), 0);

  // Words that are not a lead's id or an address: no statement is sent.
  const queries = () => ctx.wire.filter((entry) => isQuery(entry.url, { method: entry.method })).length;
  const sent = queries();
  for (const args of [['seen', 'harbour-lane', 'not-a-lead-id'], ['erase', 'harbour-lane', '--email', 'nobody at all']]) {
    const bad = await ctx.cli(args);
    assert.equal(bad.code, 1, args.join(' '));
    assert.match(bad.err, /nothing was sent/, args.join(' '));
  }
  assert.equal(queries(), sent);

  const erased = await ctx.cli(['erase', 'harbour-lane', '--email', 'ines.varga@visitor.example'], { fetch: cutWhere(isStatement('DELETE FROM leads'), emptyYes).fetch });
  assert.equal(erased.code, 1);
  assert.match(erased.err, /2 leads of that address are still there after the run/);
  assert.deepEqual((await ctx.cli(['erase', 'harbour-lane', '--email', 'ines.varga@visitor.example'])).json, { site: 'harbour-lane', deleted: 2 });

  const deleted = await ctx.cli(['delete-site', 'northfield', '--confirm', 'northfield'], { fetch: cutWhere(isStatement('DELETE FROM sends'), emptyYes).fetch });
  assert.equal(deleted.code, 1);
  assert.match(deleted.err, /still holds some of the site after the run \(sends 1\)/);
  assert.deepEqual((await ctx.cli(['delete-site', 'northfield', '--confirm', 'northfield'])).json, { site: 'northfield', deleted: { site: 0, tokens: 0, leads: 0, deliveries: 0, sends: 1 }, there: true });
  ctx.searched();
});

test("a change of a site's settings: the notices that wait follow new addresses, the leads get the new keeping time, and a run cut off on the way is finished by the same command", async (t) => {
  const ctx = await setUpStore(t);
  const work = await mkdtemp(join(tmpdir(), 'change-site-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const file = async (name, value) => {
    const path = join(work, name);
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
  const change = await file('change.json', { notify_to: ['workshop@harbourlane.example'], retention_days: 90 });
  const open = () => ctx.kept.db.peek("SELECT target, status FROM deliveries WHERE site_id = 'harbour-lane' AND kind = 'notice' AND status IN ('waiting', 'failed') ORDER BY target");
  const keeping = () => ctx.kept.db.peek("SELECT count(*) AS n FROM leads WHERE site_id = 'harbour-lane' AND expires_at <> received_at + 90 * 86400")[0].n;
  // The notice given up for the old address, before.
  assert.deepEqual(open(), [{ target: 'enquiries@harbourlane.example', status: 'failed' }]);

  // Cut off right after the save: the same command finishes it.
  const cut = await ctx.cli(['change-site', 'harbour-lane', '--changes', change], { fetch: cutWhere(isStatement('INSERT INTO deliveries'), 'before').fetch });
  assert.equal(cut.code, 1);
  assert.match(cut.err, /It stopped after \d+ answered statements\. .* the same command, with the same settings, run again, finishes it/);
  assert.deepEqual(open(), [{ target: 'enquiries@harbourlane.example', status: 'failed' }]);
  // A shorter keeping time reaches the leads before the settings say it.
  assert.equal(keeping(), 0);
  const done = await ctx.cli(['change-site', 'harbour-lane', '--changes', change]);
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(done.json.site.notify_to, ['workshop@harbourlane.example']);
  assert.equal(done.json.site.retention_days, 90);
  assert.equal(done.json.site.name, joinery().name, 'a field not given keeps its value');
  assert.equal(done.json.notices_followed, true);
  // The run that was cut off gave the leads their keeping time already.
  assert.equal(done.json.keeping_times_set, false);
  assert.deepEqual(open(), [{ target: 'workshop@harbourlane.example', status: 'waiting' }]);
  assert.equal(keeping(), 0);
  // Run again: nothing is left to do, and nothing changes.
  const before = ctx.kept.db.peek("SELECT * FROM deliveries WHERE site_id = 'harbour-lane' ORDER BY lead_id, target");
  const again = await ctx.cli(['change-site', 'harbour-lane', '--changes', change]);
  assert.deepEqual(again.json.changed, []);
  assert.equal(again.json.notices_followed, false);
  assert.deepEqual(ctx.kept.db.peek("SELECT * FROM deliveries WHERE site_id = 'harbour-lane' ORDER BY lead_id, target"), before);
  // The next timed run mails the address of now.
  ctx.kept.db.peek("UPDATE deliveries SET next_try_at = 0 WHERE status = 'waiting'");
  const sent = ctx.kept.mailer.sent.length;
  await ctx.kept.tick();
  assert.deepEqual(ctx.kept.mailer.sent.slice(sent).map((mail) => mail.to), ['workshop@harbourlane.example']);

  // A save that Cloudflare answers yes for and that did nothing: caught, and finished by a run again.
  const name = await file('name.json', { name: 'Harbour Lane Joinery and Stairs' });
  const nothing = await ctx.cli(['change-site', 'harbour-lane', '--changes', name], { fetch: cutWhere(isStatement('UPDATE sites'), async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ results: [], success: true, meta: {} }] }), { status: 200, headers: { 'content-type': 'application/json' } })).fetch });
  assert.equal(nothing.code, 1);
  assert.match(nothing.err, /not finished: the save of the settings did not take/);
  assert.equal((await ctx.cli(['change-site', 'harbour-lane', '--changes', name])).json.site.name, 'Harbour Lane Joinery and Stairs');
  // A count read back with no row, after the writes: said, with the way to finish it.
  const blank = await ctx.cli(['change-site', 'harbour-lane', '--changes', await file('name2.json', { name: 'Harbour Lane Stairs' })], { fetch: cutWhere(isStatement('SELECT count'), async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ results: [], success: true, meta: {} }] }), { status: 200, headers: { 'content-type': 'application/json' } })).fetch });
  assert.equal(blank.code, 1);
  assert.match(blank.err, /answered no number.* the same command, with the same settings, run again, finishes it/);

  // Settings the store refuses, a site it does not have, and words that are not the job's: nothing is written.
  const queries = () => ctx.wire.filter((entry) => isQuery(entry.url, { method: entry.method }) && !JSON.parse(entry.body).sql.trim().startsWith('SELECT')).length;
  const all = () => ctx.wire.filter((entry) => isQuery(entry.url, { method: entry.method })).length;
  const writes = queries();
  for (const [args, said] of [
    [['change-site', 'harbour-lane', '--changes', await file('bad.json', { notify_to: ['not an address'] })], /would refuse these settings, so nothing was changed: notify_to is a list of at most five email addresses/],
    [['change-site', 'harbour-lane', '--changes', await file('broken.json', '{ not json')], /Could not read the settings to change .* as JSON, so nothing was sent/],
    [['change-site', 'harbour-lane', '--changes', await file('list.json', [1])], /one JSON object .* so nothing was sent/],
    [['change-site', 'harbour-lane'], /needs --changes <file>/],
    // The site's offers come from its build, by set-offers: a change that names them sends nothing.
    [['change-site', 'harbour-lane', '--changes', await file('offers.json', { offers: {} })], /offers come from its build, so "change-site" does not change them and nothing was sent: "store-admin set-offers/],
    [['change-site', 'harbour-lane', '--changes', await file('offers-and-name.json', { name: 'Harbour Lane', offers: { brochure: { title: 'A brochure, made up' } } })], /offers come from its build, so "change-site" does not change them and nothing was sent/],
    [['change-site', 'no-such-site', '--changes', name], /has no site "no-such-site", so nothing was changed/],
    [['site', 'harbour-lane', '--changes', name], /--changes does not go with "store-admin site"/],
    [['site', 'harbour-lane', '--notices-follow'], /--notices-follow does not go with "store-admin site"/],
  ]) {
    const asked = all();
    const refused = await ctx.cli(args);
    assert.equal(refused.code, 1, args.join(' '));
    assert.match(refused.err, said, args.join(' '));
    // Where it says that nothing was sent, not even a read went.
    if (/nothing was sent/.test(refused.err)) assert.equal(all(), asked, args.join(' '));
  }
  assert.equal(queries(), writes);
  const local = [];
  assert.equal(await commandLine(['publish', 'x', '--notices-follow', '--settings', WITH_STORE], { env: {}, out: () => {}, err: (x) => local.push(x) }), 1);
  assert.match(local.join('\n'), /--notices-follow goes with "store-admin" only/);

  // A site that had no address, a lead in the moment before the save and a cut right after
  // it: the answer counts the lead, and --notices-follow puts its notice in line.
  const quiet = await file('quiet.json', { notify_to: ['studio@quietworkshop.example'] });
  const arrive = cutWhere(isStatement('UPDATE sites'), async (send) => {
    assert.equal((await ctx.kept.call(ctx.sites['quiet-workshop'].write, 'POST', '/v1/leads', outside.lead({ id: ID(70), message: 'In the moment before the save, made up.' }))).status, 201);
    return send();
  }, { times: 1 });
  const cutAfterSave = cutWhere(isStatement('INSERT INTO deliveries'), 'before', { inner: arrive.fetch });
  assert.equal((await ctx.cli(['change-site', 'quiet-workshop', '--changes', quiet], { fetch: async (input, init) => {
    // The first statement that puts notices in line comes before the save: let it through.
    if (arrive.hits() === 0) return arrive.fetch(input, init);
    return cutAfterSave.fetch(input, init);
  } })).code, 1);
  const counted = await ctx.cli(['change-site', 'quiet-workshop', '--changes', quiet]);
  assert.equal(counted.code, 0, counted.err);
  assert.equal(counted.json.without_notice, 1);
  assert.match(counted.json.without_notice_says, /--notices-follow puts their notices in line/);
  const followed = await ctx.cli(['change-site', 'quiet-workshop', '--changes', quiet, '--notices-follow']);
  assert.equal(followed.json.notices_followed, true);
  assert.equal(followed.json.without_notice, undefined);
  assert.deepEqual(ctx.kept.db.peek(`SELECT target, status FROM deliveries WHERE lead_id = '${ID(70)}'`), [{ target: 'studio@quietworkshop.example', status: 'waiting' }]);
  ctx.searched();
});
