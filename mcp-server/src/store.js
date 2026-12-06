// The versioned content store for one site.
//
// A site's content is a set of files: the brief, the settings, the pages and
// posts as Markdown with front matter, and the images. Every change makes a new
// numbered version, and a version is never rewritten. A version holds the whole
// tree as { path: content hash }; the contents live once each, by their hash.
// Undo is therefore "a new version with an older version's tree", and history
// is never lost.
//
// On disk (a stand-in for a database and file storage):
//
//   <dir>/site.json           who the site belongs to
//   <dir>/blobs/<sha256>      file contents, written once
//   <dir>/versions/<n>.json   one record a version, created exclusively
//   <dir>/previews/<n>.json   what a preview of version n found
//   <dir>/live.jsonl          every time the live site changed, oldest first
//   <dir>/events.jsonl        refused publishes and the like, for the audit trail
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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
  new RegExp(`^content/(pages|articles)/${SLUG}\\.md$`),
  new RegExp(`^archive/(pages|articles)/${SLUG}\\.md$`),
  new RegExp(`^(assets|art)/${SEG}(/${SEG})*$`),
];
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
  commit({ base, changes, tree: wholeTree, by, tool, summary, reason, restores, details }) {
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
    if (!createExclusive(path.join(this.dir, 'versions', `${record.version}.json`), `${JSON.stringify(record, null, 1)}\n`)) {
      throw new StoreError('conflict', `Another change became version ${record.version} first`);
    }
    return record;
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
  importFolder(folder, { by, summary = 'The site as first built' } = {}) {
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
    return this.commit({ base: this.head(), changes, by, tool: 'import', summary });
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

  // ---- previews and the live site ------------------------------------------

  recordPreview(n, data) {
    const rec = { version: n, tree_hash: this.version(n).tree_hash, at: new Date().toISOString(), ...data };
    const f = path.join(this.dir, 'previews', `${n}.json`);
    const tmp = `${f}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try { fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 1)}\n`); fs.renameSync(tmp, f); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } throw e; }
    return rec;
  }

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

  setLive(n, { by, how, serves }) {
    const prev = this.live();
    const entry = { version: n, at: new Date().toISOString(), by, how, previous: prev?.version ?? null, ...(serves != null && serves !== n ? { serves_build_of: serves } : {}) };
    fs.appendFileSync(path.join(this.dir, 'live.jsonl'), `${JSON.stringify(entry)}\n`);
    return entry;
  }

  event(what) { fs.appendFileSync(path.join(this.dir, 'events.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...what })}\n`); }
  events() { return this.#lines('events.jsonl'); }

  // True when two versions hold the same content.
  same(a, b) { return this.version(a).tree_hash === this.version(b).tree_hash; }
}

// All sites of one installation, each in a folder named by its id.
export class Sites {
  constructor(dataDir) { this.dir = path.resolve(dataDir, 'sites'); fs.mkdirSync(this.dir, { recursive: true }); }
  #path(id) {
    if (!new RegExp(`^${SLUG}$`).test(id || '')) throw new StoreError('no_site', 'No such site');
    return path.join(this.dir, id);
  }
  exists(id) { try { return fs.existsSync(path.join(this.#path(id), 'site.json')); } catch { return false; } }
  // A site that is not there is "no_site"; a site that cannot be looked at
  // just now (no file handle left, say) is the system's error, not that.
  open(id) {
    const dir = this.#path(id);
    try { fs.statSync(path.join(dir, 'site.json')); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new StoreError('no_site', 'No such site'); throw e; }
    return new SiteStore(dir);
  }
  create(info) { return SiteStore.create(this.#path(info.id), info); }
  ids() { return fs.readdirSync(this.dir).filter((n) => this.exists(n)).sort(); }
}
