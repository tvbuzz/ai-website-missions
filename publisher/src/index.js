// The publisher's front door.

import { createPublisher } from './publisher.js';
import { createCloudflareClient, createFetchTransport, REAL_API_BASE } from './cloudflare-client.js';
import { secretsOf } from './redact.js';
import { createStoreTokenStep } from './store-token.js';
import { createLeadStoreAdmin } from './lead-store-admin.js';
import { createLeadStoreDatabase } from './lead-store-database.js';
import { createStoreJobs } from './lead-store-jobs.js';

export { createPublisher, servedPath } from './publisher.js';
export { createCloudflareClient, createFetchTransport, CloudflareError, REAL_API_BASE, keyMayGoTo } from './cloudflare-client.js';
export { loadSettings, checkSettings } from './settings.js';
export { planPublish, formatPlan } from './dry-run.js';
export { readBuild, buildDigest } from './build.js';
export { FormRefused, FormOptionsRefused, formOfBuild, formOptionsOf, postTargetsOf, formBindings } from './form-options.js';
export { TOKEN_VARIABLE } from './redact.js';
export { DraftRefused, DRAFT_PREVIEW_FLAG, carriesDraftStrip, readPage, readBuildJson, draftWordOf } from './draft.js';
export { createStoreTokenStep, checkStoreSite } from './store-token.js';
export { createLeadStoreAdmin, LeadStoreError, ADMIN_TOKEN_VARIABLE, adminMayGoTo } from './lead-store-admin.js';
export { createLeadStoreDatabase, openStoreDatabase, readStoreOffers, DATABASE_BINDING, ADMIN_SECRET } from './lead-store-database.js';
export { offersOfBuild, storeOffersOf, compareOffers, sayOffers, OffersRefused, OFFERS_DIFFER_FLAG } from './offers.js';
export { createStoreJobs } from './lead-store-jobs.js';

// A publisher wired to Cloudflare's real interface, or to another address that
// speaks the same calls (the tests' local fake). The key is read from env at
// the moment of each call, and goes to Cloudflare's interface or to this
// machine only: a call to any other address is refused before it is sent.
// sleep: how the waits between tries of a call are spent (the tests skip them).
// storeUrl: a lead store run on this machine, where "live" reads the store's
// offers of the site at its admin interface, as store-token reaches it; with
// none, through the store's own database with Cloudflare's key.
// onRecordWrite: called after each write of the site's record (record.js).
export function connectPublisher({ settings, stateDir, apiBase = REAL_API_BASE, storeUrl = null, env = process.env, fetch = globalThis.fetch, log, clock, sleep, onRecordWrite }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  const storeOffers =
    storeUrl === null || storeUrl === undefined ? null : (() => {
      const admin = createLeadStoreAdmin({ baseUrl: storeUrl, env, fetch, notAt: [apiBase] });
      return () => admin.siteOffers(settings.site);
    })();
  return createPublisher({ settings, stateDir, client, log, clock, secrets: () => secretsOf(env), storeOffers, onRecordWrite });
}

// The step that sets a new site's token for the lead store (store-token.js),
// wired to Cloudflare as the publisher is. With no storeUrl, the store is
// reached through its own database, with Cloudflare's key and no other
// (lead-store-database.js): the way for a store on Cloudflare, whose admin
// interface has no address. With storeUrl, an address on this machine, it is
// reached at its admin interface there, with the store's admin token, which
// goes to that address only (lead-store-admin.js refuses every other).
// Each key is read from env at the moment of a call.
// makeToken: for the tests, how the database's way makes a token.
export function connectStoreToken({ settings, stateDir, apiBase = REAL_API_BASE, storeUrl = null, env = process.env, fetch = globalThis.fetch, log, clock, sleep, newRun, makeToken }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  const store =
    storeUrl === null || storeUrl === undefined
      ? createLeadStoreDatabase({ client, accountId: settings.accountId, storeWorker: settings.leadStore?.service, ...(clock ? { clock } : {}), makeToken })
      : createLeadStoreAdmin({ baseUrl: storeUrl, env, fetch, notAt: [apiBase] });
  return createStoreTokenStep({ settings, stateDir, client, store, log, clock, newRun });
}

// The lead store's other admin jobs on Cloudflare (lead-store-jobs.js), wired
// as the step above is with no storeUrl: through the store's own database,
// with Cloudflare's key and no other. A store on one's own machine has its
// admin interface for these jobs, and is not reached here.
export function connectStoreJobs({ settings, apiBase = REAL_API_BASE, env = process.env, fetch = globalThis.fetch, clock, sleep }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  return createStoreJobs({ client, accountId: settings.accountId, storeWorker: settings.leadStore?.service, ...(clock ? { clock } : {}) });
}
