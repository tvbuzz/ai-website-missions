// The endpoint: sign-in by invite code, one person's code reaching only their own interview,
// the protocol in both its versions, and the limits on what a request may be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { server, rpc, call, tokenFor } from './helpers.js';
import { createIntake } from '../src/intake.js';
import { MAX_BODY } from '../src/mcp.js';

const URL_ = 'http://127.0.0.1:8790/mcp';

function setUp(opts) {
  const srv = server(opts);
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  return { srv, made };
}

test('no sign-in, or a wrong one, gets nothing', async () => {
  const { srv } = setUp();
  const none = await rpc(srv.handle, null, 'tools/list');
  assert.equal(none.status, 401);
  const wrong = await rpc(srv.handle, 'bc_not-a-real-code-at-all', 'tools/list');
  assert.equal(wrong.status, 401);
  const forged = await rpc(srv.handle, 'at_not-a-real-token-at-all-at-all', 'tools/list');
  assert.equal(forged.status, 401);
});

test('codes are kept only as digests', async () => {
  const { srv, made } = setUp();
  const fs = await import('node:fs');
  const path = await import('node:path');
  const files = fs.readdirSync(srv.dir, { recursive: true }).map((f) => path.join(srv.dir, String(f))).filter((f) => fs.statSync(f).isFile());
  for (const f of files) assert.ok(!fs.readFileSync(f, 'utf8').includes(made.code), `${path.basename(f)} holds no code in the clear`);
});

test('each code reaches its own person only, in its own intake', async () => {
  const { srv, made } = setUp();
  const inv = await call(srv.handle, made.code, 'invite_stakeholder', { role: 'Head baker' });
  assert.match(inv.data.invitation, /^bc_[A-Za-z0-9_-]{32}$/);
  assert.match(inv.data.how, /sends nothing/);
  await call(srv.handle, made.code, 'answer', { question: 1, said: 'Fernhollow Bakery. Sourdough.', reading: { name: 'Fernhollow Bakery', one_liner: 'Sourdough.' } });
  const theirs = await call(srv.handle, inv.data.invitation, 'start_interview');
  assert.equal(theirs.data.state, 'new', 'the head baker starts at the beginning, not where the owner is');
  assert.equal(theirs.data.you_are.approves_the_design, false);
  assert.equal(theirs.data.you_are.who_approves, 'Owner');
  const peek = await call(srv.handle, inv.data.invitation, 'intake_status');
  assert.equal(peek.data.merged, false);
  assert.ok(!JSON.stringify(peek.data).includes('Sourdough'), 'nobody sees another person\'s answers before everyone is in');

  const other = createIntake(srv.store, { label: 'Another firm', deciderRole: 'Director', today: srv.clock.today() });
  const mine = await call(srv.handle, other.code, 'start_interview');
  assert.equal(mine.data.state, 'new');
  assert.equal(mine.data.you_are.role_invited_as, 'Director');
});

test('only the decision-maker invites; a colleague may not', async () => {
  const { srv, made } = setUp();
  const inv = await call(srv.handle, made.code, 'invite_stakeholder', { role: 'Head baker' });
  const r = await call(srv.handle, inv.data.invitation, 'invite_stakeholder', { role: 'Driver' });
  assert.equal(r.ok, false);
  assert.match(r.message, /Only the decision-maker/);
});

test('arguments are checked against each tool\'s schema', async () => {
  const { srv, made } = setUp();
  const r = await call(srv.handle, made.code, 'answer', { question: 1, said: 'x', extra: true });
  assert.equal(r.ok, false);
  assert.match(r.message, /does not take/);
  const s = await call(srv.handle, made.code, 'answer', { question: 99 });
  assert.equal(s.ok, false);
});

test('text is cleaned: hidden and control characters go, and long text is cut', async () => {
  const { srv, made } = setUp();
  const hidden = String.fromCodePoint(0x202e, 0x200b, 0x7);
  await call(srv.handle, made.code, 'answer', { question: 1, said: `Fern${hidden}hollow Bakery`, reading: { name: `Fern${hidden}hollow Bakery`, one_liner: `${'Bread. '.repeat(200)}` } });
  const r = await call(srv.handle, made.code, 'revisit_question', { question: 1 });
  assert.equal(r.data.before.reading.name, 'Fern hollow Bakery', 'hidden characters go; a control character becomes a space');
  assert.ok([...r.data.before.reading.one_liner].length <= 400);
  assert.ok(r.data.before.reading.one_liner.endsWith('…'));
});

test('a named site is recorded as an address it could be, never fetched; an unsafe one is kept only as words', async () => {
  const { srv, made } = setUp();
  const ok = await call(srv.handle, made.code, 'answer', { question: 1, said: 'Fernhollow, fernhollow.example.com', reading: { name: 'Fernhollow', one_liner: 'Bread.', current_site: 'http://fernhollow.example.com' } });
  assert.equal(ok.ok, true);
  const back = await call(srv.handle, made.code, 'revisit_question', { question: 1 });
  assert.equal(back.data.before.reading.current_site, 'https://fernhollow.example.com/');
  for (const bad of ['https://user:pw@fernhollow.example.com', 'https://192.168.0.1/', 'https://fernhollow.local/', 'javascript:alert(1)', 'https://fernhollow.example.com:8443/']) {
    await call(srv.handle, made.code, 'revisit_question', { question: 1 });
    await call(srv.handle, made.code, 'answer', { question: 1, said: 'x', reading: { name: 'Fernhollow', one_liner: 'Bread.', current_site: bad } });
    const r = await call(srv.handle, made.code, 'revisit_question', { question: 1 });
    assert.equal(r.data.before.reading.current_site, undefined, `${bad} is not kept as an address`);
    assert.equal(r.data.before.reading.site_not_an_address, bad, 'it is kept as words, so nothing is lost');
  }
});

test('the current protocol: discover, list and call, with its headers', async () => {
  const { srv, made } = setUp();
  const d = await rpc(srv.handle, made.code, 'server/discover');
  assert.equal(d.status, 200);
  assert.ok(d.body.result.supportedVersions.includes('2026-07-28'));
  assert.match(d.body.result.instructions, /start_interview first/);
  const l = await rpc(srv.handle, made.code, 'tools/list');
  assert.deepEqual(l.body.result.tools.map((t) => t.name), ['start_interview', 'answer', 'revisit_question', 'show_draft_brief', 'finish_my_brief', 'paste_my_brief', 'send_logo', 'invite_stakeholder', 'withdraw_stakeholder', 'intake_status', 'settle_disagreement']);
  for (const t of l.body.result.tools) assert.equal(typeof t.annotations.readOnlyHint, 'boolean');
  const wrongName = await rpc(srv.handle, made.code, 'tools/call', { name: 'start_interview', arguments: {} }, { headers: { 'mcp-name': 'answer' } });
  assert.equal(wrongName.status, 400);
  const init = await rpc(srv.handle, made.code, 'initialize', {});
  assert.equal(init.status, 404, 'no initialize in the current version');
});

test('the older protocol: initialize, then list and call', async () => {
  const { srv, made } = setUp();
  const i = await rpc(srv.handle, made.code, 'initialize', { protocolVersion: '2025-06-18' }, { legacy: true });
  assert.equal(i.body.result.protocolVersion, '2025-06-18');
  const l = await rpc(srv.handle, made.code, 'tools/list', {}, { legacy: true });
  assert.equal(l.body.result.tools.length, 11);
  const c = await call(srv.handle, made.code, 'start_interview', {}, { legacy: true });
  assert.equal(c.data.state, 'new');
  const unknown = await rpc(srv.handle, made.code, 'tools/call', { name: 'delete_everything' }, { legacy: true });
  assert.equal(unknown.body.error.code, -32602);
});

const raw = async (srv, code, body, headers = {}) => srv.handle(new Request(URL_, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await tokenFor(srv.handle, code)}`, 'mcp-protocol-version': '2025-06-18', ...headers }, body }));

test('limits on a request: size, batches, method, origin', async () => {
  const { srv, made } = setUp();
  const big = await raw(srv, made.code, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(MAX_BODY) } }));
  assert.equal(big.status, 413);
  const batch = await raw(srv, made.code, JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]));
  assert.equal(batch.status, 400);
  const junk = await raw(srv, made.code, '{not json');
  assert.equal(junk.status, 400);
  const get = await srv.handle(new Request(URL_, { method: 'GET', headers: { authorization: `Bearer ${await tokenFor(srv.handle, made.code)}` } }));
  assert.equal(get.status, 405);
  const site = await raw(srv, made.code, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), { origin: 'https://elsewhere.example' });
  assert.equal(site.status, 403);
});

test('too many calls in a minute are slowed down', async () => {
  const { srv, made } = setUp({ callsPerMinute: 5 });
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await raw(srv, made.code, JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }))).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
});

test('the server on this machine answers over real HTTP, signs an assistant in, and survives a bad Host header', async () => {
  const { spawn, execFileSync } = await import('node:child_process');
  const http = await import('node:http');
  const { tempDir, connect } = await import('./helpers.js');
  const data = tempDir();
  const made = execFileSync(process.execPath, ['bin/intake.js', 'new', '--label', 'Fernhollow Bakery', '--decider', 'Owner', '--test-data', '--data', data], { encoding: 'utf8' });
  const code = /code: (bc_\S+)/.exec(made)[1];
  const child = spawn(process.execPath, ['bin/serve.js', '--port', '0', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const url = await new Promise((resolve, reject) => {
      child.stdout.on('data', (b) => { const m = /(http:\/\/127\.0\.0\.1:\d+\/mcp)/.exec(String(b)); if (m) resolve(m[1]); });
      child.on('exit', () => reject(new Error('the server stopped')));
    });
    const base = new URL(url).origin;
    // One request with a Host header that is no host: answered, and the server stays up.
    const status = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: new URL(url).port, path: '/mcp', method: 'POST', headers: { host: 'a b', 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('error'));
      req.end('{}');
    });
    assert.ok([400, 401].includes(status), `a bad Host header gets an answer (${status})`);
    const anon = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(anon.status, 401);
    assert.match(anon.headers.get('www-authenticate'), new RegExp(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`), 'the 401 names where to sign in, from the fixed address');
    const signedIn = await connect((r) => fetch(r), code, { base });
    assert.ok(signedIn.token, 'an assistant signs in over real HTTP');
    const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${signedIn.token}`, 'mcp-protocol-version': '2025-06-18', ...headers }, body: JSON.stringify(body) });
    const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
    assert.equal(init.result.serverInfo.name, 'brief-chat');
    const start = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'start_interview', arguments: {} } })).json();
    assert.equal(start.result.structuredContent.question.number, 1);
    const asCode = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` }, body: '{}' });
    assert.equal(asCode.status, 401, 'a code is never a token');
  } finally {
    child.kill();
  }
});
