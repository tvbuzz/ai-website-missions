// What the test files share. Nothing here reaches past this machine: the
// publisher is wired to the local fake, and its fetch refuses any other host.

import { mkdtemp, rm, cp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { checkSettings, connectPublisher } from '../src/index.js';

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
  const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env, fetch: localOnlyFetch, log: (line) => logs.push(line) });
  t.after(async () => {
    await fake.close();
    await rm(work, { recursive: true, force: true });
  });
  // The customer's own domain, once the Worker exists. Attaching a domain is
  // not this module's work; the fake does it as a person would have.
  const attachDomain = () => fake.attachDomain(new URL(DOMAIN).host, settings.workerName);
  return { key, env, settings, fake, work, stateDir, logs, publisher, attachDomain };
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
