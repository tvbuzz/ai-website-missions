// A small local server that behaves like the intended host: static files with
// the trailing-slash rule, the 404 page, the _headers and _redirects files,
// compressed responses, and the Worker in front of the one form path.
// For local use by the check and by `npm run serve`. It is not a deploy.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
};
const TEXT = /^(text\/|application\/(json|xml)|image\/svg)/;
const toRegex = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);

function parseHeaders(text) {
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ match: toRegex(line.trim()), headers: [] });
    else if (rules.length) { const i = line.indexOf(':'); rules.at(-1).headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
  }
  return rules;
}
const parseRedirects = (text) => text.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2 && !p[0].startsWith('#'))
  .map(([from, to, status]) => ({ match: toRegex(from), to, status: Number(status) || 301 }));

export async function startServer({ dir, port = 0, withLeadStore = true } = {}) {
  const pub = path.join(path.resolve(dir), 'public');
  if (!fs.existsSync(path.join(pub, 'index.html'))) throw new Error(`No built site in ${dir}. Build it first.`);
  const readIf = (f) => (fs.existsSync(path.join(pub, f)) ? fs.readFileSync(path.join(pub, f), 'utf8') : '');
  const headerRules = parseHeaders(readIf('_headers'));
  const redirects = parseRedirects(readIf('_redirects'));
  const compressed = new Map();
  const leads = [];
  const storeToken = crypto.randomUUID(); // stands in for the secret a real host would hold; made fresh each run
  // A plain setting that changes what a visitor's browser is given: the cookie that
  // recognises a returning visitor, which is off unless the site asked for it. It is read
  // from the sketch of the deploy settings that the build wrote, as a host would be given it,
  // so that a site served here behaves as its own settings say.
  let asked = {};
  try { asked = JSON.parse(fs.readFileSync(path.join(path.resolve(dir), 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars || {}; } catch { /* no sketch, or not one we wrote: nothing is asked for */ }
  // The same for reading campaign tags from the address of the page a plain form was sent
  // from: off unless the site's settings say that it serves only places with no consent rule.
  // And the form's path is handed on, where the site names another than the script's own default,
  // and the site's way with campaign tags, as written: the function itself says which word drops the tags that a post carries.
  const plainSettings = {
    ...(asked.VISITOR_COOKIE === 'on' ? { VISITOR_COOKIE: 'on' } : {}),
    ...(typeof asked.LEAD_PATH === 'string' && asked.LEAD_PATH ? { LEAD_PATH: asked.LEAD_PATH } : {}),
    ...(asked.CAMPAIGN_FROM_ADDRESS === 'on' ? { CAMPAIGN_FROM_ADDRESS: 'on' } : {}),
    ...(typeof asked.CAMPAIGN_TAGS === 'string' ? { CAMPAIGN_TAGS: asked.CAMPAIGN_TAGS } : {}),
  };

  const assets = {
    async fetch(request) {
      const url = new URL(request.url);
      let p; try { p = decodeURIComponent(url.pathname); } catch { p = '/\u0000'; }
      for (const r of redirects) { const m = r.match.exec(p); if (m) return new Response(null, { status: r.status, headers: { location: r.to.replace(':splat', m[1] || '') } }); }
      const send = (file, status = 200) => {
        const headers = new Headers({ 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'public, max-age=0, must-revalidate' });
        for (const rule of headerRules) if (rule.match.test(p)) for (const [k, v] of rule.headers) headers.set(k, v);
        return new Response(fs.readFileSync(file), { status, headers });
      };
      const safe = path.normalize(p).replace(/^(\.\.[/\\])+/, '');
      const target = path.join(pub, safe);
      const notFound = () => send(path.join(pub, '404.html'), 404);
      if (!target.startsWith(pub) || p.includes('\u0000') || path.basename(p).startsWith('_')) return notFound();
      if (p.endsWith('/')) { const f = path.join(target, 'index.html'); return fs.existsSync(f) ? send(f) : notFound(); }
      if (fs.existsSync(target) && fs.statSync(target).isFile()) return send(target);
      if (fs.existsSync(path.join(target, 'index.html'))) return new Response(null, { status: 308, headers: { location: `${p}/${url.search}` } });
      return notFound();
    },
  };

  const workerFile = path.join(path.resolve(dir), 'worker', 'index.js');
  const worker = fs.existsSync(workerFile) ? (await import(`${pathToFileURL(workerFile).href}?v=${fs.statSync(workerFile).mtimeMs}`)).default : { fetch: (req, env) => env.ASSETS.fetch(req) };

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const origin = server.listening ? `http://127.0.0.1:${server.address().port}` : `http://${req.headers.host}`;
      if (withLeadStore && req.url === '/__lead-store' && req.method === 'POST') {
        const ok = req.headers.authorization === `Bearer ${storeToken}`;
        if (ok) leads.push(JSON.parse(body.toString('utf8')));
        res.writeHead(ok ? 201 : 401).end();
        return;
      }
      const request = new Request(origin + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
      const env = { ASSETS: assets, ...plainSettings, ...(withLeadStore ? { LEAD_STORE_URL: `${origin}/__lead-store`, LEAD_STORE_TOKEN: storeToken } : {}) };
      const response = await worker.fetch(request, env);
      let out = Buffer.from(await response.arrayBuffer());
      const headers = Object.fromEntries(response.headers);
      const type = headers['content-type'] || '';
      const accepts = String(req.headers['accept-encoding'] || '');
      if (TEXT.test(type) && out.length > 256 && /\b(br|gzip)\b/.test(accepts)) {
        const enc = /\bbr\b/.test(accepts) ? 'br' : 'gzip';
        const key = `${enc}:${crypto.createHash('sha1').update(out).digest('hex')}`;
        if (!compressed.has(key)) compressed.set(key, enc === 'br' ? zlib.brotliCompressSync(out, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.gzipSync(out, { level: 6 }));
        out = compressed.get(key);
        headers['content-encoding'] = enc;
        headers.vary = 'accept-encoding';
      }
      headers['content-length'] = String(out.length);
      res.writeHead(response.status, headers).end(req.method === 'HEAD' ? undefined : out);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e?.stack || e));
    }
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, leads, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}
