// The way back when Cloudflare no longer helps: it has deleted the old
// version, or it will not deploy it. The publisher then sends its own copy
// again, and the site is still byte for byte the earlier one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, siteCopy, callLines, SAMPLE_SITE, DOMAIN } from './helpers.js';

async function twoVersionsLive(t, options) {
  const made = await setUp(t, options);
  const one = await made.publisher.publish(SAMPLE_SITE);
  made.attachDomain();
  await made.publisher.makeLive(1);
  const two = await made.publisher.publish(await siteCopy(made.work, 'second', { 'index.html': 'second\n' }));
  await made.publisher.makeLive(2);
  return { ...made, one, two };
}

test('Cloudflare deleted the old version: our copy goes up again and the site is the same', async (t) => {
  const { publisher, fake, settings, one, logs } = await twoVersionsLive(t);
  // "After 30 days, a version is deleted unless it is one of the Worker's 100
  // most recent versions [or] currently deployed."
  assert.equal(fake.forgetVersion(settings.workerName, one.cloudflareVersionId), true);

  const before = fake.calls.length;
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.reuploaded, true);
  assert.notEqual(back.cloudflareVersionId, one.cloudflareVersionId, 'the same bytes, under a new id at Cloudflare');
  assert.equal(back.digest, one.digest);
  // Cloudflare still had the files, so only the list and the version travel.
  assert.deepEqual(callLines(fake, before), [
    `GET /workers/${settings.workerName}/versions/${one.cloudflareVersionId} 404`,
    `POST /scripts/${settings.workerName}/assets-upload-session 200`,
    `POST /workers/${settings.workerName}/versions 200`,
    `POST /scripts/${settings.workerName}/deployments 200`,
  ]);
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.equal((await publisher.status()).inStep, true);
  assert.ok(logs.some((line) => /does not hold version 1/.test(line)));
  assert.equal((await publisher.history()).at(-1).reuploaded, true);
});

test('Cloudflare deleted the old version and its files: every byte comes from our copy', async (t) => {
  const { publisher, fake, settings, one } = await twoVersionsLive(t);
  fake.forgetVersion(settings.workerName, one.cloudflareVersionId);
  fake.forgetUploadedFiles();
  assert.equal(fake.storedFileCount(), 0);

  const back = await publisher.takeBack();
  assert.equal(back.reuploaded, true);
  assert.equal(fake.storedFileCount(), 11);
  const check = await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch });
  assert.equal(check.ok, true);
  assert.equal(check.checked, 11);
});

test('Cloudflare still lists the old version but will not deploy it: our copy goes up again', async (t) => {
  // "You can only create a deployment with the last 100 uploaded versions of
  // your Worker." Here the window is one version wide.
  const { publisher, fake, settings, one, logs } = await twoVersionsLive(t, { fake: { deployableVersions: 1 } });
  const before = fake.calls.length;
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.reuploaded, true);
  assert.deepEqual(callLines(fake, before), [
    `GET /workers/${settings.workerName}/versions/${one.cloudflareVersionId} 200`,
    `POST /scripts/${settings.workerName}/deployments 400`,
    `POST /scripts/${settings.workerName}/assets-upload-session 200`,
    `POST /workers/${settings.workerName}/versions 200`,
    `POST /scripts/${settings.workerName}/deployments 200`,
  ]);
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.ok(logs.some((line) => /would not deploy its copy of version 1/.test(line)));
});

test('a refusal that is not about the version is passed on, and nothing changes', async (t) => {
  const { publisher, fake, settings, env, key } = await twoVersionsLive(t);
  // The key stops being accepted between two runs.
  env.CLOUDFLARE_API_TOKEN = `${key}-no-longer-right`;
  const deployments = fake.inspect(settings.workerName).deployments.length;
  await assert.rejects(publisher.takeBack(), /Cloudflare refused "look up a version" \(HTTP 403\)/);
  assert.equal(fake.inspect(settings.workerName).deployments.length, deployments);
  env.CLOUDFLARE_API_TOKEN = key;
  assert.equal((await publisher.status()).recordLive, 2);
  assert.equal((await publisher.status()).inStep, true);
});

test('a damaged copy never becomes a version', async (t) => {
  const { publisher, fake, settings, stateDir, one } = await twoVersionsLive(t);
  fake.forgetVersion(settings.workerName, one.cloudflareVersionId);
  fake.forgetUploadedFiles();
  // One stored file of version 1 is altered on disk.
  const list = JSON.parse(await readFile(join(stateDir, settings.site, 'builds/1/files.json'), 'utf8'));
  const victim = list.find((file) => file.path === '/about/index.html');
  await writeFile(join(stateDir, settings.site, 'blobs', victim.sha256), 'tampered');

  await assert.rejects(publisher.takeBack(), /no longer matches its hash; the record is damaged/);
  assert.equal((await publisher.status()).recordLive, 2, 'the live site was left alone');
  assert.equal(fake.inspect(settings.workerName).versions.length, 1, 'no version was made from the damaged copy');
  // And the lock was let go, so the next run is not shut out.
  assert.deepEqual((await readdir(join(stateDir, settings.site))).includes('lock'), false);
});

test('a changed file list is noticed too', async (t) => {
  const { publisher, fake, settings, stateDir, one } = await twoVersionsLive(t);
  fake.forgetVersion(settings.workerName, one.cloudflareVersionId);
  const path = join(stateDir, settings.site, 'builds/1/files.json');
  const list = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify(list.slice(1)));
  const before = fake.calls.length;
  await assert.rejects(publisher.takeBack(), /no longer matches its digest/);
  assert.deepEqual(callLines(fake, before), [`GET /workers/${settings.workerName}/versions/${one.cloudflareVersionId} 404`]);
});

test('a publish that was cut off is taken up again under the same number', async (t) => {
  const { publisher, fake, settings, stateDir, env, key } = await setUp(t);
  // The key goes missing for one run: the build is saved, nothing is sent.
  delete env.CLOUDFLARE_API_TOKEN;
  await assert.rejects(publisher.publish(SAMPLE_SITE), /CLOUDFLARE_API_TOKEN is not set, so nothing was sent/);
  assert.equal(fake.calls.length, 0);
  const saved = JSON.parse(await readFile(join(stateDir, settings.site, 'record.json'), 'utf8'));
  assert.deepEqual(saved.versions.map((version) => [version.number, version.status]), [[1, 'saved']]);
  await assert.rejects(publisher.previewUrl(1), /never reached Cloudflare/);

  env.CLOUDFLARE_API_TOKEN = key;
  const again = await publisher.publish(SAMPLE_SITE);
  assert.equal(again.version, 1);
  assert.equal(again.status, 'uploaded');
  assert.equal((await publisher.listVersions()).length, 1);
});
