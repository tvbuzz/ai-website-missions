// Reading a build folder and a settings file: what is taken, what is refused,
// and what makes two builds "the same".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { siteCopy, SAMPLE_SITE, SAMPLE_SETTINGS, SAMPLE_DIR } from './helpers.js';
import { readBuild, buildDigest, checkSettings, loadSettings, servedPath } from '../src/index.js';
import { openRecord } from '../src/record.js';
import { checkHandlerSource } from '../src/settings.js';
import { runsWorkerFirst } from '../src/cloudflare-rules.js';

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'publisher-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const shape = { compatibilityDate: '2026-12-01', htmlHandling: 'auto-trailing-slash', notFoundHandling: '404-page', handlerPaths: null };

test('the sample folder reads as eleven files, sorted, each with its size, type and two hashes', async () => {
  const { files, special } = await readBuild(SAMPLE_SITE);
  assert.deepEqual(special, {});
  assert.deepEqual(files.map((file) => file.path), [
    '/404.html',
    '/about/index.html',
    '/assets/dot.png',
    '/assets/mark.svg',
    '/assets/site.css',
    '/blog/first-post/index.html',
    '/feed.xml',
    '/index.html',
    '/llms.txt',
    '/robots.txt',
    '/sitemap.xml',
  ]);
  for (const file of files) {
    assert.equal(file.size, (await readFile(join(SAMPLE_SITE, file.diskPath))).length);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.match(file.assetHash, /^[0-9a-f]{32}$/);
  }
});

test('a build is refused when it holds what should never be public or cannot be sent', async (t) => {
  const dir = await scratch(t);
  await assert.rejects(readBuild(join(dir, 'missing')), /is not a folder/);
  await mkdir(join(dir, 'empty'));
  await assert.rejects(readBuild(join(dir, 'empty')), /holds no files/);

  await assert.rejects(readBuild(await siteCopy(dir, 'env', { '.env': 'not for the public\n' })), /"\.env" is a hidden file/);
  await assert.rejects(readBuild(await siteCopy(dir, 'git', { '.git/config': 'x' })), /"\.git" is a hidden folder/);
  await assert.rejects(readBuild(await siteCopy(dir, 'deep', { 'assets/.cache/x.bin': 'x' })), /"assets\/\.cache" is a hidden folder/);
  await assert.rejects(readBuild(await siteCopy(dir, 'dot', { '.well-known/.secret': 'x' })), /"\.well-known\/\.secret" is a hidden file/);
  await assert.rejects(readBuild(await siteCopy(dir, 'space', { 'my page.html': 'x' })), /has a character the publisher does not accept/);
  await assert.rejects(readBuild(await siteCopy(dir, 'accent', { 'café/index.html': 'x' })), /has a character the publisher does not accept/);

  const linked = await siteCopy(dir, 'linked');
  await symlink('/etc/hostname', join(linked, 'host.txt'));
  await assert.rejects(readBuild(linked), /"host\.txt" is a link/);

  // The one hidden folder a site needs is taken.
  const wellKnown = await readBuild(await siteCopy(dir, 'well-known', { '.well-known/security.txt': 'Contact: mailto:security@example.com\n' }));
  assert.ok(wellKnown.files.some((file) => file.path === '/.well-known/security.txt'));
});

test('the digest of a build changes with any byte, path, rule, script or setting, and with nothing else', async (t) => {
  const dir = await scratch(t);
  const worker = 'export default {};';
  const digestOf = async (folder, extra = {}) => {
    const { files, special } = await readBuild(folder);
    return buildDigest({ files, special, workerSource: worker, shape, ...extra });
  };
  const base = await digestOf(SAMPLE_SITE);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(await digestOf(await siteCopy(dir, 'same')), base, 'a copy in another place is the same build');

  const png = await readFile(join(SAMPLE_SITE, 'assets/dot.png'));
  const flipped = Buffer.from(png);
  flipped[flipped.length - 1] ^= 1;
  const different = [
    await digestOf(await siteCopy(dir, 'one-bit', { 'assets/dot.png': flipped })),
    await digestOf(await siteCopy(dir, 'added', { 'new.txt': '' })),
    await digestOf(await siteCopy(dir, 'removed', { 'llms.txt': null })),
    await digestOf(await siteCopy(dir, 'moved', { 'llms.txt': null, 'llms-full.txt': await readFile(join(SAMPLE_SITE, 'llms.txt')) })),
    await digestOf(await siteCopy(dir, 'ruled', { _redirects: '/a /b 301\n' })),
    await digestOf(SAMPLE_SITE, { workerSource: `${worker} ` }),
    await digestOf(SAMPLE_SITE, { shape: { ...shape, htmlHandling: 'none' } }),
    await digestOf(SAMPLE_SITE, { shape: { ...shape, notFoundHandling: 'none' } }),
    await digestOf(SAMPLE_SITE, { shape: { ...shape, compatibilityDate: '2026-12-02' } }),
    await digestOf(SAMPLE_SITE, { shape: { ...shape, handlerPaths: ['/api/forms/*'] } }),
  ];
  assert.equal(new Set([base, ...different]).size, different.length + 1);
});

test('the sample settings load, and wrong settings are refused with a reason', async () => {
  const settings = await loadSettings(SAMPLE_SETTINGS, { env: {} });
  assert.equal(settings.site, 'sample-site');
  assert.equal(settings.workerName, 'site-sample-site');
  assert.deepEqual(settings.worker.paths, ['/api/forms/*']);
  assert.equal(settings.worker.source, await readFile(join(SAMPLE_DIR, 'lead-form.js'), 'utf8'));

  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  const refuse = (change, pattern) => assert.rejects(checkSettings({ ...raw, ...change }, { baseDir: SAMPLE_DIR, env: {} }), pattern, JSON.stringify(change));
  await refuse({ site: 'Has Capitals' }, /"site" must be/);
  await refuse({ workerName: '-starts-with-a-dash' }, /"workerName" must be/);
  await refuse({ workerName: 'a'.repeat(55) }, /at most 54 characters/);
  await refuse({ accountId: 'not-an-account' }, /"accountId"/);
  await refuse({ compatibilityDate: 'yesterday' }, /"compatibilityDate"/);
  await refuse({ htmlHandling: 'tidy' }, /"htmlHandling" must be one of/);
  await refuse({ notFoundHandling: 'spa' }, /"notFoundHandling" must be one of/);
  await refuse({ plan: 'enterprise' }, /"plan"/);
  await refuse({ previews: 'yes' }, /"previews"/);
  await refuse({ colour: 'blue' }, /unknown field "colour"/);
  await refuse({ handler: './no-such-file.js' }, /could not read the handler/);
  await refuse({ handlerPaths: [] }, /at least one path/);
  await refuse({ handlerPaths: ['api/forms/*'] }, /must start with "\/" or "!\/"/);
  await refuse({ handlerPaths: ['!/api/forms/private/*'] }, /at least one entry that does not start with "!"/);
  await refuse({ handlerPaths: Array.from({ length: 101 }, (_, index) => `/p${index}`) }, /at most 100/);
  await refuse({ handler: undefined }, /"handlerPaths" needs a "handler"/);

  // The account can come from the environment instead of the file.
  const fromEnv = await checkSettings({ ...raw, accountId: undefined }, { baseDir: SAMPLE_DIR, env: { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32) } });
  assert.equal(fromEnv.accountId, 'a'.repeat(32));

  // A script must be one module with a default export and no imports.
  assert.throws(() => checkHandlerSource('addEventListener("fetch", () => {})'), /must be an ES module/);
  assert.throws(() => checkHandlerSource('import x from "./x.js";\nexport default {};'), /single file with no imports/);
  assert.doesNotThrow(() => checkHandlerSource(settings.worker.source));
});

test('the address a file is served at follows the html handling setting', () => {
  const table = [
    ['/index.html', '/', '/', '/', '/index.html'],
    ['/about/index.html', '/about/', '/about/', '/about', '/about/index.html'],
    ['/404.html', '/404', '/404/', '/404', '/404.html'],
    ['/assets/site.css', '/assets/site.css', '/assets/site.css', '/assets/site.css', '/assets/site.css'],
  ];
  for (const [path, auto, force, drop, none] of table) {
    assert.equal(servedPath(path, 'auto-trailing-slash'), auto);
    assert.equal(servedPath(path, 'force-trailing-slash'), force);
    assert.equal(servedPath(path, 'drop-trailing-slash'), drop);
    assert.equal(servedPath(path, 'none'), none);
  }
});

test('path rules: a star matches deep, and a rule with "!" wins', () => {
  const rules = ['/api/*', '!/api/docs/*'];
  assert.equal(runsWorkerFirst(rules, '/api/forms/submit'), true);
  assert.equal(runsWorkerFirst(rules, '/api/docs/intro'), false);
  assert.equal(runsWorkerFirst(rules, '/apiary'), false);
  assert.equal(runsWorkerFirst(rules, '/index.html'), false);
  assert.equal(runsWorkerFirst(true, '/anything'), true);
  assert.equal(runsWorkerFirst(undefined, '/anything'), false);
});

test('one run at a time: the record is locked while it is written, and let go afterwards', async (t) => {
  const dir = await scratch(t);
  const record = openRecord({ stateDir: dir, site: 'locked-site' });
  let release;
  const held = record.withLock(() => new Promise((done) => (release = done)));
  await new Promise((tick) => setTimeout(tick, 10));
  await assert.rejects(record.withLock(async () => 'second'), /is locked by another run/);
  release('first');
  assert.equal(await held, 'first');
  // Let go after success, and after a failure too.
  await assert.rejects(record.withLock(async () => Promise.reject(new Error('broke'))), /broke/);
  assert.equal(await record.withLock(async () => 'free again'), 'free again');
  assert.throws(() => openRecord({ stateDir: dir, site: '../escape' }), /must be lower-case/);
});

test('a settings file that is not a JSON object is refused', async (t) => {
  const dir = await scratch(t);
  await writeFile(join(dir, 'settings.json'), '{ not json');
  await assert.rejects(loadSettings(join(dir, 'settings.json'), { env: {} }), /Could not read settings/);
  await assert.rejects(checkSettings([], {}), /must be a JSON object/);
});
