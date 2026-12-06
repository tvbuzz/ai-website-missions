// What one request, and one caller, may cost the server.
//
// One process serves every site, so what one request costs is every client's
// wait, and what callers with no sign-in can make it hold or write is every
// client's memory and disk. Each test here is one such cost that was measured
// and then bounded (the read-me, "Limits on what one request and one caller
// cost"); each fails when its mend is taken out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { world, tool, mcp, pkce, SAMPLE, META, MODERN } from './helpers.js';
import { markdownText } from '../src/text.js';
import { findPost, readSite } from '../src/content.js';
import { seedSite } from '../src/admin.js';
import { buildOnlyCheck, runCheck } from '../src/build.js';

const WORDS = 'Plain words that make a post long enough to be taken as an article by the server. '.repeat(6);
const article = (title, body) => ({ title, description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body });
const seconds = (since) => (Date.now() - since) / 1000;
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const register = (w, body, headers = {}) => fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const authorizeUrl = (w, clientId) => {
  const u = new URL(`${w.server.url}/authorize`);
  const { challenge } = pkce();
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: CLAUDE, state: 's', code_challenge: challenge, code_challenge_method: 'S256', resource: w.server.mcpUrl })) u.searchParams.set(k, v);
  return u;
};
// What the sign-in service holds, read from its database.
const rows = (w, sql) => w.server.db.prepare(sql).allNow().results;
const pendingCount = (w) => rows(w, 'SELECT key FROM pending').length;
const clientIds = (w) => rows(w, 'SELECT client_id FROM clients').map((r) => r.client_id);
const logLines = (w) => fs.readFileSync(path.join(w.dataDir, 'server.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A request written by hand: its head, part of a body, then nothing for as
// long as the test lets it. Comes back with what the server said, or how the
// connection ended, within `ms`.
function rawRequest(w, head, body = '', ms = 5000, from = undefined) {
  return new Promise((resolve) => {
    const socket = net.connect({ port: w.server.port, host: '127.0.0.1', ...(from ? { localAddress: from } : {}) });
    let got = '';
    const started = Date.now();
    const done = (how) => { clearTimeout(timer); socket.destroy(); resolve({ how, got, status: Number(/^HTTP\/1\.1 (\d{3})/.exec(got)?.[1]) || null, seconds: seconds(started) }); };
    const timer = setTimeout(() => done('no answer'), ms);
    socket.on('data', (c) => { got += c; });
    socket.on('end', () => done('ended'));
    socket.on('error', () => done('error'));
    socket.on('connect', () => socket.write(`${head}\r\n\r\n${body}`));
  });
}

// ---- what one request may cost ------------------------------------------------

test('a text of emphasis marks that are never closed is refused within a few seconds, and nothing is stored', async () => {
  // Each "*" opens an emphasis that is never closed, and the library looks for
  // its end again from every one: this text took 35 seconds to read once, and
  // a change reads it twice. One reading may take read-seconds (2).
  const w = await world();
  try {
    const before = (await tool(w.server, w.north, 'get_history', {})).data.draft_version;
    const started = Date.now();
    const r = await tool(w.server, w.north, 'save_post', article('Never closed', `${WORDS}\n\n${'*a['.repeat(19000)}`));
    assert.equal(r.isError, true);
    assert.match(r.said, /^Nothing was changed: reading one of the texts sent took longer than the 2 seconds the server allows for reading one text\./);
    assert.ok(seconds(started) < 6, `the refusal came after ${seconds(started)} s`);
    assert.equal((await tool(w.server, w.north, 'get_history', {})).data.draft_version, before, 'something was stored');
    assert.deepEqual(fs.readdirSync(path.join(w.dataDir, 'work')), [], 'the reading left a folder behind');
    assert.match(fs.readFileSync(path.join(w.dataDir, 'server.log'), 'utf8'), /"limit":"read-seconds","is":2/);
    // The same site's next change goes through.
    assert.equal((await tool(w.server, w.north, 'save_post', article('Closed', `${WORDS}\n\nWith *emphasis* that is closed.`))).isError, false);
  } finally { await w.close(); }
});

test('a text stored before the limit, slow to read, is refused within the limit each time it is read', async () => {
  // Stored by a server with generous limits (a stand-in for a text stored
  // before this limit existed), then read by one with a short one.
  const slow = `${WORDS}\n\n${'*a['.repeat(4000)}`;
  let w = await world({ limits: { readSeconds: 60, workSeconds: 60 } });
  const dataDir = w.dataDir;
  let slug;
  try {
    const saved = await tool(w.server, w.north, 'save_post', article('Slow to read', slow));
    assert.equal(saved.isError, false, saved.said);
    slug = saved.data.slug;
  } finally { await w.server.close(); }
  const { startServer } = await import('../src/server.js');
  const server = await startServer({ dataDir, check: buildOnlyCheck, limits: { readSeconds: 0.05 } });
  try {
    const token = (await server.auth.issueDirect({ account: 'acct-north', site: 'north' })).access_token;
    const started = Date.now();
    const r = await tool(server, token, 'get_post', { slug });
    assert.equal(r.isError, true);
    assert.match(r.said, /took longer than the 0\.05 seconds the server allows for reading one text/);
    assert.ok(seconds(started) < 3, `the refusal came after ${seconds(started)} s`);
    // An ordinary post of the same site is read as before.
    assert.equal((await tool(server, token, 'get_post', { slug: readSite(w.stores.north, w.stores.north.head()).posts.find((p) => p.slug !== slug).slug })).isError, false);
  } finally { await server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a run of 59,000 spaces is read in a moment, where it took seconds', () => {
  const started = Date.now();
  const s = markdownText(`${WORDS}\n\n${' '.repeat(59000)}x  \nend \t`, 'body');
  assert.ok(seconds(started) < 0.5, `it took ${seconds(started)} s`);
  assert.ok(s.endsWith('x\nend'), 'spaces at the ends of lines are still taken off');
  assert.ok(s.includes(`${' '.repeat(59000)}x`), 'spaces inside a line are kept');
});

test('a post address of 100,000 slashes is looked up in a moment, where it took seconds', () => {
  const site = { settings: { origin: 'https://larkfield.example' }, articlesPath: '/articles/', posts: [{ slug: 'spring' }] };
  const started = Date.now();
  assert.equal(findPost(site, `x${'/'.repeat(100000)}x`), null);
  assert.ok(seconds(started) < 0.2, `it took ${seconds(started)} s`);
  for (const ref of ['spring', '/articles/spring/', 'https://larkfield.example/articles/spring/', '//spring//']) assert.equal(findPost(site, ref)?.slug, 'spring', ref);
});

test('the time refusal says "1 second" at a limit of one', async () => {
  const w = await world({ limits: { workSeconds: 1, readSeconds: 60 } });
  try {
    const r = await tool(w.server, w.north, 'save_post', article('Slow', `${WORDS}\n\n${'*a['.repeat(7000)}`));
    assert.equal(r.isError, true);
    assert.match(r.said, /longer than the 1 second the server allows/);
  } finally { await w.close(); }
});

// ---- what a request may make the server hold ---------------------------------

test('a request with no sign-in may send 16 KB; more is refused on arrival and not read', async () => {
  const w = await world();
  try {
    const big = await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CLAUDE], pad: 'x'.repeat(100 * 1024) }) });
    assert.equal(big.status, 413);
    // Said to be large, and never sent: refused at once, not waited for.
    const r = await rawRequest(w, `POST /register HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1900000`, '{"redirect');
    assert.equal(r.status, 413, r.how);
    assert.ok(r.seconds < 2);
    // A signed-in call of ordinary size is not touched.
    assert.equal((await mcp(w.server, w.north, 'tools/list')).status, 200);
  } finally { await w.close(); }
});

test('a call whose sign-in ran out, was withdrawn or is missing is told to sign in again, whatever its size', async () => {
  // An assistant renews its sign-in only when told "sign in again" (401 with
  // its challenge); told "too large", a long post sent an hour after the last
  // call would fail for a false reason.
  const w = await world();
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_post', arguments: article('Long', `${WORDS}\n\n${'More plain words. '.repeat(1700)}`) } });
    assert.ok(body.length > 30 * 1024);
    const call = (token) => fetch(w.server.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body });
    const ranOut = (await w.server.auth.issueDirect({ account: 'acct-north', site: 'north', seconds: -1 })).access_token;
    const withdrawn = await w.server.auth.issueDirect({ account: 'acct-north', site: 'north' });
    await w.server.auth.revokeGrant(withdrawn.grant.id);
    for (const [label, token, error] of [['ran out', ranOut, 'invalid_token'], ['withdrawn', withdrawn.access_token, 'invalid_token'], ['made up', `at_${'x'.repeat(40)}`, 'invalid_token'], ['none sent', null, null]]) {
      const r = await call(token);
      assert.equal(r.status, 401, label);
      const challenge = r.headers.get('www-authenticate') || '';
      assert.match(challenge, /^Bearer /, label);
      assert.match(challenge, /resource_metadata="/, label);
      if (error) assert.match(challenge, new RegExp(`error="${error}"`), label);
      else assert.doesNotMatch(challenge, /error=/, label);
      assert.equal((await r.json()).error.code, -32600, label);
    }
    // The same call with a sign-in that holds goes through.
    assert.equal((await call(w.north)).status, 200);
    // Said to be past 1 MB with no sign-in: told at once, and the connection closed, not waited for.
    const r = await rawRequest(w, `POST /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${ranOut}\r\nContent-Type: application/json\r\nContent-Length: 1900000`, '{"json');
    assert.equal(r.status, 401, r.how);
    assert.match(r.got, /www-authenticate: Bearer /i);
    assert.equal(r.how, 'ended');
    assert.ok(r.seconds < 2);
  } finally { await w.close(); }
});

test('a body sent with no sign-in that holds is let go as it arrives: the server holds none of it', async () => {
  // bodies-held 1 MB: were these four bodies held, the last would be refused,
  // and the signed-in call after them too.
  const w = await world({ limits: { bodiesHeld: 1024 * 1024 } });
  try {
    const head = (token, n) => `POST /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${n}`;
    const ranOut = (await w.server.auth.issueDirect({ account: 'acct-north', site: 'north', seconds: -1 })).access_token;
    // Four bodies of 300 KB, each sent all but its last byte, then held open.
    const open = [1, 2, 3, 4].map(() => rawRequest(w, head(ranOut, 300 * 1024), 'x'.repeat(300 * 1024 - 1), 1500));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await mcp(w.server, w.north, 'tools/list')).status, 200, 'a signed-in call was kept out');
    for (const r of await Promise.all(open)) assert.equal(r.how, 'no answer', 'an unfinished body was answered before its end');
    // Finished, it is told to sign in again.
    const whole = await rawRequest(w, head(ranOut, 300 * 1024), 'x'.repeat(300 * 1024));
    assert.equal(whole.status, 401, whole.how);
  } finally { await w.close(); }
});

test('callers with no sign-in, from many addresses and at any address, hold no more than their own share of the bodies', async () => {
  // bodies-held 1 MB, of which callers with no sign-in may hold 256 KB together.
  // Eighty bodies of 15 KB, each held open short of its end, from forty
  // addresses, to the sign-in token address: 1.2 MB, were they all let in.
  const w = await world({ limits: { bodiesHeld: 1024 * 1024, bodiesUnsigned: 256 * 1024 } });
  try {
    const head = `POST /token HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${15 * 1024}`;
    const open = [];
    for (let a = 2; a < 42; a++) for (let k = 0; k < 2; k++) open.push(rawRequest(w, head, 'x'.repeat(15 * 1024 - 1), 2500, `127.0.0.${a}`));
    await new Promise((r) => setTimeout(r, 600));
    // A signed-in call of 500 KB is still taken in whole while they are held.
    const big = await mcp(w.server, w.north, 'tools/list', { cursor: 'x'.repeat(500 * 1024) });
    assert.notEqual(big.status, 503, big.text);
    assert.doesNotMatch(String(big.text), /as many requests as it holds/);
    const all = await Promise.all(open);
    const refused = all.filter((r) => r.status === 503).length;
    const held = all.filter((r) => r.how === 'no answer').length;
    assert.ok(held * 15 <= 256, `${held} bodies of 15 KB were held`);
    assert.ok(refused >= 80 - Math.floor(256 / 15), `${refused} were told to try again`);
  } finally { await w.close(); }
});

test('request bodies held at once have a ceiling, and one caller may hold an eighth of it', async () => {
  // bodies-held 8 MB: one caller may hold 1 MB while its bodies arrive.
  const w = await world({ limits: { bodiesHeld: 8 * 1024 * 1024 } });
  try {
    const head = (n) => `POST /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${w.north}\r\nContent-Type: application/json\r\nContent-Length: ${n}`;
    const first = rawRequest(w, head(1000000), 'x'.repeat(700000), 4000);
    await new Promise((r) => setTimeout(r, 300));
    const second = await rawRequest(w, head(1000000), 'x'.repeat(700000), 4000);
    assert.equal(second.status, 503, `the second body was ${second.how}`);
    assert.equal((await first).how, 'no answer', 'the first body is still let in');
    // Another caller is not kept out by the first.
    assert.equal((await mcp(w.server, w.south, 'tools/list')).status, 200);
  } finally { await w.close(); }
});

test('a request that does not arrive within request-seconds is ended', async () => {
  const w = await world({ limits: { requestSeconds: 1 } });
  try {
    const r = await rawRequest(w, `POST /register HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100`, '{"redi', 8000);
    assert.notEqual(r.how, 'no answer', 'the request was still held after 8 seconds');
    assert.ok(r.seconds < 4, `it was ended after ${r.seconds} s`);
    // A request that takes long to answer, but arrived whole, is not cut off.
    const preview = await tool(w.server, w.north, 'preview', {});
    assert.equal(preview.isError, false, preview.said);
  } finally { await w.close(); }
});

// ---- what callers with no sign-in may make the server write ------------------

test('the log takes so many lines a minute for requests with no sign-in, and says how many it left out', async () => {
  const w = await world({ limits: { logUnsigned: 20 } });
  try {
    for (let i = 0; i < 200; i++) await fetch(`${w.server.url}/`);
    const lines = logLines(w);
    assert.ok(lines.filter((l) => l.level === 'access').length <= 20, `${lines.length} lines`);
    assert.ok(lines.some((l) => l.level === 'limit' && l.limit === 'log-unsigned'), 'the log does not say that lines were left out');
    // A signed-in call is still written down.
    await tool(w.server, w.north, 'get_site', {});
    assert.ok(logLines(w).some((l) => l.tool === 'get_site'));
  } finally { await w.close(); }
});

test('every fault of the server is written, however many requests with no sign-in came before it', async () => {
  const w = await world({ limits: { logUnsigned: 5 } });
  try {
    // A planted fault on a route that needs no sign-in.
    w.server.auth.registration = async () => { throw new Error('a planted fault'); };
    for (let i = 0; i < 20; i++) assert.equal((await register(w, { redirect_uris: [CLAUDE] })).status, 500);
    assert.equal(logLines(w).filter((l) => l.level === 'error' && /a planted fault/.test(l.error)).length, 20);
  } finally { await w.close(); }
});

test('the log is set aside when it reaches log-size, so it takes twice that at most', async () => {
  const w = await world({ limits: { logBytes: 16 * 1024, logUnsigned: 1e6, logUnsignedAll: 1e6 } });
  try {
    for (let i = 0; i < 300; i++) await fetch(`${w.server.url}/?n=${i}`);
    const size = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
    const log = path.join(w.dataDir, 'server.log');
    assert.ok(size(log) <= 16 * 1024, `server.log is ${size(log)} bytes`);
    assert.ok(size(`${log}.1`) > 0 && size(`${log}.1`) <= 16 * 1024, `server.log.1 is ${size(`${log}.1`)} bytes`);
  } finally { await w.close(); }
});

test('one address may have so many sign-ins under way, and all addresses so many; none under way is pushed out', async () => {
  const w = await world({ limits: { signinsPerAddress: 5, signinsPending: 8, signinPerMinute: 1000 } });
  try {
    const client = await (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json();
    const statuses = [];
    for (let i = 0; i < 8; i++) statuses.push((await fetch(authorizeUrl(w, client.client_id))).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429]);
    assert.equal(pendingCount(w), 5);
    // All addresses together: three more from elsewhere (a caller the server
    // is told of directly, as the network would say it) fill the rest.
    const elsewhere = [];
    for (let i = 0; i < 4; i++) elsewhere.push((await w.server.handle(new Request(authorizeUrl(w, client.client_id)), { caller: `203.0.113.${i}` })).status);
    assert.deepEqual(elsewhere, [200, 200, 200, 503]);
    assert.equal(pendingCount(w), 8);
  } finally { await w.close(); }
});

test('requests that begin a sign-in, and those that register an assistant, are counted for each address apart', async () => {
  // An assistant registers from its own servers, for every person who
  // connects it, so registration has a count of its own, far higher than a
  // person's browser needs; a browser's steps are counted at signin-per-minute.
  const w = await world({ limits: { machinePerMinute: 5, signinPerMinute: 3 } });
  try {
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await register(w, { client_name: `Claude ${i}`, redirect_uris: [CLAUDE] })).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429]);
    assert.equal(clientIds(w).length, 5);
    const client = clientIds(w)[0];
    const pages = [];
    for (let i = 0; i < 4; i++) pages.push((await fetch(authorizeUrl(w, client))).status);
    assert.deepEqual(pages, [200, 200, 200, 429]);
  } finally { await w.close(); }
});

test('assistants that registered and hold no grant are kept up to a number; the oldest go first, and the newest can sign in', async () => {
  const w = await world({ limits: { clientsUnused: 10, signinPerMinute: 1000 } });
  try {
    const ids = [];
    for (let i = 0; i < 30; i++) ids.push((await (await register(w, { client_name: `Claude ${i}`, redirect_uris: [CLAUDE] })).json()).client_id);
    const kept = clientIds(w);
    assert.ok(kept.length <= 10, `${kept.length} registrations are kept`);
    assert.ok(kept.includes(ids.at(-1)) && !kept.includes(ids[0]));
    assert.equal((await fetch(authorizeUrl(w, ids.at(-1)))).status, 200);
    // Callback addresses are bounded in all, not only one by one.
    const many = await register(w, { redirect_uris: Array.from({ length: 10 }, (_, i) => `https://claude.ai/${'x'.repeat(400)}/${i}`) });
    assert.equal(many.status, 400);
  } finally { await w.close(); }
});

// ---- the line of previews -------------------------------------------------------

test('previews wait in a line of set length, for one site and for all; one more is refused at once', async () => {
  // The check waits until the test lets it go on, once the sites are made.
  let open = () => {};
  let gate = Promise.resolve();
  const slowCheck = async (store, n, options) => { await gate; return buildOnlyCheck(store, n, options); };
  const w = await world({ check: slowCheck, limits: { previewsWaiting: 2 } });
  gate = new Promise((r) => { open = r; });
  try {
    await seedSite(w.server, { id: 'west', account: 'acct-west', from: SAMPLE, name: 'Larkfield west' });
    const west = (await w.server.auth.issueDirect({ account: 'acct-west', site: 'west' })).access_token;
    for (const t of [w.north, w.south, west]) assert.equal((await tool(w.server, t, 'edit_page', { path: '/about/', eyebrow: 'Changed' })).isError, false);
    const waiting = [tool(w.server, w.north, 'preview', {}), tool(w.server, w.north, 'preview', {})];
    // A third preview of the same site: refused at once.
    const third = await tool(w.server, w.north, 'preview', {});
    assert.equal(third.isError, true);
    assert.match(third.said, /as many in line as it holds/);
    waiting.push(tool(w.server, w.south, 'preview', {}));
    await new Promise((r) => setTimeout(r, 100));
    // Three under way, of all sites: the next is refused at once.
    const started = Date.now();
    const fourth = await tool(w.server, west, 'preview', {});
    assert.equal(fourth.isError, true);
    assert.match(fourth.said, /checking other previews just now/);
    assert.ok(seconds(started) < 1);
    open();
    for (const r of await Promise.all(waiting)) assert.equal(r.isError, false, r.said);
    assert.equal((await tool(w.server, west, 'preview', {})).isError, false, 'the line is open again');
  } finally { open(); await w.close(); }
});

// ---- answers that were faults of the server -----------------------------------

test('odd requests with no sign-in are answered as what they are, not as faults of the server', async () => {
  const w = await world();
  try {
    const client = await (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json();
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const u = authorizeUrl(w, client.client_id);
      u.searchParams.set('client_id', name);
      assert.equal((await fetch(u)).status, 400, name);
    }
    assert.equal((await register(w, { redirect_uris: [CLAUDE], grant_types: 5 })).status, 400);
    assert.equal((await register(w, { redirect_uris: [CLAUDE], grant_types: [null] })).status, 400);
    const deepName = await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: `{"redirect_uris":["${CLAUDE}"],"client_name":${'['.repeat(5000)}${']'.repeat(5000)}}` });
    assert.ok(deepName.status < 500, `a name a list 5,000 deep: ${deepName.status}`);
    const longForm = await fetch(`${w.server.url}/authorize/signin`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `request=${'x'.repeat(15000)}&code=${'y'.repeat(2000)}` });
    assert.ok(longForm.status < 500, `a long sign-in form: ${longForm.status}`);
    // The same forms handed to the routes directly, as the hosted form may, past the door's own bound.
    for (const route of ['/authorize/signin', '/authorize/decision', '/revoke']) {
      const r = await w.server.handle(new Request(`${w.server.url}${route}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `request=${'x'.repeat(17000)}` }), { caller: '203.0.113.9' });
      assert.ok(r.status < 500, `a long form at ${route}: ${r.status}`);
    }
    for (const [head, want] of [
      ['PROPFIND / HTTP/1.1\r\nHost: localhost', 405],
      ['GET / HTTP/1.1\r\nHost: [::1', 400],
      ['GET / HTTP/1.1\r\nHost: a_b c', 400],
      ['GET http://elsewhere.example/ HTTP/1.1\r\nHost: localhost', 400],
    ]) assert.equal((await rawRequest(w, `${head}\r\nConnection: close`)).status, want, head.split('\r\n')[0]);
    assert.ok(!fs.readFileSync(path.join(w.dataDir, 'server.log'), 'utf8').includes('"level":"error"'), 'a fault was written down');
  } finally { await w.close(); }
});

test('arguments nested thousands deep are refused as the request\'s fault, not answered as the server\'s', async () => {
  const w = await world();
  try {
    // Written out by hand: this process's own JSON.stringify would run out of stack on it too.
    const deep = `${'{"a":'.repeat(5000)}"x"${'}'.repeat(5000)}`;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_page', arguments: { path: '/about/', sections: '@deep@' }, _meta: { [META.version]: MODERN, [META.capabilities]: {}, [META.client]: { name: 'tests', version: '1.0.0' } } } }).replace('"@deep@"', deep);
    const res = await fetch(w.server.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': 'edit_page', authorization: `Bearer ${w.north}` }, body });
    const result = (await res.json()).result;
    assert.equal(result?.isError, true);
    assert.match(result.content[0].text, /^Nothing was changed: what was sent is nested too deeply/);
    assert.ok(!fs.readFileSync(path.join(w.dataDir, 'server.log'), 'utf8').includes('"level":"error"'), 'a fault was written down');
  } finally { await w.close(); }
});

test('a site that cannot be opened just now is said as that, not as a sign-in that has no website', async () => {
  const w = await world();
  try {
    const open = w.server.sites.open.bind(w.server.sites);
    w.server.sites.open = async () => { throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); };
    const r = await mcp(w.server, w.north, 'tools/list');
    assert.equal(r.status, 503);
    assert.doesNotMatch(r.text, /no longer has a website/);
    w.server.sites.open = open;
    assert.equal((await mcp(w.server, w.north, 'tools/list')).status, 200);
  } finally { await w.close(); }
});

test('a write that fails half way, as on a full disk, leaves no temporary file behind', async () => {
  const w = await world();
  const write = fs.writeFileSync;
  try {
    fs.writeFileSync = (file, data, ...rest) => {
      if (String(file).endsWith('.tmp')) { write(file, String(data).slice(0, 10), ...rest); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); }
      return write(file, data, ...rest);
    };
    // The sign-in service keeps its records in the database, not in files.
    assert.equal((await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).status, 201);
    // A change whose new file cannot be stored is refused, and is not on record.
    const r2 = await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'On a full disk' });
    assert.equal(r2.isError || r2.status >= 400, true);
    assert.equal(w.stores.north.head(), 1);
  } finally { fs.writeFileSync = write; }
  try {
    const tmpFiles = fs.readdirSync(w.dataDir, { recursive: true }).filter((f) => String(f).endsWith('.tmp'));
    assert.deepEqual(tmpFiles, []);
  } finally { await w.close(); }
});

test('a check that stops with an error of its own did not run; its last words are not given as the site\'s problems', async () => {
  const w = await world();
  const script = path.join(w.dataDir, 'broken-check.js');
  fs.writeFileSync(script, 'console.log("Checking the site"); throw new Error("an internal fault at /some/install/path");\n');
  try {
    const r = await runCheck(w.stores.north, w.stores.north.head(), { script });
    try {
      assert.equal(r.ran, false);
      assert.equal(r.passed, false);
      assert.deepEqual(r.problems, []);
      assert.match(r.summary, /^The check could not run/);
      assert.doesNotMatch(r.summary, /install\/path/);
    } finally { fs.rmSync(r.dir, { recursive: true, force: true }); }
  } finally { await w.close(); }
});

test('a site over its size limit can still be made smaller, and no larger', async () => {
  const w = await world({ limits: { builtBytes: 0.01 * 1024 * 1024 } });
  try {
    const grow = await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'A longer eyebrow than the one there is now' });
    assert.equal(grow.isError, true);
    assert.match(grow.said, /a site may take 0\.0 MB at most/);
    const posts = (await tool(w.server, w.north, 'get_site', {})).data.posts.list;
    const smaller = await tool(w.server, w.north, 'save_post', { slug: posts[0].slug, remove: true });
    assert.equal(smaller.isError, false, smaller.said);
  } finally { await w.close(); }
});
