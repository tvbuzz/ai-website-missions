// What the test files share. Nothing here reaches past this machine: the
// publisher is wired to the local fake, and its fetch refuses any other host.

import { mkdtemp, rm, cp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { checkSettings, connectPublisher, servedPath } from '../src/index.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLE_DIR = join(ROOT, 'sample');
export const SAMPLE_SITE = join(SAMPLE_DIR, 'site');
export const SAMPLE_SETTINGS = join(SAMPLE_DIR, 'site.settings.json');
export const DOMAIN = 'https://www.example.com';

// A made-up key, new on every run. It opens nothing anywhere.
export const madeUpKey = () => `made-up-${randomBytes(24).toString('base64url')}`;

// The only fetch the publisher gets in these tests.
export function localOnlyFetch(input, init) {
  const { hostname } = new URL(typeof input === 'string' ? input : input.url);
  if (hostname !== '127.0.0.1') throw new Error(`A test tried to reach "${hostname}"`);
  return fetch(input, init);
}

// The waits between tries of a call are skipped in the tests.
export const noWait = async () => {};

// A connection that fails at one request. Requests are counted as the
// publisher sends them, and at the nth one of them:
//
//   'before'        the line goes before the request leaves. Cloudflare never
//                   gets it.
//   'after'         Cloudflare gets the request and does what it asks, and the
//                   answer never comes back.
//   'refused'       the request is answered with a plain 403, and Cloudflare
//                   does nothing.
//   'server error'  Cloudflare gets the request and does what it asks, and a
//                   500 comes back in place of the answer.
//
// After 'before' and 'after' every later request fails too, as it would with
// the network gone, so that further tries of the same call do not get through.
export function cutAt(nth, when) {
  let seen = 0;
  let down = false;
  let happened = false;
  const lost = () => new TypeError('fetch failed', { cause: new Error('the connection was lost (a test cut it)') });
  const answer = (status, message) =>
    new Response(JSON.stringify({ result: null, success: false, errors: [{ code: 10000, message }], messages: [] }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetch = async (input, init) => {
    seen += 1;
    if (down) throw lost();
    if (seen !== nth) return localOnlyFetch(input, init);
    happened = true;
    if (when === 'refused') return answer(403, 'Authentication error');
    if (when === 'server error') {
      await (await localOnlyFetch(input, init)).arrayBuffer();
      return answer(500, 'Internal error');
    }
    down = true;
    if (when === 'after') await (await localOnlyFetch(input, init)).arrayBuffer();
    throw lost();
  };
  return { fetch, happened: () => happened };
}

export async function sampleSettings(overrides = {}) {
  const raw = { ...JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8')), ...overrides };
  for (const name of Object.keys(raw)) if (raw[name] === undefined) delete raw[name];
  return checkSettings(raw, { baseDir: SAMPLE_DIR, env: {} });
}

// A fake Cloudflare, an empty record folder and a publisher between them.
export async function setUp(t, { fake: fakeOptions = {}, settings: overrides = {} } = {}) {
  const key = madeUpKey();
  const settings = await sampleSettings(overrides);
  const fake = await startFakeCloudflare({ apiToken: key, accountId: settings.accountId, ...fakeOptions });
  const work = await mkdtemp(join(tmpdir(), 'publisher-test-'));
  const stateDir = join(work, 'state');
  const logs = [];
  const env = { CLOUDFLARE_API_TOKEN: key };
  // Another publisher on the same fake: other settings (a second site, or the
  // same site told to adopt), another connection, another record folder.
  const connect = (other = {}) =>
    connectPublisher({
      settings: other.settings ?? settings,
      stateDir: other.stateDir ?? stateDir,
      apiBase: fake.apiBase,
      env: other.env ?? env,
      fetch: other.fetch ?? localOnlyFetch,
      log: (line) => (other.logs ?? logs).push(line),
      sleep: noWait,
      onRecordWrite: other.onRecordWrite,
    });
  const publisher = connect();
  t.after(async () => {
    await fake.close();
    await rm(work, { recursive: true, force: true });
  });
  // The customer's own domain, once the Worker exists. Attaching a domain is
  // not this module's work; the fake does it as a person would have.
  const attachDomain = () => fake.attachDomain(new URL(DOMAIN).host, settings.workerName);
  return { key, env, settings, fake, work, stateDir, logs, publisher, connect, attachDomain };
}

// A copy of the sample site with some files changed, added or removed.
// changes: { 'index.html': 'new text' | Buffer | null (remove) }
export async function siteCopy(work, name, changes = {}) {
  const dir = join(work, name);
  await cp(SAMPLE_SITE, dir, { recursive: true });
  for (const [path, content] of Object.entries(changes)) {
    const target = join(dir, path);
    if (content === null) {
      await rm(target);
    } else {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
  return dir;
}

// Every file under a folder, as paths relative to it, sorted.
export async function filesUnder(dir, relative = '') {
  const found = [];
  for (const entry of await readdir(join(dir, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await filesUnder(dir, path)));
    else found.push(path);
  }
  return found.sort();
}

// The calls the fake received, as "POST /scripts/x/deployments 200".
export function callLines(fake, from = 0) {
  return fake.calls.slice(from).map((call) => `${call.method} ${call.path.replace(/^.*?\/workers(?=\/)/, '').replace(/\?.*$/, '')} ${call.status}`);
}

export async function bodyOf(response) {
  return Buffer.from(await response.arrayBuffer());
}

// Fetches every file of a build folder from an address, at the address the
// site's settings serve it at, and returns what came back. With `disk` it
// returns, in the same form, what the files on disk say should come back:
// 200, and the folder's own bytes. Nothing in it comes from the publisher's
// record.
export async function photograph(fake, base, dir, htmlHandling, { disk = false } = {}) {
  const picture = {};
  for (const path of await filesUnder(dir)) {
    if (disk) {
      const bytes = await readFile(join(dir, path));
      picture[path] = { status: 200, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      continue;
    }
    const response = await fake.siteFetch(new URL(servedPath(`/${path}`, htmlHandling), base));
    const bytes = await bodyOf(response);
    picture[path] = { status: response.status, type: response.headers.get('content-type'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  return picture;
}

// A connection on which Cloudflare's answers about a Worker itself (looked up
// or created, not its versions) come without one field: "id" or "subdomain".
// For the cases where the real answer may be shaped otherwise than the pages
// say.
export function workerAnswersWithout(field) {
  return async (input, init) => {
    const response = await localOnlyFetch(input, init);
    const { pathname } = new URL(typeof input === 'string' ? input : input.url);
    if (!/\/workers\/workers(\/[^/]+)?$/.test(pathname) || !response.ok) return response;
    const body = await response.json();
    if (body.result) delete body.result[field];
    return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
  };
}
