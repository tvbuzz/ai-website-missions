// Which Worker a site may touch. The key of a real run may be able to change
// every Worker on the account, so the publisher is the fence: it works on the
// Worker that its own record created, and stops at any other, unless the
// settings say in so many words to adopt it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, siteCopy, sampleSettings, callLines, bodyOf, localOnlyFetch, SAMPLE_DIR, SAMPLE_SITE, SAMPLE_SETTINGS, DOMAIN } from './helpers.js';
import { run } from '../src/cli.js';

const TAKEN = /A Worker named "site-sample-site" is already on this Cloudflare account, and this site's record did not create it\. The publisher left it alone, and nothing was changed\./;

// Everything about a Worker that a publisher could change.
function pictureOf(fake, name) {
  const state = fake.inspect(name);
  return {
    subdomainEnabled: state.subdomainEnabled,
    previewsEnabled: state.previewsEnabled,
    versions: state.versions.map((version) => version.id),
    deployments: state.deployments.map((deployment) => deployment.id),
    liveVersionId: state.liveVersionId,
  };
}

test('two sites with one Worker name: the second is refused, and the first one\'s live site is untouched', async (t) => {
  // Site A is live, with version addresses off: nothing of it is public but
  // the live site.
  const made = await setUp(t, { settings: { previews: false } });
  const { publisher: siteA, fake, settings, work, attachDomain } = made;
  await siteA.publish(SAMPLE_SITE);
  attachDomain();
  await siteA.makeLive(1);
  const home = await readFile(join(SAMPLE_SITE, 'index.html'));
  const before = pictureOf(fake, settings.workerName);
  assert.equal(before.previewsEnabled, false);

  // Site B: another site, with a record of its own, whose settings name the
  // same Worker and ask for version addresses.
  const logs = [];
  const siteB = made.connect({ settings: await sampleSettings({ site: 'another-site', workerName: settings.workerName }), logs });
  const theirs = await siteCopy(work, 'site-b', { 'index.html': 'THIS IS SITE B\n' });
  const mark = fake.calls.length;
  await assert.rejects(siteB.publish(theirs), TAKEN);
  await assert.rejects(siteB.publish(theirs), /If it belongs to something else, give this site another "workerName"\. If it is meant for this site, say so in the settings with "adoptWorker": true\./);
  // "live" and "back" get no further than "publish" did.
  await assert.rejects(siteB.makeLive(1), TAKEN);
  await assert.rejects(siteB.takeBack(), /no live version to take back/);
  await assert.rejects(siteB.status(), /names no Worker yet/);

  // All that site B sent were three looks at the Worker.
  assert.deepEqual(callLines(fake, mark), Array(3).fill(`GET /workers/${settings.workerName} 200`));
  // Site A is as it was: its addresses, its versions, what is live, and what
  // its visitors get.
  assert.deepEqual(pictureOf(fake, settings.workerName), before);
  assert.ok((await bodyOf(await fake.siteFetch(`${DOMAIN}/`))).equals(home));
  assert.equal((await siteA.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.equal((await siteA.status()).inStep, true);
  assert.equal(logs.some((line) => /was there already|Created/.test(line)), false);
});

test('a record folder that was lost does not get its Worker back without a word', async (t) => {
  const made = await setUp(t);
  const { publisher, fake, settings, stateDir, work, attachDomain } = made;
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  const before = pictureOf(fake, settings.workerName);

  await rm(stateDir, { recursive: true });
  await assert.rejects(made.connect().publish(await siteCopy(work, 'second', { 'index.html': 'second\n' })), TAKEN);
  assert.deepEqual(pictureOf(fake, settings.workerName), before);

  // The same through the command line, with its one plain line.
  const err = [];
  const code = await run(['publish', SAMPLE_SITE, '--settings', SAMPLE_SETTINGS, '--state', join(work, 'fresh'), '--api-base', fake.apiBase], {
    env: made.env,
    fetch: localOnlyFetch,
    out: () => {},
    err: (text) => err.push(text),
  });
  assert.equal(code, 1);
  assert.equal(err.length, 1);
  assert.match(err[0], TAKEN);
  assert.deepEqual(pictureOf(fake, settings.workerName), before);
});

test('adopting on purpose still works: the settings say so, and the Worker becomes the site\'s own', async (t) => {
  // A Worker that a person made beforehand, as a key limited to one Worker
  // needs. Its version addresses are off.
  const made = await setUp(t, { settings: { adoptWorker: true } });
  const { publisher, fake, settings, logs, work, stateDir, attachDomain } = made;
  assert.equal(settings.adoptWorker, true);
  fake.addWorker(settings.workerName, { previewsEnabled: false, subdomainEnabled: false });

  const one = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake).slice(0, 3), [
    `GET /workers/${settings.workerName} 200`,
    `POST /scripts/${settings.workerName}/subdomain 200`,
    `POST /scripts/${settings.workerName}/assets-upload-session 200`,
  ]);
  assert.equal(callLines(fake).some((line) => line.startsWith('POST /workers ')), false, 'no Worker was created');
  const state = fake.inspect(settings.workerName);
  assert.equal(state.previewsEnabled, true, 'the address the settings ask for is switched on');
  assert.equal(state.subdomainEnabled, false, 'the workers.dev switch is sent back as it was found');
  assert.equal(state.deployments.length, 0, 'adopting makes nothing live');
  assert.match(one.previewUrl, /^https:\/\//);
  assert.ok(logs.includes(`Took up the Worker "${settings.workerName}", which was there already, as the settings say ("adoptWorker": true)`));

  const saved = JSON.parse(await readFile(join(stateDir, settings.site, 'record.json'), 'utf8')).worker;
  assert.deepEqual([saved.name, saved.accountId, saved.created, saved.adopted], [settings.workerName, settings.accountId, false, true]);

  // From here it is the site's own Worker: it goes live and comes back, and
  // the settings need not say "adopt" again.
  attachDomain();
  await publisher.makeLive(1);
  const plain = made.connect({ settings: await sampleSettings() });
  await plain.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  await plain.makeLive(2);
  assert.equal((await plain.takeBack()).version, 1);
  assert.equal((await plain.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
});

test('adopting never switches an address off, and takes no missing answer for "off"', async (t) => {
  // The Worker's own address is on, and the settings do not ask for it.
  const made = await setUp(t, { settings: { adoptWorker: true, workersDev: false, previews: false } });
  const { publisher, fake, settings } = made;
  fake.addWorker(settings.workerName, { previewsEnabled: true, subdomainEnabled: true });
  await publisher.publish(SAMPLE_SITE);
  assert.equal(callLines(fake).some((line) => line.includes('/subdomain')), false);
  assert.deepEqual([fake.inspect(settings.workerName).subdomainEnabled, fake.inspect(settings.workerName).previewsEnabled], [true, true]);
});

test('an answer that does not say how the addresses stand stops the run: nothing is guessed', async (t) => {
  const made = await setUp(t, { settings: { adoptWorker: true } });
  const { publisher, fake, settings } = made;
  // Both addresses are on, and Cloudflare's answer leaves the switches out.
  fake.addWorker(settings.workerName, { previewsEnabled: true, subdomainEnabled: true, hideSwitches: true });
  await assert.rejects(publisher.publish(SAMPLE_SITE), /does not say whether its two addresses are on or off, so the publisher changed nothing/);
  assert.deepEqual(callLines(fake), [`GET /workers/${settings.workerName} 200`]);
  assert.deepEqual([fake.inspect(settings.workerName).subdomainEnabled, fake.inspect(settings.workerName).previewsEnabled], [true, true]);

  // With no address asked for there is nothing to switch, and the run goes on.
  const quiet = made.connect({ settings: await sampleSettings({ adoptWorker: true, previews: false }) });
  assert.equal((await quiet.publish(SAMPLE_SITE)).version, 1);
  assert.equal(callLines(fake).some((line) => line.includes('/subdomain')), false);
});

test('told to adopt a Worker that is not there, the publisher creates nothing', async (t) => {
  const { publisher, fake, settings } = await setUp(t, { settings: { adoptWorker: true } });
  await assert.rejects(publisher.publish(SAMPLE_SITE), /The settings say to adopt a Worker named "site-sample-site" \("adoptWorker": true\), and this Cloudflare account has none of that name\. Nothing was created\./);
  assert.equal(fake.hasWorker(settings.workerName), false);
  assert.deepEqual(callLines(fake), [`GET /workers/${settings.workerName} 404`]);
});

test('a site\'s own second publish still works: one look at its own Worker, then the build', async (t) => {
  const { publisher, fake, settings, stateDir, work, logs } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake).slice(0, 2), [`GET /workers/${settings.workerName} 404`, 'POST /workers 200']);
  assert.ok(logs.includes(`Created the Worker "${settings.workerName}", with nothing live`));
  const saved = JSON.parse(await readFile(join(stateDir, settings.site, 'record.json'), 'utf8')).worker;
  assert.deepEqual([saved.name, saved.accountId, saved.created, saved.adopted], [settings.workerName, settings.accountId, true, false]);
  assert.equal(saved.id, fake.inspect(settings.workerName).id, 'the record holds the id Cloudflare gave the Worker');

  const before = fake.calls.length;
  const two = await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.equal(two.version, 2);
  // No "adoptWorker" is needed for a site's own Worker, nothing is created,
  // and no address is touched.
  assert.deepEqual(callLines(fake, before).slice(0, 2), [`GET /workers/${settings.workerName} 200`, `POST /scripts/${settings.workerName}/assets-upload-session 200`]);
  assert.equal(callLines(fake, before).some((line) => line.startsWith('POST /workers ') || line.includes('/subdomain')), false);
  assert.equal((await publisher.makeLive(2)).live, true);
  assert.equal((await publisher.takeBack({ to: 1 })).version, 1);
});

test('a record is held to its Worker and its account: other settings are refused before any call', async (t) => {
  const made = await setUp(t);
  const { publisher, fake, settings, work, attachDomain } = made;
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  // Another Worker of the owner's, live with something else.
  fake.addWorker('the-owners-other-worker', { previewsEnabled: false });
  const before = pictureOf(fake, 'the-owners-other-worker');
  const mark = fake.calls.length;
  const second = await siteCopy(work, 'second', { 'index.html': 'second\n' });

  const renamed = made.connect({ settings: await sampleSettings({ workerName: 'the-owners-other-worker', adoptWorker: true }) });
  const moved = made.connect({ settings: await sampleSettings({ accountId: 'f'.repeat(32) }) });
  for (const [other, words] of [
    [renamed, /belongs to the Worker "site-sample-site" on account 0{32}, and the settings now name the Worker "the-owners-other-worker"/],
    [moved, /and the settings now name the Worker "site-sample-site" on account f{32}/],
  ]) {
    await assert.rejects(other.publish(second), words);
    await assert.rejects(other.publish(SAMPLE_SITE), words, 'even a build that is already up');
    await assert.rejects(other.makeLive(1), words);
    await assert.rejects(other.takeBack(), words);
    await assert.rejects(other.takeBack({ to: 1 }), words);
    await assert.rejects(other.status(), words);
    await assert.rejects(other.publish(second), /The publisher does not move a record to another Worker, so nothing was sent\./);
  }
  assert.equal(fake.calls.length, mark, 'not one call was made');
  assert.deepEqual(pictureOf(fake, 'the-owners-other-worker'), before);
  assert.equal((await publisher.listVersions()).length, 1, 'and nothing was saved');

  // The dry run stops at the same place, with one plain line.
  await copyFile(join(SAMPLE_DIR, 'lead-form.js'), join(work, 'lead-form.js'));
  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  await writeFile(join(work, 'renamed.json'), JSON.stringify({ ...raw, workerName: 'the-owners-other-worker' }));
  const err = [];
  const code = await run(['dry-run', second, '--settings', join(work, 'renamed.json'), '--state', made.stateDir], {
    env: {},
    out: () => {},
    err: (text) => err.push(text),
  });
  assert.equal(code, 1);
  assert.equal(err.length, 1);
  assert.match(err[0], /The publisher does not move a record to another Worker/);
});

test('a Worker that was deleted and made again under the same name is another Worker: it is left alone', async (t) => {
  const made = await setUp(t);
  const { publisher, fake, settings, work, attachDomain } = made;
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  await publisher.makeLive(2);
  const third = await siteCopy(work, 'third', { 'index.html': 'third\n' });
  const everyCommand = async (words) => {
    const mark = fake.calls.length;
    await assert.rejects(publisher.publish(third), words);
    await assert.rejects(publisher.makeLive(1), words);
    await assert.rejects(publisher.takeBack(), words);
    await assert.rejects(publisher.takeBack({ to: 1 }), words);
    await assert.rejects(publisher.status(), words);
    assert.deepEqual([...new Set(callLines(fake, mark))].map((line) => line.replace(/ \d+$/, '')), [`GET /workers/${settings.workerName}`], 'each command only looked');
  };

  // A person deleted the site's Worker in the dashboard.
  fake.removeWorker(settings.workerName);
  await everyCommand(/is no longer on the Cloudflare account\. The publisher creates a Worker only for a site with no record of one, so nothing was sent\./);
  assert.equal(fake.hasWorker(settings.workerName), false, 'and it is not made again');

  // And somebody made another of the same name, for something else. Without
  // the look, "back" would find its old version gone, send this site's copy
  // up to the stranger's Worker, and make it live there.
  fake.addWorker(settings.workerName, { previewsEnabled: false });
  await everyCommand(/it is not the one this site's record names: its id differs, so it was made anew since\. The publisher left it alone, and nothing was changed\./);
  const now = fake.inspect(settings.workerName);
  assert.deepEqual([now.subdomainEnabled, now.previewsEnabled, now.versions.length, now.deployments.length], [false, false, 0, 0]);
  // Not even "adoptWorker" moves a record that has a Worker to another one.
  await assert.rejects(made.connect({ settings: await sampleSettings({ adoptWorker: true }) }).makeLive(1), /its id differs/);
  assert.equal(fake.inspect(settings.workerName).deployments.length, 0);
});
