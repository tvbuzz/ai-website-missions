// The step that sets a new site's token for the lead store, with no person.
//
// A site goes from its first publish to a form that keeps an enquiry, and
// nobody sets anything by hand: the step adds the site to the store, has the
// store make its write token, and sets that token at Cloudflare as the
// Worker's secret. "live" then picks it up as it always did.
//
// Every test here ends with the same search: none of the tokens that the
// store showed, and neither key, is in anything that was logged, returned,
// thrown or written, nor anywhere on the wire but the two places where a
// token has to be (with-store-token.js, searched).
//
// Cloudflare is the local fake and the lead store a stand-in on this
// machine. Nothing is deployed, and every name and value is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callLines, siteCopy, SAMPLE_SITE, DOMAIN } from './helpers.js';
import { ASSETS, LINK, storeSettings } from './with-store.js';
import { setUpStep, draftBuild, cutWhere, isNewVersion, isMint, AT_STORE, SECRET, SITE, STORE, NAME } from './with-store-token.js';
import { LABEL_PREFIX, TAG_PREFIX, checkStoreSite } from '../src/store-token.js';

const WRITE_TO_US = { ok: false, error: 'not_configured', message: 'We could not take your details just now. Please write to us directly.' };

test('a new site goes from its first publish to a form that keeps an enquiry, with no step by hand', async (t) => {
  const ctx = await setUpStep(t);
  const { publisher, fake, store, logs, run, submit, versions, noted, searched } = ctx;

  // The first publish. Nothing is set anywhere yet.
  const one = await publisher.publish(SAMPLE_SITE, { message: 'First' });
  assert.deepEqual(one.leadStore, { service: STORE, token: 'not set' });
  ctx.attachDomain();
  const early = await submit(one.previewUrl);
  assert.equal(early.status, 503);
  assert.deepEqual(await early.json(), WRITE_TO_US);
  await assert.rejects(publisher.makeLive(1), /Version 1 was not made live: its form could keep no enquiry/);
  assert.equal(store.hasSite(SITE), false);

  // The step, once. No person does anything before it, between or after.
  const from = fake.calls.length;
  logs.length = 0;
  const set = await run();
  assert.deepEqual(Object.keys(set), ['site', 'worker', 'leadStore', 'storeSite', 'token', 'changed', 'tokenId', 'cloudflareVersionId', 'shownByCloudflare', 'nextLive']);
  assert.deepEqual({ ...set, tokenId: null, cloudflareVersionId: null }, {
    site: SITE,
    worker: NAME,
    leadStore: STORE,
    storeSite: 'added',
    token: 'set',
    changed: true,
    tokenId: null,
    cloudflareVersionId: null,
    shownByCloudflare: true,
    nextLive: 1,
  });

  // At the store: the site, as it was given, and one write token in use,
  // labelled with the run's name.
  assert.deepEqual(store.settingsOf(SITE), AT_STORE);
  assert.deepEqual(store.calls, [`GET /v1/admin/sites/${SITE} 404`, `PUT /v1/admin/sites/${SITE} 201`, `GET /v1/admin/sites/${SITE}/tokens 200`, `POST /v1/admin/sites/${SITE}/tokens 201`]);
  const [token] = store.tokensOf(SITE);
  assert.equal(store.tokensOf(SITE).length, 1);
  assert.deepEqual(token, { id: set.tokenId, scope: 'write', label: token.label, revoked: false });
  assert.match(token.label, /^go-live [0-9a-f]{16}$/);
  const runName = token.label.slice(LABEL_PREFIX.length);

  // At Cloudflare: two calls, and one new version beside the first. It is a
  // copy of the first with the secret added, it carries the run's tag, and it
  // is not live. Nothing is.
  const id = fake.inspect(NAME).id;
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`, `PATCH /workers/${id}/versions/latest 200`]);
  assert.equal(versions().length, 2);
  assert.equal(versions()[1].id, set.cloudflareVersionId);
  assert.deepEqual(versions()[1].bindings.map(({ type, name }) => ({ type, name })), [ASSETS, { type: 'service', name: 'LEAD_STORE' }, SECRET]);
  assert.deepEqual(versions()[1].annotations, {
    'workers/message': `The lead store's token for site "${SITE}", set by the publisher's step "store-token"`,
    'workers/tag': `${TAG_PREFIX}${runName}`,
    'workers/triggered_by': 'secret',
  });
  assert.equal(fake.inspect(NAME).deployments.length, 0);

  // In the record: the token's id at the store and the version, never the
  // token. Nothing is left open.
  const note = await noted();
  assert.deepEqual(note, { set: { run: runName, label: token.label, tokenId: set.tokenId, at: note.set.at, uploads: 1, cloudflareVersionId: set.cloudflareVersionId, shown: true, store: ctx.storeMark } });
  assert.deepEqual(logs, [
    `Added site "${SITE}" to the lead store.`,
    `The lead store's token for site "${SITE}" is set at Cloudflare, as the secret LEAD_STORE_TOKEN of the Worker "${NAME}", in a new version that is not live. It was shown to nobody and is written nowhere; the store lists it as ${set.tokenId}. Run "live 1": the version goes up once more, carries the token, and goes live.`,
  ]);

  // "live" picks it up as it does today: the copy goes up once more,
  // Cloudflare carries the token into it, and the stop lets it through.
  const live = await publisher.makeLive(1);
  assert.equal(live.live, true);
  assert.equal(live.reuploaded, true);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.deepEqual(versions()[2].bindings.map(({ type, name }) => ({ type, name })), [ASSETS, { type: 'service', name: 'LEAD_STORE' }, SECRET]);

  // And the form keeps an enquiry, in the store, for this site.
  const kept = await submit(DOMAIN, { name: 'Mira Okafor', email: 'mira.okafor@visitor.example' });
  assert.equal(kept.status, 200);
  assert.deepEqual(store.leadsOf(SITE), [{ name: 'Mira Okafor', email: 'mira.okafor@visitor.example', page: '/api/forms/submit' }]);
  assert.deepEqual(store.refused, []);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);

  const looked = await searched();
  assert.equal(looked.tokens, 1);
  assert.ok(looked.files >= 1 && looked.wire >= 10 && looked.texts >= 10);
});

test('run a second time, the step changes nothing: no second token, and no call that sets anything', async (t) => {
  const { publisher, fake, store, logs, run, noted, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const first = await run();
  const note = await noted();
  const from = fake.calls.length;
  const asked = store.calls.length;
  logs.length = 0;

  const again = await run();
  assert.deepEqual(again, { site: SITE, worker: NAME, leadStore: STORE, token: 'already set', changed: false, tokenId: first.tokenId, cloudflareVersionId: first.cloudflareVersionId, nextLive: 1 });
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.deepEqual(store.calls.slice(asked), [`GET /v1/admin/sites/${SITE}/tokens 200`]);
  assert.deepEqual(store.inUse(SITE), [first.tokenId]);
  assert.equal(store.given().length, 1);
  assert.deepEqual(await noted(), note);
  assert.equal(fake.inspect(NAME).versions.length, 2);
  assert.deepEqual(logs, [
    `The lead store's token for site "${SITE}" is set at Cloudflare already, as the secret LEAD_STORE_TOKEN of the Worker "${NAME}" (the store lists it as ${first.tokenId}). Nothing was changed, and no new token was made. Run "live 1": the version goes up once more, carries the token, and goes live. If "live 1" stops and says that there is no token to carry, the secret is no longer at Cloudflare, which this step cannot see and does not put back: the readme says what is left to do by hand ("Not built").`,
  ]);

  // Once the version is live with the token, the step says that instead.
  await publisher.makeLive(1);
  logs.length = 0;
  await run();
  assert.match(logs[0], /Nothing was changed, and no new token was made\. The copy that visitors get carries a token already\.$/);
  await searched();
});

test('two runs at once: one sets the token, the other is refused by the site\'s lock, and one token is valid', async (t) => {
  const { publisher, fake, store, work, run, failing, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);

  // The first run is held while it waits for the store's token.
  let release;
  const gate = new Promise((go) => (release = go));
  const held = cutWhere(isMint, async (send) => {
    await gate;
    return send();
  });
  const first = run({ fetch: held.fetch });
  while (held.hits() === 0) await new Promise((soon) => setTimeout(soon, 2));

  // A second run, and a publish, beside it: both are refused, and neither
  // asks the store or Cloudflare for anything.
  const asked = store.calls.length;
  const from = fake.calls.length;
  const locked = /^Site "sample-site" is locked by another run \(process \d+ on ".*", since .*\)\. That process is still running on this machine: wait for it to end\./;
  await failing(run(), locked);
  await assert.rejects(publisher.publish(await siteCopy(work, 'second', { 'index.html': 'second\n' })), (error) => locked.test(error.message));
  assert.equal(store.calls.length, asked);
  assert.equal(fake.calls.length, from);

  release();
  const set = await first;
  assert.equal(set.token, 'set');
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  assert.equal(fake.inspect(NAME).versions.length, 2);
  // And the run that was refused, sent again, finds the work done.
  assert.equal((await run()).token, 'already set');
  assert.equal(store.given().length, 1);
  await searched();
});

test('the secret is set, and the publish or the "live" after it is refused: a second try puts it right, with the same token', async (t) => {
  const { publisher, fake, store, connect, work, run, submit, attachDomain, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  const set = await run();

  // "live" sends its copy once more. Cloudflare refuses that call.
  const refusal = cutWhere(isNewVersion, async () => new Response(JSON.stringify({ result: null, success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [] }), { status: 403 }), { times: 1 });
  await assert.rejects(connect({ fetch: refusal.fetch }).makeLive(1), /Authentication error/);
  assert.equal(refusal.hits(), 1);
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  // The step, asked again, has nothing to do: the token is where it was.
  assert.equal((await run()).token, 'already set');
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  // And "live" again goes through, with that token.
  const live = await publisher.makeLive(1);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);

  // The same for the next publish: its upload is cut off, then goes through.
  const changed = await siteCopy(work, 'second', { 'index.html': 'second\n' });
  const cut = cutWhere(isNewVersion, 'before', { times: 4 });
  await assert.rejects(connect({ fetch: cut.fetch }).publish(changed));
  assert.equal((await run()).token, 'already set');
  const two = await publisher.publish(changed);
  assert.equal(two.version, 2);
  assert.deepEqual(two.leadStore, { service: STORE, token: 'carried' });
  await publisher.makeLive(2);
  assert.equal((await submit()).status, 200);
  assert.equal(store.leadsOf(SITE).length, 2);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  await searched();
});

test('a draft first published after the token is set does not reach the lead store', async (t) => {
  const { publisher, fake, store, work, logs, run, submit, versions, attachDomain, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  const set = await run();
  await publisher.makeLive(1);
  assert.equal((await submit()).status, 200);
  assert.equal(store.leadsOf(SITE).length, 1);

  // The token is set, and Cloudflare would carry it into anything that asks.
  // A draft goes up now, for the first time.
  logs.length = 0;
  const draft = await publisher.publish(await draftBuild(work), { draftForPreview: true });
  assert.equal(draft.draft, true);
  assert.equal(draft.version, 2);
  assert.deepEqual(draft.leadStore, { service: STORE, token: 'carried', linked: false });
  // What went up beside its files: no link to the store. This is the line
  // that fails when a draft is linked like any other version.
  const sent = versions().at(-1);
  assert.equal(sent.bindings.some((binding) => binding.name === 'LEAD_STORE'), false, 'a draft names no link to the lead store');

  // An enquiry sent from the draft's own address: the visitor is told to
  // write, nothing is kept, and the store is not reached at all.
  const before = store.allLeads().length;
  const asked = await submit(draft.previewUrl, { name: 'A Reviewer', email: 'reviewer@example.com' });
  assert.equal(asked.status, 503);
  assert.deepEqual(await asked.json(), WRITE_TO_US);
  assert.equal(store.allLeads().length, before, 'nothing from a draft is among the real enquiries');
  assert.deepEqual(store.refused, [], 'and the store was not asked');
  assert.ok(logs.some((line) => /It is not linked to the lead store "lead-store": a form sent from its address tells the visitor to write to you directly, keeps nothing, and reaches no store\./.test(line)), logs.join('\n'));

  // The live site is as it was, and the version after the draft carries the
  // token again: the draft did not break the chain.
  assert.equal((await submit()).status, 200);
  const three = await publisher.publish(await siteCopy(work, 'third', { 'index.html': 'third\n' }));
  assert.deepEqual(three.leadStore, { service: STORE, token: 'carried' });
  assert.deepEqual(versions().at(-1).bindings.map(({ type, name }) => ({ type, name })), [ASSETS, { type: 'service', name: 'LEAD_STORE' }, SECRET]);
  await publisher.makeLive(3);
  assert.equal((await submit()).status, 200);
  assert.equal(store.leadsOf(SITE).length, 3);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  await searched();
});

test('a draft that an earlier publisher sent up with the link: the record does not call it unlinked, and what is said of it says that it would reach the store', async (t) => {
  const { publisher, stateDir, work, logs, record, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const folder = await draftBuild(work);
  await publisher.publish(folder, { draftForPreview: true });
  // The record as an earlier publisher left it: no word on the link.
  const data = await record();
  for (const copy of data.versions[1].cloudflare) delete copy.leadStoreLink;
  await writeFile(join(stateDir, SITE, 'record.json'), `${JSON.stringify(data, null, 2)}\n`);

  await assert.rejects(publisher.makeLive(2), /and its form would reach the real lead store "lead-store": a copy of it went up before drafts were kept off the store\./);
  logs.length = 0;
  const again = await publisher.publish(folder, { draftForPreview: true });
  assert.equal(again.leadStore.linked, undefined, 'a copy that went up with the link is not called unlinked');
  assert.ok(logs.some((line) => /A copy of it went up before drafts were kept off the lead store, and is linked to the lead store "lead-store": once the Worker has the store's token, an enquiry sent from that copy's form is kept in the real store\./.test(line)), logs.join('\n'));
  await searched();
});

test('the step run while a draft is the newest version: the token is set, the draft still reaches no store, and the real version goes live with it', async (t) => {
  const { publisher, store, work, run, submit, versions, attachDomain, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  const draft = await publisher.publish(await draftBuild(work), { draftForPreview: true });
  assert.deepEqual(versions().at(-1).bindings, [ASSETS]);

  // Cloudflare makes the secret's version from the newest one, the draft.
  const set = await run();
  assert.equal(set.nextLive, 1, 'the version to make live is the newest that can go live, not the draft');
  assert.deepEqual(versions().at(-1).bindings.map(({ type, name }) => ({ type, name })), [ASSETS, SECRET]);
  // Neither the draft nor the copy of it that holds the secret is linked.
  assert.equal((await submit(draft.previewUrl)).status, 503);
  assert.deepEqual(store.allLeads(), []);
  assert.deepEqual(store.refused, []);
  // The draft is still never made live.
  await assert.rejects(publisher.makeLive(2), /is a draft/);

  const live = await publisher.makeLive(1);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.deepEqual(versions().at(-1).bindings.map((binding) => (binding.type === 'secret_text' ? SECRET : binding)), [ASSETS, LINK, SECRET]);
  assert.equal((await submit()).status, 200);
  assert.equal(store.leadsOf(SITE).length, 1);
  assert.equal((await submit(draft.previewUrl)).status, 503);
  assert.equal(store.leadsOf(SITE).length, 1);
  await searched();
});

test('what the step needs before it asks anybody anything', async (t) => {
  const ctx = await setUpStep(t);
  const { publisher, fake, store, step, run, failing, searched } = ctx;
  const quiet = () => {
    assert.deepEqual(store.calls, []);
    assert.equal(fake.calls.length, calls);
  };
  let calls = fake.calls.length;

  // A site that was never published has no Worker to set a secret on.
  await failing(run(), /^Site "sample-site" has not been published yet, as far as its record shows\..* run "publish" first, then this\. Nothing was asked of the lead store or of Cloudflare\.$/);
  quiet();

  await publisher.publish(SAMPLE_SITE);
  calls = fake.calls.length;
  // A site whose settings name no lead store has no token to set.
  const without = await storeSettings({ leadStore: undefined });
  assert.equal(without.leadStore, null);
  await failing(run({ settings: without }), /^The settings of site "sample-site" name no lead store \("leadStore"\), so there is no token to set\. Nothing was asked of the lead store or of Cloudflare\.$/);
  quiet();
  // Settings for the store that hold something named like a key are refused whole.
  await failing(step().run({ siteSettings: { ...AT_STORE, api_token: 'x' } }), /settings for the lead store/);
  await failing(step().run({ siteSettings: [AT_STORE] }), /must be one JSON object/);
  quiet();
  assert.throws(() => checkStoreSite('{"name":"x"}'), /must be one JSON object/);
  assert.equal(checkStoreSite(AT_STORE), AT_STORE);

  // The store does not have the site, and the run was given nothing to add
  // it with: Cloudflare is asked which Worker this is, the store whether it
  // has the site, and nothing is changed at either.
  await failing(run({}, {}), /^The lead store has no site "sample-site", and this run was given no settings to add it with \("--store-site <file>".*Nothing was changed at the store or at Cloudflare\.$/);
  assert.deepEqual(store.calls, [`GET /v1/admin/sites/${SITE} 404`]);
  assert.deepEqual(callLines(fake, calls), [`GET /workers/${NAME} 200`]);
  // What the store itself refuses of a new site is said in the store's words.
  await failing(run({}, { siteSettings: { name: 'No Address' } }), /^The lead store refused "add the site to the lead store" \(HTTP 422\): invalid\. The origin is the site's address, like https:\/\/www\.example\.com, and nothing after it\.$/);
  assert.equal(store.hasSite(SITE), false);
  assert.equal(await step().noted(), null);
  assert.equal(fake.inspect(NAME).versions.length, 1);

  // The address given for the store is the one that this run's calls to
  // Cloudflare go to: the admin token is sent to neither, also when the step
  // is used without the command line, which refuses that address itself.
  calls = fake.calls.length;
  store.calls.length = 0;
  const before = ctx.wire.length;
  for (const storeUrl of [fake.apiBase, new URL(fake.apiBase).origin]) {
    await failing(run({ storeUrl }), /or that is where this run's calls to Cloudflare go, so nothing was sent/);
  }
  assert.deepEqual(store.calls, []);
  assert.deepEqual(ctx.wire.slice(before).filter((entry) => entry.headers.includes(store.adminToken)), []);
  assert.deepEqual(callLines(fake, calls), [`GET /workers/${NAME} 200`, `GET /workers/${NAME} 200`]);

  // A site that the store has already is left exactly as it is.
  const theirs ={ name: 'Set Up By Somebody', origin: 'https://www.example.com', notify_to: ['them@example.com'] };
  store.addSite(SITE, theirs);
  store.calls.length = 0;
  const set = await run({}, {});
  assert.equal(set.storeSite, 'there already');
  assert.deepEqual(store.settingsOf(SITE), theirs);
  assert.deepEqual(store.calls, [`GET /v1/admin/sites/${SITE} 200`, `GET /v1/admin/sites/${SITE}/tokens 200`, `POST /v1/admin/sites/${SITE}/tokens 201`]);
  await searched();
});

test('a write token that somebody else made is in use: the step makes no second one beside it', async (t) => {
  const { publisher, fake, store, run, failing, noted, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  store.addSite(SITE);
  const theirs = store.mintByHand(SITE);
  store.mintByHand(SITE, { scope: 'manage', label: 'client' });
  const from = fake.calls.length;

  await failing(
    run(),
    new RegExp(`^The lead store already has a write token in use for site "sample-site" \\(${theirs.id}\\) that this step did not make, so it made no second one, and nothing was changed\\. If that token is set at Cloudflare, nothing is left to do here: "live" asks for it\\. If it is set nowhere, withdraw it at the store and run this again\\.$`),
  );
  assert.deepEqual(store.inUse(SITE), [theirs.id]);
  assert.equal(store.given().length, 2);
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.equal(await noted(), null);

  // Withdrawn at the store, as the refusal says, the way is free. A token
  // that only reads and deletes for the client is no token of the form's.
  store.withdrawByHand(SITE, theirs.id);
  // A run's name is looked for at the store and at Cloudflare, so only one
  // that both keep as it is will do. Refused before anything is asked for.
  await failing(run({ newRun: () => 'Two Words!' }), /^A run of "store-token" needs a name of lower-case letters, digits and "-", 40 at most\. Nothing was changed\.$/);
  assert.equal(store.given().length, 2);
  assert.equal(await noted(), null);
  const set = await run();
  assert.equal(set.token, 'set');
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  await searched();
});

test('the token that the step set is withdrawn at the store, or the site removed: the step says so and replaces nothing', async (t) => {
  const { publisher, fake, store, run, failing, noted, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const set = await run();
  const note = await noted();
  store.withdrawByHand(SITE, set.tokenId);
  const from = fake.calls.length;
  const stopped = new RegExp(
    `^The token that this step set for site "sample-site" \\(the lead store listed it as ${set.tokenId}\\) is no longer in use at the store: it was withdrawn there, or the site was removed\\. The Worker "${NAME}" still holds it, so the store refuses what a form on a version that carries it sends\\. This step sets a new site's first token and does not replace one: nothing was changed\\.`,
  );
  await failing(run(), stopped);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(store.given().length, 1);
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.deepEqual(await noted(), note);

  store.removeSite(SITE);
  await failing(run(), stopped);
  assert.equal(store.hasSite(SITE), false, 'a site that was removed is not added again behind anybody\'s back');
  await searched();
});

test('the store lists more write tokens for the site than the one the step set: the step says which, and changes nothing', async (t) => {
  const { publisher, store, logs, run, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const set = await run();
  const theirs = store.mintByHand(SITE);
  logs.length = 0;
  const again = await run();
  assert.deepEqual(again, { site: SITE, worker: NAME, leadStore: STORE, token: 'already set', changed: false, tokenId: set.tokenId, cloudflareVersionId: set.cloudflareVersionId, otherWriteTokensInUse: [theirs.id], nextLive: 1 });
  assert.match(logs[0], new RegExp(`The store has 1 more write token in use for this site that this step did not set \\(${theirs.id}\\)\\.$`));
  assert.deepEqual(store.inUse(SITE), [set.tokenId, theirs.id]);
  await searched();
});

test('the record says that copies carry a token, and the store has none in use: the step sets no "first" token over them', async (t) => {
  const { publisher, fake, store, run, failing, noted, submit, attachDomain, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  // Somebody set a token by hand, and version 1 went live carrying it.
  store.addSite(SITE);
  const theirs = store.mintByHand(SITE);
  fake.setSecret(NAME, 'LEAD_STORE_TOKEN', theirs.token);
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
  // Then the token is withdrawn at the store. The live copy still holds it.
  store.withdrawByHand(SITE, theirs.id);
  const from = fake.calls.length;
  const stopped = /^The record of site "sample-site" says that version 1 went up carrying a token for the lead store, and the lead store that this run reaches has no write token in use for the site\. Either that token was withdrawn or the site removed there, and the form on those versions keeps nothing; or this is not the store they were set up against\. This step sets a new site's first token and does not replace one: nothing was changed at the store or at Cloudflare\./;
  await failing(run(), stopped);
  // Nothing was made, set or noted: a fresh token would have left the live
  // copy as it is, with "carried" in the record and a form that keeps nothing.
  assert.equal(store.given().length, 1);
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.equal(await noted(), null);
  // The same at a store that does not have the site at all: it is not added.
  store.removeSite(SITE);
  await failing(run(), stopped);
  assert.equal(store.hasSite(SITE), false);
  await searched();
});

test('a copy that went up after the token was set went up without it: the step says that the chain is broken, and makes no second token', async (t) => {
  const { publisher, fake, store, run, failing, connect, noted, submit, attachDomain, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  attachDomain();
  const set = await run();
  const note = await noted();
  // The next upload comes back without the secret: Cloudflare did not carry
  // it. "live" stops, and says to set the token.
  const without = cutWhere(isNewVersion, async (send) => {
    const response = await send();
    const body = await response.json();
    body.result.bindings = body.result.bindings.filter((binding) => binding.name !== 'LEAD_STORE_TOKEN');
    return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
  }, { times: 1 });
  await assert.rejects(connect({ fetch: without.fetch }).makeLive(1), /Version 1 was not made live/);
  // The step does not answer "already set" to that: the two would point at
  // each other for ever.
  const from = fake.calls.length;
  await failing(
    run(),
    new RegExp(`^The token that this step set for site "sample-site" is in use at the lead store \\(${set.tokenId}\\), and yet Cloudflare's answer for the copy that went up last, of version 1, lists that copy's bindings without it\\. Either the secret is no longer at Cloudflare, or Cloudflare's answers do not list a secret that a version holds: this step cannot tell which\\. Versions that went up before may still hold the token, so it was not withdrawn; and this step sets no second token beside one that is in use, so nothing was changed\\.`),
  );
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  assert.deepEqual(await noted(), note);
  // Here the secret was there all along, and the next upload shows it: the
  // step is content again.
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await run()).token, 'already set');
  assert.equal((await submit()).status, 200);
  await searched();
});

test('a version that names no lead store went up after the token was set: the step does not answer "already set" to the "live" that it stops', async (t) => {
  const { publisher, fake, store, run, failing, connect, noted, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const set = await run();
  const note = await noted();
  // The site's settings name no lead store for one publish. That upload asks
  // Cloudflare for no token, so the token is not in it, and the record has no
  // note of a token for its copy.
  const without = await storeSettings({ leadStore: undefined });
  const two = await connect({ settings: without }).publish(SAMPLE_SITE);
  assert.equal(two.version, 2);
  assert.equal(two.leadStore, undefined);
  assert.deepEqual(fake.inspect(NAME).versions.at(-1).bindings.filter((binding) => binding.name === SECRET.name), []);
  // "live" of the version with the store asks for the token, is told that
  // there is none to carry, records no copy, and says to set the token.
  await assert.rejects(publisher.makeLive(1), /Version 1 was not made live: its form could keep no enquiry/);
  const from = fake.calls.length;
  await failing(run(), new RegExp(`^The token that this step set for site "sample-site" is in use at the lead store \\(${set.tokenId}\\), and yet the copy that went up last, of version 2, went up with settings that name no lead store, so without the token\\. Cloudflare carries a secret from the most recent upload only\\. Versions that went up before may still hold the token, so it was not withdrawn; and this step sets no second token beside one that is in use, so nothing was changed\\.`));
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  assert.deepEqual(await noted(), note);
  await searched();
});

test('the newest version names no lead store: the step does not say that "live" of that version carries the token', async (t) => {
  const { publisher, logs, store, run, connect, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  const without = await storeSettings({ leadStore: undefined });
  assert.equal((await connect({ settings: without }).publish(SAMPLE_SITE)).version, 2);
  logs.length = 0;
  const set = await run();
  assert.equal(set.token, 'set');
  assert.equal(set.nextLive, 2);
  const says = /Version 2, the newest, went up with settings that name no lead store, so "live 2" would carry no token: publish the build again with the settings that name the store, then run "live" for the new version\.$/;
  assert.match(logs.at(-1), says);
  assert.doesNotMatch(logs.at(-1), /carries the token, and goes live/);
  logs.length = 0;
  assert.equal((await run()).token, 'already set');
  assert.match(logs.at(-1), says);
  assert.doesNotMatch(logs.at(-1), /If "live 2" stops/);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  await searched();
});

test('a Worker made anew under the same name is not handed the site\'s token', async (t) => {
  const { publisher, fake, store, run, failing, noted, searched } = await setUpStep(t);
  await publisher.publish(SAMPLE_SITE);
  fake.removeWorker(NAME);
  fake.addWorker(NAME);
  const from = fake.calls.length;
  await failing(run(), /^A Worker named "site-sample-site" is on the Cloudflare account, but it is not the one this site's record names: its id differs, so it was made anew since\. The publisher left it alone, and nothing was changed\.$/);
  assert.deepEqual(callLines(fake, from), [`GET /workers/${NAME} 200`]);
  assert.deepEqual(store.calls, [], 'the store was not asked for a token');
  assert.equal(store.given().length, 0);
  assert.equal(fake.inspect(NAME).versions.length, 0);
  assert.equal(await noted(), null);
  await searched();
});
