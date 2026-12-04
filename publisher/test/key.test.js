// The key. It is read from one environment variable at the moment of a call,
// travels in one header to one host, and appears nowhere else: not in the
// record, not in a log line, not in an error, not in the dry run.
//
// The "key" in these tests is a made-up string, new on every run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, siteCopy, filesUnder, madeUpKey, localOnlyFetch, sampleSettings, SAMPLE_SITE, SAMPLE_SETTINGS, SAMPLE_DIR, ROOT, DOMAIN } from './helpers.js';
import { connectPublisher, checkSettings, planPublish, formatPlan, TOKEN_VARIABLE } from '../src/index.js';
import { scrub, assertNoKeys } from '../src/redact.js';
import { run } from '../src/cli.js';

test('the variable is named CLOUDFLARE_API_TOKEN, and nothing in this module sets it', async () => {
  assert.equal(TOKEN_VARIABLE, 'CLOUDFLARE_API_TOKEN');
  // No file that ships assigns the variable or carries a value for it.
  for (const path of await filesUnder(ROOT)) {
    if (path.startsWith('node_modules/')) continue;
    const text = await readFile(join(ROOT, path), 'latin1');
    assert.doesNotMatch(text, /CLOUDFLARE_API_TOKEN\s*=\s*["']?[A-Za-z0-9_-]{20,}/, path);
    assert.doesNotMatch(text, /process\.env\.CLOUDFLARE_API_TOKEN\s*=/, path);
  }
});

test('with the variable unset nothing is sent', async (t) => {
  const { fake, settings, stateDir } = await setUp(t);
  for (const env of [{}, { CLOUDFLARE_API_TOKEN: '' }, { CLOUDFLARE_API_TOKEN: '   ' }]) {
    const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env, fetch: localOnlyFetch });
    await assert.rejects(publisher.publish(SAMPLE_SITE), /The environment variable CLOUDFLARE_API_TOKEN is not set, so nothing was sent/);
    await assert.rejects(publisher.status(), /is not set, so nothing was sent/);
  }
  assert.equal(fake.calls.length, 0);
});

test('a wrong key is refused, and neither key shows in the error', async (t) => {
  const { fake, settings, stateDir, key } = await setUp(t);
  const wrong = madeUpKey();
  const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: wrong }, fetch: localOnlyFetch });
  const error = await publisher.publish(SAMPLE_SITE).then(
    () => null,
    (caught) => caught,
  );
  assert.match(error.message, /Cloudflare refused "look up the Worker" \(HTTP 403\)/);
  assert.equal(error.message.includes(wrong), false);
  assert.equal(error.message.includes(key), false);
  assert.equal(fake.hasWorker(settings.workerName), false);
});

test('after a whole run the key is in no file of the record, no log line and no returned value', async (t) => {
  const { publisher, fake, settings, stateDir, work, logs, key, attachDomain } = await setUp(t);
  const returned = [];
  returned.push(await publisher.publish(SAMPLE_SITE, { message: 'one' }));
  attachDomain();
  returned.push(await publisher.makeLive(1));
  returned.push(await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' })));
  returned.push(await publisher.makeLive(2));
  fake.forgetVersion(settings.workerName, returned[0].cloudflareVersionId);
  returned.push(await publisher.takeBack());
  returned.push(await publisher.status(), await publisher.listVersions(), await publisher.history());
  returned.push(await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch }));

  const needle = Buffer.from(key);
  const files = await filesUnder(stateDir);
  assert.equal(files.length, 17, 'the record: one file of its own, two per build, and twelve stored files');
  for (const path of files) {
    const bytes = await readFile(join(stateDir, path));
    assert.equal(bytes.includes(needle), false, `the key is not in ${path}`);
    // Nor are the short-lived tokens that Cloudflare hands out during an upload.
    assert.equal(bytes.includes(Buffer.from('fake.upload.')), false, path);
    assert.equal(bytes.includes(Buffer.from('fake.completion.')), false, path);
    assert.equal(/bearer/i.test(bytes.toString('latin1')), false, path);
  }
  assert.ok(logs.length >= 6);
  assert.equal(logs.join('\n').includes(key), false);
  assert.equal(JSON.stringify(returned).includes(key), false);
  // It did travel where it had to: the fake took every call.
  assert.ok(fake.calls.every((call) => call.status < 300 || call.status === 404));
});

test('the key goes to the interface in one header, and the upload call does not carry it', async (t) => {
  const { fake, settings, stateDir, key } = await setUp(t);
  const sent = [];
  const watching = (url, init) => {
    sent.push({ url: String(url), headers: init.headers, body: init.body });
    return localOnlyFetch(url, init);
  };
  const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: watching });
  await publisher.publish(SAMPLE_SITE);
  await publisher.makeLive(1);
  for (const request of sent) {
    const uploads = request.url.includes('/assets/upload');
    assert.equal(request.headers.authorization === `Bearer ${key}`, !uploads, request.url);
    assert.equal(request.url.includes(key), false);
    if (request.body !== undefined) assert.equal(Buffer.from(request.body).includes(Buffer.from(key)), false, `the key is in no body (${request.url})`);
    assert.deepEqual(Object.keys(request.headers).filter((name) => name !== 'authorization' && name !== 'content-type'), []);
  }
  assert.equal(sent.filter((request) => request.url.includes('/assets/upload')).length, 3);
});

test('a settings file with anything that looks like a key in it is refused', async () => {
  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  for (const name of ['apiToken', 'CLOUDFLARE_API_TOKEN', 'api_key', 'apiKey', 'secret', 'password', 'authorization', 'credentials']) {
    await assert.rejects(checkSettings({ ...raw, [name]: 'x' }, { baseDir: SAMPLE_DIR, env: {} }), /a settings file must hold no key/, name);
  }
  assert.throws(() => assertNoKeys({ deep: [{ clientSecret: 'x' }] }), /settings\.deep\[0\]\.clientSecret/);
  // The sample settings pass, and hold no such field.
  assert.doesNotThrow(() => assertNoKeys(raw));
});

test('whatever text leaves the module has keys blanked', () => {
  const key = madeUpKey();
  assert.equal(scrub(`failed with ${key} in it`, [key]), 'failed with [hidden] in it');
  assert.equal(scrub('Authorization: Bearer abcdef123456.xyz'), 'Authorization: Bearer [hidden]');
  // The dry run's placeholder is a variable's name, not a value, and stays.
  assert.equal(scrub('Authorization: Bearer $CLOUDFLARE_API_TOKEN'), 'Authorization: Bearer $CLOUDFLARE_API_TOKEN');
  assert.equal(scrub('nothing to hide', [undefined, '', 'ab']), 'nothing to hide');
});

test('the dry run reads no key and opens no connection, even when a key is set', async (t) => {
  const key = madeUpKey();
  const read = [];
  const env = new Proxy({ CLOUDFLARE_API_TOKEN: key }, {
    get(target, name) {
      read.push(name);
      return target[name];
    },
  });
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched += 1;
    throw new Error('The dry run opened a connection');
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const lines = [];
  const code = await run(['dry-run', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS], {
    env,
    out: (text) => lines.push(text),
    err: (text) => lines.push(text),
    fetch: globalThis.fetch,
  });
  const printed = lines.join('\n');
  assert.equal(code, 0);
  assert.equal(fetched, 0);
  assert.equal(read.includes('CLOUDFLARE_API_TOKEN'), false, 'the variable was not even looked at');
  assert.equal(printed.includes(key), false);
  assert.match(printed, /Nothing was sent, and no key was read\./);
  assert.match(printed, /Authorization: Bearer \$CLOUDFLARE_API_TOKEN/);

  // The same through the module's own function.
  const plan = await planPublish({ buildDir: SAMPLE_SITE, settings: await sampleSettings() });
  assert.equal(fetched, 0);
  assert.equal(JSON.stringify(plan).includes(key), false);
  assert.equal(formatPlan(plan).includes(key), false);
});
