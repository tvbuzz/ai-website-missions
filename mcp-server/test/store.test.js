// The versioned content store: every change a new version, nothing rewritten,
// undo as a new version, and who made each one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Sites, SiteStore, StoreError, isStorePath } from '../src/store.js';
import { SAMPLE, tmp, rm } from './helpers.js';

const WHO = { account: 'acct-1', assistant: { name: 'Claude', client_id: 'https://claude.ai/id' }, grant: 'grant_1' };

function fresh() {
  const dir = tmp('store-');
  const sites = new Sites(dir);
  const store = sites.create({ id: 'larkfield', account: 'acct-1', name: 'Larkfield', timezone: 'Europe/London' });
  store.importFolder(SAMPLE, { by: { account: 'acct-1', assistant: { name: 'studio setup' } } });
  return { dir, sites, store };
}

test('version 1 holds the whole site, and only files a site keeps', () => {
  const { dir, store } = fresh();
  assert.equal(store.head(), 1);
  const files = store.list(1);
  assert.ok(files.includes('brief.json') && files.includes('site.json') && files.includes('content/home.md'));
  assert.ok(files.includes('content/pages/about.md') && files.includes('assets/img/site-survey-640w.jpg'));
  assert.ok(files.every(isStorePath));
  assert.equal(store.readText(1, 'content/pages/about.md'), fs.readFileSync(path.join(SAMPLE, 'content/pages/about.md'), 'utf8'));
  rm(dir);
});

test('every change is a new numbered version; an older one is never rewritten', () => {
  const { dir, store } = fresh();
  const before = store.readText(1, 'content/pages/about.md');
  const v2 = store.commit({ base: 1, changes: [{ path: 'content/pages/about.md', data: before.replace('2012', '2013') }], by: WHO, tool: 'edit_page', summary: 'Changed the page /about/', reason: 'The year was wrong' });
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
  assert.throws(() => store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'x' }], by: WHO }), (e) => e instanceof StoreError && e.code === 'conflict');
  assert.equal(store.head(), 2);
  rm(dir);
});

test('two writers from the same base: one wins, the other is told to start again', () => {
  const { dir, store } = fresh();
  const other = new SiteStore(store.dir);
  store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'first' }], by: WHO });
  assert.throws(() => other.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'second' }], by: WHO }), (e) => e.code === 'conflict');
  assert.equal(store.readText(2, 'content/home.md'), 'first');
  rm(dir);
});

test('undo makes a new version equal to an older one, and loses nothing', () => {
  const { dir, store } = fresh();
  store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'changed once' }], by: WHO, summary: 'one' });
  store.commit({ base: 2, changes: [{ path: 'content/pages/about.md', remove: true }], by: WHO, summary: 'two' });
  assert.equal(store.has(3, 'content/pages/about.md'), false);
  const back = store.restore({ to: 1, by: WHO, reason: 'Put it back' });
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
  const again = store.restore({ to: 3, by: WHO });
  assert.ok(store.same(again.version, 3));
  rm(dir);
});

test('a change that changes nothing is refused', () => {
  const { dir, store } = fresh();
  const same = store.readText(1, 'content/home.md');
  assert.throws(() => store.commit({ base: 1, changes: [{ path: 'content/home.md', data: same }], by: WHO }), (e) => e.code === 'no_change');
  assert.equal(store.head(), 1);
  rm(dir);
});

test('a file can only be where a site keeps files', () => {
  const { dir, store } = fresh();
  for (const bad of ['../outside.md', '/etc/passwd', 'content/pages/../../site.json', 'content/pages/Bad Name.md', 'content/pages/a/b.md', 'worker/index.js', 'assets/../site.json', 'assets/.hidden', 'content/pages/x.html', '']) {
    assert.equal(isStorePath(bad), false, bad);
    assert.throws(() => store.commit({ base: 1, changes: [{ path: bad, data: 'x' }], by: WHO }), (e) => e.code === 'bad_path', bad);
    assert.throws(() => store.applyChanges(1, [{ path: bad, data: 'x' }]), (e) => e.code === 'bad_path', bad);
  }
  assert.equal(store.head(), 1);
  rm(dir);
});

test('a shortcut to a file outside the folder is refused on the way in', () => {
  const dir = tmp('store-');
  const folder = path.join(dir, 'site');
  fs.cpSync(SAMPLE, folder, { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'not part of the site');
  fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(folder, 'assets', 'secret.txt'));
  const store = new Sites(path.join(dir, 'data')).create({ id: 'x', account: 'a' });
  assert.throws(() => store.importFolder(folder, { by: WHO }), (e) => e.code === 'symlink');
  assert.equal(store.head(), 0);
  rm(dir);
});

test('a version writes out exactly what a build reads, into an empty folder only', () => {
  const { dir, store } = fresh();
  store.commit({ base: 1, changes: [{ path: 'archive/pages/old.md', data: 'kept, not built' }, { path: 'library.json', data: '{}' }], by: WHO });
  const out = path.join(dir, 'out');
  store.materialize(2, out);
  assert.ok(fs.existsSync(path.join(out, 'site.json')) && fs.existsSync(path.join(out, 'content', 'home.md')) && fs.existsSync(path.join(out, 'assets', 'logo.svg')));
  assert.equal(fs.existsSync(path.join(out, 'archive')), false);
  assert.equal(fs.existsSync(path.join(out, 'library.json')), false);
  assert.throws(() => store.materialize(2, out), (e) => e.code === 'not_empty');
  rm(dir);
});

test('a preview counts only for the content it looked at; the live log keeps every step', () => {
  const { dir, store } = fresh();
  store.recordPreview(1, { check: { ran: true, passed: true } });
  assert.equal(store.preview(1).check.passed, true);
  assert.equal(store.preview(2), null);
  // A preview file moved under another version's number does not count for it.
  store.commit({ base: 1, changes: [{ path: 'content/home.md', data: 'new' }], by: WHO });
  fs.copyFileSync(path.join(store.dir, 'previews', '1.json'), path.join(store.dir, 'previews', '2.json'));
  assert.equal(store.preview(2), null);
  assert.equal(store.live(), null);
  store.setLive(1, { by: WHO, how: 'publish' });
  store.setLive(2, { by: WHO, how: 'publish' });
  store.setLive(3, { by: WHO, how: 'take_back', serves: 1 });
  assert.deepEqual(store.liveLog().map((e) => [e.version, e.previous, e.serves_build_of ?? null]), [[1, null, null], [2, 1, null], [3, 2, 1]]);
  assert.equal(store.wasLive(2), true);
  assert.equal(store.wasLive(9), false);
  rm(dir);
});

test('sites are kept apart by id, and an id cannot name a folder elsewhere', () => {
  const dir = tmp('store-');
  const sites = new Sites(dir);
  sites.create({ id: 'one', account: 'a' });
  sites.create({ id: 'two', account: 'b' });
  assert.deepEqual(sites.ids(), ['one', 'two']);
  assert.throws(() => sites.create({ id: 'one', account: 'c' }), (e) => e.code === 'exists');
  for (const bad of ['../one', 'one/../two', '', '.', 'One', 'a b']) {
    assert.equal(sites.exists(bad), false, bad);
    assert.throws(() => sites.open(bad), (e) => e.code === 'no_site', bad);
  }
  rm(dir);
});
