// The fake itself. A fake that takes anything proves nothing, so these tests
// send it what Cloudflare's pages rule out and expect a refusal each time.
// Every quoted sentence is from the pages listed in the readme.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { madeUpKey } from './helpers.js';
import { encodeMultipart } from '../src/multipart.js';

const ACCOUNT = '1'.repeat(32);

async function start(t, options = {}) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT, ...options });
  t.after(() => fake.close());
  const base = `${fake.apiBase}/accounts/${ACCOUNT}/workers`;
  const call = async (method, path, { body, token = key, type = 'application/json', raw } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined || raw !== undefined) headers['content-type'] = type;
    const response = await fetch(`${base}${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: response.status, json: await response.json() };
  };
  return { fake, key, call };
}

const hashOf = (text, extension) => createHash('sha256').update(Buffer.from(text).toString('base64') + extension).digest('hex').slice(0, 32);
const form = (fields) => {
  const made = encodeMultipart(fields.map(([name, text, contentType = 'text/plain']) => ({ name, filename: name, contentType, body: Buffer.from(text).toString('base64') })), '----fake-test');
  return { raw: made.body, type: made.contentType };
};

test('every answer has the documented envelope, and a refused key gets nothing', async (t) => {
  const { call, fake } = await start(t);
  const made = await call('POST', '/workers', { body: { name: 'site-a' } });
  assert.equal(made.status, 200);
  assert.deepEqual(Object.keys(made.json).sort(), ['errors', 'messages', 'result', 'success']);
  assert.equal(made.json.success, true);
  assert.deepEqual(made.json.errors, []);
  // "deployed_on ... null if the Worker has never been deployed."
  assert.equal(made.json.result.deployed_on, null);
  assert.match(made.json.result.id, /^[0-9a-f]{32}$/);

  for (const token of [null, 'something-else']) {
    const refused = await call('GET', '/workers/site-a', { token });
    assert.equal(refused.status, 403);
    assert.equal(refused.json.success, false);
    assert.equal(refused.json.result, null);
    assert.equal(typeof refused.json.errors[0].code, 'number');
  }
  // Another account's address is not served at all.
  const elsewhere = await fetch(`${fake.apiBase}/accounts/${'2'.repeat(32)}/workers/workers/site-a`);
  assert.equal(elsewhere.status, 404);
});

test('the file list must be exactly what the guide describes', async (t) => {
  const { call } = await start(t);
  await call('POST', '/workers', { body: { name: 'site-a' } });
  const session = (body) => call('POST', '/scripts/site-a/assets-upload-session', { body });
  const good = { hash: 'a'.repeat(32), size: 3 };
  assert.equal((await session({ manifest: { '/a.txt': good } })).status, 200);
  // "a 32 hexadecimal character hash of the file"
  assert.equal((await session({ manifest: { '/a.txt': { hash: 'a'.repeat(26), size: 3 } } })).status, 400);
  assert.equal((await session({ manifest: { '/a.txt': { hash: 'A'.repeat(32), size: 3 } } })).status, 400);
  // "/blog/hello-world.html would be a valid path key"
  assert.equal((await session({ manifest: { 'a.txt': good } })).status, 400);
  assert.equal((await session({ manifest: { '/a.txt': { ...good, type: 'text/plain' } } })).status, 400);
  assert.equal((await session({ manifest: { '/a.txt': { hash: good.hash, size: '3' } } })).status, 400);
  assert.equal((await session({ manifest: {} })).status, 400);
  assert.equal((await session({ files: {} })).status, 400);
  assert.equal((await call('POST', '/scripts/no-such-worker/assets-upload-session', { body: { manifest: { '/a.txt': good } } })).status, 404);
  assert.equal((await call('POST', '/scripts/site-a/assets-upload-session', { raw: 'manifest=1', type: 'text/plain' })).status, 415);
});

test('files are taken only as the guide says: upload token, base64, whole groups, right bytes', async (t) => {
  const { call, key } = await start(t, { bucketSize: 2 });
  await call('POST', '/workers', { body: { name: 'site-a' } });
  const texts = { '/a.txt': 'alpha', '/b.txt': 'beta', '/c.txt': 'gamma' };
  const manifest = Object.fromEntries(Object.entries(texts).map(([path, text]) => [path, { hash: hashOf(text, 'txt'), size: text.length }]));
  const { json } = await call('POST', '/scripts/site-a/assets-upload-session', { body: { manifest } });
  const { jwt, buckets } = json.result;
  assert.deepEqual(buckets.map((bucket) => bucket.length), [2, 1]);
  const textOf = (hash) => Object.values(texts).find((text) => hashOf(text, 'txt') === hash);
  const group = (bucket) => form(bucket.map((hash) => [hash, textOf(hash)]));
  const upload = (extra, query = '?base64=true') => call('POST', `/assets/upload${query}`, { token: jwt, ...extra });

  // "The Authorization header must be provided as a bearer token, using the
  // JWT (upload token)": the account's key is not it.
  assert.equal((await upload({ ...group(buckets[0]), token: key })).status, 403);
  // "the base64 query parameter in the URL must be set to true"
  assert.equal((await upload(group(buckets[0]), '')).status, 400);
  // "requires files be uploaded using multipart/form-data"
  assert.equal((await upload({ raw: JSON.stringify({ [buckets[0][0]]: 'YQ==' }), type: 'application/json' })).status, 400);
  // "a list of file hashes which should be uploaded together"
  assert.equal((await upload(group([buckets[0][0]]))).status, 400);
  assert.equal((await upload(group([...buckets[0], ...buckets[1]]))).status, 400);
  // "The contents of each file must be base64 encoded"
  const plain = encodeMultipart(buckets[0].map((hash) => ({ name: hash, filename: hash, contentType: 'text/plain', body: `${textOf(hash)} !` })), '----fake-test');
  assert.equal((await upload({ raw: plain.body, type: plain.contentType })).status, 400);
  // Bytes that do not match the listed size or hash.
  assert.equal((await upload(form(buckets[0].map((hash) => [hash, `${textOf(hash)}x`])))).status, 400);
  assert.equal((await upload(form(buckets[0].map((hash) => [hash, textOf(hash).toUpperCase()])))).status, 400);

  // Done right: no token until the last group, then 201 with one.
  const first = await upload(group(buckets[0]));
  assert.equal(first.status, 200);
  assert.equal(first.json.result?.jwt, undefined);
  const last = await upload(group(buckets[1]));
  assert.equal(last.status, 201);
  assert.equal(typeof last.json.result.jwt, 'string');
  // The session is over: its token opens nothing more.
  assert.equal((await upload(group(buckets[1]))).status, 403);
});

async function withVersion(t, options) {
  const made = await start(t, options);
  const { call } = made;
  await call('POST', '/workers', { body: { name: 'site-a', subdomain: { enabled: false, previews_enabled: true } } });
  const completion = async () => {
    const text = `page ${Math.random()}`;
    const hash = hashOf(text, 'html');
    const { json } = await call('POST', '/scripts/site-a/assets-upload-session', { body: { manifest: { '/index.html': { hash, size: text.length } } } });
    const done = await call('POST', '/assets/upload?base64=true', { token: json.result.jwt, ...form([[hash, text, 'text/html']]) });
    return done.json.result.jwt;
  };
  const body = async (change = {}) => ({
    compatibility_date: '2026-12-01',
    main_module: 'worker.js',
    modules: [{ name: 'worker.js', content_type: 'application/javascript+module', content_base64: Buffer.from('export default { fetch() { return new Response("hi"); } };').toString('base64') }],
    bindings: [{ type: 'assets', name: 'ASSETS' }],
    assets: { jwt: await completion(), config: { html_handling: 'auto-trailing-slash', not_found_handling: 'none' } },
    ...change,
  });
  const version = async (change, query = '?deploy=false') => call('POST', `/workers/site-a/versions${query}`, { body: await body(change) });
  return { ...made, version, body, completion };
}

test('a version is refused unless its body is what the reference page describes', async (t) => {
  const { version, body, completion, call, fake } = await withVersion(t);
  const good = await version();
  assert.equal(good.status, 200);
  assert.match(good.json.result.id, /^[0-9a-f-]{36}$/);
  assert.equal(good.json.result.number, 1);
  assert.equal(good.json.result.urls.length, 1);
  assert.equal(fake.inspect('site-a').deployments.length, 0, 'deploy=false leaves nothing live');

  assert.equal((await version({ main_module: 'other.js' })).status, 400);
  assert.equal((await version({ modules: [] })).status, 400);
  assert.equal((await version({ modules: [{ name: 'worker.js', content_type: 'application/javascript', content_base64: 'eA==' }] })).status, 400);
  assert.equal((await version({ modules: [{ name: 'worker.js', content_type: 'application/javascript+module', content: 'x' }] })).status, 400);
  assert.equal((await version({ compatibility_date: undefined })).status, 400);
  assert.equal((await version({ assets: { jwt: 'not-a-token' } })).status, 400);
  assert.equal((await version({ keep_assets: true })).status, 400);
  // A completion token is used up by the version it made.
  const jwt = await completion();
  assert.equal((await version({ assets: { jwt } })).status, 200);
  assert.equal((await version({ assets: { jwt } })).status, 400);
  // Settings outside the allowed values.
  const config = async (change) => (await version({ assets: { jwt: await completion(), config: change } })).status;
  assert.equal(await config({ html_handling: 'tidy' }), 400);
  assert.equal(await config({ not_found_handling: 'spa' }), 400);
  assert.equal(await config({ _headers: '/*\n  X-Test: 1' }), 400, 'rule files are modules in this call, not settings');
  // "Rules must start with either '/' or '!/'." "At least one non-negative rule"
  assert.equal(await config({ run_worker_first: ['api/*'] }), 400);
  assert.equal(await config({ run_worker_first: ['!/api/*'] }), 400);
  assert.equal(await config({ run_worker_first: Array.from({ length: 101 }, (_, index) => `/p${index}`) }), 400);
  assert.equal(await config({ run_worker_first: ['/api/*', '!/api/docs/*'] }), 200);
  // The token of one Worker does not make a version of another.
  await call('POST', '/workers', { body: { name: 'site-b' } });
  assert.equal((await call('POST', '/workers/site-b/versions?deploy=false', { body: await body({ assets: { jwt: await completion() } }) })).status, 400);
  assert.equal((await call('GET', `/workers/site-a/versions/${good.json.result.id}`)).status, 200);
  assert.equal((await call('GET', `/workers/site-a/versions/${good.json.result.id.slice(0, 8)}`)).status, 200);
  assert.equal((await call('GET', '/workers/site-a/versions/00000000-0000-4000-8000-000000000000')).status, 404);
});

test('a deployment must name versions that exist, at 100 percent in all', async (t) => {
  const { version, call, fake } = await withVersion(t, { deployableVersions: 2 });
  const ids = [];
  for (let made = 0; made < 3; made += 1) ids.push((await version()).json.result.id);
  const deploy = (body, query = '') => call('POST', `/scripts/site-a/deployments${query}`, { body });
  const whole = (id) => ({ strategy: 'percentage', versions: [{ percentage: 100, version_id: id }] });

  assert.equal((await deploy({ versions: [{ percentage: 100, version_id: ids[2] }] })).status, 400, 'strategy is required');
  assert.equal((await deploy({ strategy: 'all-at-once', versions: [{ percentage: 100, version_id: ids[2] }] })).status, 400);
  assert.equal((await deploy({ strategy: 'percentage', versions: [{ percentage: 50, version_id: ids[2] }] })).status, 400);
  assert.equal((await deploy({ strategy: 'percentage', versions: [] })).status, 400);
  assert.equal((await deploy(whole('00000000-0000-4000-8000-000000000000'))).status, 404);
  assert.equal((await deploy({ ...whole(ids[2]), rollback: true })).status, 400);
  // "You can only create a deployment with the last 100 uploaded versions":
  // here the last two.
  assert.equal((await deploy(whole(ids[0]))).status, 400);
  assert.equal((await deploy(whole(ids[1]))).status, 200);
  const made = await deploy({ ...whole(ids[2]), annotations: { 'workers/message': 'Go' } }, '?force=true');
  assert.equal(made.status, 200);
  assert.deepEqual(Object.keys(made.json.result).sort(), ['annotations', 'author_email', 'created_on', 'id', 'source', 'strategy', 'versions']);

  // "The first deployment in the list is the latest deployment actively
  // serving traffic."
  const listed = await call('GET', '/scripts/site-a/deployments');
  assert.deepEqual(listed.json.result.deployments.map((entry) => entry.versions[0].version_id), [ids[2], ids[1]]);
  assert.equal(fake.inspect('site-a').liveVersionId, ids[2]);
  assert.equal((await call('GET', '/workers/site-a')).json.result.deployed_on, listed.json.result.deployments[0].created_on);
});

test('the per-Worker switches take only the documented fields', async (t) => {
  const { call, fake } = await withVersion(t);
  const set = (body) => call('POST', '/scripts/site-a/subdomain', { body });
  // "enabled: boolean, required."
  assert.equal((await set({ previews_enabled: false })).status, 400);
  assert.equal((await set({ enabled: 'no' })).status, 400);
  assert.equal((await set({ enabled: false, previews: false })).status, 400);
  const off = await set({ enabled: false, previews_enabled: false });
  assert.deepEqual(off.json.result, { enabled: false, previews_enabled: false });
  assert.equal(fake.inspect('site-a').previewsEnabled, false);
  // A name that is taken, and a name that no host could carry.
  assert.equal((await call('POST', '/workers', { body: { name: 'site-a' } })).status, 409);
  assert.equal((await call('POST', '/workers', { body: { name: '-bad-' } })).status, 400);
  assert.equal((await call('POST', '/workers', { body: { name: 'ok', script: 'x' } })).status, 400);
});

test('the fake\'s edge serves a version only where it should', async (t) => {
  const { version, call, fake } = await withVersion(t);
  const made = (await version()).json.result;
  const [address] = made.urls;
  // The version's own address works before anything is live.
  assert.equal((await fake.siteFetch(`${address}/`)).status, 200);
  // The workers.dev address is off, and a custom domain has nothing live yet.
  assert.equal((await fake.siteFetch(`https://site-a.${fake.subdomain}.workers.dev/`)).status, 404);
  fake.attachDomain('www.example.org', 'site-a');
  assert.equal((await fake.siteFetch('https://www.example.org/')).status, 404);
  await call('POST', '/scripts/site-a/deployments', { body: { strategy: 'percentage', versions: [{ percentage: 100, version_id: made.id }] } });
  assert.equal((await fake.siteFetch('https://www.example.org/')).status, 200);
  // With version addresses switched off, the version's own address is gone.
  await call('POST', '/scripts/site-a/subdomain', { body: { enabled: false, previews_enabled: false } });
  assert.equal((await fake.siteFetch(`${address}/`)).status, 404);
  assert.equal((await fake.siteFetch('https://unknown.example.net/')).status, 404);
  // /index.html is sent on to the tidy address, as "auto-trailing-slash" reads.
  const moved = await fake.siteFetch('https://www.example.org/index.html', { redirect: 'manual' });
  assert.equal(moved.status, 307);
  assert.equal(moved.headers.get('location'), '/');
});
