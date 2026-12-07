// Publishing through the go-live module (../../publisher), behind the same
// three acts as the stand-in in publisher.js:
//
//   preview(siteId, version, buildDir)  the build goes up as a new version;
//                                       nothing a visitor sees changes. The
//                                       answer is the preview's own address.
//   makeLive(siteId, version)           that version goes live.
//   takeBack(siteId, toVersion)         a version that was live before goes
//                                       live again, byte for byte.
//
// Two Workers a site, each with its own random name, made once and kept with
// the site in the database (sites.hosting):
//
//   the live Worker     "aiws-" and 16 random hex digits. Its own workers.dev
//                       address is the live copy; that address is public, so
//                       its name is too. Version addresses are switched off
//                       on it: none of its versions can be opened before it
//                       is live.
//   the preview Worker  "aiwp-" and 32 random hex digits (128 bits). Each
//                       preview goes up as a version of it, and Cloudflare
//                       gives that version an address of its own: 8 hex
//                       digits of the version, then this name. Nothing is ever
//                       made live on it, and its workers.dev address is off.
//
// So whoever knows a site's live copy, or its public domain, learns nothing of
// where its drafts are: 128 random bits stand between them, which nobody
// guesses. (On one Worker a preview was 8 hex digits, 32 bits, beyond the
// live copy's name: about four billion tries.) A build that is no draft goes
// up to both Workers at preview time, the same folder, so what goes live is
// what was checked; a draft goes to the preview Worker only, as it is never
// made live. How Cloudflare forms a version's address, and that switching
// version addresses off on a Worker closes them, rest on memory: the
// read-me's "What a first real run must show" lists them.
//
// The go-live module keeps its own record of each Worker in a folder
// (record.json, builds/<n>/, blobs/<sha256>), and the way back rests on it.
// Here that folder is a copy only: the records live in the file storage, the
// live Worker's under publisher/<site>/ and the preview Worker's under
// publisher/<site>/preview/. They are brought down before each act, and every
// write of a record is sent up as it is made, its new files first and
// record.json last. The module notes a switch in its record before it asks
// Cloudflare for it; that write must reach the storage, or the switch is not
// asked for. So a server that dies between the switch and its record leaves a
// stored record that says a switch was under way, and the next act on that
// site, or recover() at the next start, asks Cloudflare what is live and
// settles it. The site's entry in the database (which version is live, and
// which were) is read from the live Worker's record after each act, never
// kept apart from it.
//
// One act a site at a time, over all servers: a lease in the database
// (publish_locks) is held for the act, and renewed while it runs, and within
// this process acts on one site wait for each other. Each server has a name
// of its own, the same at each of its starts (the supervisor gives it); a
// lease under that name, found at a start, was left by an earlier start of
// the same server, which is gone, and recover() takes it over. A lease under
// another server's name is that server's, and is waited for.
//
// Which of our versions a switch put live is written down beside the switch:
// two versions with the same content share one build of the go-live module,
// whose record names only the build.
//
// What a version's address is, and what the account's workers.dev subdomain
// is, the go-live module learns from Cloudflare's answers. The live address
// before a domain is attached is the live Worker's own on workers.dev;
// attaching a domain is a later module's work.
//
// Errors: what the site's state or the host refuses comes back as a
// PublishError, in words for the client. Anything else is a fault of the
// server, written in the log with the module's own words, and passed on as it
// is.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { connectPublisher, connectStoreToken, connectStoreJobs, checkSettings, createCloudflareClient, createFetchTransport, REAL_API_BASE, CloudflareError, DraftRefused, FormRefused, FormOptionsRefused, OffersRefused } from '../../publisher/src/index.js';
import { PublishError, LiveMoved } from './publisher.js';
import { KEY } from './bucket.js';

const SITE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Host names as they are compared: lower-case, no final dot, "www." taken off; two names are
// related when they are one domain or one sits inside the other (blog.x.example in x.example).
// A host related to another site's is not routed: it is in that site's zone, or holds it.
const hostKey = (h) => { const n = String(h ?? '').trim().toLowerCase().replace(/\.+$/, ''); return n.startsWith('www.') ? n.slice(4) : n; };
const relatedHosts = (a, b) => { const x = hostKey(a); const y = hostKey(b); return Boolean(x && y) && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`)); };
const LEASE_SECONDS = 600;
const RECORD = 'record.json';
const PREVIEWS = 'preview';
const HANDLER = 'worker.js';

// ---- the form's script ------------------------------------------------------------

// The build's form function goes up as it is: worker/lead-handler.js is one
// file with no imports, which the generator writes so that it can go up on
// its own where a host takes a single module. (worker/index.js only passes it
// on.) The addresses it answers come from the sketch of the deploy settings
// that the generator writes beside the build (wrangler.example.jsonc,
// run_worker_first). The form's options (its address, the thank-you page,
// the cookie and the way with campaign tags) are not read here: the go-live
// module reads them from the build's own record of them (build.json, "form"),
// the one statement of them, refuses a record it does not know, and sends
// them up as plain settings of each version. Answers null for a build with
// no form function of its own (its form posts to another host): the module
// then puts up its own small script.
export function siteScript(buildDir) {
  const file = path.join(buildDir, 'worker', 'lead-handler.js');
  const example = path.join(buildDir, 'wrangler.example.jsonc');
  if (!fs.existsSync(example)) return null;
  const parsed = JSON.parse(fs.readFileSync(example, 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'));
  const paths = (parsed.assets?.run_worker_first || []).filter((p) => typeof p === 'string');
  if (!paths.length) return null;
  if (!fs.existsSync(file)) throw new Error('the build names paths for its form function and has no worker/lead-handler.js');
  const source = fs.readFileSync(file, 'utf8');
  if (/^\s*import\s/m.test(source)) throw new Error('worker/lead-handler.js imports another file, and goes up as one file');
  return { source, paths };
}

// ---- the adapter ----------------------------------------------------------------

// What a record write throws when the note of a switch could not be stored:
// the switch is then not asked for.
class NoteNotKept extends Error {}

export class GoLivePublisher {
  // sites: the Sites of store.js (its hosting column holds each site's Workers
  //   and how our versions map onto the go-live module's);
  // db, bucket: the database and the file storage;
  // dataDir: where this server may keep copies; the folder golive/ there is
  //   emptied at start;
  // accountId, apiBase, env, fetch: as the go-live module takes them. The key
  //   is read from env (CLOUDFLARE_API_TOKEN) at each call, by the module;
  // siteFetch: the fetch that reads a site as visitors get it (verifyLive);
  // subdomain: the account's workers.dev subdomain, for the live address;
  // name: this server's, the same at each of its starts and another for
  //   every other server: a lease held under it when recover() runs was left
  //   by an earlier start of this server, which is gone. Without one, a new
  //   name, so that no other server's lease is ever taken for this one's.
  // leadStore: the name of the lead store's Worker on the same account, or
  //   null for sites whose form keeps nothing yet. With it, every build that
  //   goes up to a site's live Worker is linked to the store, and the first
  //   publish of a site sets its token for the store (#storeToken).
  constructor({ sites, db, bucket, dataDir, accountId, subdomain, apiBase, env = process.env, fetch = globalThis.fetch, siteFetch = globalThis.fetch, compatibilityDate = '2026-12-01', plan = 'paid', log = () => {}, clock, sleep, leaseSeconds = LEASE_SECONDS, name = `site-control-${crypto.randomBytes(8).toString('hex')}`, leadStore = null }) {
    if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new Error('GoLivePublisher\'s name is lower-case letters, digits and "-"');
    if (!sites || !db || !bucket || !dataDir) throw new Error('GoLivePublisher needs the sites, the database, the file storage and a folder');
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(subdomain || '')) throw new Error('GoLivePublisher needs the account\'s workers.dev subdomain');
    if (leadStore !== null && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(String(leadStore))) throw new Error('GoLivePublisher\'s leadStore is the name of the lead store\'s Worker: lower-case letters, digits and "-"');
    Object.assign(this, { sites, db, bucket, accountId, subdomain, apiBase, env, fetch, siteFetch, compatibilityDate, plan, log, clock, sleep, leaseSeconds, name, leadStore });
    this.root = path.join(path.resolve(dataDir), 'golive');
    fs.rmSync(this.root, { recursive: true, force: true });
    for (const kind of ['live', PREVIEWS]) fs.mkdirSync(path.join(this.root, kind), { recursive: true });
    this.turns = new Map();
    this.remote = new Map();
    this.unsent = new Set();
    // What the file storage holds under each key of a build's own files, as
    // this server last read or wrote it: a sha256 of the bytes.
    this.sums = new Map();
  }

  // ---- the three acts ----

  async preview(siteId, version, buildDir) {
    this.#site(siteId);
    if (!Number.isInteger(version) || version < 1) throw new PublishError(`There is no version ${version}`);
    const pub = path.join(buildDir, 'public');
    if (!fs.existsSync(path.join(pub, 'index.html'))) throw new PublishError('That folder holds no built site');
    return this.#act(siteId, async (hosting) => {
      // A version that has been live keeps the build it went live with.
      const kept = hosting.versions[version];
      if (kept && hosting.history.includes(version)) return { url: kept.url, kept: true };
      let handler;
      try { handler = siteScript(buildDir); } catch (e) { this.log({ level: 'error', site: siteId, publisher: `the form's script could not be joined into one: ${e.message}` }); throw new PublishError('The site\'s form script could not be prepared for the host'); }
      const manifest = readJson(path.join(buildDir, 'build.json'));
      const draft = manifest?.draft === true;
      const message = `Version ${version}`;
      // The preview Worker first: its version's own address is the preview.
      const previews = await this.#publisher(siteId, hosting, PREVIEWS, handler);
      const shown = await this.#call(siteId, 'preview', () => previews.publish(pub, { message, draftForPreview: draft }));
      if (!shown.previewUrl) throw new PublishError('The host gave no address for the preview');
      // Then the same folder to the live Worker, where it waits, with no
      // address, until it is made live. A draft is never made live.
      let n = null;
      let d = null;
      if (shown.draft !== true) {
        const live = await this.#publisher(siteId, hosting, 'live', handler);
        const kept = await this.#call(siteId, 'preview', () => live.publish(pub, { message }));
        n = kept.version;
        d = kept.digest ?? null;
      }
      const url = new URL(shown.previewUrl).href;
      // d: the live Worker's own digest of the build, so that a later switch
      // can tell that build number n is still this build.
      hosting.versions[version] = { n, d, p: shown.version, url, draft: shown.draft === true };
      return { url };
    });
  }

  // onlyIfLive: the switch is made only while that version is the one live,
  // as read inside this act, under the site's lease over all servers; else it
  // throws LiveMoved and changes nothing. afterSwitch: run under the same
  // lease once the switch is made, so that what the caller writes of it (the
  // site's log) lands before any other server's switch can follow.
  async makeLive(siteId, version, { onlyIfLive, afterSwitch } = {}) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[version];
      if (kept?.draft === true) throw new PublishError('This build is marked as a draft, and a draft is never made live');
      if (!kept || kept.n == null) throw new PublishError(`There is no kept build of version ${version}`);
      if (onlyIfLive !== undefined && !sameLive(hosting, onlyIfLive)) throw new LiveMoved(`Version ${hosting.live ?? 'none'} is live now, not version ${onlyIfLive}`, hosting.live ?? null);
      this.#sameBuild(siteId, version, kept);
      const publisher = await this.#publisher(siteId, hosting, 'live', null);
      await this.#storeToken(siteId, hosting, version, kept);
      await this.#asking(siteId, hosting, version, kept);
      await this.#call(siteId, 'make live', () => publisher.makeLive(kept.n, { message: `Version ${version} made live` }));
      await this.#storeWords(siteId, kept);
      if (afterSwitch) await afterSwitch();
      return { url: this.liveAddress(hosting), version };
    });
  }

  async takeBack(siteId, toVersion) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[toVersion];
      // A version was live if its build was: two versions with the same
      // content share one build, and taking the site back to either puts the
      // same bytes live.
      const record = readJson(path.join(this.#local(siteId, 'live'), RECORD));
      const wasLive = hosting.history.includes(toVersion) || (kept?.n != null && (record?.history || []).some((e) => e.to === kept.n));
      if (!kept || kept.n == null || !wasLive) throw new PublishError(`Version ${toVersion} was never live, so there is nothing to take the site back to`);
      this.#sameBuild(siteId, toVersion, kept);
      const publisher = await this.#publisher(siteId, hosting, 'live', null);
      await this.#asking(siteId, hosting, toVersion, kept);
      await this.#call(siteId, 'take back', () => publisher.takeBack({ to: kept.n, message: `Back to version ${toVersion}` }));
      await this.#storeWords(siteId, kept);
      return { url: this.liveAddress(hosting), version: toVersion };
    });
  }

  // ---- for the server and for tests; not part of the three acts ----

  // At a start, before this server acts on the site: if the site's stored
  // record says a switch was under way when a server stopped, Cloudflare is
  // asked what is live, and the record and the site's entry follow it. A
  // lease that an earlier run of this server left (same name) is taken over:
  // that run is gone, and acts within this process wait for each other, so no
  // act of this run holds it. Answers the version that is live by the record
  // after that; null if none. A site that never went up is not asked about.
  async recover(siteId) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      const local = this.#local(siteId, 'live');
      const data = readJson(path.join(local, RECORD));
      if (data?.pending && hosting.worker) {
        const publisher = await this.#publisher(siteId, hosting, 'live', null);
        await this.#call(siteId, 'recover', () => publisher.status());
        this.#follow(siteId, hosting);
      }
      return hosting.live ?? null;
    }, { takeOver: true });
  }

  // Routes the site's host names to its live Worker (the go-live module's
  // attachHosts): the site's own host and its twin with or without "www.", and
  // an old site's hosts, so that an old address on any of them reaches the
  // site's redirects. canonical, one of the hosts, is the site's own: every
  // other host then sends each request on to the same path there, by a
  // redirect rule in its zone. Answers { hosts, canonical, redirects }; the
  // site's entry keeps them.
  //
  // A host that another site's entry here holds (routed to it, or named as its
  // canonical host or as one it sends on) is refused by name, and nothing is
  // routed: Cloudflare refuses a host that is attached to another Worker, but
  // our own record of which site has which host is checked first, so that a
  // host it lists for another site is never taken, whatever Cloudflare shows.
  // Then each host is claimed for the site in the database (host_claims, one
  // row a host), so that two sites asking at the same moment end with one.
  async attachHosts(siteId, hosts, { canonical = null } = {}) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      if (hosting.live == null) throw new PublishError('Nothing of this site is live yet, so no host name is routed to it');
      const norm = (h) => String(h).trim().toLowerCase().replace(/\.+$/, '');
      const canon = canonical ? norm(canonical) : null;
      const wanted = [...new Set([...(hosts ?? []), ...(canon ? [canon] : [])].map(norm))];
      const others = (await this.db.prepare('SELECT id, hosting FROM sites WHERE id <> ? AND hosting IS NOT NULL').bind(siteId).all()).results;
      const heldBy = new Map();
      for (const row of others) {
        let h;
        try { h = JSON.parse(row.hosting); } catch { continue; }
        for (const name of [...(h?.hosts || []), h?.canonical_host, ...(h?.host_redirects || []).map((r) => r?.from)]) {
          const n = typeof name === 'string' ? name.toLowerCase().replace(/\.+$/, '') : null;
          if (n && !heldBy.has(n)) heldBy.set(n, row.id);
        }
      }
      const said = (h) => {
        if (heldBy.has(h)) return `"${h}" is routed to the site "${heldBy.get(h)}"`;
        const near = [...heldBy].find(([g]) => relatedHosts(h, g));
        return near ? `"${h}" is inside or above "${near[0]}", routed to the site "${near[1]}"` : null;
      };
      const taken = wanted.filter((h) => said(h));
      if (taken.length) throw new PublishError(`${taken.map(said).join('; ')} in our records. Nothing was routed: a person decides which site the host belongs to`);
      // This site's claims on hosts it no longer asks for, and that are not routed to it, are
      // given up first: a host it once asked for and that was then dropped is free again.
      const keep = new Set([...wanted, ...(hosting.hosts || []).map((h) => String(h).toLowerCase())]);
      const mine = (await this.db.prepare('SELECT host FROM host_claims WHERE site = ?').bind(siteId).all()).results.map((r) => r.host);
      await this.#releaseClaims(siteId, mine.filter((h) => !keep.has(h)));
      // Each host is claimed for this site in the database before Cloudflare is asked: of two
      // sites asking for one host at once, on this server or another, one claim goes in and the
      // other is refused.
      await this.#claimHosts(siteId, wanted);
      try {
        const publisher = await this.#publisher(siteId, hosting, 'live', null);
        const out = await this.#call(siteId, 'attach hosts', () => publisher.attachHosts(wanted, { canonical: canon }));
        hosting.hosts = [...new Set([...(hosting.hosts || []), ...out.hosts])];
        if (out.canonical) {
          hosting.canonical_host = out.canonical;
          hosting.host_redirects = out.redirects;
        }
        return { hosts: out.hosts, canonical: out.canonical ?? null, redirects: out.redirects ?? [] };
      } catch (error) {
        // The go-live module attaches one host after another, so some may be routed to this
        // site's Worker already. Cloudflare is asked which: the claims on the rest are given up,
        // and those on hosts it routes here stay, so that our records never give nobody a host
        // that Cloudflare routes to this site. If Cloudflare cannot be asked, every claim stays.
        await this.#settleClaims(siteId, hosting, wanted.filter((h) => !(hosting.hosts || []).includes(h)));
        throw error;
      }
    });
  }

  async #settleClaims(siteId, hosting, hosts) {
    if (!hosts.length) return;
    try {
      const client = createCloudflareClient({ accountId: this.accountId, apiBase: this.apiBase ?? REAL_API_BASE, transport: createFetchTransport({ env: this.env, fetch: this.fetch, sleep: this.sleep }) });
      const here = new Set((await client.listDomains()).filter((d) => d.service === hosting.worker).map((d) => String(d.hostname).toLowerCase()));
      await this.#releaseClaims(siteId, hosts.filter((h) => !here.has(h)));
    } catch (e) {
      this.log({ level: 'error', site: siteId, publisher: `after a failed attach, the hosts' claims stay: Cloudflare could not be asked which it routes here: ${String(e?.message || e).slice(0, 300)}` });
    }
  }

  // Claims the hosts for the site, in one order for every site (so that two sites asking for
  // overlapping lists cannot each hold one of the other's): a host's row goes in, or it is there
  // already. A host whose row names another site refuses the act by name, and the rows this act
  // put in are taken out, as nothing was asked of Cloudflare; so are they if the database fails
  // part-way.
  async #claimHosts(siteId, hosts) {
    const at = (this.clock ? this.clock() : new Date()).toISOString();
    const fresh = [];
    const claim = async (host) => {
      // A row given up between the insert and the read is asked for once more.
      for (let i = 0; i < 2; i += 1) {
        const put = await this.db.prepare('INSERT INTO host_claims (host, site, at) VALUES (?, ?, ?) ON CONFLICT(host) DO NOTHING').bind(host, siteId, at).run();
        if (put.meta.changes === 1) { fresh.push(host); return null; }
        const holder = await this.db.prepare('SELECT site FROM host_claims WHERE host = ?').bind(host).first('site');
        if (holder != null) return holder === siteId ? null : holder;
      }
      return 'another site';
    };
    let holder = null;
    let refused = null;
    try {
      for (const host of [...hosts].sort()) {
        holder = await claim(host);
        if (holder) { refused = host; break; }
      }
    } catch (error) {
      await this.#releaseClaims(siteId, fresh).catch(() => {});
      throw error;
    }
    if (refused) {
      await this.#releaseClaims(siteId, fresh);
      throw new PublishError(`"${refused}" is held for the site "${holder}" in our records. Nothing was routed: a person decides which site the host belongs to`);
    }
    // A claim of another site on a name inside or above one of these (no key stops that): read
    // after this site's claims are in, so that of two sites claiming x.example and blog.x.example
    // at once, at least one sees the other. Both may: then both are refused, and ask again.
    const others = (await this.db.prepare('SELECT host, site FROM host_claims WHERE site <> ?').bind(siteId).all()).results;
    for (const host of hosts) {
      const near = others.find((o) => relatedHosts(host, o.host));
      if (!near) continue;
      await this.#releaseClaims(siteId, fresh);
      throw new PublishError(`"${host}" is inside or above "${near.host}", which is held for the site "${near.site}" in our records. Nothing was routed: a person decides which site the host belongs to`);
    }
  }
  async #releaseClaims(siteId, hosts) {
    for (const host of hosts) await this.db.prepare('DELETE FROM host_claims WHERE host = ? AND site = ?').bind(host, siteId).run();
  }

  async liveVersion(siteId) { return (await this.#hosting(siteId)).live ?? null; }
  async liveUrl(siteId) { return this.liveAddress(await this.#hosting(siteId)); }
  liveAddress(hosting) { return hosting.worker ? `https://${hosting.worker}.${this.subdomain}.workers.dev/` : null; }
  async hostingOf(siteId) { return this.#hosting(siteId); }
  // Writes the files of the version that is live into an empty folder, from
  // the go-live module's own record: what visitors get, byte for byte.
  async exportLive(siteId, dir) { return this.exportVersion(siteId, null, dir); }
  // The site as the host serves it: every file of the live build fetched
  // from the live Worker's address (with siteFetch) and its bytes compared
  // with the build, by the go-live module's own verify. A fresh switch may
  // take a moment to reach every edge, so a mismatch is looked at twice
  // more, after a wait. Answers { ok, version, checked, mismatches: [paths] }.
  async verifyLive(siteId, { tries = 3, waitMs = 10000 } = {}) {
    for (let i = 1; ; i += 1) {
      const out = await this.#act(siteId, async (hosting) => {
        const kept = hosting.versions[hosting.live];
        if (hosting.live == null || !kept || kept.n == null) return { ok: false, version: hosting.live ?? null, checked: 0, mismatches: ['(no build is live)'] };
        const publisher = await this.#publisher(siteId, hosting, 'live', null);
        const seen = await publisher.verify(kept.n, { baseUrl: this.liveAddress(hosting), fetch: this.siteFetch });
        return { ok: seen.ok, version: hosting.live, checked: seen.checked, mismatches: seen.mismatches.map((m) => m.path) };
      }, { readOnly: true });
      if (out.ok || i >= tries) return out;
      await (this.sleep ? this.sleep(waitMs * i) : new Promise((r) => { setTimeout(r, waitMs * i); }));
    }
  }
  // The kept build of any version, as its preview address serves it; null for
  // the live one, as the live Worker serves it. Null back if there is no such
  // build.
  async exportVersion(siteId, version, dir) {
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[version ?? hosting.live];
      if (!kept) return null;
      const fromPreview = version != null && kept.p != null;
      if (!fromPreview && kept.n == null) return null;
      const publisher = await this.#publisher(siteId, hosting, fromPreview ? PREVIEWS : 'live', null);
      await publisher.exportBuild(fromPreview ? kept.p : kept.n, dir);
      return dir;
    }, { readOnly: true });
  }
  async close() { fs.rmSync(this.root, { recursive: true, force: true }); }

  // ---- inside ----

  #site(siteId) { if (!SITE.test(siteId || '')) throw new PublishError('No such site'); }

  // A switch goes only to the build that the version was previewed as: the
  // stored record must hold build n, and its digest must be the one kept
  // beside the version. An entry from before digests were kept has none.
  #sameBuild(siteId, version, kept) {
    const data = readJson(path.join(this.#local(siteId, 'live'), RECORD));
    const build = data?.versions?.find((b) => b.number === kept.n);
    if (!build || (kept.d != null && build.digest !== kept.d)) {
      this.log({ level: 'error', site: siteId, publisher: `version ${version} names build ${kept.n} of the live Worker, which the stored record ${build ? 'holds with another digest' : 'does not hold'}` });
      throw new PublishError(`The kept build of version ${version} is not the one that was previewed. Preview version ${version} again, show it, then publish`);
    }
  }

  async #hosting(siteId) {
    const raw = await this.sites.hosting(siteId);
    const h = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : {};
    return { worker: h.worker ?? null, previewWorker: h.previewWorker ?? null, versions: h.versions ?? {}, live: h.live ?? null, history: h.history ?? [], named: h.named ?? {}, ...(h.asking ? { asking: h.asking } : {}) };
  }

  // Before a switch is asked for: which of our versions it is for, stored
  // with the site, so that the record's entry for it is named after that
  // version, also when this server stops before the answer comes. from: the
  // number of entries the record's history has now; the switch adds the next.
  async #asking(siteId, hosting, version, kept) {
    const data = readJson(path.join(this.#local(siteId, 'live'), RECORD));
    hosting.asking = { n: kept.n, version: Number(version), from: data?.history?.length ?? 0 };
    await this.sites.setHosting(siteId, hosting);
  }

  // Which of our versions is live, and which were, read from the live
  // Worker's record as it now stands in the copy: the record is what the
  // module keeps true, and the site's entry only follows it.
  // Each entry of the record's history is one switch, to a build. The
  // version it was asked for is written beside it (hosting.named, by the
  // entry's place in the history, which only grows). An entry with no name
  // is read as the first version that maps to its build.
  #follow(siteId, hosting) {
    const data = readJson(path.join(this.#local(siteId, 'live'), RECORD));
    if (!data) return;
    const entries = data.history || [];
    const named = hosting.named || (hosting.named = {});
    const asking = hosting.asking;
    if (asking && entries.length > asking.from) {
      for (let i = asking.from; i < entries.length; i++) if (named[i] == null && entries[i].to === asking.n && hosting.versions[asking.version]?.n === asking.n) named[i] = asking.version;
      delete hosting.asking;
    }
    const ours = (n) => { for (const [v, kept] of Object.entries(hosting.versions)) if (kept.n === n) return Number(v); return null; };
    const nameOf = (i, n) => { const v = named[i]; return v != null && hosting.versions[v]?.n === n ? Number(v) : ours(n); };
    let live = null;
    if (data.live) {
      let at = -1;
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].to === data.live.number) { at = i; break; }
      live = at >= 0 ? nameOf(at, data.live.number) : ours(data.live.number);
    }
    if (data.live && live == null) { this.log({ level: 'error', site: siteId, publisher: `the live Worker's record has version ${data.live.number} live, which no version of the site maps to` }); return; }
    hosting.live = live;
    const history = [];
    entries.forEach((entry, i) => { const v = nameOf(i, entry.to); if (v != null && !history.includes(v)) history.push(v); });
    hosting.history = history;
  }

  async #publisher(siteId, hosting, kind, handler) {
    const previews = kind === PREVIEWS;
    if (!hosting.worker) hosting.worker = `aiws-${crypto.randomBytes(8).toString('hex')}`;
    if (!hosting.previewWorker) hosting.previewWorker = `aiwp-${crypto.randomBytes(16).toString('hex')}`;
    // A Worker whose making was asked for, and whose answer never came: the
    // module noted the try in its record before it asked, and from then on
    // refuses a Worker of that name unless the settings say to take it up.
    // The name is this site's own, made up here from random bits and stored
    // with the site before the module was first asked, so a Worker of that
    // name on this account is the one that try made. It is taken up; if
    // there is none, the try made nothing, and the module makes it now.
    const adopt = await this.#madeButUnanswered(siteId, kind, previews ? hosting.previewWorker : hosting.worker);
    const base = path.join(this.root, 'handlers', `${siteId}-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(base, { recursive: true });
    const raw = {
      site: siteId, workerName: previews ? hosting.previewWorker : hosting.worker, accountId: this.accountId,
      // The live Worker answers at its own address and has no version
      // addresses; the preview Worker has version addresses and nothing else.
      previews, workersDev: !previews,
      compatibilityDate: this.compatibilityDate, htmlHandling: 'force-trailing-slash', notFoundHandling: '404-page', plan: this.plan,
    };
    if (adopt) raw.adoptWorker = true;
    if (handler) { fs.writeFileSync(path.join(base, HANDLER), handler.source); raw.handler = `./${HANDLER}`; raw.handlerPaths = handler.paths; }
    // The link to the lead store, on the live Worker alone: a preview's form
    // keeps nothing, and tells a visitor to write directly, as one with no
    // store does. The token is set at the first publish (#storeToken).
    // (A switch or a way back takes no script, and needs no link: the module
    // sends a version up again with the link it was saved with.)
    if (this.leadStore && !previews && handler) raw.leadStore = { service: this.leadStore };
    let settings;
    try { settings = await checkSettings(raw, { baseDir: base, env: this.env }); } finally { fs.rmSync(base, { recursive: true, force: true }); }
    // Every write of the record goes up as it is made. One that holds the
    // note of a switch must: if it cannot, the switch is not asked for.
    const onRecordWrite = async (record) => {
      try { await this.#sendUp(siteId, kind); } catch (e) {
        this.unsent.add(`${kind}:${siteId}`);
        this.log({ level: 'error', site: siteId, publisher: `the go-live record could not be stored: ${e.message}` });
        if (record.pending) throw new NoteNotKept('the note of a switch could not be stored');
      }
    };
    return connectPublisher({ settings, stateDir: path.join(this.root, kind), apiBase: this.apiBase, env: this.env, fetch: this.fetch, clock: this.clock, sleep: this.sleep, onRecordWrite, log: (line) => this.log({ level: 'info', site: siteId, publisher: String(line).slice(0, 2000) }) });
  }

  async #madeButUnanswered(siteId, kind, workerName) {
    const data = readJson(path.join(this.#local(siteId, kind), RECORD));
    const tried = data?.workerTried;
    if (data?.worker || !tried || tried.name !== workerName || tried.accountId !== this.accountId) return false;
    const client = createCloudflareClient({ accountId: this.accountId, apiBase: this.apiBase ?? REAL_API_BASE, transport: createFetchTransport({ env: this.env, fetch: this.fetch, sleep: this.sleep }) });
    const there = await this.#call(siteId, 'look up the Worker', () => client.getWorker(workerName));
    if (there) this.log({ level: 'error', site: siteId, publisher: `an earlier try to make the ${kind === PREVIEWS ? 'preview' : 'live'} Worker never got its answer, and the Worker is there: it is taken up as the site's own` });
    return Boolean(there);
  }

  // The site's write token for the lead store, set at the site's live Worker
  // by the go-live module's own step (store-token in publisher/), before the
  // version that is to go live is switched to. The switch then sends that
  // version up once more, Cloudflare carries the token into it, and its form
  // keeps what it is sent. Nothing is done when the version names no store
  // (it went up before the store was named), or when its newest copy carries
  // a token already, which is every publish after the first.
  //
  // The step adds the site to the store if the store does not have it, with
  // the site's name and address from the version's settings, and the
  // client's sign-in address as the one the store tells of each enquiry. It
  // reaches the store through the store's own database, with Cloudflare's key,
  // and holds the token for one call: it is in nothing here, the record and
  // the log included. A step that fails is written in the log and goes no
  // further: the switch that follows then stops, as the module stops any
  // switch to a version whose form would keep nothing, and the client is told.
  async #storeToken(siteId, hosting, version, kept) {
    if (!this.leadStore) return;
    const data = readJson(path.join(this.#local(siteId, 'live'), RECORD));
    const build = data?.versions?.find((b) => b.number === kept.n);
    if (!build?.shape?.leadStore) return;
    if (build.cloudflare?.at(-1)?.leadStoreToken === 'carried') return;
    let siteSettings = null;
    try { siteSettings = await this.#storeSite(siteId, version); } catch (e) { this.log({ level: 'error', site: siteId, publisher: `the site's settings for the lead store could not be read: ${String(e?.message || e).slice(0, 300)}` }); }
    const step = connectStoreToken({
      // What the step reads of a site's settings: its id, its Worker, the account and the store.
      settings: { site: siteId, workerName: hosting.worker, accountId: this.accountId, leadStore: { service: build.shape.leadStore.service } },
      stateDir: path.join(this.root, 'live'), ...(this.apiBase ? { apiBase: this.apiBase } : {}), env: this.env, fetch: this.fetch, clock: this.clock, sleep: this.sleep,
      log: (line) => this.log({ level: 'info', site: siteId, publisher: String(line).slice(0, 2000) }),
    });
    try {
      const out = await step.run({ siteSettings });
      this.log({ level: 'info', site: siteId, publisher: `the lead store's token: ${out.token}${out.storeSite ? `; the site in the store: ${out.storeSite}` : ''}` });
    } catch (e) {
      this.log({ level: 'error', site: siteId, publisher: `the lead store's token could not be set: ${String(e?.message || e).slice(0, 500)}` });
    }
  }

  // The words of the site's offers in the lead store, after a switch. A
  // client may change an offer's title by conversation (update_settings); its
  // key and its file stay, so going live finds the two lists the same, and
  // the store would go on with the old title. The go-live module's own job
  // (set-offers) puts the live version's list in place: it reads the store's
  // list first and writes nothing when it is the same, which is every publish
  // but one that changed an offer's words. The site is live by then, so a
  // failure is written in the log and the client's publish stands.
  async #storeWords(siteId, kept) {
    if (!this.leadStore) return;
    const data = readJson(path.join(this.#local(siteId, 'live'), RECORD));
    const build = data?.versions?.find((b) => b.number === kept.n);
    if (!build?.shape?.leadStore || !Array.isArray(build.leadOffers)) return;
    try {
      const jobs = connectStoreJobs({ settings: { accountId: this.accountId, leadStore: { service: build.shape.leadStore.service } }, ...(this.apiBase ? { apiBase: this.apiBase } : {}), env: this.env, fetch: this.fetch, clock: this.clock, sleep: this.sleep });
      const out = await jobs.setOffers(siteId, build.leadOffers);
      if (out.changed) this.log({ level: 'info', site: siteId, publisher: `the lead store's list of the site's offers now has the live version's words (${out.offers.length} offers)` });
    } catch (e) {
      this.log({ level: 'error', site: siteId, publisher: `the lead store's list of the site's offers could not be brought in step with the live version: ${String(e?.message || e).slice(0, 500)}` });
    }
  }

  // The site as the lead store keeps it, from the version that is to go live.
  async #storeSite(siteId, version) {
    const store = await this.sites.open(siteId);
    const settings = JSON.parse(store.readText(version, 'site.json'));
    const row = await this.db.prepare('SELECT a.email AS email FROM sites s JOIN accounts a ON a.id = s.account WHERE s.id = ?').bind(siteId).first();
    return { name: String(settings.organization?.name || settings.name || store.site.name).slice(0, 100), origin: settings.origin, notify_to: row?.email ? [row.email] : [] };
  }

  // One call into the go-live module, with its refusals put in words for the client.
  async #call(siteId, act, fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof DraftRefused) throw new PublishError('This build is marked as a draft, and a draft is never made live');
      if (e instanceof FormRefused) { this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e.message).slice(0, 500)}` }); throw new PublishError('The site\'s form posts to an address its host would not answer, so the build was not put up. The studio can see why in the server\'s log'); }
      // The build's record of its form's options is not one the module can read:
      // built by this server's own generator, it always is, so this is the
      // studio's to look at, not the client's to mend.
      if (e instanceof FormOptionsRefused) { this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e.message).slice(0, 500)}` }); throw new PublishError('The options of the site\'s form could not be read from its build, so the build was not put up. The studio can see why in the server\'s log'); }
      if (/has no Worker of that name/.test(String(e?.message)) && /lead store/.test(String(e?.message))) { this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e.message).slice(0, 500)}` }); throw new PublishError('The place where the site\'s enquiries are kept is not set up on the host, so nothing was put up. The studio can see why in the server\'s log'); }
      if (/its form could keep no enquiry|whether its form could keep an enquiry is not known/.test(String(e?.message))) { this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e.message).slice(0, 500)}` }); throw new PublishError('The site\'s form is not linked to the place its enquiries are kept yet, so the site was not made live: it would take enquiries and keep none. The studio can see why in the server\'s log'); }
      // The site's offers and the lead store's list of them differ, or the
      // store's list could not be read: the client cannot mend either; the
      // studio puts the store's list right (the module's set-offers job).
      if (e instanceof OffersRefused) { this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e.message).slice(0, 800)}` }); throw new PublishError('The offers on the site\'s forms and the list kept where its enquiries are stored do not agree, so the site was not changed: an enquiry for an offer might bring nothing. The studio can see why in the server\'s log and put it right'); }
      if (e instanceof NoteNotKept) throw new PublishError('The record of what the host holds could not be stored, so nothing was changed. Try again in a few minutes');
      if (e instanceof CloudflareError) {
        this.log({ level: 'error', site: siteId, publisher: `${act}: the host answered ${e.status ?? 'nothing'}: ${String(e.message).slice(0, 500)}` });
        throw new PublishError('The host did not take the request just now. Try again in a few minutes');
      }
      this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e?.message || e).slice(0, 500)}` });
      throw new PublishError('The host could not be reached or refused it. Try again in a few minutes');
    }
  }

  // One act on one site: in turn within this process, under the site's lease
  // over all servers, with the go-live records brought down first. The site's
  // entry follows the live Worker's record, before the act and after it, and
  // is written when it changed.
  async #act(siteId, fn, { readOnly = false, takeOver = false } = {}) {
    const before = this.turns.get(siteId) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chained = before.then(() => mine);
    this.turns.set(siteId, chained);
    await before.catch(() => {});
    const holder = `${this.name}:${crypto.randomBytes(12).toString('hex')}`;
    try {
      const now = Math.floor((this.clock ? this.clock().getTime() : Date.now()) / 1000);
      const got = await this.db.prepare('INSERT INTO publish_locks (site, holder, until) VALUES (?1, ?2, ?3) ON CONFLICT(site) DO UPDATE SET holder = ?2, until = ?3 WHERE publish_locks.until < ?4 OR (?5 = 1 AND substr(publish_locks.holder, 1, length(?6)) = ?6)')
        .bind(siteId, holder, now + this.leaseSeconds, now, takeOver ? 1 : 0, `${this.name}:`).run();
      if (got.meta.changes !== 1) throw new PublishError('Another change to the live site of this website is under way. Try again in a minute');
      // The lease is renewed while the act runs, a third of its length at a
      // time: an act that waits long on the host still holds it, and one of a
      // server that died lapses within the length of one lease.
      const renew = setInterval(() => {
        const at = Math.floor((this.clock ? this.clock().getTime() : Date.now()) / 1000);
        this.db.prepare('UPDATE publish_locks SET until = ? WHERE site = ? AND holder = ?').bind(at + this.leaseSeconds, siteId, holder).run()
          .catch((e) => this.log({ level: 'error', site: siteId, publisher: `the lease could not be renewed: ${String(e?.message || e).slice(0, 200)}` }));
      }, Math.max(1000, (this.leaseSeconds * 1000) / 3));
      renew.unref?.();
      try {
        for (const kind of ['live', PREVIEWS]) await this.#bringDown(siteId, kind);
        const hosting = await this.#hosting(siteId);
        // A site's Worker names are written down before the go-live module
        // is first asked for anything: a Worker made at Cloudflare under a
        // name that was never stored could not be found again, and a site
        // whose first act failed after that would be held up for good.
        if (!readOnly && (!hosting.worker || !hosting.previewWorker)) {
          hosting.worker ||= `aiws-${crypto.randomBytes(8).toString('hex')}`;
          hosting.previewWorker ||= `aiwp-${crypto.randomBytes(16).toString('hex')}`;
          await this.sites.setHosting(siteId, hosting);
        }
        const stored = JSON.stringify(hosting);
        this.#follow(siteId, hosting);
        let done = false;
        let notStored = false;
        try {
          const out = await fn(hosting);
          done = true;
          return out;
        } finally {
          this.#follow(siteId, hosting);
          // What the module wrote went up with each write; anything a failed
          // write left behind goes now. Then the site's entry, which must not
          // name a build that the stored record lacks: if a record could not
          // be stored, the versions this act added are not written. Their
          // build numbers are free again in the stored record, and an entry
          // naming one would point at whatever build takes that number next.
          if (!readOnly) {
            for (const kind of ['live', PREVIEWS]) await this.#sendUp(siteId, kind).then(() => this.unsent.delete(`${kind}:${siteId}`)).catch((e) => { notStored = true; this.unsent.add(`${kind}:${siteId}`); this.log({ level: 'error', site: siteId, publisher: `the go-live record could not be stored: ${e.message}` }); });
          }
          const before = JSON.parse(stored).versions;
          const added = notStored && JSON.stringify(hosting.versions) !== JSON.stringify(before);
          if (added) { hosting.versions = before; this.#follow(siteId, hosting); }
          if (JSON.stringify(hosting) !== stored) await this.sites.setHosting(siteId, hosting);
          // eslint-disable-next-line no-unsafe-finally
          if (done && added) throw new PublishError('The record of what the host holds could not be stored, so this preview was not kept. Try again in a few minutes');
        }
      } finally {
        clearInterval(renew);
        await this.db.prepare('DELETE FROM publish_locks WHERE site = ? AND holder = ?').bind(siteId, holder).run();
      }
    } finally { release(); if (this.turns.get(siteId) === chained) this.turns.delete(siteId); }
  }

  #local(siteId, kind) { return path.join(this.root, kind, siteId); }
  #prefix(siteId, kind) { return kind === PREVIEWS ? `publisher/${siteId}/${PREVIEWS}/` : `publisher/${siteId}/`; }

  async #remoteKeys(siteId, kind) {
    const keys = new Set();
    const prefix = this.#prefix(siteId, kind);
    let cursor;
    do {
      const page = await this.bucket.list({ prefix, limit: 1000, cursor });
      // The live Worker's prefix holds the preview Worker's record below it.
      for (const o of page.objects) if (kind === PREVIEWS || !o.key.startsWith(this.#prefix(siteId, PREVIEWS))) keys.add(o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  // The record as the file storage has it, into the copy. Files other than
  // record.json are written once, so only those the copy lacks are fetched.
  async #bringDown(siteId, kind) {
    const tag = `${kind}:${siteId}`;
    if (this.unsent.has(tag)) {
      try { await this.#sendUp(siteId, kind); this.unsent.delete(tag); } catch (e) { throw new PublishError('The record of what the host holds could not be stored. Try again in a few minutes'); }
    }
    const keys = await this.#remoteKeys(siteId, kind);
    this.remote.set(tag, keys);
    const local = this.#local(siteId, kind);
    const prefix = this.#prefix(siteId, kind);
    fs.rmSync(path.join(local, 'lock'), { recursive: true, force: true });
    for (const key of keys) {
      const rel = key.slice(prefix.length);
      const file = path.join(local, ...rel.split('/'));
      // A build's own files (builds/<n>/) can be written again under the same
      // name when a build number is used a second time; only blobs are named
      // by their bytes. So those come down each time.
      if (rel !== RECORD && rel.startsWith('blobs/') && fs.existsSync(file)) continue;
      const obj = await this.bucket.get(key);
      if (!obj) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.part`;
      const bytes = Buffer.from(await obj.arrayBuffer());
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, file);
      if (rel !== RECORD && !rel.startsWith('blobs/')) this.sums.set(key, sha256(bytes));
    }
    if (!keys.has(`${prefix}${RECORD}`)) fs.rmSync(path.join(local, RECORD), { force: true });
  }

  async #differs(key, file) {
    const obj = await this.bucket.get(key);
    if (!obj) return true;
    return !Buffer.from(await obj.arrayBuffer()).equals(fs.readFileSync(file));
  }

  // The copy's files that the storage lacks, then record.json, last: a stored
  // record never names a build whose files are not stored.
  async #sendUp(siteId, kind) {
    const local = this.#local(siteId, kind);
    if (!fs.existsSync(local)) return;
    const tag = `${kind}:${siteId}`;
    const prefix = this.#prefix(siteId, kind);
    const known = this.remote.get(tag) || await this.#remoteKeys(siteId, kind);
    let record = null;
    for (const entry of fs.readdirSync(local, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      const rel = path.relative(local, file).split(path.sep).join('/');
      if (rel.startsWith('lock/') || /\.(tmp|part)$/.test(rel) || /\.tmp-/.test(rel)) continue;
      const key = `${prefix}${rel}`;
      if (!KEY.test(key)) { this.log({ level: 'error', site: siteId, publisher: `a file of the go-live record has a name the storage does not keep: ${rel.slice(0, 120)}` }); continue; }
      if (rel === RECORD) { record = { key, file }; continue; }
      // Blobs are named by their bytes, so one the storage has is the same.
      // A build's own files are sent again if they differ from the stored:
      // what the storage holds is known from when this server last read or
      // wrote it (sums), so a record write reads nothing back.
      if (known.has(key) && rel.startsWith('blobs/')) continue;
      const bytes = fs.readFileSync(file);
      const sum = sha256(bytes);
      if (known.has(key)) {
        if (this.sums.get(key) === sum) continue;
        if (!this.sums.has(key) && !(await this.#differs(key, file))) { this.sums.set(key, sum); continue; }
      }
      await this.bucket.put(key, bytes);
      this.sums.set(key, sum);
      known.add(key);
    }
    if (record) { await this.bucket.put(record.key, fs.readFileSync(record.file)); known.add(record.key); }
    this.remote.set(tag, known);
  }
}

// Whether `expected` is what is live: the same version, or one that shares its
// kept build (two versions with the same content can share one).
function sameLive(hosting, expected) {
  if (hosting.live === expected) return true;
  const a = hosting.versions[hosting.live]?.n, b = hosting.versions[expected]?.n;
  return hosting.live != null && expected != null && a != null && a === b;
}

function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
