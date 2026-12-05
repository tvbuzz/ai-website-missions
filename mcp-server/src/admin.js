// What the studio does around a site, outside any assistant: set a site up from
// a folder in the generator's layout, and put its first version live.
import path from 'node:path';
import { Sites } from './store.js';
import { Auth } from './auth.js';
import { LocalPublisher } from './publisher.js';
import { cleanup } from './build.js';

export const STUDIO = (account) => ({ account, assistant: { name: 'studio setup' } });

// Version 1 of a new site, from a folder such as ../sites/sample.
export function seedSite({ sites, auth }, { id, account, accountName, from, name, timezone = 'UTC' }) {
  auth.createAccount({ id: account, name: accountName || account });
  const store = sites.create({ id, account, name: name || id, timezone });
  store.importFolder(from, { by: STUDIO(account) });
  return store;
}

// Previews the newest version and makes it live, the same way the tools do.
export async function goLive({ store, publisher, check }) {
  const n = store.head();
  const r = await check(store, n);
  try {
    if (!r.passed || !r.outDir) throw new Error(`Version ${n} of ${store.site.id} did not pass its check: ${r.summary} ${(r.problems || []).join('; ')}`);
    const { url } = await publisher.preview(store.site.id, n, r.outDir);
    store.recordPreview(n, { by: STUDIO(store.site.account), preview_address: url, check: { ran: true, passed: true, kind: r.kind, summary: r.summary, problems: [], seconds: r.seconds ?? null }, pages: r.manifest.pages.map((p) => ({ path: p.path, sha: p.sha })) });
    await publisher.makeLive(store.site.id, n);
    store.setLive(n, { by: STUDIO(store.site.account), how: 'publish' });
    return n;
  } finally { cleanup(r.dir); }
}

// The same pieces the server builds, for the command-line tools.
export function openData(dataDir, url) {
  const sites = new Sites(dataDir);
  const auth = new Auth({ dir: path.join(dataDir, 'auth'), issuer: url, resource: `${url}/mcp`, sites });
  const publisher = new LocalPublisher(path.join(dataDir, 'published'));
  return { sites, auth, publisher };
}
