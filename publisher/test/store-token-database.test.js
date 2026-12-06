// The step "store-token" the way it reaches a lead store on Cloudflare: through
// the store's own database, with Cloudflare's key and no other, while the
// store's admin interface has no address and answers nobody
// (lead-store-database.js; the readme, "Where the store's admin door
// answers").
//
// The store here is the lead store's own code and its own tables
// (lead-store/), on its database stand-in. The fake Cloudflare holds that same
// database for the call that runs a statement on it, and the store's Worker,
// whose live version reads it as "DB". The store runs with ADMIN_TOKEN_SHA256
// unset, as it would on Cloudflare: no admin token exists, and none is given
// to the step. Everything is on this machine, and every name and value is
// made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, localOnlyFetch, noWait, SAMPLE_SITE } from './helpers.js';
import { storeSettings, STORE, NAME, WITH_STORE } from './with-store.js';
import { cutWhere, withResult, cloudflareSays, holds, errorText, isSetSecret, AT_STORE, SITE } from './with-store-token.js';
import { connectStoreToken, createLeadStoreDatabase, createCloudflareClient, createFetchTransport, LeadStoreError, DATABASE_BINDING, ADMIN_SECRET, ADMIN_TOKEN_VARIABLE } from '../src/index.js';
import { storeCertainlyRefused } from '../src/lead-store-admin.js';
import { QUIET_MS } from '../src/store-token.js';
import { run as commandLine } from '../src/cli.js';

// The lead store's own code and tables. Without them the tests fail and say
// why: they are not left out.
let outside = null;
let whyNot = null;
try {
  const [helpers, util] = await Promise.all([import('../../lead-store/test/helpers.js'), import('../../lead-store/src/util.js')]);
  outside = { makeStore: helpers.makeStore, lead: helpers.lead, ADMIN: helpers.ADMIN, randomToken: util.randomToken };
} catch (error) {
  whyNot = error;
}
const need = () => assert.ok(outside, `These tests need the lead store's own code beside the publisher (lead-store/ in this repository). It could not be loaded (${whyNot?.message}).`);

const later = (times = 1) => () => new Date(Date.now() + times * (QUIET_MS + 60_000));

// ---- Which call is which --------------------------------------------------

const pathOf = (input) => new URL(String(input)).pathname;
const bodyOf = (init) => (init?.body === undefined ? '' : Buffer.from(init.body).toString('utf8'));
export const isQuery = (input, init) => (init?.method ?? 'GET').toUpperCase() === 'POST' && /\/d1\/database\/[^/]+\/query$/.test(pathOf(input));
const sqlOf = (init) => JSON.parse(bodyOf(init)).sql.trim();
const isStatement = (start) => (input, init) => isQuery(input, init) && sqlOf(init).startsWith(start);
const isMint = isStatement('INSERT INTO tokens');
const isWithdraw = isStatement('UPDATE tokens');
const isAddSite = isStatement('INSERT INTO sites');
const isTokenList = isStatement('SELECT substr(hash, 1, 12) AS id, scope');
const isDeploymentRead = (input, init) => (init?.method ?? 'GET').toUpperCase() === 'GET' && /\/workers\/scripts\/[^/]+\/deployments$/.test(pathOf(input));

// ---- The set-up -----------------------------------------------------------

// A fake Cloudflare with the lead store on the account: its Worker, whose
// live version reads the database as "DB", and the database, which the
// store's own code and the call for a statement both use. A publisher for
// the sample site, and the step between them, with no store address and no
// admin token.
async function setUpDatabase(t, { bindings = null, live = true } = {}) {
  need();
  const made = await setUp(t);
  const settings = await storeSettings();
  const kept = await outside.makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const databaseId = randomBytes(16).toString('hex');
  made.fake.addDatabase(databaseId, kept.db);
  made.fake.addWorker(STORE, { handler: (request) => kept.store.fetch(request, kept.env, { waitUntil() {} }) });
  const storeVersion = made.fake.deployVersion(STORE, {
    bindings: bindings ?? [
      { type: 'd1', name: DATABASE_BINDING, database_id: databaseId },
      { type: 'plain_text', name: 'MAIL_FROM', text: 'notices@mail.agency.example' },
      { type: 'secret_text', name: 'MAIL_API_KEY', text: 'made-up-and-opens-nothing' },
    ],
    live,
  });
  const env = { CLOUDFLARE_API_TOKEN: made.key };

  // Every token the step makes, by the store's own rule, so that the search
  // knows them all.
  const given = [];
  const makeToken = (scope) => {
    const token = outside.randomToken(scope);
    given.push(token);
    return token;
  };

  const wire = [];
  const watched = (inner = localOnlyFetch) => async (input, init = {}) => {
    const entry = { method: (init.method ?? 'GET').toUpperCase(), url: String(input), headers: JSON.stringify(init.headers ?? {}), body: bodyOf(init), answer: null };
    wire.push(entry);
    const response = await inner(input, init);
    entry.answer = await response.clone().text().catch(() => '<an answer that broke off>');
    return response;
  };
  const said = { logs: [], returned: [], thrown: [], printed: [] };
  const publisher = made.connect({ settings, env, fetch: watched() });
  const step = (other = {}) =>
    connectStoreToken({
      settings: other.settings ?? settings,
      stateDir: made.stateDir,
      apiBase: made.fake.apiBase,
      env: other.env ?? env,
      fetch: watched(other.fetch),
      log: (line) => said.logs.push(line),
      sleep: noWait,
      makeToken,
      ...(other.clock ? { clock: other.clock } : {}),
    });
  const run = async (other = {}, input = { siteSettings: AT_STORE }) => {
    try {
      const result = await step(other).run(input);
      said.returned.push(result);
      return result;
    } catch (error) {
      said.thrown.push(error);
      throw error;
    }
  };
  const failing = async (promise, pattern) => {
    let caught = null;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, 'the run should have stopped');
    if (!said.thrown.includes(caught)) said.thrown.push(caught);
    assert.match(caught.message, pattern);
    return caught;
  };
  // The store's own tables, read past the store.
  const tokens = () => kept.db.peek('SELECT substr(hash, 1, 12) AS id, site_id, scope, label, revoked_at FROM tokens ORDER BY created_at, hash');
  const inUse = () => tokens().filter((token) => token.revoked_at === null).map((token) => token.id);
  const record = async () => JSON.parse(await (await import('node:fs/promises')).readFile(join(made.stateDir, SITE, 'record.json'), 'utf8'));
  const noted = async () => (await record()).storeToken ?? null;
  // What Cloudflare holds as the site's token, in the version the step made.
  const heldIn = (versionId) => made.fake.inspect(NAME).versions.find((version) => version.id === versionId).bindings.find((binding) => binding.name === 'LEAD_STORE_TOKEN').text;
  const queries = () => wire.filter((entry) => isQuery(entry.url, { method: entry.method }));

  // The search. A token may be in one place only of all that this side
  // sends: the body of the call that sets it at Cloudflare, once. It is in no
  // statement and no answer of the database's: only its hash goes there.
  // Cloudflare's key is in one header of the calls to Cloudflare, and in
  // nothing else. No admin token exists, and nothing here reads one.
  async function searched({ anyFiles = true } = {}) {
    const { readdir, readFile } = await import('node:fs/promises');
    const files = [];
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const at = join(dir, entry.name);
        if (entry.isDirectory()) await walk(at);
        else files.push([at, (await readFile(at)).toString('latin1')]);
      }
    };
    await walk(made.work);
    if (anyFiles) assert.ok(files.length > 0, 'the search found no file to read');
    const texts = [
      ...said.logs.map((line, i) => [`log line ${i + 1}`, line]),
      ...said.returned.map((value, i) => [`returned value ${i + 1}`, JSON.stringify(value)]),
      ...said.thrown.map((error, i) => [`error ${i + 1}`, errorText(error)]),
      ...said.printed.map((text, i) => [`printed text ${i + 1}`, text]),
      ...files.map(([path, text]) => [`the file ${path}`, text]),
    ];
    for (const token of given) {
      for (const [where, text] of texts) assert.equal(holds(text, token), false, `a token is in ${where}`);
      for (const entry of wire) {
        const where = `${entry.method} ${entry.url}`;
        assert.equal(holds(`${entry.url}\n${entry.headers}`, token), false, `a token is in the address or a header of ${where}`);
        const maySend = isSetSecret(entry.url, { method: entry.method });
        if (!maySend) assert.equal(holds(`${entry.body}\n${entry.answer ?? ''}`, token), false, `a token is in ${where}`);
      }
      assert.ok(wire.filter((entry) => holds(entry.body, token)).length <= 1, 'a token is sent once and never again');
    }
    for (const [where, text] of texts) assert.equal(holds(text, made.key), false, `Cloudflare's key is in ${where}`);
    for (const entry of wire) {
      assert.equal(holds(`${entry.url}\n${entry.body}\n${entry.answer ?? ''}`, made.key), false, `Cloudflare's key is in ${entry.method} ${entry.url}, outside its header`);
      assert.equal(new URL(entry.url).origin, new URL(made.fake.apiBase).origin, 'every call went to Cloudflare (the fake), and nowhere else');
      assert.equal(entry.headers.includes(ADMIN_TOKEN_VARIABLE) || /Bearer ls_/.test(entry.headers), false);
    }
    return { tokens: given.length, texts: texts.length, wire: wire.length };
  }

  return { ...made, settings, kept, databaseId, storeVersion, env, given, wire, said, watched, publisher, step, run, failing, tokens, inUse, record, noted, heldIn, queries, searched };
}

async function published(t, options) {
  const ctx = await setUpDatabase(t, options);
  await ctx.publisher.publish(SAMPLE_SITE);
  ctx.attachDomain();
  return ctx;
}

// The token that Cloudflare holds works at the store's own code: it keeps an
// enquiry for this site, and does nothing else.
async function storeTakes(ctx, token) {
  const before = ctx.kept.db.peek('SELECT count(*) AS n FROM leads WHERE site_id = ?1', SITE)[0].n;
  assert.equal((await ctx.kept.call(token, 'POST', '/v1/leads', outside.lead({ site: 'www.example.com' }))).status, 201);
  assert.equal(ctx.kept.db.peek('SELECT count(*) AS n FROM leads WHERE site_id = ?1', SITE)[0].n, before + 1);
  assert.equal((await ctx.kept.call(token, 'GET', '/v1/leads')).status, 403);
}

// ---- The whole way, through the commands -----------------------------------

test('with no --store-url and no admin token: publish, store-token, live, and the token that Cloudflare holds is the store\'s own write token for the site', async (t) => {
  const ctx = await setUpDatabase(t);
  const { fake, kept, work, stateDir, said } = ctx;
  const siteFile = join(work, 'at-store.json');
  await writeFile(siteFile, JSON.stringify(AT_STORE));
  const base = ['--settings', WITH_STORE, '--state', stateDir, '--api-base', fake.apiBase];
  // An admin token left in the environment is neither read nor sent: this
  // way has no use for one.
  const leftOver = `made-up-admin-token-${randomBytes(18).toString('base64url')}`;
  const cli = async (args) => {
    const out = [];
    const err = [];
    const code = await commandLine(args, { env: { ...ctx.env, [ADMIN_TOKEN_VARIABLE]: leftOver }, fetch: ctx.watched(), out: (text) => out.push(text), err: (text) => err.push(text) });
    said.printed.push(out.join('\n'), err.join('\n'));
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  // The store's admin interface answers nobody, with any token.
  assert.equal((await kept.call(outside.ADMIN, 'GET', '/v1/admin/sites')).status, 401);

  assert.equal((await cli(['publish', SAMPLE_SITE, ...base])).code, 0);
  ctx.attachDomain();
  const from = ctx.wire.length;
  const set = await cli(['store-token', ...base, '--store-site', siteFile]);
  assert.equal(set.code, 0, set.err);
  const result = JSON.parse(set.out);
  assert.deepEqual({ ...result, tokenId: null, cloudflareVersionId: null }, { site: SITE, worker: NAME, leadStore: STORE, storeSite: 'added', token: 'set', changed: true, tokenId: null, cloudflareVersionId: null, shownByCloudflare: true, nextLive: 1 });
  assert.match(set.err, /^Added site "sample-site" to the lead store\.\nThe lead store's token for site "sample-site" is set at Cloudflare/);
  assert.equal(set.err.includes(ADMIN_SECRET), false, 'a store with no admin is not said to have one');

  // At the store: the site as it was given, and one write token in use.
  const site = (await kept.store.fetch(new Request('https://lead-store/v1/site'), kept.env)).status;
  assert.equal(site, 401, 'no token, no answer');
  assert.deepEqual(kept.db.peek('SELECT id, name, origin, notify_to FROM sites'), [{ id: SITE, name: AT_STORE.name, origin: AT_STORE.origin, notify_to: JSON.stringify(AT_STORE.notify_to) }]);
  assert.deepEqual(ctx.inUse(), [result.tokenId]);
  assert.match(ctx.tokens()[0].label, /^go-live [0-9a-f]{16}$/);

  // The calls: the store's Worker read twice (what is live, and that
  // version's bindings), then statements on its database alone.
  const lines = ctx.wire.slice(from).filter((entry) => /\/(d1\/database|workers\/(scripts|workers)\/lead-store)\b/.test(entry.url)).map((entry) => `${entry.method} ${entry.url.slice(fake.apiBase.length)}${isQuery(entry.url, { method: entry.method }) ? ` ${JSON.parse(entry.body).sql.trim().split(/\s+/).slice(0, 3).join(' ')}` : ''}`);
  const acct = `/accounts/${ctx.settings.accountId}`;
  assert.deepEqual(lines, [
    `GET ${acct}/workers/scripts/${STORE}/deployments`,
    `GET ${acct}/workers/workers/${STORE}/versions/${ctx.storeVersion}`,
    `POST ${acct}/d1/database/${ctx.databaseId}/query SELECT id FROM`,
    `POST ${acct}/d1/database/${ctx.databaseId}/query INSERT INTO sites`,
    `POST ${acct}/d1/database/${ctx.databaseId}/query SELECT substr(hash, 1,`,
    `POST ${acct}/d1/database/${ctx.databaseId}/query INSERT INTO tokens`,
  ]);

  const live = await cli(['live', '1', ...base]);
  assert.equal(live.code, 0, live.err);
  assert.deepEqual(JSON.parse(live.out).leadStore, { service: STORE, token: 'carried' });
  const token = ctx.heldIn(result.cloudflareVersionId);
  ctx.given.push(token);
  await storeTakes(ctx, token);

  // Said again, it changes nothing, and writes nothing.
  const writes = () => ctx.queries().filter((entry) => !/^SELECT/.test(JSON.parse(entry.body).sql.trim())).length;
  const before = writes();
  const again = await cli(['store-token', ...base]);
  assert.equal(again.code, 0, again.err);
  assert.equal(JSON.parse(again.out).token, 'already set');
  assert.equal(writes(), before);
  assert.deepEqual(ctx.inUse(), [result.tokenId]);
  for (const entry of ctx.wire) assert.equal(holds(`${entry.url}\n${entry.headers}\n${entry.body}`, leftOver), false, `the admin token went out with ${entry.method} ${entry.url}`);
  for (const text of said.printed) assert.equal(holds(text, leftOver), false);
  await ctx.searched();
});

// ---- Which database -------------------------------------------------------

test('which database: the one the store\'s live version reads as "DB", and where that cannot be told nothing is asked of it', async (t) => {
  const other = randomBytes(16).toString('hex');
  const cases = [
    { why: 'nothing live', options: { live: false }, pattern: /^The lead store's Worker "lead-store" has nothing live, as Cloudflare answers, so the database it reads cannot be told\. Nothing was written\.$/ },
    { why: 'no database bound', options: { bindings: [{ type: 'plain_text', name: 'MAIL_FROM', text: 'x' }] }, pattern: /^The live version of the Worker "lead-store" reads no D1 database as "DB", as Cloudflare's answer lists its bindings, so it is not the lead store as this repository builds it, and nothing was written\. Check "leadStore\.service" in the site's settings\.$/ },
    { why: 'DB is not a database', options: { bindings: [{ type: 'kv_namespace', name: 'DB', namespace_id: other }] }, pattern: /reads no D1 database as "DB"/ },
    // A Hyperdrive binding has an "id" too (the SDK's types), as a D1
    // binding's old field is called: its type tells them apart.
    { why: 'DB is a connection with an id', options: { bindings: [{ type: 'hyperdrive', name: 'DB', id: other }] }, pattern: /reads no D1 database as "DB"/ },
    { why: 'a database under another name', options: { bindings: [{ type: 'd1', name: 'LEADS', database_id: other }] }, pattern: /reads no D1 database as "DB"/ },
    // An id that is no database's id is not put into an address.
    { why: 'an id that is not one', options: { bindings: [{ type: 'd1', name: 'DB', database_id: '..' }] }, pattern: /^The live version of the Worker "lead-store" names its database "DB" by an id that is not a D1 database's id, as Cloudflare's answer lists it, so nothing was written\.$/ },
  ];
  for (const { why, options, pattern } of cases) {
    const ctx = await published(t, options);
    await ctx.failing(ctx.run(), pattern);
    assert.deepEqual(ctx.queries(), [], why);
    assert.equal(await ctx.noted(), null, why);
    assert.equal(ctx.fake.inspect(NAME).versions.length, 1, why);
  }

  // The answer for the version lists no bindings at all: it is not guessed.
  const bare = await published(t);
  const noList = cutWhere((input, init) => (init?.method ?? 'GET') === 'GET' && pathOf(input).endsWith(`/workers/workers/${STORE}/versions/${bare.storeVersion}`), withResult(({ bindings: _gone, ...rest }) => rest));
  await bare.failing(bare.run({ fetch: noList.fetch }), /lists no bindings, so the database it reads cannot be told\. Nothing was written\. The readme says what a first real run must show/);
  assert.deepEqual(bare.queries(), []);

  // The store's Worker is not on the account: Cloudflare's refusal, and nothing written.
  const gone = await published(t);
  gone.fake.removeWorker(STORE);
  await gone.failing(gone.run(), /^Cloudflare refused "read what is live" \(HTTP 404\).*The lead store's database is found through its Worker "lead-store", so nothing was written\.$/);
  assert.deepEqual(gone.queries(), []);

  // Two versions live, each for part of the traffic: with one database the
  // step goes on; with two it cannot tell which holds the sites.
  const split = await published(t);
  // The same database, written with capitals and the dashes of a UUID.
  const spelledOtherwise = split.databaseId.toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  const same = split.fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: spelledOtherwise }], live: false });
  split.fake.splitLive(STORE, split.storeVersion, same);
  const fine = await split.run();
  assert.equal(fine.token, 'set');
  await split.searched();
  const two = await published(t);
  const elsewhere = two.fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: other }], live: false });
  two.fake.splitLive(STORE, two.storeVersion, elsewhere);
  await two.failing(two.run(), /^The lead store's Worker "lead-store" has 2 versions live, and they read 2 different databases, so which one holds the sites cannot be told\. Nothing was written\.$/);
  assert.deepEqual(two.queries(), []);
});

test('a store whose live version holds ADMIN_TOKEN_SHA256: the step says so in its log, and goes on, since it needs no admin', async (t) => {
  const ctx = await published(t);
  ctx.fake.deployVersion(STORE, {
    bindings: [
      { type: 'd1', name: DATABASE_BINDING, database_id: ctx.databaseId },
      { type: 'secret_text', name: ADMIN_SECRET, text: 'made-up-and-opens-nothing' },
    ],
  });
  const set = await ctx.run();
  assert.equal(set.token, 'set');
  assert.deepEqual(ctx.said.logs.filter((line) => line.includes(ADMIN_SECRET)), [
    "The lead store's live version holds ADMIN_TOKEN_SHA256 among its bindings, so its admin interface may answer whoever can reach it with the admin token. This step does not use it; on Cloudflare the store's read-me leaves it unset.",
  ]);
  // Said once a run, before anything is written.
  assert.ok(ctx.said.logs.indexOf(ctx.said.logs.find((line) => line.includes(ADMIN_SECRET))) < ctx.said.logs.findIndex((line) => line.startsWith('Added site')));
  await ctx.searched();
});

test('the mark of a database: one for an account and a database, another for any other, and neither in it', async () => {
  const markOf = async (accountId, databaseId) => {
    const client = {
      currentDeployment: async () => ({ versions: [{ version_id: 'v1', percentage: 100 }] }),
      versionBindings: async () => [{ name: 'DB', type: 'd1', database: databaseId }],
    };
    const store = createLeadStoreDatabase({ client, accountId, storeWorker: STORE });
    assert.equal(store.mark, null);
    await store.ready();
    return store.mark;
  };
  const account = 'a'.repeat(32);
  const database = '0123456789abcdef0123456789abcdef';
  const mark = await markOf(account, database);
  assert.match(mark, /^[0-9a-f]{12}$/);
  assert.equal(await markOf(account, database), mark);
  assert.notEqual(await markOf('b'.repeat(32), database), mark);
  assert.notEqual(await markOf(account, 'fedcba9876543210fedcba9876543210'), mark);
  // One database written two ways has one mark.
  assert.equal(await markOf(account, '01234567-89AB-CDEF-0123-456789ABCDEF'), mark);
  assert.equal(account.includes(mark) || database.includes(mark), false);
});

// ---- The statements as they go out -----------------------------------------

test('the statements as they go out: values as text, no token in any, Cloudflare\'s key in one header, a read tried again and a write sent once', async (t) => {
  const ctx = await published(t);
  // A read that Cloudflare answers with "busy" is tried again.
  const busyRead = cutWhere(isTokenList, async () => cloudflareSays(503, 7500, 'Service unavailable'), { times: 1 });
  const fine = await ctx.run({ fetch: busyRead.fetch });
  assert.equal(busyRead.hits(), 1);
  assert.equal(fine.token, 'set');
  for (const entry of ctx.queries()) {
    const body = JSON.parse(entry.body);
    assert.deepEqual(Object.keys(body).sort(), ['params', 'sql']);
    assert.ok(body.params.every((value) => typeof value === 'string'));
    assert.equal(JSON.parse(entry.headers).authorization, `Bearer ${ctx.key}`);
  }
  // The statement that adds the token holds its hash and its label, and
  // nothing else of it.
  const mint = ctx.queries().find((entry) => isMint(entry.url, { method: 'POST', body: entry.body }));
  const [hash, site, label, at] = JSON.parse(mint.body).params;
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash.slice(0, 12), fine.tokenId);
  assert.equal(site, SITE);
  assert.match(label, /^go-live [0-9a-f]{16}$/);
  assert.match(at, /^\d+$/);
  await ctx.searched();

  // A write that Cloudflare answers with "busy" is not sent again by
  // itself: whether it ran is not known, and the step settles that.
  const other = await published(t);
  const busyWrite = cutWhere(isMint, async () => cloudflareSays(503, 7500, 'Service unavailable'));
  await other.failing(other.run({ fetch: busyWrite.fetch }), /^Cloudflare refused "have the lead store make a write token" \(HTTP 503\)/);
  assert.equal(busyWrite.hits(), 1, 'sent once');
  assert.equal((await other.noted()).open.step, 'minting');
  await other.searched();
});

// ---- Cut off, refused, and what the next run does ---------------------------

test('cut off on the way: a token whose answer was lost is withdrawn by its label at the next run, one that never arrived is waited for, and a refusal is certain', async (t) => {
  // The statement ran, and its answer was lost: the token is valid at the
  // store and nobody holds it. The next run finds it by its label and
  // withdraws it, then sets a new one.
  const ctx = await published(t);
  const lost = cutWhere(isMint, 'after', { times: 1 });
  await ctx.failing(ctx.run({ fetch: lost.fetch }), /Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\./);
  const [orphan] = ctx.inUse();
  assert.ok(orphan);
  const set = await ctx.run();
  assert.notEqual(set.tokenId, orphan);
  assert.deepEqual(ctx.inUse(), [set.tokenId]);
  assert.ok(ctx.said.logs.some((line) => line.includes(`That token reached nobody, so it was withdrawn at the store (${orphan})`)));
  await storeTakes(ctx, ctx.heldIn(set.cloudflareVersionId));
  await ctx.searched();

  // The statement never left: no token is found, and the next run waits
  // out the quiet time before it makes one, in case the call still lands.
  const two = await published(t);
  const never = cutWhere(isMint, 'before', { times: 1 });
  await two.failing(two.run({ fetch: never.fetch }), /Whether the store made a token is not known\./);
  assert.deepEqual(two.inUse(), []);
  await two.failing(two.run(), /asked the lead store for a token a short while ago, and no answer was noted\. .* Run this again after /);
  assert.deepEqual(two.inUse(), []);
  const after = await two.run({ clock: later() });
  assert.deepEqual(two.inUse(), [after.tokenId]);

  // Cloudflare refuses the statement (a 4xx): it did nothing, for certain,
  // and the next run does not wait.
  const three = await published(t);
  const refused = cutWhere(isMint, async () => cloudflareSays(400, 7500, 'D1_ERROR: a made-up refusal'), { times: 1 });
  const stop = await three.failing(three.run({ fetch: refused.fetch }), /^Cloudflare refused "have the lead store make a write token" \(HTTP 400\): 7500: D1_ERROR: a made-up refusal/);
  assert.equal(stop instanceof LeadStoreError, true);
  assert.equal(storeCertainlyRefused(stop), true);
  assert.deepEqual(three.inUse(), []);
  const now = await three.run();
  assert.deepEqual(three.inUse(), [now.tokenId]);

  // A server error leaves it open, as with the admin interface.
  const four = await published(t);
  const broke = cutWhere(isMint, async (send) => {
    await (await send()).arrayBuffer();
    return cloudflareSays(500, 10001, 'Internal error');
  }, { times: 1 });
  const open = await four.failing(four.run({ fetch: broke.fetch }), /\(HTTP 500\).*Whether the store made a token is not known\./);
  assert.equal(storeCertainlyRefused(open), false);
  const [landed] = four.inUse();
  const done = await four.run();
  assert.deepEqual(four.inUse(), [done.tokenId]);
  assert.ok(four.tokens().some((token) => token.id === landed && token.revoked_at !== null));

  // An answer with no rows to read: what the statement did is not known.
  const five = await published(t);
  const odd = cutWhere(isMint, withResult(() => [{ success: true, meta: {} }]), { times: 1 });
  await five.failing(five.run({ fetch: odd.fetch }), /Cloudflare's answer to "have the lead store make a write token" does not hold the statement's rows, so what it did is not known/);
  const tidy = await five.run();
  assert.deepEqual(five.inUse(), [tidy.tokenId]);

  // An answer that says "no row", or a refusal, while the statement did run:
  // the token is in the store's list, so neither is taken for certain, the
  // note stays, and the next run withdraws the token by its label.
  const said = [
    withResult(() => [{ results: [], success: true, meta: { changes: 1 } }]),
    async (send) => {
      await (await send()).arrayBuffer();
      return cloudflareSays(400, 7500, 'D1_ERROR: a made-up refusal after the fact');
    },
  ];
  const others = [];
  for (const answer of said) {
    const six = await published(t);
    others.push(six);
    await six.failing(six.run({ fetch: cutWhere(isMint, answer, { times: 1 }).fetch }), /and yet the token is in the store's list of tokens, so what was done is not known.*Whether the store made a token is not known\./s);
    assert.equal((await six.noted()).open.step, 'minting');
    const [ran] = six.inUse();
    assert.ok(ran);
    const next = await six.run();
    assert.deepEqual(six.inUse(), [next.tokenId]);
    assert.ok(six.tokens().some((token) => token.id === ran && token.revoked_at !== null));
  }
  // And where the list cannot be read after a refusal, it is not certain either.
  const seven = await published(t);
  const blind = cutWhere(isTokenList, async () => cloudflareSays(500, 10001, 'Internal error'), { times: 20 });
  const refusedToo = cutWhere(isMint, async () => cloudflareSays(400, 7500, 'D1_ERROR: a made-up refusal'), { times: 1 });
  let listed = 0;
  const both = async (input, init) => {
    if (isTokenList(input, init) && listed++ > 0) return blind.fetch(input, init);
    return refusedToo.fetch(input, init);
  };
  const unsure = await seven.failing(seven.run({ fetch: both }), /could not be read to see that the token is not there, so what was done is not known/);
  assert.equal(storeCertainlyRefused(unsure), false);
  assert.equal((await seven.noted()).open.step, 'minting');
  for (const one of [ctx, two, three, four, five, ...others, seven]) await one.searched();
});

test('Cloudflare refuses the secret: the token is withdrawn in the database again, and the next run starts afresh', async (t) => {
  const ctx = await published(t);
  const no = cutWhere(isSetSecret, async () => cloudflareSays(400, 10021, 'a made-up refusal'), { times: 1 });
  await ctx.failing(ctx.run({ fetch: no.fetch }), /Cloudflare did not take the token, so it was withdrawn at the lead store again/);
  assert.deepEqual(ctx.inUse(), []);
  assert.equal(ctx.tokens().length, 1);
  assert.ok(ctx.queries().some((entry) => isWithdraw(entry.url, { method: 'POST', body: entry.body })));
  const set = await ctx.run();
  assert.deepEqual(ctx.inUse(), [set.tokenId]);
  await ctx.searched();
});

test('the site\'s settings at the store are checked by the store\'s own rule before anything is sent, and a site that is there is left as it is', async (t) => {
  const ctx = await published(t);
  await ctx.failing(ctx.run({}, { siteSettings: { name: 'No Address' } }), /^The lead store would refuse the site's settings, so nothing was sent: The origin is the site's address/);
  assert.equal(ctx.queries().some((entry) => isAddSite(entry.url, { method: 'POST', body: entry.body })), false);
  assert.equal(await ctx.noted(), null);
  // A site added by somebody else first.
  const theirs = { name: 'Set Up By Somebody', origin: 'https://www.example.com', notify_to: ['them@example.com'] };
  const { addSite } = await import('../../lead-store/src/direct.js');
  const statement = addSite(SITE, theirs, 1_700_000_000);
  await ctx.kept.db.prepare(statement.sql).bind(...statement.params).all();
  const set = await ctx.run();
  assert.equal(set.storeSite, 'there already');
  assert.deepEqual(ctx.kept.db.peek('SELECT name FROM sites'), [{ name: 'Set Up By Somebody' }]);
  await ctx.searched();
  // With no site and no settings for one, nothing is written.
  const bare = await published(t);
  await bare.failing(bare.run({}, {}), /^The lead store has no site "sample-site", and this run was given no settings to add it with \("--store-site <file>": its name, its address, where notices go\)\. Nothing was changed at the store or at Cloudflare\.$/);
  assert.equal(bare.queries().some((entry) => !/^SELECT/.test(JSON.parse(entry.body).sql.trim())), false);
  await bare.searched();
});

test('a note is settled at the database it was made at: a run that finds the store reading another asks that one nothing', async (t) => {
  const ctx = await published(t);
  const lost = cutWhere(isMint, 'after', { times: 1 });
  await ctx.failing(ctx.run({ fetch: lost.fetch }), /is not known/);
  const note = await ctx.noted();
  assert.match(note.open.store, /^[0-9a-f]{12}$/);
  // The store's Worker now reads another database (a person moved it).
  const { makeStore } = outside;
  const moved = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const otherId = randomBytes(16).toString('hex');
  ctx.fake.addDatabase(otherId, moved.db);
  ctx.fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: otherId }] });
  const before = ctx.queries().length;
  await ctx.failing(ctx.run(), /^An earlier run of this step for site "sample-site" was cut off, and it had asked another lead store than the one this run reaches \(another database, or another address\)\./);
  assert.equal(ctx.queries().length, before, 'the other database was asked nothing');
  assert.deepEqual(await ctx.noted(), note);
  assert.equal(moved.db.peek('SELECT count(*) AS n FROM tokens')[0].n, 0);
  await ctx.searched();
});

// ---- Its client, alone ----------------------------------------------------

test('the database\'s client alone: it finds the database before it asks it anything, does the five things, and gives Cloudflare\'s refusal as the store\'s kind', async (t) => {
  const ctx = await setUpDatabase(t);
  const client = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: ctx.fake.apiBase, transport: createFetchTransport({ env: ctx.env, fetch: ctx.watched(), sleep: noWait }) });
  const store = createLeadStoreDatabase({ client, accountId: ctx.settings.accountId, storeWorker: STORE, makeToken: (scope) => outside.randomToken(scope) });
  assert.equal(await store.getSite(SITE), null);
  assert.deepEqual(
    ctx.wire.map((entry) => `${entry.method} ${pathOf(entry.url).replace(/^.*\/accounts\/[0-9a-f]+/, '')}`),
    [`GET /workers/scripts/${STORE}/deployments`, `GET /workers/workers/${STORE}/versions/${ctx.storeVersion}`, `POST /d1/database/${ctx.databaseId}/query`],
  );
  assert.deepEqual(await store.listTokens(SITE), []);
  await assert.rejects(store.mintWriteToken(SITE, 'go-live x'), (error) => error instanceof LeadStoreError && error.status === 404 && storeCertainlyRefused(error) && /has no site "sample-site", so no token was made/.test(error.message));
  assert.deepEqual(await store.putSite(SITE, AT_STORE), { added: true });
  assert.deepEqual(await store.putSite(SITE, AT_STORE), { added: false });
  const made = await store.mintWriteToken(SITE, 'go-live x');
  ctx.given.push(made.token);
  assert.deepEqual(await store.listTokens(SITE), [{ id: made.id, scope: 'write', label: 'go-live x', revoked: false }]);
  assert.equal(await store.revokeToken(SITE, made.id), true);
  assert.equal(await store.revokeToken(SITE, made.id), false);
  await assert.rejects(store.revokeToken(SITE, '../x'), /twelve hexadecimal characters/);
  // A database that Cloudflare does not have: its refusal, with its status.
  const lost = createLeadStoreDatabase({
    client: { ...client, versionBindings: async () => [{ name: 'DB', type: 'd1', database: 'f'.repeat(32) }], currentDeployment: client.currentDeployment },
    accountId: ctx.settings.accountId,
    storeWorker: STORE,
  });
  await assert.rejects(lost.getSite(SITE), (error) => error instanceof LeadStoreError && error.status === 404 && /The database could not be found/.test(error.message));
  await ctx.searched({ anyFiles: false });
});
