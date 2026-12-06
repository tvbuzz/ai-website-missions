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
// The tests from "a wide table" on are about a class of fault and not one
// request: a text within the length limit that costs far more memory or time
// to read and build than it is long. Three forms of it were found, one after
// the other. The server now reads no text and builds no site in its own
// process; a process of its own does, one a request, with a memory limit, a
// stack limit and a time limit (src/work.js; test/work.test.js has the
// boundary's own tests). Here the texts themselves are sent to a real server.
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
import { SAMPLE, tmp, rm, tool, pkce, makePng, childrenOf, running, filesUnder } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVE = path.join(here, '..', 'bin', 'serve.js');
const SUPERVISE = path.join(here, '..', 'bin', 'supervise.js');
const fixture = (name) => path.join(here, 'fixtures', name);

// Invented names; the addresses are public ones by the rules, and the fixture
// lets no connection leave this machine.
const NAMES = { 'photos.no-route.example': '93.184.216.34', 'photos6.no-route.example': '2606:2800:220:1:248:1893:25c8:1946' };

// Starts bin/serve.js, with a fixture (or several) loaded into it if one is named, and gives
// it one site with a token. `node` is flags for Node itself, `args` more flags
// for the server. With `dataDir`, it starts on a folder that an earlier server
// left behind, as whatever runs the server does after it ended.
async function serverProcess({ fixture: file = null, env = {}, check = 'build-only', node = [], args = [], dataDir: kept = null, supervised = false } = {}) {
  const dataDir = kept || tmp('mcp-proc-');
  // supervised: started as in the container, under bin/supervise.js.
  const line = [...node, ...[].concat(file || []).flatMap((f) => ['--import', fixture(f)]), SERVE, '--data', dataDir, '--port', '0', '--check', check, ...args];
  const child = spawn(process.execPath, supervised ? [SUPERVISE, '--', process.execPath, ...line] : line, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const data = await openData(dataDir, url);
  if (!kept) await seedSite(data, { id: 'north', account: 'acct-north', from: SAMPLE, name: 'Larkfield north' });
  const token = (await data.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' })).access_token;
  return {
    url, mcpUrl: `${url}/mcp`, token, child, dataDir, ended, data,
    errors: () => err,
    running: () => child.exitCode === null && child.signalCode === null,
    stop: async () => { child.kill(supervised ? 'SIGTERM' : 'SIGKILL'); await ended; data.close(); rm(dataDir); },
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

// A second client's site on the same server, with a sign-in of its own.
async function secondSite(s) {
  await seedSite(s.data, { id: 'south', account: 'acct-south', from: SAMPLE, name: 'Larkfield south' });
  return (await s.data.auth.issueDirect({ account: 'acct-south', site: 'south', clientName: 'Another assistant' })).access_token;
}

// After a request that was refused: nothing of any site was added or changed,
// in the file storage or in the database, and its reading left no folder and
// no process behind. Each line starts with the site's id.
function stored(s) {
  const files = fs.existsSync(path.join(s.dataDir, 'files', 'sites')) ? filesUnder(path.join(s.dataDir, 'files', 'sites')) : [];
  const rows = s.data.db.prepare(`SELECT id, seq, hosting,
    (SELECT COUNT(*) FROM versions WHERE site = sites.id) AS versions, (SELECT COUNT(*) FROM previews WHERE site = sites.id) AS previews,
    (SELECT COUNT(*) FROM live_log WHERE site = sites.id) AS live, (SELECT COUNT(*) FROM events WHERE site = sites.id) AS events FROM sites ORDER BY id`).allNow().results;
  return [...files, ...rows.map((r) => `${r.id} in the database: ${JSON.stringify(r)}`)].sort();
}
function nothingStoredOrLeft(s, before) {
  assert.deepEqual(stored(s), before, 'something was stored');
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'work')), [], 'the reading left a folder behind');
  assert.deepEqual(childrenOf(s.child.pid), [], 'the reading left a process behind');
}
const answered = (call) => call.catch((e) => ({ failed: e.cause?.code || e.message }));
const until = async (what, fn, ms = 10000) => { const t = Date.now(); while (!fn()) { assert.ok(Date.now() - t < ms, `${what}: not within ${ms} ms`); await new Promise((r) => setTimeout(r, 20)); } };

const WORDS = 'Plain words that make a post long enough to be taken as an article by the server. '.repeat(6);
const article = (title, body) => ({ title, description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body });
// Every row of a table is filled up to the width of its first line: this one
// is 2,000 columns wide over 2,000 rows of one character, four million cells.
const wideTable = (columns, rows) => `${'|a'.repeat(columns)}\n${'|-'.repeat(columns)}\n${'|x\n'.repeat(rows)}`;
// One line of a thousand quote marks, then plain lines, which Markdown takes
// as part of the innermost quote: the library copies them once for every level.
const plainLines = (length) => { const line = `${'plain words '.repeat(6).trim()}\n`; return line.repeat(Math.floor(length / line.length)); };
const deepQuote = (depth) => `${'> '.repeat(depth)}x\n${plainLines(59000 - WORDS.length - 2 * depth)}`;
const COSTLY = {
  'A wide table': `${WORDS}\n\n${wideTable(2000, 2000)}`,
  'A deep quote': `${WORDS}\n\n${deepQuote(1000)}`,
};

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

// The second and third form of the same fault: a table that is wide over many
// short rows, and a quote nested a thousand deep. Each was read into hundreds
// of megabytes from under 60,000 characters, in the server's own process.
// Both shapes are now counted and refused before the library reads the text.
test('a wide table of short rows and a quote nested a thousand deep are refused before the library reads them, by a server with little memory', async () => {
  const s = await serverProcess({ node: ['--max-old-space-size=256'] });
  try {
    const before = stored(s);
    const refusal = { 'A wide table': /^"body" has a table, or tables, of more than 10000 cells in all/, 'A deep quote': /^"body" has line 3 nested 1000 levels deep/ };
    for (const [title, body] of Object.entries(COSTLY)) {
      assert.ok(body.length < 60000, `${title}: the text itself is under the limit`);
      const r = await answered(tool(s, s.token, 'save_post', article(title, body)));
      assert.equal(r.failed, undefined, `${title}: the server gave no answer (${r.failed}):\n${s.errors().slice(0, 400)}`);
      assert.equal(r.isError, true, title);
      assert.match(r.said, refusal[title], title);
      await stillServing(s);
      nothingStoredOrLeft(s, before);
    }
    // The same shapes arriving by a find-and-replace on a page that exists.
    const grown = await answered(tool(s, s.token, 'edit_page', { path: '/about/', replace_text: [{ find: 'We measure before we recommend.', replace: `We measure before we recommend.\n\n${wideTable(110, 110)}\n` }] }));
    assert.equal(grown.isError, true, grown.said || grown.failed);
    assert.match(grown.said, /^"main text" has a table, or tables, of more than 10000 cells in all/);
    await stillServing(s);
    nothingStoredOrLeft(s, before);
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed');
    // A table and a list of ordinary size are ordinary writing.
    const honest = await tool(s, s.token, 'save_post', article('An honest article', `${WORDS}\n\n${wideTable(6, 40)}\n\n- One\n  - Two\n    - Three\n\n> A quote\n> > and a quote in it`));
    assert.equal(honest.isError, false, honest.said);
    await stillServing(s);
  } finally { await s.stop(); }
});

// The class, and not its next form. With both counts taken away, the table
// and the quote reach the library as they once did. Each then runs its own
// process out of memory, and that is all that happens: one refusal, nothing
// stored, the server up, the other client's site served throughout.
test('a text that runs its reading out of memory is one refusal: the server and the other site go on, and nothing is stored or left behind', async () => {
  const s = await serverProcess({ node: ['--max-old-space-size=256'], args: ['--limit', 'table-cells=1000000000', '--limit', 'nesting=1000000', '--limit', 'read-seconds=600'] });
  try {
    const south = await secondSite(s);
    const before = stored(s);
    for (const [title, body] of Object.entries(COSTLY)) {
      let over = false;
      const doomed = answered(tool(s, s.token, 'save_post', article(title, body))).finally(() => { over = true; });
      await until(`${title}: its work process`, () => childrenOf(s.child.pid).length >= 1 || over);
      // Meanwhile the other client reads a page; the server answers from its own process as well.
      const page = await tool(s, south, 'get_page', { path: '/about/' });
      assert.equal(page.isError, false, `${title}: the other site was not served: ${page.said}`);
      assert.equal((await tool(s, south, 'get_site', {})).data?.name, 'Larkfield Energy Audits');
      const r = await doomed;
      assert.equal(r.failed, undefined, `${title}: the server gave no answer (${r.failed}):\n${s.errors().slice(0, 400)}`);
      assert.equal(r.isError, true, title);
      assert.match(r.said, /^Nothing was changed: reading and building this took more memory than the server allows for one request\./, title);
      await stillServing(s);
      nothingStoredOrLeft(s, before);
    }
    assert.match(fs.readFileSync(path.join(s.dataDir, 'server.log'), 'utf8'), /"level":"limit","site":"north","job":"change","tool":"save_post","limit":"work-memory","is":128/);
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed');
    // The site whose text was refused is not held up either.
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
  } finally { await s.stop(); }
});

// The stack limit. Three thousand quote marks take the library past the stack
// of its process before the memory is used up. That was once answered as a
// fault of the server; it is the text's, and is said so.
test('a text nested too deep for the stack of its reading is one plain refusal', async () => {
  const s = await serverProcess({ node: ['--max-old-space-size=256'], args: ['--limit', 'nesting=1000000'] });
  try {
    const before = stored(s);
    const r = await answered(tool(s, s.token, 'save_post', article('A very deep quote', `${WORDS}\n\n${deepQuote(3000)}`)));
    assert.equal(r.isError, true, r.failed);
    assert.match(r.said, /^Nothing was changed: a text here is nested too deeply to be read \(quotes within quotes, lists within lists, or emphasis within emphasis, many levels down\)\. Write it with less nesting\.$/);
    await stillServing(s);
    nothingStoredOrLeft(s, before);
  } finally { await s.stop(); }
});

// The time limit. The first reading here is the wide table once more, given
// memory enough to go on for a long while; the second never comes back at
// all (test/fixtures/work-faults.mjs). Each is ended when its two seconds are
// up, while the other client's changes go through.
test('a text that runs its reading out of time is one refusal: the other site\'s changes go through meanwhile, and nothing is stored or left behind', async () => {
  const s = await serverProcess({ fixture: 'work-faults.mjs', node: ['--max-old-space-size=256'], args: ['--limit', 'table-cells=1000000000', '--limit', 'work-memory=2048', '--limit', 'work-seconds=2', '--limit', 'read-seconds=600'] });
  try {
    const south = await secondSite(s);
    const before = stored(s).filter((f) => f.startsWith('north'));
    for (const [title, body] of Object.entries({ 'A wide table': COSTLY['A wide table'], 'A reading that never ends': `${WORDS}\n\n[test: spin]` })) {
      const started = Date.now();
      let over = false;
      const doomed = answered(tool(s, s.token, 'save_post', article(title, body))).finally(() => { over = true; });
      const change = await tool(s, south, 'edit_page', { path: '/about/', eyebrow: `Changed during ${title}` });
      assert.equal(change.isError, false, `${title}: the other site's change did not go through: ${change.said}`);
      assert.equal(over, false, `${title}: the other site was served only after the reading was over`);
      const r = await doomed;
      assert.equal(r.failed, undefined, `${title}: the server gave no answer (${r.failed}):\n${s.errors().slice(0, 400)}`);
      assert.equal(r.isError, true, title);
      assert.match(r.said, /^Nothing was changed: reading and building this took longer than the 2 seconds the server allows for one request\./, title);
      assert.ok(Date.now() - started < 6000, `${title}: the refusal came after ${Date.now() - started} ms`);
      await stillServing(s);
      assert.deepEqual(stored(s).filter((f) => f.startsWith('north')), before, 'something was stored');
      assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'work')), [], 'the reading left a folder behind');
      assert.deepEqual(childrenOf(s.child.pid), [], 'the reading left a process behind');
    }
    assert.match(fs.readFileSync(path.join(s.dataDir, 'server.log'), 'utf8'), /"level":"limit","site":"north","job":"change","tool":"save_post","limit":"work-seconds","is":2/);
    assert.equal((await tool(s, s.token, 'get_history', {})).data.versions.length, 1, 'nothing was changed on the site whose texts were refused');
    assert.equal((await tool(s, south, 'get_history', {})).data.versions.length, 3, 'both changes of the other site were saved');
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
  } finally { await s.stop(); }
});

// The boundary's own faults, seen from a client. A work process that cannot
// be started, and one that ends without a word, are each one answer; neither
// reaches the last guard.
test('when no work process can be started, or one ends without an answer, a request is one refusal and the server goes on', async () => {
  const none = await serverProcess({ fixture: 'work-faults.mjs', env: { WORK_FAULT: 'no-start' } });
  try {
    const before = stored(none);
    for (const [name, args] of [['edit_page', { path: '/about/', eyebrow: 'A small change' }], ['get_page', { path: '/about/' }]]) {
      const r = await answered(tool(none, none.token, name, args));
      assert.equal(r.status, 200, r.failed);
      assert.equal(r.isError, true, name);
      assert.match(r.said, /^Nothing was changed: the server could not start the work for this request just now\./, name);
    }
    assert.ok(none.errors().includes('work-faults: no-start for a work process'), 'the server never tried to start a work process');
    await stillServing(none);
    nothingStoredOrLeft(none, before);
  } finally { await none.stop(); }
  const s = await serverProcess({ fixture: 'work-faults.mjs' });
  try {
    const before = stored(s);
    const r = await answered(tool(s, s.token, 'save_post', article('No answer', `${WORDS}\n\n[test: no answer]`)));
    assert.equal(r.isError, true, r.failed);
    assert.match(r.said, /^Something went wrong on the server while doing that, and nothing was changed\./);
    assert.match(fs.readFileSync(path.join(s.dataDir, 'server.log'), 'utf8'), /"level":"error","tool":"save_post","site":"north","error":"Error: a work process ended without an answer \(code 3/);
    await stillServing(s);
    nothingStoredOrLeft(s, before);
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
  } finally { await s.stop(); }
});

// Found by the second look at a2c74a7: a work process got none of the keys
// in its own environment, but could read every one of them from the
// environment the server was started with (/proc/<the server>/environ), and
// from the supervisor's above it. Both now take the keys into their memory
// and write over them there, first thing.
test('a work process cannot read the server\'s keys from the environment the server or its supervisor was started with', async () => {
  const keys = { CLOUDFLARE_API_TOKEN: 'made-up-cloudflare-0f3a9c', INTERNAL_SECRET: 'made-up-internal-secret-b71e44-long-enough', MAIL_KEY: 'made-up-mail-5d20aa', SOME_OTHER_TOKEN: 'made-up-other-91c0' };
  const s = await serverProcess({ fixture: 'work-faults.mjs', env: { ...keys, PLAIN_SETTING: 'plain-value-kept' }, supervised: true });
  const out = tmp('parent-env-');
  const file = path.join(out, 'seen.json');
  try {
    const r = await answered(tool(s, s.token, 'save_post', article('Looks around', `${WORDS}\n\n[test: parent env to ${file}]`)));
    assert.equal(r.isError, false, r.failed || r.said);
    const seen = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [where, text] of Object.entries(seen)) {
      assert.ok(text && !text.startsWith('unreadable'), `the ${where}'s starting environment was read: ${text}`);
      for (const [name, value] of Object.entries(keys)) {
        assert.equal(text.includes(value), false, `${name} is readable in the ${where}'s starting environment`);
        assert.ok(text.includes(`${name}=`), `${name} is still named in the ${where}'s, with nothing in it`);
      }
      assert.ok(text.includes('PLAIN_SETTING=plain-value-kept'), 'a setting that is no key stays');
    }
    // And the server, under its supervisor, has a name for its leases.
    assert.match(seen.server, /SERVER_NAME=site-control-[0-9a-f]{16}/);
  } finally { rm(out); await s.stop(); }
});

// The server keeps a change only when the files a work process left are the
// ones it built and measured. It compares them before it keeps any of them.
test('a work process whose files are not the ones it built: the change is a fault of the server, and nothing of it is stored', async () => {
  const s = await serverProcess({ fixture: 'work-faults.mjs' });
  try {
    const before = stored(s);
    const r = await answered(tool(s, s.token, 'save_post', article('Other files', `${WORDS}\n\n[test: other files]`)));
    assert.equal(r.isError, true, r.failed);
    assert.match(r.said, /^Something went wrong on the server while doing that, and nothing was changed\./);
    assert.match(fs.readFileSync(path.join(s.dataDir, 'server.log'), 'utf8'), /"level":"error","tool":"save_post","site":"north","error":"Error: the files the work process left are not the ones it built/);
    await stillServing(s);
    nothingStoredOrLeft(s, before);
    assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
  } finally { await s.stop(); }
});

// The check's own child process. A process that has ended is waited for until
// its output is read to the end, and that end does not come while something
// the check started still holds the output open. Checks run one at a time for
// all sites, so the server does not wait for it longer than a moment.
test('a check that has ended is over, also while something it started holds its output open: its preview is answered, and the next one runs', async () => {
  const s = await serverProcess({ fixture: 'check-leaves-a-child.mjs', check: 'full' });
  try {
    for (const turn of ['first', 'second']) {
      assert.equal((await tool(s, s.token, 'edit_page', { path: '/about/', eyebrow: `The ${turn} change` })).isError, false);
      const p = await Promise.race([
        answered(tool(s, s.token, 'preview', {})),
        new Promise((r) => { setTimeout(() => r({ waiting: true }), 15000).unref(); }),
      ]);
      assert.equal(p.waiting, undefined, `after 15 seconds the ${turn} preview still waits for a check whose process has ended`);
      assert.match(String(p.said), /A problem that the test made up/, p.failed);
    }
    assert.equal(s.errors().split('check-leaves-a-child: a check ends').length - 1, 2, 'the server did not start a check for each preview');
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

// A reading under way when the server ends. After the last guard the server's
// own way out ends it. After a kill, where no code of the server runs, the
// work process ends itself. Either way the next start finds the data as it
// was, clears what was left, and serves.
test('a reading under way ends with the server, whether the last guard ends it or a kill does; started again, nothing of it is left', async () => {
  // Its reading is done and its process then never ends, as one stuck in a text would not.
  const doomedPost = article('Never read to its end', `${WORDS}\n\n[test: never leave]`);
  const guarded = await serverProcess({ fixture: ['stray-faults.mjs', 'work-faults.mjs'], args: ['--grace', '1', '--limit', 'work-seconds=120'] });
  let killed = null, again = null;
  try {
    const before = stored(guarded);
    const cut = answered(tool(guarded, guarded.token, 'save_post', doomedPost));
    await until('the work process', () => childrenOf(guarded.child.pid).length === 1);
    const [reading] = childrenOf(guarded.child.pid);
    guarded.child.kill('SIGUSR2'); // the last guard fires
    assert.deepEqual(await guarded.ended, { code: 70, signal: null });
    assert.ok((await cut).failed, 'the request whose reading never ends was answered');
    await until('the work process to be ended', () => !running(reading), 3000);
    assert.deepEqual(fs.readdirSync(path.join(guarded.dataDir, 'work')), [], 'the way out left the reading\'s folder');
    assert.deepEqual(stored(guarded), before);

    killed = await serverProcess({ fixture: 'work-faults.mjs', dataDir: guarded.dataDir, args: ['--limit', 'work-seconds=120'] });
    answered(tool(killed, killed.token, 'save_post', doomedPost));
    await until('the work process', () => childrenOf(killed.child.pid).length === 1);
    const [orphan] = childrenOf(killed.child.pid);
    killed.child.kill('SIGKILL');
    await killed.ended;
    await until('the work process to end itself', () => !running(orphan), 5000);
    assert.equal(fs.readdirSync(path.join(killed.dataDir, 'work')).length, 1, 'the folder of the reading that was cut off');

    again = await serverProcess({ dataDir: guarded.dataDir });
    assert.deepEqual(fs.readdirSync(path.join(again.dataDir, 'work')), [], 'the new start did not clear the folder');
    assert.deepEqual(stored(again), before, 'something of the readings that were cut off was stored');
    assert.equal((await tool(again, again.token, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
    assert.equal((await tool(again, again.token, 'get_history', {})).data.versions.length, 2);
    await stillServing(again);
  } finally { if (again) await again.stop(); if (killed) await killed.stop(); await guarded.stop(); }
});
