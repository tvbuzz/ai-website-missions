// One process that holds it together:
//   - the MCP endpoint at /mcp,
//   - the sign-in endpoints and their metadata,
//   - and, for a run on one machine, a view of the built sites as the
//     publisher keeps them (publisher.js, golive.js).
//
// It runs two ways. On one machine (the tests, the measured runs, a trial) it
// keeps its database in SQLite and its files in a folder under dataDir, and
// mails sign-in codes into a folder. Where it is hosted (README, "The hosted
// form"), it sits in a container behind a front Worker: the database and the
// file storage are D1 and R2, reached through the front; every request comes
// through the front, which says who the caller is; and the issuer is the
// public https address.
//
// This process holds every client's site, so it does not read a client's text
// with the Markdown library, and it does not build: both are handed to a work
// process with limits of its own (work.js), which this file starts the runner
// of. Its folder is <dataDir>/work, cleared at every start, and so is the
// folder of its copies of the sites (<dataDir>/cache/server); so one server
// runs on a data folder, not two.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Sites, localSites } from './store.js';
import { Auth } from './auth.js';
import { siteHolds } from './holds.js';
import { LocalPublisher } from './publisher.js';
import { folderMailer } from './mail.js';
import { createMcp } from './mcp.js';
import { runCheck } from './build.js';
import { createWork } from './work.js';
import { startInbox } from './inbox.js';
import { allLimits } from './limits.js';
import { callerOf, perMinute } from './rate.js';
import { Uploads, PATH as UPLOAD_PATH, UPLOAD_BODY, UPLOAD_DRAIN } from './uploads.js';
import { coreRollout, scoreBuilds, heldCoreRefusal } from './rollout.js';
import { inSiteLine } from './tools.js';

export const SERVER_INFO = { name: 'ai-website-site-control', title: 'Website control', version: '0.1.0' };
// The pages of these assistants may call from a browser. Their servers send no Origin at all.
export const ASSISTANT_ORIGINS = ['https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://chat.openai.com', 'https://gemini.google.com'];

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
// The addresses of a sign-in. A person's browser opens the first four, so they
// are counted by its address, at signin-per-minute. An assistant's servers
// call the other three, for every person who connects that assistant, so one
// address there stands for many people: they are counted apart, at the
// higher machine-per-minute.
const BROWSER_STEPS = new Set(['/authorize', '/authorize/email', '/authorize/code', '/authorize/decision']);
const MACHINE_STEPS = new Set(['/register', '/token', '/revoke']);
// The authorization server's metadata at the addresses that put /mcp in (see the routes).
const METADATA_UNDER_MCP = new Set(['/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration/mcp', '/mcp/.well-known/openid-configuration', '/mcp/.well-known/oauth-authorization-server']);
// The headers the front adds, and which nothing else may set.
const FRONT_SECRET = 'x-front-secret';
const FRONT_CALLER = 'x-caller-address';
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

// Where it is hosted:
//   db, bucket     the database and the file storage (db.js, bucket.js); by
//                  default SQLite and a folder under dataDir
//   mailer         how sign-in codes are mailed (mail.js); by default into
//                  <dataDir>/mail, for a run on one machine
//   publisher      (context) => the publisher: by default the stand-in that
//                  copies builds into folders (publisher.js); golive.js
//                  makes one over the go-live module
//   publicUrl      the https address assistants know the server by; by default
//                  http://localhost:<port>
//   front          { secret }: every request comes through the front Worker,
//                  which sends the secret, and the caller's address, in
//                  headers of its own. A request without the secret is refused.
//   rollout        the core roll-out (rollout.js): true, or its options
//                  ({ everyMs, policy, core, score, check }). With everyMs, a pass
//                  runs that often; without, only when server.rollout.run()
//                  is called. Off by default.
export async function startServer({ dataDir, port = 0, host = '127.0.0.1', uploadSweepMs = 60000, check = runCheck, fetchAllowOrigins = [], clientDocumentOrigins = [], allowedOrigins = ASSISTANT_ORIGINS, limits = {}, log, fetchDocument, db, bucket, mailer, publisher: makePublisher, publicUrl, front, inbox, rollout: rolloutOptions, leads = null } = {}) {
  if (!dataDir) throw new Error('startServer needs dataDir');
  if (front && (typeof front.secret !== 'string' || front.secret.length < 32)) throw new Error('The front\'s secret must be at least 32 characters');
  if (inbox && (typeof inbox.secret !== 'string' || inbox.secret.length < 32)) throw new Error('The Yomli inbox\'s wake needs the internal secret, 32 characters or more');
  // Stops the start if a limit was given a figure it cannot have.
  const L = allLimits(limits);
  fs.mkdirSync(dataDir, { recursive: true });
  let app = null;
  // The request bodies held at once, in all and by caller. One caller may
  // hold an eighth of its pool, so that one cannot keep the rest out. Callers
  // with no sign-in draw on a smaller pool of their own (bodies-unsigned),
  // so that however many of them there are, signed-in callers keep the rest.
  let held = 0, heldUnsigned = 0;
  const heldBy = new Map();
  const perCallerHeld = Math.max(SIGNED_BODY, L.bodiesHeld / 8);
  const perUnsignedHeld = Math.max(UNSIGNED_BODY, Math.min(L.bodiesUnsigned, L.bodiesHeld) / 8);
  const frontSecret = front ? Buffer.from(front.secret) : null;
  const fromFront = (given) => { const b = Buffer.from(String(given || '')); return b.length === frontSecret.length && crypto.timingSafeEqual(b, frontSecret); };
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
    if (front && !fromFront(req.headers[FRONT_SECRET])) { req.resume(); res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('This server takes requests through its front only.\n'); return; }
    // Behind the front, the caller is who the front says; else the socket's other end.
    const caller = callerOf(front ? req.headers[FRONT_CALLER] : req.socket?.remoteAddress);
    let mine = 0, mineUnsigned = 0, holder = caller, unsigned = caller;
    const plain = (status, text, headers = {}) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close', ...headers }); res.end(`${text}\n`); };
    try {
      // What no route answers is refused before anything else is done with it.
      const hostHeader = String(req.headers.host || 'localhost').toLowerCase();
      if (!METHODS.includes(req.method)) { plain(405, 'This server answers GET, HEAD, POST and OPTIONS only.', { allow: ANSWERED.join(', ') }); note({ level: 'access', method: String(req.method).slice(0, 20), status: 405 }, unsigned); return; }
      if (!HOST.test(hostHeader) || !String(req.url).startsWith('/')) { plain(400, 'The request names no usable host or address.'); note({ level: 'access', status: 400 }, unsigned); return; }
      let u;
      try { u = new URL(`http://${hostHeader}${req.url}`); } catch { plain(400, 'The request names no usable host or address.'); note({ level: 'access', status: 400 }, unsigned); return; }
      const toMcp = u.pathname === '/mcp';
      const grant = toMcp ? await app.signedIn(req.headers.authorization) : null;
      if (grant) { unsigned = null; holder = `grant:${grant.id}`; }
      // An upload link is its own sign-in: a body is taken only for a link
      // that still takes a photo, up to the photo's limit (uploads.js). It is
      // held as its site's, however many links the site has open, so that one
      // client holds at most one photo's worth at a time beside its own calls,
      // as a signed-in caller holds an eighth of the pool. Its page is a
      // person's browser step.
      const toUpload = UPLOAD_PATH.exec(u.pathname);
      const rate = BROWSER_STEPS.has(u.pathname) || toUpload ? app.signInRate : MACHINE_STEPS.has(u.pathname) ? app.machineRate : null;
      if (rate && rate.over(caller)) {
        plain(429, toUpload ? 'Too many requests from this address. Wait a minute and try again.' : 'Too many sign-in requests from this address. Wait a minute and start again from your assistant.', { 'retry-after': String(rate.wait()) });
        note({ level: 'access', host: hostHeader, method: req.method, path: toUpload ? '/upload/…' : u.pathname, status: 429 }, unsigned);
        return;
      }
      const upload = toUpload && !['GET', 'HEAD'].includes(req.method) ? await app.env.uploads.byToken(toUpload[1]) : null;
      if (upload) { unsigned = null; holder = `uploads:${upload.site}`; }
      const most = grant ? SIGNED_BODY : upload ? UPLOAD_BODY : UNSIGNED_BODY;
      const take = (n) => {
        const by = heldBy.get(holder) || 0;
        if (held + n > L.bodiesHeld || by + n > (unsigned ? perUnsignedHeld : upload ? UPLOAD_BODY : perCallerHeld)) return false;
        if (unsigned && heldUnsigned + n > L.bodiesUnsigned) return false;
        held += n; mine += n; heldBy.set(holder, by + n);
        if (unsigned) { heldUnsigned += n; mineUnsigned += n; }
        return true;
      };
      const declared = Number(req.headers['content-length']);
      // The MCP endpoint without a sign-in that holds: "sign in again" (see SIGNED_BODY).
      const signInAgain = u.pathname === '/mcp' && !grant;
      // A photo larger than an upload link takes is let go to its end (up to
      // UPLOAD_DRAIN), so that the client's browser shows the page that says why.
      // A body sent to a link that takes none (used, run out, or never made)
      // is let go the same way, and answered with the page that says so.
      const deadLink = toUpload && !upload && !['GET', 'HEAD'].includes(req.method);
      if ((upload && declared > most) || deadLink) {
        const gone = await letGo(req, UPLOAD_DRAIN);
        if (gone.gone) { note({ level: 'access', host: hostHeader, method: req.method, path: '/upload/…', status: 'gone' }, unsigned); return; }
        const r = deadLink ? app.env.uploads.gone() : app.env.uploads.tooLarge(upload);
        const out = {};
        r.headers.forEach((v, k) => { out[k] = v; });
        res.writeHead(r.status, { ...out, ...(gone.over ? { connection: 'close' } : {}) }).end(Buffer.from(await r.arrayBuffer()));
        note({ level: 'access', host: hostHeader, method: req.method, path: '/upload/…', status: r.status }, unsigned);
        return;
      }
      const got = signInAgain ? await letGo(req, SIGNED_BODY) : declared > most ? (req.resume(), { refuse: 413 }) : await readBody(req, most, take);
      if (got.refuse && upload && got.refuse === 413) got.refuse = 'upload-too-large';
      if (got.refuse && upload && got.refuse === 503) got.refuse = 'upload-busy';
      if ((got.refuse === 'upload-too-large' || got.refuse === 'upload-busy') && !got.gone) {
        const r = got.refuse === 'upload-busy' ? app.env.uploads.busy(upload) : app.env.uploads.tooLarge(upload);
        const out = {};
        r.headers.forEach((v, k) => { out[k] = v; });
        res.writeHead(r.status, { ...out, connection: 'close', ...(r.status === 503 ? { 'retry-after': '5' } : {}) }).end(Buffer.from(await r.arrayBuffer()));
        note({ level: 'access', host: hostHeader, method: req.method, path: '/upload/…', status: r.status }, null);
        return;
      }
      if (got.refuse) {
        if (!got.gone) plain(got.refuse, got.refuse === 413 ? `The request is larger than this address takes (${most / 1024} KB).` : 'The server is taking in as many requests as it holds just now. Try again in a moment.', got.refuse === 503 ? { 'retry-after': '5' } : {});
        note({ level: 'access', host: hostHeader, method: req.method, path: u.pathname, status: got.gone ? 'gone' : got.refuse }, unsigned);
        return;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null && k !== FRONT_SECRET && k !== FRONT_CALLER) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const hasBody = !['GET', 'HEAD'].includes(req.method) && got.body;
      const request = new Request(u.href, { method: req.method, headers, body: hasBody && !toUpload ? got.body : undefined });
      const response = await app.handle(request, { caller, ...(toMcp ? { grant } : {}), ...(toUpload ? { upload, body: hasBody ? got.body : null } : {}) });
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      if (got.over) out.connection = 'close';
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, out).end(req.method === 'HEAD' ? undefined : body);
      // An upload link is known by its address alone: it is not written to the log.
      note({ level: 'access', host: hostHeader, method: req.method, path: toUpload ? '/upload/…' : u.pathname, status: response.status }, unsigned);
    } catch (e) {
      // A fault of the server is always written, past the gate: it must be seen.
      note({ level: 'error', error: e?.stack || String(e) }, null);
      try {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        if (!res.writableEnded) res.end(JSON.stringify({ error: 'server_error' }));
      } catch { res.destroy(); }
    } finally {
      held -= mine; heldUnsigned -= mineUnsigned;
      const left = (heldBy.get(holder) || 0) - mine;
      if (left > 0) heldBy.set(holder, left); else heldBy.delete(holder);
    }
  });
  // Past this many open connections, a new one is closed as it comes.
  server.maxConnections = L.connections;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
  // After start-up, a fault of the listening socket itself (no descriptor left
  // for a new connection, say) is written down, and the server goes on.
  server.on('error', (e) => note({ level: 'error', error: `listening socket: ${e?.stack || e}` }));
  const actual = server.address().port;
  const url = (publicUrl || `http://localhost:${actual}`).replace(/\/$/, '');

  // The copies of the sites are this process's own, and start afresh.
  const cache = path.join(dataDir, 'cache', 'server');
  fs.rmSync(cache, { recursive: true, force: true });
  const local = db && bucket ? null : await localSites(dataDir, { cache });
  const sites = local ? local.sites : new Sites({ db, bucket, cache });
  const database = local ? local.db : db;
  const storage = local ? local.bucket : bucket;
  const mail = mailer || folderMailer(path.join(dataDir, 'mail'));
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
  // makePublisher builds the real one (golive.js); without it, the stand-in.
  const publisher = makePublisher
    ? await makePublisher({ sites, db: database, bucket: storage, dataDir, url, port: actual, log: safeLog })
    : new LocalPublisher(path.join(dataDir, 'published'), { baseUrl: (kind, key) => (kind === 'preview' ? `http://p-${key}.localhost:${actual}/` : `http://live-${key}.localhost:${actual}/`) });
  const auth = new Auth({ db: database, issuer: url, resource: `${url}/mcp`, sites, mailer: mail, allowOrigins: clientDocumentOrigins, fetchDocument, limits: L, log: safeLog });
  const work = createWork({ root: path.join(dataDir, 'work'), limits, log: safeLog });
  const previews = { held: 0 };
  const uploads = new Uploads({ db: database, bucket: storage, baseUrl: url, log: safeLog });
  // Uploads that ran out are removed every minute, for every site, whether
  // or not anyone asks for one: a photo sent and never used goes after its
  // 24 hours, as its page says. A sweep that fails is written, and the next
  // one tries again.
  let sweeping = false;
  const sweepTimer = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try { await uploads.sweep(); } catch (e) { safeLog({ level: 'error', error: `the sweep of uploads that ran out failed: ${e?.message || e}` }); } finally { sweeping = false; }
  }, uploadSweepMs);
  sweepTimer.unref();
  // Pauses on sites' changes, set from outside (holds.js): the tools and the inbox read them.
  const holds = siteHolds(database);
  // heldCore: the refusal, while the core roll-out's hold names the core a build records (rollout.js).
  const env = { publisher, check, fetchAllowOrigins, limits, log: safeLog, work, previews, uploads, holds, heldCore: (core) => heldCoreRefusal(database, core), ...(leads ? { leads } : {}) };
  // The Yomli inbox's runner (inbox.js): its jobs are in this database, its
  // hand-overs in this storage, and its builds run in the work process.
  const yomli = inbox ? startInbox({ sites, db: database, bucket: storage, publisher, work, holds, secret: inbox.secret, log: safeLog }) : null;
  if (yomli) env.inbox = { db: database, wake: () => { yomli.wake(); } };
  const mcp = createMcp({ sites, auth, env, serverInfo: SERVER_INFO, allowedOrigins, limits });

  const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
  const open = { 'access-control-allow-origin': '*' };

  async function handle(request, { caller = 'unknown', grant, upload, body = null } = {}) {
    const u = new URL(request.url);
    // The built sites, each on a host name of its own, where the publisher shows them here.
    const viewed = await publisher.view?.(request);
    if (viewed) return viewed;
    // The front's wake for the inbox's runner, with the internal secret only.
    if (yomli) { const woken = await yomli.door.handle(request); if (woken) return woken; }
    const p = u.pathname;
    // A photo from the client's device (uploads.js). A body came in only for a
    // link that takes one; a GET looks the link up here.
    const toUpload = UPLOAD_PATH.exec(p);
    if (toUpload) return uploads.answer(request, upload !== undefined && !['GET', 'HEAD'].includes(request.method) ? upload : await uploads.byToken(toUpload[1]), body);
    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('origin');
      const allowed = p === '/mcp' ? allowedOrigins.includes(origin) : true;
      return new Response(null, { status: allowed ? 204 : 403, headers: allowed ? { 'access-control-allow-origin': p === '/mcp' ? origin : '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-method, mcp-name', 'access-control-max-age': '600' } : {} });
    }
    if (p === '/mcp') {
      const response = await mcp(request, grant !== undefined ? { grant } : {});
      const origin = request.headers.get('origin');
      if (origin && allowedOrigins.includes(origin)) { response.headers.set('access-control-allow-origin', origin); response.headers.set('access-control-expose-headers', 'www-authenticate'); response.headers.set('vary', 'origin'); }
      return response;
    }
    if (request.method === 'GET') {
      if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') return json(auth.protectedResourceMetadata(), 200, open);
      // The issuer is the server's own address, with no path, so the first two
      // are where the standard's discovery looks. The others put the MCP
      // address's path in (RFC 8414 3.1, OpenID Connect Discovery): a client
      // that takes the MCP address for the issuer looks there first, and
      // Google's guide for the Gemini app says it uses the first address that
      // answers at all, so that one must answer. Each gives the same document,
      // with the same issuer.
      if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration' || METADATA_UNDER_MCP.has(p)) return json(auth.authorizationServerMetadata(), 200, open);
      if (p === '/authorize') return auth.authorize(request, { caller });
      if (p === '/') return new Response('Website control server. Assistants connect at /mcp.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (request.method === 'POST') {
      if (p === '/authorize/email') return auth.email(request);
      if (p === '/authorize/code') return auth.code(request);
      if (p === '/authorize/decision') return auth.decide(request);
      if (p === '/token') { const r = await auth.token(request); r.headers.set('access-control-allow-origin', '*'); return r; }
      if (p === '/register') { const r = await auth.registration(request); r.headers.set('access-control-allow-origin', '*'); return r; }
      if (p === '/revoke') return auth.revocation(request);
    }
    return json({ error: 'not_found' }, 404);
  }

  // Before the first request: a server that stopped at the wrong moment may
  // have made a site live and not written so, in the publisher's record or in
  // the site's live log. The publisher settles its record from what the host
  // serves (golive.js, recover), and the live log follows it here.
  if (publisher.recover) await bringLiveInStep({ sites, publisher, log: safeLog });

  // The core roll-out, in the same line as the tools for each site it moves.
  let rollout = null, rolloutTimer = null;
  if (rolloutOptions) {
    const { everyMs, setting, ...given } = rolloutOptions === true ? {} : rolloutOptions;
    // The scorecard where it applies: it runs where a browser is installed, and says so where none is.
    rollout = coreRollout({ sites, db: database, publisher, check: (store, n) => env.check(store, n, { work: env.work }), score: scoreBuilds, inSiteLine, log: safeLog, ...given });
    // The hosted setting: "hold" turns the switch on; "on" turns off a hold
    // that the setting turned on, and leaves any other.
    if (setting === 'hold') await rollout.hold({ why: 'the server\'s CORE_ROLLOUT setting is "hold"', by: SETTING });
    else if (setting === 'on') { const { hold } = await rollout.status(); if (hold?.on && hold.by === SETTING) await rollout.release({ by: SETTING }); }
    if (everyMs) {
      let busy = false;
      rolloutTimer = setInterval(() => {
        if (busy) return;
        busy = true;
        rollout.run().catch((e) => safeLog({ level: 'error', rollout: `a pass stopped: ${String(e?.message || e).slice(0, 500)}` })).finally(() => { busy = false; });
      }, everyMs);
      rolloutTimer.unref?.();
    }
  }

  app = {
    handle, env,
    // A line for the log: one for a request with no sign-in passes the gate.
    note: (entry, caller) => (caller ? gate.line(entry, caller) : safeLog(entry)),
    // The grant of a bearer token, if it holds; read before a body is.
    signedIn: async (header) => { const t = /^Bearer\s+(\S+)$/i.exec(String(header || ''))?.[1]; return t ? auth.verifyAccess(t) : null; },
    signInRate: perMinute(L.signinPerMinute),
    machineRate: perMinute(L.machinePerMinute),
  };
  return {
    url, port: actual, mcpUrl: `${url}/mcp`, sites, auth, holds, publisher, env, handle, db: database, bucket: storage, mailer: mail, inbox: yomli, rollout,
    close: async () => { clearInterval(sweepTimer); clearInterval(rolloutTimer); await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }); gate.close(); if (yomli) await yomli.idle().catch(() => {}); await work.close(); await publisher.close?.(); if (local) local.db.close(); },
    // Takes no new request, lets the answers under way go out, and comes back
    // when the last one has gone, or after graceMs with the rest cut off.
    finish: (graceMs) => new Promise((resolve) => {
      const idle = setInterval(() => server.closeIdleConnections?.(), 50);
      const late = setTimeout(() => server.closeAllConnections?.(), graceMs);
      server.close(() => { clearInterval(idle); clearTimeout(late); resolve(); });
    }),
  };
}

const SETTING = 'the CORE_ROLLOUT setting';

// Each site's live log against what its publisher says is live, after the
// publisher has settled its own record. A log that names another build gets
// one more entry, marked "recovered": the log only ever grows. A site whose
// publisher cannot answer just now is written in the log and left: its next
// publish settles the publisher's record, and the next start the log.
export async function bringLiveInStep({ sites, publisher, log = () => {} }) {
  const done = [];
  for (const id of await sites.ids()) {
    try {
      const live = await publisher.recover(id);
      if (live == null) continue;
      const store = await sites.open(id);
      const entry = store.live();
      const serves = entry ? entry.serves_build_of ?? entry.version : null;
      if (serves === live) continue;
      await store.setLive(live, { by: { account: 'server', assistant: { name: 'start-up check' } }, how: 'recovered' });
      log({ level: 'error', site: id, publisher: `the live site serves version ${live}, and the site's live log had ${serves ?? 'none'}: the log now says ${live}` });
      done.push(id);
    } catch (e) {
      log({ level: 'error', site: id, publisher: `at start, what is live could not be settled: ${String(e?.message || e).slice(0, 500)}` });
    }
  }
  return done;
}
