// The versioned content store of the sites.
//
// A site's content is a set of files: the brief, the settings, the pages and
// posts as Markdown with front matter, and the images. Every change makes a new
// numbered version, and a version is never rewritten. A version holds the whole
// tree as { path: content hash }; the contents live once each, by their hash.
// Undo is therefore "a new version with an older version's tree", and history
// is never lost.
//
// Where it is kept. The record is a database and file storage (db.js,
// bucket.js): D1 and R2 where the server is hosted, SQLite and a folder on one
// machine.
//
//   database  sites       who each site belongs to, and a change counter
//             versions    one row a version (its record, tree included);
//                         (site, n) is unique, so two changes made from the
//                         same version cannot both become the next one
//             previews    what a preview of version n found
//             live_log    every time the live site changed, oldest first
//             events      refused publishes and the like, for the audit trail
//   storage   sites/<site>/blobs/<sha256>   file contents, written once
//
// The server also keeps a copy of each site it has opened, in the layout
// below, in a folder of its own. That copy is only a cache: it is filled
// from the database and the storage when a site is opened, and can be thrown
// away at any time (the server clears it at each start). It is there because
// the work process, which reads and builds a site with limits of its own,
// reads plain files (jobs.js), and because a version is read many times and
// changed rarely.
//
//   <cache>/<site>/site.json           who the site belongs to
//   <cache>/<site>/blobs/<sha256>      file contents
//   <cache>/<site>/versions/<n>.json   one record a version
//   <cache>/<site>/previews/<n>.json   what a preview of version n found
//   <cache>/<site>/live.jsonl          the live log
//   <cache>/<site>/events.jsonl        the events
//   <cache>/<site>/synced.json         the change counter the copy is at
//
// A change goes to the database and the storage first and to the copy after;
// a change that the database refuses (another change was first) is not
// written anywhere. Reading is from the copy, which is brought up to the
// database's state each time the site is opened (one query when nothing
// changed).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { localDatabase } from './db.js';
import { folderBucket } from './bucket.js';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const SLUG = '[a-z0-9][a-z0-9-]*';
const SEG = '[A-Za-z0-9][A-Za-z0-9._-]*';

// The only places a file of a site may be. Nothing a caller names can leave them.
const ALLOWED = [
  /^brief\.json$/,
  /^site\.json$/,
  /^library\.json$/,
  /^content\/home\.md$/,
  // A page may sit in a folder, or two, as the generator's case studies do
  // (content/pages/case-studies/<name>.md); a post never does.
  new RegExp(`^(content|archive)/pages/(${SLUG}/){0,2}${SLUG}\\.md$`),
  new RegExp(`^(content|archive)/articles/${SLUG}\\.md$`),
  // An article from Yomli that waits for the client's yes, or for a build,
  // in no build until it is released (../../core/articles-in.js).
  new RegExp(`^content/held/${SLUG}\\.md$`),
  new RegExp(`^(assets|art)/${SEG}(/${SEG})*$`),
];
// A photo in the images folder, and a smaller copy of one (photo-640w.jpg).
const PHOTO_PATH = /^assets\/img\/([A-Za-z0-9][A-Za-z0-9._-]*?)(\.(?:jpe?g|png|webp))$/i;
const COPY_PATH = /^assets\/img\/([A-Za-z0-9][A-Za-z0-9._-]*?)-(\d{1,6})w(\.(?:jpe?g|png|webp))$/i;
const HASH = /^[0-9a-f]{64}$/;
export const isStorePath = (p) => typeof p === 'string' && p.length <= 200 && ALLOWED.some((re) => re.test(p));

export class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// A file that exists only if nobody else made it first.
function createExclusive(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  // The temporary file goes however the write ends, a full disk included.
  try { fs.writeFileSync(tmp, text); fs.linkSync(tmp, file); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } }
}

// A file written whole, or not at all.
function writeWhole(file, text) {
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } throw e; }
}

export const treeHash = (tree) => sha256(JSON.stringify(Object.keys(tree).sort().map((k) => [k, tree[k]])));

export class SiteStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
    if (!fs.existsSync(path.join(this.dir, 'site.json'))) throw new StoreError('no_site', `No site is stored in ${this.dir}`);
    this.site = readJson(path.join(this.dir, 'site.json'));
  }

  // A new, empty store. The first version comes from `commit` or `importFolder`.
  static create(dir, { id, account, name, timezone = 'UTC' }) {
    if (!new RegExp(`^${SLUG}$`).test(id || '')) throw new StoreError('bad_id', 'A site id is lower-case letters, digits and hyphens');
    const root = path.resolve(dir);
    for (const d of ['blobs', 'versions', 'previews']) fs.mkdirSync(path.join(root, d), { recursive: true });
    if (!createExclusive(path.join(root, 'site.json'), `${JSON.stringify({ id, account, name, timezone, created: new Date().toISOString() }, null, 2)}\n`)) throw new StoreError('exists', `A site is already stored in ${root}`);
    return new SiteStore(root);
  }

  // ---- contents -----------------------------------------------------------

  putBlob(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const hash = sha256(buf);
    const file = path.join(this.dir, 'blobs', hash);
    if (!fs.existsSync(file)) createExclusive(file, buf);
    return hash;
  }

  blob(hash) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new StoreError('bad_hash', 'Not a content hash');
    return fs.readFileSync(path.join(this.dir, 'blobs', hash));
  }

  // ---- versions -----------------------------------------------------------

  head() {
    const names = fs.readdirSync(path.join(this.dir, 'versions')).map((n) => /^(\d+)\.json$/.exec(n)?.[1]).filter(Boolean).map(Number);
    return names.length ? Math.max(...names) : 0;
  }

  version(n) {
    if (!Number.isInteger(n) || n < 1) throw new StoreError('no_version', `There is no version ${n}`);
    const f = path.join(this.dir, 'versions', `${n}.json`);
    if (!fs.existsSync(f)) throw new StoreError('no_version', `There is no version ${n}. The newest is ${this.head()}.`);
    return readJson(f);
  }

  tree(n) { return n === 0 ? {} : this.version(n).tree; }
  has(n, p) { return Object.hasOwn(this.tree(n), p); }
  read(n, p) { const h = this.tree(n)[p]; return h ? this.blob(h) : null; }
  readText(n, p) { const b = this.read(n, p); return b ? b.toString('utf8') : null; }
  list(n, prefix = '') { return Object.keys(this.tree(n)).filter((p) => p.startsWith(prefix)).sort(); }

  // Makes version base+1. `changes` is a list of { path, data } to write and
  // { path, remove: true } to take out of the tree (the content stays in older
  // versions). If someone else made a version since `base`, nothing is written
  // and the caller starts again from the new head.
  //
  // In two steps, so that the hosted store can put the record in the database
  // between them: prepareCommit works the record out (and keeps any new
  // contents in this folder), saveVersion writes it here.
  commit(args) { const record = this.prepareCommit(args); this.saveVersion(record); return record; }

  prepareCommit({ base, changes, tree: wholeTree, by, tool, summary, reason, restores, details }) {
    const head = this.head();
    if (base !== head) throw new StoreError('conflict', `The site moved on to version ${head} while this change was being made from version ${base}`);
    const before = this.tree(base);
    let tree;
    if (wholeTree) tree = { ...wholeTree };
    else {
      tree = { ...before };
      for (const c of changes || []) {
        if (!isStorePath(c.path)) throw new StoreError('bad_path', `"${c.path}" is not a place a site keeps a file`);
        if (c.remove) delete tree[c.path];
        else tree[c.path] = this.putBlob(c.data);
      }
    }
    for (const p of Object.keys(tree)) if (!isStorePath(p)) throw new StoreError('bad_path', `"${p}" is not a place a site keeps a file`);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(tree)])].sort()
      .filter((p) => before[p] !== tree[p])
      .map((p) => ({ path: p, kind: !before[p] ? 'added' : !tree[p] ? 'removed' : 'changed' }));
    if (!changed.length && base > 0 && restores == null) throw new StoreError('no_change', 'Nothing would change');
    const record = {
      version: base + 1,
      parent: base || null,
      at: new Date().toISOString(),
      by: by || { account: this.site.account, assistant: { name: 'unknown' } },
      tool: tool || 'import',
      summary: summary || 'Changed the site',
      ...(reason ? { reason } : {}),
      ...(restores != null ? { restores } : {}),
      ...(details ? { details } : {}),
      changed,
      tree_hash: treeHash(tree),
      tree,
    };
    return record;
  }

  saveVersion(record) {
    if (!createExclusive(path.join(this.dir, 'versions', `${record.version}.json`), `${JSON.stringify(record, null, 1)}\n`)) {
      throw new StoreError('conflict', `Another change became version ${record.version} first`);
    }
  }

  // A new version whose content is exactly that of an older one.
  restore({ to, by, tool = 'undo', reason }) {
    const old = this.version(to);
    const head = this.head();
    return this.commit({ base: head, tree: old.tree, by, tool, restores: to, reason, summary: `Returned the draft to the content of version ${to}` });
  }

  history({ limit = 20, before } = {}) {
    const out = [];
    for (let n = Math.min(before ? before - 1 : Infinity, this.head()); n >= 1 && out.length < limit; n--) {
      const { tree, ...rest } = this.version(n); // eslint-disable-line no-unused-vars
      out.push(rest);
    }
    return out;
  }

  // ---- reading a site folder in, and writing a version out ----------------

  // Version 1 from a folder in the generator's layout. Only real files are
  // read: a shortcut (symlink) is refused, so nothing from outside the folder
  // can ride in.
  static readFolder(folder) {
    const root = path.resolve(folder);
    const changes = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isSymbolicLink()) throw new StoreError('symlink', `${p} is a shortcut to another file; a site holds only its own files`);
        if (e.isDirectory()) { if (!rel && !['content', 'assets', 'art', 'archive'].includes(e.name)) continue; walk(p); continue; }
        if (!e.isFile()) continue;
        if (!isStorePath(p)) { if (rel) throw new StoreError('bad_path', `${p} is not a file a site keeps`); continue; }
        changes.push({ path: p, data: fs.readFileSync(path.join(root, p)) });
      }
    };
    walk('');
    return changes;
  }

  importFolder(folder, { by, summary = 'The site as first built' } = {}) {
    return this.commit({ base: this.head(), changes: SiteStore.readFolder(folder), by, tool: 'import', summary });
  }

  // The tree that `changes` would make of version `base`, without making a
  // version. With `keep` false nothing is written: the tree is only worked
  // out, so that it can be compared with the one the work process built
  // before anything of the change is kept. Otherwise the new contents are
  // stored, by their hash: that is for a change which is about to become a
  // version (see write in tools.js).
  applyChanges(base, changes, { keep = true } = {}) {
    const tree = { ...this.tree(base) };
    for (const c of changes || []) {
      if (!isStorePath(c.path)) throw new StoreError('bad_path', `"${c.path}" is not a place a site keeps a file`);
      if (c.remove) delete tree[c.path];
      else tree[c.path] = keep ? this.putBlob(c.data) : sha256(Buffer.isBuffer(c.data) ? c.data : Buffer.from(String(c.data), 'utf8'));
    }
    return tree;
  }

  // Writes what a build reads (brief, settings, content, assets) as plain
  // files into an empty folder. Archived pages and the library notes stay out.
  // `fresh` is a Map of contents by their hash, for a tree whose new contents
  // are not stored yet (a change that is still being tried).
  materialize(n, dest) { return this.materializeTree(this.tree(n), dest); }

  materializeTree(tree, dest, fresh) {
    const out = path.resolve(dest);
    if (fs.existsSync(out) && fs.readdirSync(out).length) throw new StoreError('not_empty', `${out} is not empty`);
    for (const [p, hash] of Object.entries(tree)) {
      if (!/^(brief\.json|site\.json|content\/|assets\/)/.test(p)) continue;
      const f = path.join(out, p);
      if (!f.startsWith(out + path.sep)) throw new StoreError('bad_path', `"${p}" would be written outside the folder`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, fresh?.get(hash) ?? this.blob(hash));
    }
    return out;
  }

  // ---- smaller copies of photos ----------------------------------------------
  //
  // A photo the pages show (assets/img/photo.jpg) is offered to phones in
  // smaller copies beside it (photo-640w.jpg, photo-1280w.jpg), which a browser
  // draws before a check (build.js). They are no part of any version: the
  // client never made them, and undo never has to go round them. A preview's
  // record keeps them instead, by the content of the photo they were drawn
  // from (photo_copies: [{ of, width, sha }]), with their contents among the
  // site's own; every later build of a version that shows that same photo
  // puts them beside it: the next preview's, which then need not draw them
  // again, and the builds that go live with no check (the Yomli inbox's, the
  // build-only check's).

  // The copies on record for the photos of a tree, as [{ path, sha, of, width }]:
  // only where the photo has no copies of its own in the tree, and only those
  // whose contents this folder holds. Any preview's record counts: a copy is
  // of a photo's content, whichever version showed it.
  photoCopiesOf(tree) {
    const known = new Map();
    const dir = path.join(this.dir, 'previews');
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!/^\d+\.json$/.test(f)) continue;
      let rec;
      try { rec = readJson(path.join(dir, f)); } catch { continue; }
      for (const c of Array.isArray(rec?.photo_copies) ? rec.photo_copies : []) {
        if (!HASH.test(c?.of ?? '') || !HASH.test(c?.sha ?? '') || !Number.isInteger(c?.width) || c.width < 1 || c.width > 99999) continue;
        if (!known.has(c.of)) known.set(c.of, new Map());
        known.get(c.of).set(c.width, c.sha);
      }
    }
    if (!known.size) return [];
    const paths = Object.keys(tree);
    // Photos that have copies of their own in the tree: those are left as they are.
    const own = new Set(paths.map((p) => COPY_PATH.exec(p)).filter(Boolean).map((m) => `${m[1]}${m[3].toLowerCase()}`));
    const out = [];
    for (const p of paths.sort()) {
      const m = PHOTO_PATH.exec(p);
      if (!m || /-\d+w$/.test(m[1]) || own.has(`${m[1]}${m[2].toLowerCase()}`)) continue;
      const widths = known.get(tree[p]);
      if (!widths) continue;
      for (const [width, sha] of [...widths].sort((a, b) => a[0] - b[0])) {
        const at = `assets/img/${m[1]}-${width}w${m[2]}`;
        if (Object.hasOwn(tree, at) || !this.hasBlob(sha) || !isStorePath(at)) continue;
        out.push({ path: at, sha, of: tree[p], width });
      }
    }
    return out;
  }

  // Puts the copies on record for version n's photos into a folder that
  // materialize filled; returns what it wrote, as photoCopiesOf.
  addPhotoCopies(n, dest) {
    const out = path.resolve(dest);
    const copies = this.photoCopiesOf(this.tree(n));
    for (const c of copies) {
      const f = path.join(out, c.path);
      if (!f.startsWith(out + path.sep) || fs.existsSync(f)) continue;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, this.blob(c.sha));
    }
    return copies;
  }

  // Keeps the contents of drawn copies; returns their hashes, in order.
  keepCopies(buffers) { return buffers.map((b) => this.putBlob(b)); }

  // ---- previews and the live site ------------------------------------------

  recordPreview(n, data) { const rec = this.makePreview(n, data); this.writePreview(rec); return rec; }
  makePreview(n, data) { return { version: n, tree_hash: this.version(n).tree_hash, at: new Date().toISOString(), ...data }; }
  writePreview(rec) { writeWhole(path.join(this.dir, 'previews', `${rec.version}.json`), `${JSON.stringify(rec, null, 1)}\n`); }

  preview(n) {
    const f = path.join(this.dir, 'previews', `${n}.json`);
    if (!Number.isInteger(n) || !fs.existsSync(f)) return null;
    const rec = readJson(f);
    // A preview counts only for the very content it looked at.
    return rec.tree_hash === this.version(n).tree_hash ? rec : null;
  }

  #lines(name) {
    const f = path.join(this.dir, name);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  }

  liveLog() { return this.#lines('live.jsonl'); }
  live() { return this.liveLog().at(-1) || null; }
  wasLive(n) { return this.liveLog().some((e) => e.version === n); }

  setLive(n, options) { const entry = this.makeLive(n, options); this.appendLine('live.jsonl', entry); return entry; }
  makeLive(n, { by, how, serves }) {
    const prev = this.live();
    return { version: n, at: new Date().toISOString(), by, how, previous: prev?.version ?? null, ...(serves != null && serves !== n ? { serves_build_of: serves } : {}) };
  }

  event(what) { this.appendLine('events.jsonl', { at: new Date().toISOString(), ...what }); }
  events() { return this.#lines('events.jsonl'); }

  // ---- what the hosted store writes into this folder -------------------------

  appendLine(name, entry) { fs.appendFileSync(path.join(this.dir, name), `${JSON.stringify(entry)}\n`); }
  writeLines(name, entries) { writeWhole(path.join(this.dir, name), entries.map((e) => `${JSON.stringify(e)}\n`).join('')); }
  hasBlob(hash) { return fs.existsSync(path.join(this.dir, 'blobs', hash)); }
  // Contents from the storage: kept only if they are what their name says.
  keepBlob(hash, bytes) {
    if (sha256(bytes) !== hash) throw new StoreError('bad_blob', `The stored contents ${hash.slice(0, 12)}… are not what their name says`);
    createExclusive(path.join(this.dir, 'blobs', hash), bytes);
  }
  hasVersion(n) { return fs.existsSync(path.join(this.dir, 'versions', `${n}.json`)); }
  clearPreviews() { for (const f of fs.readdirSync(path.join(this.dir, 'previews'))) fs.rmSync(path.join(this.dir, 'previews', f), { force: true }); }

  // True when two versions hold the same content.
  same(a, b) { return this.version(a).tree_hash === this.version(b).tree_hash; }
}


// ---- the hosted store: the database and the storage, with the copy above ------

const SITE_ID = new RegExp(`^${SLUG}$`);
const blobKey = (site, hash) => `sites/${site}/blobs/${hash}`;
const siteRecord = (row) => ({ id: row.id, account: row.account, name: row.name, timezone: row.timezone, created: row.created });
const conflicted = (e) => /UNIQUE constraint failed|PRIMARY KEY|SQLITE_CONSTRAINT/i.test(String(e?.message || e));

// One site as the tools see it. Reading is the copy's (synchronous, as
// before); every change is a promise that ends when the database has it.
export class HostedSite {
  constructor(sites, copy) { this.sites = sites; this.copy = copy; }
  get site() { return this.copy.site; }
  // The folder of the copy, which the work process reads (jobs.js).
  get dir() { return this.copy.dir; }

  head() { return this.copy.head(); }
  version(n) { return this.copy.version(n); }
  tree(n) { return this.copy.tree(n); }
  has(n, p) { return this.copy.has(n, p); }
  read(n, p) { return this.copy.read(n, p); }
  readText(n, p) { return this.copy.readText(n, p); }
  list(n, prefix) { return this.copy.list(n, prefix); }
  blob(hash) { return this.copy.blob(hash); }
  history(options) { return this.copy.history(options); }
  applyChanges(base, changes, options) { return this.copy.applyChanges(base, changes, options); }
  materialize(n, dest) { return this.copy.materialize(n, dest); }
  materializeTree(tree, dest, fresh) { return this.copy.materializeTree(tree, dest, fresh); }
  photoCopiesOf(tree) { return this.copy.photoCopiesOf(tree); }
  addPhotoCopies(n, dest) { return this.copy.addPhotoCopies(n, dest); }
  // In the storage first, as a version's contents are: a preview's record
  // never names a copy that the storage lacks.
  async keepCopies(buffers) { return this.sites.keepBlobs(this, buffers); }
  preview(n) { return this.copy.preview(n); }
  liveLog() { return this.copy.liveLog(); }
  live() { return this.copy.live(); }
  wasLive(n) { return this.copy.wasLive(n); }
  events() { return this.copy.events(); }
  same(a, b) { return this.copy.same(a, b); }

  async commit(args) { return this.sites.commit(this, args); }
  async restore({ to, by, tool = 'undo', reason }) {
    const old = this.version(to);
    return this.commit({ base: this.head(), tree: old.tree, by, tool, restores: to, reason, summary: `Returned the draft to the content of version ${to}` });
  }
  async importFolder(folder, { by, summary = 'The site as first built' } = {}) {
    return this.commit({ base: this.head(), changes: SiteStore.readFolder(folder), by, tool: 'import', summary });
  }
  async recordPreview(n, data) { return this.sites.recordPreview(this, n, data); }
  async setLive(n, options) { return this.sites.appendLog(this, 'live_log', this.copy.makeLive(n, options)); }
  async event(what) { return this.sites.appendLog(this, 'events', { at: new Date().toISOString(), ...what }); }
}

// All sites of one installation.
//   db      the database (db.js), with the schema in place
//   bucket  the file storage (bucket.js)
//   cache   the folder for the copies; this process's own
export class Sites {
  constructor({ db, bucket, cache }) {
    if (!db || !bucket || !cache) throw new Error('Sites needs a database, a file storage and a folder for its copies');
    this.db = db; this.bucket = bucket; this.cache = path.resolve(cache);
    fs.mkdirSync(this.cache, { recursive: true });
    this.open_ = new Map(); // id -> { site: HostedSite, seq }
    this.lines = new Map(); // id -> the promise the next step on that site waits for
  }

  // One step at a time on one site's copy, within this process: bringing the
  // copy up to date and writing a change into it never cross.
  #inTurn(id, fn) {
    const before = this.lines.get(id) || Promise.resolve();
    const run = before.then(fn, fn);
    const tail = run.catch(() => {});
    this.lines.set(id, tail);
    tail.then(() => { if (this.lines.get(id) === tail) this.lines.delete(id); });
    return run;
  }

  async #row(id) {
    if (!SITE_ID.test(id || '')) return null;
    return this.db.prepare('SELECT id, account, name, timezone, created, seq FROM sites WHERE id = ?').bind(id).first();
  }

  async exists(id) { return Boolean(await this.#row(id)); }
  // The site's newest version as the database holds it now, over all
  // servers: one read, without bringing this process's copy up to date.
  async headOf(id) {
    const row = await this.db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE site = ?').bind(id).first();
    return Number(row?.n ?? 0);
  }
  async ids() { return (await this.db.prepare('SELECT id FROM sites ORDER BY id').all()).results.map((r) => r.id); }
  async ofAccount(account) { return (await this.db.prepare('SELECT id, account, name, timezone, created FROM sites WHERE account = ? ORDER BY id').bind(String(account)).all()).results.map(siteRecord); }
  async owns(account, site) { return Boolean(await this.db.prepare('SELECT 1 AS yes FROM sites WHERE id = ? AND account = ?').bind(String(site), String(account)).first()); }
  // What the go-live module needs to know of a site (golive.js), kept beside it.
  async hosting(id) { const row = await this.db.prepare('SELECT hosting FROM sites WHERE id = ?').bind(id).first(); return row?.hosting ? JSON.parse(row.hosting) : null; }
  async setHosting(id, value) { await this.db.prepare('UPDATE sites SET hosting = ? WHERE id = ?').bind(JSON.stringify(value), id).run(); }

  // A new, empty site. The first version comes from importFolder or commit.
  async create({ id, account, name, timezone = 'UTC' }) {
    if (!SITE_ID.test(id || '')) throw new StoreError('bad_id', 'A site id is lower-case letters, digits and hyphens');
    const row = { id, account, name: name || id, timezone, created: new Date().toISOString(), seq: 0 };
    try {
      await this.db.prepare('INSERT INTO sites (id, account, name, timezone, created, seq) VALUES (?, ?, ?, ?, ?, 0)').bind(row.id, row.account, row.name, row.timezone, row.created).run();
    } catch (e) { if (conflicted(e)) throw new StoreError('exists', `A site "${id}" is stored already`); throw e; }
    return this.open(id);
  }

  // A site that is not there is "no_site"; one that cannot be read just now
  // (the database does not answer, say) is the system's error, not that.
  async open(id) {
    return this.#inTurn(id, async () => {
      const row = await this.#row(id);
      if (!row) throw new StoreError('no_site', 'No such site');
      let held = this.open_.get(id);
      if (!held || JSON.stringify(held.site.site) !== JSON.stringify(siteRecord(row))) {
        // A copy from before (this process's own, from an earlier open) is
        // used only if it was made for this very site record; otherwise it starts afresh.
        const dir = path.join(this.cache, id);
        fs.rmSync(dir, { recursive: true, force: true });
        for (const d of ['blobs', 'versions', 'previews']) fs.mkdirSync(path.join(dir, d), { recursive: true });
        fs.writeFileSync(path.join(dir, 'site.json'), `${JSON.stringify(siteRecord(row), null, 2)}\n`);
        held = { site: new HostedSite(this, new SiteStore(dir)), seq: -1 };
        this.open_.set(id, held);
      }
      if (held.seq !== row.seq) await this.#bringUp(id, held, row.seq);
      return held.site;
    });
  }

  // Brings the copy up to the database's state. The counter is read first,
  // so the copy never claims to be newer than what it holds.
  async #bringUp(id, held, seq) {
    const copy = held.site.copy;
    let head = copy.head();
    for (;;) {
      const page = (await this.db.prepare('SELECT n, record FROM versions WHERE site = ? AND n > ? ORDER BY n LIMIT 50').bind(id, head).all()).results;
      if (!page.length) break;
      for (const { n, record } of page) {
        const rec = JSON.parse(record);
        if (rec.version !== n) throw new StoreError('bad_record', `The record of version ${n} of ${id} names version ${rec.version}`);
        for (const hash of new Set(Object.values(rec.tree))) {
          if (copy.hasBlob(hash)) continue;
          const obj = await this.bucket.get(blobKey(id, hash));
          if (!obj) throw new StoreError('missing_blob', `Version ${n} of ${id} names contents ${hash.slice(0, 12)}… that the storage does not have`);
          copy.keepBlob(hash, Buffer.from(await obj.arrayBuffer()));
        }
        if (!copy.hasVersion(n)) copy.saveVersion(rec);
        head = n;
      }
    }
    const previews = (await this.db.prepare('SELECT n, record FROM previews WHERE site = ? ORDER BY n').bind(id).all()).results;
    copy.clearPreviews();
    for (const { record } of previews) {
      const rec = JSON.parse(record);
      copy.writePreview(rec);
      // The smaller copies of photos a preview kept (photoCopiesOf). They are
      // only ever a saving: one the storage lacks is drawn again at the next preview.
      for (const c of Array.isArray(rec.photo_copies) ? rec.photo_copies : []) {
        if (!/^[0-9a-f]{64}$/.test(c?.sha ?? '') || copy.hasBlob(c.sha)) continue;
        const obj = await this.bucket.get(blobKey(id, c.sha));
        if (obj) { try { copy.keepBlob(c.sha, Buffer.from(await obj.arrayBuffer())); } catch (e) { if (!(e instanceof StoreError)) throw e; } }
      }
    }
    for (const [table, file] of [['live_log', 'live.jsonl'], ['events', 'events.jsonl']]) {
      const rows = (await this.db.prepare(`SELECT entry FROM ${table} WHERE site = ? ORDER BY seq`).bind(id).all()).results;
      copy.writeLines(file, rows.map((r) => JSON.parse(r.entry)));
    }
    held.seq = seq;
  }

  // After a change of this process's own: the copy is at the database's
  // state if the counter moved by one, and is brought up at the next open otherwise.
  #moved(id, seq) {
    const held = this.open_.get(id);
    if (!held) return;
    held.seq = held.seq >= 0 && seq === held.seq + 1 ? seq : -1;
  }

  async commit(site, args) {
    const id = site.site.id;
    return this.#inTurn(id, async () => {
      const copy = site.copy;
      const record = copy.prepareCommit(args);
      // Contents first: a version in the database never names contents that
      // the storage lacks. Those of the version it was made from are there already.
      const before = new Set(Object.values(copy.tree(args.base)));
      for (const hash of new Set(Object.values(record.tree))) {
        if (before.has(hash)) continue;
        if (!(await this.bucket.head(blobKey(id, hash)))) await this.bucket.put(blobKey(id, hash), copy.blob(hash));
      }
      const [made, counted] = await this.db.batch([
        this.db.prepare('INSERT INTO versions (site, n, record) SELECT ?1, ?2, ?3 WHERE ?2 = 1 + (SELECT COALESCE(MAX(n), 0) FROM versions WHERE site = ?1)').bind(id, record.version, JSON.stringify(record)),
        this.db.prepare('UPDATE sites SET seq = seq + 1 WHERE id = ? RETURNING seq').bind(id),
      ]);
      if (!made.meta?.changes) { this.#moved(id, -1); throw new StoreError('conflict', `Another change became version ${record.version} first`); }
      if (!copy.hasVersion(record.version)) copy.saveVersion(record);
      this.#moved(id, counted.results[0].seq);
      return record;
    });
  }

  async keepBlobs(site, buffers) {
    const id = site.site.id;
    const out = [];
    for (const buf of buffers) {
      const hash = sha256(buf);
      if (!(await this.bucket.head(blobKey(id, hash)))) await this.bucket.put(blobKey(id, hash), buf);
      if (!site.copy.hasBlob(hash)) site.copy.keepBlob(hash, buf);
      out.push(hash);
    }
    return out;
  }

  async recordPreview(site, n, data) {
    const id = site.site.id;
    return this.#inTurn(id, async () => {
      const rec = site.copy.makePreview(n, data);
      const [, counted] = await this.db.batch([
        this.db.prepare('INSERT INTO previews (site, n, record) VALUES (?, ?, ?) ON CONFLICT (site, n) DO UPDATE SET record = excluded.record').bind(id, n, JSON.stringify(rec)),
        this.db.prepare('UPDATE sites SET seq = seq + 1 WHERE id = ? RETURNING seq').bind(id),
      ]);
      site.copy.writePreview(rec);
      this.#moved(id, counted.results[0].seq);
      return rec;
    });
  }

  async appendLog(site, table, entry) {
    const id = site.site.id;
    const file = table === 'live_log' ? 'live.jsonl' : 'events.jsonl';
    return this.#inTurn(id, async () => {
      const [counted] = await this.db.batch([
        this.db.prepare('UPDATE sites SET seq = seq + 1 WHERE id = ? RETURNING seq').bind(id),
        this.db.prepare(`INSERT INTO ${table === 'live_log' ? 'live_log' : 'events'} (site, seq, entry) VALUES (?1, (SELECT seq FROM sites WHERE id = ?1), ?2)`).bind(id, JSON.stringify(entry)),
      ]);
      site.copy.appendLine(file, entry);
      this.#moved(id, counted.results[0].seq);
      return entry;
    });
  }
}

// The pieces on one machine: SQLite in <dataDir>/control.db, the file storage
// in <dataDir>/files, and the copies in `cache` (by default a folder of this
// process's own under <dataDir>/cache).
export async function localSites(dataDir, { cache } = {}) {
  const db = await localDatabase(path.join(dataDir, 'control.db'));
  const bucket = folderBucket(path.join(dataDir, 'files'));
  let own = cache;
  if (!own) { fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true }); own = fs.mkdtempSync(path.join(dataDir, 'cache', 'p-')); }
  return { db, bucket, sites: new Sites({ db, bucket, cache: own }) };
}
