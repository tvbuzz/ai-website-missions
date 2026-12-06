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
//   a call that got no answer and may still be under way: the next run waits
//   a list of versions that is not whole, or ends with a version that the
//     record does not know
//   a note left open, and the Worker gone since
//   a state that the step cannot settle, where it stops and changes nothing
//
// Every test ends with the search for the tokens (with-store-token.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callLines, localOnlyFetch, siteCopy, SAMPLE_SITE } from './helpers.js';
import { ASSETS, LINK, storeSettings } from './with-store.js';
import {
  setUpStep,
  draftBuild,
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
import { TAG_PREFIX, QUIET_MS } from '../src/store-token.js';

// A clock that is past the time in which a call that got no answer is taken
// to be still under way (QUIET_MS), so many times over.
const later = (times = 1) => () => new Date(Date.now() + times * (QUIET_MS + 60_000));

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
// The stop for a sent token whose fate cannot be told, in its two forms: a
// list that cannot be read whole, and a list with versions made since that
// the record does not know.
const NOT_WHOLE = "it has an entry that cannot be read, or two of its versions share a number, or the site's record does not say which copy went up last before the token was sent, or the list does not show that copy and every copy that went up since, each once and under the tag it went up with, with the last of them as its newest version\\. ";
const unknownVersion = (...numbers) =>
  `it shows ${numbers.length === 1 ? `a version \\(number ${numbers[0]}\\)` : `versions \\(numbers ${numbers.join(', ')}\\)`}, made after the site's last copy before the token was sent, that the site's record cannot match to a copy of its own: ${numbers.length === 1 ? 'it' : 'each'} may be a copy whose answer never came back, a version made by hand, or that run's with its tag lost\\. `;
const BY_HAND = 'The readme says what is then left to do by hand \\("Not built"\\)\\.';
// What the stop says to do: what "live" tells; or, where a copy that went up
// since may hold the token unseen, that the token is not to be withdrawn on
// the word of "live"; or, with no version that could go live, to publish.
const liveTells = (number) =>
  `"live ${number}" tells: it asks Cloudflare to carry the Worker's token into a copy of its own\\. If the version goes live with it, a token is at Cloudflare, and the next run of this step keeps this one\\. ` +
  `If "live ${number}" stops and says that there is no token to carry, the Worker's newest version holds none, and no copy of this site can get one from an older version: withdraw the token at the lead store, and the next run of this step clears its note and starts afresh\\. ` +
  `If "live ${number}" stops and says that Cloudflare's answer does not show the token, or that Cloudflare left it out, a version may hold it all the same: do not withdraw it\\. ${BY_HAND}`;
const mayHoldUnseen = (numbers, { served = false } = {}) =>
  (numbers.length === 1
    ? `A copy of version ${numbers[0]} that went up since was sent with the token asked for, and Cloudflare's answer for it does not show whether it holds one\\. It`
    : `Copies of versions ${numbers.join(', ')} that went up since were sent with the token asked for, and Cloudflare's answers for them do not show whether they hold one\\. Any of them`) +
  ` may hold this token, also if "live" says later that there is no token to carry: the token is not to be withdrawn on that\\. ${served ? 'The copy that visitors get is such a copy\\. ' : ''}${BY_HAND}`;
const PUBLISH_FIRST = "Publish the site's build with the settings that name the lead store, then run this again: it then goes by what Cloudflare answers for that copy\\.";
const cannotBeTold = ({ token, run, why, live = 1, then = liveTells(live) }) =>
  new RegExp(
    `^An earlier run of this step for site "sample-site" was cut off after the lead store had made a token \\(${token}\\), and whether Cloudflare took it cannot be told\\. Its list of the Worker's versions shows none under that run's tag \\("store-token-${run}"\\), and the list cannot be taken to show that there is none: ${why}` +
      `The token was left valid, since Cloudflare may hold it, and nothing was changed\\. ${then}$`,
  );
// A list of versions in which the run's own version has lost its tag.
const tagLostList = () => cutWhere(isVersionList, withResult((list) => list.map((version) => (String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX) ? { ...version, annotations: {} } : version))));
// An answer for a new version that leaves the token out of its bindings, and
// one that lists no bindings at all.
const blindAnswer = () => cutWhere(isNewVersion, withResult((version) => ({ ...version, bindings: version.bindings.filter((binding) => binding.name !== 'LEAD_STORE_TOKEN') })));
const muteAnswer = () => cutWhere(isNewVersion, withResult(({ bindings: _gone, ...version }) => version));
const patches = (fake, from = 0) => callLines(fake, from).filter((line) => line.startsWith('PATCH '));
const tagsOf = (ctx) => ctx.versions().map((version) => version.annotations?.['workers/tag']);

test('the store made a token and its answer was lost: the next run withdraws that token, which reached nobody, and starts afresh', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted } = ctx;
  const cut = cutWhere(isMint, 'after', { times: 1 });
  await failing(
    run({ fetch: cut.fetch }),
    /^Could not reach the lead store for "have the lead store make a write token": the connection was lost \(a test cut it\)\. Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\. Run this again: it first withdraws a token of this run that it finds at the store, then starts afresh\. If it finds none, it waits until five minutes have passed since the store was asked, in case that call is still under way\.$/,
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
  const note = await noted();
  assert.equal(note.open.step, 'minting');
  // No answer came, so the call may still be under way: a token that it
  // makes after this run made another would be a second one valid. Until the
  // quiet time is over, a run makes none.
  const until = new Date(Date.parse(note.open.at) + QUIET_MS).toISOString();
  await failing(
    run(),
    new RegExp(`^An earlier run of this step for site "sample-site" asked the lead store for a token a short while ago, and no answer was noted\\. The store lists no token of that run, and the call may still be under way: no new token is made beside one that may yet appear\\. Nothing was changed\\. Run this again after ${until.replace(/\./g, '\\.')}\\.$`),
  );
  assert.equal(store.given().length, 0);
  assert.deepEqual(await noted(), note);
  logs.length = 0;
  const set = await run({ clock: later() });
  assert.equal(logs[0], 'An earlier run of this step was cut off while it asked the lead store for a token. The store made none.');
  assert.equal(store.given().length, 1);
  await endsWell(ctx, set.tokenId);
});

test('an answer that is not the store\'s own says nothing of what the store does: the call is not taken to be over, and the next run waits', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted } = ctx;
  // What a gateway gives in a server's place, with or without the store's
  // word; a server error with no word of the store's; and a yes that holds
  // no token: each may be from whatever stands in front of the store.
  const answers = [
    () => storeSays(504, 'failed', 'Gateway time-out'),
    () => storeSays(502, 'failed', 'Bad gateway'),
    () => storeSays(503, 'not_configured', 'Unavailable'),
    () => storeSays(408, 'failed', 'Request time-out'),
    () => storeSays(520, 'failed', 'Unknown error'),
    () => new Response('<html>Internal error</html>', { status: 500, headers: { 'content-type': 'text/html' } }),
    () => Response.json({ ok: true }, { status: 200 }),
  ];
  for (const [i, answer] of answers.entries()) {
    const front = cutWhere(isMint, async () => answer(), { times: 1 });
    await failing(run({ fetch: front.fetch, clock: later(i) }), /Whether the store made a token is not known\. .* If it finds none, it waits until five minutes have passed since the store was asked, in case that call is still under way\.$/);
    const note = await noted();
    assert.equal(note.open.step, 'minting');
    assert.equal(note.open.over, undefined, `answer ${i + 1}`);
    await failing(run({ clock: later(i) }), /asked the lead store for a token a short while ago, and no answer was noted\. .* Run this again after /);
    assert.equal(store.given().length, 0);
    assert.deepEqual(await noted(), note);
  }
  const set = await run({ clock: later(answers.length) });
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
  // The answer that could not be used said nothing of the store's own, so
  // that call is not taken to be over, and a run that finds no token waits.
  assert.equal((await noted()).open.over, undefined);
  await failing(run(), /asked the lead store for a token a short while ago, and no answer was noted\. .* Run this again after /);
  const again = await failing(run({ fetch: loud.fetch, clock: later() }), /^The lead store refused "have the lead store make a write token" \(HTTP 500\): failed\. Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\. Run this again: it first withdraws a token of this run that it finds at the store, then starts afresh\.$/);
  // The store itself answered, in its own word, so that call is over, and
  // the next run does not wait for it.
  assert.equal((await noted()).open.over, true);
  assert.equal(holds(errorText(again), store.given()[1]), false);
  assert.equal(store.inUse(SITE).length, 1);
  // "failed" is a word of the store's own. A word that is not on the list of
  // those is not repeated at all, for the one call whose answer holds a token.
  store.withdrawByHand(SITE, store.inUse(SITE)[0]);
  const odd = cutWhere(isMint, async (send) => {
    await (await send()).arrayBuffer();
    return Response.json({ ok: false, error: 'a_word_that_is_not_the_stores' }, { status: 500 });
  }, { times: 1 });
  await failing(run({ fetch: odd.fetch, clock: later() }), /^The lead store refused "have the lead store make a write token" \(HTTP 500\)\. Whether the store made a token is not known\./);
  assert.equal((await noted()).open.over, undefined, 'an answer without a word of the store\'s own does not say that the call is over');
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
  // A clock that moves on with every look, to see when the note is dated.
  const start = Date.now();
  const times = [];
  const clock = () => {
    times.push(new Date(start + times.length).toISOString());
    return new Date(times.at(-1));
  };
  let looksBeforeMint = null;
  const seen = cutWhere(isMint, (send) => {
    looksBeforeMint = times.length;
    return send();
  }, { inner: cut.fetch });
  await failing(
    run({ fetch: seen.fetch, clock }),
    /^Could not reach Cloudflare.*Whether Cloudflare took the token is not known\. It was left valid at the lead store \([0-9a-f]{12}\), so that a form works if it did arrive, and no second one will be made beside it\. Run this again: it asks Cloudflare for the Worker's versions first and keeps the token if this run's version is among them\. If it is not, it waits until five minutes have passed since the token was sent, in case that call is still under way or its version not yet listed, and only then withdraws it and starts afresh\.$/,
  );
  const [first] = store.inUse(SITE);
  assert.equal(store.inUse(SITE).length, 1, 'the token is left valid until its fate is known');
  const open = (await noted()).open;
  assert.deepEqual(open, { run: open.run, label: `go-live ${open.run}`, step: 'sending', at: open.at, uploads: 1, store: ctx.storeMark, tokenId: first });
  assert.equal(fake.inspect(NAME).versions.length, 1);
  // The note is dated when the token was sent, after the store had made it:
  // the quiet time runs from the call that it is about.
  assert.ok(looksBeforeMint !== null && times.indexOf(open.at) >= looksBeforeMint, 'the note of a sent token is dated after the store was asked');

  // No answer came, so the call may still be under way. A token that is
  // withdrawn now and arrives after would sit in the Worker's newest
  // version, where "live" would carry it. Until the quiet time is over, the
  // token is neither withdrawn nor joined by a second one.
  const until = new Date(Date.parse(open.at) + QUIET_MS).toISOString();
  await failing(
    run(),
    new RegExp(`^An earlier run of this step for site "sample-site" sent a token to Cloudflare a short while ago \\(${first}\\), and no answer was noted\\. Cloudflare's list of the Worker's versions shows no version of that run, and the call may still be under way: the token is not withdrawn on that, and no second one is made beside it\\. Nothing was changed\\. Run this again after ${until.replace(/\./g, '\\.')}\\.$`),
  );
  assert.deepEqual(store.inUse(SITE), [first]);
  assert.equal(store.given().length, 1);
  assert.deepEqual((await noted()).open, open);

  // A list that shows this record's own copy without its tag shows no tags:
  // it could not show the run's version under its tag either.
  const bare = cutWhere(isVersionList, withResult((list) => list.map(({ annotations: _gone, ...version }) => version)));
  await failing(run({ fetch: bare.fetch, clock: later() }), /whether Cloudflare took it cannot be told\. .* The token was left valid, since Cloudflare may hold it, and nothing was changed\./);
  assert.deepEqual(store.inUse(SITE), [first]);
  assert.deepEqual((await noted()).open, open);

  const from = fake.calls.length;
  logs.length = 0;
  const set = await run({ clock: later() });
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

test('a server error from Cloudflare with no version made: the call is not taken to be over, and the next run waits before it withdraws', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted } = ctx;
  // Cloudflare itself answers with an error and makes no version. After such
  // an answer a version may be made all the same, and not be listed yet.
  for (const [status, code, words] of [[500, 10000, 'Internal error'], [504, 0, 'Gateway time-out']]) {
    const down = cutWhere(isSetSecret, async () => cloudflareSays(status, code, words), { times: 1 });
    await failing(run({ fetch: down.fetch, clock: later(status === 500 ? 0 : 2) }), /If it is not, it waits until five minutes have passed since the token was sent, in case that call is still under way or its version not yet listed, and only then withdraws it and starts afresh\.$/);
    const [left] = store.inUse(SITE);
    assert.equal(store.inUse(SITE).length, 1);
    const note = await noted();
    assert.equal(note.open.over, undefined);
    assert.equal(note.open.tokenId, left);
    await failing(run({ clock: later(status === 500 ? 0 : 2) }), /sent a token to Cloudflare a short while ago .* Run this again after /);
    assert.deepEqual(store.inUse(SITE), [left]);
    assert.deepEqual(await noted(), note);
  }
  assert.equal(fake.inspect(NAME).versions.length, 1);
  logs.length = 0;
  const set = await run({ clock: later(4) });
  assert.match(logs[0], /It never reached Cloudflare: no version of that run is among the Worker's versions\. It was withdrawn at the store\.$/);
  assert.equal(store.given().length, 3);
  await endsWell(ctx, set.tokenId);
});

test('the fate of a token cannot be told: the step stops, leaves the token valid and changes nothing', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted, publisher, submit } = ctx;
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
  const notWhole = cannotBeTold({ token: kept, run: note.open.run, why: NOT_WHOLE });
  // While the call may still be under way, the step says to wait, whatever the list shows.
  await failing(run({ fetch: bare.fetch }), /sent a token to Cloudflare a short while ago .* Run this again after /);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);
  await failing(run({ fetch: bare.fetch, clock: later() }), notWhole);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The run's version is there, and its tag is not: the list shows a version
  // made after the token was sent that this record does not know. It may be
  // the run's, so "not under the tag" does not mean "not there".
  const tagLost = tagLostList();
  await failing(run({ fetch: tagLost.fetch, clock: later() }), cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2) }));
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The list is whole but for one entry whose number cannot be read: which
  // version is the newest cannot be told from it.
  const noNumber = cutWhere(isVersionList, withResult((list) => list.filter((version) => !String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX)).concat([{ id: '00000000-0000-4000-8000-000000000000', annotations: {} }])));
  await failing(run({ fetch: noNumber.fetch, clock: later() }), notWhole);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The run's version under the tag of the site's own copy: the tag is one
  // of the record's, and the version is none that the record sent.
  const inherited = cutWhere(isVersionList, withResult((list) => list.map((version) => (String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX) ? { ...version, annotations: { 'workers/tag': 'build-1' } } : version))));
  await failing(run({ fetch: inherited.fetch, clock: later() }), cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2) }));
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // Two versions under one number: the run's, with its tag lost, has the
  // number of the record's own copy. Which of them is the newest cannot be
  // told, so the list does not show that nothing came after that copy.
  const twins = cutWhere(isVersionList, withResult((list) => list.map((version) => (String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX) ? { ...version, number: 1, annotations: {} } : version))));
  await failing(run({ fetch: twins.fetch, clock: later() }), notWhole);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);

  // The store cannot be asked: nothing is settled either.
  const noStore = cutWhere(isTokenList, 'before');
  await failing(run({ fetch: noStore.fetch }), /^Could not reach the lead store for "list the site's tokens at the lead store"/);
  assert.deepEqual(await noted(), note);

  // What the stop says to do, followed to its end, with the tag still lost:
  // "live 1" asks Cloudflare for the token and goes live with it. The next
  // run finds a copy that carries a token, with this one the only write
  // token in use at the store, and keeps it.
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  logs.length = 0;
  const settled = await run({ fetch: tagLost.fetch, clock: later() });
  assert.equal(settled.token, 'already set');
  assert.equal(settled.tokenId, kept);
  assert.equal(logs[0], `An earlier run of this step was cut off after it had sent the token to Cloudflare. Cloudflare's list of the Worker's versions shows no version under that run's tag, and yet a copy that went up since carries a token, and this one is the only write token in use for the site at the lead store: it is taken to be the one that the copy carries. The token is kept (${kept}), and no new one was made.`);
  assert.deepEqual(await noted(), { set: { run: note.open.run, label: note.open.label, tokenId: kept, at: note.open.at, uploads: 1, cloudflareVersionId: null, shown: null, foundAfterCut: true, store: ctx.storeMark } });
  assert.equal((await submit()).status, 200, 'the live form goes on working');
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.equal(store.given().length, 1);
  assert.equal(fake.inspect(NAME).versions.filter((version) => String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX)).length, 1);
  assert.equal((await run()).token, 'already set');
  await ctx.searched();
});

test('the run\'s version has lost its tag, and "live" sends a copy whose answer does not show the token: the token is not withdrawn, then or after', async (t) => {
  // The token is at Cloudflare, in a version that the list shows without its
  // tag. "live" carries it into a copy of its own, and Cloudflare's answer
  // for that copy does not show it: "live" stops. The record's own copy is
  // then the newest version of the list, and carries no token by the record.
  // The version in between is still one that the record does not know.
  for (const [name, answerOf, stop] of [
    ['leaves the token out', blindAnswer, /Version 1 was not made live: its form could keep no enquiry\. Cloudflare made the version and left the token for the lead store "lead-store" out of it, with no refusal/],
    ['lists no bindings', muteAnswer, /Version 1 was not made live: whether its form could keep an enquiry is not known/],
  ]) {
    const ctx = await published(t);
    const { store, run, failing, noted, connect } = ctx;
    const cut = cutWhere(isSetSecret, 'after', { times: 1 });
    await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
    const [kept] = store.inUse(SITE);
    const note = await noted();
    const tagLost = tagLostList();
    const stopped = cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2) });
    await failing(run({ fetch: tagLost.fetch, clock: later() }), stopped);
    await assert.rejects(connect({ fetch: answerOf().fetch }).makeLive(1), stop, name);
    assert.equal((await ctx.record()).versions[0].cloudflare.length, 2, 'the copy that "live" sent is in the record');
    // And the stop no longer says to withdraw the token if "live" finds none
    // to carry: the copy that "live" sent may hold it, unseen.
    const after = cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2), then: mayHoldUnseen([1]) });
    for (let i = 0; i < 2; i += 1) {
      const said = await failing(run({ fetch: tagLost.fetch, clock: later() }), after);
      assert.doesNotMatch(said.message, /withdraw the token at the lead store/);
      assert.deepEqual(store.inUse(SITE), [kept], `${name}: the token that the Worker holds stays valid`);
      assert.deepEqual(await noted(), note);
    }
    assert.equal(store.given().length, 1);
    // With the tag shown, the run finds its version and keeps the token. It
    // then says, of a copy whose answer left the token out, that it cannot
    // tell more than that answer.
    if (answerOf === blindAnswer) await failing(run(), /and yet Cloudflare's answer for the copy that went up last, of version 1, lists that copy's bindings without it\./);
    else assert.equal((await run()).tokenId, kept);
    assert.equal((await noted()).set.tokenId, kept);
    assert.deepEqual(store.inUse(SITE), [kept]);
    await endsWell(ctx, kept);
  }
});

test('copies that the site sent up since do not stand in the way: with the list whole from the last copy before the token to the last of all, a token that never arrived is withdrawn', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted, publisher } = ctx;
  await publisher.publish(await siteCopy(ctx.work, 'second', { 'index.html': 'second\n' }), { message: 'Second' });
  const cut = cutWhere(isSetSecret, 'before', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [first] = store.inUse(SITE);
  const note = await noted();
  assert.equal(note.open.uploads, 2);
  // Two more builds go up since, without a token: there is none to carry.
  await publisher.publish(await siteCopy(ctx.work, 'third', { 'index.html': 'third\n' }), { message: 'Third' });
  await publisher.publish(await siteCopy(ctx.work, 'fourth', { 'index.html': 'fourth\n' }), { message: 'Fourth' });
  assert.deepEqual(tagsOf(ctx), ['build-1', 'build-2', 'build-3', 'build-4']);
  const notWhole = cannotBeTold({ token: first, run: note.open.run, why: NOT_WHOLE, live: 4 });
  // A list that shows the newest copy and not the one that went up last
  // before the token was sent: what was made between the two is not shown.
  const gap = cutWhere(isVersionList, withResult((list) => list.filter((version) => version.annotations?.['workers/tag'] !== 'build-2')));
  await failing(run({ fetch: gap.fetch, clock: later() }), notWhole);
  // A list in which that copy has another tag than it went up with.
  const retagged = cutWhere(isVersionList, withResult((list) => list.map((version) => (version.annotations?.['workers/tag'] === 'build-2' ? { ...version, annotations: { 'workers/tag': 'build-9' } } : version))));
  await failing(run({ fetch: retagged.fetch, clock: later() }), notWhole);
  // A list in which a copy that went up since has lost its tag: the list
  // does not show that copy under the tag it went up with.
  const untagged = cutWhere(isVersionList, withResult((list) => list.map((version) => (version.annotations?.['workers/tag'] === 'build-3' ? { ...version, annotations: {} } : version))));
  await failing(run({ fetch: untagged.fetch, clock: later() }), notWhole);
  // A list with a hole in the middle: a copy that went up since is not in it.
  const hole = cutWhere(isVersionList, withResult((list) => list.filter((version) => version.annotations?.['workers/tag'] !== 'build-3')));
  await failing(run({ fetch: hole.fetch, clock: later() }), notWhole);
  // A list whose numbers do not follow the order in which the copies went
  // up: the copy before the token has a higher number than the last of all.
  const renumbered = cutWhere(isVersionList, withResult((list) => list.map((version) => (version.annotations?.['workers/tag'] === 'build-2' ? { ...version, number: 9 } : version))));
  await failing(run({ fetch: renumbered.fetch, clock: later() }), notWhole);
  // A list with one more version under the number of the copy before the
  // token: it may have been made after, whatever its number says.
  const twin = cutWhere(isVersionList, withResult((list) => [...list, { ...list.find((version) => version.annotations?.['workers/tag'] === 'build-2'), id: 'a-version-made-up-for-this-test', annotations: {} }]));
  await failing(run({ fetch: twin.fetch, clock: later() }), notWhole);
  assert.deepEqual(store.inUse(SITE), [first]);
  assert.deepEqual(await noted(), note);
  // The whole list: both copies under their tags, and nothing else since.
  logs.length = 0;
  const set = await run({ clock: later() });
  assert.equal(logs[0], `An earlier run of this step was cut off after the lead store had made a token (${first}). It never reached Cloudflare: no version of that run is among the Worker's versions. It was withdrawn at the store.`);
  assert.equal(set.token, 'set');
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.deepEqual((await publisher.makeLive(4)).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await ctx.submit()).status, 200);
  await ctx.searched();
});

for (const [name, answer, reads] of [
  ['lists no bindings', muteAnswer, 'not confirmed'],
  ['lists the bindings without the token', blindAnswer, 'not set'],
]) {
  test(`a copy that went live with the word to go on without a token may hold the token unseen (Cloudflare's answer ${name}): the stop names it, not a draft that went up after it, and does not say to withdraw the token on the word of "live"`, async (t) => {
    const ctx = await published(t);
    const { store, run, failing, noted, connect, submit } = ctx;
    const cut = cutWhere(isSetSecret, 'after', { times: 1 });
    await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
    const [kept] = store.inUse(SITE);
    const note = await noted();
    // Cloudflare's answers do not show the token. "live" is told to go on
    // without it; its copy carries the token all the same, and the form works.
    const unshown = () => connect({ fetch: answer().fetch });
    const live = await unshown().makeLive(1, { withoutToken: true });
    assert.deepEqual(live.leadStore, { service: STORE, token: reads });
    assert.equal((await submit()).status, 200, 'the live copy holds the token, though no answer showed it');
    const tagLost = tagLostList();
    const stopped = (versions) => cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2), then: mayHoldUnseen(versions, { served: true }) });
    const stops = async (versions) => {
      const said = await failing(run({ fetch: tagLost.fetch, clock: later() }), stopped(versions));
      assert.doesNotMatch(said.message, /withdraw the token at the lead store/);
      assert.deepEqual(store.inUse(SITE), [kept]);
      assert.deepEqual(await noted(), note);
    };
    await stops([1]);
    // A draft goes up after it, answered in the same way. Its form keeps
    // nothing whatever its copy holds, so it is not the copy to try: the stop
    // still names version 1, the one that visitors get.
    const draft = await unshown().publish(await draftBuild(ctx.work), { draftForPreview: true });
    assert.equal(draft.version, 2);
    await stops([1]);
    // A build that is no draft goes up too: the stop names both versions.
    assert.equal((await unshown().publish(await siteCopy(ctx.work, 'third', { 'index.html': 'third\n' }), { message: 'Third' })).version, 3);
    await stops([1, 3]);
    // With the tag shown, the run finds its version and keeps the token. It
    // then says what it says of any set token whose newest copy went up with
    // an answer that lists the bindings without it.
    if (reads === 'not set') await failing(run(), /lists that copy's bindings without it\. Either the secret is no longer at Cloudflare, or Cloudflare's answers do not list a secret that a version holds/);
    else assert.equal((await run()).tokenId, kept);
    assert.equal((await noted()).set.tokenId, kept);
    assert.equal((await submit()).status, 200);
    assert.deepEqual(store.inUse(SITE), [kept]);
    assert.equal(store.given().length, 1);
    await ctx.searched();
  });
}

test('only a draft is up, and the fate of a sent token cannot be told: the stop says to publish, and the run after the publish keeps the token that the new copy carries', async (t) => {
  const ctx = await setUpStep(t);
  const { store, logs, run, failing, noted, publisher } = ctx;
  await publisher.publish(await draftBuild(ctx.work), { draftForPreview: true });
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  const note = await noted();
  const tagLost = tagLostList();
  const said = await failing(run({ fetch: tagLost.fetch, clock: later() }), cannotBeTold({ token: kept, run: note.open.run, why: unknownVersion(2), then: PUBLISH_FIRST }));
  assert.doesNotMatch(said.message, /"live \d+" tells|Not built/);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);
  // What the stop says to do: the build goes up. Its copy carries the token,
  // and the next run keeps it.
  const second = await publisher.publish(await siteCopy(ctx.work, 'second', { 'index.html': 'second\n' }), { message: 'Second' });
  assert.deepEqual(second.leadStore, { service: STORE, token: 'carried' });
  logs.length = 0;
  const settled = await run({ fetch: tagLost.fetch, clock: later() });
  assert.equal(settled.tokenId, kept);
  assert.match(logs[0], /it is taken to be the one that the copy carries\. The token is kept/);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.equal(store.given().length, 1);
  await ctx.searched();
});

test('the newest version names no lead store, and the fate of a sent token cannot be told: the stop says to publish, and after the publish it says what "live" tells', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted, publisher, connect } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [first] = store.inUse(SITE);
  const note = await noted();
  // A build goes up with settings that name no lead store: no token is
  // carried into it, and none can be carried on from it.
  const without = await storeSettings({ leadStore: undefined });
  assert.equal((await connect({ settings: without }).publish(await siteCopy(ctx.work, 'second', { 'index.html': 'second\n' }), { message: 'Second' })).version, 2);
  const tagLost = tagLostList();
  await failing(run({ fetch: tagLost.fetch, clock: later() }), cannotBeTold({ token: first, run: note.open.run, why: unknownVersion(2), then: PUBLISH_FIRST }));
  // What the stop says to do. Cloudflare has no token to carry into the new
  // copy, and the step then says what "live" for it tells.
  const third = await publisher.publish(await siteCopy(ctx.work, 'third', { 'index.html': 'third\n' }), { message: 'Third' });
  assert.deepEqual(third.leadStore, { service: STORE, token: 'not set' });
  const stopped = cannotBeTold({ token: first, run: note.open.run, why: unknownVersion(2), live: 3 });
  await failing(run({ fetch: tagLost.fetch, clock: later() }), stopped);
  const before = ctx.versions().length;
  const from = ctx.fake.calls.length;
  await assert.rejects(publisher.makeLive(3), /Version 3 was not made live: its form could keep no enquiry\. Cloudflare had no token for the lead store "lead-store" to carry into the version: the upload before it was version 2, which names no lead store, and a version that names none carries no token on\./);
  // "live" asked Cloudflare for a copy that carries the token, in this run,
  // and was refused: no version was made.
  assert.equal(callLines(ctx.fake, from).filter((line) => /^POST .*\/versions 4\d\d$/.test(line)).length, 1);
  assert.equal(ctx.versions().length, before);
  await failing(run({ fetch: tagLost.fetch, clock: later() }), stopped);
  assert.deepEqual(store.inUse(SITE), [first]);
  assert.deepEqual(await noted(), note);
  // So the token is withdrawn by hand, and the next run sets a fresh one.
  store.withdrawByHand(SITE, first);
  logs.length = 0;
  const set = await run({ fetch: tagLost.fetch, clock: later() });
  assert.equal(set.token, 'set');
  assert.notEqual(set.tokenId, first);
  assert.deepEqual((await publisher.makeLive(3)).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await ctx.submit()).status, 200);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  await ctx.searched();
});

test('a note of a sent token that does not hold its count of uploads: neither the list nor a later copy is read for it, and the token stays', async (t) => {
  const ctx = await published(t);
  const { store, run, failing, noted, publisher, submit } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  // No run of this step writes such a note: it is made here, in the record.
  const at = join(ctx.stateDir, SITE, 'record.json');
  const record = JSON.parse(await readFile(at, 'utf8'));
  delete record.storeToken.open.uploads;
  await writeFile(at, `${JSON.stringify(record, null, 2)}\n`);
  const note = await noted();
  assert.equal('uploads' in note.open, false);
  const stopped = new RegExp(
    `^An earlier run of this step for site "sample-site" was cut off after the lead store had made a token \\(${kept}\\), and whether Cloudflare took it cannot be told\\. Its list of the Worker's versions shows none under that run's tag \\("store-token-${note.open.run}"\\), and that run's note does not say how many copies the site had sent up when the token went out, so neither the list nor a later copy can be read for it\\. The token was left valid, since Cloudflare may hold it, and nothing was changed\\. ${BY_HAND}$`,
  );
  // A list that shows the site's copy and no version of the run: with the
  // count, this would read as "never arrived", and the token be withdrawn.
  const partial = cutWhere(isVersionList, withResult((list) => list.filter((version) => !String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX))));
  await failing(run({ fetch: partial.fetch, clock: later() }), stopped);
  // Nor is the token kept on the strength of a later copy that carries one.
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  await failing(run({ fetch: partial.fetch, clock: later() }), stopped);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.deepEqual(await noted(), note);
  // The run's version under its tag settles it, as for any note.
  assert.equal((await run()).tokenId, kept);
  assert.equal((await submit()).status, 200);
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.equal(store.given().length, 1);
  await ctx.searched();
});

test('a version made by hand after a token that never arrived: "live" says that there is no token to carry, the token is withdrawn by hand, and the next run starts afresh', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, noted, publisher, settings } = ctx;
  const cut = cutWhere(isSetSecret, 'before', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [first] = store.inUse(SITE);
  const note = await noted();
  // Somebody makes a version with Cloudflare's own tool: no tag of ours, and
  // no token in it.
  const worker = (await ctx.record()).worker.id;
  const byHand = await localOnlyFetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/workers/${worker}/versions/latest`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/merge-patch+json' },
    body: JSON.stringify({ env: { LEAD_STORE_TOKEN: null } }),
  });
  assert.equal(byHand.status, 200);
  assert.equal(fake.inspect(NAME).versions.length, 2);
  // That version may be the run's with its tag lost, for all the list shows.
  await failing(run({ clock: later() }), cannotBeTold({ token: first, run: note.open.run, why: unknownVersion(2) }));
  // A second one by hand: the stop names both.
  const again = await localOnlyFetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/workers/${worker}/versions/latest`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${ctx.key}`, 'content-type': 'application/merge-patch+json' },
    body: JSON.stringify({ env: { LEAD_STORE_TOKEN: null } }),
  });
  assert.equal(again.status, 200);
  const stopped = cannotBeTold({ token: first, run: note.open.run, why: unknownVersion(2, 3) });
  await failing(run({ clock: later() }), stopped);
  assert.deepEqual(store.inUse(SITE), [first]);
  // "live 1" tells: Cloudflare has no token to carry, nothing goes up, and
  // the list is as it was. The step stops as before, as often as it is run.
  await assert.rejects(publisher.makeLive(1), /Version 1 was not made live: its form could keep no enquiry\. The Worker "site-sample-site" has no token for the lead store "lead-store", so Cloudflare had none to carry into the version\./);
  assert.equal(fake.inspect(NAME).versions.length, 3);
  await failing(run({ clock: later() }), stopped);
  assert.deepEqual(store.inUse(SITE), [first]);
  assert.deepEqual(await noted(), note);
  // So the token is withdrawn by hand, as the stop says, and the next run
  // clears the note and sets a fresh one.
  store.withdrawByHand(SITE, first);
  logs.length = 0;
  const set = await run({ clock: later() });
  assert.equal(logs[0], `An earlier run of this step was cut off after the lead store had made a token (${first}). That token is no longer in use at the store, so there is nothing of it to settle.`);
  assert.equal(set.token, 'set');
  assert.notEqual(set.tokenId, first);
  await endsWell(ctx, set.tokenId);
});

test('the list shows no version of the run, and a copy that went up since carries a token: the token is kept if it is the only one in use, and with another in use the step stops', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted, publisher, submit } = ctx;
  const cut = cutWhere(isSetSecret, 'after', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [kept] = store.inUse(SITE);
  const note = await noted();
  assert.deepEqual((await publisher.makeLive(1)).leadStore, { service: STORE, token: 'carried' });
  // The list shows this site's copies and not the run's version.
  const partial = cutWhere(isVersionList, withResult((list) => list.filter((version) => !String(version.annotations?.['workers/tag']).startsWith(TAG_PREFIX))));
  // Somebody made a second write token by hand since: which of the two the
  // copy carries cannot be told, and neither is withdrawn.
  const other = store.mintByHand(SITE).id;
  const third = store.mintByHand(SITE).id;
  await failing(
    run({ fetch: partial.fetch, clock: later() }),
    new RegExp(`the lead store has 2 more write tokens in use for the site \\((${other}, ${third}|${third}, ${other})\\), so which one the copy carries cannot be told\\. All were left valid, since a copy may hold any of them, and nothing was changed\\. Withdraw at the lead store those that are set nowhere, and run this again\\.$`),
  );
  assert.deepEqual(store.inUse(SITE).sort(), [kept, other, third].sort());
  store.withdrawByHand(SITE, third);
  await failing(
    run({ fetch: partial.fetch, clock: later() }),
    new RegExp(`^An earlier run of this step for site "sample-site" was cut off after the lead store had made a token \\(${kept}\\), and what happened to it cannot be told: Cloudflare's list of the Worker's versions shows none under that run's tag, a copy that went up since carries a token, and the lead store has another write token in use for the site \\(${other}\\), so which one the copy carries cannot be told\\. Both were left valid, since a copy may hold either, and nothing was changed\\. Withdraw at the lead store the one that is set nowhere, and run this again\\.$`),
  );
  assert.deepEqual(store.inUse(SITE).sort(), [kept, other].sort());
  assert.deepEqual(await noted(), note);
  // While the call may still be under way, nothing is settled on a copy either.
  store.withdrawByHand(SITE, other);
  await failing(run({ fetch: partial.fetch }), /sent a token to Cloudflare a short while ago .* Run this again after /);
  assert.deepEqual(await noted(), note);
  logs.length = 0;
  const settled = await run({ fetch: partial.fetch, clock: later() });
  assert.equal(settled.token, 'already set');
  assert.equal(settled.tokenId, kept);
  assert.equal(settled.cloudflareVersionId, null);
  assert.match(logs[0], /this one is the only write token in use for the site at the lead store: it is taken to be the one that the copy carries\. The token is kept/);
  assert.equal((await noted()).set.foundAfterCut, true);
  assert.equal((await submit()).status, 200, 'the live form goes on working');
  assert.deepEqual(store.inUse(SITE), [kept]);
  assert.equal(store.given().length, 3);
  await ctx.searched();
});

test('a token that was withdrawn by hand while its fate was open is not settled against Cloudflare: the note is dropped and a fresh one is set', async (t) => {
  const ctx = await published(t);
  const { store, logs, run, failing, noted } = ctx;
  const cut = cutWhere(isSetSecret, 'before', { times: 1 });
  await failing(run({ fetch: cut.fetch }), /Whether Cloudflare took the token is not known/);
  const [first] = store.inUse(SITE);
  const note = await noted();
  store.withdrawByHand(SITE, first);
  // The call that carried it may still be under way. If it landed after a
  // fresh token was set, the Worker's newest version would hold the one that
  // was withdrawn: so nothing new goes out before that call is over.
  const until = new Date(Date.parse(note.open.at) + QUIET_MS).toISOString();
  await failing(
    run(),
    new RegExp(`^An earlier run of this step for site "sample-site" sent a token to Cloudflare a short while ago \\(${first}\\), and no answer was noted\\. That token is no longer in use at the lead store, and the call that carried it may still be under way: no new token is sent to Cloudflare while the old one may yet arrive after it\\. Nothing was changed\\. Run this again after ${until.replace(/\./g, '\\.')}\\.$`),
  );
  assert.equal(store.given().length, 1);
  assert.deepEqual(await noted(), note);
  logs.length = 0;
  const set = await run({ clock: later() });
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

test('a list of versions that is cut short of the site\'s last copy is not taken to show that the run\'s version is not there', async (t) => {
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
    run({ fetch: oldest.fetch, clock: later() }),
    cannotBeTold({ token: kept, run: note.open.run, why: NOT_WHOLE, live: 2 }),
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
      new RegExp(
        `^An earlier run of this step for site "sample-site" was cut off, and it had asked another lead store than the one this run reaches \\(another database, or another address\\)\\. What it left open \\(a token with the label "${note.open.label}"${where === isMint ? ', if that store made one' : `, which that store lists as ${left}`}\\) can be settled at that store only: run this again the way that reaches that store\\. ` +
          `If the store itself has moved, this ends by hand, as the readme says \\("Not built"\\)\\. Nothing was asked of the store reached now, and nothing was changed\\.$`,
      ),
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
      new RegExp(`^The token that this step set for site "sample-site" \\(${set.tokenId}\\) is not in use at the lead store that this run reaches, and that is not the store the token was made at \\(another database, or another address\\)\\. Run this the way that reaches that store\\. Nothing was changed at the store reached now or at Cloudflare\\.$`),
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
  const { store, logs, run, failing, noted } = ctx;
  const without = cutWhere(isSetSecret, withResult((version) => ({ ...version, bindings: version.bindings.filter((binding) => binding.name !== 'LEAD_STORE_TOKEN') })), { times: 1 });
  logs.length = 0;
  const set = await run({ fetch: without.fetch });
  assert.equal(set.token, 'set');
  assert.equal(set.shownByCloudflare, false);
  assert.equal((await noted()).set.shown, false);
  assert.match(logs.at(-1), /Cloudflare made the version \([0-9a-f-]{36}\), and the bindings that its answer lists for it do not hold LEAD_STORE_TOKEN\. That is not what Cloudflare's own tool expects of the call\. The token was kept, since the version may hold it all the same: "live" asks for it, and stops if its own copy does not show it\. If it stops so, either the secret is not at Cloudflare or Cloudflare's answers do not list a secret that a version holds, and the readme says what is left to do by hand \("Not built"\)\. Run "live 1"/);
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  // A second run makes no second token beside it.
  assert.equal((await run()).token, 'already set');
  assert.equal(store.given().length, 1);

  // If Cloudflare's answers never list the secret, the answer for the copy
  // that "live" sends leaves it out too: "live" stops, and the step says
  // what it can and cannot tell, with the token left as it is.
  const blind = cutWhere(isNewVersion, withResult((version) => ({ ...version, bindings: version.bindings.filter((binding) => binding.name !== 'LEAD_STORE_TOKEN') })), { times: 1 });
  await assert.rejects(ctx.connect({ fetch: blind.fetch }).makeLive(1), /Version 1 was not made live/);
  await failing(
    run(),
    new RegExp(`^The token that this step set for site "sample-site" is in use at the lead store \\(${set.tokenId}\\), and yet Cloudflare's answer for the copy that went up last, of version 1, lists that copy's bindings without it\\. Either the secret is no longer at Cloudflare, or Cloudflare's answers do not list a secret that a version holds: this step cannot tell which\\. Versions that went up before may still hold the token, so it was not withdrawn; and this step sets no second token beside one that is in use, so nothing was changed\\.`),
  );
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
  assert.equal(store.given().length, 1);
  // With an answer that lists it, "live" goes through.
  await endsWell(ctx, set.tokenId);
});

test('the secret is taken out at Cloudflare after the step set it: "live" stops, and the step\'s answer says what that means, each time', async (t) => {
  const ctx = await published(t);
  const { fake, store, logs, run, failing, publisher, noted, settings } = ctx;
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
  // A build that is published then goes up without a token, after
  // Cloudflare refused to carry one. That the record shows, and the step
  // says which case it met: not "Cloudflare's answers may not list it".
  await publisher.publish(await siteCopy(ctx.work, 'second', { 'index.html': 'second\n' }), { message: 'Second' });
  await failing(
    run(),
    new RegExp(`^The token that this step set for site "sample-site" is in use at the lead store \\(${set.tokenId}\\), and yet Cloudflare refused to carry a token into the copy that went up last, of version 2: it said that the Worker had none\\. So the secret was not in the Worker's newest version then: it never arrived at Cloudflare, it was taken out there, or a version that this record does not know went up without it\\. Versions that went up before may still hold the token, so it was not withdrawn; and this step sets no second token beside one that is in use, so nothing was changed\\. The readme says what is left to do by hand \\("Not built"\\)\\.$`),
  );
  assert.deepEqual(store.inUse(SITE), [set.tokenId]);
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
    await failing(run(), /no new token is sent to Cloudflare while the old one may yet arrive after it\. Nothing was changed\. Run this again after /);
    assert.deepEqual(await noted(), note);
    logs.length = 0;
    await failing(run({ clock: later() }), /it is not the one this site's record names/);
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
