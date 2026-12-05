// One request must never end the server.
//
// The server runs here as a process of its own, started the way it is started
// for real (bin/serve.js), so that "the process ended" can be seen from outside.
// A Node process ends on an error that nothing listens for, on a promise that
// nothing handles, and when its memory is used up. Each test here is one way a
// single request once brought that about.
//
// The first two are the fault a review found. The server looks a host name up,
// checks the address, and connects to exactly that address. When the machine
// has no route to it, the connection fails in the very call that starts it.
// The error then came before the request listened for one. That ended the
// server for every client's site, on one request, with or without a sign-in.
// test/fixtures/no-route.mjs puts the server in that position on any machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openData, seedSite } from '../src/admin.js';
import { SAMPLE, tmp, rm, tool, pkce } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVE = path.join(here, '..', 'bin', 'serve.js');
const fixture = (name) => path.join(here, 'fixtures', name);

// Invented names; the addresses are public ones by the rules, and the fixture
// lets no connection leave this machine.
const NAMES = { 'photos.no-route.example': '93.184.216.34', 'photos6.no-route.example': '2606:2800:220:1:248:1893:25c8:1946' };

// Starts bin/serve.js, with a fixture loaded into it if one is named, and gives
// it one site with a token.
async function serverProcess({ fixture: file = null, env = {}, check = 'build-only' } = {}) {
  const dataDir = tmp('mcp-proc-');
  const child = spawn(process.execPath, [...(file ? ['--import', fixture(file)] : []), SERVE, '--data', dataDir, '--port', '0', '--check', check], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const ended = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const started = Date.now();
  while (!/Website control server: (\S+)\/mcp/.test(out)) {
    if (child.exitCode !== null || Date.now() - started > 20000) { child.kill('SIGKILL'); rm(dataDir); throw new Error(`the server did not start:\n${out}\n${err}`); }
    await new Promise((r) => setTimeout(r, 25));
  }
  const url = /Website control server: (\S+)\/mcp/.exec(out)[1];
  const data = openData(dataDir, url);
  seedSite(data, { id: 'north', account: 'acct-north', from: SAMPLE, name: 'Larkfield north' });
  const token = data.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' }).access_token;
  return {
    url, mcpUrl: `${url}/mcp`, token, child, dataDir,
    errors: () => err,
    running: () => child.exitCode === null && child.signalCode === null,
    stop: async () => { child.kill('SIGKILL'); await ended; rm(dataDir); },
  };
}

// The server is still there, still answers, and nothing reached its last guard.
async function stillServing(s) {
  const again = await tool(s, s.token, 'get_site', {}).catch((e) => ({ failed: e.cause?.code || e.message }));
  assert.equal(again.failed, undefined, `the server no longer answers (${again.failed}):\n${s.errors()}`);
  assert.equal(again.data?.name, 'Larkfield Energy Audits');
  assert.ok(s.running(), `the server process ended:\n${s.errors()}`);
  assert.doesNotMatch(s.errors(), /last guard/, 'only the last guard kept the server alive');
}

test('a photo from a host name whose address cannot be reached is one plain refusal', async () => {
  const s = await serverProcess({ fixture: 'no-route.mjs', env: { NO_ROUTE_NAMES: JSON.stringify(NAMES) } });
  try {
    for (const [name, address] of Object.entries(NAMES)) {
      const r = await tool(s, s.token, 'swap_image', { from_url: `https://${name}/van.png`, description: 'A van outside a warehouse' });
      assert.equal(r.status, 200);
      assert.equal(r.isError, true);
      assert.match(r.said, /could not be reached/, name);
      assert.ok(s.errors().includes(`no-route: refused ${address}`), `the server never tried to connect to ${address}`);
      await stillServing(s);
    }
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed');
  } finally { await s.stop(); }
});

test('the same address as an assistant\'s identity document, with no sign-in, is one plain refusal', async () => {
  const s = await serverProcess({ fixture: 'no-route.mjs', env: { NO_ROUTE_NAMES: JSON.stringify(NAMES) } });
  try {
    for (const [name, address] of Object.entries(NAMES)) {
      const u = new URL(`${s.url}/authorize`);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: `https://${name}/assistant.json`, redirect_uri: 'https://assistant.example/callback', state: 's1', scope: 'site:read', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: s.mcpUrl })) u.searchParams.set(k, v);
      const r = await fetch(u, { redirect: 'manual' });
      assert.equal(r.status, 400);
      assert.match(await r.text(), /not known to this server/);
      assert.ok(s.errors().includes(`no-route: refused ${address}`), `the server never tried to connect to ${address}`);
      await stillServing(s);
    }
  } finally { await s.stop(); }
});
