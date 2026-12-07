// A run that is cut off: the connection is lost at one request, before it
// leaves or after Cloudflare has done what it asked. Each test cuts at one
// point, then runs again with the connection back, and looks at what the site
// serves and what the record says.
//
// A publish makes seven requests for the sample site (the fake asks for its
// eleven files in three groups); a switch makes two, and a take-back three.
// Every one of them is cut here, both ways.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setUp, siteCopy, sampleSettings, cutAt, callLines, localOnlyFetch, SAMPLE_SITE, SAMPLE_SETTINGS, DOMAIN } from './helpers.js';
import { run } from '../src/cli.js';

const recordOf = async ({ stateDir, settings }) => JSON.parse(await readFile(join(stateDir, settings.site, 'record.json'), 'utf8'));
const lockLeft = async ({ stateDir, settings }) => (await readdir(join(stateDir, settings.site))).includes('lock');
const wholeSite = (made, number) => made.publisher.verify(number, { baseUrl: DOMAIN, fetch: made.fake.siteFetch });

// ---- A first publish ------------------------------------------------------

const PUBLISH = [
  ['look up the Worker', 'look up the Worker'],
  ['create the Worker', 'create the Worker'],
  ['register the file list', 'register the file list'],
  ['upload files', 'upload files, first group'],
  ['upload files', 'upload files, second group'],
  ['upload files', 'upload files, last group'],
  ['create a version', 'create a version'],
];

for (const [index, [step, name]] of PUBLISH.entries()) {
  for (const when of ['before', 'after']) {
    const told = when === 'before' ? `before "${name}" left` : `after "${name}" arrived, its answer lost`;
    test(`a first publish cut ${told}: the next run finishes it under the same number`, async (t) => {
      const made = await setUp(t);
      const { fake, settings } = made;
      const cut = cutAt(index + 1, when);
      await assert.rejects(made.connect({ fetch: cut.fetch }).publish(SAMPLE_SITE), new RegExp(`Could not reach Cloudflare for "${step}"`));
      assert.equal(cut.happened(), true);
      assert.equal(await lockLeft(made), false, 'no lock is left behind');
      // The build was saved before anything was sent, and nothing is live.
      const saved = await recordOf(made);
      assert.deepEqual(saved.versions.map((version) => [version.number, version.status]), [[1, 'saved']]);
      assert.equal(saved.live, null);
      await assert.rejects(made.publisher.previewUrl(1), /never reached Cloudflare/);
      if (fake.hasWorker(settings.workerName)) assert.equal(fake.inspect(settings.workerName).deployments.length, 0);

      let publisher = made.publisher;
      if (step === 'create the Worker' && when === 'after') {
        // The Worker was created and the record never heard of it. The next
        // run finds a Worker it cannot show to be its own, and stops: it says
        // what happened, and waits for the settings to say "adopt".
        assert.equal(fake.hasWorker(settings.workerName), true);
        const mark = fake.calls.length;
        await assert.rejects(
          publisher.publish(SAMPLE_SITE),
          /this site's record cannot show that it created it: a run at \S+ asked Cloudflare to create one and never got the answer\. The publisher left it alone, and nothing was changed\./,
        );
        assert.deepEqual(callLines(fake, mark), [`GET /workers/${settings.workerName} 200`]);
        assert.equal(fake.inspect(settings.workerName).versions.length, 0);
        publisher = made.connect({ settings: await sampleSettings({ adoptWorker: true }) });
      }

      const one = await publisher.publish(SAMPLE_SITE);
      assert.equal(one.version, 1);
      assert.equal(one.status, 'uploaded');
      assert.equal(one.unchanged, false);
      assert.equal((await publisher.listVersions()).length, 1);
      const after = await recordOf(made);
      assert.equal(after.versions[0].cloudflare.length, 1);
      assert.equal(after.workerTried, undefined);
      // One leftover is possible, and harmless: when the version was made and
      // its answer lost, the next run makes another, and the first stays at
      // Cloudflare unused.
      const leftover = step === 'create a version' && when === 'after';
      assert.equal(fake.inspect(settings.workerName).versions.length, leftover ? 2 : 1);
      assert.equal(fake.inspect(settings.workerName).deployments.length, 0, 'still nothing live');

      // And the site is whole: live, every file byte for byte.
      made.attachDomain();
      await publisher.makeLive(1);
      const check = await wholeSite(made, 1);
      assert.deepEqual([check.ok, check.checked], [true, 11]);
      assert.equal((await publisher.status()).inStep, true);
    });
  }
}

test('a publish with no key saves the build, sends nothing, and is taken up under the same number', async (t) => {
  const { publisher, fake, settings, stateDir, env, key } = await setUp(t);
  delete env.CLOUDFLARE_API_TOKEN;
  await assert.rejects(publisher.publish(SAMPLE_SITE), /CLOUDFLARE_API_TOKEN is not set, so nothing was sent/);
  assert.equal(fake.calls.length, 0);
  assert.deepEqual((await recordOf({ stateDir, settings })).versions.map((version) => [version.number, version.status]), [[1, 'saved']]);
  env.CLOUDFLARE_API_TOKEN = key;
  const again = await publisher.publish(SAMPLE_SITE);
  assert.deepEqual([again.version, again.status], [1, 'uploaded']);
  assert.equal((await publisher.listVersions()).length, 1);
});

// ---- A switch -------------------------------------------------------------

// Version 1 is live, version 2 is up, and "live 2" is cut.
async function oneLiveTwoUp(t) {
  const made = await setUp(t);
  const one = await made.publisher.publish(SAMPLE_SITE);
  made.attachDomain();
  await made.publisher.makeLive(1);
  const two = await made.publisher.publish(await siteCopy(made.work, 'second', { 'index.html': 'second\n' }));
  return { ...made, one, two };
}
const served = async (made) => (await made.fake.siteFetch(`${DOMAIN}/`)).text();

// "live" makes three requests: a look at the site's own Worker, a look at
// the version, and the switch.
for (const [nth, when, name, switched] of [
  [1, 'before', 'before the look at the Worker left', false],
  [1, 'after', 'after the look at the Worker, its answer lost', false],
  [2, 'before', 'before the look at the version left', false],
  [2, 'after', 'after the look at the version, its answer lost', false],
  [3, 'before', 'before the switch left', false],
  [3, 'after', 'after the switch was made, its answer lost', true],
  [3, 'server error', 'after the switch was made, answered with a server error', true],
]) {
  test(`"live 2" cut ${name}: the record follows what is live, and the same command again ends on version 2`, async (t) => {
    const made = await oneLiveTwoUp(t);
    const { publisher, fake, settings, two } = made;
    const cut = cutAt(nth, when);
    await assert.rejects(made.connect({ fetch: cut.fetch }).makeLive(2), /Could not reach Cloudflare|Cloudflare refused "make a version live" \(HTTP 500\)/);
    assert.equal(cut.happened(), true);
    assert.equal(await lockLeft(made), false);
    assert.equal(fake.inspect(settings.workerName).liveVersionId === two.cloudflareVersionId, switched);
    assert.equal(await served(made) === 'second\n', switched);
    // The record still says 1, and where the switch had been asked for, it
    // holds the note of it.
    const cutRecord = await recordOf(made);
    assert.equal(cutRecord.live.number, 1);
    assert.equal(cutRecord.pending?.to, nth === 3 ? 2 : undefined);

    // "status" reads what is live and settles the record.
    const mark = fake.calls.length;
    const status = await publisher.status();
    assert.deepEqual(callLines(fake, mark), [`GET /workers/${settings.workerName} 200`, `GET /scripts/${settings.workerName}/deployments 200`], 'status only reads');
    assert.deepEqual([status.recordLive, status.inStep, status.unsettledSwitchTo], [switched ? 2 : 1, true, null]);
    assert.equal((await recordOf(made)).pending, undefined);
    assert.deepEqual((await publisher.listVersions()).map((entry) => entry.live), [!switched, switched]);

    // The same command again.
    const deployments = fake.inspect(settings.workerName).deployments.length;
    const again = await publisher.makeLive(2);
    assert.equal(again.live, true);
    assert.equal(await served(made), 'second\n');
    assert.equal((await wholeSite(made, 2)).ok, true);
    assert.equal(fake.inspect(settings.workerName).deployments.length, deployments + 1);
    assert.equal((await publisher.status()).inStep, true);
  });
}

test('"live 2" made and its answer lost, then the same command: it finds the switch made and sends nothing more', async (t) => {
  const made = await oneLiveTwoUp(t);
  const { publisher, fake, settings, logs } = made;
  await assert.rejects(made.connect({ fetch: cutAt(3, 'after').fetch }).makeLive(2), /Could not reach Cloudflare for "make a version live"/);
  const mark = fake.calls.length;
  const again = await publisher.makeLive(2);
  assert.deepEqual([again.version, again.from, again.live, again.alreadyDone], [2, 1, true, true]);
  assert.deepEqual(callLines(fake, mark), [`GET /workers/${settings.workerName} 200`, `GET /scripts/${settings.workerName}/deployments 200`]);
  assert.ok(logs.some((line) => /An earlier switch to version 2 was cut off after Cloudflare had made it/.test(line)));
  assert.deepEqual(
    (await publisher.history()).map((entry) => [entry.action, entry.from, entry.to, entry.recovered ?? false]),
    [
      ['make-live', null, 1, false],
      ['make-live', 1, 2, true],
    ],
  );
});

test('"live 2" made and its answer lost, then "back": it goes back from 2 to 1, not from a stale record', async (t) => {
  const made = await oneLiveTwoUp(t);
  const { publisher, fake, settings, one } = made;
  await assert.rejects(made.connect({ fetch: cutAt(3, 'after').fetch }).makeLive(2), /Could not reach Cloudflare for "make a version live"/);
  assert.equal(await served(made), 'second\n', 'visitors get version 2');
  assert.equal((await recordOf(made)).live.number, 1, 'and the record still says 1');

  // Without the mend, "back" read the record alone: it found no version
  // before 1 and left version 2 live.
  const back = await publisher.takeBack();
  assert.deepEqual([back.version, back.from, back.live], [1, 2, true]);
  assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
  assert.equal((await wholeSite(made, 1)).ok, true);
  assert.deepEqual(
    (await publisher.history()).map((entry) => [entry.action, entry.from, entry.to, entry.recovered ?? false]),
    [
      ['make-live', null, 1, false],
      ['make-live', 1, 2, true],
      ['take-back', 2, 1, false],
    ],
  );
  assert.equal((await publisher.status()).inStep, true);
});

// A caller that keeps the record somewhere else as well (the hosted server
// keeps it in file storage) is told of every write, and waited for. The note
// of a switch is written before Cloudflare is asked, so a caller that cannot
// keep the note stops the switch before it is asked for.
test('every write of the record is handed to the caller first; the note of a switch, before Cloudflare is asked', async (t) => {
  const made = await oneLiveTwoUp(t);
  const { fake, settings } = made;
  const seen = [];
  const mark = fake.calls.length;
  const told = made.connect({
    onRecordWrite: async (record) => {
      seen.push({ pending: record.pending?.to ?? null, live: record.live?.number ?? null, deployments: fake.calls.slice(mark).filter((c) => c.method === 'POST' && /\/deployments$/.test(c.path)).length });
    },
  });
  await told.makeLive(2);
  // The note goes out before the switch is asked for, and the switch made
  // goes out after Cloudflare answered.
  assert.deepEqual(seen, [
    { pending: 2, live: 1, deployments: 0 },
    { pending: null, live: 2, deployments: 1 },
  ]);

  // A caller that throws on the note: Cloudflare is not asked, and nothing changes.
  const before = fake.inspect(settings.workerName).liveVersionId;
  const refusing = made.connect({ onRecordWrite: async (record) => { if (record.pending) throw new Error('the copy could not be kept'); } });
  const mark2 = fake.calls.length;
  await assert.rejects(refusing.takeBack({ to: 1 }), /the copy could not be kept/);
  assert.equal(fake.calls.slice(mark2).filter((c) => c.method === 'POST' && /\/deployments$/.test(c.path)).length, 0, 'no switch was asked for');
  assert.equal(fake.inspect(settings.workerName).liveVersionId, before);
  assert.equal(await served(made), 'second\n');
});

test('a switch that Cloudflare plainly refuses leaves no note and changes nothing', async (t) => {
  const made = await oneLiveTwoUp(t);
  const { publisher, fake, settings, one } = made;
  await assert.rejects(made.connect({ fetch: cutAt(3, 'refused').fetch }).makeLive(2), /Cloudflare refused "make a version live" \(HTTP 403\)/);
  const saved = await recordOf(made);
  assert.equal(saved.pending, undefined);
  assert.equal(saved.live.number, 1);
  assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
  const mark = fake.calls.length;
  assert.equal((await publisher.status()).inStep, true);
  assert.equal(callLines(fake, mark).length, 2);
});

// ---- A take-back ----------------------------------------------------------

// Version 2 is live after version 1, and "back" is cut.
async function twoLive(t) {
  const made = await oneLiveTwoUp(t);
  await made.publisher.makeLive(2);
  return made;
}

// "back" makes four: a look at the Worker, a look at what is live, a look at
// the version, and the switch.
for (const [nth, when, name, wentBack] of [
  [1, 'before', 'before the look at the Worker left', false],
  [1, 'after', 'after the look at the Worker, its answer lost', false],
  [2, 'before', 'before the look at what is live left', false],
  [2, 'after', 'after the look at what is live, its answer lost', false],
  [3, 'before', 'before the look at the version left', false],
  [3, 'after', 'after the look at the version, its answer lost', false],
  [4, 'before', 'before the switch left', false],
  [4, 'after', 'after the switch was made, its answer lost', true],
  [4, 'server error', 'after the switch was made, answered with a server error', true],
]) {
  test(`"back" cut ${name}: the same command again ends on version 1, and does not go forward again`, async (t) => {
    const made = await twoLive(t);
    const { publisher, fake, settings, one } = made;
    const cut = cutAt(nth, when);
    await assert.rejects(made.connect({ fetch: cut.fetch }).takeBack(), /Could not reach Cloudflare|Cloudflare refused "make a version live" \(HTTP 500\)/);
    assert.equal(cut.happened(), true);
    assert.equal(await lockLeft(made), false);
    assert.equal(fake.inspect(settings.workerName).liveVersionId === one.cloudflareVersionId, wentBack);

    // The person runs the same command again, as one does after an error.
    const deployments = fake.inspect(settings.workerName).deployments.length;
    const again = await publisher.takeBack();
    assert.deepEqual([again.version, again.from, again.live], [1, 2, true]);
    assert.equal(again.alreadyDone ?? false, wentBack);
    assert.equal(fake.inspect(settings.workerName).deployments.length, deployments + (wentBack ? 0 : 1));
    assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
    assert.equal((await wholeSite(made, 1)).ok, true);
    assert.equal((await publisher.status()).inStep, true);
    assert.deepEqual((await publisher.history()).at(-1).to, 1);
    // Where the switch had been made, that was the one "done" for the command
    // run again. A plain "back" after it is refused, and nothing moves.
    if (wentBack) {
      await assert.rejects(publisher.takeBack(), /the same command run again has been answered: version 1 is live, and nothing was changed now\./);
      assert.equal(fake.inspect(settings.workerName).deployments.length, deployments);
    }
  });
}

test('"back" stops when something else is live than the record says, and names the way out', async (t) => {
  const made = await twoLive(t);
  const { publisher, fake, settings, one } = made;
  // A person switched back to version 1 in the dashboard.
  await fetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/scripts/${settings.workerName}/deployments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${made.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ percentage: 100, version_id: one.cloudflareVersionId }] }),
  });
  assert.equal((await publisher.status()).inStep, false);
  const deployments = fake.inspect(settings.workerName).deployments.length;
  await assert.rejects(publisher.takeBack(), /Cloudflare serves another version of site "sample-site" than this record has as live \(version 2\), so "the version before" is not known\. Look with "status", then name the version to go back to\./);
  assert.equal(fake.inspect(settings.workerName).deployments.length, deployments, 'nothing was switched');
  // Named, it goes.
  assert.equal((await publisher.makeLive(2)).version, 2);
  assert.equal((await publisher.takeBack({ to: 1 })).version, 1);
  assert.equal((await publisher.status()).inStep, true);
});

test('"back --to" the version the record has as live looks at what Cloudflare serves before it says "already"', async (t) => {
  const made = await twoLive(t);
  const { publisher, fake, settings, one, two, logs } = made;
  // The record and Cloudflare agree on version 2: "already", after one look.
  const mark = fake.calls.length;
  await assert.rejects(publisher.takeBack({ to: 2 }), /Version 2 is the live one already/);
  assert.deepEqual(callLines(fake, mark), [`GET /workers/${settings.workerName} 200`, `GET /scripts/${settings.workerName}/deployments 200`]);

  // A person switched to version 1 in the dashboard. The record still has
  // version 2 as live, and visitors get version 1.
  await fetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/scripts/${settings.workerName}/deployments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${made.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ percentage: 100, version_id: one.cloudflareVersionId }] }),
  });
  assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
  // Named, version 2 goes live again: the record alone does not say "already".
  const back = await publisher.takeBack({ to: 2 });
  assert.deepEqual([back.version, back.live], [2, true]);
  assert.equal(fake.inspect(settings.workerName).liveVersionId, two.cloudflareVersionId);
  assert.ok(logs.includes('This record has version 2 as live, and Cloudflare serves something else; switching to version 2'));
  assert.equal((await wholeSite(made, 2)).ok, true);
  assert.equal((await publisher.status()).inStep, true);
});

// ---- A lock that a killed run left ---------------------------------------

test('a lock left by a killed run says who held it and how to clear it', async (t) => {
  const made = await setUp(t);
  const { publisher, stateDir, settings } = made;
  await publisher.publish(SAMPLE_SITE);
  const lock = join(stateDir, settings.site, 'lock');

  // A run that was killed: its lock stays, with its note. Process 2147483646
  // is not running on this machine.
  await mkdir(lock);
  await writeFile(join(lock, 'holder.json'), JSON.stringify({ pid: 2147483646, host: hostname(), since: '2026-12-04T10:00:00.000Z' }));
  const refusal = await publisher.makeLive(1).then(() => null, (error) => error.message);
  assert.match(refusal, /is locked by another run \(process 2147483646 on ".+", since 2026-12-04T10:00:00\.000Z\)\. That process is no longer running on this machine, so the run was cut off\./);
  assert.ok(refusal.includes(`remove the folder "${lock}", then run "status" before anything else`));

  // A run that is still going: this very process.
  await writeFile(join(lock, 'holder.json'), JSON.stringify({ pid: process.pid, host: hostname(), since: '2026-12-04T10:00:00.000Z' }));
  await assert.rejects(publisher.makeLive(1), /That process is still running on this machine: wait for it to end\./);

  // A lock from another machine, or with no note: the publisher cannot tell.
  await writeFile(join(lock, 'holder.json'), JSON.stringify({ pid: 1, host: 'another-machine', since: '2026-12-04T10:00:00.000Z' }));
  await assert.rejects(publisher.makeLive(1), /process 1 on "another-machine".*If no run is in progress, that run was cut off\./);
});

// ---- "back" made, its answer lost, and another command in between ----------

for (const [between, act] of [
  ['"status"', (made) => made.publisher.status()],
  ['a publish', async (made) => made.publisher.publish(await siteCopy(made.work, 'third', { 'index.html': 'third\n' }))],
]) {
  test(`"back" made and its answer lost, then ${between}, then "back" again: the site stays back, and does not go forward`, async (t) => {
    const made = await twoLive(t);
    const { publisher, fake, settings, one, logs } = made;
    await assert.rejects(made.connect({ fetch: cutAt(4, 'after').fetch }).takeBack(), /Could not reach Cloudflare for "make a version live"/);
    assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId, 'visitors get version 1');
    // The lock's own message says to run "status" first; it settles the record.
    await act(made);
    assert.equal((await recordOf(made)).live.number, 1);
    assert.equal((await recordOf(made)).pending, undefined);

    // The person runs "back" again, as one does after an error.
    const deployments = fake.inspect(settings.workerName).deployments.length;
    const again = await publisher.takeBack();
    assert.deepEqual([again.version, again.from, again.live, again.alreadyDone], [1, 2, true, true]);
    assert.equal(fake.inspect(settings.workerName).deployments.length, deployments, 'nothing was switched');
    assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
    assert.ok(logs.some((line) => /The last "back" was cut off, and Cloudflare had made it: version 1 is live\. To go on from here, name the version/.test(line)));
    // That was the answer to the command run again, and it is given once. A
    // plain "back" after it is refused: "done" with exit 0 a second time
    // could be read as "went back once more". Nothing moves, and the command
    // line ends with 1.
    const refusal = /The last "back" of site "sample-site" was cut off, Cloudflare had made it, and the same command run again has been answered: version 1 is live, and nothing was changed now\. A plain "back" goes no further from here\. Name the version, with "live <n>" or "back --to <n>"\./;
    await assert.rejects(publisher.takeBack(), refusal);
    const said = [];
    const code = await run(['back', '--settings', SAMPLE_SETTINGS, '--state', made.stateDir, '--api-base', fake.apiBase], {
      env: made.env,
      fetch: localOnlyFetch,
      out: (text) => said.push(text),
      err: (text) => said.push(text),
    });
    assert.equal(code, 1);
    assert.match(said.join('\n'), refusal);
    assert.equal(fake.inspect(settings.workerName).deployments.length, deployments, 'still nothing was switched');
    assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
    // Named, the way forward is open, and "back" then means what it always does.
    assert.equal((await publisher.makeLive(2)).live, true);
    const back = await publisher.takeBack();
    assert.deepEqual([back.version, back.from, back.alreadyDone ?? false], [1, 2, false]);
    assert.equal((await publisher.status()).inStep, true);
  });
}

// The same, when the command run again names its version. That answer is
// the one "done", too: a plain "back" after it is refused, not answered
// "done" a second time.
for (const [first, requests, start] of [
  ['"back"', 4, (publisher) => publisher.takeBack()],
  ['"back --to 1"', 3, (publisher) => publisher.takeBack({ to: 1 })],
]) {
  for (const [again, repeat] of [
    ['"back --to 1"', (publisher) => publisher.takeBack({ to: 1 })],
    ['"live 1"', (publisher) => publisher.makeLive(1)],
  ]) {
    test(`${first} made and its answer lost, then ${again}: "done" is answered once, and a plain "back" after it is refused`, async (t) => {
      const made = await twoLive(t);
      const { publisher, fake, settings, one } = made;
      await assert.rejects(start(made.connect({ fetch: cutAt(requests, 'after').fetch })), /Could not reach Cloudflare for "make a version live"/);
      const deployments = fake.inspect(settings.workerName).deployments.length;
      const done = await repeat(publisher);
      assert.deepEqual([done.version, done.from, done.live, done.alreadyDone], [1, 2, true, true]);
      await assert.rejects(publisher.takeBack(), /the same command run again has been answered: version 1 is live, and nothing was changed now\. A plain "back" goes no further from here\./);
      assert.equal(fake.inspect(settings.workerName).deployments.length, deployments, 'nothing was switched');
      assert.equal(fake.inspect(settings.workerName).liveVersionId, one.cloudflareVersionId);
      assert.equal((await publisher.status()).inStep, true);
    });
  }
}
