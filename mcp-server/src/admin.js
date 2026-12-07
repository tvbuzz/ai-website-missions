// What the studio does around a site, outside any assistant: set a site up from
// a folder in the generator's layout, and put its first version live.
import { cleanup, photoCopiesOf } from './build.js';
import { heldCoreRefusal } from './rollout.js';

export const STUDIO = (account) => ({ account, assistant: { name: 'studio setup' } });

// Version 1 of a new site, from a folder such as ../sites/sample. The account
// is made if it is not there; `email` is where its sign-in codes go.
export async function seedSite({ sites, auth }, { id, account, accountName, email, from, name, timezone = 'UTC' }) {
  await auth.createAccount({ id: account, name: accountName || account, email });
  const store = await sites.create({ id, account, name: name || id, timezone });
  await store.importFolder(from, { by: STUDIO(account) });
  return store;
}

// Previews the newest version and makes it live, the same way the tools do.
// db: the database, where the core roll-out keeps its hold; given, a build
// on a core the hold names does not go live (rollout.js, heldCoreRefusal).
export async function goLive({ store, publisher, check, db = null }) {
  const n = store.head();
  const r = await check(store, n);
  try {
    if (!r.passed || !r.outDir) throw new Error(`Version ${n} of ${store.site.id} did not pass its check: ${r.summary} ${(r.problems || []).join('; ')}`);
    const held = db ? await heldCoreRefusal(db, r.manifest?.core) : null;
    if (held) throw new Error(`Version ${n} of ${store.site.id} was not made live: ${held}`);
    const { url } = await publisher.preview(store.site.id, n, r.outDir);
    const photoCopies = await photoCopiesOf(store, n, r);
    await store.recordPreview(n, { by: STUDIO(store.site.account), preview_address: url, ...(photoCopies.length ? { photo_copies: photoCopies } : {}), ...(r.manifest?.core ? { core: r.manifest.core } : {}), check: { ran: true, passed: true, kind: r.kind, summary: r.summary, problems: [], seconds: r.seconds ?? null }, pages: r.manifest.pages.map((p) => ({ path: p.path, sha: p.sha })) });
    await publisher.makeLive(store.site.id, n);
    await store.setLive(n, { by: STUDIO(store.site.account), how: 'publish' });
    return n;
  } finally { cleanup(r.dir); }
}

// The same pieces the server builds, for the command-line tools: the database
// and the files of a data folder, with copies of the sites in a folder of
// this process's own (removed by close). Sign-in codes are mailed into
// <dataDir>/mail, as the server on one machine does.
export async function openData(dataDir, url) {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { localSites } = await import('./store.js');
  const { Auth } = await import('./auth.js');
  const { LocalPublisher } = await import('./publisher.js');
  const { folderMailer } = await import('./mail.js');
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'site-control-copies-'));
  const { db, bucket, sites } = await localSites(dataDir, { cache });
  const auth = new Auth({ db, issuer: url, resource: `${url}/mcp`, sites, mailer: folderMailer(path.join(dataDir, 'mail')) });
  const publisher = new LocalPublisher(path.join(dataDir, 'published'));
  return { sites, auth, publisher, db, bucket, close: () => { db.close(); fs.rmSync(cache, { recursive: true, force: true }); } };
}
