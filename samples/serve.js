// A round of sample first screens on this machine: its folder's static files, and the sample
// store on the database stand-in, in one small server, as the Worker would answer them. For a
// look and for the tests. It is not a deploy, and the store it runs forgets everything when it stops.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createSampleStore } from './src/app.js';
import { d1Standin } from '../lead-store/test/d1-standin.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
};
const glob = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
function readHeaders(text) {
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ match: glob(line.trim()), headers: [] });
    else if (rules.length) { const i = line.indexOf(':'); rules.at(-1).headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
  }
  return rules;
}

// Every migration, in order, as Cloudflare applies them.
const migrations = new URL('./migrations/', import.meta.url);
const schema = () => fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(new URL(f, migrations), 'utf8')).join('\n');

// Serve a round's folder. `clock` moves the store's time, for a test of the silence rules.
export async function serveSamples({ dir, port = 0, clock = Date.now, log = () => {} } = {}) {
  const pub = path.join(path.resolve(dir), 'public');
  const definition = JSON.parse(fs.readFileSync(path.join(path.resolve(dir), 'round.json'), 'utf8'));
  const rules = readHeaders(fs.existsSync(path.join(pub, '_headers')) ? fs.readFileSync(path.join(pub, '_headers'), 'utf8') : '');
  const db = d1Standin();
  await db.exec(schema());
  // An admin token made for this run alone, never written down: it opens this one round.
  const admin = randomBytes(24).toString('base64url');
  const env = { DB: db, ADMIN_TOKEN_SHA256: createHash('sha256').update(admin).digest('hex') };
  const store = createSampleStore({ clock, log });

  const asset = (pathname) => {
    let p; try { p = decodeURIComponent(pathname); } catch { return null; }
    if (p.includes('\0') || path.posix.basename(p).startsWith('_')) return null;
    const file = path.join(pub, path.normalize(p.endsWith('/') ? `${p}index.html` : p));
    if (!file.startsWith(pub + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' };
    for (const r of rules) if (r.match.test(p)) for (const [k, v] of r.headers) headers[k.toLowerCase()] = v;
    return { status: 200, headers, body: fs.readFileSync(file) };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://samples.local');
      if (url.pathname.startsWith('/api/samples/') || url.pathname.startsWith('/v1/samples/')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const answer = await store.fetch(new Request(`http://samples.local${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), env);
        res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
        return;
      }
      const found = ['GET', 'HEAD'].includes(req.method) ? asset(url.pathname) : null;
      if (!found) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found'); return; }
      res.writeHead(found.status, found.headers).end(req.method === 'HEAD' ? undefined : found.body);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(String(e?.message || e));
    }
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;

  // The round is opened as our tooling would open it: with the admin token, from round.json.
  const opened = await store.fetch(new Request(`${base}/v1/samples/rounds`, { method: 'POST', headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' }, body: JSON.stringify(definition) }), env);
  const made = await opened.json();
  if (opened.status !== 201) { server.close(); throw new Error(`The round would not open: ${made.message}`); }
  const links = Object.fromEntries(Object.entries(made.links).map(([id, token]) => [id, `${base}/#t=${token}`]));
  return {
    url: base, definition, round: made.round, links, tokens: made.links, manage: made.manage, env, store,
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }),
  };
}
