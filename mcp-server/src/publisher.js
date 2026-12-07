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
// A switch asked for only while a given version is live, when another is live
// by then (makeLive's onlyIfLive). `live`: the version that is live now.
export class LiveMoved extends PublishError {
  constructor(message, live) { super(message); this.live = live; }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon' };
const toRegex = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);

// Serves a built site's public folder the way its host will: /about/ is
// about/index.html, an unknown address gets the 404 page, and the header rules
// the build wrote (the content-security policy among them) are applied.
export function serveStatic(folder, pathname) {
  const pub = path.resolve(folder);
  let p;
  try { p = decodeURIComponent(pathname); } catch { p = '/\u0000'; }
  const rules = [];
  const headersFile = path.join(pub, '_headers');
  if (fs.existsSync(headersFile)) {
    for (const line of fs.readFileSync(headersFile, 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (!/^\s/.test(line)) rules.push({ match: toRegex(line.trim()), headers: [] });
      else if (rules.length) { const i = line.indexOf(':'); rules.at(-1).headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
    }
  }
  const send = (file, status = 200) => {
    const headers = new Headers({ 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    for (const rule of rules) if (rule.match.test(p)) for (const [k, v] of rule.headers) if (k.toLowerCase() !== 'cache-control') headers.set(k, v);
    return new Response(fs.readFileSync(file), { status, headers });
  };
  const notFound = () => (fs.existsSync(path.join(pub, '404.html')) ? send(path.join(pub, '404.html'), 404) : new Response('Not found', { status: 404 }));
  const target = path.join(pub, path.normalize(p));
  if (!(target === pub || target.startsWith(pub + path.sep)) || p.includes('\u0000') || path.basename(p).startsWith('_')) return notFound();
  if (p.endsWith('/')) { const f = path.join(target, 'index.html'); return fs.existsSync(f) ? send(f) : notFound(); }
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return send(target);
  if (fs.existsSync(path.join(target, 'index.html'))) return new Response(null, { status: 308, headers: { location: `${p}/` } });
  return notFound();
}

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

  // onlyIfLive and afterSwitch as in golive.js. A stand-in for one process: the
  // check and the switch run with no await between them.
  async makeLive(siteId, version, { onlyIfLive, afterSwitch } = {}) {
    if (onlyIfLive !== undefined) {
      const now = this.liveVersion(siteId);
      if (now !== onlyIfLive) throw new LiveMoved(`Version ${now ?? 'none'} is live now, not version ${onlyIfLive}`, now);
    }
    const out = this.#serve(siteId, version, 'make_live');
    if (afterSwitch) await afterSwitch();
    return out;
  }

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
  // A built site as the local server shows it: a preview at
  // http://p-<key>.localhost:<port>/ and the live copy of a site at
  // http://live-<site id>.localhost:<port>/ (browsers send every name under
  // .localhost to this machine). Null for any other host.
  view(request) {
    const u = new URL(request.url);
    const preview = /^p-([0-9a-f]{32})\.localhost$/.exec(u.hostname);
    const live = /^live-([a-z0-9][a-z0-9-]*)\.localhost$/.exec(u.hostname);
    if (!preview && !live) return null;
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('This copy is for looking at; its forms are not connected.', { status: 405 });
    const folder = preview ? this.folderForPreview(preview[1]) : this.folderForLive(live[1]);
    const response = folder ? serveStatic(folder, u.pathname) : new Response('Not found', { status: 404 });
    // A preview is nobody's public page: keep it out of search engines.
    if (preview) response.headers.set('x-robots-tag', 'noindex');
    return response;
  }
  // The public files of a kept build, written into a new or empty folder, as
  // the go-live module's adapter writes them (golive.js); null for a version
  // with no kept build. The core roll-out compares a new build with it.
  async exportVersion(siteId, version, dir) {
    const v = version ?? this.liveVersion(siteId);
    let src;
    try { src = path.join(this.#buildDir(siteId, v), 'public'); } catch { return null; }
    if (!fs.existsSync(path.join(src, 'index.html'))) return null;
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new PublishError('A build is written into a new or an empty folder only');
    fs.mkdirSync(path.dirname(path.resolve(dir)), { recursive: true });
    fs.cpSync(src, dir, { recursive: true });
    return dir;
  }
  manifest(siteId, version) {
    try { return JSON.parse(fs.readFileSync(path.join(this.#buildDir(siteId, version), 'build.json'), 'utf8')); } catch { return null; }
  }
}
