// One process that holds it together, on this machine:
//   - the MCP endpoint at /mcp,
//   - the sign-in endpoints and their metadata,
//   - and, as part of the stand-in publisher, the built sites themselves:
//     a preview at http://p-<key>.localhost:<port>/ and the live copy of a site
//     at http://live-<site id>.localhost:<port>/ (browsers send every name under
//     .localhost to this machine).
// It is a local server for development, tests and the measured runs. It is not
// a deploy, and it calls nothing outside this machine except a photo address a
// client gives, and an assistant's published identity document during sign-in.
//
// This process holds every client's site, so it does not read a client's text
// with the Markdown library, and it does not build: both are handed to a work
// process with limits of its own (work.js), which this file starts the runner
// of. Its folder is <dataDir>/work, cleared at every start; so one server
// runs on a data folder, not two.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Sites } from './store.js';
import { Auth } from './auth.js';
import { LocalPublisher } from './publisher.js';
import { createMcp } from './mcp.js';
import { runCheck } from './build.js';
import { createWork } from './work.js';
import { allLimits } from './limits.js';
import { callerOf, perMinute } from './rate.js';

export const SERVER_INFO = { name: 'ai-website-site-control', title: 'Website control', version: '0.1.0' };
// The pages of these assistants may call from a browser. Their servers send no Origin at all.
export const ASSISTANT_ORIGINS = ['https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://chat.openai.com', 'https://gemini.google.com'];

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon' };
const toRegex = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);

// Serves a built site's public folder the way its host will: /about/ is
// about/index.html, an unknown address gets the 404 page, and the header rules
// the build wrote (the content-security policy among them) are applied.
function serveStatic(folder, pathname) {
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

// What a request body may be, before it is read: the MCP endpoint takes 1 MB
// (mcp.js), and only from a caller whose sign-in holds; everything else, the
// sign-in forms and the registration of an assistant among it, 16 KB
// (auth.js). Larger bodies are refused on the first byte past the limit, and
// what follows is let go unread, so that a caller with no sign-in can make
// the server hold no more than 16 KB.
//
// A call to the MCP endpoint whose sign-in does not hold (none sent, run out
// or withdrawn) is the exception: its answer is "sign in again" with its
// challenge, whatever its size, as mcp.js gives it, for that is the one answer
// on which an assistant renews its sign-in; "too large" would leave it stuck.
// mcp.js answers it without reading the body, so the body is let go as it
// arrives and none of it is held. Its answer waits for the body's end, as
// before the limits, so that the caller is not cut off while still sending;
// past SIGNED_BODY it is given at once, and the connection closed.
const SIGNED_BODY = 1024 * 1024;
const UNSIGNED_BODY = 16 * 1024;
// Methods passed on to the routes, which answer each as before (/mcp: 405 with
// "allow: POST"). Any other is answered here: some cannot even be made into a
// request object, and that was a fault of the server (500).
const METHODS = ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'];
const ANSWERED = ['GET', 'HEAD', 'POST', 'OPTIONS'];
// The addresses that begin or go on with a sign-in, or register an assistant:
// each of them may add a record to the sign-in store.
const SIGN_IN = new Set(['/authorize', '/authorize/signin', '/authorize/decision', '/register']);
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;
// The longest line the log takes; a longer one is cut.
const LINE_MOST = 16 * 1024;

// Reads a request's body, up to `most` bytes, and only while `take` lets each
// piece be held. Past either, the answer is { refuse: status }, and the rest
// of the body is let go unread.
function readBody(req, most, take) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0, done = false;
    const stop = (r) => { if (done) return; done = true; chunks.length = 0; req.removeListener('data', onData); req.resume(); resolve(r); };
    const onData = (c) => {
      size += c.length;
      if (size > most) stop({ refuse: 413 });
      else if (!take(c.length)) stop({ refuse: 503 });
      else chunks.push(c);
    };
    req.on('data', onData);
    req.on('end', () => { if (!done) { done = true; resolve({ body: Buffer.concat(chunks) }); } });
    // The caller went away before its body was in: there is no one to answer.
    req.on('error', () => stop({ refuse: 400, gone: true }));
    req.on('aborted', () => stop({ refuse: 400, gone: true }));
  });
}

// Lets a request's body go as it arrives, holding none of it. Comes back at
// its end, or with { over: true } once it is said or found to be past `most`.
function letGo(req, most) {
  return new Promise((resolve) => {
    let size = 0, done = false;
    const onData = (c) => { size += c.length; if (size > most) stop({ over: true }); };
    const stop = (r) => { if (done) return; done = true; req.removeListener('data', onData); req.resume(); resolve(r); };
    if (Number(req.headers['content-length']) > most) return stop({ over: true });
    req.on('data', onData);
    req.on('end', () => stop({}));
    req.on('error', () => stop({ refuse: 400, gone: true }));
    req.on('aborted', () => stop({ refuse: 400, gone: true }));
  });
}

// At most `perCaller` lines a minute from one caller with no sign-in, and
// `overall` from all of them; what is left out is counted, said once when it
// begins, and written as one line when the minute is over.
function logGate({ perCaller, overall, write }) {
  let start = Date.now(), counts = new Map(), all = 0, left = 0, callers = new Set();
  const roll = () => {
    if (Date.now() - start < 60000) return;
    if (left) write({ level: 'limit', limit: 'log-unsigned', left_out: left, from_callers: callers.size, since: new Date(start).toISOString() });
    start = Date.now(); counts = new Map(); all = 0; left = 0; callers = new Set();
  };
  const timer = setInterval(roll, 60000);
  timer.unref();
  return {
    line(entry, caller) {
      roll();
      const key = counts.has(caller) || counts.size < 10000 ? caller : '(more callers)';
      const n = counts.get(key) || 0;
      if (n >= perCaller || all >= overall) {
        if (!left) write({ level: 'limit', limit: n >= perCaller ? 'log-unsigned' : 'log-unsigned-all', note: 'From here on this minute, lines for requests with no sign-in are left out and counted.' });
        left += 1;
        if (callers.size < 10000) callers.add(key);
        return;
      }
      counts.set(key, n + 1);
      all += 1;
      write(entry);
    },
    close: () => { clearInterval(timer); },
  };
}

export async function startServer({ dataDir, port = 0, host = '127.0.0.1', check = runCheck, fetchAllowOrigins = [], clientDocumentOrigins = [], allowedOrigins = ASSISTANT_ORIGINS, limits = {}, log, fetchDocument } = {}) {
  if (!dataDir) throw new Error('startServer needs dataDir');
  // Stops the start if a limit was given a figure it cannot have.
  const L = allLimits(limits);
  fs.mkdirSync(dataDir, { recursive: true });
  let app = null;
  // The request bodies held at once, in all and by caller. One caller may
  // hold an eighth of the whole, so that one cannot keep the rest out.
  let held = 0;
  const heldBy = new Map();
  const perCallerHeld = Math.max(SIGNED_BODY, L.bodiesHeld / 8);
  // Nothing a request does may leave an error with no listener or a promise
  // with no handler behind: either one ends the whole process, and with it
  // every client's site. So the answer listens for its own errors, the log
  // never throws (see safeLog below), and the last resort here cannot throw.
  const note = (entry, caller) => app?.note(entry, caller);
  // A request must have arrived whole within request-seconds, its body
  // included; the server checks once a second. The time it then takes to
  // answer is not counted here (a preview takes as long as its check).
  const server = http.createServer({ requestTimeout: L.requestSeconds * 1000, headersTimeout: Math.min(L.requestSeconds, 20) * 1000, connectionsCheckingInterval: 1000 }, async (req, res) => {
    res.on('error', () => {});
    if (!app) { res.writeHead(503).end(); return; }
    const caller = callerOf(req.socket?.remoteAddress);
    let mine = 0, holder = caller, unsigned = caller;
    const plain = (status, text, headers = {}) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close', ...headers }); res.end(`${text}\n`); };
    try {
      // What no route answers is refused before anything else is done with it.
      const hostHeader = String(req.headers.host || 'localhost').toLowerCase();
      if (!METHODS.includes(req.method)) { plain(405, 'This server answers GET, HEAD, POST and OPTIONS only.', { allow: ANSWERED.join(', ') }); note({ level: 'access', method: String(req.method).slice(0, 20), status: 405 }, unsigned); return; }
      if (!HOST.test(hostHeader) || !String(req.url).startsWith('/')) { plain(400, 'The request names no usable host or address.'); note({ level: 'access', status: 400 }, unsigned); return; }
      let u;
      try { u = new URL(`http://${hostHeader}${req.url}`); } catch { plain(400, 'The request names no usable host or address.'); note({ level: 'access', status: 400 }, unsigned); return; }
      const grant = u.pathname === '/mcp' ? app.signedIn(req.headers.authorization) : null;
      if (grant) { unsigned = null; holder = `grant:${grant.id}`; }
      if (!grant && SIGN_IN.has(u.pathname) && app.signInRate.over(caller)) {
        plain(429, 'Too many sign-in requests from this address. Wait a minute and start again from your assistant.', { 'retry-after': String(app.signInRate.wait()) });
        note({ level: 'access', host: hostHeader, method: req.method, path: u.pathname, status: 429 }, unsigned);
        return;
      }
      const most = grant ? SIGNED_BODY : UNSIGNED_BODY;
      const take = (n) => {
        const by = heldBy.get(holder) || 0;
        if (held + n > L.bodiesHeld || by + n > perCallerHeld) return false;
        held += n; mine += n; heldBy.set(holder, by + n);
        return true;
      };
      const declared = Number(req.headers['content-length']);
      // The MCP endpoint without a sign-in that holds: "sign in again" (see SIGNED_BODY).
      const signInAgain = u.pathname === '/mcp' && !grant;
      const got = signInAgain ? await letGo(req, SIGNED_BODY) : declared > most ? (req.resume(), { refuse: 413 }) : await readBody(req, most, take);
      if (got.refuse) {
        if (!got.gone) plain(got.refuse, got.refuse === 413 ? `The request is larger than this address takes (${most / 1024} KB).` : 'The server is taking in as many requests as it holds just now. Try again in a moment.', got.refuse === 503 ? { 'retry-after': '5' } : {});
        note({ level: 'access', host: hostHeader, method: req.method, path: u.pathname, status: got.gone ? 'gone' : got.refuse }, unsigned);
        return;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const request = new Request(u.href, { method: req.method, headers, body: hasBody ? got.body : undefined });
      const response = await app.handle(request, { caller });
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      if (got.over) out.connection = 'close';
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, out).end(req.method === 'HEAD' ? undefined : body);
      note({ level: 'access', host: hostHeader, method: req.method, path: u.pathname, status: response.status }, unsigned);
    } catch (e) {
      // A fault of the server is always written, past the gate: it must be seen.
      note({ level: 'error', error: e?.stack || String(e) }, null);
      try {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        if (!res.writableEnded) res.end(JSON.stringify({ error: 'server_error' }));
      } catch { res.destroy(); }
    } finally {
      held -= mine;
      const left = (heldBy.get(holder) || 0) - mine;
      if (left > 0) heldBy.set(holder, left); else heldBy.delete(holder);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
  // After start-up, a fault of the listening socket itself (no descriptor left
  // for a new connection, say) is written down, and the server goes on.
  server.on('error', (e) => note({ level: 'error', error: `listening socket: ${e?.stack || e}` }));
  const actual = server.address().port;
  const url = `http://localhost:${actual}`;

  const sites = new Sites(dataDir);
  const publisher = new LocalPublisher(path.join(dataDir, 'published'), { baseUrl: (kind, key) => (kind === 'preview' ? `http://p-${key}.localhost:${actual}/` : `http://live-${key}.localhost:${actual}/`) });
  const auth = new Auth({ dir: path.join(dataDir, 'auth'), issuer: url, resource: `${url}/mcp`, sites, allowOrigins: clientDocumentOrigins, fetchDocument, limits: L });
  // The log. It is set aside as server.log.1, in place of the one set aside
  // before, when it would grow past log-size, so it takes twice that at most.
  const logFile = path.join(dataDir, 'server.log');
  let logSize = 0;
  try { logSize = fs.statSync(logFile).size; } catch { /* a new log */ }
  const writeLog = log || ((entry) => {
    let line = JSON.stringify({ at: new Date().toISOString(), ...entry });
    if (line.length > LINE_MOST) line = JSON.stringify({ at: new Date().toISOString(), level: entry.level, cut: `${line.slice(0, LINE_MOST - 200)} …` });
    const bytes = Buffer.byteLength(line) + 1;
    if (logSize > 0 && logSize + bytes > L.logBytes) { fs.renameSync(logFile, `${logFile}.1`); logSize = 0; }
    fs.appendFileSync(logFile, `${line}\n`);
    logSize += bytes;
  });
  // A log that cannot be written (a full disk, a folder that is gone) costs the
  // line, never the answer and never the server.
  const safeLog = (entry) => { try { writeLog(entry); } catch { /* go on without the line */ } };
  const gate = logGate({ perCaller: L.logUnsigned, overall: L.logUnsignedAll, write: safeLog });
  const work = createWork({ root: path.join(dataDir, 'work'), limits, log: safeLog });
  const previews = { held: 0 };
  const env = { publisher, check, fetchAllowOrigins, limits, log: safeLog, work, previews };
  const mcp = createMcp({ sites, auth, env, serverInfo: SERVER_INFO, allowedOrigins, limits });

  const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
  const open = { 'access-control-allow-origin': '*' };

  async function handle(request, { caller = 'unknown' } = {}) {
    const u = new URL(request.url);
    const name = u.hostname;
    // The built sites, each on a host name of its own.
    const preview = /^p-([0-9a-f]{32})\.localhost$/.exec(name);
    const live = /^live-([a-z0-9][a-z0-9-]*)\.localhost$/.exec(name);
    if (preview || live) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('This copy is for looking at; its forms are not connected.', { status: 405 });
      const folder = preview ? publisher.folderForPreview(preview[1]) : publisher.folderForLive(live[1]);
      const response = folder ? serveStatic(folder, u.pathname) : new Response('Not found', { status: 404 });
      // A preview is nobody's public page: keep it out of search engines.
      if (preview) response.headers.set('x-robots-tag', 'noindex');
      return response;
    }
    auth.reload();
    const p = u.pathname;
    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('origin');
      const allowed = p === '/mcp' ? allowedOrigins.includes(origin) : true;
      return new Response(null, { status: allowed ? 204 : 403, headers: allowed ? { 'access-control-allow-origin': p === '/mcp' ? origin : '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-method, mcp-name', 'access-control-max-age': '600' } : {} });
    }
    if (p === '/mcp') {
      const response = await mcp(request);
      const origin = request.headers.get('origin');
      if (origin && allowedOrigins.includes(origin)) { response.headers.set('access-control-allow-origin', origin); response.headers.set('access-control-expose-headers', 'www-authenticate'); response.headers.set('vary', 'origin'); }
      return response;
    }
    if (request.method === 'GET') {
      if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') return json(auth.protectedResourceMetadata(), 200, open);
      if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') return json(auth.authorizationServerMetadata(), 200, open);
      if (p === '/authorize') return auth.authorize(request, { caller });
      if (p === '/') return new Response('Website control server. Assistants connect at /mcp.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (request.method === 'POST') {
      if (p === '/authorize/signin') return auth.signIn(request);
      if (p === '/authorize/decision') return auth.decide(request);
      if (p === '/token') { const r = await auth.token(request); r.headers.set('access-control-allow-origin', '*'); return r; }
      if (p === '/register') { const r = await auth.registration(request); r.headers.set('access-control-allow-origin', '*'); return r; }
      if (p === '/revoke') return auth.revocation(request);
    }
    return json({ error: 'not_found' }, 404);
  }

  app = {
    handle, env,
    // A line for the log: one for a request with no sign-in passes the gate.
    note: (entry, caller) => (caller ? gate.line(entry, caller) : safeLog(entry)),
    // The grant of a bearer token, if it holds; read before a body is.
    signedIn: (header) => { auth.reload(); const t = /^Bearer\s+(\S+)$/i.exec(String(header || ''))?.[1]; return t ? auth.verifyAccess(t) : null; },
    signInRate: perMinute(L.signinPerMinute),
  };
  return {
    url, port: actual, mcpUrl: `${url}/mcp`, sites, auth, publisher, env, handle,
    close: async () => { await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }); gate.close(); await work.close(); },
    // Takes no new request, lets the answers under way go out, and comes back
    // when the last one has gone, or after graceMs with the rest cut off.
    finish: (graceMs) => new Promise((resolve) => {
      const idle = setInterval(() => server.closeIdleConnections?.(), 50);
      const late = setTimeout(() => server.closeAllConnections?.(), graceMs);
      server.close(() => { clearInterval(idle); clearTimeout(late); resolve(); });
    }),
  };
}
