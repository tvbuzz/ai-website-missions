// The link between a published site and the lead store: what an upload names,
// how the store's token travels from one version to the next without ever
// passing through the publisher, and what happens while there is no token.
//
// The lead store here is a stand-in that knows each site by its token, as the
// real one does. The real form function and the real store are tried with the
// publisher in test/published-lead.test.js, at the top of the repository.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setUp, siteCopy, filesUnder, callLines, localOnlyFetch, madeUpKey, noWait, SAMPLE_DIR, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { checkSettings, connectPublisher, createCloudflareClient, CloudflareError, planPublish, formatPlan, readBuild, buildDigest } from '../src/index.js';
import { sendBuild, shapeOf, versionBody } from '../src/upload.js';
import { run } from '../src/cli.js';
import {
  LEAD_STORE_BINDING,
  LEAD_STORE_TOKEN_BINDING,
  INHERIT_REFUSED,
  leadStoreBindings,
  noTokenToCarry,
} from '../src/lead-store-link.js';

const STORE = 'lead-store';
const WITH_STORE = join(SAMPLE_DIR, 'with-lead-store.settings.json');
const NAME = 'site-sample-site';
const ASSETS = { type: 'assets', name: 'ASSETS' };
const LINK = { type: 'service', name: 'LEAD_STORE', service: STORE };
const CARRY = { type: 'inherit', name: 'LEAD_STORE_TOKEN', version_id: 'latest' };

// A made-up token of the store's, new on every run. It opens nothing anywhere.
const madeUpToken = () => `made-up-store-token-${randomBytes(18).toString('base64url')}`;

// A stand-in for the lead store. Like the real one it reads the site from the
// token alone, and keeps nothing for a token it does not know.
function standInStore() {
  const sites = new Map();
  const kept = [];
  const refused = [];
  return {
    issue(site) {
      const token = madeUpToken();
      sites.set(token, site);
      return token;
    },
    handler: async (request) => {
      const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
      const site = sites.get(token);
      if (!site) {
        refused.push(new URL(request.url).pathname);
        return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      }
      kept.push({ site, lead: await request.json() });
      return Response.json({ ok: true }, { status: 201 });
    },
    of: (site) => kept.filter((entry) => entry.site === site).map((entry) => entry.lead),
    all: () => kept,
    refused,
  };
}

async function storeSettings(overrides = {}) {
  const raw = { ...JSON.parse(await readFile(WITH_STORE, 'utf8')), ...overrides };
  for (const name of Object.keys(raw)) if (raw[name] === undefined) delete raw[name];
  return checkSettings(raw, { baseDir: SAMPLE_DIR, env: {} });
}

// A fake Cloudflare that has a lead store on the account, and a publisher for
// the sample site whose settings name it. Everything that passes between the
// publisher and Cloudflare is kept in `wire`, both ways.
async function setUpWithStore(t, { storeThere = true, settings: overrides = {} } = {}) {
  const made = await setUp(t);
  const store = standInStore();
  if (storeThere) made.fake.addWorker(STORE, { handler: store.handler });
  const settings = await storeSettings(overrides);
  const wire = [];
  const watched = (inner = localOnlyFetch) => async (input, init = {}) => {
    wire.push(String(input), JSON.stringify(init.headers ?? {}), init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'));
    const response = await inner(input, init);
    wire.push(await response.clone().text());
    return response;
  };
  const connect = (other = {}) => made.connect({ settings, ...other, fetch: watched(other.fetch) });
  const publisher = connect();
  const submit = (base = DOMAIN, lead = { name: 'A Visitor', email: 'visitor@example.com' }) =>
    made.fake.siteFetch(`${base}/api/forms/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lead) });
  const bindingsOf = () => made.fake.inspect(NAME).versions.map((version) => version.bindings);
  return { ...made, settings, publisher, connect, store, wire, submit, bindingsOf };
}

const SESSION = `POST /scripts/${NAME}/assets-upload-session 200`;
const VERSION = (status) => `POST /workers/${NAME}/versions ${status}`;
const WORKER = `GET /workers/${NAME} 200`;
const LOOK_AT_STORE = `GET /workers/${STORE} 200`;

test('the upload names the link to the lead store beside the files, and asks for the token to be carried over, never sends it', async () => {
  const settings = await storeSettings();
  const body = (carryToken) =>
    versionBody({ shape: shapeOf(settings), special: {}, workerSource: settings.worker.source, completionToken: 'completion', message: 'm', tag: 'build-1', carryToken });
  // This is the test that fails when the link is missing from the upload.
  assert.deepEqual(body(true).bindings, [ASSETS, LINK, CARRY]);
  assert.deepEqual(body(false).bindings, [ASSETS, LINK]);
  // The names are the ones the form function reads from its env.
  assert.equal(LEAD_STORE_BINDING, 'LEAD_STORE');
  assert.equal(LEAD_STORE_TOKEN_BINDING, 'LEAD_STORE_TOKEN');
  // No kind of binding that holds a value: the publisher has no token to put in one.
  for (const carry of [true, false]) {
    assert.deepEqual(body(carry).bindings.map((binding) => Object.keys(binding).sort().join(',')), ['name,type', 'name,service,type', 'name,type,version_id'].slice(0, carry ? 3 : 2));
    assert.equal(/secret|plain_text|"text"/.test(JSON.stringify(body(carry))), false);
  }
  assert.deepEqual(leadStoreBindings(null, { carryToken: true }), []);
  assert.deepEqual(leadStoreBindings(undefined, { carryToken: true }), []);
});

test('a first publish has no token to carry: the version goes up with the link alone, says so, and its form keeps nothing', async (t) => {
  const { publisher, fake, logs, store, submit, bindingsOf, stateDir } = await setUpWithStore(t);
  const one = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake), [
    LOOK_AT_STORE,
    `GET /workers/${NAME} 404`,
    'POST /workers 200',
    SESSION,
    'POST /assets/upload 200',
    'POST /assets/upload 200',
    'POST /assets/upload 201',
    // Asked for with the token carried over: refused, there is none.
    VERSION(400),
    // The file list once more, which gives a token of its own, and the
    // version with the link alone.
    SESSION,
    VERSION(200),
  ]);
  assert.equal(one.filesSent, 11);
  assert.deepEqual(one.leadStore, { service: STORE, token: 'not set' });
  assert.deepEqual(bindingsOf(), [[ASSETS, LINK]]);
  assert.ok(logs.some((line) => line.startsWith(`Version 1 went up without a token for the lead store "${STORE}"`) && line.includes('Then run "live 1"')), logs.join('\n'));

  // The record says how the copy stands to the token, and nothing else of it.
  const record = JSON.parse(await readFile(join(stateDir, (await filesUnder(stateDir)).find((path) => path.endsWith('record.json'))), 'utf8'));
  assert.deepEqual(record.versions[0].shape.leadStore, { service: STORE });
  assert.equal(record.versions[0].cloudflare[0].leadStoreToken, 'not set');

  // Seen at its own address before it is live: the page is there, and the
  // form tells the visitor to write. The store was not asked.
  assert.equal((await fake.siteFetch(`${one.previewUrl}/`)).status, 200);
  const answer = await submit(one.previewUrl);
  assert.equal(answer.status, 503);
  assert.match((await answer.json()).message, /Please write to us directly/);
  assert.deepEqual(store.all(), []);
  assert.deepEqual(store.refused, []);
  // The lead store's own Worker was looked at, and never changed.
  assert.deepEqual(fake.inspect(STORE).versions, []);
  assert.equal(fake.calls.filter((call) => call.path.includes(`/${STORE}`)).every((call) => call.method === 'GET'), true);
});

test('"live" stops at a version whose form could keep nothing, and goes on only when it is told to in so many words', async (t) => {
  const { publisher, fake, logs, store, submit, attachDomain } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  const from = fake.calls.length;
  await assert.rejects(
    publisher.makeLive(1),
    new RegExp(
      `^Error: Version 1 was not made live: its form could keep no enquiry\\. The Worker "${NAME}" has no token for the lead store "${STORE}", so Cloudflare had none to carry into the version\\. ` +
        `Set it at Cloudflare as the secret LEAD_STORE_TOKEN of the Worker "${NAME}"; the readme says how\\. The publisher never takes the token itself\\. Then run this again\\.`,
    ),
  );
  // It asked Cloudflare once more whether there is a token by now, with the
  // Worker looked at before and after, and sent no switch.
  assert.deepEqual(callLines(fake, from), [WORKER, `GET /workers/${NAME}/versions/${fake.inspect(NAME).versions[0].id} 200`, WORKER, SESSION, VERSION(400), WORKER]);
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  assert.equal(fake.inspect(NAME).versions.length, 1, 'the question made no version');
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 404, 'nothing is live');
  assert.equal((await publisher.listVersions())[0].live, false);

  // Told to go on: the site goes live, the log says what that means, and the
  // form tells each visitor to write. Nothing is kept, and nothing is lost
  // unseen.
  const live = await publisher.makeLive(1, { withoutToken: true });
  assert.equal(live.live, true);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'not set' });
  assert.ok(logs.includes(`Version 1 goes live without a token for the lead store "${STORE}": its form tells each visitor to write to you directly, and keeps nothing. Set it at Cloudflare as the secret LEAD_STORE_TOKEN of the Worker "${NAME}"; the readme says how. The publisher never takes the token itself.`));
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 200);
  assert.equal((await submit()).status, 503);
  assert.deepEqual(store.all(), []);
});

test('once the token is set at Cloudflare, "live" sends the same copy again: it carries the token, and an enquiry is kept for that site alone', async (t) => {
  const { publisher, connect, fake, store, submit, attachDomain, bindingsOf, work, logs } = await setUpWithStore(t);
  // A second site on the same account and the same store, with its own
  // Worker, its own record and its own token.
  const otherSettings = await storeSettings({ site: 'second-site', workerName: 'site-second-site' });
  const other = connect({ settings: otherSettings, stateDir: join(work, 'state-second') });
  const OTHER_DOMAIN = 'https://www.example.org';

  await publisher.publish(SAMPLE_SITE);
  await other.publish(SAMPLE_SITE);
  attachDomain();
  fake.attachDomain(new URL(OTHER_DOMAIN).host, otherSettings.workerName);

  // What a person does at Cloudflare, with Cloudflare's own tool. The
  // publisher is not part of it, and never sees the token.
  const token = store.issue('sample-site');
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', token);
  assert.equal(fake.inspect(NAME).deployments.length, 0, 'setting the secret made nothing live');

  const from = fake.calls.length;
  const live = await publisher.makeLive(1);
  assert.deepEqual(callLines(fake, from), [
    WORKER,
    `GET /workers/${NAME}/versions/${fake.inspect(NAME).versions[0].id} 200`,
    // The copy goes up again, with the Worker looked at before and after.
    WORKER,
    SESSION,
    VERSION(200),
    WORKER,
    `POST /scripts/${NAME}/deployments 200`,
  ]);
  assert.equal(live.reuploaded, true);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.ok(logs.includes('The Worker has a token for the lead store now: version 1 went up once more and carries it'));
  // What is live is the publisher's own upload, with the link, and with the
  // token that Cloudflare carried into it.
  const liveVersion = fake.inspect(NAME).versions.find((version) => version.id === fake.inspect(NAME).liveVersionId);
  assert.equal(liveVersion.id, live.cloudflareVersionId);
  assert.deepEqual(liveVersion.bindings, [ASSETS, LINK, { type: 'secret_text', name: 'LEAD_STORE_TOKEN', text: token }]);
  assert.equal((await publisher.status()).inStep, true);
  assert.equal((await publisher.verify(1, { baseUrl: DOMAIN, fetch: fake.siteFetch })).ok, true, 'the same bytes as before');

  // An enquiry from the live site is kept, under this site.
  const kept = await submit(DOMAIN, { name: 'Mira Oduya', email: 'mira@visitor.example' });
  assert.equal(kept.status, 200);
  assert.deepEqual(await kept.json(), { ok: true });
  assert.deepEqual(store.of('sample-site'), [{ name: 'Mira Oduya', email: 'mira@visitor.example', page: '/api/forms/submit' }]);

  // The second site has no token yet. The first site's token is not its own:
  // its form keeps nothing, and "live" stops.
  await assert.rejects(other.makeLive(1), /Version 1 was not made live: its form could keep no enquiry/);
  await other.makeLive(1, { withoutToken: true });
  assert.equal((await submit(OTHER_DOMAIN)).status, 503);
  assert.equal(store.all().length, 1);
  // With its own token, set the same way, its enquiries are its own.
  fake.setSecret(otherSettings.workerName, 'LEAD_STORE_TOKEN', store.issue('second-site'));
  const again = await other.makeLive(1);
  assert.equal(again.reuploaded, true);
  assert.equal((await submit(OTHER_DOMAIN, { name: 'Tomas Reyes', email: 'tomas@visitor.example' })).status, 200);
  assert.deepEqual(store.of('second-site').map((lead) => lead.name), ['Tomas Reyes']);
  assert.deepEqual(store.of('sample-site').map((lead) => lead.name), ['Mira Oduya']);

  // The next version of the first site carries the token at the first try.
  const next = fake.calls.length;
  const two = await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.deepEqual(callLines(fake, next), [LOOK_AT_STORE, WORKER, SESSION, 'POST /assets/upload 201', VERSION(200)]);
  assert.deepEqual(two.leadStore, { service: STORE, token: 'carried' });
  assert.equal((await publisher.makeLive(2)).reuploaded, false);
  assert.equal((await submit(DOMAIN, { name: 'Ilse van Dam', email: 'ilse@visitor.example' })).status, 200);
  // And the way back: version 1 as it was sent the second time, in one call.
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.reuploaded, false);
  assert.equal((await submit(DOMAIN, { name: 'Jonas Weber', email: 'jonas@visitor.example' })).status, 200);
  assert.deepEqual(store.of('sample-site').map((lead) => lead.name), ['Mira Oduya', 'Ilse van Dam', 'Jonas Weber']);
  assert.deepEqual(store.refused, []);
  // Every version the publisher made of the first site names the link.
  for (const bindings of bindingsOf()) assert.deepEqual(bindings.slice(0, 2), [ASSETS, LINK]);
  // The lead store's Worker was never changed.
  assert.deepEqual(fake.inspect(STORE).versions, []);
});

test('the token is in no call, no answer, no file of the record, no log line and no returned value', async (t) => {
  const { publisher, fake, store, submit, attachDomain, wire, logs, stateDir, work, key } = await setUpWithStore(t);
  const returned = [];
  returned.push(await publisher.publish(SAMPLE_SITE, { message: 'one' }));
  attachDomain();
  const token = store.issue('sample-site');
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', token);
  returned.push(await publisher.publish(SAMPLE_SITE));
  returned.push(await publisher.makeLive(1));
  returned.push(await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' })));
  returned.push(await publisher.makeLive(2));
  // Cloudflare lost its copy of version 1: it goes up again from our own.
  for (const upload of fake.inspect(NAME).versions.filter((version) => version.annotations['workers/tag'] === 'build-1')) fake.forgetVersion(NAME, upload.id);
  returned.push(await publisher.takeBack());
  returned.push(await publisher.status(), await publisher.listVersions(), await publisher.history());
  assert.equal((await submit()).status, 200, 'the token did reach the form, by Cloudflare\'s hand');
  assert.equal(store.all().length, 1);

  const needle = Buffer.from(token);
  const files = await filesUnder(stateDir);
  assert.ok(files.length >= 5);
  for (const path of files) assert.equal((await readFile(join(stateDir, path))).includes(needle), false, `the token is not in ${path}`);
  assert.ok(wire.length > 100);
  for (const text of wire) {
    assert.equal(text.includes(token), false, 'the token is in nothing that passed between the publisher and Cloudflare');
    // Nor did the publisher ever name a kind of binding that holds a value.
    assert.equal(/"type":\s*"(secret_text|plain_text|secret_key)"[^}]*"text"/.test(text), false);
  }
  assert.equal(JSON.stringify([logs, returned]).includes(token), false);
  assert.equal(JSON.stringify([logs, returned]).includes(key), false);
  // What they do say is how each copy stands to the token.
  assert.deepEqual(returned[7].map((version) => version.leadStore), [
    { service: STORE, token: 'carried' },
    { service: STORE, token: 'carried' },
  ]);
});

test('publishing the same build again asks whether there is a token now: with none nothing goes up, with one the same copy goes up once and carries it', async (t) => {
  const { publisher, fake, store, logs } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  let from = fake.calls.length;
  const still = await publisher.publish(SAMPLE_SITE);
  assert.equal(still.unchanged, true);
  assert.equal(still.sentAgain, undefined);
  assert.deepEqual(still.leadStore, { service: STORE, token: 'not set' });
  assert.deepEqual(callLines(fake, from), [WORKER, SESSION, VERSION(400)]);
  assert.equal(fake.inspect(NAME).versions.length, 1);
  assert.ok(logs.some((line) => line.startsWith('This build is the same as version 1, and the Worker still has no token for the lead store; nothing was sent.')));

  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', store.issue('sample-site'));
  from = fake.calls.length;
  const now = await publisher.publish(SAMPLE_SITE);
  assert.equal(now.version, 1);
  assert.equal(now.unchanged, true);
  assert.equal(now.sentAgain, true);
  assert.equal(now.filesSent, 0);
  assert.deepEqual(now.leadStore, { service: STORE, token: 'carried' });
  assert.deepEqual(callLines(fake, from), [WORKER, SESSION, VERSION(200)]);
  assert.equal((await publisher.listVersions()).length, 1, 'still one version of ours');

  // From here on the same build is the same build: nothing is asked.
  from = fake.calls.length;
  assert.equal((await publisher.publish(SAMPLE_SITE)).unchanged, true);
  assert.deepEqual(callLines(fake, from), []);
  // And "live" switches in one call, with nothing sent again.
  assert.equal((await publisher.makeLive(1)).reuploaded, false);
});

test('a token that was taken away again is noticed at the next version, and the way back is never held up by it', async (t) => {
  const { publisher, fake, store, submit, attachDomain, work, logs } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1, { withoutToken: true });
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', store.issue('sample-site'));
  const two = await publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' }));
  assert.equal(two.leadStore.token, 'carried');
  await publisher.makeLive(2);
  assert.equal((await submit()).status, 200);

  // Somebody takes the secret away at Cloudflare.
  fake.removeSecret(NAME, 'LEAD_STORE_TOKEN');
  const three = await publisher.publish(await siteCopy(work, 'third', { 'index.html': 'third\n' }));
  assert.equal(three.leadStore.token, 'not set');
  await assert.rejects(publisher.makeLive(3), /Version 3 was not made live: its form could keep no enquiry/);
  assert.equal((await publisher.listVersions()).find((version) => version.live).version, 2);
  assert.equal((await submit()).status, 200, 'the live version still has the token it went up with');

  // Back to version 1, which went up before there was a token: it is asked
  // for once more, there is none, and the switch is made all the same.
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.live, true);
  assert.deepEqual(back.leadStore, { service: STORE, token: 'not set' });
  assert.ok(logs.some((line) => line.startsWith(`Version 1 goes live without a token for the lead store "${STORE}"`)));
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 200);
  assert.equal((await submit()).status, 503);
  assert.equal((await publisher.status()).inStep, true);
});

test('a site with no lead store publishes as it did before: the same body, the same calls, the same digest', async (t) => {
  const { publisher, fake, settings, logs, stateDir, attachDomain } = await setUp(t);
  assert.equal(settings.leadStore, null);
  const one = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake), [
    `GET /workers/${NAME} 404`,
    'POST /workers 200',
    SESSION,
    'POST /assets/upload 200',
    'POST /assets/upload 200',
    'POST /assets/upload 201',
    VERSION(200),
  ]);
  assert.deepEqual(fake.inspect(NAME).versions[0].bindings, [ASSETS]);
  assert.equal('leadStore' in one, false);
  // The shape and the digest are what they were before the link existed, so a
  // record made then is read as before, and the same build is still the same.
  const { files, special } = await readBuild(SAMPLE_SITE);
  const before = { compatibilityDate: '2026-12-01', htmlHandling: 'auto-trailing-slash', notFoundHandling: '404-page', handlerPaths: ['/api/forms/*'] };
  assert.deepEqual(shapeOf(settings), before);
  assert.equal(one.digest, buildDigest({ files, special, workerSource: settings.worker.source, shape: before }));
  const record = JSON.parse(await readFile(join(stateDir, (await filesUnder(stateDir)).find((path) => path.endsWith('record.json'))), 'utf8'));
  assert.deepEqual(record.versions[0].shape, before);
  assert.equal('leadStoreToken' in record.versions[0].cloudflare[0], false);
  // Live in one call, with no word of a store or a token anywhere.
  attachDomain();
  let from = fake.calls.length;
  await publisher.makeLive(1);
  assert.deepEqual(callLines(fake, from), [WORKER, `GET /workers/${NAME}/versions/${one.cloudflareVersionId} 200`, `POST /scripts/${NAME}/deployments 200`]);
  assert.equal(/lead store|token/i.test(logs.join('\n')), false);
  from = fake.calls.length;
  assert.equal((await publisher.publish(SAMPLE_SITE)).unchanged, true);
  assert.deepEqual(callLines(fake, from), []);
});

test('a lead store that is not on the account stops the publish before anything is sent or created', async (t) => {
  const { publisher, fake } = await setUpWithStore(t, { storeThere: false });
  await assert.rejects(
    publisher.publish(SAMPLE_SITE),
    new RegExp(`^Error: The settings name the lead store "${STORE}", and this Cloudflare account has no Worker of that name\\. A site's form reaches the store by that name, so nothing was sent and nothing was created\\.`),
  );
  assert.deepEqual(callLines(fake), [`GET /workers/${STORE} 404`]);
  assert.equal(fake.hasWorker(NAME), false);
  assert.equal(fake.storedFileCount(), 0);
  // Once the store is there, the same build is taken up where it stopped.
  fake.addWorker(STORE);
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(one.version, 1);
  assert.equal(one.status, 'uploaded');
});

test('naming a lead store, or another one, makes a new version; the token is no part of what a version is', async (t) => {
  const { publisher, connect, fake, store } = await setUpWithStore(t);
  const plain = connect({ settings: await storeSettings({ leadStore: undefined, handler: './lead-form-to-store.js' }) });
  const without = await plain.publish(SAMPLE_SITE);
  assert.equal('leadStore' in without, false);
  // The same files and the same script, now with a store named.
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(one.version, 2);
  assert.notEqual(one.digest, without.digest);
  // Another store by name: a new version again.
  fake.addWorker('lead-store-two');
  const moved = await connect({ settings: await storeSettings({ leadStore: { service: 'lead-store-two' } }) }).publish(SAMPLE_SITE);
  assert.equal(moved.version, 3);
  assert.deepEqual(fake.inspect(NAME).versions.at(-1).bindings, [ASSETS, { type: 'service', name: 'LEAD_STORE', service: 'lead-store-two' }]);
  // The token coming or going changes no digest: the same build stays version 3.
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', store.issue('sample-site'));
  const same = await connect({ settings: await storeSettings({ leadStore: { service: 'lead-store-two' } }) }).publish(SAMPLE_SITE);
  assert.equal(same.version, 3);
  assert.equal(same.digest, moved.digest);
  assert.equal(same.sentAgain, true);
  // A version that goes up again later goes up as it was saved: version 2
  // still names the first store, whatever the settings say by then.
  for (const version of fake.inspect(NAME).versions.filter((entry) => entry.annotations['workers/tag'] === 'build-2')) fake.forgetVersion(NAME, version.id);
  await connect({ settings: await storeSettings({ leadStore: { service: 'lead-store-two' } }) }).makeLive(2);
  const live = fake.inspect(NAME).versions.find((version) => version.id === fake.inspect(NAME).liveVersionId);
  assert.deepEqual(live.bindings.slice(0, 2), [ASSETS, LINK]);
});

test('a copy that goes up again for the token goes to this site\'s own Worker or nowhere', async (t) => {
  // Somebody deletes the site's Worker and makes another of the same name
  // while "live" is asking for the token.
  const NOT_OURS = /it is not the one this site's record names: its id differs, so it was made anew since\. The publisher left it alone, and nothing was changed\./;
  const swapAt = (fake, method, path, { withSecret = null } = {}) => {
    let done = false;
    return async (input, init) => {
      if (!done && init.method === method && String(input).includes(path)) {
        done = true;
        fake.removeWorker(NAME);
        fake.addWorker(NAME, { previewsEnabled: false });
        if (withSecret) withSecret();
      }
      return localOnlyFetch(input, init);
    };
  };
  for (const [method, path] of [['POST', '/assets-upload-session'], ['POST', '/versions']]) {
    const made = await setUpWithStore(t);
    await made.publisher.publish(SAMPLE_SITE);
    made.fake.setSecret(NAME, 'LEAD_STORE_TOKEN', made.store.issue('sample-site'));
    await assert.rejects(made.connect({ fetch: swapAt(made.fake, method, path) }).makeLive(1), NOT_OURS, path);
    const stranger = made.fake.inspect(NAME);
    assert.deepEqual([stranger.versions.length, stranger.deployments.length], [0, 0], `${path}: the other Worker got nothing`);
    assert.equal((await made.publisher.listVersions())[0].leadStore.token, 'not set', 'the record counts no copy');
  }
});

test('only Cloudflare\'s own "nothing to inherit" counts as "no token"; any other refusal stops the upload', async () => {
  const refusal = (status, code) => new CloudflareError('refused', { status, codes: [code], step: 'create a version' });
  assert.equal(INHERIT_REFUSED, 10057);
  assert.equal(noTokenToCarry(refusal(400, 10057)), true);
  assert.equal(noTokenToCarry(refusal(422, 10057)), true);
  assert.equal(noTokenToCarry(refusal(400, 10021)), false);
  assert.equal(noTokenToCarry(refusal(403, 10000)), false);
  // Not on an answer that leaves open whether a version was made.
  assert.equal(noTokenToCarry(refusal(500, 10057)), false);
  assert.equal(noTokenToCarry(refusal(null, 10057)), false);
  assert.equal(noTokenToCarry(new Error('10057')), false);

  // The upload itself, over scripted answers: no server at all.
  const settings = await storeSettings();
  const { files, special } = await readBuild(SAMPLE_SITE);
  const ok = (result, status = 200) => ({ status, json: { success: true, errors: [], messages: [], result } });
  const refused = (status, code) => ({ status, json: { success: false, errors: [{ code, message: 'no' }], messages: [], result: null } });
  const send = async (answers, options = {}) => {
    const seen = [];
    const client = createCloudflareClient({
      accountId: '0'.repeat(32),
      transport: async (description) => {
        seen.push(description);
        const next = answers.shift();
        if (!next) throw new Error(`No scripted answer for "${description.step}"`);
        return next;
      },
    });
    const result = await sendBuild({
      client,
      workerName: NAME,
      shape: shapeOf(settings),
      files,
      special,
      workerSource: settings.worker.source,
      readBytes: async () => Buffer.alloc(0),
      message: 'm',
      tag: 'build-1',
      ...options,
    }).then((value) => ({ value }), (error) => ({ error }));
    return { ...result, steps: seen.map((description) => description.step), bodies: seen.filter((description) => description.step === 'create a version').map((description) => JSON.parse(description.body).bindings) };
  };
  const filesThere = () => ok({ jwt: 'completion', buckets: [] });

  const other = await send([filesThere(), refused(400, 10021)]);
  assert.match(other.error.message, /Cloudflare refused "create a version" \(HTTP 400\): 10021/);
  assert.deepEqual(other.steps, ['register the file list', 'create a version'], 'no second try without the token');
  const unsure = await send([filesThere(), refused(500, 10057)]);
  assert.ok(unsure.error instanceof CloudflareError);
  assert.deepEqual(unsure.steps, ['register the file list', 'create a version']);

  const none = await send([filesThere(), refused(400, 10057), filesThere(), ok({ id: 'v', number: 1, urls: [] })]);
  assert.equal(none.value.leadStoreToken, 'not set');
  assert.equal(none.value.versionId, 'v');
  assert.deepEqual(none.bodies, [[ASSETS, LINK, CARRY], [ASSETS, LINK]]);
  // Asked only whether there is a token: with none, no version is made.
  const asked = await send([filesThere(), refused(400, 10057)], { tokenOrNothing: true });
  assert.deepEqual(asked.value, { versionId: null, versionNumber: null, urls: [], sent: 0, reused: files.length, leadStoreToken: 'not set' });
  assert.deepEqual(asked.steps, ['register the file list', 'create a version']);
  const carried = await send([filesThere(), ok({ id: 'v', number: 1, urls: [] })]);
  assert.equal(carried.value.leadStoreToken, 'carried');
  assert.deepEqual(carried.bodies, [[ASSETS, LINK, CARRY]]);
});

test('the settings take a lead store by its Worker\'s name, and nothing that could be a token', async () => {
  assert.deepEqual((await storeSettings()).leadStore, { service: STORE });
  assert.equal((await storeSettings({ leadStore: undefined })).leadStore, null);
  const refuse = (leadStore, pattern, more = {}) => assert.rejects(storeSettings({ leadStore, ...more }), pattern);
  await refuse('lead-store', /"leadStore" must be an object like \{ "service": "lead-store" \}/);
  await refuse([], /"leadStore" must be an object/);
  await refuse({}, /"leadStore\.service" must be the name of the lead store's Worker/);
  await refuse({ service: 'Lead_Store' }, /"leadStore\.service" must be the name/);
  await refuse({ service: `a${'b'.repeat(63)}` }, /"leadStore\.service" must be the name/);
  await refuse({ service: 'https://lead-store.example.com' }, /"leadStore\.service" must be the name/);
  await refuse({ service: NAME }, /names this site's own Worker/);
  await refuse({ service: STORE, entrypoint: 'Admin' }, /unknown field "leadStore\.entrypoint"/);
  // A token has no place in the settings, under any name.
  await refuse({ service: STORE, token: 'x' }, /token|unknown field/i);
  await assert.rejects(storeSettings({ leadStoreToken: 'x' }), /token|unknown/i);
  // The built-in script takes no form.
  await refuse({ service: STORE }, /"leadStore" needs a "handler"/, { handler: undefined, handlerPaths: undefined });
});

test('the dry run shows the link, the question for the token and what the plan assumes, with no network and no key', async (t) => {
  const noNetwork = async () => {
    throw new Error('This command opened a connection');
  };
  const out = [];
  const code = await run(['dry-run', SAMPLE_SITE, '--settings', WITH_STORE], { env: {}, fetch: noNetwork, out: (text) => out.push(text), err: (text) => out.push(text) });
  assert.equal(code, 0, out.join('\n'));
  const text = out.join('\n');
  const steps = text.split('\n').filter((line) => /^\d+\. /.test(line));
  assert.deepEqual(steps, [
    '1. look up the lead store',
    '2. look up the Worker',
    '3. create the Worker',
    '4. register the file list',
    '5. upload files',
    '6. create a version',
    '7. register the file list',
    '8. create a version',
    '9. make a version live',
  ]);
  assert.match(text, /It would become version 1; 11 files would be sent\./);
  assert.match(text, /"type": "service",\s+"name": "LEAD_STORE",\s+"service": "lead-store"/);
  assert.match(text, /"type": "inherit",\s+"name": "LEAD_STORE_TOKEN",\s+"version_id": "latest"/);
  assert.match(text, /Note: The store's token is never sent: Cloudflare is asked to carry it over from the version before\. No record was named, so the plan assumes that Cloudflare refuses \(error 10057\)/);
  assert.match(text, /"live" stops unless it is told to go on/);

  // With a record that says the newest copy carried the token, the plan is
  // one "create a version", and an unchanged build that still waits says so.
  const { publisher, fake, store, stateDir, settings, work } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  const waiting = await planPublish({ buildDir: SAMPLE_SITE, settings, stateDir });
  assert.equal(waiting.unchanged, true);
  assert.match(waiting.notes[0], /went up without a token for the lead store\. A real publish asks Cloudflare whether the Worker has one now/);
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', store.issue('sample-site'));
  await publisher.publish(SAMPLE_SITE);
  const next = await planPublish({ buildDir: await siteCopy(work, 'second', { 'index.html': 'second\n' }), settings, stateDir });
  assert.deepEqual(next.calls.map((call) => call.step), ['look up the lead store', 'look up the Worker', 'register the file list', 'upload files', 'create a version', 'make a version live']);
  assert.match(formatPlan(next), /Our record says the newest copy carried one, so the plan assumes that it does so again\./);
});

test('through the commands: "live" stops without the token, goes on with --form-without-token, and carries the token once it is set', async (t) => {
  const { fake, store, key, stateDir, attachDomain, submit } = await setUpWithStore(t);
  const env = { CLOUDFLARE_API_TOKEN: key };
  const args = ['--settings', WITH_STORE, '--state', stateDir, '--api-base', fake.apiBase];
  const cli = async (words) => {
    const out = [];
    const err = [];
    const code = await run([...words, ...args], { env, fetch: localOnlyFetch, out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const one = await cli(['publish', SAMPLE_SITE]);
  assert.equal(one.code, 0, one.err);
  assert.deepEqual(JSON.parse(one.out).leadStore, { service: STORE, token: 'not set' });
  attachDomain();
  const stopped = await cli(['live', '1']);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /Version 1 was not made live: its form could keep no enquiry/);
  assert.match(stopped.err, /--form-without-token/);
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  const forced = await cli(['live', '1', '--form-without-token']);
  assert.equal(forced.code, 0, forced.err);
  assert.equal((await submit()).status, 503);

  const token = store.issue('sample-site');
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', token);
  const live = await cli(['live', '1']);
  assert.equal(live.code, 0, live.err);
  assert.deepEqual(JSON.parse(live.out).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
  assert.equal(store.of('sample-site').length, 1);
  for (const result of [one, stopped, forced, live]) assert.equal(`${result.out}\n${result.err}`.includes(token), false);
});

test('a variable named like the token on the publisher\'s own machine is not read, and goes nowhere', async (t) => {
  // The publisher is given one variable, the account's key. A second one,
  // named as the store's token is named at Cloudflare, is in its environment
  // here: it is no token at Cloudflare, and the publisher does not make it one.
  const key = madeUpKey();
  const stray = madeUpToken();
  const settings = await storeSettings();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: settings.accountId });
  const work = await mkdtemp(join(tmpdir(), 'publisher-test-'));
  t.after(async () => {
    await fake.close();
    await rm(work, { recursive: true, force: true });
  });
  fake.addWorker(STORE);
  const sentAway = [];
  const publisher = connectPublisher({
    settings,
    stateDir: join(work, 'state'),
    apiBase: fake.apiBase,
    env: { CLOUDFLARE_API_TOKEN: key, LEAD_STORE_TOKEN: stray },
    fetch: async (input, init = {}) => {
      sentAway.push(JSON.stringify(init.headers ?? {}), init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'));
      return localOnlyFetch(input, init);
    },
    log: (line) => sentAway.push(line),
    sleep: noWait,
  });
  const one = await publisher.publish(SAMPLE_SITE);
  assert.equal(one.leadStore.token, 'not set', 'a variable on the publisher\'s machine is not a token at Cloudflare');
  assert.equal(sentAway.join('\n').includes(stray), false);
});
