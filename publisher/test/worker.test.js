// The Worker around the files: how it is created, what is public and what is
// not, and when the lead-form script runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, siteCopy, callLines, bodyOf, localOnlyFetch, SAMPLE_SITE, SAMPLE_SETTINGS, DOMAIN } from './helpers.js';
import { connectPublisher, checkSettings } from '../src/index.js';

test('a new Worker is created with nothing live, its workers.dev address off and version addresses on', async (t) => {
  const { publisher, fake, settings, logs } = await setUp(t);
  const one = await publisher.publish(SAMPLE_SITE);
  const state = fake.inspect(settings.workerName);
  // The fake's own default for both switches is "on", so "off" here is the
  // publisher having said so.
  assert.equal(state.subdomainEnabled, false);
  assert.equal(state.previewsEnabled, true);
  assert.equal(state.deployments.length, 0);
  assert.ok(logs.includes(`Created the Worker "${settings.workerName}", with nothing live`));

  await publisher.makeLive(1);
  const workersDev = `https://${settings.workerName}.${fake.subdomain}.workers.dev/`;
  assert.equal((await fake.siteFetch(workersDev)).status, 404, 'the site is not served at the workers.dev address');
  // The version's own address is read from Cloudflare's answer, never built.
  assert.ok(one.previewUrl.endsWith(`-${settings.workerName}.${fake.subdomain}.workers.dev`));
  assert.equal((await fake.siteFetch(`${one.previewUrl}/`)).status, 200);
});

test('a Worker that was there already is left as it is, except that version addresses are switched on', async (t) => {
  const { publisher, fake, settings, logs, work } = await setUp(t);
  fake.addWorker(settings.workerName, { previewsEnabled: false, subdomainEnabled: false });
  const one = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake).slice(0, 2), [`GET /workers/${settings.workerName} 200`, `POST /scripts/${settings.workerName}/subdomain 200`]);
  const state = fake.inspect(settings.workerName);
  assert.equal(state.previewsEnabled, true);
  assert.equal(state.subdomainEnabled, false, 'the workers.dev switch is sent back as it was found');
  assert.match(one.previewUrl, /^https:\/\//);
  assert.ok(logs.includes(`The Worker "${settings.workerName}" was there already`));
  // The second publish does not look the Worker up again.
  const before = fake.calls.length;
  await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.equal(callLines(fake, before)[0], `POST /scripts/${settings.workerName}/assets-upload-session 200`);
});

test('with previews switched off in the settings there is no address to hand out, and the publisher says why', async (t) => {
  const { publisher, fake, settings } = await setUp(t, { settings: { previews: false } });
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(fake.inspect(settings.workerName).previewsEnabled, false);
  assert.equal(one.previewUrl, null);
  await assert.rejects(publisher.previewUrl(1), /Cloudflare gave no address for version 1/);
});

test('the lead-form script runs for the named paths and for nothing that is a file', async (t) => {
  const { publisher, fake, settings, attachDomain } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  const [version] = fake.inspect(settings.workerName).versions;
  assert.deepEqual(version.config.run_worker_first, ['/api/forms/*']);

  // Every file of the site, fetched: the script has not run once.
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.deepEqual(version.scriptRuns, []);

  // The form addresses are answered by the script, on the site's own domain.
  const status = await fake.siteFetch(`${DOMAIN}/api/forms/status`);
  assert.deepEqual(await status.json(), { known: false });
  const sent = await fake.siteFetch(`${DOMAIN}/api/forms/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'A Visitor', email: 'visitor@example.com' }),
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), { ok: true, standIn: true });
  assert.match(sent.headers.get('set-cookie'), /^lead=1; Path=\/; .*Secure; HttpOnly; SameSite=Lax$/);
  const known = await fake.siteFetch(`${DOMAIN}/api/forms/status`, { headers: { cookie: 'lead=1' } });
  assert.deepEqual(await known.json(), { known: true });
  const bad = await fake.siteFetch(`${DOMAIN}/api/forms/submit`, { method: 'POST', body: JSON.stringify({ name: '', email: 'x' }) });
  assert.equal(bad.status, 422);
  assert.equal((await fake.siteFetch(`${DOMAIN}/api/forms/nothing-here`)).status, 404);
  assert.deepEqual(version.scriptRuns, ['/api/forms/status', '/api/forms/submit', '/api/forms/status', '/api/forms/submit', '/api/forms/nothing-here']);

  // An address that is neither a file nor a form path gets the site's own
  // not-found page, with a 404.
  const missing = await fake.siteFetch(`${DOMAIN}/no-such-page`);
  assert.equal(missing.status, 404);
  assert.ok((await bodyOf(missing)).equals(await readFile(join(SAMPLE_SITE, '404.html'))));
});

test('a site with no handler gets the built-in script, which only hands requests to the files', async (t) => {
  const { publisher, fake, settings, attachDomain } = await setUp(t, { settings: { handler: undefined, handlerPaths: undefined } });
  assert.equal(settings.worker.builtIn, true);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);
  const [version] = fake.inspect(settings.workerName).versions;
  assert.equal(version.config.run_worker_first, undefined);
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true);
  assert.deepEqual(version.scriptRuns, []);
  const missing = await fake.siteFetch(`${DOMAIN}/api/forms/submit`, { method: 'POST', body: '{}' });
  assert.equal(missing.status, 404);
  assert.ok((await bodyOf(missing)).equals(await readFile(join(SAMPLE_SITE, '404.html'))));
});

test('a change of script or of its paths alone is a new version, and going back brings the old script back', async (t) => {
  const { publisher, fake, settings, stateDir, key, work, attachDomain } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1);

  // The same files, with another script: a second publisher on the same record.
  await writeFile(join(work, 'other.js'), 'export default { async fetch() { return new Response("other script"); } };\n');
  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  const changed = await checkSettings({ ...raw, handler: './other.js', handlerPaths: ['/api/forms/*', '/hello'] }, { baseDir: work, env: {} });
  const second = connectPublisher({ settings: changed, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch });
  const two = await second.publish(SAMPLE_SITE);
  assert.equal(two.version, 2);
  assert.equal(two.filesSent, 0);
  await second.makeLive(2);
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/hello`)).text(), 'other script');

  // Back to version 1: its own script and its own paths, from the record.
  await second.takeBack();
  assert.equal((await fake.siteFetch(`${DOMAIN}/hello`)).status, 404);
  assert.deepEqual(await (await fake.siteFetch(`${DOMAIN}/api/forms/status`)).json(), { known: false });
  assert.equal(fake.inspect(settings.workerName).liveVersionId, (await publisher.listVersions())[0].cloudflareVersionId);
});

test('a trial site can ask for the workers.dev address: it answers there once live, and not before', async (t) => {
  const { publisher, fake, settings } = await setUp(t, { settings: { workersDev: true } });
  await publisher.publish(SAMPLE_SITE);
  assert.equal(fake.inspect(settings.workerName).subdomainEnabled, true);
  const address = `https://${settings.workerName}.${fake.subdomain}.workers.dev`;
  assert.equal((await fake.siteFetch(`${address}/`)).status, 404, 'a publish alone puts nothing there');
  const live = await publisher.makeLive(1);
  assert.equal(live.workersDevUrl, address, 'the address is the one Cloudflare gave for the Worker');
  assert.equal((await publisher.verify(1, { baseUrl: address, fetch: fake.siteFetch })).ok, true);
});

test('an address asked for later is switched on at the next publish, and nothing is ever switched off', async (t) => {
  const { publisher, fake, settings, stateDir, key, work } = await setUp(t);
  await publisher.publish(SAMPLE_SITE);
  await publisher.makeLive(1);
  assert.equal(fake.inspect(settings.workerName).subdomainEnabled, false);

  const raw = JSON.parse(await readFile(SAMPLE_SETTINGS, 'utf8'));
  const withAddress = await checkSettings({ ...raw, workersDev: true }, { baseDir: join(SAMPLE_SITE, '..'), env: {} });
  const second = connectPublisher({ settings: withAddress, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch });
  const before = fake.calls.length;
  await second.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.deepEqual(callLines(fake, before).slice(0, 2), [`GET /workers/${settings.workerName} 200`, `POST /scripts/${settings.workerName}/subdomain 200`]);
  assert.deepEqual([fake.inspect(settings.workerName).subdomainEnabled, fake.inspect(settings.workerName).previewsEnabled], [true, true]);
  assert.equal((await second.makeLive(2)).workersDevUrl, `https://${settings.workerName}.${fake.subdomain}.workers.dev`);

  // The first settings again (no workers.dev asked): the publisher looks, and
  // leaves the switch as it finds it.
  const mark = fake.calls.length;
  await publisher.publish(await siteCopy(work, 'third', { 'index.html': 'third\n' }));
  assert.equal(callLines(fake, mark)[0], `GET /workers/${settings.workerName} 200`);
  assert.equal(callLines(fake, mark).some((line) => line.includes('/subdomain')), false);
  assert.equal(fake.inspect(settings.workerName).subdomainEnabled, true);
});
