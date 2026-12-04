// The module's reason to exist: a build goes up and comes back down with no
// hand on it, and the taken-back site is byte for byte the earlier one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, siteCopy, filesUnder, callLines, bodyOf, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { servedPath } from '../src/index.js';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Fetches every file of a build folder from an address, at the address the
// site's settings serve it at, and returns what came back.
async function photograph(fake, base, dir, htmlHandling) {
  const picture = {};
  for (const path of await filesUnder(dir)) {
    const response = await fake.siteFetch(new URL(servedPath(`/${path}`, htmlHandling), base));
    const bytes = await bodyOf(response);
    picture[path] = { status: response.status, type: response.headers.get('content-type'), bytes: bytes.length, sha256: sha256(bytes) };
  }
  return picture;
}

test('a build goes up, a second one replaces it, and the site comes back byte for byte', async (t) => {
  const { publisher, fake, settings, work, attachDomain, stateDir } = await setUp(t);

  // Up: version 1 exists on Cloudflare and nothing is live.
  const one = await publisher.publish(SAMPLE_SITE, { message: 'First build' });
  assert.equal(one.version, 1);
  assert.equal(one.live, false);
  assert.equal(one.filesSent, 11);
  attachDomain();
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 404, 'nothing is live after a publish alone');
  assert.equal(fake.inspect(settings.workerName).deployments.length, 0);

  // Its preview address answers before it is live.
  const previewOne = await publisher.previewUrl(1);
  assert.equal(previewOne, one.previewUrl);
  const home = await readFile(join(SAMPLE_SITE, 'index.html'));
  assert.ok((await bodyOf(await fake.siteFetch(`${previewOne}/`))).equals(home));

  // Live.
  const live = await publisher.makeLive(1);
  assert.equal(live.live, true);
  assert.equal(live.reuploaded, false);
  const first = await photograph(fake, DOMAIN, SAMPLE_SITE, settings.htmlHandling);
  assert.equal(Object.keys(first).length, 11);
  for (const [path, seen] of Object.entries(first)) {
    const onDisk = await readFile(join(SAMPLE_SITE, path));
    assert.equal(seen.sha256, sha256(onDisk), `${path} is served as it is on disk`);
    assert.equal(seen.status, 200, path);
  }
  assert.equal(first['index.html'].type, 'text/html');
  assert.equal(first['assets/dot.png'].type, 'image/png');
  assert.equal(first['feed.xml'].type, 'application/xml');
  assert.deepEqual(await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch }), {
    ok: true,
    version: 1,
    digest: one.digest,
    checked: 11,
    mismatches: [],
  });

  // A second build: one page changed, one added, one removed, one image changed.
  const second = await siteCopy(work, 'second', {
    'index.html': '<!doctype html><title>Second build</title><p>Changed.</p>\n',
    'pricing/index.html': '<!doctype html><title>Pricing</title>\n',
    'llms.txt': null,
    'assets/dot.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00]),
  });
  const two = await publisher.publish(second, { message: 'Second build' });
  assert.equal(two.version, 2);
  assert.notEqual(two.digest, one.digest);
  assert.equal(two.filesSent, 3, 'only the new and changed files travel');
  assert.equal(two.filesReused, 8);

  // The preview shows version 2 while the live site is still version 1.
  assert.match(await (await fake.siteFetch(`${two.previewUrl}/`)).text(), /Second build/);
  assert.ok((await bodyOf(await fake.siteFetch(`${DOMAIN}/`))).equals(home));
  assert.notEqual(two.previewUrl, one.previewUrl);

  await publisher.makeLive(2);
  assert.match(await (await fake.siteFetch(`${DOMAIN}/`)).text(), /Second build/);
  assert.equal((await fake.siteFetch(`${DOMAIN}/pricing/`)).status, 200);
  assert.equal((await publisher.verify(2, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  const mismatched = (await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).mismatches.map((entry) => entry.path).sort();
  assert.deepEqual(mismatched, ['/assets/dot.png', '/index.html', '/llms.txt']);

  // Back, with no hand on it: one call names no version at all.
  const before = fake.calls.length;
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.from, 2);
  assert.equal(back.live, true);
  assert.equal(back.digest, one.digest);
  assert.equal(back.reuploaded, false, 'Cloudflare still held version 1, so nothing was sent again');
  assert.deepEqual(callLines(fake, before), [
    `GET /workers/${settings.workerName}/versions/${one.cloudflareVersionId} 200`,
    `POST /scripts/${settings.workerName}/deployments 200`,
  ]);

  // Byte for byte the earlier one: every address answers exactly as it did
  // when version 1 was first live, and as the files on disk read.
  assert.deepEqual(await photograph(fake, DOMAIN, SAMPLE_SITE, settings.htmlHandling), first);
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.equal((await fake.siteFetch(`${DOMAIN}/pricing/`)).status, 404, 'the page that only version 2 had is gone');
  assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);

  // The record agrees with Cloudflare, and tells the story.
  assert.deepEqual(await publisher.status(), {
    recordLive: 1,
    recordCloudflareVersionId: one.cloudflareVersionId,
    cloudflareVersionId: one.cloudflareVersionId,
    cloudflareVersionIsOurVersion: 1,
    split: false,
    inStep: true,
  });
  assert.deepEqual(
    (await publisher.history()).map((entry) => [entry.action, entry.from, entry.to, entry.reuploaded]),
    [
      ['make-live', null, 1, false],
      ['make-live', 1, 2, false],
      ['take-back', 2, 1, false],
    ],
  );
  const listed = await publisher.listVersions();
  assert.deepEqual(listed.map((entry) => [entry.version, entry.live, entry.fileCount, entry.message]), [
    [1, true, 11, 'First build'],
    [2, false, 11, 'Second build'],
  ]);

  // Our own copy of each build gives the build back, file for file.
  for (const [number, source] of [[1, SAMPLE_SITE], [2, second]]) {
    const out = join(work, `export-${number}`);
    await publisher.exportBuild(number, out);
    assert.deepEqual(await filesUnder(out), await filesUnder(source));
    for (const path of await filesUnder(source)) {
      assert.ok((await readFile(join(out, path))).equals(await readFile(join(source, path))), `${path} of build ${number}`);
    }
  }
  const fileList = JSON.parse(await readFile(join(stateDir, settings.site, 'builds/1/files.json'), 'utf8'));
  assert.deepEqual(fileList.map((file) => file.path), (await filesUnder(SAMPLE_SITE)).map((path) => `/${path}`));
});

test('the same build published twice sends nothing the second time', async (t) => {
  const { publisher, fake } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  const before = fake.calls.length;
  const again = await publisher.publish(SAMPLE_SITE);
  assert.equal(again.version, 1);
  assert.equal(again.unchanged, true);
  assert.equal(fake.calls.length, before);
  assert.equal((await publisher.listVersions()).length, 1);
});

test('take back can name a version, and refuses when there is nowhere to go', async (t) => {
  const { publisher, fake, work, attachDomain } = await setUp(t);
  await assert.rejects(publisher.takeBack(), /no live version to take back/);
  await publisher.publish(SAMPLE_SITE);
  await publisher.makeLive(1);
  await assert.rejects(publisher.takeBack(), /no earlier live version/);
  await assert.rejects(publisher.takeBack({ to: 1 }), /live one already/);
  await assert.rejects(publisher.makeLive(7), /no version 7/);
  attachDomain();

  await publisher.publish(await siteCopy(work, 'b', { 'index.html': 'two\n' }));
  await publisher.publish(await siteCopy(work, 'c', { 'index.html': 'three\n' }));
  await publisher.makeLive(3);
  // The version before 3 was 1, since 2 was never live.
  assert.equal((await publisher.takeBack()).version, 1);
  // And "back" from there is 3 again: it undoes the last switch.
  assert.equal((await publisher.takeBack()).version, 3);
  assert.equal((await publisher.takeBack({ to: 2 })).version, 2);
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/`)).text(), 'two\n');
});
