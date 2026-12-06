// Publishing through the go-live module (../../publisher), behind the same
// three acts as the stand-in in publisher.js:
//
//   preview(siteId, version, buildDir)  the build goes up as a new version of
//                                       the site's own Worker; nothing a
//                                       visitor sees changes. The answer is the
//                                       version's own address.
//   makeLive(siteId, version)           that version goes live.
//   takeBack(siteId, toVersion)         a version that was live before goes
//                                       live again, byte for byte.
//
// One Worker a site. Its name is "aiws-" and sixteen random hex digits, made
// once and kept with the site in the database (sites.hosting). A version's own
// address puts a prefix before that name, so the address of a preview can only
// be had from whoever was told it: it is not made from the site's id.
//
// The go-live module keeps its own record of a site in a folder (record.json,
// builds/<n>/, blobs/<sha256>), and the way back rests on it. Here that folder
// is a copy only: the record lives in the file storage under
// publisher/<site>/, and is brought down before each act and sent up after
// it. One act a site at a time, over all servers: a lease in the database
// (publish_locks) is held for the act, and within this process acts on one
// site wait for each other.
//
// What a version's address is, and what the account's workers.dev subdomain
// is, the go-live module learns from Cloudflare's answers. The live address
// before a domain is attached is the Worker's own on workers.dev, which the
// settings here switch on; attaching a domain is a later module's work.
//
// Errors: what the site's state or the host refuses comes back as a
// PublishError, in words for the client. Anything else is a fault of the
// server, written in the log with the module's own words, and passed on as it
// is.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { connectPublisher, checkSettings, CloudflareError, DraftRefused } from '../../publisher/src/index.js';
import { PublishError } from './publisher.js';
import { KEY } from './bucket.js';

const SITE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LEASE_SECONDS = 600;
const RECORD = 'record.json';
const HANDLER = 'worker.js';

// ---- the form's script, as one module -----------------------------------------

// The go-live module sends a version's script up as one file with no imports.
// A build has two: worker/index.js, which imports worker/lead-handler.js.
// They are joined here, each in a scope of its own, as an exporter of the
// names the other imports. And the settings the generator writes for the
// script (the form's path, the thanks page) are given to it as defaults of its
// env, under any value the Worker's own settings give.
export function bundleHandler(buildDir) {
  const dir = path.join(buildDir, 'worker');
  const main = path.join(dir, 'index.js');
  if (!fs.existsSync(main)) return null;
  let source = fs.readFileSync(main, 'utf8');
  const parts = [];
  const imports = [...source.matchAll(/^\s*import\s*\{([^}]*)\}\s*from\s*['"]\.\/([A-Za-z0-9_-]+\.js)['"];?\s*$/gm)];
  for (const [line, names, file] of imports) {
    const inner = fs.readFileSync(path.join(dir, file), 'utf8');
    if (/^\s*import\s/m.test(inner) || /\bexport\s+(default|\{|\*)/.test(inner)) throw new Error(`worker/${file} imports or exports in a way this bundling does not take`);
    const list = names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => { const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(n); if (!m) throw new Error(`worker/index.js imports "${n}" in a way this bundling does not take`); return { name: m[1], as: m[2] || m[1] }; });
    const body = inner.replace(/^(\s*)export\s+(?=(async\s+)?function\b|const\b|let\b|class\b)/gm, '$1');
    parts.push(`// worker/${file}\nconst { ${list.map((x) => (x.name === x.as ? x.name : `${x.name}: ${x.as}`)).join(', ')} } = (() => {\n${body}\nreturn { ${list.map((x) => x.name).join(', ')} };\n})();`);
    source = source.replace(line, '');
  }
  if (/^\s*import\s/m.test(source)) throw new Error('worker/index.js imports in a way this bundling does not take');
  if ((source.match(/\bexport\s+default\b/g) || []).length !== 1) throw new Error('worker/index.js must have one "export default"');
  const site = source.replace(/\bexport\s+default\b/, 'return');
  // The generator's own settings for the script, as it writes them beside the build.
  let vars = {};
  let paths = [];
  const example = path.join(buildDir, 'wrangler.example.jsonc');
  if (fs.existsSync(example)) {
    const parsed = JSON.parse(fs.readFileSync(example, 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'));
    vars = Object.fromEntries(Object.entries(parsed.vars || {}).filter(([, v]) => typeof v === 'string' && v));
    paths = (parsed.assets?.run_worker_first || []).filter((p) => typeof p === 'string');
  }
  if (!paths.length) return null;
  const bundled = `// Joined for the go-live module from the build's worker/ folder: one module, no imports.
${parts.join('\n')}
// worker/index.js
const site = (() => {
${site}
})();
const VARS = ${JSON.stringify(vars)};
export default {
  async fetch(request, env, ctx) {
    const withVars = Object.create(env || null);
    for (const [k, v] of Object.entries(VARS)) if (env?.[k] === undefined) withVars[k] = v;
    return site.fetch(request, withVars, ctx);
  },
};
`;
  return { source: bundled, paths };
}

// ---- the adapter ----------------------------------------------------------------

export class GoLivePublisher {
  // sites: the Sites of store.js (its hosting column holds each site's Worker
  //   and how our versions map onto the go-live module's);
  // db, bucket: the database and the file storage;
  // dataDir: where this server may keep copies; the folder golive/ there is
  //   emptied at start;
  // accountId, apiBase, env, fetch: as the go-live module takes them. The key
  //   is read from env (CLOUDFLARE_API_TOKEN) at each call, by the module;
  // subdomain: the account's workers.dev subdomain, for the live address.
  constructor({ sites, db, bucket, dataDir, accountId, subdomain, apiBase, env = process.env, fetch = globalThis.fetch, compatibilityDate = '2026-12-01', plan = 'paid', log = () => {}, clock, sleep, leaseSeconds = LEASE_SECONDS }) {
    if (!sites || !db || !bucket || !dataDir) throw new Error('GoLivePublisher needs the sites, the database, the file storage and a folder');
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(subdomain || '')) throw new Error('GoLivePublisher needs the account\'s workers.dev subdomain');
    Object.assign(this, { sites, db, bucket, accountId, subdomain, apiBase, env, fetch, compatibilityDate, plan, log, clock, sleep, leaseSeconds });
    this.root = path.join(path.resolve(dataDir), 'golive');
    fs.rmSync(this.root, { recursive: true, force: true });
    fs.mkdirSync(path.join(this.root, 'state'), { recursive: true });
    this.turns = new Map();
    this.remote = new Map();
    this.unsent = new Set();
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
      try { handler = bundleHandler(buildDir); } catch (e) { this.log({ level: 'error', site: siteId, publisher: `the form's script could not be joined into one: ${e.message}` }); throw new PublishError('The site\'s form script could not be prepared for the host'); }
      const manifest = readJson(path.join(buildDir, 'build.json'));
      const publisher = await this.#publisher(siteId, hosting, handler);
      const out = await this.#call(siteId, 'preview', () => publisher.publish(pub, { message: `Version ${version}`, draftForPreview: manifest?.draft === true }));
      if (!out.previewUrl) throw new PublishError('The host gave no address for the preview');
      const url = new URL(out.previewUrl).href;
      hosting.versions[version] = { n: out.version, url, draft: out.draft === true };
      return { url };
    });
  }

  async makeLive(siteId, version) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[version];
      if (!kept) throw new PublishError(`There is no kept build of version ${version}`);
      const publisher = await this.#publisher(siteId, hosting, null);
      await this.#call(siteId, 'make live', () => publisher.makeLive(kept.n, { message: `Version ${version} made live` }));
      hosting.live = version;
      if (!hosting.history.includes(version)) hosting.history.push(version);
      return { url: this.liveAddress(hosting), version };
    });
  }

  async takeBack(siteId, toVersion) {
    this.#site(siteId);
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[toVersion];
      if (!kept || !hosting.history.includes(toVersion)) throw new PublishError(`Version ${toVersion} was never live, so there is nothing to take the site back to`);
      const publisher = await this.#publisher(siteId, hosting, null);
      await this.#call(siteId, 'take back', () => publisher.takeBack({ to: kept.n, message: `Back to version ${toVersion}` }));
      hosting.live = toVersion;
      return { url: this.liveAddress(hosting), version: toVersion };
    });
  }

  // ---- for the server and for tests; not part of the three acts ----

  async liveVersion(siteId) { return (await this.#hosting(siteId)).live ?? null; }
  async liveUrl(siteId) { return this.liveAddress(await this.#hosting(siteId)); }
  liveAddress(hosting) { return hosting.worker ? `https://${hosting.worker}.${this.subdomain}.workers.dev/` : null; }
  async hostingOf(siteId) { return this.#hosting(siteId); }
  // Writes the files of the version that is live into an empty folder, from
  // the go-live module's own record: what visitors get, byte for byte.
  async exportLive(siteId, dir) { return this.exportVersion(siteId, null, dir); }
  // The same for the kept build of any version (what its preview address
  // serves); null for the live one. Null back if there is no such build.
  async exportVersion(siteId, version, dir) {
    return this.#act(siteId, async (hosting) => {
      const kept = hosting.versions[version ?? hosting.live];
      if (!kept) return null;
      const publisher = await this.#publisher(siteId, hosting, null);
      await publisher.exportBuild(kept.n, dir);
      return dir;
    }, { readOnly: true });
  }
  async close() { fs.rmSync(this.root, { recursive: true, force: true }); }

  // ---- inside ----

  #site(siteId) { if (!SITE.test(siteId || '')) throw new PublishError('No such site'); }

  async #hosting(siteId) {
    const raw = await this.sites.hosting(siteId);
    const h = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : {};
    return { worker: h.worker ?? null, versions: h.versions ?? {}, live: h.live ?? null, history: h.history ?? [] };
  }

  async #publisher(siteId, hosting, handler) {
    if (!hosting.worker) hosting.worker = `aiws-${crypto.randomBytes(8).toString('hex')}`;
    const base = path.join(this.root, 'handlers', `${siteId}-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(base, { recursive: true });
    const raw = {
      site: siteId, workerName: hosting.worker, accountId: this.accountId, previews: true, workersDev: true,
      compatibilityDate: this.compatibilityDate, htmlHandling: 'force-trailing-slash', notFoundHandling: '404-page', plan: this.plan,
    };
    if (handler) { fs.writeFileSync(path.join(base, HANDLER), handler.source); raw.handler = `./${HANDLER}`; raw.handlerPaths = handler.paths; }
    let settings;
    try { settings = await checkSettings(raw, { baseDir: base, env: this.env }); } finally { fs.rmSync(base, { recursive: true, force: true }); }
    return connectPublisher({ settings, stateDir: path.join(this.root, 'state'), apiBase: this.apiBase, env: this.env, fetch: this.fetch, clock: this.clock, sleep: this.sleep, log: (line) => this.log({ level: 'info', site: siteId, publisher: String(line).slice(0, 2000) }) });
  }

  // One call into the go-live module, with its refusals put in words for the client.
  async #call(siteId, act, fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof DraftRefused) throw new PublishError('This build is marked as a draft, and a draft is never made live');
      if (e instanceof CloudflareError) {
        this.log({ level: 'error', site: siteId, publisher: `${act}: the host answered ${e.status ?? 'nothing'}: ${String(e.message).slice(0, 500)}` });
        throw new PublishError('The host did not take the request just now. Try again in a few minutes');
      }
      this.log({ level: 'error', site: siteId, publisher: `${act}: ${String(e?.message || e).slice(0, 500)}` });
      throw new PublishError('The host could not be reached or refused it. Try again in a few minutes');
    }
  }

  // One act on one site: in turn within this process, under the site's lease
  // over all servers, with the go-live record brought down first and sent up
  // after. The site's hosting entry is written when the act went through.
  async #act(siteId, fn, { readOnly = false } = {}) {
    const before = this.turns.get(siteId) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chained = before.then(() => mine);
    this.turns.set(siteId, chained);
    await before.catch(() => {});
    const holder = crypto.randomBytes(12).toString('hex');
    try {
      const now = Math.floor((this.clock ? this.clock().getTime() : Date.now()) / 1000);
      const got = await this.db.prepare('INSERT INTO publish_locks (site, holder, until) VALUES (?1, ?2, ?3) ON CONFLICT(site) DO UPDATE SET holder = ?2, until = ?3 WHERE publish_locks.until < ?4')
        .bind(siteId, holder, now + this.leaseSeconds, now).run();
      if (got.meta.changes !== 1) throw new PublishError('Another change to the live site of this website is under way. Try again in a minute');
      try {
        await this.#bringDown(siteId);
        const hosting = await this.#hosting(siteId);
        const was = JSON.stringify(hosting);
        try {
          const out = await fn(hosting);
          if (!readOnly && JSON.stringify(hosting) !== was) await this.sites.setHosting(siteId, hosting);
          return out;
        } finally {
          // What the module wrote is sent up whether the act went through or
          // not: its record says what happened at the host, either way.
          if (!readOnly) await this.#sendUp(siteId).catch((e) => { this.unsent.add(siteId); this.log({ level: 'error', site: siteId, publisher: `the go-live record could not be stored: ${e.message}` }); });
        }
      } finally {
        await this.db.prepare('DELETE FROM publish_locks WHERE site = ? AND holder = ?').bind(siteId, holder).run();
      }
    } finally { release(); if (this.turns.get(siteId) === chained) this.turns.delete(siteId); }
  }

  #local(siteId) { return path.join(this.root, 'state', siteId); }

  async #remoteKeys(siteId) {
    const keys = new Set();
    let cursor;
    do {
      const page = await this.bucket.list({ prefix: `publisher/${siteId}/`, limit: 1000, cursor });
      for (const o of page.objects) keys.add(o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  // The record as the file storage has it, into the copy. Files other than
  // record.json are written once, so only those the copy lacks are fetched.
  async #bringDown(siteId) {
    if (this.unsent.has(siteId)) {
      try { await this.#sendUp(siteId); this.unsent.delete(siteId); } catch (e) { throw new PublishError('The record of what the host holds could not be stored. Try again in a few minutes'); }
    }
    const keys = await this.#remoteKeys(siteId);
    this.remote.set(siteId, keys);
    const local = this.#local(siteId);
    fs.rmSync(path.join(local, 'lock'), { recursive: true, force: true });
    for (const key of keys) {
      const rel = key.slice(`publisher/${siteId}/`.length);
      const file = path.join(local, ...rel.split('/'));
      if (rel !== RECORD && fs.existsSync(file)) continue;
      const obj = await this.bucket.get(key);
      if (!obj) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.part`;
      fs.writeFileSync(tmp, Buffer.from(await obj.arrayBuffer()));
      fs.renameSync(tmp, file);
    }
    if (!keys.has(`publisher/${siteId}/${RECORD}`)) fs.rmSync(path.join(local, RECORD), { force: true });
  }

  async #sendUp(siteId) {
    const local = this.#local(siteId);
    if (!fs.existsSync(local)) return;
    const known = this.remote.get(siteId) || await this.#remoteKeys(siteId);
    for (const entry of fs.readdirSync(local, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      const rel = path.relative(local, file).split(path.sep).join('/');
      if (rel.startsWith('lock/') || /\.(tmp|part)$/.test(rel) || /\.tmp-/.test(rel)) continue;
      const key = `publisher/${siteId}/${rel}`;
      if (!KEY.test(key)) { this.log({ level: 'error', site: siteId, publisher: `a file of the go-live record has a name the storage does not keep: ${rel.slice(0, 120)}` }); continue; }
      if (rel !== RECORD && known.has(key)) continue;
      await this.bucket.put(key, fs.readFileSync(file));
      known.add(key);
    }
    this.remote.set(siteId, known);
  }
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
