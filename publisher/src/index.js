// The publisher's front door.

import { createPublisher } from './publisher.js';
import { createCloudflareClient, createFetchTransport, REAL_API_BASE } from './cloudflare-client.js';
import { secretsOf } from './redact.js';
import { createStoreTokenStep } from './store-token.js';
import { createLeadStoreAdmin } from './lead-store-admin.js';

export { createPublisher, servedPath } from './publisher.js';
export { createCloudflareClient, createFetchTransport, CloudflareError, REAL_API_BASE, keyMayGoTo } from './cloudflare-client.js';
export { loadSettings, checkSettings } from './settings.js';
export { planPublish, formatPlan } from './dry-run.js';
export { readBuild, buildDigest } from './build.js';
export { FormRefused, postTargetsOf, formBindings } from './form-options.js';
export { TOKEN_VARIABLE } from './redact.js';
export { DraftRefused, DRAFT_PREVIEW_FLAG, carriesDraftStrip, readBuildJson, draftWordOf } from './draft.js';
export { createStoreTokenStep, checkStoreSite } from './store-token.js';
export { createLeadStoreAdmin, LeadStoreError, ADMIN_TOKEN_VARIABLE, adminMayGoTo } from './lead-store-admin.js';

// A publisher wired to Cloudflare's real interface, or to another address that
// speaks the same calls (the tests' local fake). The key is read from env at
// the moment of each call, and goes to Cloudflare's interface or to this
// machine only: a call to any other address is refused before it is sent.
// sleep: how the waits between tries of a call are spent (the tests skip them).
export function connectPublisher({ settings, stateDir, apiBase = REAL_API_BASE, env = process.env, fetch = globalThis.fetch, log, clock, sleep }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  return createPublisher({ settings, stateDir, client, log, clock, secrets: () => secretsOf(env) });
}

// The step that sets a new site's token for the lead store (store-token.js),
// wired to Cloudflare as the publisher is, and to the lead store's admin
// interface at storeUrl. Two keys are read from env, each at the moment of a
// call: Cloudflare's, which goes to Cloudflare's interface or to this machine
// only, and the store's admin token, which goes to storeUrl only, and never
// to the address that the calls to Cloudflare go to.
export function connectStoreToken({ settings, stateDir, apiBase = REAL_API_BASE, storeUrl, env = process.env, fetch = globalThis.fetch, log, clock, sleep, newRun }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  const store = createLeadStoreAdmin({ baseUrl: storeUrl, env, fetch, notAt: [apiBase] });
  return createStoreTokenStep({ settings, stateDir, client, store, log, clock, newRun });
}
