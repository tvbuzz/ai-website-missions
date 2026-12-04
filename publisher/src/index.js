// The publisher's front door.

import { createPublisher } from './publisher.js';
import { createCloudflareClient, createFetchTransport, REAL_API_BASE } from './cloudflare-client.js';

export { createPublisher, servedPath } from './publisher.js';
export { createCloudflareClient, createFetchTransport, CloudflareError, REAL_API_BASE } from './cloudflare-client.js';
export { loadSettings, checkSettings } from './settings.js';
export { planPublish, formatPlan } from './dry-run.js';
export { readBuild, buildDigest } from './build.js';
export { TOKEN_VARIABLE } from './redact.js';

// A publisher wired to Cloudflare's real interface, or to another address that
// speaks the same calls (the tests' local fake). The key is read from env at
// the moment of each call.
export function connectPublisher({ settings, stateDir, apiBase = REAL_API_BASE, env = process.env, fetch = globalThis.fetch, log, clock }) {
  const transport = createFetchTransport({ env, fetch });
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport });
  return createPublisher({ settings, stateDir, client, log, clock });
}
