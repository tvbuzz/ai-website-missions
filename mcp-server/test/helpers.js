// Shared by the tests: a server with two tenants on this machine, a way to
// speak MCP to it, a photo to swap in, and a way to fetch a built page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SAMPLE = path.resolve(here, '..', '..', 'sites', 'sample');
export const MODERN = '2026-07-28';
export const META = { version: 'io.modelcontextprotocol/protocolVersion', capabilities: 'io.modelcontextprotocol/clientCapabilities', client: 'io.modelcontextprotocol/clientInfo', server: 'io.modelcontextprotocol/serverInfo' };

export const tmp = (prefix = 'mcp-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
export const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// A server with two tenants, each a copy of the sample site that is live as
// version 1: site "north" of account "acct-north" and "south" of "acct-south".
// Each account's sign-in codes go to <site>@example.test, and the mail stays
// in `mailer` (mail.js), where a test reads the code.
export async function world({ check = buildOnlyCheck, live = true, mailer = memoryMailer(), ...options } = {}) {
  const dataDir = tmp();
  const server = await startServer({ dataDir, check, mailer, ...options });
  const stores = {};
  for (const [id, account] of [['north', 'acct-north'], ['south', 'acct-south']]) {
    stores[id] = await seedSite(server, { id, account, accountName: `Larkfield ${id}`, email: `${id}@example.test`, from: SAMPLE, name: `Larkfield ${id}`, timezone: 'Europe/London' });
    if (live) await goLive({ store: stores[id], publisher: server.publisher, check });
  }
  const token = async (site, scopes, name = 'Test assistant') => (await server.auth.issueDirect({ account: `acct-${site}`, site, ...(scopes ? { scopes } : {}), clientName: name })).access_token;
  return {
    server, stores, dataDir, token, mailer,
    north: await token('north'), south: await token('south'),
    close: async () => { await server.close(); rm(dataDir); },
  };
}

let nextId = 0;
// One request in the current protocol, with every header and field it asks for.
export async function mcp(server, token, method, params = {}, { version = MODERN, headers = {}, meta = {}, omitMeta = false } = {}) {
  const body = { jsonrpc: '2.0', id: ++nextId, method, params: omitMeta ? params : { ...params, _meta: { [META.version]: version, [META.capabilities]: {}, [META.client]: { name: 'tests', version: '1.0.0' }, ...meta } } };
  const all = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': version, 'mcp-method': method, ...(method === 'tools/call' && typeof params.name === 'string' ? { 'mcp-name': params.name } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
  for (const [k, v] of Object.entries(all)) if (v == null) delete all[k];
  const res = await fetch(server.mcpUrl, { method: 'POST', headers: all, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* an empty answer */ }
  return { status: res.status, headers: res.headers, json, text };
}

// One tool call. `data` is the structured result; `said` the text an assistant reads.
export async function tool(server, token, name, args = {}) {
  const r = await mcp(server, token, 'tools/call', { name, arguments: args });
  const result = r.json?.result;
  return { status: r.status, headers: r.headers, error: r.json?.error || null, isError: result?.isError === true, data: result?.structuredContent ?? null, said: result?.content?.[0]?.text ?? '', raw: r.text };
}

// A request to this machine under any host name. Node's own lookup does not
// know p-<key>.localhost; a browser does. So connect to the loopback address
// and say the name in the Host header.
export function localGet(address, { method = 'GET' } = {}) {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, method, headers: { host: url.host } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const bytes = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString('utf8') }); });
    });
    req.on('error', reject);
    req.end();
  });
}

// A real PNG of one colour, made here so that no picture has to be stored.
export function makePng(width = 640, height = 400, [r, g, b] = [40, 110, 90]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// A small web host on this machine that serves what it is given:
// { '/van.png': { type, body } | { redirect } | { status } }.
export async function webHost(routes) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const r = routes[req.url.split('?')[0]];
    if (!r) { res.writeHead(404).end('not found'); return; }
    if (r.redirect) { res.writeHead(302, { location: r.redirect }).end(); return; }
    res.writeHead(r.status || 200, { 'content-type': r.type || 'application/octet-stream', ...(r.headers || {}) }).end(r.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, hits, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }) };
}

// A host on this machine that answers at once and then sends one byte now and
// then, for as long as it is let: never silent, never finished.
//   /gone  answers 404 that way, /hop forwards to /slow that way, anything else 200.
// open() says how many of its connections are still open.
export async function drippingHost({ everyMs = 40, type = 'application/json' } = {}) {
  const dripping = new Set();
  const server = http.createServer((req, res) => {
    const route = req.url.split('?')[0];
    if (route === '/hop') res.writeHead(302, { location: '/slow', 'content-type': type });
    else res.writeHead(route === '/gone' ? 404 : 200, { 'content-type': type });
    const timer = setInterval(() => res.write(' '), everyMs);
    dripping.add(timer);
    res.on('close', () => { clearInterval(timer); dripping.delete(timer); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    open: () => dripping.size,
    close: () => new Promise((resolve) => { for (const t of dripping) clearInterval(t); server.closeAllConnections?.(); server.close(resolve); }),
  };
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const pkce = () => { const verifier = crypto.randomBytes(40).toString('base64url'); return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }; };

// Reads a built page of a version straight from the stand-in publisher's folder.
export function builtPage(w, site, version, pagePath) {
  const file = path.join(w.dataDir, 'published', site, 'builds', String(version), 'public', pagePath.replace(/^\//, ''), pagePath.endsWith('/') ? 'index.html' : '');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}
export function liveFile(w, site, rel) {
  const file = path.join(w.dataDir, 'published', site, 'live', 'public', rel);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

// The processes a process has started that still run, by their ids. A process
// that has ended and only waits to be collected does not count.
export function childrenOf(pid) {
  if (fs.existsSync('/proc/self/stat')) {
    const out = [];
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      let stat;
      try { stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8'); } catch { continue; }
      const [state, parent] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(parent) === pid && state !== 'Z') out.push(Number(name));
    }
    return out;
  }
  try { return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number); } catch { return []; }
}
// Every process below a process, however deep, each with its command line and
// the mark it carries for the kernel (oom_score_adj: the higher, the sooner it
// is ended when memory runs short). Null where the system has no such mark.
export function marksBelow(pid) {
  if (!fs.existsSync('/proc/self/oom_score_adj')) return null;
  const all = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      all.push({ pid: Number(name), parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), command: fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(), mark: Number(fs.readFileSync(`/proc/${name}/oom_score_adj`, 'utf8')) });
    } catch { /* it ended while it was read */ }
  }
  const below = (parent) => all.filter((p) => p.parent === parent).flatMap((p) => [p, ...below(p.pid)]);
  return below(pid);
}
export const running = (pid) => {
  if (fs.existsSync('/proc/self/stat')) { try { const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z'; } catch { return false; } }
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// Every file under a folder with its size, as lines, to see whether anything was added or changed.
export function filesUnder(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => { const file = path.join(f.parentPath ?? f.path, f.name); return `${path.relative(dir, file)} ${fs.statSync(file).size}`; }).sort();
}
