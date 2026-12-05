// One request must never end the server.
//
// The server runs here as a process of its own, started the way it is started
// for real (bin/serve.js), so that "the process ended" can be seen from outside.
// A Node process ends on an error that nothing listens for, on a promise that
// nothing handles, and when its memory is used up. Each test here but the last
// two is one way a single request once brought that about. The last two are
// for the fault nobody has found yet: the start command's last guard, which
// ends the process in an orderly way where it once went on half alive.
//
// The first two are the fault a review found. The server looks a host name up,
// checks the address, and connects to exactly that address. When the machine
// has no route to it, the connection fails in the very call that starts it.
// The error then came before the request listened for one. That ended the
// server for every client's site, on one request, with or without a sign-in.
// test/fixtures/no-route.mjs puts the server in that position on any machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openData, seedSite } from '../src/admin.js';
import { SAMPLE, tmp, rm, tool, pkce, makePng } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVE = path.join(here, '..', 'bin', 'serve.js');
const fixture = (name) => path.join(here, 'fixtures', name);

// Invented names; the addresses are public ones by the rules, and the fixture
// lets no connection leave this machine.
const NAMES = { 'photos.no-route.example': '93.184.216.34', 'photos6.no-route.example': '2606:2800:220:1:248:1893:25c8:1946' };

// Starts bin/serve.js, with a fixture loaded into it if one is named, and gives
// it one site with a token. `node` is flags for Node itself, `args` more flags
// for the server. With `dataDir`, it starts on a folder that an earlier server
// left behind, as whatever runs the server does after it ended.
async function serverProcess({ fixture: file = null, env = {}, check = 'build-only', node = [], args = [], dataDir: kept = null } = {}) {
  const dataDir = kept || tmp('mcp-proc-');
  const child = spawn(process.execPath, [...node, ...(file ? ['--import', fixture(file)] : []), SERVE, '--data', dataDir, '--port', '0', '--check', check, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  if (!kept) seedSite(data, { id: 'north', account: 'acct-north', from: SAMPLE, name: 'Larkfield north' });
  const token = data.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' }).access_token;
  return {
    url, mcpUrl: `${url}/mcp`, token, child, dataDir, ended,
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

test('a log that cannot be written costs the line, not the answer and not the server', async () => {
  const s = await serverProcess();
  try {
    // From here on every write to the log fails: its place is taken by a folder.
    const logFile = path.join(s.dataDir, 'server.log');
    fs.rmSync(logFile, { force: true });
    fs.mkdirSync(logFile);
    assert.equal((await tool(s, s.token, 'get_site', {})).data?.name, 'Larkfield Energy Audits');
    assert.equal((await fetch(`${s.url}/no-such-address`)).status, 404);
    assert.equal((await tool(s, s.token, 'get_page', { path: '/no-such-page/' })).isError, true);
    await stillServing(s);
  } finally { await s.stop(); }
});

test('a check whose child process cannot be started is one refusal', async () => {
  // The full check starts a child process; test/fixtures/no-children.mjs makes that
  // fail as it does when the machine has no file descriptor left.
  const s = await serverProcess({ fixture: 'no-children.mjs', check: 'full' });
  try {
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
    const r = await tool(s, s.token, 'preview', {});
    assert.equal(r.status, 200);
    assert.ok(s.errors().includes('no-children: refused a child process'), 'the server never tried to start the check');
    assert.equal(r.data?.check?.passed, false, r.said);
    assert.match(r.data.check.summary, /The check could not run/);
    await stillServing(s);
    assert.equal((await tool(s, s.token, 'publish', { version: 2 })).isError, true, 'and nothing unchecked goes live');
  } finally { await s.stop(); }
});

test('a find-and-replace that multiplies the text is refused at the step that would make it too long, before the memory is gone', async () => {
  const s = await serverProcess();
  try {
    // Each pair turns every blank line into many; four of them once made a text of
    // hundreds of millions of characters, and the process ended for lack of memory.
    const lines = (n) => '\n'.repeat(n);
    const r = await tool(s, s.token, 'edit_page', { path: '/about/', replace_text: [{ find: '\n\n', replace: lines(1000) }, { find: '\n\n', replace: lines(1000) }, { find: '\n\n', replace: lines(250) }, { find: '\n\n', replace: 'x' }] });
    assert.equal(r.isError, true);
    assert.match(r.said, /would be \d+ characters long after replace_text\[1\]; the most it can be is 60000/);
    await stillServing(s);
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed');
  } finally { await s.stop(); }
});

// What a text is built into is bounded, not only what is sent. Markdown lets a
// text name a link once and use it by a short label; every use is built into
// the whole link. One article under the length limit, with one long address
// used 7,000 times, was built into 600 MB of pages and feeds, inside the
// server's own process. With the memory of a small host that ended the server.
test('an article that names one link and uses it thousands of times is refused at the door, by a server with little memory', async () => {
  const s = await serverProcess({ node: ['--max-old-space-size=256'] });
  try {
    const words = 'Plain words that make a post long enough to be taken as an article by the server. '.repeat(6);
    const post = (title, body) => ({ title, description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body });
    const long = 'a'.repeat(30000);
    const bodies = {
      'A long address': `${words}\n\n${'[x] '.repeat(7000)}\n\n[x]: https://example.com/${long}`,
      'A long title': `${words}\n\n${'[x] '.repeat(7000)}\n\n[x]: https://example.com/ "${long}"`,
      'A picture': `${words}\n\n${'![abc] '.repeat(8000)}\n\n[abc]: img/site-survey.jpg`,
    };
    for (const [title, body] of Object.entries(bodies)) {
      assert.ok(body.length < 60000, `${title}: the text itself is under the limit`);
      const r = await tool(s, s.token, 'save_post', post(title, body)).catch((e) => ({ failed: e.cause?.code || e.message }));
      assert.equal(r.failed, undefined, `${title}: the server gave no answer (${r.failed}):\n${s.errors().slice(0, 400)}`);
      assert.equal(r.isError, true, title);
      assert.match(r.said, /"body" has links and images whose addresses and titles, counted at every place they are used, come to more than 60000 characters/, title);
      await stillServing(s);
    }
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed');
    // A link named once and used where it belongs is ordinary writing.
    const honest = await tool(s, s.token, 'save_post', post('An honest article', `${words}\n\n${'Read [the guide][g] first. '.repeat(40)}\n\n[g]: https://example.com/${'a'.repeat(200)} "A guide to retrofits"`));
    assert.equal(honest.isError, false, honest.said);
    await stillServing(s);
  } finally { await s.stop(); }
});

// And for the path nobody thought of: the start command's last guard. It
// writes the fault down, takes no new request, lets the answer under way go
// out, and ends the process with a code of its own.
test('an error that nothing listens for, anywhere in the process, is written down, the answer under way still goes out, and the process ends', async () => {
  // A photo host that holds its answer until it is told to give it.
  let seen, release;
  const asked = new Promise((r) => { seen = r; });
  const go = new Promise((r) => { release = r; });
  const photo = makePng(1200, 800, [30, 90, 160]);
  const host = http.createServer(async (req, res) => { seen(); await go; res.writeHead(200, { 'content-type': 'image/png' }).end(photo); });
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${host.address().port}`;
  const s = await serverProcess({ fixture: 'stray-faults.mjs', args: ['--allow-photo-origin', origin, '--grace', '30'] });
  try {
    const swap = tool(s, s.token, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_url: `${origin}/van.png`, description: 'Our survey van outside a warehouse' }).catch((e) => ({ failed: e.cause?.code || e.message }));
    await asked; // that request is now under way inside the server
    s.child.kill('SIGUSR2');
    const fired = Date.now();
    while (!(/last guard: an error that nothing listened for/.test(s.errors()) && /last guard: a promise that nothing handled/.test(s.errors()) && /last guard: no new request is taken/.test(s.errors()))) {
      assert.ok(s.running() && Date.now() - fired < 10000, `the last guard did not fire, or did not begin to end the process:\n${s.errors()}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    const late = await tool(s, s.token, 'get_site', {}).catch((e) => ({ failed: e.cause?.code || e.message }));
    assert.ok(late.failed, 'a new request was still taken after the guard had fired');
    release();
    const r = await swap;
    assert.equal(r.failed, undefined, `the request under way got no answer (${r.failed})`);
    assert.equal(r.isError, false, r.said);
    assert.deepEqual(r.data.swapped_on, ['/about/']);
    assert.deepEqual(await s.ended, { code: 70, signal: null });
    assert.ok(Date.now() - fired < 20000, 'the process waited out its whole grace, though no answer was under way any more');
    assert.equal(s.errors().match(/last guard: no new request is taken/g).length, 1, 'the second fault did not start a second way out');
  } finally { release(); host.closeAllConnections(); host.close(); await s.stop(); }
});

// The fault a review brought about: an error in the middle of a check. The
// guard once wrote it down and the server went on, but the check never ended,
// and checks run one at a time: no site's preview answered again until someone
// started the server anew, and nothing showed that it had to be.
test('a fault in the middle of a check ends the process, where it once left every preview waiting; started again, previews answer', async () => {
  const s = await serverProcess({ fixture: 'fault-in-check.mjs', check: 'full', args: ['--grace', '1'] });
  let again = null;
  try {
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
    const preview = await Promise.race([
      tool(s, s.token, 'preview', {}).catch((e) => ({ failed: e.cause?.code || e.message })),
      new Promise((r) => { setTimeout(() => r({ waiting: true }), 20000).unref(); }),
    ]);
    assert.ok(s.errors().includes('fault-in-check: a check began and will never end'), 'the server never started the check');
    assert.equal(preview.waiting, undefined, 'after 20 seconds the preview still waits, and the process still runs');
    // That check never ends, so its preview has no answer to give; it is cut off when the grace is over.
    assert.ok(preview.failed, `the preview answered: ${preview.said}`);
    assert.deepEqual(await s.ended, { code: 70, signal: null });
    assert.match(s.errors(), /last guard: an error that nothing listened for: Error: a fault in the middle of a check, made by the test/);
    assert.match(fs.readFileSync(path.join(s.dataDir, 'server.log'), 'utf8'), /"level":"fault","error":"last guard: no new request is taken/);
    // Whatever runs the server starts it again, on the same data.
    again = await serverProcess({ dataDir: s.dataDir });
    const p = await tool(again, again.token, 'preview', {});
    assert.equal(p.data?.version, 2, p.said);
    assert.equal(p.data.check.passed, true, p.said);
    await stillServing(again);
  } finally { if (again) await again.stop(); await s.stop(); }
});
