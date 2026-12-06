// A client's enquiries, as site control reads them: what brought each lead, counted. The
// leads are kept by the lead store (../../lead-store), not here; site control holds none.
//
// The one thing site control asks of the store is a count of one site's leads by what brought
// them, and that site is always the one the caller's sign-in names (tools.js passes
// ctx.store.site.id, never an argument). How the count is reached:
//
//   hosted     through Cloudflare's interface to the store's database, with the Cloudflare
//              key the server already holds to publish (golive.js), by the go-live module's
//              job "sources" (publisher/src/lead-store-jobs.js), which sends the store's own
//              statement (lead-store/src/direct.js, leadSources). That key can already read
//              every enquiry (it can replace the store's code), so this opens no new way in.
//              The statement binds the site, and the store's tests hold every statement that
//              reads a lead to that rule.
//   one machine  no lead store: the tool says so. Tests pass a stand-in that runs the same
//              statement on the store's stand-in database.
//
// What the answer holds: counts, and for each group the newest few leads with their time,
// source, page, landing page and offers. No name and no address unless the client asked for
// them (contacts), and never a message.

export class LeadsError extends Error {}

// The reader for the hosted form, from the server's settings (hosted.js): the store's Worker
// and the account. `jobs` may be passed instead, for a test.
// The go-live module is loaded at the first count, not with the tools.
export function storeLeads({ accountId, storeWorker, env = process.env, fetch = globalThis.fetch, apiBase, sleep, jobs } = {}) {
  let store = jobs || null;
  const reach = async () => {
    if (!store) {
      const { connectStoreJobs } = await import('../../publisher/src/index.js');
      store = connectStoreJobs({ settings: { accountId, leadStore: { service: storeWorker } }, env, fetch, ...(apiBase ? { apiBase } : {}), ...(sleep ? { sleep } : {}) });
    }
    return store;
  };
  return {
    async sources(siteId, query) {
      try {
        return await (await reach()).sources(siteId, query);
      } catch (e) {
        // The store's refusal of the question itself is the client's to mend; anything else
        // is the studio's, and is said without the store's own words.
        if (e?.status === 400) throw new LeadsError(String(e.message).replace(/ Nothing was sent\.$/, ''));
        if (/has no site/.test(String(e?.message))) throw new LeadsError('No enquiry has been kept for this site yet: its form is linked to the place enquiries are kept when the site first goes live.');
        throw new LeadsError('The place where the site\'s enquiries are kept could not be reached just now. Try again in a few minutes; if it goes on, the studio can see why in the server\'s log.', { cause: e });
      }
    },
  };
}
