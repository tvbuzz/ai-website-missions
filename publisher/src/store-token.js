// One step, with no person in it: a new site's token for the lead store.
//
// A published site keeps an enquiry only once its own write token for the
// lead store is set at Cloudflare, as a secret of the site's Worker
// (lead-store-link.js). Somebody used to do that by hand after the first
// publish. This step does it:
//
//   1. adds the site to the lead store, if the store does not have it
//   2. has a write token made for it: by the store's own rule on this side,
//      with its hash written to the store's database, or, for a store run on
//      this machine, by the store's admin interface
//   3. sets that token at Cloudflare as the secret LEAD_STORE_TOKEN of the
//      site's own Worker, in a new version that is not live
//
// The store is reached in one of two ways, which answer the step alike:
//
//   its own database, through Cloudflare's interface, with the owner's
//   Cloudflare key (lead-store-database.js). The way for a store on
//   Cloudflare: its admin interface then needs no address, and no admin
//   token is read. The token is made by the store's own rule on this side,
//   and only its hash goes to the database.
//   its admin interface, at an address on this machine, with the store's
//   admin token (lead-store-admin.js): a store run on this machine, as the
//   tests run one. The admin token goes nowhere else.
//
// Then "live" picks the token up as it always did: it sends its copy once
// more, Cloudflare carries the token into it, and the version goes live with
// a form that keeps what it is sent. This step makes nothing live, sends no
// build, and is no way past the stop in "live": that stop reads the bindings
// of a copy that "live" itself sent, exactly as before.
//
// THE TOKEN is held here for the length of one run, in one variable: it
// comes from the store's client (made on this side for the database, or out
// of the admin interface's answer) and goes into the body of one call to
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
//   answer was noted            none was sent to Cloudflare. If the store
//                               lists none, the run goes on only once that
//                               call is surely over
//   "sending": a token came,    asks Cloudflare for the Worker's versions.
//   and Cloudflare was asked    The call that sets the secret tags its new
//   to set it; no answer was    version with the run's name: if that version
//   noted                       is there, the token is set, and it is kept;
//                               if it is not, nothing is settled before the
//                               call is surely over. Then: if a copy that
//                               went up since carries a token and this is
//                               the only one in use, it is kept; if no copy
//                               does and the list is whole, it never
//                               arrived, and it is withdrawn
//   "refused": Cloudflare       withdraws that token (the withdrawal itself
//   refused the token for       had failed)
//   certain
//
// Only then, and only with no token in use at the store, a new one is made.
// So at most one token of this step is ever valid at a time, and none is made
// while the fate of an earlier one is open. A run that cannot settle a note
// (Cloudflare or the store cannot be asked) stops and changes nothing. So
// does a run that reaches another store (another database, or another
// address) than the one the note was made at.
//
// "It is not there" is taken to mean "it never arrived" only when two things
// hold. The call is over: five minutes have passed since it went out
// (QUIET_MS), or, for the store, the store itself answered it, in its own
// words. A call that is still under way could land after its token was
// withdrawn, in the Worker's newest version, or make a token at the store
// after this run made another; and a version that Cloudflare made may not be
// listed at once. And, for Cloudflare, the list is whole: every entry can be
// read, it shows the copy that this record sent up last before the token
// went out and every copy that it sent up since, each once and under its
// tag, the last of them as its newest version, and every version made after
// the first of these is one of them. A version in between or after that the
// record cannot match to a copy of its own may be the run's own with its tag
// lost, and stays so whatever goes up later. Short of that, the run stops,
// leaves the token valid and says what to do: "live" tells whether
// Cloudflare has a token to carry, and a run that then finds a copy carrying
// one, with this token the only one in use at the store, keeps it. It does
// not say to withdraw the token on the word of "live" where a copy that went
// up since may hold it unseen. And once Cloudflare has made a version for
// the secret, the token is kept whatever the answer lists: whether a form
// works with it is for "live" to see.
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
import { LEAD_STORE_TOKEN_BINDING, TOKEN_CARRIED, TOKEN_NOT_SET, TOKEN_NOT_CONFIRMED, distrustOldCarried, tokenShownIn } from './lead-store-link.js';
import { assertSameWorker, sameWorkerAgain, certainlyNotDone } from './worker.js';
import { ADMIN_TOKEN_VARIABLE, STORE_SITE_ID, storeCertainlyRefused } from './lead-store-admin.js';
import { assertNoKeys } from './redact.js';
import { compareOffers, storeOffersOf, sayOffers, offersField } from './offers.js';

// The label of a token that this step has the store make: "go-live <run>".
// The store keeps a label of letters, digits, space, "." and "-".
export const LABEL_PREFIX = 'go-live ';
// The tag of the version that the secret's call makes: "store-token-<run>".
export const TAG_PREFIX = 'store-token-';

// How long a call that got no answer is taken to be still under way. A call
// to Cloudflare is given up after two minutes on this side (createFetchTransport)
// and one to the store after half a minute, and either may be done on the
// other side a little after that. Within this time, "it is not there" is not
// taken to mean "it never arrived".
export const QUIET_MS = 5 * 60_000;

const newRunName = () => randomBytes(8).toString('hex');

const BY_HAND = 'The readme says what is then left to do by hand ("Not built").';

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
  // the address cannot be had (lead-store-admin.js, lead-store-database.js).
  // A note keeps it. Known once the store is found, at the start of a run.
  let storeMark = null;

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

      // The store is found before anything is asked of it or of the site's
      // Worker: the database that the store's live version reads, for the
      // way through Cloudflare (which asks Cloudflare and writes nothing);
      // nothing, for the admin interface on this machine.
      if (typeof store.ready === 'function') await store.ready();
      storeMark = typeof store.mark === 'string' ? store.mark : null;
      for (const note of Array.isArray(store.notes) ? store.notes : []) log(note);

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
      const nextVersion = data.versions.filter((version) => version.draft !== true && version.cloudflare.length > 0).at(-1) ?? null;
      const nextLive = nextVersion?.number ?? null;
      // A version carries the token only if its own settings name the store.
      const nextNamesStore = Boolean(nextVersion?.shape?.leadStore);
      const served = data.live ? data.versions.find((version) => version.number === data.live.number)?.cloudflare.find((copy) => copy.versionId === data.live.cloudflareVersionId) : null;
      const whatNext =
        served?.leadStoreToken === TOKEN_CARRIED
          ? 'The copy that visitors get carries a token already.'
          : nextLive === null
            ? 'Publish the site\'s build, then run "live" for its version: the version carries the token.'
            : !nextNamesStore
              ? `Version ${nextLive}, the newest, went up with settings that name no lead store, so "live ${nextLive}" would carry no token: publish the build again with the settings that name the store, then run "live" for the new version.`
              : `Run "live ${nextLive}": the version goes up once more, carries the token, and goes live.`;
      // What Cloudflare's list of versions says of the time since a token went
      // out, for a note that was written when the record had sent up `count`
      // copies. The copy that the record sent up last before then (the base)
      // and every copy that it sent up since must be in the list, each once
      // and under the tag it went up with ("build-<n>", publisher.js), the
      // last of them with the highest number of the list: then the list
      // reaches from before the token went out to its end, with none of the
      // record's own copies missing from it. Every version with a higher
      // number than the base was made after it, and is either one of those
      // copies or one that the record cannot match to a copy of its own
      // (unknown): a version made by hand, one whose answer the record never
      // got, or the run's own with its tag lost. The list shows that the
      // run's version is NOT there (whole) only if none is unknown, and no
      // two versions from the base on share a number. A copy of the record's
      // own that goes up later does not change that: an unknown version
      // stays in the list, and stays unknown.
      const readList = (versions, count) => {
        const not = { whole: false, unknown: [] };
        if (versions.length === 0 || versions.some((version) => version.id === null || version.number === null)) return not;
        const copies = data.versions.flatMap((version) => version.cloudflare.map((copy) => ({ id: copy.versionId, order: copy.order ?? 0, tag: `build-${version.number}` })));
        const listedAs = (copy) => versions.filter((version) => version.id === copy.id && version.tag === copy.tag);
        const base = copies.filter((copy) => copy.order === count);
        const top = Math.max(...copies.map((copy) => copy.order));
        const last = copies.filter((copy) => copy.order === top);
        // A record that cannot say which copy went up last before the token
        // (an old one, whose copies have no place among the uploads).
        if (base.length !== 1 || last.length !== 1) return not;
        const since = copies.filter((copy) => copy.order >= count);
        if (since.some((copy) => listedAs(copy).length !== 1)) return not;
        const baseAt = listedAs(base[0])[0];
        const lastAt = listedAs(last[0])[0];
        const highest = Math.max(...versions.map((version) => version.number));
        const unknown = versions
          .filter((version) => version.number > baseAt.number && !since.some((copy) => copy.id === version.id))
          .map((version) => version.number)
          .sort((a, b) => a - b);
        // No two versions under one number, from the base on: a twin of one
        // of the record's copies would pass for none.
        const from = versions.filter((version) => version.number >= baseAt.number);
        return { whole: unknown.length === 0 && lastAt.number === highest && new Set(from.map((version) => version.number)).size === from.length, unknown };
      };
      // Whether a note is so young that the call it was written for may still
      // be under way, and until when. Not so a note that says the call is
      // over: the store itself answered it, in a way that left open what it
      // had done. A time that cannot be read counts as long ago: the
      // note was written by this step, on this machine's clock.
      const quietUntil = (note) => {
        if (note.over === true) return null;
        const from = Date.parse(note.at);
        return Number.isFinite(from) && clock().getTime() - from < QUIET_MS ? new Date(from + QUIET_MS).toISOString() : null;
      };
      const answer = (more) => ({ site, worker: workerName, leadStore: storeName, ...more });
      // Notes on the open note that the call to the store it was written for
      // is over, where the store itself answered: its refusal came with one
      // of the store's own short words (lead-store-admin.js, STORE_WORDS). An
      // answer without one may be from whatever stands in front of the store,
      // and so may one with a status that a gateway gives in a server's place
      // (a timeout, "bad gateway", "unavailable"): neither says what the
      // store does. If the note cannot be written, it stays as it was, and
      // the next run waits: the error that is being reported comes first.
      // Only for the store, whose list of tokens is its own table. A call to
      // Cloudflare that left open what was done is never noted as over.
      const callIsOver = async (error) => {
        const over = typeof error?.code === 'string' && error.code !== '' && typeof error?.status === 'number' && error.status < 520 && ![408, 502, 503, 504].includes(error.status);
        if (!over) return false;
        const before = state.open;
        state.open = { ...state.open, over: true };
        try {
          await save();
        } catch {
          state.open = before;
          return false;
        }
        return true;
      };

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
        try {
          await save();
        } catch (error) {
          return `it was withdrawn at the lead store again (${id}), and the site's record could not be written after (${error.message}): no token of this run is valid, and the next run of this step clears its note.`;
        }
        return `it was withdrawn at the lead store again (${id}): no token of this run is valid.`;
      };

      // ---- 1. What an earlier run left open --------------------------------
      // A note that only the store can settle is settled before the Worker
      // is looked at: a token that reached nobody, or that Cloudflare
      // refused, is withdrawn also when the Worker has gone since.
      // A note is settled at the store that it was made at. A run that
      // reaches another store (another database, or another address on this
      // machine) would find none of that note's tokens there, take the note
      // for settled, and leave its token valid where it is.
      if (state.open && state.open.store !== undefined && storeMark !== null && state.open.store !== storeMark) {
        throw new Error(
          `An earlier run of this step for site "${site}" was cut off, and it had asked another lead store than the one this run reaches (another database, or another address). What it left open (a token with the label "${state.open.label}"${state.open.tokenId ? `, which that store lists as ${state.open.tokenId}` : ', if that store made one'}) can be settled at that store only: ` +
            'run this again the way that reaches that store. If the store itself has moved, this ends by hand, as the readme says ("Not built"). Nothing was asked of the store reached now, and nothing was changed.',
        );
      }
      if (state.open && state.open.step === 'sending' && !(await inUse(state.open.tokenId))) {
        // Somebody withdrew it since, or the site was removed at the store:
        // that, too, the store alone says. The call that carried it may
        // still be under way all the same: if it landed after this run had
        // set a fresh token, the Worker's newest version would hold the
        // withdrawn one. So no new token goes out before that call is over.
        const wait = quietUntil(state.open);
        if (wait !== null) {
          throw new Error(
            `An earlier run of this step for site "${site}" sent a token to Cloudflare a short while ago (${state.open.tokenId}), and no answer was noted. That token is no longer in use at the lead store, and the call that carried it may still be under way: no new token is sent to Cloudflare while the old one may yet arrive after it. ` +
              `Nothing was changed. Run this again after ${wait}.`,
          );
        }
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
          // "The store made none" is said of a call that is over. One that
          // may still be under way could make its token after this run made
          // another: two valid at once.
          const wait = made.length === 0 ? quietUntil(open) : null;
          if (wait !== null) {
            throw new Error(
              `An earlier run of this step for site "${site}" asked the lead store for a token a short while ago, and no answer was noted. The store lists no token of that run, and the call may still be under way: no new token is made beside one that may yet appear. ` +
                `Nothing was changed. Run this again after ${wait}.`,
            );
          }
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
          } else {
            const wait = quietUntil(open);
            if (wait !== null) {
              // The call that carried the token may still be under way, or
              // done and not listed yet. A token that is withdrawn now and
              // arrives after would sit in the Worker's newest version, and
              // "live" would carry it.
              throw new Error(
                `An earlier run of this step for site "${site}" sent a token to Cloudflare a short while ago (${open.tokenId}), and no answer was noted. Cloudflare's list of the Worker's versions shows no version of that run, and the call may still be under way: the token is not withdrawn on that, and no second one is made beside it. ` +
                  `Nothing was changed. Run this again after ${wait}.`,
              );
            }
            // A note with no count of uploads (none is written so by this
            // step as it stands) cannot say which copies went up since: for
            // it neither the list nor a later copy is read.
            if (!Number.isInteger(open.uploads)) {
              throw new Error(
                `An earlier run of this step for site "${site}" was cut off after the lead store had made a token (${open.tokenId}), and whether Cloudflare took it cannot be told. Its list of the Worker's versions shows none under that run's tag ("${TAG_PREFIX}${open.run}"), and that run's note does not say how many copies the site had sent up when the token went out, so neither the list nor a later copy can be read for it. ` +
                  `The token was left valid, since Cloudflare may hold it, and nothing was changed. ${BY_HAND}`,
              );
            }
            const read = readList(versions, open.uploads);
            if (carriedSince(open.uploads)) {
              // A copy that went up after the token was sent carries a token,
              // by Cloudflare's own answer for it, and the list shows no
              // version under the run's tag. When the token was made, the
              // store had no write token in use for the site (the step makes
              // none beside one). So if this one is still the only one, the
              // token that the copy carries is this one, or one that the
              // store does not take: either way this one is kept, and no
              // second is made. With another in use, which of them the copy
              // carries cannot be told.
              const others = (await tokens()).filter((token) => token.scope === 'write' && !token.revoked && token.id !== open.tokenId);
              if (others.length > 0) {
                throw new Error(
                  `An earlier run of this step for site "${site}" was cut off after the lead store had made a token (${open.tokenId}), and what happened to it cannot be told: Cloudflare's list of the Worker's versions shows none under that run's tag, a copy that went up since carries a token, and the lead store has ${others.length === 1 ? 'another write token' : `${others.length} more write tokens`} in use for the site (${others.map((token) => token.id).join(', ')}), so which one the copy carries cannot be told. ` +
                    `${others.length === 1 ? 'Both were left valid, since a copy may hold either' : 'All were left valid, since a copy may hold any of them'}, and nothing was changed. Withdraw at the lead store ${others.length === 1 ? 'the one that is' : 'those that are'} set nowhere, and run this again.`,
                );
              }
              state.set = { run: open.run, label: open.label, tokenId: open.tokenId, at: open.at, uploads: open.uploads ?? 0, cloudflareVersionId: null, shown: null, foundAfterCut: true, ...(open.store === undefined ? {} : { store: open.store }) };
              delete state.open;
              await save();
              log(
                `An earlier run of this step was cut off after it had sent the token to Cloudflare. Cloudflare's list of the Worker's versions shows no version under that run's tag, and yet a copy that went up since carries a token, and this one is the only write token in use for the site at the lead store: it is taken to be the one that the copy carries. The token is kept (${open.tokenId}), and no new one was made.`,
              );
            } else if (!read.whole) {
              // "Not there" counts only from a list that can be read whole,
              // from this record's last copy before the token went out to its
              // last of all, with nothing between or after that the record
              // does not know. A token that Cloudflare may hold is not
              // withdrawn on less, now or after a later copy of the record's
              // own: an unknown version stays unknown.
              // Copies that went up since with the token asked for, where
              // Cloudflare's answer does not show whether they hold one. Such
              // a copy may hold this token (it went live with the word to go
              // on without one, or on the way back), whatever "live" says of
              // the Worker's newest version later. Every version with such a
              // copy is named, and whether visitors get one. Not a draft's:
              // its form has no way to the store, whatever its copy holds,
              // and it cannot go live.
              const isUnseen = (copy) => (copy.order ?? 0) > open.uploads && (copy.leadStoreToken === TOKEN_NOT_CONFIRMED || copy.tokenLeftOut === true);
              const unseen = data.versions.filter((version) => version.draft !== true && version.cloudflare.some(isUnseen)).map((version) => version.number);
              const servedUnseen = Boolean(served) && isUnseen(served);
              throw new Error(
                `An earlier run of this step for site "${site}" was cut off after the lead store had made a token (${open.tokenId}), and whether Cloudflare took it cannot be told. Its list of the Worker's versions shows none under that run's tag ("${TAG_PREFIX}${open.run}"), and the list cannot be taken to show that there is none: ` +
                  (read.unknown.length > 0
                    ? `it shows ${read.unknown.length === 1 ? `a version (number ${read.unknown[0]})` : `versions (numbers ${read.unknown.join(', ')})`}, made after the site's last copy before the token was sent, that the site's record cannot match to a copy of its own: ${read.unknown.length === 1 ? 'it' : 'each'} may be a copy whose answer never came back, a version made by hand, or that run's with its tag lost. `
                    : 'it has an entry that cannot be read, or two of its versions share a number, or the site\'s record does not say which copy went up last before the token was sent, or the list does not show that copy and every copy that went up since, each once and under the tag it went up with, with the last of them as its newest version. ') +
                  'The token was left valid, since Cloudflare may hold it, and nothing was changed. ' +
                  (unseen.length > 0
                    ? (unseen.length === 1
                        ? `A copy of version ${unseen[0]} that went up since was sent with the token asked for, and Cloudflare's answer for it does not show whether it holds one. It`
                        : `Copies of versions ${unseen.join(', ')} that went up since were sent with the token asked for, and Cloudflare's answers for them do not show whether they hold one. Any of them`) +
                      ' may hold this token, also if "live" says later that there is no token to carry: the token is not to be withdrawn on that. ' +
                      (servedUnseen ? 'The copy that visitors get is such a copy. ' : '') +
                      BY_HAND
                    : nextLive === null || !nextNamesStore
                      ? 'Publish the site\'s build with the settings that name the lead store, then run this again: it then goes by what Cloudflare answers for that copy.'
                      : `"live ${nextLive}" tells: it asks Cloudflare to carry the Worker's token into a copy of its own. If the version goes live with it, a token is at Cloudflare, and the next run of this step keeps this one. ` +
                        `If "live ${nextLive}" stops and says that there is no token to carry, the Worker's newest version holds none, and no copy of this site can get one from an older version: withdraw the token at the lead store, and the next run of this step clears its note and starts afresh. ` +
                        `If "live ${nextLive}" stops and says that Cloudflare's answer does not show the token, or that Cloudflare left it out, a version may hold it all the same: do not withdraw it. ` +
                        BY_HAND),
              );
            } else {
              await withdraw(open.tokenId);
              delete state.open;
              await save();
              log(`An earlier run of this step was cut off after the lead store had made a token (${open.tokenId}). It never reached Cloudflare: no version of that run is among the Worker's versions. It was withdrawn at the store.`);
            }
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
            .flatMap((version) => version.cloudflare.map((copy) => ({ number: version.number, order: copy.order ?? 0, token: copy.leadStoreToken, leftOut: copy.tokenLeftOut === true })))
            .filter((copy) => state.set.uploads !== undefined && copy.order > state.set.uploads)
            .sort((a, b) => b.order - a.order)[0];
          // A copy of a version that names no lead store has no note of a
          // token at all, and went up without one just the same.
          if (since && (since.token === TOKEN_NOT_SET || since.token === undefined)) {
            throw new Error(
              `The token that this step set for site "${site}" is in use at the lead store (${state.set.tokenId}), and yet ` +
                (since.token === undefined
                  ? `the copy that went up last, of version ${since.number}, went up with settings that name no lead store, so without the token. Cloudflare carries a secret from the most recent upload only. `
                  : since.leftOut
                    ? `Cloudflare's answer for the copy that went up last, of version ${since.number}, lists that copy's bindings without it. Either the secret is no longer at Cloudflare, or Cloudflare's answers do not list a secret that a version holds: this step cannot tell which. `
                    : `Cloudflare refused to carry a token into the copy that went up last, of version ${since.number}: it said that the Worker had none. So the secret was not in the Worker's newest version then: it never arrived at Cloudflare, it was taken out there, or a version that this record does not know went up without it. `) +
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
              (served?.leadStoreToken === TOKEN_CARRIED || nextLive === null || !nextNamesStore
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
            `The token that this step set for site "${site}" (${state.set.tokenId}) is not in use at the lead store that this run reaches, and that is not the store the token was made at (another database, or another address). ` +
              'Run this the way that reaches that store. Nothing was changed at the store reached now or at Cloudflare.',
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
          `The record of site "${site}" says that version${carriedBefore.length === 1 ? '' : 's'} ${carriedBefore.join(', ')} went up carrying a token for the lead store, and the lead store that this run reaches has no write token in use for the site. ` +
            'Either that token was withdrawn or the site removed there, and the form on those versions keeps nothing; or this is not the store they were set up against. ' +
            'This step sets a new site\'s first token and does not replace one: nothing was changed at the store or at Cloudflare. The readme says what replacing a token takes ("Not built").',
        );
      }
      let storeSite = 'there already';
      // The site's own offers, as the build of the version that goes live
      // next named them (offers.js): the one list. null where it named none.
      const siteOffers = Array.isArray(nextVersion?.leadOffers) ? nextVersion.leadOffers : null;
      let offers = null;
      if (!(await store.getSite(site))) {
        if (siteSettings === null) {
          throw new Error(
            `The lead store has no site "${site}", and this run was given no settings to add it with ("--store-site <file>": its name, its address, where notices go). Nothing was changed at the store or at Cloudflare.`,
          );
        }
        // A new site comes to the store with the site's own offers. Settings
        // that name none take them; settings that name others are refused,
        // since the store's list would then differ from the site's from the
        // start, and "live" would stop at it.
        let toAdd = siteSettings;
        if (siteOffers !== null) {
          if (siteSettings.offers === undefined) {
            toAdd = { ...siteSettings, offers: storeOffersOf(siteOffers) };
            log(`The site comes to the lead store with the offers that the build of version ${nextVersion.number} names (${siteOffers.length === 1 ? 'one' : siteOffers.length}${siteOffers.length ? `: ${siteOffers.map((offer) => offer.key).join(', ')}` : ''}).`);
          } else {
            const diff = compareOffers(siteOffers, siteSettings.offers);
            if (!diff.same) {
              throw new Error(
                `The settings for the lead store ("--store-site") name other offers than the build of version ${nextVersion.number} does, and they would become the store's list. Read as the store's list: ${sayOffers(diff)} ` +
                  'Leave "offers" out of that file: the site then comes to the store with its own offers, as its build names them. The site was not added, and no token was made or sent to Cloudflare.',
              );
            }
          }
          offers = 'same';
        }
        // The database's way adds a site only where it is not there, and
        // says so: one that came in the meantime is left as it is.
        const put = await store.putSite(site, toAdd);
        storeSite = put?.added === false ? 'there already' : 'added';
        listed = null;
        log(storeSite === 'added' ? `Added site "${site}" to the lead store.` : `The lead store had site "${site}" by the time it was to be added; it was left as it is.`);
        if (storeSite !== 'added') offers = null;
      }
      // A site that the store has is left as it is, its offers too: they are
      // read, and what differs is said. "live" stops while they differ.
      if (offers === null && siteOffers !== null && typeof store.siteOffers === 'function') {
        let theirs;
        try {
          theirs = (await store.siteOffers(site)) ?? {};
        } catch (error) {
          // The token does not wait on it: "live" reads the list again.
          log(`The lead store's list of the site's offers could not be read (${error.message}); "live" reads it again before version ${nextVersion.number} goes live.`);
          theirs = null;
        }
        const diff = theirs === null ? null : compareOffers(siteOffers, theirs);
        offers = diff === null ? 'not compared' : diff.same ? 'same' : offersField(diff);
        if (diff && !diff.same) log(`${sayOffers(diff)} The store's list was left as it is, and "live" stops at version ${nextVersion.number} while it differs: "publisher store-admin set-offers ${site} <the build folder>" puts the build's list in place.`);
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
        const over = await callIsOver(error);
        throw new Error(
          `${error.message}. Whether the store made a token is not known. None reached this step, so none was sent to Cloudflare. Run this again: it first withdraws a token of this run that it finds at the store, then starts afresh.` +
            (over ? '' : ' If it finds none, it waits until five minutes have passed since the store was asked, in case that call is still under way.'),
        );
      }
      listed = null;
      // The token's id at the store is noted before the token goes anywhere.
      // And the time, anew: the quiet time of a sent token runs from here.
      state.open = { ...state.open, step: 'sending', tokenId: minted.id, at: record.now() };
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
          // Never noted as over, whatever answered: after a server error of
          // Cloudflare's own the version may be made and not yet listed.
          throw new Error(
            `${error.message}. Whether Cloudflare took the token is not known. It was left valid at the lead store (${minted.id}), so that a form works if it did arrive, and no second one will be made beside it. ` +
              'Run this again: it asks Cloudflare for the Worker\'s versions first and keeps the token if this run\'s version is among them. ' +
              'If it is not, it waits until five minutes have passed since the token was sent, in case that call is still under way or its version not yet listed, and only then withdraws it and starts afresh.',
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
              ? `Cloudflare made the version (${made.id}), and the bindings that its answer lists for it do not hold ${NAME}. That is not what Cloudflare's own tool expects of the call. The token was kept, since the version may hold it all the same: "live" asks for it, and stops if its own copy does not show it. If it stops so, either the secret is not at Cloudflare or Cloudflare's answers do not list a secret that a version holds, and the readme says what is left to do by hand ("Not built"). `
              : `Cloudflare's answer does not show the secret among the new version's bindings in a way that this step can read (no list of bindings, or the name under another type), so the secret was not seen there: "live" asks for it, and stops if a copy does not show it. `) +
          whatNext,
      );
      return answer({
        storeSite,
        ...(offers === null ? {} : { offers }),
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
