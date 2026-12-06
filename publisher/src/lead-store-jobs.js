// The lead store's other admin jobs, on Cloudflare: the owner's way to them.
//
// On Cloudflare the store has no address and no admin token (its read-me, "The
// boundary"), so its admin interface answers nobody. The go-live step reaches
// its database through Cloudflare's own interface, with the owner's
// Cloudflare key (lead-store-database.js). The jobs here go the same way, find
// the database the same way (the one the store's live version reads as "DB"),
// and send the store's own statements (lead-store/src/direct.js), taken from
// the store's own code where the admin interface does the same job:
//
//   overview        counts and times over all sites, the leads that nobody
//                   was told of for each site, and the list of sites
//   site            one site's settings
//   leads           one site's leads, newest first, a page at a time
//   unannounced     one site's leads that nobody was told of, with why. These
//                   and the leads above hold what people wrote: they are
//                   printed, never logged
//   seen            those leads, read: they leave that list
//   retryFailed     given-up notices back in line, for one site or all
//   tokens          a site's tokens, by id; withdrawToken withdraws one
//   erase           everything a site holds of one person, by address
//   deleteSite      a site leaves the store: tokens, settings, leads, all
//   setOffers       a site's offers, put in place of the store's list
//
// What has no way here, and why: the read-me of the store, "The boundary".
//
// HOW A JOB OF SEVERAL STATEMENTS GOES. The store's own code runs them in one
// step. Here they go one at a time, one statement to a call, the only form of
// the call that the go-live step uses too. Whether Cloudflare's other form (a
// "batch" of several) is one transaction is not known here: its pages are out
// of reach, and only the SDK's types were read. So every job is built to be
// safe at every cut instead: each statement may be run again and changes
// nothing more, the order is the safe one (site-leads.js says why, at each),
// and what a run did is read back afterwards. A job whose read-back shows that
// it is not finished says so, and that the same command run again finishes it.
// Each call may be tried again by the client (none of them is "once").

import { LeadStoreError } from './lead-store-admin.js';
import { openStoreDatabase } from './lead-store-database.js';
import { compareOffers, storeOffersOf, sayOffers, offersField, otherTitles } from './offers.js';

const SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const TOKEN_ID = /^[0-9a-f]{12}$/;

export function createStoreJobs({ client, accountId, storeWorker, clock = () => new Date() }) {
  const db = openStoreDatabase({ client, accountId, storeWorker });
  const now = () => Math.floor(clock().getTime() / 1000);
  const checkSite = (site, step) => {
    if (!SITE_ID.test(String(site ?? ''))) throw new LeadStoreError(`"${site}" is not a site id the lead store takes, so nothing was sent`, { step });
  };

  // A job's statements, one at a time, in their order. Stops at the first
  // that fails, and says how far it got; a job of more than one statement is
  // finished by running it again.
  async function runJob(build, step) {
    await db.ready();
    let made;
    try {
      made = build(db.direct);
    } catch (error) {
      throw new LeadStoreError(`${error.message}, so nothing was sent`, { step });
    }
    const answers = [];
    for (const [i, statement] of made.statements.entries()) {
      try {
        answers.push(await db.run(statement, step));
      } catch (error) {
        if (made.statements.length > 1 && error instanceof LeadStoreError) {
          throw new LeadStoreError(`${error.message}. It stopped after ${i} of its ${made.statements.length} statements. Each may be run again: the same command, run again, finishes it. The counts that run prints are of what is left for it, not of what this one did.`, { status: error.status, step });
        }
        throw error;
      }
    }
    return made.shape ? made.shape(answers) : answers;
  }
  const withNotes = (answer) => (db.notes.length ? { ...answer, notes: db.notes } : answer);

  return {
    async overview() {
      return withNotes(await runJob((direct) => direct.overview(now()), "read the lead store's overview"));
    },

    async site(site) {
      const step = "read a site's settings at the lead store";
      checkSite(site, step);
      const settings = await runJob((direct) => direct.siteSettings(site), step);
      if (settings === null) throw new LeadStoreError(`The lead store has no site "${site}"`, { status: 404, step });
      return { site: { id: site, ...settings } };
    },

    async leads(site, { limit = 50, before = '' } = {}) {
      const step = "read a site's leads at the lead store";
      checkSite(site, step);
      return { site, ...(await runJob((direct) => direct.leads(site, { limit, before }), step)) };
    },

    async unannounced(site, { limit = 50 } = {}) {
      const step = "read a site's leads that nobody was told of";
      checkSite(site, step);
      return { site, ...(await runJob((direct) => direct.unannouncedLeads(site, now(), limit), step)) };
    },

    // Answers how many of the named leads were on the list and are off it
    // now. A lead that is not the site's, or was read before, counts in
    // neither.
    async seen(site, ids) {
      const step = 'mark leads as seen at the lead store';
      checkSite(site, step);
      const before = await runJob((direct) => direct.stillUnannounced(site, ids), step);
      await runJob((direct) => direct.markSeen(site, ids, now()), step);
      const after = await runJob((direct) => direct.stillUnannounced(site, ids), step);
      const open = await runJob((direct) => direct.openNotices(site, ids), step);
      if (after > 0 || open > 0) {
        throw new LeadStoreError(`After the run ${after} of the named leads are still on the list of those nobody was told of, and ${open} notices of them could still go out, so it is not finished. Running the same command again finishes it.`, { step });
      }
      return { site, marked: before };
    },

    async retryFailed(site = null) {
      const step = 'put given-up notices back in line at the lead store';
      if (site !== null) checkSite(site, step);
      const before = await runJob((direct) => direct.failedCount(site), step);
      await runJob((direct) => direct.retryFailed(now(), site), step);
      const after = await runJob((direct) => direct.failedCount(site), step);
      // One given up again in between is not this run's to count.
      return { ...(site === null ? {} : { site }), requeued: Math.max(0, before - after), failed_now: after };
    },

    async tokens(site) {
      const step = "list a site's tokens at the lead store";
      checkSite(site, step);
      const rows = await runJob((direct) => ({ statements: [direct.listTokens(site)] }), step);
      return {
        site,
        tokens: rows[0].map((row) => ({
          id: row.id,
          scope: row.scope,
          label: row.label,
          created_at: new Date(row.created_at * 1000).toISOString(),
          revoked_at: row.revoked_at === null || row.revoked_at === undefined ? null : new Date(row.revoked_at * 1000).toISOString(),
        })),
      };
    },

    async withdrawToken(site, tokenId) {
      const step = 'withdraw a token at the lead store';
      checkSite(site, step);
      if (!TOKEN_ID.test(String(tokenId ?? ''))) throw new LeadStoreError('A token is withdrawn by its id, twelve hexadecimal characters, so nothing was sent', { step });
      const rows = await runJob((direct) => ({ statements: [direct.withdrawToken(site, tokenId, now())] }), step);
      if (rows[0].length === 0) throw new LeadStoreError(`The lead store's site "${site}" has no token ${tokenId} in use`, { status: 404, step });
      return { site, withdrawn: tokenId };
    },

    async erase(site, email) {
      const step = "erase a person's leads at the lead store";
      checkSite(site, step);
      const before = await runJob((direct) => direct.leadsOf(site, email), step);
      await runJob((direct) => direct.erase(site, email), step);
      const after = await runJob((direct) => direct.leadsOf(site, email), step);
      if (after > 0) throw new LeadStoreError(`${after} leads of that address are still there after the run, so it is not finished. Running the same command again finishes it.`, { step });
      return { site, deleted: before };
    },

    // A site's offers, put in place of the store's list: the site's own list,
    // as its build names it (offers.js), in the form the store keeps. The
    // one setting of a site that is changed here (lead-store/src/direct.js,
    // setOffers, says why it moves nothing else). Read before and after: the
    // answer says what differed, and a list that does not read back as the
    // site's is named as not finished.
    async setOffers(site, list) {
      const step = "put the site's offers in place at the lead store";
      checkSite(site, step);
      const before = await runJob((direct) => direct.siteSettings(site), step);
      if (before === null) throw new LeadStoreError(`The lead store has no site "${site}", so nothing was sent. A site comes to the store with its offers by "store-token".`, { status: 404, step });
      const was = compareOffers(list, before.offers);
      const titles = otherTitles(list, before.offers);
      if (was.same && titles.length === 0) return { site, offers: list.map((offer) => offer.key), changed: false };
      const rows = await runJob((direct) => {
        const statement = direct.setOffers(site, storeOffersOf(list), now());
        if (!statement.ok) throw new Error(`The lead store would refuse these offers: ${Object.values(statement.errors).join(' ')}`);
        return { statements: [{ sql: statement.sql, params: statement.params }] };
      }, step);
      if (rows[0].length === 0) throw new LeadStoreError(`The lead store has no site "${site}" any more, so nothing was written`, { status: 404, step });
      const after = await runJob((direct) => direct.siteSettings(site), step);
      const now_ = compareOffers(list, after?.offers ?? {});
      const titlesNow = otherTitles(list, after?.offers ?? {});
      if (!now_.same || titlesNow.length > 0) {
        const words = [sayOffers(now_), titlesNow.length ? `The titles of ${titlesNow.map((key) => `"${key}"`).join(', ')} differ.` : ''].filter(Boolean).join(' ');
        throw new LeadStoreError(`After the run the lead store's list of the site's offers still differs from the build's: ${words} Something changed it while this ran. Running the same command again finishes it.`, { step });
      }
      return { site, offers: list.map((offer) => offer.key), changed: true, before: { ...offersField(was), ...(titles.length ? { otherTitle: titles } : {}) } };
    },

    // confirm: the site's id typed a second time, as the admin interface asks.
    async deleteSite(site, { confirm } = {}) {
      const step = 'delete a site at the lead store';
      checkSite(site, step);
      if (confirm !== site) throw new LeadStoreError(`Deleting a site deletes every lead it has, its tokens and its settings, and nothing brings them back. Say --confirm ${site} to go on. Nothing was sent.`, { step });
      const before = await runJob((direct) => direct.holdings(site), step);
      if (Object.values(before).every((n) => n === 0)) return { site, deleted: before, there: false };
      await runJob((direct) => direct.deleteSite(site), step);
      const after = await runJob((direct) => direct.holdings(site), step);
      if (Object.values(after).some((n) => n > 0)) {
        throw new LeadStoreError(`The store still holds some of the site after the run (${Object.entries(after).filter(([, n]) => n > 0).map(([what, n]) => `${what} ${n}`).join(', ')}), so it is not finished: something of the site came in while it ran. Running the same command again finishes it.`, { step });
      }
      return { site, deleted: before, there: true };
    },
  };
}
