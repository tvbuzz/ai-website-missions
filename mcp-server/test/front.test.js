// The hosted shape, all on this machine: the front (front/front.js) as the
// one public address, holding the database and the file storage; the server
// started with its hosted settings (src/hosted.js), reaching both only
// through the front; the check service (src/checker.js) behind the front;
// the go-live module against its stand-in for Cloudflare; and a mailer that
// keeps its mail. A client signs in by mail, edits, previews, publishes and
// takes it back, and nothing of one client's reaches another's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { handleFront } from '../../front/front.js';
import { startServer } from '../src/server.js';
import { hostedOptions } from '../src/hosted.js';
import { checkService, remoteCheck } from '../src/checker.js';
import { localDatabase, remoteDatabase, migrate } from '../src/db.js';
import { folderBucket, remoteBucket } from '../src/bucket.js';
import { memoryMailer } from '../src/mail.js';
import { seedSite, goLive } from '../src/admin.js';
import { Sites } from '../src/store.js';
import { Auth } from '../src/auth.js';
import { buildOnlyCheck } from '../src/build.js';
import { buildVersion } from '../src/jobs.js';
import { createRequire } from 'node:module';
import { pack, unpack, PackError } from '../src/pack.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { tmp, rm, tool, mcp, pkce, SAMPLE } from './helpers.js';

const secret = () => crypto.randomBytes(24).toString('base64url');

// The check service's check in most of these tests: the build alone, from the
// folder it was sent. A browser for each test would prove nothing new about
// the boundary; the last test runs the full check through the service once.
const buildCheck = async (store, n) => {
  const b = await buildVersion(store, n);
  return b.ok
    ? { ran: true, passed: true, kind: 'build-only', summary: `${b.manifest.pages.length} pages built.`, problems: [], dir: b.dir, outDir: b.outDir, manifest: b.manifest }
    : { ran: true, passed: false, kind: 'build-only', summary: 'The site does not build.', problems: b.problems, dir: null, outDir: null, manifest: null };
};
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }

// A Node server that hands each request to a fetch-style handler, as the
// platform would hand it to a Worker or a container. `ip` is the address the
// platform would say the caller has.
async function serve(handler, { ip = () => '198.51.100.7' } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const headers = new Headers(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
      headers.set('cf-connecting-ip', ip(req));
      const response = await handler(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: hasBody ? req : undefined, duplex: 'half' }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) { res.writeHead(500).end(String(e?.stack || e)); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// Everything at once. `check` is how the check service checks (the build alone
// here: a browser for each test would prove nothing new about the boundary).
async function hostedWorld() {
  const dir = tmp('hosted-');
  const key = madeUpKey();
  const account = crypto.randomBytes(16).toString('hex');
  const fake = await startFakeCloudflare({ apiToken: key, accountId: account });
  const env = {
    FRONT_SECRET: secret(), INTERNAL_SECRET: secret(), CHECK_SECRET: secret(),
    DB: await localDatabase(path.join(dir, 'd1.db')), FILES: folderBucket(path.join(dir, 'r2')),
  };
  const checker = checkService({ dir: path.join(dir, 'check-service'), secret: env.CHECK_SECRET, check: buildCheck });
  let serverUrl = null;
  const front = await serve((request) => handleFront(request, env, {
    toServer: (r) => fetch(new URL(new URL(r.url).pathname + new URL(r.url).search, serverUrl), { method: r.method, headers: r.headers, body: r.body, redirect: 'manual', duplex: 'half' }),
    toChecker: (r) => checker(r),
  }));
  const mailer = memoryMailer();
  const options = await hostedOptions({
    PUBLIC_URL: front.url, FRONT_SECRET: env.FRONT_SECRET, INTERNAL_URL: front.url, INTERNAL_SECRET: env.INTERNAL_SECRET,
    CLOUDFLARE_ACCOUNT_ID: account, WORKERS_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key,
  }, { mailer, apiBase: fake.apiBase, publisherFetch: localOnlyFetch, sleep: noWait });
  const server = await startServer({ dataDir: path.join(dir, 'container'), ...options, host: '127.0.0.1' });
  serverUrl = `http://127.0.0.1:${server.port}`;
  // Two clients, set up the way the studio would: through the same database and storage.
  for (const id of ['north', 'south']) {
    const store = await seedSite(server, { id, account: `acct-${id}`, accountName: `Larkfield ${id}`, email: `${id}@example.test`, from: SAMPLE, name: `Larkfield ${id}` });
    await goLive({ store, publisher: server.publisher, check: options.check });
  }
  const viaFront = { url: front.url, mcpUrl: `${front.url}/mcp`, port: null };
  // close() ends whichever server is current: a test may start it again.
  const world = {
    dir, env, fake, front, server, viaFront, mailer, options,
    close: async () => { await world.server.close(); await front.close(); await fake.close(); env.DB.close(); rm(dir); },
  };
  return world;
}

// A client's sign-in, through the front, from the assistant's registration to its token.
async function signIn(h, email, site) {
  const form = (url, fields) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  const field = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
  const callback = 'https://claude.ai/api/mcp/auth_callback';
  const client = await (await fetch(`${h.front.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [callback] }) })).json();
  const { verifier, challenge } = pkce();
  const u = new URL(`${h.front.url}/authorize`);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, state: 's', code_challenge: challenge, code_challenge_method: 'S256', resource: `${h.front.url}/mcp`, scope: 'site:read site:write site:publish' })) u.searchParams.set(k, v);
  const request = field(await (await fetch(u)).text(), 'request');
  await form(`${h.front.url}/authorize/email`, { request, email });
  const consent = await (await form(`${h.front.url}/authorize/code`, { request, code: h.mailer.lastCode(email) })).text();
  const body = new URLSearchParams({ request, ticket: field(consent, 'ticket'), site, decision: 'allow' });
  for (const s of ['site:write', 'site:publish']) body.append('scope', s);
  const back = await fetch(`${h.front.url}/authorize/decision`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const code = new URL(back.headers.get('location')).searchParams.get('code');
  const tokens = await (await form(`${h.front.url}/token`, { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: callback, code_verifier: verifier, resource: `${h.front.url}/mcp` })).json();
  return { tokens, consent };
}

test('the hosted shape on one machine: sign in by mail, edit, preview, publish and take back, all through the front', async () => {
  const h = await hostedWorld();
  try {
    // The server takes nothing that did not come through the front.
    const direct = await fetch(`http://127.0.0.1:${h.server.port}/.well-known/oauth-protected-resource`);
    assert.equal(direct.status, 403);
    // Through the front, the sign-in service is found at the public address.
    const meta = await (await fetch(`${h.front.url}/.well-known/oauth-authorization-server`)).json();
    assert.equal(meta.issuer, h.front.url);

    const { tokens, consent } = await signIn(h, 'north@example.test', 'north');
    assert.match(consent, /Larkfield north/);
    assert.equal(consent.includes('Larkfield south'), false);
    assert.ok(tokens.access_token, JSON.stringify(tokens));

    const t = tokens.access_token;
    const site = await tool(h.viaFront, t, 'get_site');
    assert.equal(site.data.name, 'Larkfield Energy Audits');
    assert.equal((await tool(h.viaFront, t, 'edit_page', { path: '/about/', eyebrow: 'Hosted and previewed' })).isError, false);
    const preview = await tool(h.viaFront, t, 'preview');
    assert.equal(preview.isError, false, preview.said);
    assert.equal(preview.data.check.passed, true);
    assert.match(preview.data.preview_address, /^https:\/\/[0-9a-f]{8}-aiwp-[0-9a-f]{32}\.fake-team\.workers\.dev\/$/);
    assert.match(await (await h.fake.siteFetch(`${preview.data.preview_address}about/`)).text(), /Hosted and previewed/);
    const published = await tool(h.viaFront, t, 'publish', { version: 2 });
    assert.equal(published.isError, false, published.said);
    const live = published.data.live_copy_address;
    assert.match(await (await h.fake.siteFetch(`${live}about/`)).text(), /Hosted and previewed/);
    const back = await tool(h.viaFront, t, 'undo', { to_version: 1, make_live: true });
    assert.equal(back.isError, false, back.said);
    assert.doesNotMatch(await (await h.fake.siteFetch(`${live}about/`)).text(), /Hosted and previewed/);

    // What the server keeps is in the front's database and storage, not in its container.
    const versions = (await h.env.DB.prepare('SELECT COUNT(*) AS n FROM versions WHERE site = ?').bind('north').first()).n;
    assert.equal(versions, 3);
    assert.ok((await h.env.FILES.list({ prefix: 'publisher/north/' })).objects.some((o) => o.key === 'publisher/north/record.json'));
    assert.ok((await h.env.FILES.list({ prefix: 'sites/north/blobs/' })).objects.length > 10);

    // The other client's site is as it was, and this token does not reach it.
    const southLive = await h.server.publisher.liveUrl('south');
    assert.doesNotMatch(await (await h.fake.siteFetch(`${southLive}about/`)).text(), /Hosted and previewed/);
    const other = await signIn(h, 'south@example.test', 'south');
    assert.equal((await tool(h.viaFront, other.tokens.access_token, 'get_history')).data.versions.length, 1);
  } finally { await h.close(); }
});

test('a server restarted with an empty disk carries on from the database and storage alone', async () => {
  const h = await hostedWorld();
  try {
    const { tokens } = await signIn(h, 'north@example.test', 'north');
    assert.equal((await tool(h.viaFront, tokens.access_token, 'edit_page', { path: '/about/', eyebrow: 'Before the restart' })).isError, false);
    await h.server.close();
    rm(path.join(h.dir, 'container'));
    const again = await startServer({ dataDir: path.join(h.dir, 'container'), ...h.options, host: '127.0.0.1', port: h.server.port });
    h.server = again;
    // The same token, the same draft, the same live site.
    const history = await tool(h.viaFront, tokens.access_token, 'get_history');
    assert.equal(history.data.versions.length, 2);
    assert.equal(history.data.live_version, 1);
    assert.match((await tool(h.viaFront, tokens.access_token, 'get_page', { path: '/about/' })).said, /Before the restart/);
  } finally { await h.close(); }
});

// The other half of the crash window: the publisher made version 2 live and
// the server stopped before the site's live log said so. The next start reads
// what is live, and the log follows; the client then sees version 2 as live.
test('a server that stopped between going live and writing it down: the next start puts the live log in step', async () => {
  const h = await hostedWorld();
  try {
    const { tokens } = await signIn(h, 'north@example.test', 'north');
    assert.equal((await tool(h.viaFront, tokens.access_token, 'edit_page', { path: '/about/', eyebrow: 'Live before the stop' })).isError, false);
    assert.equal((await tool(h.viaFront, tokens.access_token, 'preview')).isError, false);
    // What publish does up to the stop: the host makes version 2 live; the log is not written.
    await h.server.publisher.makeLive('north', 2);
    await h.server.close();
    rm(path.join(h.dir, 'container'));
    h.server = await startServer({ dataDir: path.join(h.dir, 'container'), ...h.options, host: '127.0.0.1', port: h.server.port });
    const history = await tool(h.viaFront, tokens.access_token, 'get_history');
    assert.equal(history.data.live_version, 2);
    const store = await h.server.sites.open('north');
    assert.deepEqual([store.live().version, store.live().how], [2, 'recovered']);
    // The rest goes on from there: version 1 is the one to go back to.
    const back = await tool(h.viaFront, tokens.access_token, 'undo', { to_version: 1, make_live: true });
    assert.equal(back.isError, false, back.said);
    const page = await h.fake.siteFetch(`${await h.server.publisher.liveUrl('north')}about/`);
    assert.doesNotMatch(await page.text(), /Live before the stop/);
  } finally { await h.close(); }
});

test('the front: only it sets who the caller is, and its inner doors open for its secret only', async () => {
  const h = await hostedWorld();
  try {
    // A caller who sends the front's headers itself gets its own address counted, not the one it claims.
    const seen = [];
    const env = { ...h.env };
    const front = await serve((request) => handleFront(request, env, { toServer: async (r) => { seen.push([r.headers.get('x-caller-address'), r.headers.get('x-front-secret') === env.FRONT_SECRET]); return new Response('ok'); } }), { ip: () => '203.0.113.9' });
    try {
      await fetch(`${front.url}/mcp`, { method: 'POST', headers: { 'x-caller-address': '192.0.2.1', 'x-front-secret': 'guess' }, body: '{}' });
      assert.deepEqual(seen, [['203.0.113.9', true]]);
      // The inner doors: without the secret, they are not there.
      for (const [p, init] of [['/_internal/db', { method: 'POST', body: JSON.stringify({ op: 'all', statements: [{ sql: 'SELECT * FROM grants', params: [] }] }) }], ['/_internal/bucket/sites/north/blobs/x', {}], ['/_internal/bucket?prefix=sites/', {}], ['/_internal/check', { method: 'POST', body: 'x' }]]) {
        for (const auth of [null, 'Bearer wrong', `Bearer ${env.FRONT_SECRET}`]) {
          const r = await fetch(`${front.url}${p}`, { ...init, headers: auth ? { authorization: auth } : {} });
          assert.equal(r.status, 404, `${p} ${auth}`);
        }
      }
      assert.equal(seen.length, 1, 'no inner call reached the server');
    } finally { await front.close(); }
    // With the secret, a database call is answered, and a bad one is refused as the caller's.
    const db = remoteDatabase({ url: h.front.url, secret: h.env.INTERNAL_SECRET });
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sites').first()).n, 2);
    await assert.rejects(() => db.prepare('SELECT * FROM sites WHERE nowhere = 1').all(), /no such column/);
    // The route takes the server's own kinds of statement and nothing else:
    // no plain SQL, no SQLite's own tables, no second statement, no schema
    // change but the schema's own. (At ca5cc05 each of these ran.)
    const call = (op, sql) => fetch(`${h.front.url}/_internal/db`, { method: 'POST', headers: { authorization: `Bearer ${h.env.INTERNAL_SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ op, statements: [{ sql, params: [] }] }) });
    for (const [op, sql] of [
      ['exec', 'CREATE TABLE stolen (x)'],
      ['all', 'SELECT name, sql FROM sqlite_master'],
      ['run', 'DROP TABLE grants'],
      ['run', 'PRAGMA writable_schema = 1'],
      ['all', "SELECT * FROM sites; DELETE FROM grants"],
      ['run', "ATTACH DATABASE 'x.db' AS x"],
      ['run', 'CREATE TRIGGER t AFTER INSERT ON sites BEGIN DELETE FROM grants; END'],
      ['all', 'SELECT * FROM sites, pragma_table_info(\'sites\')'],
      // Found by the second look at a2c74a7: a comma join, or a name in
      // quotes, passed the check of table names.
      ['all', 'SELECT * FROM sites, json_each(\'[1]\')'],
      ['all', 'SELECT * FROM sites AS s, json_tree(\'{}\')'],
      ['all', 'SELECT * FROM "sites"'],
      ['all', 'SELECT * FROM sites JOIN `json_each`(\'[1]\')'],
      ['all', 'SELECT * FROM [sites]'],
    ]) {
      const r = await call(op, sql);
      assert.equal(r.status, 400, `${op} ${sql}`);
      assert.match((await r.json()).error, /Not a (database call|statement this route takes)/);
    }
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM grants').first()).n >= 0, true, 'the tables are all still there');
    const bucket = remoteBucket({ url: h.front.url, secret: h.env.INTERNAL_SECRET });
    await assert.rejects(() => bucket.get('../escape'), /not a key/);
    const r = await fetch(`${h.front.url}/_internal/bucket/sites%2F..%2F..%2Fescape`, { headers: { authorization: `Bearer ${h.env.INTERNAL_SECRET}` } });
    assert.equal(r.status, 400);
    // A key that is not even a name (a lone %) is refused as the caller's (a 500 at ca5cc05).
    const odd = await fetch(`${h.front.url}/_internal/bucket/sites%2Fnorth%2F%E0%A4%A`, { headers: { authorization: `Bearer ${h.env.INTERNAL_SECRET}` } });
    assert.equal(odd.status, 400);
  } finally { await h.close(); }
});

test('the check service: one check at a time, its secret only, its folders gone after, and a pass needs a build', async () => {
  const dir = tmp('check-service-');
  const key = secret();
  let release;
  const gate = new Promise((r) => { release = r; });
  let started = 0;
  const service = checkService({ dir: path.join(dir, 'svc'), secret: key, check: async (store, n) => { started += 1; await gate; return buildCheck(store, n); } });
  const svc = await serve(service);
  try {
    const site = path.join(dir, 'site');
    fs.cpSync(SAMPLE, site, { recursive: true });
    const store = { materialize: (n, to) => fs.cpSync(site, to, { recursive: true }) };
    const check = remoteCheck({ url: svc.url, secret: key, scratchDir: dir });
    const first = check(store, 1);
    while (!started) await new Promise((r) => setTimeout(r, 10));
    // From this server, a second check waits for its turn and is not sent yet.
    const queued = check(store, 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(started, 1, 'the second check of the same server waits for the first');
    // A second server's check, sent while the service is at work, is told it is busy.
    const second = await remoteCheck({ url: svc.url, secret: key, scratchDir: dir })(store, 1);
    assert.equal(second.ran, false);
    assert.match(second.summary, /busy/);
    rm(second.dir);
    release();
    const r = await first;
    assert.equal(r.passed, true, r.summary);
    const after = await queued;
    assert.equal(after.passed, true, after.summary);
    assert.equal(started, 2);
    rm(after.dir);
    assert.ok(fs.existsSync(path.join(r.outDir, 'public', 'index.html')));
    // The build's own note on its folder stays where it was written.
    assert.equal(fs.existsSync(path.join(r.outDir, '.ai-website-build')), false);
    assert.ok(fs.existsSync(path.join(r.outDir, 'worker', 'lead-handler.js')));
    assert.equal(r.manifest.pages.length > 3, true);
    rm(r.dir);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'svc')).filter((f) => f !== 'runs'), [], 'the job\'s folder is gone');
    // The wrong secret: no check.
    const wrong = await remoteCheck({ url: svc.url, secret: secret(), scratchDir: dir })(store, 1);
    assert.equal(wrong.ran, false);
    assert.equal(wrong.fault.status, 401);
    rm(wrong.dir);
    // A service that cannot be reached: no check, and no pass.
    const gone = await remoteCheck({ url: 'http://127.0.0.1:9', secret: key, scratchDir: dir })(store, 1);
    assert.equal(gone.passed, false);
    rm(gone.dir);
  } finally { await svc.close(); rm(dir); }
});

// The preview's note that it drew a post's share picture (build.js) comes back
// from the check service too, as it does from a check on the same machine.
test('the check service sends back which share pictures the check drew', async () => {
  const dir = tmp('check-service-');
  const key = secret();
  const svc = await serve(checkService({ dir: path.join(dir, 'svc'), secret: key, check: async (store, n) => ({ ...(await buildCheck(store, n)), drawn: ['a-post-written-today'] }) }));
  try {
    const site = path.join(dir, 'site');
    fs.cpSync(SAMPLE, site, { recursive: true });
    const r = await remoteCheck({ url: svc.url, secret: key, scratchDir: dir })({ materialize: (n, to) => fs.cpSync(site, to, { recursive: true }) }, 1);
    assert.equal(r.passed, true, r.summary);
    assert.deepEqual(r.drawn, ['a-post-written-today']);
    rm(r.dir);
  } finally { await svc.close(); rm(dir); }
});

// The photos' smaller copies that the check drew come back beside the verdict,
// for the preview's record to keep (build.js, photoCopiesOf); a name the
// service sends that is not a copy's is dropped, and so is a file it sent none of.
test('the check service sends back the photos\' smaller copies the check drew', async () => {
  const dir = tmp('check-service-');
  const key = secret();
  const copy = crypto.randomBytes(900);
  const svc = await serve(checkService({ dir: path.join(dir, 'svc'), secret: key, check: async (store, n) => {
    const r = await buildCheck(store, n);
    const file = path.join(r.dir, 'drawn-field-640w.JPG');
    fs.writeFileSync(file, copy);
    return { ...r, copies: [{ name: 'img/field-640w.JPG', file }, { name: 'img/gone-640w.jpg', file: path.join(r.dir, 'none.jpg') }] };
  } }));
  try {
    const site = path.join(dir, 'site');
    fs.cpSync(SAMPLE, site, { recursive: true });
    const r = await remoteCheck({ url: svc.url, secret: key, scratchDir: dir })({ materialize: (n, to) => fs.cpSync(site, to, { recursive: true }) }, 1);
    assert.equal(r.passed, true, r.summary);
    assert.deepEqual(r.copies.map((c) => c.name), ['img/field-640w.JPG']);
    assert.deepEqual(fs.readFileSync(r.copies[0].file), copy);
    assert.ok(r.copies[0].file.startsWith(r.dir), 'the copy is in the check\'s own folder, which the caller removes');
    rm(r.dir);
  } finally { await svc.close(); rm(dir); }
});

test('a packed folder unpacks to the same files, and a pack that climbs out is refused', () => {
  const dir = tmp('pack-');
  try {
    const back = path.join(dir, 'back');
    unpack(pack(SAMPLE), back);
    const list = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => { const file = path.join(f.parentPath ?? f.path, f.name); return `${path.relative(d, file)} ${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`; }).sort();
    assert.deepEqual(list(back), list(SAMPLE));
    for (const bad of ['../x', 'a/../../x', '/etc/x', 'a//b', '.', '..', '.hidden/x']) {
      assert.throws(() => unpack(pack(null, { extra: [[bad, 'x']] }), path.join(dir, `bad-${crypto.randomBytes(3).toString('hex')}`)), /not a name/, bad);
    }
    assert.throws(() => unpack(Buffer.from([0, 0, 0, 9, 65]), path.join(dir, 'short')), /cut short/);
    // A name that is a file and a folder in one pack is the pack's fault (a 500 at ca5cc05).
    assert.throws(() => unpack(pack(null, { extra: [['a', 'x'], ['a/b', 'y']] }), path.join(dir, 'clash')), (e) => e instanceof PackError && /file and a folder/.test(e.message));
    assert.throws(() => unpack(pack(null, { extra: [['a', 'x'], ['a', 'y']] }), path.join(dir, 'twice')), (e) => e instanceof PackError);
  } finally { rm(dir); }
});

test('the full check, browser and all, runs in the check service and its build comes back', { skip: chromium ? false : 'Playwright with Chromium is not installed here', timeout: 300000 }, async () => {
  const dir = tmp('check-full-');
  const key = secret();
  const svc = await serve(checkService({ dir: path.join(dir, 'svc'), secret: key }));
  try {
    const store = { materialize: (n, to) => fs.cpSync(SAMPLE, to, { recursive: true }) };
    const r = await remoteCheck({ url: svc.url, secret: key, scratchDir: dir })(store, 1);
    assert.equal(r.ran, true, r.summary);
    assert.equal(r.kind, 'full');
    assert.equal(typeof r.passed, 'boolean');
    if (r.passed) assert.ok(fs.existsSync(path.join(r.outDir, 'public', 'index.html')));
    rm(r.dir);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'svc', 'runs')), [], 'the check\'s folder is gone');
  } finally { await svc.close(); rm(dir); }
});

// The route's list of tables is the schema's: a table added to one and not
// the other would be refused on the host and nowhere else.
test('the database route knows every table of the schema, and only those', async () => {
  const { SCHEMA } = await import('../src/db.js');
  const { TABLES } = await import('../src/answers.js');
  const made = [...SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...made].sort(), [...TABLES].sort());
});
