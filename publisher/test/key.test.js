// The key. It is read from one environment variable at the moment of a call,
// travels in one header to one host, and appears nowhere else: not in the
// record, not in a log line, not in an error, not in the dry run.
//
// The "key" in these tests is a made-up string, new on every run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setUp, siteCopy, filesUnder, madeUpKey, localOnlyFetch, sampleSettings, SAMPLE_SITE, SAMPLE_SETTINGS, SAMPLE_DIR, ROOT, DOMAIN } from './helpers.js';
import { connectPublisher, createCloudflareClient, checkSettings, planPublish, formatPlan, keyMayGoTo, REAL_API_BASE, TOKEN_VARIABLE } from '../src/index.js';
import { scrub, scrubDeep, readKey, assertNoKeys } from '../src/redact.js';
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
  const { fake, settings, stateDir, key } = await setUp(t);
  for (const env of [{}, { CLOUDFLARE_API_TOKEN: '' }, { CLOUDFLARE_API_TOKEN: '   ' }]) {
    const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env, fetch: localOnlyFetch });
    await assert.rejects(publisher.publish(SAMPLE_SITE), /The environment variable CLOUDFLARE_API_TOKEN is not set, so nothing was sent/);
  }
  assert.equal(fake.calls.length, 0);

  // The same once a site is up: no command gets through without the key.
  const { publisher: withKey } = { publisher: connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch }) };
  await withKey.publish(SAMPLE_SITE);
  await withKey.makeLive(1);
  const mark = fake.calls.length;
  const keyless = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: {}, fetch: localOnlyFetch });
  await assert.rejects(keyless.status(), /is not set, so nothing was sent/);
  await assert.rejects(keyless.makeLive(1), /is not set, so nothing was sent/);
  await assert.rejects(keyless.takeBack(), /is not set, so nothing was sent/);
  assert.equal(fake.calls.length, mark);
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
    // Nor are the short-lived tokens that Cloudflare hands out during an
    // upload: none of them whole, and not the part that marks one as a token.
    for (const token of fake.issuedTokens()) assert.equal(bytes.includes(Buffer.from(token)), false, path);
    assert.equal(bytes.includes(Buffer.from(fake.issuedTokens()[0].split('.')[0])), false, path);
    assert.equal(/bearer/i.test(bytes.toString('latin1')), false, path);
  }
  assert.equal(fake.issuedTokens().length, 5, 'tokens were handed out: two for the first build, two for the second, where one file went up, and one for the copy sent again, where no file did');
  for (const token of fake.issuedTokens()) assert.equal(JSON.stringify([logs, returned]).includes(token), false);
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

// ---- The rare cases -------------------------------------------------------

// A publisher on Cloudflare's real address, with a fetch that never opens a
// connection: it answers every request itself, as the test says.
async function againstAnswer(answer, env) {
  const settings = await sampleSettings();
  const logs = [];
  const requests = [];
  const stub = async (url, init) => {
    requests.push({ url: String(url), headers: init.headers });
    return answer({ url: String(url), headers: init.headers });
  };
  return { settings, logs, requests, connect: (stateDir) => connectPublisher({ settings, stateDir, env, fetch: stub, log: (line) => logs.push(line), sleep: async () => {} }) };
}
const everythingOf = (error) => `${error.message}\n${error.stack}\n${JSON.stringify({ ...error, codes: error.codes })}`;

test('a key pasted with a space or a line break at its end is used without it, and still never shown', async (t) => {
  const { fake, settings, stateDir, key } = await setUp(t);
  for (const pasted of [`${key}\n`, `  ${key}  `, `${key}\r\n`]) {
    assert.equal(readKey({ CLOUDFLARE_API_TOKEN: pasted }), key);
  }
  // It works as a key.
  const logs = [];
  const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: `${key}\n` }, fetch: localOnlyFetch, log: (line) => logs.push(line) });
  assert.equal((await publisher.publish(SAMPLE_SITE)).version, 1);

  // And an error that echoes it bare, without the word "Bearer", shows nothing.
  const echo = await againstAnswer(
    ({ headers }) => {
      const bare = headers.authorization.replace(/^Bearer /, '');
      return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: `Invalid API Token: ${bare}` }] }), { status: 400 });
    },
    { CLOUDFLARE_API_TOKEN: `${key} \n` },
  );
  const error = await echo.connect(join(stateDir, 'echo')).publish(SAMPLE_SITE).then(() => null, (caught) => caught);
  assert.match(error.message, /Cloudflare refused "look up the Worker" \(HTTP 400\): 10000: Invalid API Token: \[hidden\]/);
  assert.equal(everythingOf(error).includes(key), false);
  assert.equal(echo.requests[0].headers.authorization, `Bearer ${key}`);
});

test('a value that cannot be a key is refused before anything is sent', async (t) => {
  const { fake, settings, stateDir } = await setUp(t);
  const inner = `${madeUpKey().slice(0, 20)} ${madeUpKey().slice(0, 20)}`;
  for (const [value, words] of [
    [inner, /has a space, a line break or another character inside it that no key has, so nothing was sent/],
    [`first-line\nsecond-line-of-it`, /has a space, a line break/],
    ['k3y-0f-9', /is shorter than 16 characters, which no key is, so nothing was sent/],
  ]) {
    const publisher = connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: value }, fetch: localOnlyFetch });
    const error = await publisher.publish(SAMPLE_SITE).then(() => null, (caught) => caught);
    assert.match(error.message, words);
    assert.equal(error.message.includes(value), false, 'the refusal does not repeat the value');
    // The command line says the same in one line, and repeats nothing.
    const err = [];
    const code = await run(['publish', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--state', join(stateDir, 'cli'), '--api-base', fake.apiBase], {
      env: { CLOUDFLARE_API_TOKEN: value },
      fetch: localOnlyFetch,
      out: () => {},
      err: (text) => err.push(text),
    });
    assert.equal(code, 1);
    assert.match(err.join('\n'), words);
    assert.equal(err.join('\n').includes(value), false);
  }
  assert.equal(fake.calls.length, 0);
});

test('a key echoed back by an answer goes no further: not in an error\'s code, a cut-off page, the record or a log', async (t) => {
  const { stateDir, key, work } = await setUp(t);
  const env = { CLOUDFLARE_API_TOKEN: key };

  // In the "code" field of an error.
  const coded = await againstAnswer(() => new Response(JSON.stringify({ success: false, errors: [{ code: key, message: 'refused' }] }), { status: 403 }), env);
  const first = await coded.connect(join(stateDir, 'coded')).publish(SAMPLE_SITE).then(() => null, (caught) => caught);
  assert.deepEqual(first.codes, ['[hidden]']);
  assert.equal(everythingOf(first).includes(key), false);

  // In a page that is not JSON, lying across the place where the page is cut.
  for (const lead of [150, 190, 199]) {
    const page = await againstAnswer(() => new Response(`${'x'.repeat(lead)}${key} and more of the page`, { status: 502, headers: { 'content-type': 'text/html' } }), env);
    const second = await page.connect(join(stateDir, `page-${lead}`)).publish(SAMPLE_SITE).then(() => null, (caught) => caught);
    assert.match(second.message, /Cloudflare refused "look up the Worker" \(HTTP 502\)/);
    for (let length = 6; length <= key.length; length += 1) assert.equal(second.message.includes(key.slice(0, length)), false, `no first ${length} characters of the key`);
  }

  // In the usual encodings.
  for (const form of [Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url'), Buffer.from(key).toString('hex'), encodeURIComponent(key)]) {
    const encoded = await againstAnswer(() => new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: `seen ${form}` }] }), { status: 400 }), env);
    const third = await encoded.connect(join(stateDir, 'encoded')).publish(SAMPLE_SITE).then(() => null, (caught) => caught);
    assert.equal(third.message.includes(form), false, form);
  }

  // In an answer that succeeds, in a place that nothing later needs: the name
  // of a field. It is blanked, and the run goes on.
  const ok = (result, status = 200) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), { status });
  const none = () => new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: 'none' }] }), { status: 404 });
  const echoing = (answers) =>
    againstAnswer(({ url }) => {
      if (url.endsWith('/workers/workers/site-sample-site')) return none();
      if (url.endsWith('/workers/workers')) return ok(answers.worker ?? { id: 'worker-id-of-the-stub', subdomain: { enabled: true, previews_enabled: true, url: 'https://w.example.workers.dev' } });
      if (url.endsWith('/assets-upload-session')) return ok(answers.session ?? { jwt: 'completion-token-of-the-stub', buckets: [] });
      return ok(answers.version ?? { id: 'version-id-of-the-stub', number: 1, urls: ['https://abc.example.workers.dev'] });
    }, env);
  const clean = async (state, values) => {
    for (const path of await filesUnder(state)) {
      assert.equal((await readFile(join(state, path))).includes(Buffer.from(key)), false, `the key is not in ${path}`);
    }
    assert.equal(JSON.stringify(values).includes(key), false);
  };
  const generous = await echoing({
    worker: { id: 'worker-id-of-the-stub', [`field-${key}`]: 1, subdomain: { enabled: true, previews_enabled: true, url: 'https://w.example.workers.dev' } },
  });
  const state = join(work, 'generous');
  const publisher = generous.connect(state);
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(one.status, 'uploaded');
  assert.equal(JSON.parse(await readFile(join(state, 'sample-site', 'record.json'), 'utf8')).worker.workersDevUrl, 'https://w.example.workers.dev');
  await clean(state, [one, await publisher.listVersions(), generous.logs]);
  assert.deepEqual(scrubDeep({ [`a-${key}`]: [key, { b: `x${key}y` }], n: 1, t: true, z: null }, [key]), { 'a-[hidden]': ['[hidden]', { b: 'x[hidden]y' }], n: 1, t: true, z: null });

  // In a value that a later call must send on, that the record tells things
  // apart by, or that is printed for a person to open. Blanked, it would be
  // a damaged id, token or address, and the fault would show somewhere else,
  // as a refusal that explains nothing, or as an address that leads nowhere. So
  // the run stops at that answer and says what was cut. Even a piece of the
  // key does it: 16 of its characters in a row.
  const piece = key.slice(4, 24);
  for (const [name, answers, step, what] of [
    ['worker-id', { worker: { id: `w-${key}`, subdomain: { enabled: false, previews_enabled: true } } }, 'create the Worker', "the Worker's id"],
    ['worker-address', { worker: { id: 'worker-id-of-the-stub', subdomain: { enabled: true, previews_enabled: true, url: `https://w-${piece}.example.workers.dev` } } }, 'create the Worker', "the Worker's own address"],
    ['upload-token', { session: { jwt: `eyJ.${piece}.sig`, buckets: [] } }, 'register the file list', 'the upload token'],
    ['file-hash', { session: { jwt: 'token-of-the-stub', buckets: [[piece]] } }, 'register the file list', 'the hash of a file to send'],
    ['version-id', { version: { id: `v-${piece}`, number: 1, urls: [] } }, 'create a version', "the version's id"],
    ['version-address', { version: { id: 'version-id-of-the-stub', number: 1, urls: [`https://abc-${key}.example.workers.dev`] } }, 'create a version', "the version's address"],
  ]) {
    const cut = await echoing(answers);
    const folder = join(work, `cut-${name}`);
    const caught = await cut.connect(folder).publish(SAMPLE_SITE).then(() => null, (error) => error);
    assert.ok(caught, name);
    assert.equal(
      caught.message,
      `Cloudflare's answer to "${step}" has the key, or 16 or more characters of it in a row, inside ${what}. ` +
        `The publisher blanks the key wherever it turns up, so ${what} came out with a piece missing, and it stopped here: nothing was saved from this answer or sent on.`,
    );
    const saved = JSON.parse(await readFile(join(folder, 'sample-site', 'record.json'), 'utf8'));
    assert.deepEqual(saved.versions.map((version) => [version.status, version.cloudflare.length]), [['saved', 0]], `${name}: the build is saved, and nothing of the answer is`);
    assert.equal(JSON.stringify(saved).includes('[hidden]'), false, `${name}: no blanked value is in the record`);
    await clean(folder, [everythingOf(caught), cut.logs]);
  }
});

test('an id that the publisher tells things apart by is not used with a piece blanked out of it', async () => {
  // The two looks that the fence and the way back rest on: the Worker's id,
  // and the id of the version that is live. The transport blanks the key
  // before the client sees an answer; here it hands over what that leaves.
  const blanked = (result) => createCloudflareClient({ accountId: 'a'.repeat(32), transport: async () => ({ status: 200, json: { success: true, result } }) });
  await assert.rejects(blanked({ id: 'worker-[hidden]' }).getWorker('w'), /Cloudflare's answer to "look up the Worker" has the key, or 16 or more characters of it in a row, inside the Worker's id\./);
  await assert.rejects(
    blanked({ deployments: [{ id: 'd', versions: [{ percentage: 100, version_id: '[hidden]-1' }] }] }).currentDeployment('w'),
    /Cloudflare's answer to "read what is live" has the key, or 16 or more characters of it in a row, inside a live version's id\./,
  );
  // The completion token, which the last upload hands back for the next call.
  const part = [{ hash: 'h', path: '/x.txt', contentType: 'text/plain', base64: 'eA==' }];
  await assert.rejects(
    blanked({ jwt: 'eyJhbGciOiJIUzI1NiJ9.[hidden].signature' }).uploadFiles('an-upload-token', part),
    /Cloudflare's answer to "upload files" has the key, or 16 or more characters of it in a row, inside the completion token\./,
  );
  assert.deepEqual(await blanked({ jwt: 'eyJhbGciOiJIUzI1NiJ9.payload.signature' }).uploadFiles('an-upload-token', part), { jwt: 'eyJhbGciOiJIUzI1NiJ9.payload.signature' });
  // The Worker's own address, which "live" prints for a person to open.
  await assert.rejects(
    blanked({ id: 'worker-id', subdomain: { enabled: true, previews_enabled: true, url: 'https://[hidden]-site.team.workers.dev' } }).getWorker('w'),
    /Cloudflare's answer to "look up the Worker" has the key, or 16 or more characters of it in a row, inside the Worker's own address\./,
  );
  // Whole values pass as they are.
  assert.equal((await blanked({ id: 'worker-id' }).getWorker('w')).id, 'worker-id');
  assert.equal((await blanked({ deployments: [{ id: 'd', versions: [{ percentage: 100, version_id: 'v-1' }] }] }).currentDeployment('w')).versions[0].version_id, 'v-1');
});

test('the tokens of an upload are blanked from a refusal that repeats them, and from nothing else', async (t) => {
  const { fake, settings, stateDir, work, key } = await setUp(t);
  const env = { CLOUDFLARE_API_TOKEN: key };
  // A connection that lets the real answers through, bar one: the nth call
  // to a path is answered with a refusal that repeats what the test says.
  const refusing = (path, nth, repeat) => {
    let seen = 0;
    return async (input, init) => {
      if (!String(input).includes(path) || (seen += 1) !== nth) return localOnlyFetch(input, init);
      const said = repeat(init);
      return new Response(JSON.stringify({ result: null, success: false, errors: [{ code: 10021, message: `not accepted: ${said}` }], messages: [] }), { status: 400 });
    };
  };
  const bearer = (init) => init.headers.authorization.replace(/^Bearer /, '');

  // No run of 16 characters of a token is left anywhere in what an error holds.
  const noRunOf = (token, caught, name) => {
    const all = everythingOf(caught);
    for (let start = 0; start + 16 <= token.length; start += 1) {
      assert.equal(all.includes(token.slice(start, start + 16)), false, `${name}: characters ${start} to ${start + 16} of the token are in the error`);
    }
  };

  // The upload call fails, and the failure repeats the upload token that the
  // call carried: whole, cut short at either end, only its opening
  // (which every token of the kind shares), or its middle; as a refusal in
  // JSON, as a page that is not JSON, and as the text of a broken connection.
  const repeats = [
    ['whole', (token) => token, 'not accepted: [hidden]'],
    ['cut short', (token) => token.slice(0, -5), 'not accepted: [hidden]'],
    ['without its start', (token) => token.slice(7), 'not accepted: [hidden]'],
    ['its opening only', (token) => `${token.slice(0, 40)}...`, 'not accepted: [hidden]...'],
    ['its middle', (token) => `<${token.slice(60, 110)}>`, 'not accepted: <[hidden]>'],
  ];
  const kinds = [
    ['a refusal', (said) => new Response(JSON.stringify({ result: null, success: false, errors: [{ code: 10021, message: said }], messages: [] }), { status: 400 }), (text) => `Cloudflare refused "upload files" (HTTP 400): 10021: ${text}`],
    ['a page', (said) => new Response(said, { status: 500, headers: { 'content-type': 'text/html' } }), (text) => `Cloudflare refused "upload files" (HTTP 500): ?: ${text}`],
    ['a broken connection', (said) => { throw new TypeError('fetch failed', { cause: new Error(said) }); }, (text) => `Could not reach Cloudflare for "upload files": ${text}`],
  ];
  const folders = [];
  for (const [kind, fail, expected] of kinds) {
    for (const [name, repeat, text] of repeats) {
      const site = `upload-${folders.length}`;
      folders.push(join(stateDir, site));
      const carried = [];
      // The upload fails each time, also when it is tried again. Each site
      // has a page of its own, so that there is a file to send.
      const failing = async (input, init) => {
        if (!String(input).includes('/assets/upload')) return localOnlyFetch(input, init);
        carried.push(bearer(init));
        return fail(`not accepted: ${repeat(carried.at(-1))}`);
      };
      const publisher = connectPublisher({ settings: await sampleSettings({ site, workerName: `w-${site}` }), stateDir: folders.at(-1), apiBase: fake.apiBase, env, fetch: failing, sleep: async () => {} });
      const caught = await publisher.publish(await siteCopy(work, site, { 'index.html': `${site}\n` })).then(() => null, (error) => error);
      assert.equal(caught?.message, expected(text), `${kind}, ${name}`);
      assert.ok(fake.issuedTokens().includes(carried[0]), 'the call carried a token that Cloudflare had handed out');
      noRunOf(carried[0], caught, `${kind}, ${name}`);
    }
  }

  // "Create a version" is refused, and the refusal repeats the completion
  // token that the call carried in its body.
  const state = join(stateDir, 'completion');
  const sent = [];
  const publisher = connectPublisher({
    settings: await sampleSettings({ site: 'completion', workerName: 'w-completion' }),
    stateDir: state,
    apiBase: fake.apiBase,
    env,
    fetch: refusing('/versions', 1, (init) => {
      sent.push(JSON.parse(init.body).assets.jwt);
      return sent.at(-1);
    }),
  });
  const caught = await publisher.publish(SAMPLE_SITE).then(() => null, (error) => error);
  assert.equal(caught.message, 'Cloudflare refused "create a version" (HTTP 400): 10021: not accepted: [hidden]');
  noRunOf(sent[0], caught, 'create a version');
  // The token the call carried was the one Cloudflare had handed out, whole:
  // blanking is for the text of a refusal, never for what is sent on.
  assert.ok(fake.issuedTokens().includes(sent[0]));
  for (const folder of [state, ...folders]) {
    for (const path of await filesUnder(folder)) {
      const bytes = await readFile(join(folder, path));
      for (const token of fake.issuedTokens()) assert.equal(bytes.includes(Buffer.from(token.slice(0, 40))), false, path);
    }
  }
});

test('a long token is blanked from a failure at once, whichever pieces of it come back', () => {
  // A token as long as a signed one is: some 1,600 characters. Its opening
  // is what every token of the kind shares.
  const token = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${randomBytes(900).toString('base64url')}.${randomBytes(256).toString('base64url')}`;
  const none = (text) => {
    for (let start = 0; start + 16 <= token.length; start += 1) assert.equal(text.includes(token.slice(start, start + 16)), false, `characters ${start} to ${start + 16}`);
    return text;
  };
  const began = performance.now();
  // Its opening only, as in a refusal that names the kind of token it got.
  assert.equal(none(scrub(`not a completion token: ${token.slice(0, 36)} (cut)`, [token])), 'not a completion token: [hidden] (cut)');
  // Half of it; all but its first character; all but its last.
  assert.equal(none(scrub(`seen <${token.slice(0, 800)}>`, [token])), 'seen <[hidden]>');
  assert.equal(none(scrub(`seen <${token.slice(1)}>`, [token])), 'seen <[hidden]>');
  assert.equal(none(scrub(`seen <${token.slice(0, -1)}>`, [token])), 'seen <[hidden]>');
  // Two pieces with other text between them, and two pieces end to end
  // that are far apart in the token.
  assert.equal(none(scrub(`a ${token.slice(100, 140)} b ${token.slice(900, 1000)} c`, [token])), 'a [hidden] b [hidden] c');
  assert.equal(none(scrub(`${token.slice(1200, 1230)}${token.slice(300, 330)}`, [token])), '[hidden][hidden]');
  // In other letter case.
  assert.equal(scrub(`seen ${token.slice(200, 260).toUpperCase()}.`, [token]), 'seen [hidden].');
  // Sixteen characters are a piece; fifteen cannot be told from other text.
  assert.equal(scrub(`x ${token.slice(400, 416)} y`, [token]), 'x [hidden] y');
  assert.equal(scrub(`x ${token.slice(400, 415)} y`, [token]), `x ${token.slice(400, 415)} y`);
  // The whole of a long page with one piece in it.
  const page = `${'<p>nothing here</p>'.repeat(5000)}${token.slice(700, 760)}${'<p>nor here</p>'.repeat(5000)}`;
  assert.equal(none(scrub(page, [token])).length, page.length - 60 + '[hidden]'.length);
  // A token of twenty thousand characters, whole and in its usual encodings:
  // nothing here grows with the token's length but the search itself.
  const huge = randomBytes(15000).toString('base64url');
  assert.equal(scrub(`a ${huge} b ${Buffer.from(huge).toString('hex')} c ${huge.slice(5000, 9000)} d`, [huge]), 'a [hidden] b [hidden] c [hidden] d');
  // By pieces of every length this took minutes for a token of this size.
  assert.ok(performance.now() - began < 5000, `blanking took ${Math.round(performance.now() - began)} ms`);
});

test('a value in the variable that is a piece of the Worker\'s name or of the account\'s id is refused before the first call', async (t) => {
  // Where a proxy adds the real key, the variable holds a placeholder. The
  // publisher blanks whatever stands there, so a placeholder that is part of
  // the Worker's name would be cut out of every address Cloudflare answers
  // with. That is said before anything is sent.
  const { fake, stateDir } = await setUp(t);
  const placeholder = 'supplied-by-the-proxy';
  const before = fake.calls.length;
  for (const [name, settings, value] of [
    ['the name', await sampleSettings({ site: 'placeholder', workerName: `${placeholder}-site` }), placeholder],
    ['the account', await sampleSettings(), (await sampleSettings()).accountId],
  ]) {
    const publisher = connectPublisher({ settings, stateDir: join(stateDir, 'placeholder'), apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: value }, fetch: localOnlyFetch });
    const caught = await publisher.publish(SAMPLE_SITE).then(() => null, (error) => error);
    assert.equal(
      caught?.message,
      'The value of CLOUDFLARE_API_TOKEN shares 16 or more characters in a row with the address of "look up the Worker", which holds the account\'s id and the Worker\'s name. ' +
        'The publisher blanks that value wherever it turns up, so it would cut the name or the id out of what Cloudflare answers. Nothing was sent: use another value, or another name.',
      name,
    );
  }
  assert.equal(fake.calls.length, before, 'no call reached Cloudflare');
  assert.equal(fake.hasWorker(`${placeholder}-site`), false);
});

test('a key that comes back cut short or in capitals is still blanked, and a key typed where it does not belong is not repeated', async (t) => {
  const { stateDir, key, fake, work } = await setUp(t);
  const env = { CLOUDFLARE_API_TOKEN: key };

  // Echoed by an answer: all but the last character, the first half, in
  // capitals, percent-encoded with lower-case hexadecimal.
  const odd = `${key}/+=`;
  for (const [secret, form] of [
    [key, key.slice(0, -1)],
    [key, key.slice(1)],
    [key, key.slice(0, Math.ceil(key.length / 2))],
    [key, key.toUpperCase()],
    [key, key.toLowerCase()],
    [odd, encodeURIComponent(odd).toLowerCase()],
  ]) {
    const echo = await againstAnswer(() => new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: `seen ${form} here` }] }), { status: 400 }), { CLOUDFLARE_API_TOKEN: secret });
    const error = await echo.connect(join(stateDir, 'echo')).publish(SAMPLE_SITE).then(() => null, (caught) => caught);
    assert.match(error.message, /seen \[hidden\] here/, form);
  }
  // Fifteen characters of it in a row are let through: a shorter piece
  // cannot be told from ordinary text.
  assert.equal(scrub(`a ${key.slice(3, 18)} b`, [key]), `a ${key.slice(3, 18)} b`);
  assert.equal(scrub(`a ${key.slice(3, 19)} b`, [key]), 'a [hidden] b');

  // Typed on the command line where no key belongs. The refusal repeats what
  // was typed, and the key is blanked from it, whatever the command.
  const said = async (args) => {
    const lines = [];
    const code = await run(args, { env, fetch: localOnlyFetch, out: (text) => lines.push(text), err: (text) => lines.push(text) });
    return { code, text: lines.join('\n') };
  };
  for (const args of [
    [key, '--settings', SAMPLE_SETTINGS, '--state', stateDir],
    ['publish', SAMPLE_SITE, `--token=${key}`, '--settings', SAMPLE_SETTINGS, '--state', stateDir, '--api-base', fake.apiBase],
    ['dry-run', key, '--settings', SAMPLE_SETTINGS],
    ['dry-run', SAMPLE_SITE, '--settings', key],
    ['list', '--settings', SAMPLE_SETTINGS, '--state', stateDir, `--${key}`],
  ]) {
    const { code, text } = await said(args);
    assert.notEqual(code, 0);
    assert.equal(text.includes(key), false, args.join(' ').replace(key, '<the key>'));
  }

  // Typed as a publish's message: it is saved and sent, so it is blanked first.
  await copyFile(join(SAMPLE_DIR, 'lead-form.js'), join(work, 'lead-form.js'));
  await copyFile(SAMPLE_SETTINGS, join(work, 'site.settings.json'));
  const state = join(work, 'state-message');
  const sent = await said(['publish', SAMPLE_SITE, '--message', `first build ${key}`, '--settings', join(work, 'site.settings.json'), '--state', state, '--api-base', fake.apiBase]);
  assert.equal(sent.code, 0, sent.text);
  for (const path of await filesUnder(state)) {
    assert.equal((await readFile(join(state, path))).includes(Buffer.from(key)), false, `the key is not in ${path}`);
  }
  assert.match((await said(['list', '--settings', join(work, 'site.settings.json'), '--state', state])).text, /first build \[hidden\]/);
  const atCloudflare = JSON.stringify(fake.inspect('site-sample-site').versions);
  assert.match(atCloudflare, /first build \[hidden\]/);
  assert.equal(atCloudflare.includes(key), false);
});

test('the module itself sends the key to Cloudflare\'s interface or to this machine, and nowhere else', async (t) => {
  const { stateDir, key } = await setUp(t);
  const settings = await sampleSettings();
  let opened = 0;
  const watching = async () => {
    opened += 1;
    throw new Error('A connection was opened');
  };
  for (const apiBase of [
    'https://api.example.com/client/v4',
    'http://api.cloudflare.com/client/v4',
    'https://api.cloudflare.com.example.net/client/v4',
    'https://api.cloudflare.com:8443/client/v4',
    'https://someone:secret@api.cloudflare.com/client/v4',
    'http://10.0.0.5:8787/client/v4',
    'https://127.0.0.1/client/v4',
    'not an address',
  ]) {
    assert.equal(keyMayGoTo(apiBase), false, apiBase);
    // Called from code, with no command line in between.
    const publisher = connectPublisher({ settings, stateDir: join(stateDir, 'elsewhere'), apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: watching });
    const error = await publisher.publish(SAMPLE_SITE).then(() => null, (caught) => caught);
    assert.match(error.message, /"look up the Worker" was addressed to .+, which is neither Cloudflare's interface nor this machine, so nothing was sent/, apiBase);
    assert.equal(error.message.includes(key), false);
  }
  assert.equal(opened, 0);
  for (const allowed of [REAL_API_BASE, 'http://127.0.0.1:8787/client/v4', 'http://localhost:8787/client/v4', 'http://[::1]:8787/client/v4']) {
    assert.equal(keyMayGoTo(allowed), true, allowed);
  }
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
