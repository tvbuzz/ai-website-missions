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

export async function startServer({ dataDir, port = 0, host = '127.0.0.1', check = runCheck, fetchAllowOrigins = [], clientDocumentOrigins = [], allowedOrigins = ASSISTANT_ORIGINS, limits = {}, log, fetchDocument } = {}) {
  if (!dataDir) throw new Error('startServer needs dataDir');
  fs.mkdirSync(dataDir, { recursive: true });
  let app = null;
  // Nothing a request does may leave an error with no listener or a promise
  // with no handler behind: either one ends the whole process, and with it
  // every client's site. So the answer listens for its own errors, the log
  // never throws (see safeLog below), and the last resort here cannot throw.
  const note = (entry) => app?.env.log(entry);
  const server = http.createServer(async (req, res) => {
    res.on('error', () => {});
    if (!app) { res.writeHead(503).end(); return; }
    try {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 2 * 1024 * 1024) { res.writeHead(413).end(); return; } chunks.push(c); }
      const hostHeader = String(req.headers.host || 'localhost').toLowerCase();
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const request = new Request(`http://${hostHeader}${req.url}`, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
      const response = await app.handle(request);
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, out).end(req.method === 'HEAD' ? undefined : body);
      note({ level: 'access', host: hostHeader, method: req.method, path: req.url.split('?')[0], status: response.status });
    } catch (e) {
      note({ level: 'error', error: e?.stack || String(e) });
      try {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        if (!res.writableEnded) res.end(JSON.stringify({ error: 'server_error' }));
      } catch { res.destroy(); }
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
  const auth = new Auth({ dir: path.join(dataDir, 'auth'), issuer: url, resource: `${url}/mcp`, sites, allowOrigins: clientDocumentOrigins, fetchDocument });
  const logFile = path.join(dataDir, 'server.log');
  const writeLog = log || ((entry) => fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`));
  // A log that cannot be written (a full disk, a folder that is gone) costs the
  // line, never the answer and never the server.
  const safeLog = (entry) => { try { writeLog(entry); } catch { /* go on without the line */ } };
  // Stops the start if a limit was given a figure it cannot have.
  const work = createWork({ root: path.join(dataDir, 'work'), limits, log: safeLog });
  const env = { publisher, check, fetchAllowOrigins, limits, log: safeLog, work };
  const mcp = createMcp({ sites, auth, env, serverInfo: SERVER_INFO, allowedOrigins, limits });

  const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
  const open = { 'access-control-allow-origin': '*' };

  async function handle(request) {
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
      if (p === '/authorize') return auth.authorize(request);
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

  app = { handle, env };
  return {
    url, port: actual, mcpUrl: `${url}/mcp`, sites, auth, publisher, env, handle,
    close: async () => { await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }); await work.close(); },
    // Takes no new request, lets the answers under way go out, and comes back
    // when the last one has gone, or after graceMs with the rest cut off.
    finish: (graceMs) => new Promise((resolve) => {
      const idle = setInterval(() => server.closeIdleConnections?.(), 50);
      const late = setTimeout(() => server.closeAllConnections?.(), graceMs);
      server.close(() => { clearInterval(idle); clearTimeout(late); resolve(); });
    }),
  };
}
