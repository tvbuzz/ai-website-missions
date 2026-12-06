// The publisher's front door.

import { createPublisher } from './publisher.js';
import { createCloudflareClient, createFetchTransport, REAL_API_BASE } from './cloudflare-client.js';
import { secretsOf } from './redact.js';

export { createPublisher, servedPath } from './publisher.js';
export { createCloudflareClient, createFetchTransport, CloudflareError, REAL_API_BASE, keyMayGoTo } from './cloudflare-client.js';
export { loadSettings, checkSettings } from './settings.js';
export { planPublish, formatPlan } from './dry-run.js';
export { readBuild, buildDigest } from './build.js';
export { TOKEN_VARIABLE } from './redact.js';
export { DraftRefused, DRAFT_PREVIEW_FLAG, carriesDraftStrip, readBuildJson, draftWordOf } from './draft.js';

// A publisher wired to Cloudflare's real interface, or to another address that
// speaks the same calls (the tests' local fake). The key is read from env at
// the moment of each call, and goes to Cloudflare's interface or to this
// machine only: a call to any other address is refused before it is sent.
// sleep: how the waits between tries of a call are spent (the tests skip them).
// onRecordWrite: called after each write of the site's record (record.js).
export function connectPublisher({ settings, stateDir, apiBase = REAL_API_BASE, env = process.env, fetch = globalThis.fetch, log, clock, sleep, onRecordWrite }) {
  const transport = createFetchTransport({ env, fetch, sleep });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  return createPublisher({ settings, stateDir, client, log, clock, secrets: () => secretsOf(env), onRecordWrite });
}
