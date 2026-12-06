// The three phases of an upload, as Cloudflare's guide lays them out, and the
// places where the guide leaves room: groups of files, files Cloudflare has
// already, answers without a token, tokens that run out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setUp, siteCopy, callLines, bodyOf, sampleSettings, madeUpKey, localOnlyFetch, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { connectPublisher, createCloudflareClient, createFetchTransport, CloudflareError, readBuild } from '../src/index.js';
import { assetHash } from '../src/cloudflare-rules.js';
import { sendBuild, versionBody } from '../src/upload.js';
import { encodeMultipart, decodeMultipart } from '../src/multipart.js';

test('the file hash is the one of the guide\'s own sample, written out again here', () => {
  // The guide's sample, to the letter:
  //   const hash = crypto.createHash("sha256")
  //     .update(fileContent.toString("base64") + extension)
  //     .digest("hex").slice(0, 32);
  // with extension = path.extname(relativePath).substring(1).
  const cases = [
    ['/index.html', Buffer.from('<!doctype html>')],
    ['/assets/dot.png', Buffer.from([0, 1, 2, 250, 251, 252])],
    ['/robots.txt', Buffer.alloc(0)],
    ['/LICENSE', Buffer.from('no extension')],
    ['/.well-known/security.txt', Buffer.from('Contact: x')],
    ['/archive.tar.GZ', Buffer.from('case is kept')],
  ];
  for (const [path, bytes] of cases) {
    const expected = createHash('sha256').update(bytes.toString('base64') + extname(path).substring(1)).digest('hex').slice(0, 32);
    assert.equal(assetHash(bytes, path), expected, path);
    assert.match(assetHash(bytes, path), /^[0-9a-f]{32}$/);
  }
});

test('a first publish makes the documented calls in the documented order, one request per group', async (t) => {
  // Eleven files and groups of four: three upload requests.
  const { publisher, fake, settings } = await setUp(t, { fake: { bucketSize: 4 } });
  const one = await publisher.publish(SAMPLE_SITE);
  const name = settings.workerName;
  assert.deepEqual(callLines(fake), [
    `GET /workers/${name} 404`,
    'POST /workers 200',
    `POST /scripts/${name}/assets-upload-session 200`,
    'POST /assets/upload 200',
    'POST /assets/upload 200',
    'POST /assets/upload 201',
    `POST /workers/${name}/versions 200`,
  ]);
  assert.equal(one.filesSent, 11);
  assert.ok(fake.calls.every((call) => call.path.startsWith(`/client/v4/accounts/${settings.accountId}/workers/`)));
  assert.match(fake.calls[3].path, /\/assets\/upload\?base64=true$/);
  assert.match(fake.calls[6].path, /\/versions\?deploy=false$/);
});

test('the two tokens of an upload begin alike, as two JWTs do, and each reaches the next call whole', async (t) => {
  // Cloudflare hands out an upload token with the file list, and a completion
  // token when the last file is in. Its pages call both JWTs. Two JWTs from
  // one issuer open with the same header, so the stand-in's do. A publisher
  // that blanks the first token out of the answers it reads, and every run
  // of characters shared with it, sends on a damaged second one, and "create
  // a version" is refused: every first publish would stop there.
  const { fake, settings, stateDir, work, key } = await setUp(t);
  const sent = [];
  const watching = (url, init) => {
    sent.push({ url: String(url), authorization: init.headers.authorization, body: init.body });
    return localOnlyFetch(url, init);
  };
  const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: watching });
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(one.status, 'uploaded');
  assert.equal(one.filesSent, 11, 'every file of the build was uploaded');

  // What the stand-in handed out: one of each, in JWT form, alike at the start.
  const [uploadToken, completionToken] = fake.issuedTokens();
  assert.equal(fake.issuedTokens().length, 2);
  for (const token of [uploadToken, completionToken]) assert.match(token, /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/);
  let alike = 0;
  while (uploadToken[alike] === completionToken[alike]) alike += 1;
  assert.ok(alike >= 36, `the two tokens share their first ${alike} characters: more than the 16 that the blanking goes by`);
  assert.notEqual(uploadToken, completionToken);

  // The upload calls carried the upload token, whole, and "create a version"
  // carried the completion token, whole.
  const uploads = sent.filter((request) => request.url.includes('/assets/upload'));
  assert.equal(uploads.length, 3);
  for (const request of uploads) assert.equal(request.authorization, `Bearer ${uploadToken}`);
  const version = sent.find((request) => request.url.includes('/versions'));
  assert.equal(JSON.parse(version.body).assets.jwt, completionToken);
  assert.deepEqual(callLines(fake).slice(-2), ['POST /assets/upload 201', `POST /workers/${settings.workerName}/versions 200`]);

  // And the site is whole: live, every file byte for byte.
  fake.attachDomain(new URL(DOMAIN).host, settings.workerName);
  await publisher.makeLive(1);
  const check = await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch });
  assert.deepEqual([check.ok, check.checked], [true, 11]);

  // A second build, with one new file: its completion token comes from the
  // one upload call, and goes on whole too.
  const two = await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.deepEqual([two.version, two.status, two.filesSent], [2, 'uploaded', 1]);
  assert.equal(JSON.parse(sent.at(-1).body).assets.jwt, fake.issuedTokens().at(-1));
});

test('a build whose files Cloudflare all has already sends no file', async (t) => {
  const { publisher, fake, settings, work } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  // Version 3 has the files of version 1 again.
  const before = fake.calls.length;
  const three = await publisher.publish(SAMPLE_SITE);
  assert.equal(three.version, 3);
  assert.equal(three.filesSent, 0);
  assert.equal(three.filesReused, 11);
  // "If all assets have been previously uploaded, buckets will be empty, and
  // jwt will contain a completion token."
  assert.deepEqual(callLines(fake, before), [
    `GET /workers/${settings.workerName} 200`,
    `POST /scripts/${settings.workerName}/assets-upload-session 200`,
    `POST /workers/${settings.workerName}/versions 200`,
  ]);
});

test('two files with the same bytes travel once and are both served', async (t) => {
  const { publisher, fake, work, attachDomain } = await setUp(t);
  const dir = join(work, 'twins');
  await mkdir(join(dir, 'a'), { recursive: true });
  await writeFile(join(dir, 'index.html'), 'home\n');
  await writeFile(join(dir, 'a/one.txt'), 'same words\n');
  await writeFile(join(dir, 'a/two.txt'), 'same words\n');
  const one = await publisher.publish(dir);
  assert.equal(one.fileCount, 3);
  assert.equal(one.filesSent, 2);
  attachDomain();
  await publisher.makeLive(1);
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/a/one.txt`)).text(), 'same words\n');
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/a/two.txt`)).text(), 'same words\n');
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
});

test('_headers and _redirects go up as rules beside the script, and are not served as files', async (t) => {
  const { publisher, fake, settings, work, attachDomain } = await setUp(t);
  const headers = '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n';
  const redirects = '/old-page /about/ 301\n';
  const dir = await siteCopy(work, 'ruled', { _headers: headers, _redirects: redirects });
  const one = await publisher.publish(dir);
  assert.equal(one.fileCount, 11, 'the two rule files are not counted as files of the site');
  const [version] = fake.inspect(settings.workerName).versions;
  // "should be included as modules named _headers and _redirects with content
  // type text/plain" (the fake refuses them in any other form).
  assert.deepEqual(version.rules, { _headers: headers, _redirects: redirects });
  assert.equal([...version.files.keys()].some((path) => path.startsWith('/_')), false);
  attachDomain();
  await publisher.makeLive(1);
  assert.equal((await fake.siteFetch(`${DOMAIN}/_headers`)).status, 404);
  // A build that differs only in a rule is a new version.
  const two = await publisher.publish(await siteCopy(work, 'ruled-2', { _headers: headers, _redirects: '/old-page /about/ 302\n' }));
  assert.equal(two.version, 2);
  assert.equal(two.filesSent, 0);
  // And our copy gives the rule files back.
  const out = join(work, 'out');
  await publisher.exportBuild(1, out);
  assert.equal((await readBuild(out)).special._redirects, redirects);
});

test('the body of "create a version" is what the reference page describes', async () => {
  const settings = await sampleSettings();
  const body = versionBody({
    shape: { compatibilityDate: '2026-12-01', htmlHandling: 'auto-trailing-slash', notFoundHandling: '404-page', handlerPaths: ['/api/forms/*'] },
    special: {},
    workerSource: settings.worker.source,
    completionToken: 'completion',
    message: 'm'.repeat(1200),
    tag: 'build-1',
  });
  assert.deepEqual(Object.keys(body).sort(), ['annotations', 'assets', 'bindings', 'compatibility_date', 'main_module', 'modules']);
  assert.equal(body.main_module, 'worker.js');
  assert.deepEqual(body.modules.map((module) => [module.name, module.content_type]), [['worker.js', 'application/javascript+module']]);
  assert.equal(Buffer.from(body.modules[0].content_base64, 'base64').toString(), settings.worker.source);
  assert.deepEqual(body.bindings, [{ type: 'assets', name: 'ASSETS' }]);
  assert.deepEqual(body.assets, {
    jwt: 'completion',
    config: { html_handling: 'auto-trailing-slash', not_found_handling: '404-page', run_worker_first: ['/api/forms/*'] },
  });
  assert.equal(Buffer.byteLength(body.annotations['workers/message']), 1000, 'the message is cut to the 1000 bytes the page allows');
});

// A client over a scripted transport: no server at all.
function scripted(answers) {
  const seen = [];
  const client = createCloudflareClient({
    accountId: '0'.repeat(32),
    transport: async (description) => {
      seen.push(description);
      const next = answers.shift();
      if (!next) throw new Error(`No scripted answer for "${description.step}"`);
      return next;
    },
  });
  return { client, seen };
}
const ok = (result, status = 200) => ({ status, json: { success: true, errors: [], messages: [], result } });

async function threeFiles(work) {
  const dir = join(work, 'three');
  await mkdir(dir, { recursive: true });
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(dir, name), `file ${name}\n`);
  return { dir, ...(await readBuild(dir)) };
}

test('an upload answer without a token means "more to send", whatever its form', async (t) => {
  // The guide: "Once every file in the manifest has been uploaded, a status
  // code of 201 will be returned, with the jwt field present." What comes back
  // before that is not on the page, so every bare form is taken.
  const { work } = await setUp(t);
  const { dir, files } = await threeFiles(work);
  const buckets = files.map((file) => [file.assetHash]);
  const send = (answers) => {
    const { client, seen } = scripted([ok({ jwt: 'upload', buckets }), ...answers, ok({ id: 'version-id', urls: ['https://x.example'] })]);
    return sendBuild({
      client,
      workerName: 'w',
      shape: { compatibilityDate: '2026-12-01', htmlHandling: 'none', notFoundHandling: 'none', handlerPaths: null },
      files,
      special: {},
      workerSource: 'export default {};',
      readBytes: (file) => readFile(join(dir, file.diskPath)),
      message: 'm',
      tag: 't',
    }).then((result) => ({ result, seen }));
  };

  const { result, seen } = await send([ok(null), { status: 202, json: { success: true } }, ok({ jwt: 'done' }, 201)]);
  assert.equal(result.sent, 3);
  assert.equal(result.versionId, 'version-id');
  assert.deepEqual(result.urls, ['https://x.example']);
  assert.equal(JSON.parse(seen.at(-1).body).assets.jwt, 'done');
  // Each upload call carries the upload token, not the account's key.
  assert.deepEqual(seen.filter((call) => call.step === 'upload files').map((call) => [call.token, call.tokenValue]), [
    ['upload', 'upload'],
    ['upload', 'upload'],
    ['upload', 'upload'],
  ]);

  // And if no token ever comes, no version is made.
  await assert.rejects(send([ok(null), ok({}), ok(null)]), /no completion token came back/);
  // Cloudflare asking for a file the build does not have is refused, too.
  const stray = scripted([ok({ jwt: 'upload', buckets: [['f'.repeat(32)]] })]);
  await assert.rejects(
    sendBuild({ client: stray.client, workerName: 'w', shape: {}, files, special: {}, workerSource: '', readBytes: () => Buffer.alloc(0), message: '', tag: '' }),
    /asked for a file that is not in this build/,
  );
});

test('tokens run out after an hour, and the refusal is passed on', async (t) => {
  const settings = await sampleSettings();
  const key = madeUpKey();
  let now = Date.parse('2026-12-04T12:00:00Z');
  const fake = await startFakeCloudflare({ apiToken: key, accountId: settings.accountId, clock: () => now });
  t.after(() => fake.close());
  const client = createCloudflareClient({
    accountId: settings.accountId,
    apiBase: fake.apiBase,
    transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch }),
  });
  await client.createWorker(settings.workerName, { previews: true });
  const { files } = await readBuild(SAMPLE_SITE);
  const manifest = Object.fromEntries(files.map((file) => [file.path, { hash: file.assetHash, size: file.size }]));
  const parts = async (bucket) =>
    Promise.all(
      bucket.map(async (hash) => {
        const file = files.find((candidate) => candidate.assetHash === hash);
        return { hash, path: file.path, contentType: file.contentType, base64: (await readFile(join(SAMPLE_SITE, file.diskPath))).toString('base64') };
      }),
    );

  // "The JWT is valid for one hour."
  const late = await client.startUploadSession(settings.workerName, manifest);
  now += 61 * 60 * 1000;
  await assert.rejects(client.uploadFiles(late.jwt, await parts(late.buckets[0])), (error) => error instanceof CloudflareError && error.status === 403);

  // "This completion token is valid for 1 hour."
  const session = await client.startUploadSession(settings.workerName, manifest);
  let completion = null;
  for (const bucket of session.buckets) completion = (await client.uploadFiles(session.jwt, await parts(bucket))).jwt ?? completion;
  assert.equal(typeof completion, 'string');
  now += 61 * 60 * 1000;
  const body = versionBody({
    shape: { compatibilityDate: '2026-12-01', htmlHandling: 'none', notFoundHandling: 'none', handlerPaths: null },
    special: {},
    workerSource: settings.worker.source,
    completionToken: completion,
    message: 'late',
    tag: 'late',
  });
  await assert.rejects(client.createVersion(settings.workerName, body), /completion token has expired/);
});

test('a call that may have arrived is not sent twice; one that is safe to repeat is', async () => {
  const describe = (retry) => ({ step: 'a step', method: 'POST', url: 'http://127.0.0.1:9/x', token: 'api', retry });
  const key = madeUpKey();
  const run = async (description, failures) => {
    let attempts = 0;
    const transport = createFetchTransport({
      env: { CLOUDFLARE_API_TOKEN: key },
      sleep: async () => {},
      fetch: async (url, init) => {
        attempts += 1;
        assert.equal(init.redirect, 'error', 'the key is never carried along a redirect');
        const failure = failures.shift();
        if (failure === 'network') throw new TypeError('fetch failed', { cause: new Error(`socket closed while sending Bearer ${key}`) });
        if (typeof failure === 'number') return new Response('{}', { status: failure });
        return new Response(JSON.stringify({ success: true, result: { fine: true } }), { status: 200 });
      },
    });
    try {
      return { answer: await transport(description), attempts };
    } catch (error) {
      return { error, attempts };
    }
  };

  // Safe to repeat: tried again after a network error and after a 503.
  assert.equal((await run(describe(true), ['network', 503])).attempts, 3);
  // Not safe to repeat (creating a version, a deployment): one try only.
  const once = await run(describe(false), ['network']);
  assert.equal(once.attempts, 1);
  assert.ok(once.error instanceof CloudflareError);
  assert.equal(once.error.message.includes(key), false, 'the key is blanked in an error that quotes the network layer');
  assert.match(once.error.message, /\[hidden\]/);
  assert.equal((await run(describe(false), [503])).attempts, 1);
  // 429 means the request was not taken, so any call may go again.
  assert.equal((await run(describe(false), [429])).attempts, 2);
  // And three tries is the end of it.
  assert.equal((await run(describe(true), ['network', 'network', 'network'])).attempts, 3);
});

test('multipart forms are written and read back unchanged', () => {
  const parts = [
    { name: 'a'.repeat(32), filename: 'a'.repeat(32), contentType: 'text/html', body: Buffer.from('PGh0bWw+').toString() },
    { name: 'b'.repeat(32), filename: 'b'.repeat(32), contentType: 'image/png', body: '' },
    { name: 'plain', body: 'line one\r\nline two\r\n--not-the-boundary' },
  ];
  const form = encodeMultipart(parts, '----test-boundary');
  assert.equal(form.contentType, 'multipart/form-data; boundary=----test-boundary');
  const back = decodeMultipart(form.body, form.contentType);
  assert.deepEqual(back.map((part) => [part.name, part.filename, part.contentType, part.body.toString()]), [
    ['a'.repeat(32), 'a'.repeat(32), 'text/html', 'PGh0bWw+'],
    ['b'.repeat(32), 'b'.repeat(32), 'image/png', ''],
    ['plain', undefined, undefined, 'line one\r\nline two\r\n--not-the-boundary'],
  ]);
  assert.throws(() => encodeMultipart([{ name: 'bad"name', body: '' }], 'x'), /cannot be sent in a form/);
  assert.throws(() => decodeMultipart(Buffer.from('x'), 'application/json'), /Not multipart/);
});

test('each file is served with the content type it was sent with', async (t) => {
  const { publisher, fake, attachDomain } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  const type = async (path) => (await fake.siteFetch(`${DOMAIN}${path}`)).headers.get('content-type');
  assert.equal(await type('/assets/site.css'), 'text/css');
  assert.equal(await type('/assets/mark.svg'), 'image/svg+xml');
  assert.equal(await type('/robots.txt'), 'text/plain');
  assert.equal(await type('/sitemap.xml'), 'application/xml');
  const png = await bodyOf(await fake.siteFetch(`${DOMAIN}/assets/dot.png`));
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});
