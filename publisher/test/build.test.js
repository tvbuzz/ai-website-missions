// Reading a build folder and a settings file: what is taken, what is refused,
// and what makes two builds "the same".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setUp, siteCopy, SAMPLE_SITE, SAMPLE_SETTINGS, SAMPLE_DIR } from './helpers.js';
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

test('a careless build folder: a second name for an outside file, private-looking names, and files too large to read', async (t) => {
  const dir = await scratch(t);

  // A hard link is a regular file to the system, and may be an outside file
  // under a second name.
  await writeFile(join(dir, 'outside.txt'), 'kept outside the build\n');
  const hard = await siteCopy(dir, 'hard');
  await link(join(dir, 'outside.txt'), join(hard, 'inside.txt'));
  await assert.rejects(readBuild(hard), /"inside\.txt" is a hard link: the same file has another name somewhere/);

  // Names that are almost never meant for the public, with no leading dot.
  for (const [name, path] of [
    ['env', 'env'],
    ['key', 'id_rsa'],
    ['dump', 'backup.sql'],
    ['wrangler', 'wrangler.toml'],
    ['package', 'package.json'],
    ['cert', 'assets/server.PEM'],
    ['editor', 'index.html~'],
    ['swap', 'about/index.html.swp'],
  ]) {
    await assert.rejects(readBuild(await siteCopy(dir, name, { [path]: 'x' })), /has a name that is not meant to be public/, path);
  }
  await assert.rejects(readBuild(await siteCopy(dir, 'modules', { 'node_modules/left-pad/index.js': 'x' })), /"node_modules" is a folder that is not meant to be public/);

  // A file's size is looked at before it is read: three gigabytes are refused
  // without being read into memory. (The file is sparse: it takes no room.)
  const huge = await siteCopy(dir, 'huge', { 'video.bin': '' });
  await truncate(join(huge, 'video.bin'), 3 * 1024 ** 3);
  const started = Date.now();
  await assert.rejects(readBuild(huge), /"video\.bin" is 3221225472 bytes; Cloudflare takes at most 26214400 a file/);
  assert.ok(Date.now() - started < 5000);
  const justOver = await siteCopy(dir, 'just-over', { 'big.bin': '' });
  await truncate(join(justOver, 'big.bin'), 25 * 1024 * 1024 + 1);
  await assert.rejects(readBuild(justOver), /"big\.bin" is 26214401 bytes/);

  // The rule files have a limit too: they are read into memory and copied
  // into the record.
  const rules = await siteCopy(dir, 'rules', { _headers: '' });
  await truncate(join(rules, '_headers'), 60 * 1024 * 1024);
  await assert.rejects(readBuild(rules), /"_headers" is 62914560 bytes; a rule file of more than 3145728 is not one Cloudflare would take/);
  assert.deepEqual((await readBuild(await siteCopy(dir, 'ruled-ok', { _headers: '/*\n  X-Frame-Options: DENY\n' }))).special, { _headers: '/*\n  X-Frame-Options: DENY\n' });

  // More files than a version takes: the read stops there, not at the end.
  await assert.rejects(readBuild(SAMPLE_SITE, { maxFiles: 5, tooMany: 'a free Cloudflare plan takes 5 files a version' }), /The build has more than 5 files; a free Cloudflare plan takes 5 files a version/);
  assert.equal((await readBuild(SAMPLE_SITE, { maxFiles: 11 })).files.length, 11);
});

test('the script of a site is one regular file in the settings file\'s own folder', async (t) => {
  const dir = await scratch(t);
  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  await mkdir(join(dir, 'site'));
  await writeFile(join(dir, 'outside.js'), 'export default {};\n');
  await writeFile(join(dir, 'site/own.js'), 'export default {};\n');
  await symlink(join(dir, 'outside.js'), join(dir, 'site/linked.js'));
  const check = (handler) => checkSettings({ ...raw, handler }, { baseDir: join(dir, 'site'), env: {} });
  await assert.rejects(check('../outside.js'), /the handler "\.\.\/outside\.js" must be a file in the settings file's own folder, or below it/);
  await assert.rejects(check(join(dir, 'outside.js')), /must be a file in the settings file's own folder/);
  await assert.rejects(check('./linked.js'), /could not read the handler "\.\/linked\.js": it is a link or a folder, not a regular file/);
  await assert.rejects(check('.'), /must be a file in the settings file's own folder/);
  // A folder inside that is a link to one outside, and a second name for an
  // outside file: both would lead out, and both are refused.
  await mkdir(join(dir, 'elsewhere'));
  await writeFile(join(dir, 'elsewhere/private.js'), 'export default {};\n');
  await symlink(join(dir, 'elsewhere'), join(dir, 'site/sub'));
  await link(join(dir, 'outside.js'), join(dir, 'site/hard.js'));
  await assert.rejects(check('sub/private.js'), /could not read the handler "sub\/private\.js": a folder on its way is a link that leads out of the settings file's folder/);
  await assert.rejects(check('./hard.js'), /could not read the handler "\.\/hard\.js": it is a hard link: the same file has another name somewhere/);
  assert.equal((await check('./own.js')).worker.source, 'export default {};\n');
  await assert.rejects(checkSettings({ ...raw, adoptWorker: 'yes' }, { baseDir: SAMPLE_DIR, env: {} }), /"adoptWorker" must be true or false/);
  assert.equal((await checkSettings(raw, { baseDir: SAMPLE_DIR, env: {} })).adoptWorker, false, 'adopting is never the default');
});

test('a record that was tampered with cannot make "export" write outside its folder', async (t) => {
  const { publisher, stateDir, settings, work } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  const listPath = join(stateDir, settings.site, 'builds/1/files.json');
  const list = JSON.parse(await readFile(listPath, 'utf8'));
  const out = join(work, 'out');

  for (const path of ['/../escaped.txt', '/a/../../escaped.txt', 'escaped.txt', '/a//b', '/', '/sp ace']) {
    await writeFile(listPath, JSON.stringify([{ ...list[0], path }, ...list.slice(1)]));
    await assert.rejects(publisher.exportBuild(1, out), /The file list of build 1 is not as it was written; the record is damaged/, path);
  }
  // A list that is well formed but not the one that was saved.
  await writeFile(listPath, JSON.stringify([{ ...list[0], path: '/renamed.html' }, ...list.slice(1)]));
  await assert.rejects(publisher.exportBuild(1, out), /no longer matches its digest; the record is damaged and nothing was written/);
  await assert.rejects(readFile(join(work, 'escaped.txt')), /ENOENT/);
  await assert.rejects(readFile(join(out, 'renamed.html')), /ENOENT/);

  await writeFile(listPath, JSON.stringify(list));
  assert.deepEqual(await publisher.exportBuild(1, out), { version: 1, files: 11 });

  // "export" writes into a new or an empty folder only: a link planted in
  // the target could lead a file out of it.
  await assert.rejects(publisher.exportBuild(1, out), /is not empty; "export" writes into a new or an empty folder/);
  const planted = join(work, 'planted');
  await mkdir(planted);
  await writeFile(join(work, 'precious.txt'), 'not to be overwritten\n');
  await symlink(join(work, 'precious.txt'), join(planted, 'robots.txt'));
  await assert.rejects(publisher.exportBuild(1, planted), /is not empty/);
  assert.equal(await readFile(join(work, 'precious.txt'), 'utf8'), 'not to be overwritten\n');
  await writeFile(join(work, 'a-file'), 'x');
  await assert.rejects(publisher.exportBuild(1, join(work, 'a-file')), /is not a folder/);
  await mkdir(join(work, 'empty'));
  assert.deepEqual(await publisher.exportBuild(1, join(work, 'empty')), { version: 1, files: 11 });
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
