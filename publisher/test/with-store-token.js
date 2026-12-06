// What the tests of the step "store-token" share: a fake Cloudflare, a
// stand-in lead store that is both the Worker "lead-store" on the account and
// an admin interface on this machine, a publisher and the step between them,
// and a record of everything that any of them wrote, so that a test can
// search all of it for a token.
//
// Nothing here reaches past this machine, and every value is made up.

import assert from 'node:assert/strict';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { setUp, localOnlyFetch, noWait, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { storeSettings, STORE, NAME } from './with-store.js';
import { startFakeLeadStore } from './fake-lead-store.js';
import { connectStoreToken, createLeadStoreAdmin } from '../src/index.js';

export { STORE, NAME };
export const SITE = 'sample-site';
// What the store is told of a site it does not have yet. Made up.
export const AT_STORE = { name: 'A Made-up Sample Site', origin: 'https://www.example.com', notify_to: ['office@example.com'] };
export const SECRET = { type: 'secret_text', name: 'LEAD_STORE_TOKEN' };

// ---- Which call is which --------------------------------------------------

const pathOf = (input) => new URL(typeof input === 'string' ? input : input.url).pathname;
const methodOf = (init) => (init?.method ?? 'GET').toUpperCase();
export const isSetSecret = (input, init) => methodOf(init) === 'PATCH' && /\/workers\/workers\/[^/]+\/versions\/latest$/.test(pathOf(input));
export const isVersionList = (input, init) => methodOf(init) === 'GET' && /\/workers\/workers\/[^/]+\/versions$/.test(pathOf(input));
export const isNewVersion = (input, init) => methodOf(init) === 'POST' && /\/workers\/workers\/[^/]+\/versions$/.test(pathOf(input));
export const isMint = (input, init) => methodOf(init) === 'POST' && /\/v1\/admin\/sites\/[^/]+\/tokens$/.test(pathOf(input));
export const isWithdraw = (input, init) => methodOf(init) === 'DELETE' && /\/v1\/admin\/sites\/[^/]+\/tokens\/[0-9a-f]{12}$/.test(pathOf(input));
export const isTokenList = (input, init) => methodOf(init) === 'GET' && /\/v1\/admin\/sites\/[^/]+\/tokens$/.test(pathOf(input));

const lost = () => new TypeError('fetch failed', { cause: new Error('the connection was lost (a test cut it)') });
export const cloudflareSays = (status, code, message) =>
  new Response(JSON.stringify({ result: null, success: false, errors: [{ code, message }], messages: [] }), { status, headers: { 'content-type': 'application/json' } });
export const storeSays = (status, error, message) => Response.json({ ok: false, error, message }, { status });

// A connection on which the calls that `which` picks go wrong, `times` times
// (every time, by default), and every other call goes through:
//
//   'before'   the line goes before the request leaves: nothing arrives
//   'after'    the request arrives and is done, and no answer comes back
//   a function gets (send, input, init) and returns the answer to give;
//              send() lets the request through and returns the real answer
export function cutWhere(which, how, { times = Infinity, inner = localOnlyFetch } = {}) {
  let left = times;
  let hits = 0;
  const fetch = async (input, init) => {
    if (left <= 0 || !which(input, init)) return inner(input, init);
    left -= 1;
    hits += 1;
    if (how === 'before') throw lost();
    if (how === 'after') {
      await (await inner(input, init)).arrayBuffer();
      throw lost();
    }
    return how(() => inner(input, init), input, init);
  };
  return { fetch, hits: () => hits };
}

// An answer from Cloudflare with its result rewritten.
export const withResult = (change) => async (send) => {
  const response = await send();
  const body = await response.json();
  body.result = change(body.result);
  return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
};

// ---- Builds ----------------------------------------------------------------

const STRIP = '<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication.</p></aside>';
const PAGES = ['404.html', 'about/index.html', 'blog/first-post/index.html', 'index.html'];
// A draft laid out as the generator lays one out: build.json beside the
// folder of pages, and the draft strip in every page.
export async function draftBuild(work, name = 'draft', text = 'a draft') {
  const out = join(work, name);
  const pub = join(out, 'public');
  await cp(SAMPLE_SITE, pub, { recursive: true });
  for (const page of PAGES) {
    const at = join(pub, page);
    const html = await readFile(at, 'utf8');
    await writeFile(at, html.replace('<body>', `<body>\n${STRIP}<!-- ${text} -->`));
  }
  await writeFile(join(out, 'build.json'), `${JSON.stringify({ core: { name: 'made-up-core', version: '0.0.0' }, draft: true, draft_notice: 'Draft, not for publication.', pages: [] }, null, 2)}\n`);
  return pub;
}

// ---- The search -----------------------------------------------------------

// The forms a secret could be written in: whole, in pieces of sixteen
// characters, and whole in base64, base64url, hex (in small and in capital
// letters) and as a web address writes it.
export function tracesOf(secret) {
  const hex = Buffer.from(secret).toString('hex');
  const traces = new Set([secret, Buffer.from(secret).toString('base64'), Buffer.from(secret).toString('base64url'), hex, hex.toUpperCase(), encodeURIComponent(secret)]);
  for (let at = 0; at + 16 <= secret.length; at += 1) traces.add(secret.slice(at, at + 16));
  return [...traces];
}
export const holds = (text, secret) => tracesOf(secret).some((trace) => text.includes(trace));

// Every file under a folder, with its bytes as text. A folder that cannot be
// read fails the search: nothing is passed over in silence.
async function everyFile(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const at = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await everyFile(at)));
    else found.push([at, (await readFile(at)).toString('latin1')]);
  }
  return found;
}

// An error as text, with everything that hangs on it: its message and stack,
// its cause and that one's, and every field of each, however deep, also
// those that are not listed when an error is printed.
export function errorText(error) {
  const seen = new Set();
  const parts = [];
  for (let at = error; at && typeof at === 'object' && !seen.has(at); at = at.cause) {
    seen.add(at);
    parts.push(String(at.message), String(at.stack), inspect(at, { depth: 12, showHidden: true, getters: false, breakLength: Infinity, maxStringLength: Infinity, maxArrayLength: Infinity }));
  }
  return parts.join('\n');
}

// ---- The set-up -----------------------------------------------------------

export async function setUpStep(t, { settings: overrides = {} } = {}) {
  const made = await setUp(t);
  const store = await startFakeLeadStore();
  t.after(() => store.close());
  made.fake.addWorker(STORE, { handler: store.handler });
  const settings = await storeSettings(overrides);
  const env = { ...made.env, LEAD_STORE_ADMIN_TOKEN: store.adminToken };

  // Everything that passes between this side and the two services, both ways.
  const wire = [];
  const watched = (inner = localOnlyFetch) => async (input, init = {}) => {
    const entry = { to: new URL(String(input)).host === new URL(store.url).host ? 'store' : 'cloudflare', method: methodOf(init), url: String(input), headers: JSON.stringify(init.headers ?? {}), body: init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'), answer: null };
    wire.push(entry);
    const response = await inner(input, init);
    // An answer that breaks off while it is read is for the caller to meet.
    entry.answer = await response.clone().text().catch(() => '<an answer that broke off>');
    return response;
  };
  // Everything that this side said, returned or threw. A test empties
  // made.logs between its steps to read the lines of one run; the search
  // reads every line that was ever logged, so each goes into a second list
  // that nothing empties.
  const everyLog = [...made.logs];
  const push = made.logs.push.bind(made.logs);
  Object.defineProperty(made.logs, 'push', {
    enumerable: false,
    value: (...lines) => {
      everyLog.push(...lines);
      return push(...lines);
    },
  });
  const said = { logs: everyLog, returned: [], thrown: [], printed: [] };

  const connect = (other = {}) => made.connect({ settings, env, ...other, fetch: watched(other.fetch) });
  const publisher = connect();
  const step = (other = {}) =>
    connectStoreToken({
      settings: other.settings ?? settings,
      stateDir: other.stateDir ?? made.stateDir,
      apiBase: made.fake.apiBase,
      storeUrl: other.storeUrl ?? store.url,
      env: other.env ?? env,
      fetch: watched(other.fetch),
      log: (line) => made.logs.push(line),
      sleep: noWait,
      ...(other.newRun ? { newRun: other.newRun } : {}),
      ...(other.clock ? { clock: other.clock } : {}),
    });
  // One run of the step. What it returns or throws is kept for the search.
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

  const submit = (base = DOMAIN, lead = { name: 'A Visitor', email: 'visitor@example.com' }) =>
    made.fake.siteFetch(`${base}/api/forms/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lead) });
  const versions = () => made.fake.inspect(NAME).versions;
  const record = async () => JSON.parse(await readFile(join(made.stateDir, SITE, 'record.json'), 'utf8'));
  const noted = async () => (await record()).storeToken ?? null;

  // The search: none of the tokens that the store ever showed, and neither
  // of the two keys, is in anything this side wrote. Of all that this side
  // sends, a token may be in one place only: the body of the call that sets
  // it at Cloudflare, and that call goes out once for a token. Of what comes
  // back, which is the other side's text: in the store's answer that showed
  // it, and in Cloudflare's answer to the call that carried it (a test has
  // Cloudflare quote the request back). The admin token may be in the header
  // of a request to the store; Cloudflare's key in the header of a request
  // to Cloudflare.
  async function searched() {
    const files = await everyFile(made.work);
    assert.ok(files.length > 0, 'the search found no file to read under the test\'s folder');
    const texts = [
      ...said.logs.map((line, i) => [`log line ${i + 1}`, line]),
      ...said.returned.map((value, i) => [`returned value ${i + 1}`, JSON.stringify(value)]),
      ...said.thrown.map((error, i) => [`error ${i + 1}`, errorText(error)]),
      ...said.printed.map((text, i) => [`printed text ${i + 1}`, text]),
      ...files.map(([path, text]) => [`the file ${path}`, text]),
    ];
    const tokens = store.given();
    for (const token of tokens) {
      for (const [where, text] of texts) assert.equal(holds(text, token), false, `a token of the store is in ${where}`);
      for (const entry of wire) {
        const where = `${entry.method} ${entry.url}`;
        assert.equal(holds(entry.url, token), false, `a token is in the address of ${where}`);
        assert.equal(holds(entry.headers, token), false, `a token is in a header of ${where}`);
        const maySend = entry.to === 'cloudflare' && isSetSecret(entry.url, { method: entry.method });
        // An answer is the other side's text. The store shows a token in the
        // answer that makes it, and a test has Cloudflare quote the request
        // back in a refusal of the call that carried it.
        const mayAnswer = (entry.to === 'store' && isMint(entry.url, { method: entry.method })) || maySend;
        if (!mayAnswer) assert.equal(holds(entry.answer ?? '', token), false, `a token is in the answer to ${where}`);
        if (!maySend) assert.equal(holds(entry.body, token), false, `a token is in the body of ${where}`);
      }
      const sent = wire.filter((entry) => holds(entry.body, token)).length;
      assert.ok(sent <= 1, `a token went out in ${sent} calls: it is sent once and never again`);
    }
    for (const [name, key, home] of [['the store\'s admin token', store.adminToken, 'store'], ['Cloudflare\'s key', made.key, 'cloudflare']]) {
      for (const [where, text] of texts) assert.equal(holds(text, key), false, `${name} is in ${where}`);
      for (const entry of wire) {
        const where = `${entry.method} ${entry.url}`;
        assert.equal(holds(`${entry.url}\n${entry.body}`, key), false, `${name} is in ${where}, outside its header`);
        // What its own service answers is that service's text (a test has
        // one quote the header back). The other service never has it.
        if (entry.to !== home) assert.equal(holds(`${entry.headers}\n${entry.answer ?? ''}`, key), false, `${name} went to the other service, with ${where}`);
      }
    }
    return { tokens: tokens.length, texts: texts.length, wire: wire.length, files: files.length };
  }

  // The mark that a note keeps of the store it was made at.
  const storeMark = createLeadStoreAdmin({ baseUrl: store.url, env: {} }).mark;

  return { ...made, env, settings, store, storeMark, wire, said, watch: watched, connect, publisher, step, run, failing, submit, versions, record, noted, searched };
}
