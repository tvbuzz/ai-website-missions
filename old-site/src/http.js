// One request at a time, to one site, politely. This is the only file of the tool that opens a
// connection.
//
// - https through HTTPS_PROXY when it is set (a CONNECT tunnel, as curl makes one), and straight
//   out otherwise; plain http only to this machine, where the tests serve their invented site;
// - no redirect is followed here: the caller sees each answer, and decides;
// - a page is read up to a size cap; anything that is not a page (a PDF, a picture) is not read
//   at all: its status, type and length are kept and the connection is closed;
// - every request names this tool in its user agent, and nothing about who runs it.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export const USER_AGENT = 'OldSiteReader/0.1 (reads a site once to plan its move to a new one; one request at a time)';
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 30000;

const isLocal = (host) => host === 'localhost' || host === '[::1]' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);

// The host is reached through the proxy unless NO_PROXY names it (a name, a ".domain", "*").
function proxyFor(host) {
  const p = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!p || isLocal(host)) return null;
  const no = String(process.env.NO_PROXY || process.env.no_proxy || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const h = host.toLowerCase();
  if (no.some((n) => n === '*' || h === n || (n.startsWith('.') && h.endsWith(n)) || (n.startsWith('*.') && h.endsWith(n.slice(1))))) return null;
  try { return new URL(p); } catch { return null; }
}

// An agent that reaches the host through a CONNECT tunnel, then speaks TLS to the host itself.
class TunnelAgent extends https.Agent {
  constructor(proxy) { super({ keepAlive: false, maxSockets: 1 }); this.proxy = proxy; }
  createConnection(opts, cb) {
    const target = `${opts.host}:${opts.port || 443}`;
    const req = http.request({ host: this.proxy.hostname, port: this.proxy.port || 80, method: 'CONNECT', path: target, headers: { host: target }, timeout: TIMEOUT_MS });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); cb(new Error(`the proxy refused ${opts.host}: ${res.statusCode}`)); return; }
      const secure = tls.connect({ socket, servername: opts.servername || opts.host, ALPNProtocols: ['http/1.1'] });
      secure.once('error', cb);
      secure.once('secureConnect', () => { secure.removeListener('error', cb); cb(null, secure); });
    });
    req.once('timeout', () => req.destroy(new Error(`the proxy did not answer for ${opts.host}`)));
    req.once('error', cb);
    req.end();
  }
}
const agents = new Map();
const agentFor = (proxy) => { const k = proxy.href; if (!agents.has(k)) agents.set(k, new TunnelAgent(proxy)); return agents.get(k); };

// One GET. Answers { status, headers, type, length, body (a string, for a page), location, ms }
// or { error } when nothing came back.
export function get(url, { readBody = (type) => /^(text\/html|application\/xhtml\+xml|text\/plain|application\/xml|text\/xml|application\/rss\+xml|application\/atom\+xml)/.test(type), accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5' } = {}) {
  let u;
  try { u = new URL(url); } catch { return Promise.resolve({ error: 'not an address' }); }
  if (u.protocol === 'http:' && !isLocal(u.hostname)) return Promise.resolve({ error: 'plain http is read on this machine only' });
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return Promise.resolve({ error: 'not a web address' });
  if (u.username || u.password) return Promise.resolve({ error: 'an address with a sign-in in it is not read' });
  const lib = u.protocol === 'https:' ? https : http;
  const proxy = u.protocol === 'https:' ? proxyFor(u.hostname) : null;
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve({ ...v, ms: Date.now() - started }); } };
    const req = lib.request(u, {
      method: 'GET',
      agent: proxy ? agentFor(proxy) : undefined,
      headers: { 'user-agent': USER_AGENT, accept, 'accept-encoding': 'identity', connection: 'close' },
      timeout: TIMEOUT_MS,
    }, (res) => {
      const type = String(res.headers['content-type'] || '').toLowerCase();
      const out = { status: res.statusCode, headers: res.headers, type, length: Number(res.headers['content-length']) || null, location: res.headers.location || null };
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); res.on('end', () => finish(out)); res.on('error', () => finish(out)); return; }
      if (!readBody(type)) { res.destroy(); finish(out); return; }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_PAGE_BYTES) { res.destroy(); finish({ ...out, body: Buffer.concat(chunks).toString('utf8'), cut: true }); return; } chunks.push(c); });
      res.on('end', () => finish({ ...out, body: Buffer.concat(chunks).toString(/charset=(iso-8859-1|latin1|windows-1252)/.test(type) ? 'latin1' : 'utf8'), length: out.length ?? size }));
      res.on('error', (e) => finish({ ...out, error: e.message }));
    });
    req.on('timeout', () => req.destroy(new Error('no answer within 30 seconds')));
    req.on('error', (e) => finish({ error: e.message }));
    req.end();
  });
}

export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
