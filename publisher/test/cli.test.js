// The command line, driven in-process: the dry run, the guard words, and a
// whole up-and-back through the commands against the local fake.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, copyFile, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { setUp, siteCopy, filesUnder, callLines, localOnlyFetch, madeUpKey, SAMPLE_SITE, SAMPLE_SETTINGS, ROOT, DOMAIN } from './helpers.js';
import { run } from '../src/cli.js';

async function cli(args, { env = {}, fetch = localOnlyFetch } = {}) {
  const out = [];
  const err = [];
  const code = await run(args, { env, fetch, out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const noNetwork = async () => {
  throw new Error('This command opened a connection');
};
const exists = (path) => access(path).then(() => true, () => false);

test('dry-run prints each call a real publish would make, in order, with no network', async () => {
  const { code, out, err } = await cli(['dry-run', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS], { fetch: noNetwork });
  assert.equal(code, 0);
  assert.equal(err, '');
  const account = 'https://api.cloudflare.com/client/v4/accounts/00000000000000000000000000000000/workers';
  const calls = out.split('\n').filter((line) => /^ {3}(GET|POST|PUT|DELETE) /.test(line)).map((line) => line.trim());
  assert.deepEqual(calls, [
    `GET ${account}/workers/site-sample-site`,
    `POST ${account}/workers`,
    `POST ${account}/scripts/site-sample-site/assets-upload-session`,
    `POST ${account}/assets/upload?base64=true`,
    `POST ${account}/workers/site-sample-site/versions?deploy=false`,
    `POST ${account}/scripts/site-sample-site/deployments`,
  ]);
  assert.match(out, /The build: 11 files, [\d,]+ bytes\. It would become version 1; 11 files would be sent\./);
  // Every file of the folder is named, with the hash it would be sent under.
  for (const path of await filesUnder(SAMPLE_SITE)) assert.match(out, new RegExp(`^ {5}[0-9a-f]{32} +\\d+ {2}/${path.replace(/[.]/g, '\\.')}$`, 'm'));
  assert.match(out, /"subdomain": \{\s+"enabled": false,\s+"previews_enabled": true/);
  assert.match(out, /"run_worker_first": \[\s+"\/api\/forms\/\*"/);
  assert.match(out, /Authorization: Bearer <upload token> \(from the answer to "register the file list"\)/);
});

test('dry-run --json gives the same plan as data, and a record makes it plan a later publish', async (t) => {
  const { publisher, stateDir, work } = await setUp(t);
  const first = JSON.parse((await cli(['dry-run', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--json'], { fetch: noNetwork })).out);
  assert.deepEqual(first.calls.map((call) => [call.number, call.part, call.step]), [
    [1, 'publish', 'look up the Worker'],
    [2, 'publish', 'create the Worker'],
    [3, 'publish', 'register the file list'],
    [4, 'publish', 'upload files'],
    [5, 'publish', 'create a version'],
    [6, 'make live', 'make a version live'],
  ]);
  assert.equal(first.filesToSend, 11);

  // After a real publish into a record, the plan for a changed build is shorter.
  await publisher.publish(SAMPLE_SITE);
  const changed = await siteCopy(work, 'second', { 'index.html': 'second\n' });
  const later = JSON.parse((await cli(['dry-run', changed, '--settings', SAMPLE_SETTINGS, '--state', stateDir, '--json'], { fetch: noNetwork })).out);
  assert.equal(later.version, 2);
  assert.equal(later.filesToSend, 1);
  assert.deepEqual(later.calls.map((call) => call.step), ['look up the Worker', 'register the file list', 'upload files', 'create a version', 'make a version live']);
  assert.ok(later.notes.some((note) => /It is looked up first: a real publish stops if it is gone/.test(note)));
  // The dry run wrote nothing into the record.
  assert.equal((await publisher.listVersions()).length, 1);
});

test('a command that calls Cloudflare needs --real said, and a key set; without either nothing is sent or saved', async (t) => {
  const { work } = await setUp(t);
  const state = join(work, 'never-made');
  const base = ['--settings', SAMPLE_SETTINGS, '--state', state];

  const unsaid = await cli(['publish', SAMPLE_SITE, ...base], { env: { CLOUDFLARE_API_TOKEN: madeUpKey() }, fetch: noNetwork });
  assert.equal(unsaid.code, 1);
  assert.match(unsaid.err, /This command calls Cloudflare\. Add --real to mean it, or use "dry-run"/);

  for (const command of [['publish', SAMPLE_SITE], ['live', '1'], ['back'], ['status']]) {
    const keyless = await cli([...command, ...base, '--real'], { env: {}, fetch: noNetwork });
    assert.equal(keyless.code, 1, command[0]);
    assert.match(keyless.err, /CLOUDFLARE_API_TOKEN is not set, so nothing was sent and nothing was saved/);
  }
  assert.equal(await exists(state), false);
});

test('the key is never sent to an address that is not Cloudflare\'s or this machine', async (t) => {
  const { work } = await setUp(t);
  const key = madeUpKey();
  const base = ['publish', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--state', join(work, 'state-2')];
  for (const address of ['https://api.example.com/client/v4', 'http://10.0.0.5:8787/client/v4', 'https://127.0.0.1/client/v4']) {
    const refused = await cli([...base, '--api-base', address], { env: { CLOUDFLARE_API_TOKEN: key }, fetch: noNetwork });
    assert.equal(refused.code, 1, address);
    assert.match(refused.err, /--api-base takes only an address on this machine/);
  }
});

test('bad input is answered with one plain line', async () => {
  const one = async (args, pattern) => {
    const result = await cli(args, { fetch: noNetwork });
    assert.equal(result.code, 1, args.join(' '));
    assert.match(result.err, pattern);
    assert.equal(result.err.split('\n').length, 1);
  };
  await one(['dry-run', SAMPLE_SITE], /--settings <file> is needed/);
  await one(['dry-run', '--settings', SAMPLE_SETTINGS], /dry-run needs the folder/);
  await one(['dry-run', join(ROOT, 'no-such-folder'), '--settings', SAMPLE_SETTINGS], /is not a folder/);
  await one(['list', '--settings', SAMPLE_SETTINGS], /--state <dir> is needed/);
  await one(['shout', '--settings', SAMPLE_SETTINGS, '--state', '/tmp/x'], /Unknown command "shout"/);
  await one(['publish', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--loud'], /Unknown option --loud/);
  await one(['preview', 'two', '--settings', SAMPLE_SETTINGS, '--state', '/tmp/x'], /must be a version number/);
  assert.equal((await cli(['help'])).code, 0);
  assert.equal((await cli([])).code, 2);
});

test('up and back through the commands alone', async (t) => {
  const { fake, key, stateDir, work, attachDomain, settings } = await setUp(t);
  const env = { CLOUDFLARE_API_TOKEN: key };
  // The interface is on this machine; the site's addresses are the fake's edge.
  const fetch = (input, init) => (new URL(String(input)).hostname === '127.0.0.1' ? localOnlyFetch(input, init) : fake.siteFetch(input, init));
  const base = ['--settings', SAMPLE_SETTINGS, '--state', stateDir];
  const remote = [...base, '--api-base', fake.apiBase];
  const go = async (args) => {
    const result = await cli(args, { env, fetch });
    assert.equal(result.code, 0, `${args.join(' ')}: ${result.err}`);
    assert.equal(`${result.out}\n${result.err}`.includes(key), false);
    return result;
  };

  const one = JSON.parse((await go(['publish', SAMPLE_SITE, '--message', 'First', ...remote])).out);
  assert.equal(one.version, 1);
  attachDomain();
  const preview = (await go(['preview', '1', ...base])).out;
  assert.equal(preview, one.previewUrl);
  await go(['live', '1', ...remote]);
  assert.equal(JSON.parse((await go(['verify', '1', '--url', DOMAIN, ...base])).out).ok, true);

  const second = await siteCopy(work, 'second', { 'index.html': 'second\n' });
  await go(['publish', second, ...remote]);
  await go(['live', '2', ...remote]);
  const wrong = await cli(['verify', '1', '--url', DOMAIN, ...base], { env, fetch });
  assert.equal(wrong.code, 1, 'verify answers 1 when the site is not that version');

  const back = JSON.parse((await go(['back', ...remote])).out);
  assert.equal(back.version, 1);
  assert.equal(back.from, 2);
  assert.equal(JSON.parse((await go(['verify', '1', '--url', DOMAIN, ...base])).out).ok, true);
  assert.deepEqual(JSON.parse((await go(['list', ...base])).out).map((entry) => [entry.version, entry.live]), [[1, true], [2, false]]);
  assert.equal(JSON.parse((await go(['status', ...remote])).out).inStep, true);
  assert.equal(JSON.parse((await go(['back', '--to', '2', ...remote])).out).version, 2);

  const out = join(work, 'exported');
  await go(['export', '1', out, ...base]);
  for (const path of await filesUnder(SAMPLE_SITE)) {
    assert.ok((await readFile(join(out, path))).equals(await readFile(join(SAMPLE_SITE, path))), path);
  }
  assert.equal(fake.inspect(settings.workerName).deployments.length, 4);
});

test('the installed command runs the dry run as a process of its own', async () => {
  const env = { PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' };
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(ROOT, 'bin/publisher.js'), 'dry-run', 'sample/site', '--settings', 'sample/site.settings.json'], { cwd: ROOT, env });
  assert.equal(stderr, '');
  assert.match(stdout, /^Dry run for site "sample-site", Worker "site-sample-site"\. Nothing was sent, and no key was read\./);
  assert.match(stdout, /6\. make a version live/);
});

test('the dry run of a later publish plans what a real one does: a switched-on address, an unchanged build, a build saved and not sent', async (t) => {
  const { publisher, stateDir, work, fake, settings, key, env } = await setUp(t);
  const numbersAndStates = async (from) => (await from.listVersions()).map((entry) => [entry.version, entry.status]);
  await publisher.publish(SAMPLE_SITE);
  const plan = async (folder, settingsFile = SAMPLE_SETTINGS) => JSON.parse((await cli(['dry-run', folder, '--settings', settingsFile, '--state', stateDir, '--json'], { fetch: noNetwork })).out);

  // The same build as the latest version: nothing would be sent, as a real publish says.
  const same = await plan(SAMPLE_SITE);
  assert.deepEqual([same.version, same.unchanged, same.calls.length, same.filesToSend], [1, true, 0, 0]);
  const before = fake.calls.length;
  assert.equal((await publisher.publish(SAMPLE_SITE)).unchanged, true);
  assert.equal(fake.calls.length, before);
  assert.match((await cli(['dry-run', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--state', stateDir], { fetch: noNetwork })).out, /It is the same as version 1; nothing would be sent\./);

  // The settings newly ask for the workers.dev address: the real publish
  // switches it on, so the plan shows that call.
  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  await copyFile(join(ROOT, 'sample/lead-form.js'), join(work, 'lead-form.js'));
  await writeFile(join(work, 'with-address.json'), JSON.stringify({ ...raw, workersDev: true }));
  const changed = await siteCopy(work, 'second', { 'index.html': 'second\n' });
  const withAddress = await plan(changed, join(work, 'with-address.json'));
  assert.deepEqual(withAddress.calls.map((call) => call.step), ['look up the Worker', "set the Worker's addresses", 'register the file list', 'upload files', 'create a version', 'make a version live']);
  const mark = fake.calls.length;
  const real = await run(['publish', changed, '--settings', join(work, 'with-address.json'), '--state', stateDir, '--api-base', fake.apiBase], { env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, out: () => {}, err: () => {} });
  assert.equal(real, 0);
  assert.deepEqual(callLines(fake, mark).slice(0, 2), [`GET /workers/${settings.workerName} 200`, `POST /scripts/${settings.workerName}/subdomain 200`]);
  assert.equal(fake.inspect(settings.workerName).subdomainEnabled, true);

  // A third build that was saved and never sent, since the key was missing:
  // the plan takes it up under its own number, as the real publish then does.
  const third = await siteCopy(work, 'third', { 'index.html': 'third\n' });
  const noKey = await run(['publish', third, '--settings', join(work, 'with-address.json'), '--state', stateDir, '--api-base', fake.apiBase], { env: {}, fetch: localOnlyFetch, out: () => {}, err: () => {} });
  assert.equal(noKey, 1);
  const waiting = await numbersAndStates(publisher);
  assert.deepEqual(waiting, [[1, 'uploaded'], [2, 'uploaded']], 'the command line saves nothing without a key');
  env.CLOUDFLARE_API_TOKEN = '';
  await assert.rejects(publisher.publish(third), /is not set, so nothing was sent/);
  env.CLOUDFLARE_API_TOKEN = key;
  assert.deepEqual(await numbersAndStates(publisher), [[1, 'uploaded'], [2, 'uploaded'], [3, 'saved']]);
  const resumed = await plan(third, join(work, 'with-address.json'));
  assert.deepEqual([resumed.version, resumed.unchanged ?? false], [3, false]);
  assert.equal((await publisher.publish(third)).version, 3);
});
