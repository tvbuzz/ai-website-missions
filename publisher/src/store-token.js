// One step, with no person in it: a new site's token for the lead store.
//
// A published site keeps an enquiry only once its own write token for the
// lead store is set at Cloudflare, as a secret of the site's Worker
// (lead-store-link.js). Somebody used to do that by hand after the first
// publish. This step does it:
//
//   1. adds the site to the lead store, if the store does not have it
//   2. has the store make a write token for it
//   3. sets that token at Cloudflare as the secret LEAD_STORE_TOKEN of the
//      site's own Worker, in a new version that is not live
//
// Then "live" picks the token up as it always did: it sends its copy once
// more, Cloudflare carries the token into it, and the version goes live with
// a form that keeps what it is sent. This step makes nothing live, sends no
// build, and is no way past the stop in "live": that stop reads the bindings
// of a copy that "live" itself sent, exactly as before.
//
// THE TOKEN is held here for the length of one run, in one variable: it
// comes out of the store's answer and goes into the body of one call to
// Cloudflare. It is never logged, returned, thrown or written: not into the
// record, not into a note, not into an error. The record keeps the token's
// id at the store (twelve characters of the hash that the store itself
// lists, from which the token cannot be had) and nothing else of it.
//
// WHAT A RUN LEAVES BEHIND WHEN IT STOPS HALFWAY. A token that is valid at
// the store and set nowhere is a spare key: the next run must not make a
// second one beside it. And a token that is set at Cloudflare must not be
// withdrawn at the store: a version keeps the token it went up with, so a
// form would fail while "live" still read "token carried". So the step
// writes down what it is about to do before it does it, in the site's own
// record (storeToken.open), and a run that finds such a note settles it
// before anything else:
//
//   the note says               the next run
//   --------------------------  ---------------------------------------------
//   "minting": the store was    withdraws any token with that run's label.
//   asked for a token, and no   No such token ever reached this step, so
//   answer was noted            none was sent to Cloudflare
//   "sending": a token came,    asks Cloudflare for the Worker's versions.
//   and Cloudflare was asked    The call that sets the secret tags its new
//   to set it; no answer was    version with the run's name: if that version
//   noted                       is there, the token is set, and it is kept;
//                               if not, it never arrived, and it is
//                               withdrawn
//   "refused": Cloudflare       withdraws that token (the withdrawal itself
//   refused the token for       had failed)
//   certain
//
// Only then, and only with no token in use at the store, a new one is made.
// So at most one token of this step is ever valid at a time, and none is made
// while the fate of an earlier one is open. A run that cannot settle a note
// (Cloudflare or the store cannot be asked) stops and changes nothing. So
// does a run that is given another store's address than the one the note
// was made at, and one whose list of versions does not show the site's own
// newest copies: "not there" is read from a whole list only. And once
// Cloudflare has made a version for the secret, the token is kept whatever
// the answer lists: whether a form works with it is for "live" to see.
//
// The step runs under the site's own lock, like "publish" and "live": two
// runs at once, or a run beside a publish, are refused. It holds the Worker
// to the record as they do, and names the Worker by its id in the two calls
// it makes about the secret, so that a Worker made anew under the same name
// is not handed this site's token.
//
// What it does not do: replace a token that works, take a token out, or
// change a site that the store already has.

import { randomBytes } from 'node:crypto';
import { openRecord } from './record.js';
import { LEAD_STORE_TOKEN_BINDING, TOKEN_CARRIED, TOKEN_NOT_SET, distrustOldCarried, tokenShownIn } from './lead-store-link.js';
import { assertSameWorker, sameWorkerAgain, certainlyNotDone } from './worker.js';
import { ADMIN_TOKEN_VARIABLE, STORE_SITE_ID, storeCertainlyRefused } from './lead-store-admin.js';
import { assertNoKeys } from './redact.js';

// The label of a token that this step has the store make: "go-live <run>".
// The store keeps a label of letters, digits, space, "." and "-".
export const LABEL_PREFIX = 'go-live ';
// The tag of the version that the secret's call makes: "store-token-<run>".
export const TAG_PREFIX = 'store-token-';

const newRunName = () => randomBytes(8).toString('hex');

// The settings of a site that the store does not have yet: one JSON object,
// as the store's readme lists it (name, origin, notify_to, offers and the
// rest). The store checks every field itself; here only that it is an object
// and holds nothing that is named like a key.
export function checkStoreSite(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The site\'s settings for the lead store must be one JSON object, like { "name": "...", "origin": "https://www.example.com", "notify_to": ["..."] }');
  assertNoKeys(raw, 'the site\'s settings for the lead store');
  return raw;
}

export function createStoreTokenStep({ settings, stateDir, client, store, clock = () => new Date(), log = () => {}, newRun = newRunName }) {
  const record = openRecord({ stateDir, site: settings.site, clock });
  const site = settings.site;
  const workerName = settings.workerName;
  const NAME = LEAD_STORE_TOKEN_BINDING;
  // Which store this run asks, as a mark that can be compared and from which
  // the address cannot be had (lead-store-admin.js). A note keeps it.
  const storeMark = typeof store.mark === 'string' ? store.mark : null;

  async function run({ siteSettings = null } = {}) {
    if (!settings.leadStore) {
      throw new Error(`The settings of site "${site}" name no lead store ("leadStore"), so there is no token to set. Nothing was asked of the lead store or of Cloudflare.`);
    }
    // The store knows a site by the same kind of id as the publisher does.
    if (!STORE_SITE_ID.test(site)) throw new Error(`Site id "${site}" is not one the lead store takes`);
    if (siteSettings !== null) checkStoreSite(siteSettings);
    const storeName = settings.leadStore.service;

    return record.withLock(async () => {
      const data = distrustOldCarried(await record.read());
      if (!data.worker || !data.versions.some((version) => version.cloudflare.length > 0)) {
        throw new Error(
          `Site "${site}" has not been published yet, as far as its record shows. The token is set on the site's own Worker, in a copy of its most recent version, so there must be one: run "publish" first, then this. ` +
            'Nothing was asked of the lead store or of Cloudflare.',
        );
      }

      const state = { ...(data.storeToken ?? {}) };
      const save = async () => {
        if (Object.keys(state).length > 0) data.storeToken = state;
        else delete data.storeToken;
        await record.write(data);
      };
      // Whether a copy that went up after a given count of uploads carries a
      // token, by the record.
      const carriedSince = (count) => data.versions.some((version) => version.cloudflare.some((copy) => (copy.order ?? 0) > count && copy.leadStoreToken === TOKEN_CARRIED));
      // What to do next, in one sentence: the newest version that can go
      // live, unless the copy that visitors get carries a token already.
      const nextLive = data.versions.filter((version) => version.draft !== true && version.cloudflare.length > 0).at(-1)?.number ?? null;
      const served = data.live ? data.versions.find((version) => version.number === data.live.number)?.cloudflare.find((copy) => copy.versionId === data.live.cloudflareVersionId) : null;
      const whatNext =
        served?.leadStoreToken === TOKEN_CARRIED
          ? 'The copy that visitors get carries a token already.'
          : nextLive === null
            ? 'Publish the site\'s build, then run "live" for its version: the version carries the token.'
            : `Run "live ${nextLive}": the version goes up once more, carries the token, and goes live.`;
      // Every copy this record sent up, by Cloudflare's id, with the tag it
      // went up under ("build-<n>", publisher.js).
      const ownTags = new Map(data.versions.flatMap((version) => version.cloudflare.map((copy) => [copy.versionId, `build-${version.number}`])));
      // Whether Cloudflare's list of versions can be taken to show a version
      // that was made after a given count of uploads: it shows the copy that
      // was the newest then, and every copy since, each under its own tag.
      const listShows = (versions, count) => {
        const underTag = new Set(versions.filter((version) => version.id !== null && version.tag !== null && ownTags.get(version.id) === version.tag).map((version) => version.id));
        const latest = data.versions.flatMap((version) => version.cloudflare).filter((copy) => (copy.order ?? 0) >= count);
        return underTag.size > 0 && latest.length > 0 && latest.every((copy) => underTag.has(copy.versionId));
      };
      const answer = (more) => ({ site, worker: workerName, leadStore: storeName, ...more });

      // The store's list of the site's tokens, read when it is first needed
      // and again after this run changed it. An empty list for a site that
      // the store does not have: its tokens went with it.
      let listed = null;
      const tokens = async () => (listed ??= (await store.listTokens(site)) ?? []);
      const inUse = async (id) => (await tokens()).some((token) => token.id === id && !token.revoked);
      const withdraw = async (id) => {
        await store.revokeToken(site, id);
        listed = null;
      };
      // Withdraws a token that Cloudflare did not take. If the store cannot
      // be asked, the note stays, as "refused", and the next run withdraws
      // the token before anything else. Answers the words for what was done.
      // The note says "refused" before the store is asked: a run that dies
      // in between leaves a note that the next run settles by withdrawing,
      // and never one that it could read as "sent, and perhaps taken".
      const takeBackToken = async (id) => {
        const before = state.open;
        state.open = { ...state.open, step: 'refused', tokenId: id };
        try {
          await save();
        } catch (error) {
          // The note could not be written, so nothing is done on it: the
          // record still says "sending", the token stays valid, and the next
          // run settles it from Cloudflare's list. What Cloudflare said is
          // not lost behind the failure of a file.
          state.open = before;
          return `it should be withdrawn at the lead store, and the site's record could not be written first (${error.message}): the token (${id}) stays valid until this step runs again, which settles it first.`;
        }
        try {
          await withdraw(id);
        } catch (error) {
          return `it should be withdrawn at the lead store, and that failed (${error.message}): the token (${id}) stays valid until this step runs again, which withdraws it first.`;
        }
        delete state.open;
        await save();
        return `it was withdrawn at the lead store again (${id}): no token of this run is valid.`;
      };

      // ---- 1. What an earlier run left open --------------------------------
      // A note that only the store can settle is settled before the Worker
      // is looked at: a token that reached nobody, or that Cloudflare
      // refused, is withdrawn also when the Worker has gone since.
      // A note is settled at the store that it was made at. A run that is
      // given another address would find none of that note's tokens there,
      // take the note for settled, and leave its token valid where it is.
      if (state.open && state.open.store !== undefined && storeMark !== null && state.open.store !== storeMark) {
        throw new Error(
          `An earlier run of this step for site "${site}" was cut off, and it had asked a lead store at another address than the one given now. What it left open can be settled at that store only: ` +
            'run this again with the address of that store. Nothing was asked of the store given now, and nothing was changed.',
        );
      }
      if (state.open && state.open.step === 'sending' && !(await inUse(state.open.tokenId))) {
        // Somebody withdrew it since, or the site was removed at the store:
        // that, too, the store alone says.
        const gone = state.open.tokenId;
        delete state.open;
        await save();
        log(`An earlier run of this step was cut off after the lead store had made a token (${gone}). That token is no longer in use at the store, so there is nothing of it to settle.`);
      }
      if (state.open && (state.open.step === 'minting' || state.open.step === 'refused')) {
        const open = state.open;
        if (open.step === 'minting') {
          // The store was asked for a token and no answer was noted: no token
          // reached that run, so none can be at Cloudflare.
          const made = (await tokens()).filter((token) => token.label === open.label && !token.revoked);
          for (const token of made) await withdraw(token.id);
          delete state.open;
          await save();
          log(
            made.length > 0
              ? `An earlier run of this step was cut off while the lead store made a token. That token reached nobody, so it was withdrawn at the store (${made.map((token) => token.id).join(', ')}).`
              : 'An earlier run of this step was cut off while it asked the lead store for a token. The store made none.',
          );
        } else {
          const was = await inUse(open.tokenId);
          if (was) await withdraw(open.tokenId);
          delete state.open;
          await save();
          log(
            was
              ? `An earlier run of this step had its token refused by Cloudflare and did not get to withdraw it at the lead store. It is withdrawn now (${open.tokenId}).`
              : `An earlier run of this step had its token refused by Cloudflare. That token is not in use at the lead store (${open.tokenId}), so there is nothing of it to settle.`,
          );
        }
      }

      // Held to its Worker before any call to Cloudflare, and the Worker of
      // that name must still be the one whose id the record holds.
      try {
        assertSameWorker(data.worker, settings);
        await sameWorkerAgain({ client, settings, recorded: data.worker });
      } catch (error) {
        if (state.open) {
          // The store was asked just now: the token is in use there.
          log(
            `An earlier run of this step for site "${site}" left a token valid at the lead store (${state.open.tokenId}) after sending it to the Worker that the site's record holds, and this run did not get as far as asking Cloudflare about it. ` +
              'If that Worker is gone for good, the token is set nowhere: withdraw it at the lead store, and the next run of this step clears its note.',
          );
        }
        throw error;
      }
      const workerId = data.worker.id;

      if (state.open) {
        const open = state.open;
        {
          // A token is valid at the store, and nobody noted whether
          // Cloudflare took it. The call that sets the secret tags the
          // version it makes with the run's name, so the Worker's own list of
          // versions says.
          const versions = await client.listVersions(workerId);
          // The tag alone says that Cloudflare took the token: a version
          // that carries it counts, also one whose id cannot be read.
          const mark = versions
            .filter((version) => version.tag === `${TAG_PREFIX}${open.run}`)
            .sort((a, b) => Number(a.id === null) - Number(b.id === null) || (b.number ?? 0) - (a.number ?? 0))[0];
          if (mark) {
            state.set = { run: open.run, label: open.label, tokenId: open.tokenId, at: open.at, uploads: open.uploads ?? 0, cloudflareVersionId: mark.id, shown: null, foundAfterCut: true, ...(open.store === undefined ? {} : { store: open.store }) };
            delete state.open;
            await save();
            log(`An earlier run of this step was cut off after it had sent the token to Cloudflare. Cloudflare had taken it: the version that run made is among the Worker's versions. The token is kept (${open.tokenId}), and no new one was made.`);
          } else if (!listShows(versions, open.uploads ?? 0)) {
            // "Not there" counts only from a list that shows tags at all, and
            // that reaches as far as the run's version would lie. The
            // publisher tags every copy it sends: the copy that was the newest
            // when the token was sent, and every copy since, must be in the
            // list under its tag. A list that is cut short, or shows no tags,
            // cannot say whether the run's version is there, and a token that
            // Cloudflare may hold is not withdrawn on that.
            throw new Error(
              `An earlier run of this step for site "${site}" was cut off after the lead store had made a token (${open.tokenId}), and whether Cloudflare took it cannot be told: its list of the Worker's versions does not show the copies in this site's record that went up last, each under the tag it went up with, so the list cannot be taken to show the run's version either. ` +
                'The token was left valid, since Cloudflare may hold it, and nothing was changed. Look at the Worker\'s versions and at the site\'s tokens at the lead store.',
            );
          } else if (carriedSince(open.uploads)) {
            // The record says that a copy carried a token since, and
            // Cloudflare's list shows no version of that run. One of the two
            // is not as this step takes it to be, and a token that a copy
            // may hold is not withdrawn on a guess.
            throw new Error(
              `An earlier run of this step for site "${site}" was cut off after the lead store had made a token (${open.tokenId}), and what happened to it cannot be told: Cloudflare's list of the Worker's versions shows none that the run made, and yet a copy that went up since carries a token. ` +
                'The token was left valid, since a copy may hold it, and nothing was changed. Look at the Worker\'s versions and at the site\'s tokens at the lead store.',
            );
          } else {
            await withdraw(open.tokenId);
            delete state.open;
            await save();
            log(`An earlier run of this step was cut off after the lead store had made a token (${open.tokenId}). It never reached Cloudflare: no version of that run is among the Worker's versions. It was withdrawn at the store.`);
          }
        }
      }

      // ---- 2. A token that this step has set -------------------------------
      if (state.set) {
        if (await inUse(state.set.tokenId)) {
          // Cloudflare carries a secret from the most recent upload only. If
          // the copy that went up last, after the token was set, went up
          // without it, the chain is broken: an upload in between named no
          // lead store, or the version that should hold the secret does not.
          const since = data.versions
            .flatMap((version) => version.cloudflare.map((copy) => ({ number: version.number, order: copy.order ?? 0, token: copy.leadStoreToken })))
            .filter((copy) => state.set.uploads !== undefined && copy.order > state.set.uploads)
            .sort((a, b) => b.order - a.order)[0];
          // A copy of a version that names no lead store has no note of a
          // token at all, and went up without one just the same.
          if (since && (since.token === TOKEN_NOT_SET || since.token === undefined)) {
            throw new Error(
              `The token that this step set for site "${site}" is in use at the lead store (${state.set.tokenId}), and yet the copy that went up last, of version ${since.number}, went up without it. ` +
                'Cloudflare carries a secret from the most recent upload only: an upload in between named no lead store, or the version that should hold the secret does not hold it. ' +
                'Versions that went up before may still hold the token, so it was not withdrawn; and this step sets no second token beside one that is in use, so nothing was changed. The readme says what is left to do by hand ("Not built").',
            );
          }
          const others = (await tokens()).filter((token) => token.scope === 'write' && !token.revoked && token.id !== state.set.tokenId);
          log(
            `The lead store's token for site "${site}" is set at Cloudflare already, as the secret ${NAME} of the Worker "${workerName}" (the store lists it as ${state.set.tokenId}). Nothing was changed, and no new token was made. ${whatNext}` +
              // "live" says to run this step when Cloudflare has no token to
              // carry. If it says so after this answer, the two would point
              // at each other for ever: the record does not show a refusal
              // of "live", so the way out is said here, each time.
              (served?.leadStoreToken === TOKEN_CARRIED || nextLive === null
                ? ''
                : ` If "live ${nextLive}" stops and says that there is no token to carry, the secret is no longer at Cloudflare, which this step cannot see and does not put back: the readme says what is left to do by hand ("Not built").`) +
              (others.length > 0 ? ` The store has ${others.length} more write token${others.length === 1 ? '' : 's'} in use for this site that this step did not set (${others.map((token) => token.id).join(', ')}).` : ''),
          );
          return answer({
            token: 'already set',
            changed: false,
            tokenId: state.set.tokenId,
            cloudflareVersionId: state.set.cloudflareVersionId,
            ...(others.length > 0 ? { otherWriteTokensInUse: others.map((token) => token.id) } : {}),
            nextLive,
          });
        }
        if (state.set.store !== undefined && storeMark !== null && state.set.store !== storeMark) {
          throw new Error(
            `The token that this step set for site "${site}" (${state.set.tokenId}) is not in use at the lead store whose address was given, and that address is not the one the token was made at. ` +
              'Run this with the address of that store. Nothing was changed at the store given now or at Cloudflare.',
          );
        }
        throw new Error(
          `The token that this step set for site "${site}" (the lead store listed it as ${state.set.tokenId}) is no longer in use at the store: it was withdrawn there, or the site was removed. ` +
            `The Worker "${workerName}" still holds it, so the store refuses what a form on a version that carries it sends. ` +
            'This step sets a new site\'s first token and does not replace one: nothing was changed. The readme says what replacing a token takes ("Not built").',
        );
      }

      // ---- 3. The site, at the store ---------------------------------------
      // This step sets a new site's first token. A record whose copies say
      // "carried", with no write token in use at the store, is not a new
      // site: those copies hold a token that the store no longer takes (it
      // was withdrawn, or the site was removed), or this is not the store
      // that they were set up against. A fresh token would leave them as
      // they are, with "carried" in the record and a form that keeps nothing.
      const carriedBefore = [...new Set(data.versions.filter((version) => version.cloudflare.some((copy) => copy.leadStoreToken === TOKEN_CARRIED)).map((version) => version.number))];
      if (carriedBefore.length > 0 && !(await tokens()).some((token) => token.scope === 'write' && !token.revoked)) {
        throw new Error(
          `The record of site "${site}" says that version${carriedBefore.length === 1 ? '' : 's'} ${carriedBefore.join(', ')} went up carrying a token for the lead store, and the store at the address given has no write token in use for the site. ` +
            'Either that token was withdrawn or the site removed there, and the form on those versions keeps nothing; or this is not the store they were set up against. ' +
            'This step sets a new site\'s first token and does not replace one: nothing was changed at the store or at Cloudflare. The readme says what replacing a token takes ("Not built").',
        );
      }
      let storeSite = 'there already';
      if (!(await store.getSite(site))) {
        if (siteSettings === null) {
          throw new Error(
            `The lead store has no site "${site}", and this run was given no settings to add it with ("--store-site <file>": its name, its address, where notices go). Nothing was changed at the store or at Cloudflare.`,
          );
        }
        await store.putSite(site, siteSettings);
        storeSite = 'added';
        listed = null;
        log(`Added site "${site}" to the lead store.`);
      }
      // No token is made beside one that is in use. This step has none of
      // its own open or set by now, so a write token in use is one that
      // somebody else made, or one whose note this record has lost.
      const foreign = (await tokens()).filter((token) => token.scope === 'write' && !token.revoked);
      if (foreign.length > 0) {
        throw new Error(
          `The lead store already has ${foreign.length === 1 ? 'a write token' : `${foreign.length} write tokens`} in use for site "${site}" (${foreign.map((token) => token.id).join(', ')}) that this step did not make, so it made no second one, and nothing was changed. ` +
            `If that token is set at Cloudflare, nothing is left to do here: "live" asks for it. If it is set nowhere, withdraw it at the store and run this again.`,
        );
      }

      // ---- 4. A new token, from the store to Cloudflare --------------------
      const runName = newRun();
      // The run's name is in the token's label at the store and in the tag
      // of the version at Cloudflare, and is looked for in both: only a name
      // that both keep as it is will do.
      if (typeof runName !== 'string' || !/^[a-z0-9-]{1,40}$/.test(runName)) throw new Error('A run of "store-token" needs a name of lower-case letters, digits and "-", 40 at most. Nothing was changed.');
      const label = `${LABEL_PREFIX}${runName}`;
      state.open = { run: runName, label, step: 'minting', at: record.now(), uploads: data.uploads ?? 0, ...(storeMark === null ? {} : { store: storeMark }) };
      await save();
      let minted;
      try {
        minted = await store.mintWriteToken(site, label);
      } catch (error) {
        if (storeCertainlyRefused(error)) {
          delete state.open;
          await save();
          throw error;
        }
        throw new Error(
          `${error.message}. Whether the store made a token is not known. None reached this step, so none was sent to Cloudflare. Run this again: it first withdraws a token of this run that it finds at the store, then starts afresh.`,
        );
      }
      listed = null;
      // The token's id at the store is noted before the token goes anywhere.
      state.open = { ...state.open, step: 'sending', tokenId: minted.id };
      await save();

      let made;
      try {
        made = await client.setSecret(workerId, {
          name: NAME,
          text: minted.token,
          message: `The lead store's token for site "${site}", set by the publisher's step "store-token"`,
          tag: `${TAG_PREFIX}${runName}`,
        });
      } catch (error) {
        if (!certainlyNotDone(error)) {
          throw new Error(
            `${error.message}. Whether Cloudflare took the token is not known. It was left valid at the lead store (${minted.id}), so that a form works if it did arrive, and no second one will be made beside it. ` +
              'Run this again: it asks Cloudflare for the Worker\'s versions first, keeps the token if this run\'s version is among them, and withdraws it and starts afresh if not.',
          );
        }
        // A plain refusal: the token is at the store and nowhere else.
        const withdrawn = await takeBackToken(minted.id);
        throw new Error(
          `${error.message}. Cloudflare did not take the token, so ${withdrawn} ` +
            (error.codes?.includes(10222) ? `Cloudflare says that the Worker "${workerName}" has no version to add a secret to: publish the site first. ` : '') +
            'Nothing is set, and nothing was made live.',
        );
      }
      const tokenId = minted.id;
      // The token is at Cloudflare. Nothing below this line needs it.
      minted = null;

      // Cloudflare said yes and made a version. Whatever its answer lists of
      // that version's bindings, the token is kept: Cloudflare may hold it,
      // and a token that Cloudflare may hold is not withdrawn. A run that was
      // cut off here would find the version under its tag and keep the token
      // too. If the answer does not show the secret, "live" is the proof: it
      // reads the bindings of its own copy, and stops without the token.
      const shown = tokenShownIn(made.bindings);
      state.set = { run: runName, label, tokenId, at: record.now(), uploads: data.uploads ?? 0, cloudflareVersionId: made.id, shown: shown === TOKEN_CARRIED, ...(storeMark === null ? {} : { store: storeMark }) };
      delete state.open;
      await save();
      log(
        `The lead store's token for site "${site}" is set at Cloudflare, as the secret ${NAME} of the Worker "${workerName}", in a new version that is not live. It was shown to nobody and is written nowhere; the store lists it as ${tokenId}. ` +
          (shown === TOKEN_CARRIED
            ? ''
            : shown === TOKEN_NOT_SET
              ? `Cloudflare made the version (${made.id}), and the bindings that its answer lists for it do not hold ${NAME}. That is not what Cloudflare's own tool expects of the call. The token was kept, since the version may hold it all the same: "live" asks for it, and stops if there is none to carry. If it stops so, the secret is not at Cloudflare, and the readme says what is left to do by hand ("Not built"). `
              : `Cloudflare's answer does not show the secret among the new version's bindings in a way that this step can read (no list of bindings, or the name under another type), so the secret was not seen there: "live" asks for it, and stops if a copy does not show it. `) +
          whatNext,
      );
      return answer({
        storeSite,
        token: 'set',
        changed: true,
        tokenId,
        cloudflareVersionId: made.id,
        // Whether Cloudflare's answer lists the secret among the new
        // version's bindings: false when it lists no bindings at all.
        shownByCloudflare: shown === TOKEN_CARRIED,
        nextLive,
      });
    });
  }

  // What the record says of the step, for a look: never a token.
  async function noted() {
    return (await record.read()).storeToken ?? null;
  }

  return { run, noted };
}

export { ADMIN_TOKEN_VARIABLE };
