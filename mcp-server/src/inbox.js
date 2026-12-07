// The Yomli inbox (../../inbox), joined to site control: Yomli's weekly
// articles go live on a client's site with no person running a command.
//
// The inbox's door is a route of the front Worker (front/front.js): it checks
// Yomli's signature, keeps the hand-over in the file storage, writes a job in
// the database and wakes the runner here, in the server's container. The
// runner (../../inbox/src/runner.js) takes the job, and here its parts are
// site control's own:
//
//   the site's source   the site's newest version in the store (store.js);
//                       the articles become a new version of it, made by
//                       the inbox (tool "yomli") and named so in its history
//   writing them in     a job of the work process (jobs.js, "inbox"), with its
//   and the build       memory and stack limits and a time limit of its own,
//                       inbox-seconds; the server's process loads neither the
//                       generator nor the Markdown library
//   going live          the server's publisher (golive.js where hosted, the
//                       stand-in on one machine): the build goes up as that
//                       version, and is made live, as preview and publish do
//
// A site's draft is the client's. Where it holds changes that the client has
// not published, or the site has never gone live, the articles are written
// into the draft and nothing is sent: they go live with the client's next
// publish. A version that only the inbox made since what is live (an earlier
// hand-over that stopped before its switch) is sent.
//
// The client may take the site back (undo) while the inbox's build goes up.
// Their take-back stands: the inbox never makes its version live over it, and
// never undoes it. If it left the articles out of the client's draft, they are
// put back into the draft as a version of their own, which waits for the
// client's publish (keep, below); where that is not safe, the receipt says
// plainly that Yomli must send them again.
//
// The client's yes to an article that waits for it is the tool
// release_articles (tools.js), which writes a release job; connecting Yomli
// for a site is the studio's (connectYomli, below; bin/yomli-keys.js).
import fs from 'node:fs';
import path from 'node:path';
import { createRunner, Lasting, LiveMoved } from '../../inbox/src/runner.js';
import { createWakeHandler } from '../../inbox/src/server.js';
import { setSiteKeys, siteKeys } from '../../inbox/src/queue.js';
import { KEY_ID } from '../../inbox/src/sign.js';
import { StoreError } from './store.js';
import { LiveMoved as PublisherLiveMoved } from './publisher.js';
import { InputError } from './input-error.js';
import { readBack } from './work.js';
import { oneAtATime as inLine } from './tools.js';
import { heldCoreRefusal } from './rollout.js';

// Who made a version that the inbox made, in its history.
export const INBOX_BY = { account: 'yomli', assistant: { name: 'Yomli inbox' } };
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* cleared at the next start */ } };

// Whether what is live can take the version `base` as it is: base has the live
// content, or every version since the live one was the inbox's own (an
// earlier hand-over that was kept and stopped before its switch).
function onlyInboxSinceLive(store, base) {
  const live = store.live();
  if (!live) return false;
  const serves = live.serves_build_of ?? live.version;
  for (let n = base; n >= 1; n--) {
    if (store.same(n, serves)) return true;
    if (!inboxOnly(store.version(n))) return false;
  }
  return false;
}

// A version that the inbox made and may send by itself. One that put articles
// back into the draft after the client's take-back (keep, below) is the
// inbox's too, but waits for the client's publish, as a change of theirs does.
const inboxOnly = (v) => v.tool === 'yomli' && !v.details?.waits_for_client;

// The files a run of the inbox's own versions changed, ending at `version`:
// { paths, before, after } against the version before that run. The run is of
// versions that never went live (a send that stopped before its switch): one
// that went live is where the client's site stood.
function inboxChanges(store, version) {
  let b = version - 1;
  while (b >= 1 && inboxOnly(store.version(b)) && !store.wasLive(b)) b--;
  const before = store.tree(Math.max(b, 0)), after = store.tree(version);
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((p) => before[p] !== after[p]).sort();
  return { paths, before, after };
}

// What is live, as a mark that changes each time it does: the live log only
// grows, and each entry has its time. The hold check below reads it, and the
// switch (storeGoLive.makeLive) refuses if it is no longer the same.
const liveMark = (store) => { const log = store.liveLog(); return `${log.length}:${log.at(-1)?.at ?? ''}`; };

// The files of what is live: of the version the go-live module serves, where
// the go-live step said which (null: none); else of what the site's log names
// last. The module's word is the newer: the log entry of a switch that
// another server made can land after it.
function liveTreeOf(store, version) {
  if (version === null) return {};
  if (Number.isInteger(version) && version >= 1 && version <= store.head()) return store.tree(version);
  const live = store.live();
  return live ? store.tree(live.version) : {};
}

// The runner's prepare (see runner.js): the site's newest version, the
// articles written in and the site built, in a work process.
export function storePrepare({ sites, work, holds = null }) {
  return async (job, { data, pendingBefore }) => {
    let store;
    try { store = await sites.open(job.site); } catch (e) {
      if (e instanceof StoreError && e.code === 'no_site') throw new Lasting(`there is no site "${job.site}" here`);
      throw e;
    }
    const base = store.head();
    if (base < 1) throw new Lasting(`the site "${job.site}" has no content yet`);
    let a;
    try {
      a = await work.run(job.site, { kind: 'inbox', store: store.dir, base, inbox: { kind: job.kind, data, ids: job.ids ?? null, pendingBefore } }, { keep: true, lifeSeconds: work.limits.inboxSeconds });
    } catch (e) {
      // A limit that ran out, or a site whose line is full: tried again later.
      if (e instanceof InputError) throw new Error(`the work process did not finish: ${e.message}`);
      throw e;
    }
    const dir = a.dir;
    if (a.lasting) { rm(dir); throw new Lasting(a.lasting); }
    // The hold check, and what was live when it was made: the client may
    // publish or take a version back while the build goes up, and then the
    // switch is not the inbox's to make (storeGoLive.makeLive).
    const liveSeen = liveMark(store);
    const built = a.built ? { out: path.join(dir, 'out'), pub: path.join(dir, 'out', 'public'), draft: a.built.draft, version: base, liveSeen } : null;
    // A site whose changes are paused (holds.js: its client's payments stopped) takes the
    // articles into its draft, and sends nothing: what is live stays as it was.
    const paused = holds ? await holds.of(job.site) : null;
    const hold = paused ? 'the site\'s changes are paused while its payments are settled, so nothing was sent; the articles are in its draft, and go live with the client\'s next publish once changes work again'
      : onlyInboxSinceLive(store, base) ? null
      : !store.live() ? 'the site has not gone live yet, so nothing was sent; the articles are in its draft, and go live with its first publish'
        : 'the site\'s draft holds changes that its client has not published, so nothing was sent; the articles are in the draft, and go live with the client\'s next publish';
    return {
      articles: a.articles,
      notes: a.notes,
      built,
      buildError: a.buildError,
      hold,
      // The changed files become a new version, made from `base`. If the client
      // made one since, the store refuses it, and the job is tried again later.
      async save() {
        if (!a.changes.length) return base;
        const changes = a.changes.map((c) => (c.remove ? { path: c.path, remove: true } : { path: c.path, data: readBack(path.join(dir, 'changes', String(Number(c.file)))) }));
        const record = await inLine(job.site, async () => {
          if (store.head() !== base) throw new Error(`the site moved on to version ${store.head()} while the articles were written into version ${base}`);
          const tree = store.applyChanges(base, changes);
          const live = a.articles.filter((x) => x.state === 'live' || x.state === 'updated').length;
          const held = a.articles.filter((x) => x.state === 'held').length;
          const summary = `Yomli: ${[live ? `${live} article${live === 1 ? '' : 's'} written in` : '', held ? `${held} held` : ''].filter(Boolean).join(', ') || 'articles written in'}`;
          return store.commit({ base, tree, by: INBOX_BY, tool: 'yomli', summary });
        });
        if (built) built.version = record.version;
        return record.version;
      },
      // After the go-live step: whether the client's draft still holds the
      // articles of the inbox's version. The client may take the site back
      // (undo) while the build goes up: their take-back stands, and is never
      // undone here. If it left the articles out of the draft, they are put
      // back into it as a version of their own, which waits for the client's
      // publish, but only where that is safe: the draft has not changed since
      // (head: the draft's version when the switch was made or refused), and
      // each file the articles change is in the draft as the inbox found it.
      // Otherwise nothing is written, and the receipt asks Yomli to send them
      // again. Returns { held } (the draft holds them), { put: version } or
      // { lost: why }, and { live } where what is live holds them.
      // The site is read afresh, as the database holds it over all servers:
      // a change that another server made since this copy was opened (the
      // client's take-back there) counts. live: the version live as the
      // go-live module has it, where the go-live step said; else the site's log.
      async keep({ version, head, live: liveVersion }) {
        return inLine(job.site, async () => {
          const store = await sites.open(job.site);
          const v = store.version(version);
          if (!v || v.tool !== 'yomli') return { held: true };
          const { paths, before, after } = inboxChanges(store, version);
          const liveTree = liveTreeOf(store, liveVersion);
          const isLive = paths.every((p) => liveTree[p] === after[p]);
          // What came after the switch is the client's, as after any job: only
          // the draft as it stood then counts.
          if (head != null && head <= store.head() && paths.every((p) => store.tree(head)[p] === after[p])) return { held: true, live: isLive };
          const now = store.head();
          const draft = store.tree(now);
          const missing = paths.filter((p) => draft[p] !== after[p]);
          if (!missing.length) return { held: true, live: isLive };
          if (head == null || now !== head) return { lost: 'its client changed the draft again before the articles could be put back into it', live: isLive };
          const clash = missing.filter((p) => draft[p] !== before[p]);
          if (clash.length) return { lost: 'its client took the site back to a version in which the files these articles change are different, so they could not be put back without writing over that', live: isLive };
          const tree = { ...draft };
          for (const p of missing) { if (after[p] === undefined) delete tree[p]; else tree[p] = after[p]; }
          const record = await store.commit({
            base: now, tree, by: INBOX_BY, tool: 'yomli',
            summary: `Yomli: the articles of version ${version} put back into the draft after the client's take-back; they go live with the client's next publish`,
            details: { waits_for_client: true, articles_of: version },
          });
          return { put: record.version, live: isLive };
        });
      },
      async close() { rm(dir); },
    };
  };
}

// The runner's way to going live: the server's publisher, as preview and
// publish use it, in the site's line for going live (tools.js).
// db: where the core roll-out keeps its hold (rollout.js). A build on a core
// the hold names is not made live: the job is tried again later, as a
// client's publish is refused and tried again, and its articles wait in
// their version meanwhile.
export function storeGoLive({ sites, publisher, db = null }) {
  return {
    async publish(site, build) {
      const store = await sites.open(site);
      const version = build.version;
      return inLine(`${site}:live`, async () => {
        const live = store.live();
        if (live && store.same(live.serves_build_of ?? live.version, version)) return { version, unchanged: true };
        const { url } = await publisher.preview(site, version, build.out);
        const manifest = JSON.parse(readBack(path.join(build.out, 'build.json')).toString('utf8'));
        await store.recordPreview(version, {
          by: INBOX_BY, preview_address: url,
          // The core it was built on, as a preview by the tools records it: the core roll-out and its hold read it.
          ...(manifest.core ? { core: manifest.core } : {}),
          check: { ran: true, passed: true, kind: 'build-only', summary: `${manifest.pages.length} pages built by the Yomli inbox. (Build only: the browser check was not run.)`, problems: [], seconds: null },
          pages: manifest.pages.map((p) => ({ path: p.path, sha: p.sha })),
        });
        return { version, previewUrl: url };
      });
    },
    // seen: what was live at the job's hold check (built.liveSeen). If the
    // client has published or taken a version back since, what is live is
    // their choice, and the inbox does not put its own version over it: it
    // refuses. Either way it gives the draft's version at that moment (head,
    // on its answer or on the refusal), for the runner's keep(), as the
    // database holds it over all servers: this process's copy of the site
    // may be older (another server's change since it was opened), and a
    // take-back made there must count. On a refusal it gives too the version
    // live as the go-live module has it (live): the site's log may not yet
    // name another server's switch.
    // The line here holds in this process only, and the site's log may not yet
    // name a switch that another server made: so the switch itself is made
    // only while the build the log names (as it stood at the check) is still
    // the one live, as the go-live module reads it under the site's lease over
    // all servers (onlyIfLive), and the log entry is written under that same
    // lease (afterSwitch), so no other server's switch lands between the two.
    // A refusal for either reason is the inbox's LiveMoved, with head.
    async makeLive(site, version, { seen } = {}) {
      const store = await sites.open(site);
      return inLine(`${site}:live`, async () => {
        const draftNow = () => sites.headOf(site);
        const live = store.live();
        if (live && store.same(live.serves_build_of ?? live.version, version)) return { head: await draftNow() };
        // now: the version live by the go-live module, where it said so.
        const moved = async (now) => {
          const head = await draftNow();
          if (now === undefined) now = publisher.liveVersion ? await publisher.liveVersion(site) : live ? live.serves_build_of ?? live.version : null;
          return Object.assign(new LiveMoved(`what is live on the site changed while the articles were being sent (its client published or took a version back: version ${now ?? 'none'} is live now), so the inbox did not make its version ${version} live over that; the articles are in version ${version}, and go live when the client publishes a version that holds them`), { head, live: now ?? null });
        };
        if (seen != null && liveMark(store) !== seen) throw await moved();
        const held = db ? await heldCoreRefusal(db, store.preview(version)?.core) : null;
        if (held) throw new Error(`version ${version} was not made live: the studio has held back the shared core it was built on; the articles are in version ${version}, and the inbox tries again later`);
        let logged = false;
        let head = null;
        // Under the go-live module's lease, once the switch is made: the log
        // entry, then the draft's version at the switch (read again after the
        // lease if the database did not answer then: the switch stands).
        const log = async () => { logged = true; await store.setLive(version, { by: INBOX_BY, how: 'yomli' }); head = await draftNow().catch(() => null); };
        let out;
        try {
          out = await publisher.makeLive(site, version, { onlyIfLive: live ? live.serves_build_of ?? live.version : undefined, afterSwitch: log });
        } catch (e) {
          if (e instanceof PublisherLiveMoved && !logged) throw await moved(e.live ?? null);
          throw e;
        }
        if (!logged) await log();
        if (head == null) head = await draftNow();
        // The draft as it stood at the switch: the runner asks keep() whether it holds the articles.
        return { ...out, head, live: version };
      });
    },
  };
}

// The runner and its door in the server: the door takes the front's wake, at
// /_internal/inbox/run, with the internal secret only.
export function startInbox({ sites, db, bucket, publisher, work, holds = null, secret, log = () => {} }) {
  const runner = createRunner({
    db, files: bucket, prepare: storePrepare({ sites, work, holds }), goLive: storeGoLive({ sites, publisher, db }),
    log: (line) => log({ level: 'info', inbox: String(line).slice(0, 2000) }),
  });
  const door = createWakeHandler({ runner, secret, log: (line) => log({ level: 'error', inbox: String(line).slice(0, 2000) }) });
  return { runner, door, wake: () => door.run(), idle: () => door.idle() };
}

// The studio connects Yomli for a site: the key ids whose secrets Yomli is
// given (inbox/bin/inbox.js works a secret out). An empty list stops the site
// taking hand-overs. Giving Yomli the secret is the owner's step.
export async function connectYomli({ db, sites }, site, keyIds) {
  if (!(await sites.exists(site))) throw new Error(`No site "${site}" is stored here`);
  const ids = [...new Set(keyIds.map(String))];
  for (const id of ids) if (!KEY_ID.test(id)) throw new Error(`"${id}" is not a key id: 1 to 32 letters, digits, "-" or "_"`);
  await setSiteKeys(db, site, ids, Math.floor(Date.now() / 1000));
  return siteKeys(db, site);
}
