// The versioned content store: every change a new version, nothing rewritten,
// undo as a new version, and who made each one. It is kept in a database and
// a file storage (SQLite and a folder here, standing in for D1 and R2); the
// folder a server reads from is only its copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Sites, StoreError, isStorePath, localSites } from '../src/store.js';
import { SAMPLE, tmp, rm } from './helpers.js';

const WHO = { account: 'acct-1', assistant: { name: 'Claude', client_id: 'https://claude.ai/id' }, grant: 'grant_1' };

async function fresh() {
  const dir = tmp('store-');
  const { db, bucket, sites } = await localSites(dir);
  const store = await sites.create({ id: 'larkfield', account: 'acct-1', name: 'Larkfield', timezone: 'Europe/London' });
  await store.importFolder(SAMPLE, { by: { account: 'acct-1', assistant: { name: 'studio setup' } } });
  return { dir, db, bucket, sites, store, done: () => { db.close(); rm(dir); } };
}
// A second server on the same database and storage, with a copy of its own.
const another = ({ db, bucket, dir }) => new Sites({ db, bucket, cache: fs.mkdtempSync(path.join(dir, 'other-')) });

test('version 1 holds the whole site, and only files a site keeps', async () => {
  const { done, store } = await fresh();
  assert.equal(store.head(), 1);
  const files = store.list(1);
  assert.ok(files.includes('brief.json') && files.includes('site.json') && files.includes('content/home.md'));
  assert.ok(files.includes('content/pages/about.md') && files.includes('assets/img/site-survey-640w.jpg'));
  assert.ok(files.every(isStorePath));
  assert.equal(store.readText(1, 'content/pages/about.md'), fs.readFileSync(path.join(SAMPLE, 'content/pages/about.md'), 'utf8'));
  done();
});

test('every change is a new numbered version; an older one is never rewritten', async () => {
  const { done, store } = await fresh();
  const before = store.readText(1, 'content/pages/about.md');
  const v2 = await store.commit({ base: 1, changes: [{ path: 'content/pages/about.md', data: before.replace('2012', '2013') }], by: WHO, tool: 'edit_page', summary: 'Changed the page /about/', reason: 'The year was wrong' });
  assert.equal(v2.version, 2);
  assert.equal(store.head(), 2);
  assert.deepEqual(v2.changed, [{ path: 'content/pages/about.md', kind: 'changed' }]);
  assert.equal(store.readText(1, 'content/pages/about.md'), before, 'version 1 still has its own words');
  assert.ok(store.readText(2, 'content/pages/about.md').includes('2013'));
  // Who, through which assistant, with which tool, and why.
  const rec = store.version(2);
  assert.deepEqual(rec.by, WHO);
  assert.equal(rec.tool, 'edit_page');
  assert.equal(rec.reason, 'The year was wrong');
  assert.equal(rec.parent, 1);
  assert.ok(!Number.isNaN(Date.parse(rec.at)));
  // The record of a version cannot be made twice.
  await assert.rejects(() => store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'x' }], by: WHO }), (e) => e instanceof StoreError && e.code === 'conflict');
  assert.equal(store.head(), 2);
  done();
});

test('two writers from the same base: one wins, the other is told to start again', async () => {
  const f = await fresh();
  const { store } = f;
  // Two servers on one database, each with its copy at version 1.
  const other = await another(f).open('larkfield');
  await store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'first' }], by: WHO });
  await assert.rejects(() => other.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'second' }], by: WHO }), (e) => e.code === 'conflict');
  // In one process, two at the same moment.
  const both = await Promise.allSettled([store.commit({ base: 2, changes: [{ path: 'content/home.md', data: 'a' }], by: WHO }), store.commit({ base: 2, changes: [{ path: 'content/home.md', data: 'b' }], by: WHO })]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(both.find((r) => r.status === 'rejected').reason.code, 'conflict');
  // The loser's copy is brought up to the winner's at its next open.
  const again = await another(f).open('larkfield');
  assert.equal(again.head(), 3);
  assert.equal(store.readText(2, 'content/home.md'), 'first');
  assert.equal(again.readText(2, 'content/home.md'), 'first');
  f.done();
});

test('undo makes a new version equal to an older one, and loses nothing', async () => {
  const { done, store } = await fresh();
  await store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'changed once' }], by: WHO, summary: 'one' });
  await store.commit({ base: 2, changes: [{ path: 'content/pages/about.md', remove: true }], by: WHO, summary: 'two' });
  assert.equal(store.has(3, 'content/pages/about.md'), false);
  const back = await store.restore({ to: 1, by: WHO, reason: 'Put it back' });
  assert.equal(back.version, 4);
  assert.equal(back.restores, 1);
  assert.ok(store.same(4, 1), 'version 4 has the content of version 1');
  assert.deepEqual(store.version(4).tree, store.version(1).tree);
  // The versions in between are all still there, with their own content.
  assert.equal(store.readText(2, 'content/home.md'), 'changed once');
  assert.equal(store.has(3, 'content/pages/about.md'), false);
  assert.deepEqual(store.history().map((v) => v.version), [4, 3, 2, 1]);
  assert.equal(store.history({ limit: 2, before: 4 }).length, 2);
  // And the undo can itself be undone.
  const again = await store.restore({ to: 3, by: WHO });
  assert.ok(store.same(again.version, 3));
  done();
});

test('a change that changes nothing is refused', async () => {
  const { done, store } = await fresh();
  const same = store.readText(1, 'content/home.md');
  await assert.rejects(() => store.commit({ base: 1, changes: [{ path: 'content/home.md', data: same }], by: WHO }), (e) => e.code === 'no_change');
  assert.equal(store.head(), 1);
  done();
});

test('a file can only be where a site keeps files', async () => {
  const { done, store } = await fresh();
  for (const bad of ['../outside.md', '/etc/passwd', 'content/pages/../../site.json', 'content/pages/Bad Name.md', 'content/pages/a/b/c/d.md', 'content/pages/A/b.md', 'content/pages/a/../b.md', 'content/articles/a/b.md', 'archive/articles/a/b.md', 'worker/index.js', 'assets/../site.json', 'assets/.hidden', 'content/pages/x.html', '']) {
    assert.equal(isStorePath(bad), false, bad);
    await assert.rejects(() => store.commit({ base: 1, changes: [{ path: bad, data: 'x' }], by: WHO }), (e) => e.code === 'bad_path', bad);
    assert.throws(() => store.applyChanges(1, [{ path: bad, data: 'x' }]), (e) => e.code === 'bad_path', bad);
  }
  // A page may sit in a folder or two, as the generator's case studies do.
  for (const good of ['content/pages/case-studies/print-works-roof.md', 'archive/pages/case-studies/print-works-roof.md', 'content/pages/a/b/c.md']) assert.equal(isStorePath(good), true, good);
  assert.equal(store.head(), 1);
  done();
});

test('a shortcut to a file outside the folder is refused on the way in', async () => {
  const dir = tmp('store-');
  const folder = path.join(dir, 'site');
  fs.cpSync(SAMPLE, folder, { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'not part of the site');
  fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(folder, 'assets', 'secret.txt'));
  const { db, sites } = await localSites(path.join(dir, 'data'));
  const store = await sites.create({ id: 'x', account: 'a' });
  await assert.rejects(() => store.importFolder(folder, { by: WHO }), (e) => e.code === 'symlink');
  assert.equal(store.head(), 0);
  db.close();
  rm(dir);
});

test('a version writes out exactly what a build reads, into an empty folder only', async () => {
  const { dir, done, store } = await fresh();
  await store.commit({ base: 1, changes: [{ path: 'archive/pages/old.md', data: 'kept, not built' }, { path: 'library.json', data: '{}' }], by: WHO });
  const out = path.join(dir, 'out');
  store.materialize(2, out);
  assert.ok(fs.existsSync(path.join(out, 'site.json')) && fs.existsSync(path.join(out, 'content', 'home.md')) && fs.existsSync(path.join(out, 'assets', 'logo.svg')));
  assert.equal(fs.existsSync(path.join(out, 'archive')), false);
  assert.equal(fs.existsSync(path.join(out, 'library.json')), false);
  assert.throws(() => store.materialize(2, out), (e) => e.code === 'not_empty');
  done();
});

test('a preview counts only for the content it looked at; the live log keeps every step', async () => {
  const { done, store } = await fresh();
  await store.recordPreview(1, { check: { ran: true, passed: true } });
  assert.equal(store.preview(1).check.passed, true);
  assert.equal(store.preview(2), null);
  // A preview file moved under another version's number does not count for it.
  await store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'new' }], by: WHO });
  fs.copyFileSync(path.join(store.dir, 'previews', '1.json'), path.join(store.dir, 'previews', '2.json'));
  assert.equal(store.preview(2), null);
  assert.equal(store.live(), null);
  await store.setLive(1, { by: WHO, how: 'publish' });
  await store.setLive(2, { by: WHO, how: 'publish' });
  await store.setLive(3, { by: WHO, how: 'take_back', serves: 1 });
  assert.deepEqual(store.liveLog().map((e) => [e.version, e.previous, e.serves_build_of ?? null]), [[1, null, null], [2, 1, null], [3, 2, 1]]);
  assert.equal(store.wasLive(2), true);
  assert.equal(store.wasLive(9), false);
  done();
});

test('sites are kept apart by id, and an id cannot name a folder elsewhere', async () => {
  const dir = tmp('store-');
  const { db, sites } = await localSites(dir);
  await sites.create({ id: 'one', account: 'a' });
  await sites.create({ id: 'two', account: 'b' });
  assert.deepEqual(await sites.ids(), ['one', 'two']);
  assert.deepEqual((await sites.ofAccount('b')).map((x) => x.id), ['two']);
  assert.equal(await sites.owns('a', 'two'), false);
  await assert.rejects(() => sites.create({ id: 'one', account: 'c' }), (e) => e.code === 'exists');
  for (const bad of ['../one', 'one/../two', '', '.', 'One', 'a b']) {
    assert.equal(await sites.exists(bad), false, bad);
    await assert.rejects(() => sites.open(bad), (e) => e.code === 'no_site', bad);
  }
  db.close();
  rm(dir);
});

test('the copy is only a copy: thrown away, everything comes back from the database and the storage', async () => {
  const f = await fresh();
  const { store } = f;
  await store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'second' }], by: WHO, summary: 'two' });
  await store.recordPreview(2, { check: { ran: true, passed: true } });
  await store.setLive(2, { by: WHO, how: 'publish' });
  await store.event({ kind: 'publish_refused', version: 1, why: 'older_than_live' });
  const state = (s) => ({ head: s.head(), versions: [1, 2].map((n) => s.version(n)), files: s.list(2).map((p) => [p, s.read(2, p).toString('base64')]), preview: s.preview(2), live: s.liveLog(), events: s.events() });
  const before = state(store);
  fs.rmSync(store.dir, { recursive: true, force: true });
  const back = await another(f).open('larkfield');
  assert.deepEqual(state(back), before);
  // Nothing of it is in the copy alone: the storage holds every content once.
  const keys = (await f.bucket.list({ prefix: 'sites/larkfield/blobs/' })).objects.map((o) => o.key.split('/').at(-1)).sort();
  assert.deepEqual(keys, [...new Set([...Object.values(back.tree(1)), ...Object.values(back.tree(2))])].sort());
  f.done();
});

test('contents that the storage holds wrong are not taken in', async () => {
  const f = await fresh();
  const hash = f.store.tree(1)['content/home.md'];
  await f.bucket.put(`sites/larkfield/blobs/${hash}`, 'someone else\'s words');
  await assert.rejects(() => another(f).open('larkfield'), (e) => e.code === 'bad_blob');
  f.done();
});

test('a version is never on record before its contents are stored', async () => {
  const f = await fresh();
  const put = f.bucket.put.bind(f.bucket);
  f.bucket.put = async () => { throw new Error('the storage is not answering'); };
  await assert.rejects(() => f.store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'never stored' }], by: WHO }), /not answering/);
  f.bucket.put = put;
  const rows = (await f.db.prepare('SELECT n FROM versions WHERE site = ?').bind('larkfield').all()).results;
  assert.deepEqual(rows.map((r) => r.n), [1]);
  assert.equal((await another(f).open('larkfield')).head(), 1);
  // And the next change goes through as version 2.
  assert.equal((await f.store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'stored' }], by: WHO })).version, 2);
  f.done();
});
