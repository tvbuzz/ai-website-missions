// The step "store-token" stopped halfway, at every place where it can stop.
//
// Each case ends in a state that a second run puts right, but for a Worker
// that has no version, or that is gone or replaced, where no run of this
// step can. In each of them, before and after that second run, at most one
// write token of the site is valid at the store: no second token is left valid by mistake, and
// none that Cloudflare may hold is withdrawn.
//
//   the site added to the store, but the secret not set
//     the store's answer with the token is lost           (made, or not made)
//     the store refuses to make a token
//     Cloudflare refuses the secret                        (and the withdrawal fails too)
//     the call to Cloudflare is lost before it arrives
//   the secret set, and nobody told
//     Cloudflare's answer is lost, or comes back as a server error
//     Cloudflare's answer breaks off, or repeats the token where an id belongs
//     Cloudflare is busy: the secret is not sent a second time
//   an answer that is not what the step expects
//     no bindings listed; the secret under another type; bindings listed
//     without the secret (and the withdrawal fails too)
//   a note left open, and the Worker gone since
//   a state that the step cannot settle, where it stops and changes nothing
//
// Every test ends with the search for the tokens (with-store-token.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callLines, localOnlyFetch, siteCopy, SAMPLE_SITE } from './helpers.js';
import { ASSETS, LINK } from './with-store.js';
import {
  setUpStep,
  cutWhere,
  withResult,
  cloudflareSays,
  storeSays,
  holds,
  errorText,
  isSetSecret,
  isVersionList,
  isNewVersion,
  isMint,
  isWithdraw,
  isTokenList,
  SECRET,
  SITE,
  STORE,
  NAME,
} from './with-store-token.js';
import { startFakeLeadStore } from './fake-lead-store.js';
import { TAG_PREFIX } from '../src/store-token.js';

// A site published once, with nothing set yet.
async function published(t) {
  const ctx = await setUpStep(t);
  await ctx.publisher.publish(SAMPLE_SITE);
  ctx.attachDomain();
  ctx.logs.length = 0;
  return ctx;
}
// The end of every case: "live" picks the token up and the form keeps an
// enquiry, with exactly one write token valid at the store.
async function endsWell(ctx, tokenId) {
  const live = await ctx.publisher.makeLive(1);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  const before = ctx.store.leadsOf(SITE).length;
  assert.equal((await ctx.submit()).status, 200);
  assert.equal(ctx.store.leadsOf(SITE).length, before + 1);
  assert.deepEqual(ctx.store.inUse(SITE), [tokenId]);
  assert.deepEqual(ctx.store.refused, []);
  await ctx.searched();
}
const patches = (fake, from = 0) => callLines(fake, from).filter((line) => line.startsWith('PATCH '));
const tagsOf = (ctx) => ctx.versions().map((version) => version.annotations?.['workers/tag']);

test('the store made a token and its answer was lost: the next run withdraws that token, which reached nobody, and starts afresh', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted } = ctx;
  const cut = cutWhere(isMint, 'after', { times: 1 });
  await failing(
    run({ fetch: cut.fetch }),
    /^Could not reach the lead store for "have the lead store make a write token": the connection was lost \(a test cut it\)\. Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\. Run this again: it first withdraws a token of this run that it finds at the store, then starts afresh\.$/,
  );
  // The state it stopped in: the site is at the store with one valid token
  // that nobody holds, nothing went to Cloudflare, and the record says what
  // the run was doing.
  const [orphan] = store.inUse(SITE);
  assert.equal(store.inUse(SITE).length, 1);
  assert.deepEqual(patches(fake), []);
  const open = (await noted()).open;
  assert.deepEqual(await noted(), { open: { run: open.run, label: `go-live ${open.run}`, step: 'minting', at: open.at, uploads: 1, store: ctx.storeMark } });
  assert.equal(store.tokensOf(SITE)[0].label, open.label);
  // "live" is where it was: it stops.
  await assert.rejects(ctx.publisher.makeLive(1), /its form could keep no enquiry/);

  logs.length = 0;
  const set = await run();
  assert.equal(set.token, 'set');
  assert.equal(set.storeSite, 'there already');
  assert.notEqual(set.tokenId, orphan);
  assert.deepEqual(store.tokensOf(SITE).map(({ id, revoked }) => [id, revoked]), [[orphan, true], [set.tokenId, false]]);
  assert.equal(logs[0], `An earlier run of this step was cut off while the lead store made a token. That token reached nobody, so it was withdrawn at the store (${orphan}).`);
  assert.equal(patches(fake).length, 1);
  await endsWell(ctx, set.tokenId);
});

test('the request for a token never reached the store: the next run finds none and goes on', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted } = ctx;
  const cut = cutWhere(isMint, 'before', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether the store made a token is not known/);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal((await noted()).open.step, 'minting');
  logs.length = 0;
  const set = await run();
  assert.equal(logs[0], 'An earlier run of this step was cut off while it asked the lead store for a token. The store made none.');
  assert.equal(store.given().length, 1);
  await endsWell(ctx, set.tokenId);
});

test('the store answers the request for a token with something that is no token: nothing of the answer is repeated, and the next run tidies up', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted } = ctx;
  // The store makes a token, and what comes back is not its answer: an id
  // that does not belong to the token.
  const wrong = cutWhere(isMint, async (send) => {
    const body = await (await send()).json();
    return Response.json({ ...body, id: '0123456789ab' }, { status: 201 });
  }, { times: 1 });
  const stopped = await failing(run({ fetch: wrong.fetch }), /^The lead store answered the request for a write token, and its answer holds no token of the shape it gives them, with the id that belongs to it\. Whether the store made a token is not known\./);
  assert.equal(holds(errorText(stopped), store.given()[0]), false);
  assert.equal(store.inUse(SITE).length, 1);
  assert.equal((await noted()).open.step, 'minting');

  // A refusal whose text quotes a token is not repeated either.
  store.withdrawByHand(SITE, store.inUse(SITE)[0]);
  const loud = cutWhere(isMint, async (send) => {
    const body = await (await send()).json();
    return Response.json({ ok: false, error: 'failed', message: `could not show ${body.token}`, token: body.token }, { status: 500 });
  }, { times: 1 });
  const again = await failing(run({ fetch: loud.fetch }), /^The lead store refused "have the lead store make a write token" \(HTTP 500\): failed\. Whether the store made a token is not known\./);
  assert.equal(holds(errorText(again), store.given()[1]), false);
  assert.equal(store.inUse(SITE).length, 1);
  // "failed" is a word of the store's own. A word that is not on the list of
  // those is not repeated at all, for the one call whose answer holds a token.
  store.withdrawByHand(SITE, store.inUse(SITE)[0]);
  const odd = cutWhere(isMint, async (send) => {
    await (await send()).arrayBuffer();
    return Response.json({ ok: false, error: 'a_word_that_is_not_the_stores' }, { status: 500 });
  }, { times: 1 });
  await failing(run({ fetch: odd.fetch }), /^The lead store refused "have the lead store make a write token" \(HTTP 500\)\. Whether the store made a token is not known\./);
  assert.equal(store.inUse(SITE).length, 1);

  const set = await run();
  assert.equal(store.given().length, 4);
  await endsWell(ctx, set.tokenId);
});

test('the store refuses to make a token: nothing is left open, and nothing is sent to Cloudflare', async (t) => {
  const ctx = await published(t);
  const { fake, store, run, failing, noted } = ctx;
  const refused = cutWhere(isMint, async () => storeSays(403, 'forbidden', 'This token may not do that.'), { times: 1 });
  await failing(run({ fetch: refused.fetch }), /^The lead store refused "have the lead store make a write token" \(HTTP 403\): forbidden$/);
  assert.equal(store.hasSite(SITE), true, 'the site was added before the token was asked for');
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(await noted(), null);
  assert.deepEqual(patches(fake), []);
  const set = await run();
  assert.equal(set.storeSite, 'there already');
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare refuses the secret: the token is withdrawn at the store at once, and the refusal does not show it', async (t) => {
  const ctx = await published(t);
  const { fake, store, run, failing, noted, wire } = ctx;
  // The refusal quotes the request it was sent, as some do.
  const refusal = cutWhere(isSetSecret, async (_send, _input, init) => cloudflareSays(400, 10021, `Could not parse the request: ${Buffer.from(init.body).toString('utf8')}`), { times: 1 });
  const stopped = await failing(run({ fetch: refusal.fetch }), /Cloudflare did not take the token, so it was withdrawn at the lead store again \([0-9a-f]{12}\): no token of this run is valid\. Nothing is set, and nothing was made live\.$/);
  const [token] = store.given();
  // The token was in the refusal as Cloudflare sent it, and is in none of
  // what the step made of it.
  assert.equal(wire.some((entry) => entry.method === 'PATCH' && holds(entry.body, token)), true);
  assert.equal(holds(errorText(stopped), token), false);
  assert.match(stopped.message, /^Cloudflare refused "set the Worker's secret" \(HTTP 400\): 10021: Could not parse the request: \{"env":\{"LEAD_STORE_TOKEN":\{"type":"secret_text","text":"\[hidden\]"\}\}/);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(await noted(), null);
  assert.equal(fake.inspect(NAME).versions.length, 1);

  const set = await run();
  assert.equal(store.given().length, 2);
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare refuses the secret and the store cannot be reached to withdraw the token: the next run withdraws it before anything else', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted } = ctx;
  const refusal = cutWhere(isSetSecret, async () => cloudflareSays(403, 10000, 'Authentication error'));
  const down = cutWhere(isWithdraw, 'before', { inner: refusal.fetch });
  await failing(
    run({ fetch: down.fetch }),
    /Cloudflare did not take the token, so it should be withdrawn at the lead store, and that failed \(Could not reach the lead store for "withdraw a token at the lead store": the connection was lost \(a test cut it\)\): the token \([0-9a-f]{12}\) stays valid until this step runs again, which withdraws it first\. Nothing is set, and nothing was made live\.$/,
  );
  const [left] = store.inUse(SITE);
  assert.equal((await noted()).open.step, 'refused');
  assert.equal((await noted()).open.tokenId, left);

  logs.length = 0;
  const set = await run();
  assert.equal(logs[0], `An earlier run of this step had its token refused by Cloudflare and did not get to withdraw it at the lead store. It is withdrawn now (${left}).`);
  assert.notEqual(set.tokenId, left);
  assert.deepEqual(store.tokensOf(SITE).map(({ id, revoked }) => [id, revoked]), [[left, true], [set.tokenId, false]]);
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare says that the Worker has no version to add a secret to: the token is withdrawn, and the step says to publish', async (t) => {
  const ctx = await published(t);
  const { fake, store, run, failing, noted } = ctx;
  // Cloudflare has forgotten the only version, as it does with old ones.
  fake.forgetVersion(NAME, ctx.versions()[0].id);
  await failing(run(), /Please upload a version before modifying a secret.*Cloudflare did not take the token, so it was withdrawn at the lead store again \([0-9a-f]{12}\): no token of this run is valid\. Cloudflare says that the Worker "site-sample-site" has no version to add a secret to: publish the site first\. Nothing is set, and nothing was made live\.$/);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(await noted(), null);
  await ctx.searched();
});

test('the call that sets the secret never reached Cloudflare: the next run sees no version of that run, withdraws the token and sets a fresh one', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted } = ctx;
  const cut = cutWhere(isSetSecret, 'before', { times: 1 });
  await failing(
    run({ fetch: cut.fetch }),
    /^Could not reach Cloudflare.*Whether Cloudflare took the token is not known\. It was left valid at the lead store \([0-9a-f]{12}\), so that a form works if it did arrive, and no second one will be made beside it\. Run this again: it asks Cloudflare for the Worker's versions first, keeps the token if this run's version is among them, and withdraws it and starts afresh if not\.$/,
  );
  const [first] = store.inUse(SITE);
  assert.equal(store.inUse(SITE).length, 1, 'the token is left valid until its fate is known');
  const open = (await noted()).open;
  assert.deepEqual(open, { run: open.run, label: `go-live ${open.run}`, step: 'sending', at: open.at, uploads: 1, store: ctx.storeMark, tokenId: first });
  assert.equal(fake.inspect(NAME).versions.length, 1);

  const from = fake.calls.length;
  logs.length = 0;
  const set = await run();
  assert.equal(logs[0], `An earlier run of this step was cut off after the lead store had made a token (${first}). It never reached Cloudflare: no version of that run is among the Worker's versions. It was withdrawn at the store.`);
  assert.deepEqual(callLines(fake, from).map((line) => line.replace(fake.inspect(NAME).id, '<id>')), [`GET /workers/${NAME} 200`, 'GET /workers/<id>/versions 200', 'GET /workers/<id>/versions 200', 'PATCH /workers/<id>/versions/latest 200']);
  assert.notEqual(set.tokenId, first);
  assert.deepEqual(store.tokensOf(SITE).map(({ id, revoked }) => [id, revoked]), [[first, true], [set.tokenId, false]]);
  await endsWell(ctx, set.tokenId);
});

for (const [name, how] of [
  ['its answer was lost', 'after'],
  ['a server error came back in place of its answer', async (send) => { await (await send()).arrayBuffer(); return cloudflareSays(500, 10000, 'Internal error'); }],
]) {
  test(`Cloudflare took the secret and ${name}: the next run finds that run's version, keeps the token and makes no second one`, async (t) => {
    const ctx = await published(t);
    const { fake, store, logs, run, failing, noted } = ctx;
    const cut = cutWhere(isSetSecret, how, { times: 1 });
    await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known\. It was left valid at the lead store/);
    assert.equal(cut.hits(), 1, 'the call that sets a secret is sent once and never again by itself');
    const [kept] = store.inUse(SITE);
    const open = (await noted()).open;
    assert.equal(open.step, 'sending');
    // It did arrive: the secret's version is there, with the run's tag.
    assert.deepEqual(tagsOf(ctx), ['build-1', `${TAG_PREFIX}${open.run}`]);

    const from = fake.calls.length;
    logs.length = 0;
    const second = await run();
    assert.equal(second.token, 'already set');
    assert.equal(second.tokenId, kept);
    assert.equal(second.cloudflareVersionId, ctx.versions()[1].id);
    assert.equal(logs[0], `An earlier run of this step was cut off after it had sent the token to Cloudflare. Cloudflare had taken it: the version that run made is among the Worker's versions. The token is kept (${kept}), and no new one was made.`);
    assert.deepEqual(patches(fake, from), []);
    assert.equal(store.given().length, 1);
    assert.deepEqual(await noted(), { set: { run: open.run, label: open.label, tokenId: kept, at: open.at, uploads: 1, cloudflareVersionId: ctx.versions()[1].id, shown: null, foundAfterCut: true, store: ctx.storeMark } });
    await endsWell(ctx, kept);
  });
}

test('"live" run between the cut and the second run does not confuse it: the token that the live copy carries is kept', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, publisher, submit } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  // Nobody ran the step again; "live" was run instead. The token had
  // arrived, so the copy carries it and the form works.
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
  const second = await run();
  assert.equal(second.token, 'already set');
  assert.equal(second.tokenId, kept);
  assert.equal((await submit()).status, 200);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.equal(store.given().length, 1);
  await ctx.searched();
});

test('the fate of a token cannot be told: the step stops, leaves the token valid and changes nothing', async (t) => {
  const ctx = await published(t);
  const { fake, store, run, failing, noted, publisher, submit } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  const note = await noted();

  // Cloudflare cannot be asked for the versions: nothing is settled.
  const down = cutWhere(isVersionList, 'before');
  await failing(run({ fetch: down.fetch }), /^Could not reach Cloudflare/);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The list comes without any tag. It cannot show whether the run's version
  // is there, so "not there" is not read from it: Cloudflare may hold the
  // token, and it is not withdrawn.
  const bare = cutWhere(isVersionList, withResult((list) => list.map(({ annotations: _gone, ...version }) => version)));
  await failing(
    run({ fetch: bare.fetch }),
    new RegExp(`^An earlier run of this step for site "sample-site" was cut off after the lead store had made a token \\(${kept}\\), and whether Cloudflare took it cannot be told: its list of the Worker's versions does not show the copies in this site's record that went up last, each under the tag it went up with, so the list cannot be taken to show the run's version either\\. The token was left valid, since Cloudflare may hold it, and nothing was changed\\.`),
  );
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The list shows this site's copies and not the run's version, and yet a
  // copy that went up since carries a token. The two do not fit, and the
  // token that the copy may hold is not withdrawn on a guess.
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  const partial = cutWhere(isVersionList, withResult((list) => list.filter((version) => !String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX))));
  await failing(
    run({ fetch: partial.fetch }),
    new RegExp(`^An earlier run of this step for site "sample-site" was cut off after the lead store had made a token \\(${kept}\\), and what happened to it cannot be told: Cloudflare's list of the Worker's versions shows none that the run made, and yet a copy that went up since carries a token\\. The token was left valid, since a copy may hold it, and nothing was changed\\.`),
  );
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);
  assert.equal((await submit()).status, 200, 'the live form goes on working');

  // The store cannot be asked: nothing is settled either.
  const noStore = cutWhere(isTokenList, 'before');
  await failing(run({ fetch: noStore.fetch }), /^Could not reach the lead store for "list the site's tokens at the lead store"/);
  assert.deepEqual(await noted(), note);

  // With a whole list, the run settles it.
  assert.equal((await run()).tokenId, kept);
  assert.equal(store.given().length, 1);
  assert.equal(fake.inspect(NAME).versions.filter((version) => String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX)).length, 1);
  await ctx.searched();
});

test('a token that was withdrawn by hand while its fate was open is not settled against Cloudflare: the note is dropped and a fresh one is set', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing } = ctx;
  const cut = cutWhere(isSetSecret, 'before', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [first] = store.inUse(SITE);
  store.withdrawByHand(SITE, first);
  logs.length = 0;
  const set = await run();
  assert.equal(logs[0], `An earlier run of this step was cut off after the lead store had made a token (${first}). That token is no longer in use at the store, so there is nothing of it to settle.`);
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare\'s answer to the secret lists no bindings: the token is kept, the step says that it was not seen, and "live" still asks', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, noted, connect } = ctx;
  const silent = cutWhere(isSetSecret, withResult(({ bindings: _gone, ...version }) => version));
  const set = await run({ fetch: silent.fetch });
  assert.equal(set.token, 'set');
  assert.equal(set.shownByCloudflare, false);
  assert.equal((await noted()).set.shown, false);
  assert.match(logs.at(-1), /in a new version that is not live\. It was shown to nobody and is written nowhere; the store lists it as [0-9a-f]{12}\. Cloudflare's answer does not show the secret among the new version's bindings in a way that this step can read \(no list of bindings, or the name under another type\), so the secret was not seen there: "live" asks for it, and stops if a copy does not show it\. Run "live 1"/);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);

  // The warning that stands: if the answer for a new version lists no
  // bindings either, every copy reads as not confirmed, and "live" stops
  // each time. The step does not change that, and is no way past it.
  const mute = cutWhere(isNewVersion, withResult(({ bindings: _gone, ...version }) => version));
  for (let i = 0; i < 2; i += 1) await assert.rejects(connect({ fetch: mute.fetch }).makeLive(1), /Version 1 was not made live/);
  assert.equal(ctx.fake.inspect(NAME).deployments.length, 0);
  assert.equal((await run()).token, 'already set');
  // With an answer that lists them, "live" goes through.
  await endsWell(ctx, set.tokenId);
});

test('a list of versions that is cut short is not taken to show that the run\'s version is not there', async (t) => {
  // Two copies of the site are up when the token is sent. The list then
  // shows the older one under its tag, and neither the newer one nor the
  // run's version: a Cloudflare that gives the oldest versions and stops.
  const ctx = await published(t);
  const { store, run, failing, noted, publisher } = ctx;
  await publisher.publish(await siteCopy(ctx.work, 'second', { 'index.html': 'second\n' }), { message: 'Second' });
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  const note = await noted();
  assert.equal(note.open.uploads, 2);
  const oldest = cutWhere(isVersionList, withResult((list) => list.filter((version) => version.annotations?.['workers/tag'] === 'build-1')));
  await failing(
    run({ fetch: oldest.fetch }),
    new RegExp(`whether Cloudflare took it cannot be told: its list of the Worker's versions does not show the copies in this site's record that went up last, each under the tag it went up with`),
  );
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);
  // With the whole list, the run finds its version and keeps the token.
  assert.equal((await run()).tokenId, kept);
  assert.equal(store.given().length, 1);
  await ctx.searched();
});

test('a note is settled at the store it was made at: a run that is given another address asks that store nothing and keeps the note', async (t) => {
  const other = await startFakeLeadStore();
  t.after(() => other.close());
  for (const where of [isMint, isSetSecret]) {
    const ctx = await published(t);
    const { store, run, failing, noted } = ctx;
    const elsewhere = { storeUrl: other.url, env: { ...ctx.env, LEAD_STORE_ADMIN_TOKEN: other.adminToken } };
    const cut = cutWhere(where, 'after', { times: 1 });
    await failing(run({ fetch: cut.fetch }), /is not known/);
    const [left] = store.inUse(SITE);
    const note = await noted();
    assert.equal(note.open.store, ctx.storeMark);
    // The other store has no site of that name and no token: asked, it would
    // answer that there is nothing to settle, and the note would be gone
    // with a token still valid where it was made.
    other.calls.length = 0;
    await failing(
      run(elsewhere),
      /^An earlier run of this step for site "sample-site" was cut off, and it had asked a lead store at another address than the one given now\. What it left open can be settled at that store only: run this again with the address of that store\. Nothing was asked of the store given now, and nothing was changed\.$/,
    );
    assert.deepEqual(other.calls, []);
    assert.deepEqual(store.inUse(SITE), [left]);
    assert.deepEqual(await noted(), note);
    // At its own store the note is settled as ever.
    const set = await run();
    assert.deepEqual(store.inUse(SITE), [set.tokenId]);
    assert.equal(set.tokenId === left, where === isSetSecret);
    // And a token that is set is not said to be withdrawn when it is another
    // store that was asked.
    await failing(
      run(elsewhere),
      new RegExp(`^The token that this step set for site "sample-site" \\(${set.tokenId}\\) is not in use at the lead store whose address was given, and that address is not the one the token was made at\\. Run this with the address of that store\\. Nothing was changed at the store given now or at Cloudflare\\.$`),
    );
    assert.equal(other.hasSite(SITE), false);
    assert.equal(other.given().length, 0);
    await endsWell(ctx, set.tokenId);
  }
});

test('Cloudflare answers yes and lists the new version\'s bindings without the secret: the token is kept, as a run cut off there would keep it, and "live" is the proof', async (t) => {
  // The answer may leave the secret out of its list while the version holds
  // it. A token that Cloudflare may hold is not withdrawn on that.
  const ctx = await published(t);
  const { store, logs, run, noted } = ctx;
  const without = cutWhere(isSetSecret, withResult((version) => ({ ...version, bindings: version.bindings.filter((binding) => binding.name !== 'LEAD_STORE_TOKEN') })), { times: 1 });
  logs.length = 0;
  const set = await run({ fetch: without.fetch });
  assert.equal(set.token, 'set');
  assert.equal(set.shownByCloudflare, false);
  assert.equal((await noted()).set.shown, false);
  assert.match(logs.at(-1), /Cloudflare made the version \([0-9a-f-]{36}\), and the bindings that its answer lists for it do not hold LEAD_STORE_TOKEN\. That is not what Cloudflare's own tool expects of the call\. The token was kept, since the version may hold it all the same: "live" asks for it, and stops if there is none to carry\./);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  // A second run makes no second token beside it.
  assert.equal((await run()).token, 'already set');
  assert.equal(store.given().length, 1);
  await endsWell(ctx, set.tokenId);
});

test('the secret is taken out at Cloudflare after the step set it: "live" stops, and the step\'s answer says what that means, each time', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, publisher, noted, settings } = ctx;
  const set = await run();
  const note = await noted();
  // Somebody takes the secret out with Cloudflare's own tool: a new version
  // without it, which is the latest from then on. The record shows nothing.
  const worker = (await ctx.record()).worker.id;
  const out = await localOnlyFetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/workers/${worker}/versions/latest`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/merge-patch+json' },
    body: JSON.stringify({ env: { LEAD_STORE_TOKEN: null } }),
  });
  assert.equal(out.status, 200);
  // "live" asks for the token, is told that there is none to carry, records
  // no copy, and says to set the token.
  const copies = (await ctx.record()).versions[0].cloudflare.length;
  await assert.rejects(publisher.makeLive(1), /Version 1 was not made live: its form could keep no enquiry/);
  assert.equal((await ctx.record()).versions[0].cloudflare.length, copies);
  // The step has nothing in the record to see that by. It answers "already
  // set", and says in the same line what a stop of "live" then means, so that
  // the two do not send a reader round in a circle.
  for (let i = 0; i < 2; i += 1) {
    logs.length = 0;
    assert.equal((await run()).token, 'already set');
    assert.match(logs.at(-1), /Run "live 1": the version goes up once more, carries the token, and goes live\. If "live 1" stops and says that there is no token to carry, the secret is no longer at Cloudflare, which this step cannot see and does not put back: the readme says what is left to do by hand \("Not built"\)\.$/);
  }
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  assert.deepEqual(await noted(), note);
  await ctx.searched();
});

test('Cloudflare\'s answer lists the secret under a type that this step does not know: the token is kept, and said to be not seen', async (t) => {
  const ctx = await published(t);
  const { store, run, noted } = ctx;
  const other = cutWhere(isSetSecret, withResult((version) => ({ ...version, bindings: version.bindings.map((binding) => (binding.name === 'LEAD_STORE_TOKEN' ? { ...binding, type: 'secret' } : binding)) })));
  const set = await run({ fetch: other.fetch });
  assert.equal(set.token, 'set');
  assert.equal(set.shownByCloudflare, false);
  assert.equal((await noted()).set.shown, false);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare is busy (429): the secret is sent once and not again by itself, and the token is withdrawn', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted, wire } = ctx;
  const busy = cutWhere(isSetSecret, async () => cloudflareSays(429, 971, 'Please wait and consider throttling your request speed'), { times: 3 });
  await failing(run({ fetch: busy.fetch }), /^Cloudflare refused "set the Worker's secret" \(HTTP 429\).*Cloudflare did not take the token, so it was withdrawn at the lead store again/);
  assert.equal(busy.hits(), 1, 'a call that carries a secret goes out once, also when Cloudflare says to try again');
  assert.equal(wire.filter((entry) => entry.method === 'PATCH').length, 1);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(await noted(), null);
  // The next run is the second try, with a token of its own.
  const set = await run();
  assert.equal(store.given().length, 2);
  await endsWell(ctx, set.tokenId);
});

test('Cloudflare took the secret and its answer broke off while it was read, quoting the request: nothing of the token is repeated, and the next run keeps it', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted } = ctx;
  const broken = cutWhere(isSetSecret, async (send, _input, init) => {
    await (await send()).arrayBuffer();
    const said = `the connection broke after ${Buffer.from(init.body).toString('utf8')}`;
    return new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError('terminated', { cause: new Error(said) })) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }, { times: 1 });
  const stopped = await failing(run({ fetch: broken.fetch }), /^Cloudflare's answer for "set the Worker's secret" broke off: the connection broke after \{"env":\{"LEAD_STORE_TOKEN":\{"type":"secret_text","text":"\[hidden\]"\}\}.*Whether Cloudflare took the token is not known\. It was left valid at the lead store/);
  const [kept] = store.inUse(SITE);
  assert.equal(holds(errorText(stopped), store.given()[0]), false);
  assert.equal((await noted()).open.step, 'sending');
  const second = await run();
  assert.equal(second.token, 'already set');
  assert.equal(second.tokenId, kept);
  await endsWell(ctx, kept);
});

test('Cloudflare says yes and repeats the token where the version\'s id belongs: it is blanked from a yes as from a refusal, and reaches no record', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted } = ctx;
  const echo = cutWhere(isSetSecret, async (send, _input, init) => {
    const response = await send();
    const body = await response.json();
    const text = JSON.parse(Buffer.from(init.body).toString('utf8')).env.LEAD_STORE_TOKEN.text;
    body.result = { ...body.result, id: text, note: `set to ${text}` };
    body.messages = [{ code: 0, message: text }];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }, { times: 1 });
  const stopped = await failing(run({ fetch: echo.fetch }), /Whether Cloudflare took the token is not known\. It was left valid at the lead store/);
  const [kept] = store.inUse(SITE);
  assert.equal(holds(errorText(stopped), store.given()[0]), false);
  assert.equal((await noted()).open.step, 'sending');
  // The version is there under the run's tag, so the next run keeps the token.
  const second = await run();
  assert.equal(second.token, 'already set');
  assert.equal(second.tokenId, kept);
  await endsWell(ctx, kept);
});

test('the run\'s version is in Cloudflare\'s list under its tag, with an id that cannot be read: the tag is proof enough, and the token is kept', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  const noId = cutWhere(isVersionList, withResult((list) => list.map((version) => (String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX) ? { ...version, id: null } : version))));
  const second = await run({ fetch: noId.fetch });
  assert.equal(second.token, 'already set');
  assert.equal(second.tokenId, kept);
  assert.equal(second.cloudflareVersionId, null);
  assert.equal((await noted()).set.foundAfterCut, true);
  assert.deepEqual(store.inUse(SITE), [kept]);
  await endsWell(ctx, kept);
});

test('Cloudflare gives fewer versions a page than it was asked for: the list is read to its end, and a token that Cloudflare took is not withdrawn', async (t) => {
  const ctx = await published(t);
  const { store, run, failing } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  // Whatever is asked for, one version a page, oldest first.
  const stingy = cutWhere(isVersionList, async (send, input) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get('page') ?? '1');
    url.searchParams.set('page', '1');
    url.searchParams.set('per_page', '100');
    const response = await ctx.watch()(url.href, { method: 'GET', headers: { authorization: `Bearer ${ctx.key}` } });
    const body = await response.json();
    body.result = [...body.result].reverse().slice(page - 1, page);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const second = await run({ fetch: stingy.fetch });
  assert.equal(second.token, 'already set');
  assert.equal(second.tokenId, kept);
  assert.equal(stingy.hits(), 3, 'two versions, a page each, and the page that adds nothing');
  assert.deepEqual(store.inUse(SITE), [kept]);
  await endsWell(ctx, kept);
});

test('a note left open, and the Worker gone since: what only the store can settle is settled all the same', async (t) => {
  // A token that reached nobody: withdrawn, though the Worker is another now.
  {
    const ctx = await published(t);
    const { fake, store, logs, run, failing, noted } = ctx;
    const cut = cutWhere(isMint, 'after', { times: 1 });
    await failing(run({ fetch: cut.fetch }), /Whether the store made a token is not known/);
    const [orphan] = store.inUse(SITE);
    fake.removeWorker(NAME);
    fake.addWorker(NAME);
    logs.length = 0;
    await failing(run(), /it is not the one this site's record names/);
    assert.equal(logs[0], `An earlier run of this step was cut off while the lead store made a token. That token reached nobody, so it was withdrawn at the store (${orphan}).`);
    assert.deepEqual(store.inUse(SITE), []);
    assert.equal(await noted(), null);
    await ctx.searched();
  }
  // A token that Cloudflare refused and that could not be withdrawn then.
  {
    const ctx = await published(t);
    const { fake, store, run, failing, noted } = ctx;
    const refusal = cutWhere(isSetSecret, async () => cloudflareSays(403, 10000, 'Authentication error'));
    const down = cutWhere(isWithdraw, 'before', { inner: refusal.fetch });
    await failing(run({ fetch: down.fetch }), /stays valid until this step runs again/);
    assert.equal(store.inUse(SITE).length, 1);
    fake.removeWorker(NAME);
    await failing(run(), /^The Worker "site-sample-site" that this site's record names is no longer on the Cloudflare account\./);
    assert.deepEqual(store.inUse(SITE), []);
    assert.equal(await noted(), null);
    await ctx.searched();
  }
  // A token that was sent, whose fate only Cloudflare knows: it is left
  // valid, and the run says that it is there and what to do if the Worker is
  // gone for good.
  {
    const ctx = await published(t);
    const { fake, store, logs, run, failing, noted } = ctx;
    const cut = cutWhere(isSetSecret, 'before', { times: 1 });
    await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
    const [left] = store.inUse(SITE);
    const note = await noted();
    fake.removeWorker(NAME);
    fake.addWorker(NAME);
    logs.length = 0;
    await failing(run(), /it is not the one this site's record names/);
    assert.deepEqual(logs, [
      `An earlier run of this step for site "sample-site" left a token valid at the lead store (${left}) after sending it to the Worker that the site's record holds, and this run did not get as far as asking Cloudflare about it. If that Worker is gone for good, the token is set nowhere: withdraw it at the lead store, and the next run of this step clears its note.`,
    ]);
    assert.deepEqual(store.inUse(SITE), [left]);
    assert.deepEqual(await noted(), note);
    // Withdrawn by hand, as the line says: the next run clears the note,
    // though it still stops at the Worker.
    store.withdrawByHand(SITE, left);
    logs.length = 0;
    await failing(run(), /it is not the one this site's record names/);
    assert.deepEqual(logs, [`An earlier run of this step was cut off after the lead store had made a token (${left}). That token is no longer in use at the store, so there is nothing of it to settle.`]);
    assert.equal(await noted(), null);
    await ctx.searched();
  }
});

test('what each stop leaves at Cloudflare is never live, and the bindings of the site\'s own versions are as "publish" sent them', async (t) => {
  const ctx = await published(t);
  const { fake, run, failing } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /not known/);
  await run();
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  assert.deepEqual(ctx.versions()[0].bindings, [ASSETS, LINK]);
  assert.deepEqual(ctx.versions()[1].bindings.map(({ type, name }) => ({ type, name })), [ASSETS, { type: 'service', name: 'LEAD_STORE' }, SECRET]);
  assert.equal(ctx.versions().length, 2);
  await ctx.searched();
});

test('the Worker is deleted and made anew while a run waits for the store: the token goes to the old Worker\'s id, which is gone, and is withdrawn', async (t) => {
  const ctx = await published(t);
  const { fake, store, run, failing, noted } = ctx;
  const oldId = fake.inspect(NAME).id;
  let release;
  const gate = new Promise((go) => (release = go));
  const held = cutWhere(isMint, async (send) => {
    await gate;
    return send();
  });
  const waiting = failing(run({ fetch: held.fetch }), /Cloudflare did not take the token, so it was withdrawn at the lead store again/);
  while (held.hits() === 0) await new Promise((soon) => setTimeout(soon, 2));
  // The look at the Worker is done. Now somebody replaces it.
  fake.removeWorker(NAME);
  fake.addWorker(NAME);
  const from = fake.calls.length;
  release();
  await waiting;
  // The secret was addressed to the Worker by the id in the record, never by
  // its name: the Worker of that name now is another one, and got nothing.
  assert.deepEqual(callLines(fake, from), [`PATCH /workers/${oldId}/versions/latest 404`]);
  assert.notEqual(fake.inspect(NAME).id, oldId);
  assert.equal(fake.inspect(NAME).versions.length, 0);
  assert.deepEqual(store.inUse(SITE), []);
  assert.equal(await noted(), null);
  await ctx.searched();
});
