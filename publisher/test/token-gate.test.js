// The one rule about the lead store's token, case by case: no version goes
// live with a form that keeps nothing unless somebody said so in so many
// words, and what the record says of a live version's token is said of the
// copy that visitors get.
//
// Four ways round that rule were found by a review, and each has its test
// here, marked "Case 1" to "Case 4": a test that fails if its mend is taken
// out. After them: what the publisher makes of a Cloudflare that takes a
// version and leaves the token out without a refusal, the reason a message
// gives, and what "status" shows.
//
// Everything here runs against the local stand-in (fake-cloudflare.js). What
// real Cloudflare answers when there is no token to carry is untried; the
// last tests are for both answers it could give. Every name is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { siteCopy, filesUnder, callLines, cutAt, localOnlyFetch, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { createCloudflareClient, planPublish } from '../src/index.js';
import { STORE, WITH_STORE, NAME, ASSETS, LINK, storeSettings, setUpWithStore, SESSION, VERSION, WORKER, LOOK_AT_STORE } from './with-store.js';
import { run } from '../src/cli.js';

const TOKEN = 'LEAD_STORE_TOKEN';
const SWITCH = `POST /scripts/${NAME}/deployments 200`;
const STORE_GONE = `GET /workers/${STORE} 404`;
const switches = (fake, from = 0) => callLines(fake, from).filter((line) => /^POST .*\/deployments /.test(line));
const next = (work, name) => siteCopy(work, name, { 'index.html': `${name}\n` });
const recordOf = async (stateDir) => JSON.parse(await readFile(join(stateDir, (await filesUnder(stateDir)).find((path) => path.endsWith('record.json'))), 'utf8'));

// A connection on which one kind of call fails before it reaches Cloudflare.
// how: a status, answered in Cloudflare's own form; 'lost' for a connection
// that drops; or 'lost after', when Cloudflare gets the request, does what it
// asks, and the answer never comes back.
function failing(matches, how = 500) {
  let failed = 0;
  const fetch = async (input, init = {}) => {
    if (!matches(init.method ?? 'GET', new URL(String(input)).pathname)) return localOnlyFetch(input, init);
    failed += 1;
    if (how === 'lost after') await localOnlyFetch(input, init);
    if (how === 'lost' || how === 'lost after') throw new TypeError('fetch failed', { cause: new Error('the connection was lost (a test cut it)') });
    return new Response(JSON.stringify({ result: null, success: false, errors: [{ code: 10000, message: 'Internal error' }], messages: [] }), {
      status: how,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, failed: () => failed };
}

// A connection on which Cloudflare's answer to "create a version" is changed
// on its way back: for a Cloudflare whose answer is shaped otherwise than
// the stand-in's.
function versionAnswers(change) {
  return async (input, init = {}) => {
    const response = await localOnlyFetch(input, init);
    if (init.method !== 'POST' || !/\/workers\/workers\/[^/]+\/versions$/.test(new URL(String(input)).pathname) || !response.ok) return response;
    const body = await response.json();
    change(body.result);
    return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
  };
}

// Version 1 live without a token, because somebody said so; version 2
// published after it, never live, and without a token too.
async function oneLiveOneWaiting(t) {
  const made = await setUpWithStore(t);
  await made.publisher.publish(SAMPLE_SITE);
  made.attachDomain();
  await made.publisher.makeLive(1, { withoutToken: true });
  await made.publisher.publish(await next(made.work, 'second'));
  return made;
}

// Versions 1 and 2 both live in turn without a token, so that version 1 is
// the way back.
async function twoWereLive(t) {
  const made = await oneLiveOneWaiting(t);
  await made.publisher.makeLive(2, { withoutToken: true });
  return made;
}

test('Case 1: "back --to" a version that was never live, and whose form could keep nothing, stops as "live" does and switches nothing', async (t) => {
  const { publisher, fake, store, submit, key, stateDir, logs } = await oneLiveOneWaiting(t);
  const from = fake.calls.length;
  await assert.rejects(
    publisher.takeBack({ to: 2 }),
    new RegExp(
      `^Error: The live site was not taken back to version 2: that version was never live, so going to it is no way back, and its form could keep no enquiry\\. ` +
        `The Worker "${NAME}" has no token for the lead store "${STORE}", so Cloudflare had none to carry into the version\\. ` +
        `Set it at Cloudflare as the secret ${TOKEN} of the Worker "${NAME}": the command "store-token" does that with no person, and the readme says how to do it by hand\\. "publish", "live" and "back" never take the token themselves\\. Then run "live 2"\\. ` +
        `"back" takes no word for going on without the token: "live 2 --form-without-token" does, and says what that means\\.$`,
    ),
  );
  // It asked once whether there is a token by now, and sent no switch.
  assert.deepEqual(switches(fake, from), []);
  assert.deepEqual(callLines(fake, from).slice(-4), [LOOK_AT_STORE, SESSION, VERSION(400), WORKER]);
  assert.equal(fake.inspect(NAME).deployments.length, 1);
  assert.deepEqual((await publisher.listVersions()).map((version) => version.live), [true, false]);
  assert.equal((await publisher.status()).inStep, true);
  assert.equal(logs.some((line) => line.startsWith('Version 2 goes live')), false);

  // Through the command, and with the word that "live" takes: "back" has no
  // such word, and does not pass over one that it was given.
  const env = { CLOUDFLARE_API_TOKEN: key };
  const cli = async (words) => {
    const out = [];
    const err = [];
    const code = await run([...words, '--settings', WITH_STORE, '--state', stateDir, '--api-base', fake.apiBase], { env, fetch: localOnlyFetch, out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const stopped = await cli(['back', '--to', '2']);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /The live site was not taken back to version 2: that version was never live/);
  const word = await cli(['back', '--to', '2', '--form-without-token']);
  assert.equal(word.code, 1);
  assert.match(word.err, /--form-without-token goes with "live" only/);
  assert.equal(fake.inspect(NAME).deployments.length, 1, 'nothing was switched');

  // With a token it is a version like any other, and "back --to" goes to it.
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const there = await publisher.takeBack({ to: 2 });
  assert.equal(there.version, 2);
  assert.equal(there.reuploaded, true);
  assert.deepEqual(there.leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
});

test('Case 1: a plain "back", and "back --to" a version that was live before, need no word: that is the way back, and it says what the form does', async (t) => {
  const { publisher, fake, submit, logs } = await twoWereLive(t);
  const from = fake.calls.length;
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.equal(back.live, true);
  assert.deepEqual(back.leadStore, { service: STORE, token: 'not set' });
  assert.deepEqual(switches(fake, from), [SWITCH]);
  assert.ok(
    logs.includes(
      `Version 1 goes live without a token for the lead store "${STORE}": its form tells each visitor to write to you directly, and keeps nothing. ` +
        `Set it at Cloudflare as the secret ${TOKEN} of the Worker "${NAME}": the command "store-token" does that with no person, and the readme says how to do it by hand. "publish", "live" and "back" never take the token themselves. It was live before, and the way back does not wait for a token.`,
    ),
    logs.join('\n'),
  );
  assert.equal((await submit()).status, 503);
  // Named, to a version that was live before: the same, and it says so too.
  const before = fake.calls.length;
  logs.length = 0;
  const named = await publisher.takeBack({ to: 2 });
  assert.equal(named.version, 2);
  assert.equal(named.live, true);
  assert.deepEqual(named.leadStore, { service: STORE, token: 'not set' });
  assert.deepEqual(switches(fake, before), [SWITCH]);
  assert.ok(logs.some((line) => line.startsWith(`Version 2 goes live without a token for the lead store "${STORE}"`) && line.endsWith('It was live before, and the way back does not wait for a token.')), logs.join('\n'));
});

test('Case 2: a live version that is sent again and now carries the token is not said to serve it: the record tells the copy that visitors get from the newer one', async (t) => {
  const { publisher, fake, store, submit, logs, stateDir } = await setUpWithStore(t);
  const first = await publisher.publish(SAMPLE_SITE);
  fake.attachDomain(new URL(DOMAIN).host, NAME);
  await publisher.makeLive(1, { withoutToken: true });
  assert.equal((await submit()).status, 503);

  // The token is set, and the same build is published again: the copy goes
  // up once more and carries the token. Publishing makes nothing live.
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const from = fake.calls.length;
  const again = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake, from), [WORKER, LOOK_AT_STORE, SESSION, VERSION(200)]);
  assert.equal(again.sentAgain, true);
  assert.equal(again.live, true);
  // What visitors get is the copy that went live: it has no token.
  assert.equal((await submit()).status, 503, 'the form that serves visitors still keeps nothing');
  assert.deepEqual(again.leadStore, { service: STORE, token: 'not set', tokenOfNewestCopy: 'carried' });
  assert.equal(again.newerCopyNotLive, true);
  assert.equal(again.liveCloudflareVersionId, first.cloudflareVersionId);
  assert.notEqual(again.cloudflareVersionId, first.cloudflareVersionId);
  assert.equal(fake.inspect(NAME).liveVersionId, first.cloudflareVersionId);
  assert.ok(
    logs.includes(
      'Version 1 is live, and visitors still get the copy that was live before: a newer copy of it is at Cloudflare and is not live: it went up after the switch, and nothing has switched to it. ' +
        'The copy that visitors get has no token for the lead store: its form tells each visitor to write to you directly, and keeps nothing; the newer copy carries the token. Run "live 1" to switch to the newer copy.',
    ),
    logs.join('\n'),
  );
  // "list" and "status" say the same, from the record and from Cloudflare.
  const [listed] = await publisher.listVersions();
  assert.deepEqual([listed.live, listed.newerCopyNotLive, listed.leadStore.token, listed.leadStore.tokenOfNewestCopy], [true, true, 'not set', 'carried']);
  const status = await publisher.status();
  assert.equal(status.inStep, true, 'the record and Cloudflare name the same copy as live');
  assert.equal(status.newerCopyNotLive, true);
  assert.deepEqual(status.leadStore, { service: STORE, token: 'not set' });
  assert.ok(logs.some((line) => line.startsWith('Cloudflare serves a copy of version 1 that went up without a token for the lead store') && line.endsWith('A newer copy of version 1 carries the token and is not live: "live 1" switches to it.')));
  // Published a third time, nothing more is asked or sent, and the answer
  // still says which copy visitors get.
  const calls = fake.calls.length;
  const third = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual(callLines(fake, calls), []);
  assert.deepEqual(third.leadStore, { service: STORE, token: 'not set', tokenOfNewestCopy: 'carried' });

  // "live 1" switches to the newer copy, in one call, and then it is true.
  const live = await publisher.makeLive(1);
  assert.equal(live.reuploaded, false);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.equal('newerCopyNotLive' in live, false);
  assert.equal(fake.inspect(NAME).liveVersionId, again.cloudflareVersionId);
  assert.equal((await submit()).status, 200);
  assert.deepEqual(await publisher.status().then((now) => [now.inStep, now.newerCopyNotLive, now.leadStore.token]), [true, undefined, 'carried']);
  // The record keeps both copies, each with how it stands to the token.
  const record = await recordOf(stateDir);
  assert.deepEqual(record.versions[0].cloudflare.map((copy) => copy.leadStoreToken), ['not set', 'carried']);
  assert.equal(record.live.cloudflareVersionId, again.cloudflareVersionId);
});

test('Case 3: the way back is not held up when Cloudflare cannot be asked for the token: the site goes back to the copy that Cloudflare holds', async (t) => {
  const ways = [
    ['the file list is answered with an error', (method, path) => method === 'POST' && path.endsWith('/assets-upload-session'), 500],
    ['the lead store cannot be looked up', (method, path) => method === 'GET' && path.endsWith(`/workers/${STORE}`), 500],
    ['creating the version is answered with an error', (method, path) => method === 'POST' && path.endsWith(`/workers/${NAME}/versions`), 500],
    ['the connection drops at the file list', (method, path) => method === 'POST' && path.endsWith('/assets-upload-session'), 'lost'],
    ['the Worker cannot be looked at before the copy goes', (() => { let looks = 0; return (method, path) => method === 'GET' && path.endsWith(`/workers/${NAME}`) && ++looks === 2; })(), 500],
  ];
  for (const [what, matches, how] of ways) {
    const { publisher, connect, fake, submit, logs } = await twoWereLive(t);
    const held = (await publisher.listVersions())[0].cloudflareVersionId;
    const line = failing(matches, how);
    const from = fake.calls.length;
    const back = await connect({ fetch: line.fetch }).takeBack();
    assert.ok(line.failed() >= 1, `${what}: the failure happened`);
    assert.equal(back.version, 1, what);
    assert.equal(back.live, true, what);
    assert.equal(back.reuploaded, false, what);
    assert.equal(back.cloudflareVersionId, held, `${what}: the copy that Cloudflare held`);
    assert.deepEqual(switches(fake, from), [SWITCH], what);
    assert.equal(fake.inspect(NAME).liveVersionId, held, what);
    assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 200, what);
    assert.equal((await submit()).status, 503, `${what}: the form says to write directly`);
    assert.ok(logs.some((entry) => entry.startsWith('Cloudflare could not be asked whether there is a token for the lead store by now (') && entry.endsWith('The way back does not wait for that: the site goes back to the copy of version 1 that Cloudflare holds.')), `${what}\n${logs.join('\n')}`);
    // Said by the way back itself: the two "live" before it end otherwise.
    assert.ok(logs.some((entry) => entry.startsWith(`Version 1 goes live without a token for the lead store "${STORE}"`) && entry.endsWith('It was live before, and the way back does not wait for a token.')), what);
    assert.equal((await publisher.status()).inStep, true, what);
  }
  // The token is set by now, Cloudflare makes the new copy, and its answer
  // is lost. The record knows of no new copy, so the site goes back to the
  // one it knows Cloudflare holds; the other stays there, unused.
  {
    const { publisher, connect, fake, store, submit, logs } = await twoWereLive(t);
    const held = (await publisher.listVersions())[0].cloudflareVersionId;
    fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
    const copies = fake.inspect(NAME).versions.length;
    const line = failing((method, path) => method === 'POST' && path.endsWith(`/workers/${NAME}/versions`), 'lost after');
    const from = fake.calls.length;
    const back = await connect({ fetch: line.fetch }).takeBack();
    assert.equal(line.failed(), 1);
    assert.equal(fake.inspect(NAME).versions.length, copies + 1, 'Cloudflare had made the copy');
    assert.deepEqual([back.version, back.reuploaded, back.cloudflareVersionId, back.leadStore.token], [1, false, held, 'not set']);
    assert.deepEqual(switches(fake, from), [SWITCH]);
    assert.equal(fake.inspect(NAME).liveVersionId, held);
    assert.equal((await submit()).status, 503);
    assert.ok(logs.some((entry) => entry.startsWith('Cloudflare could not be asked whether there is a token for the lead store by now (')), logs.join('\n'));
  }
});

test('Case 3: the lead store gone from the account does not hold up the way back either, and the reason is said in few words', async (t) => {
  const { publisher, fake, logs } = await twoWereLive(t);
  fake.removeWorker(STORE);
  const from = fake.calls.length;
  const back = await publisher.takeBack();
  assert.equal(back.version, 1);
  assert.deepEqual(switches(fake, from), [SWITCH]);
  assert.ok(
    logs.includes(
      `Cloudflare could not be asked whether there is a token for the lead store by now (the account has no Worker named "${STORE}", which is the lead store that version 1 is linked to). ` +
        'The way back does not wait for that: the site goes back to the copy of version 1 that Cloudflare holds.',
    ),
    logs.join('\n'),
  );
});

test('Case 3: what still stops the way back is a Worker that is no longer this site\'s own, and a failure on the way to a version that was never live', async (t) => {
  // Somebody deletes the site's Worker and makes another of the same name
  // while "back" is asking for the token: nothing is switched on it.
  {
    const { connect, fake } = await twoWereLive(t);
    let done = false;
    const swap = async (input, init = {}) => {
      if (!done && init.method === 'POST' && String(input).includes('/assets-upload-session')) {
        done = true;
        fake.removeWorker(NAME);
        fake.addWorker(NAME, { previewsEnabled: false });
      }
      return localOnlyFetch(input, init);
    };
    const from = fake.calls.length;
    await assert.rejects(connect({ fetch: swap }).takeBack(), /it is not the one this site's record names: its id differs, so it was made anew since\. The publisher left it alone, and nothing was changed\./);
    assert.deepEqual(callLines(fake, from).filter((entry) => /^POST .*\/deployments /.test(entry)), [], 'no switch was asked of the other Worker');
    const stranger = fake.inspect(NAME);
    assert.deepEqual([stranger.versions.length, stranger.deployments.length], [0, 0], 'the other Worker got nothing');
  }
  // A copy went up, and the look at the Worker after it failed: the newest
  // copy is then one that nobody could check, and it is the copy a switch
  // would name. The run stops; run again, it goes back in one call.
  {
    const { connect, fake, store, publisher, logs } = await twoWereLive(t);
    fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
    let looks = 0;
    const line = failing((method, path) => method === 'GET' && path.endsWith(`/workers/${NAME}`) && ++looks === 3);
    const from = fake.calls.length;
    await assert.rejects(connect({ fetch: line.fetch }).takeBack(), /look up the Worker/);
    assert.equal(line.failed(), 1);
    assert.ok(logs.includes("A new copy of version 1 went up to ask for the token, and what followed failed, so nothing was switched: that copy is the one a switch would name, and whether it reached this site's own Worker could not be looked at. Run the command again."), logs.join('\n'));
    assert.deepEqual(callLines(fake, from).filter((entry) => entry === VERSION(200)), [VERSION(200)], 'the copy had gone up');
    assert.deepEqual(switches(fake, from), []);
    assert.deepEqual((await publisher.listVersions()).map((version) => version.live), [false, true]);
    const back = await publisher.takeBack();
    assert.deepEqual([back.version, back.reuploaded, back.leadStore.token], [1, false, 'carried']);
  }
  // "back --to" a version that was never live is no way back: a failure of
  // the question stops it, and nothing is switched.
  {
    const { connect, fake, publisher } = await oneLiveOneWaiting(t);
    const line = failing((method, path) => method === 'POST' && path.endsWith('/assets-upload-session'));
    const from = fake.calls.length;
    await assert.rejects(connect({ fetch: line.fetch }).takeBack({ to: 2 }), /register the file list/);
    assert.deepEqual(switches(fake, from), []);
    assert.deepEqual((await publisher.listVersions()).map((version) => version.live), [true, false]);
  }
  // And "live" is no way back at all.
  {
    const { connect, fake } = await twoWereLive(t);
    const line = failing((method, path) => method === 'POST' && path.endsWith('/assets-upload-session'));
    const from = fake.calls.length;
    await assert.rejects(connect({ fetch: line.fetch }).makeLive(1, { withoutToken: true }), /register the file list/);
    assert.deepEqual(switches(fake, from), []);
  }
});

test('Case 4: with the lead store gone from the account, "live" makes no Worker and sends no file for a version that names it, whatever word it was given', async (t) => {
  const { publisher, connect, fake } = await setUpWithStore(t);
  // A publish that was cut off after our own copy was saved: version 1 is in
  // the record, and nothing of the site is at Cloudflare.
  await assert.rejects(connect({ fetch: cutAt(2, 'refused').fetch }).publish(SAMPLE_SITE), /Authentication error/);
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.version, version.status]), [[1, 'saved']]);
  assert.equal(fake.hasWorker(NAME), false);

  fake.removeWorker(STORE);
  const from = fake.calls.length;
  const missing = new RegExp(
    `^Error: Version 1 of site "sample-site" is linked to the lead store "${STORE}", and this Cloudflare account has no Worker of that name\\. ` +
      `A site's form reaches the store by that name, so no copy of the version was sent, no Worker was made and no version was made live\\. Put the lead store there first\\.`,
  );
  for (const options of [{ withoutToken: true }, {}, { withoutToken: true, force: true }]) {
    await assert.rejects(publisher.makeLive(1, options), missing);
  }
  // One look at the store each time, and nothing else: no Worker was made.
  assert.deepEqual(callLines(fake, from), [STORE_GONE, STORE_GONE, STORE_GONE]);
  assert.equal(fake.hasWorker(NAME), false, 'no empty site was left at Cloudflare');
  assert.equal(fake.storedFileCount(), 0);

  // With the store back, the same command does the whole of it.
  fake.addWorker(STORE);
  const live = await publisher.makeLive(1, { withoutToken: true });
  assert.equal(live.live, true);
  assert.equal(fake.hasWorker(NAME), true);
});

test('Case 4: no copy of a version goes up while its lead store is gone, and a publish that stops for it saves nothing and uses up no number', async (t) => {
  const { publisher, fake, work, stateDir } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  fake.attachDomain(new URL(DOMAIN).host, NAME);
  fake.removeWorker(STORE);

  // A copy sent again for the token: the store is looked up first.
  let from = fake.calls.length;
  await assert.rejects(publisher.makeLive(1, { withoutToken: true }), /Version 1 of site "sample-site" is linked to the lead store "lead-store", and this Cloudflare account has no Worker of that name/);
  assert.deepEqual(callLines(fake, from), [WORKER, `GET /workers/${NAME}/versions/${fake.inspect(NAME).versions[0].id} 200`, WORKER, STORE_GONE]);
  from = fake.calls.length;
  await assert.rejects(publisher.publish(SAMPLE_SITE), /Version 1 of site "sample-site" is linked to the lead store/);
  assert.deepEqual(callLines(fake, from), [WORKER, STORE_GONE]);
  assert.equal(fake.inspect(NAME).versions.length, 1);
  assert.equal(fake.inspect(NAME).deployments.length, 0);

  // A new build: refused before it is saved. The record holds one version
  // and the files of one, as before.
  const files = (await filesUnder(stateDir)).length;
  from = fake.calls.length;
  await assert.rejects(publisher.publish(await next(work, 'second')), /The settings name the lead store "lead-store", and this Cloudflare account has no Worker of that name\. A site's form reaches the store by that name, so nothing was saved, nothing was sent and nothing was created\./);
  assert.deepEqual(callLines(fake, from), [STORE_GONE]);
  assert.equal((await publisher.listVersions()).length, 1);
  assert.equal((await filesUnder(stateDir)).length, files);
  // Once the store is there the same build goes up, as version 2.
  fake.addWorker(STORE);
  assert.equal((await publisher.publish(await next(work, 'second'))).version, 2);
});

test('safe either way: a Cloudflare that makes the version and leaves the token out, with no refusal, is read as "no token", and "live" stops', async (t) => {
  const { publisher, fake, store, submit, attachDomain, logs, stateDir, bindingsOf } = await setUpWithStore(t);
  fake.nothingToCarry('leave out');
  const one = await publisher.publish(SAMPLE_SITE);
  // One version, made at the first asking: a 200, and no token in it.
  assert.deepEqual(callLines(fake).slice(-2), ['POST /assets/upload 201', VERSION(200)]);
  assert.deepEqual(bindingsOf(), [[ASSETS, LINK]]);
  assert.deepEqual(one.leadStore, { service: STORE, token: 'not set' });
  const copy = (await recordOf(stateDir)).versions[0].cloudflare[0];
  assert.deepEqual([copy.leadStoreToken, copy.tokenLeftOut], ['not set', true]);
  assert.ok(logs.some((line) => line.startsWith(`Version 1 went up without a token for the lead store "${STORE}". Cloudflare made the version and left the token for the lead store "${STORE}" out of it, with no refusal`)), logs.join('\n'));

  // The same build published again asks for the token, and on such a
  // Cloudflare asking is making: one more copy, without a token like the
  // first, and nothing says that it carries one.
  const again = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual([again.sentAgain, again.leadStore.token], [true, 'not set']);
  assert.equal(fake.inspect(NAME).versions.length, 2);

  attachDomain();
  await assert.rejects(publisher.makeLive(1), /^Error: Version 1 was not made live: its form could keep no enquiry\. Cloudflare made the version and left the token for the lead store "lead-store" out of it, with no refusal/);
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 404, 'nothing is live');
  // "live" asked too, and left a third copy, which the record knows and
  // which is not live.
  assert.equal(fake.inspect(NAME).versions.length, 3);
  assert.deepEqual((await recordOf(stateDir)).versions[0].cloudflare.map((entry) => entry.leadStoreToken), ['not set', 'not set', 'not set']);
  assert.equal(logs.some((line) => line.includes('went up once more and carries it')), false, logs.join('\n'));
  // The word to go on is the word true, and nothing that only looks like it.
  await assert.rejects(publisher.makeLive(1, { withoutToken: 'no' }), /Version 1 was not made live/);
  assert.equal(fake.inspect(NAME).deployments.length, 0);

  // Said in so many words, it goes live, and the form says to write.
  const forced = await publisher.makeLive(1, { withoutToken: true });
  assert.deepEqual(forced.leadStore, { service: STORE, token: 'not set' });
  assert.equal((await submit()).status, 503);
  // With the token set, the next asking carries it, and "live" goes through.
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const live = await publisher.makeLive(1);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
});

test('safe either way: a "yes" that does not show the token is not taken for "carried", and "live" stops until it is told to go on', async (t) => {
  // Two shapes of an answer that settles nothing: no list of bindings at
  // all, and a list that names the token as the "inherit" that was sent.
  const shapes = [
    ['no list', (result) => delete result.bindings],
    ['the token as "inherit"', (result) => { result.bindings = result.bindings.map((binding) => (binding.name === TOKEN ? { type: 'inherit', name: TOKEN } : binding)); }],
  ];
  for (const [what, change] of shapes) {
    const made = await setUpWithStore(t);
    const { fake, store, submit, attachDomain, logs } = made;
    const publisher = made.connect({ fetch: versionAnswers(change) });
    await publisher.publish(SAMPLE_SITE);
    attachDomain();
    // The token is set, and Cloudflare does carry it. Its answer does not
    // show that.
    fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
    await assert.rejects(
      publisher.makeLive(1),
      new RegExp(
        `^Error: Version 1 was not made live: whether its form could keep an enquiry is not known\\. Cloudflare took the version with the token for the lead store "${STORE}" asked for, and its answer does not show whether the version has it`,
      ),
      what,
    );
    assert.equal(fake.inspect(NAME).deployments.length, 0, what);
    const [listed] = await publisher.listVersions();
    assert.deepEqual(listed.leadStore, { service: STORE, token: 'not confirmed' }, what);
    assert.ok(logs.some((line) => line.startsWith(`Version 1 is on Cloudflare, and whether it has the token for the lead store "${STORE}" is not known.`)), `${what}\n${logs.join('\n')}`);
    assert.equal(logs.some((line) => line.includes('went up once more and carries it')), false, what);
    // Told to go on, it goes live with the copy that went up last. Here that
    // copy has the token, and the form keeps the enquiry; the record still
    // says only what it could read.
    const live = await publisher.makeLive(1, { withoutToken: true });
    assert.deepEqual(live.leadStore, { service: STORE, token: 'not confirmed' }, what);
    assert.equal((await submit()).status, 200, what);
    // Of a copy that nobody could read the token from, nothing is said as
    // if it were known: not that it has none, and not that its form keeps
    // nothing.
    assert.ok(logs.some((line) => line.startsWith(`Version 1 goes live, and whether it has a token for the lead store "${STORE}" is not known: if it has none, its form tells each visitor to write to you directly, and keeps nothing.`)), `${what}\n${logs.join('\n')}`);
    assert.equal(logs.some((line) => line.startsWith('Version 1 goes live without a token')), false, what);
    assert.deepEqual((await publisher.status()).leadStore, { service: STORE, token: 'not confirmed' }, what);
    assert.ok(logs.some((line) => line.startsWith(`Cloudflare serves a copy of version 1 that is not known to have a token for the lead store "${STORE}": if it has none, its form`)), `${what}\n${logs.join('\n')}`);
  }
});

test('a copy that an earlier publisher noted as "carried" on a bare yes is not trusted: it counts as "not confirmed", and "live" asks again', async (t) => {
  const { publisher, fake, store, stateDir, attachDomain } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  // The record as the publisher wrote it before it read the bindings of
  // Cloudflare's answer: "carried", and no place among the uploads.
  const path = join(stateDir, (await filesUnder(stateDir)).find((entry) => entry.endsWith('record.json')));
  const record = JSON.parse(await readFile(path, 'utf8'));
  const [copy] = record.versions[0].cloudflare;
  copy.leadStoreToken = 'carried';
  delete copy.order;
  await writeFile(path, JSON.stringify(record));

  assert.deepEqual((await publisher.listVersions())[0].leadStore, { service: STORE, token: 'not confirmed' });
  const from = fake.calls.length;
  await assert.rejects(publisher.makeLive(1), /^Error: Version 1 was not made live: whether its form could keep an enquiry is not known\./);
  // It asked, and Cloudflare had none to carry: nothing was switched.
  assert.deepEqual(callLines(fake, from).slice(-4), [LOOK_AT_STORE, SESSION, VERSION(400), WORKER]);
  assert.deepEqual(switches(fake, from), []);
  // With a token, the asking makes a copy that carries it, and that one goes live.
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const live = await publisher.makeLive(1);
  assert.deepEqual([live.reuploaded, live.leadStore.token], [true, 'carried']);
  // A copy noted since then keeps its word.
  assert.deepEqual((await recordOf(stateDir)).versions[0].cloudflare.map((entry) => entry.leadStoreToken), ['not confirmed', 'carried']);
});

test('what Cloudflare lists of a version\'s bindings is cut down to name and type before the publisher sees it', async () => {
  const value = 'made-up-value-that-an-answer-should-never-hold';
  const client = createCloudflareClient({
    accountId: '0'.repeat(32),
    apiBase: 'https://api.example.invalid',
    transport: async () => ({
      status: 200,
      json: { success: true, errors: [], messages: [], result: { id: 'made-up-version', number: 1, bindings: [{ type: 'secret_text', name: TOKEN, text: value }, { type: 'plain_text', name: 'OTHER', text: value, more: { text: value } }] } },
    }),
  });
  const made = await client.createVersion(NAME, { modules: [], assets: { jwt: 'made-up' } });
  assert.deepEqual(made.bindings, [{ name: TOKEN, type: 'secret_text' }, { name: 'OTHER', type: 'plain_text' }]);
  assert.equal(JSON.stringify(made).includes(value), false);
});

test('while a switch that was cut off is not settled, "list" and an unchanged "publish" say so, and do not pass the record\'s word off as what visitors get', async (t) => {
  const { publisher, connect, fake, store, logs, work, attachDomain, submit } = await setUpWithStore(t);
  // Version 1 went up and live without a token; version 2 carries one.
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  await publisher.makeLive(1, { withoutToken: true });
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const second = await next(work, 'second');
  await publisher.publish(second);
  await publisher.makeLive(2);
  assert.equal((await submit()).status, 200);
  // The token is taken away, so that "back" has none to pick up on its way,
  // and its switch is cut off: Cloudflare makes it, and the answer is lost.
  fake.removeSecret(NAME, TOKEN);
  const line = failing((method, path) => method === 'POST' && path.endsWith('/deployments'), 'lost after');
  await assert.rejects(connect({ fetch: line.fetch }).takeBack(), /Could not reach Cloudflare for "make a version live"/);
  assert.equal((await submit()).status, 503, 'visitors get version 1, whose form keeps nothing');
  // The record still has version 2 as live, with a token. Every answer
  // names the switch that is not settled.
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.live, version.leadStore.token, version.unsettledSwitchTo]), [[false, 'not set', 1], [true, 'carried', 1]]);
  const from = fake.calls.length;
  logs.length = 0;
  const same = await publisher.publish(second);
  assert.deepEqual(callLines(fake, from), []);
  assert.deepEqual([same.unchanged, same.version, same.live, same.unsettledSwitchTo], [true, 2, true, 1]);
  assert.ok(logs.includes('An earlier switch to version 1 was cut off, and this run asked Cloudflare nothing: which version visitors get is not settled. "status" reads it.'), logs.join('\n'));
  // "status" settles it, and the word is gone.
  assert.deepEqual(await publisher.status().then((status) => [status.recordLive, status.inStep, status.unsettledSwitchTo, status.leadStore.token]), [1, true, null, 'not set']);
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.live, 'unsettledSwitchTo' in version]), [[true, false], [false, false]]);
});

test('the reason a version has no token is read from the record: a version that names no lead store breaks the chain, and a token taken away is told apart', async (t) => {
  const { publisher, connect, fake, store, work, logs } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const two = await publisher.publish(await next(work, 'second'));
  assert.equal(two.leadStore.token, 'carried');

  // The same site published once with settings that name no lead store: the
  // newest version at Cloudflare has no link and no token.
  const plain = connect({ settings: await storeSettings({ leadStore: undefined }) });
  const three = await plain.publish(await next(work, 'third'));
  assert.equal('leadStore' in three, false);
  // The next version names the store again. The secret was never taken
  // away, and Cloudflare still has none to carry: version 3 did not hold it.
  const four = await publisher.publish(await next(work, 'fourth'));
  assert.equal(four.leadStore.token, 'not set');
  const chain =
    `Cloudflare had no token for the lead store "${STORE}" to carry into the version: the upload before it was version 3, which names no lead store, and a version that names none carries no token on. ` +
    'A token that was set before that version went up did not get past it.';
  assert.ok(logs.includes(
    `Version 4 went up without a token for the lead store "${STORE}". ${chain} As it stands, its form tells each visitor to write to you directly, and keeps nothing. ` +
      `Set it at Cloudflare as the secret ${TOKEN} of the Worker "${NAME}": the command "store-token" does that with no person, and the readme says how to do it by hand. "publish", "live" and "back" never take the token themselves. Then run "live 4": the version goes up once more and carries it.`,
  ), logs.join('\n'));
  const stopped = await publisher.makeLive(4).then(() => null, (error) => error);
  assert.ok(stopped.message.startsWith(`Version 4 was not made live: its form could keep no enquiry. ${chain} Set it at Cloudflare`), stopped.message);
  assert.equal(stopped.message.includes(`The Worker "${NAME}" has no token`), false, 'not the reason of a first publish');
  // Set once more, the token is carried again.
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  assert.equal((await publisher.makeLive(4)).leadStore.token, 'carried');

  // A token that was taken away at Cloudflare: said as that.
  fake.removeSecret(NAME, TOKEN);
  await publisher.publish(await next(work, 'fifth'));
  assert.ok(
    logs.some((line) =>
      line.startsWith(
        `Version 5 went up without a token for the lead store "${STORE}". Cloudflare had no token for the lead store "${STORE}" to carry into the version, though the upload before it (version 4) carried one: ` +
          'the token was taken away at Cloudflare since, or a version that this record does not know went up in between.',
      ),
    ),
    logs.join('\n'),
  );
});

test('asked at the time of "live", the reason is the upload that went up since, and a newer copy that is no better for the form is not one to switch to', async (t) => {
  // A version that names no lead store went up after the one that is asked for.
  {
    const made = await setUpWithStore(t);
    await made.publisher.publish(SAMPLE_SITE);
    await made.connect({ settings: await storeSettings({ leadStore: undefined }) }).publish(await next(made.work, 'plain'));
    const stopped = await made.publisher.makeLive(1).then(() => null, (error) => error);
    assert.ok(
      stopped.message.startsWith(
        `Version 1 was not made live: its form could keep no enquiry. Cloudflare was asked just now and has no token for the lead store "${STORE}" to carry into the version: ` +
          'the most recent upload is version 2, which names no lead store, and a version that names none carries no token on. A token that was set before that version went up did not get past it. Set it at Cloudflare',
      ),
      stopped.message,
    );
  }
  // A token that the upload after it carried, and that is gone by now.
  {
    const { publisher, fake, store, work } = await setUpWithStore(t);
    await publisher.publish(SAMPLE_SITE);
    fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
    assert.equal((await publisher.publish(await next(work, 'second'))).leadStore.token, 'carried');
    fake.removeSecret(NAME, TOKEN);
    const stopped = await publisher.makeLive(1).then(() => null, (error) => error);
    assert.ok(
      stopped.message.startsWith(
        `Version 1 was not made live: its form could keep no enquiry. Cloudflare was asked just now and has no token for the lead store "${STORE}" to carry into the version, though the most recent upload (version 2) carried one: ` +
          'the token was taken away at Cloudflare since, or a version that this record does not know went up in between.',
      ),
      stopped.message,
    );
  }
  // The live copy carries the token. Then the token is taken away, and a
  // "live 1" finds its copy refused once: our copy goes up again, without a
  // token, and "live" stops at it. Visitors keep the copy that works, and
  // nothing tells anybody to switch away from it.
  {
    const { publisher, connect, fake, store, logs, attachDomain, submit } = await setUpWithStore(t);
    await publisher.publish(SAMPLE_SITE);
    attachDomain();
    fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
    assert.equal((await publisher.makeLive(1)).leadStore.token, 'carried');
    fake.removeSecret(NAME, TOKEN);
    const once = failing((() => { let asked = 0; return (method, path) => method === 'POST' && path.endsWith('/deployments') && ++asked === 1; })(), 409);
    await assert.rejects(connect({ fetch: once.fetch }).makeLive(1), /^Error: Version 1 was not made live: its form could keep no enquiry\./);
    assert.equal(once.failed(), 1);
    assert.equal((await submit()).status, 200, 'visitors still get the copy that carries the token');
    logs.length = 0;
    const same = await publisher.publish(SAMPLE_SITE);
    assert.deepEqual([same.live, same.newerCopyNotLive, same.leadStore], [true, true, { service: STORE, token: 'carried', tokenOfNewestCopy: 'not set' }]);
    assert.ok(
      logs.includes(
        'Version 1 is live, and visitors still get the copy that was live before: a newer copy of it is at Cloudflare and is not live: it went up after the switch, and nothing has switched to it. ' +
          'The copy that visitors get carries the token for the lead store; the newer copy has none. Nothing needs doing for the token: "live 1" would ask Cloudflare for it once more, and stop if there is none.',
      ),
      logs.join('\n'),
    );
    const status = await publisher.status();
    assert.deepEqual([status.inStep, status.newerCopyNotLive, status.leadStore.token], [true, true, 'carried']);
    assert.ok(
      logs.includes(
        'Cloudflare serves an older copy of version 1: a newer copy of it is at Cloudflare and is not live. ' +
          'The copy that is served carries the token for the lead store, and the newer one has none: nothing needs doing. "live 1" would ask Cloudflare for the token once more, and stop if there is none.',
      ),
      logs.join('\n'),
    );
    assert.equal(logs.some((line) => line.includes('to switch to the newer copy') || line.includes('switches to it')), false, logs.join('\n'));
  }
});

test('"status" says how the copy that Cloudflare serves stands to the token, and names the upload that a deploying secret command would have made live', async (t) => {
  const { publisher, fake, store, work, logs, attachDomain, submit } = await setUpWithStore(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  // Nothing live: the store is named, and there is no copy to speak of.
  assert.deepEqual((await publisher.status()).leadStore, undefined);
  await publisher.makeLive(1, { withoutToken: true });
  let status = await publisher.status();
  assert.deepEqual([status.inStep, status.leadStore], [true, { service: STORE, token: 'not set' }]);
  assert.ok(logs.some((line) => line.startsWith('Cloudflare serves a copy of version 1 that went up without a token for the lead store') && line.endsWith('Then run "live 1".')), logs.join('\n'));

  // A draft goes up for a look. Then the token is set with the form of
  // Cloudflare's tool that also deploys: what is live is a copy of the most
  // recent upload, the draft, under an id the record does not know.
  const html = await readFile(join(SAMPLE_SITE, 'index.html'), 'utf8');
  const draft = await siteCopy(work, 'draft', { 'index.html': html.replace('<body>', '<body>\n<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication.</p></aside>') });
  const two = await publisher.publish(draft, { draftForPreview: true });
  assert.equal(two.draft, true);
  fake.setSecret(NAME, TOKEN, store.issue('sample-site'), { deploy: true });
  assert.match(await (await fake.siteFetch(`${DOMAIN}/`)).text(), /data-draft/, 'visitors get the draft');
  logs.length = 0;
  status = await publisher.status();
  assert.equal(status.inStep, false);
  assert.equal(status.cloudflareVersionIsOurVersion, null);
  assert.deepEqual(status.leadStore, { service: STORE, token: null }, 'of a version the record did not send, nobody here knows');
  assert.deepEqual(logs, [
    'Cloudflare serves a version of site "sample-site" that this record did not send. If the lead store\'s token was set with a command that also deploys (the readme names it), ' +
      'what is live is a copy of the most recent upload with the secret added: by this record that upload was version 2, which is a draft. Then visitors get a draft, and this record cannot see it. ' +
      'Make the version live that should be, with "live <n>".',
  ]);
  // "live 1" puts it right: the copy goes up once more, and carries the token.
  const live = await publisher.makeLive(1);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.doesNotMatch(await (await fake.siteFetch(`${DOMAIN}/`)).text(), /data-draft/);
  assert.equal((await submit()).status, 200);
  status = await publisher.status();
  assert.deepEqual([status.inStep, status.leadStore.token, status.newerCopyNotLive], [true, 'carried', undefined]);
});

test('a draft is not sent again to pick the token up: its public address is not wired to the real store by publishing it twice', async (t) => {
  const { publisher, connect, fake, store, work, logs, settings, stateDir } = await setUpWithStore(t);
  const html = await readFile(join(SAMPLE_SITE, 'index.html'), 'utf8');
  const draft = await siteCopy(work, 'draft', { 'index.html': html.replace('<body>', '<body>\n<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication.</p></aside>') });
  const one = await publisher.publish(draft, { draftForPreview: true });
  assert.deepEqual([one.draft, one.leadStore.token], [true, 'not set']);
  assert.ok(logs.some((line) => line.startsWith('Version 1 went up without a token') && line.endsWith('It is a draft, which is never made live and is not linked to the store: the token matters for the version that is published after it.')), logs.join('\n'));
  assert.equal(logs.some((line) => line.includes('Then run "live 1"')), false);

  fake.setSecret(NAME, TOKEN, store.issue('sample-site'));
  const copies = fake.inspect(NAME).versions.length;
  const from = fake.calls.length;
  const again = await publisher.publish(draft, { draftForPreview: true });
  assert.deepEqual(callLines(fake, from), [], 'nothing was asked and nothing was sent');
  assert.equal(again.unchanged, true);
  assert.equal(again.sentAgain, undefined);
  assert.equal(again.leadStore.token, 'not set');
  assert.ok(logs.some((line) => line.startsWith('This build is the same as version 1; nothing was sent. A draft is not sent again to pick up the lead store\'s token')), logs.join('\n'));
  assert.equal(fake.inspect(NAME).versions.length, copies, 'no copy of the draft was made');
  // The dry run plans the same: no call, and no word of asking for the token.
  const plan = await planPublish({ buildDir: draft, settings, stateDir, draftForPreview: true });
  assert.deepEqual([plan.unchanged, plan.calls], [true, []]);
  assert.equal(plan.notes[0], 'This build is the same as version 1, which our record says went up. A real publish sends nothing.');

  // A second draft that was saved and never sent, and the lead store gone:
  // "live" refuses it as a draft before it looks for the store or the Worker.
  const html2 = html.replace('<body>', '<body>\n<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, second.</p></aside>');
  await assert.rejects(connect({ fetch: cutAt(2, 'refused').fetch }).publish(await siteCopy(work, 'draft-two', { 'index.html': html2 }), { draftForPreview: true }), /Authentication error/);
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.version, version.status, version.draft]), [[1, 'uploaded', true], [2, 'saved', true]]);
  fake.removeWorker(STORE);
  const calls = fake.calls.length;
  await assert.rejects(publisher.makeLive(2, { withoutToken: true }), /is a draft/);
  assert.deepEqual(callLines(fake, calls), [], 'nothing was asked of Cloudflare');
});
