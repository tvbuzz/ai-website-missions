// Putting a built site on the web is not this module's work. It asks for it
// through three acts, and nothing else:
//
//   preview(siteId, version, buildDir)  keep this build as that version and
//                                       return an address where it can be seen.
//                                       Nothing a visitor sees changes.
//   makeLive(siteId, version)           serve a kept version to visitors.
//   takeBack(siteId, toVersion)         serve an earlier kept version again,
//                                       exactly as it was built then.
//
// Keeping a version and making it live are separate calls on purpose: the real
// publisher uploads a version first and deploys it by a second call, so a
// preview and a publish map onto it one to one, and "take back" is its rollback.
//
// LocalPublisher is a stand-in for that publisher: it copies builds into
// folders on this machine. It calls nothing outside it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class PublishError extends Error {}

const SITE = /^[a-z0-9][a-z0-9-]*$/;

export class LocalPublisher {
  // baseUrl(kind, key) turns "preview" + a key, or "live" + a site id, into an
  // address. The local server gives each its own host name, because built pages
  // link from the root (/about/), as they will on their real domain.
  constructor(dir, { baseUrl } = {}) {
    this.dir = path.resolve(dir);
    this.baseUrl = baseUrl || ((kind, key) => `file://${path.join(this.dir, kind, key)}/`);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  #site(siteId) {
    if (!SITE.test(siteId || '')) throw new PublishError('No such site');
    return path.join(this.dir, siteId);
  }
  #buildDir(siteId, version) {
    if (!Number.isInteger(version) || version < 1) throw new PublishError(`There is no kept build of version ${version}`);
    return path.join(this.#site(siteId), 'builds', String(version));
  }
  #record(siteId) {
    const f = path.join(this.#site(siteId), 'state.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { previews: {}, live: null };
  }
  #save(siteId, state) {
    const f = path.join(this.#site(siteId), 'state.json');
    const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try { fs.writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`); fs.renameSync(tmp, f); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } throw e; }
  }

  async preview(siteId, version, buildDir) {
    if (!fs.existsSync(path.join(buildDir, 'public', 'index.html'))) throw new PublishError('That folder holds no built site');
    const dest = this.#buildDir(siteId, version);
    const state = this.#record(siteId);
    // A version that has been live keeps the build it went live with.
    if (state.live?.history?.includes(version) && fs.existsSync(dest)) return { url: this.baseUrl('preview', state.previews[version].key), kept: true };
    const tmp = `${dest}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(buildDir, tmp, { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    // The address of a preview cannot be guessed: only whoever asked for the preview is told it.
    const key = state.previews[version]?.key || crypto.randomBytes(16).toString('hex');
    state.previews[version] = { key, at: new Date().toISOString() };
    this.#save(siteId, state);
    return { url: this.baseUrl('preview', key) };
  }

  #serve(siteId, version, how) {
    const src = this.#buildDir(siteId, version);
    if (!fs.existsSync(path.join(src, 'public', 'index.html'))) throw new PublishError(`There is no kept build of version ${version}`);
    const root = this.#site(siteId);
    // A plain copy of what is live, for anyone who wants to open the folder.
    const live = path.join(root, 'live');
    const next = `${live}.${crypto.randomBytes(4).toString('hex')}.next`;
    fs.cpSync(src, next, { recursive: true });
    const old = `${live}.${crypto.randomBytes(4).toString('hex')}.old`;
    if (fs.existsSync(live)) fs.renameSync(live, old);
    fs.renameSync(next, live);
    fs.rmSync(old, { recursive: true, force: true });
    const state = this.#record(siteId);
    state.live = { version, at: new Date().toISOString(), how, history: [...new Set([...(state.live?.history || []), version])] };
    this.#save(siteId, state);
    return { url: this.baseUrl('live', siteId), version };
  }

  async makeLive(siteId, version) { return this.#serve(siteId, version, 'make_live'); }

  async takeBack(siteId, toVersion) {
    const state = this.#record(siteId);
    if (!state.live?.history?.includes(toVersion)) throw new PublishError(`Version ${toVersion} was never live, so there is nothing to take the site back to`);
    return this.#serve(siteId, toVersion, 'take_back');
  }

  // ---- for the local server and for tests; not part of the three acts -------

  liveVersion(siteId) { try { return this.#record(siteId).live?.version ?? null; } catch { return null; } }
  liveUrl(siteId) { return this.baseUrl('live', siteId); }

  // The folder of files to serve for a host's key, or null.
  folderForLive(siteId) {
    try {
      const v = this.#record(siteId).live?.version;
      return v ? path.join(this.#buildDir(siteId, v), 'public') : null;
    } catch { return null; }
  }
  folderForPreview(key) {
    if (!/^[0-9a-f]{32}$/.test(key || '')) return null;
    for (const siteId of fs.readdirSync(this.dir)) {
      if (!SITE.test(siteId)) continue;
      const state = this.#record(siteId);
      for (const [version, p] of Object.entries(state.previews)) {
        if (p.key.length === key.length && crypto.timingSafeEqual(Buffer.from(p.key), Buffer.from(key))) return path.join(this.#buildDir(siteId, Number(version)), 'public');
      }
    }
    return null;
  }
  manifest(siteId, version) {
    try { return JSON.parse(fs.readFileSync(path.join(this.#buildDir(siteId, version), 'build.json'), 'utf8')); } catch { return null; }
  }
}
