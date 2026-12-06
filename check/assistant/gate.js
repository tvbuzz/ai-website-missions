// The gate: the assistant's only way to the web during the test.
//
// The assistant runs with this gate as its HTTPS proxy. The gate opens a tunnel only to the
// site's own host names and refuses every other host, so the assistant can read the one site
// and nothing else: no search, no other site, no cached copy of the site somewhere else. Its
// model service is the one exception, and it never passes the gate: the assistant reaches it
// directly (NO_PROXY), as it would without the test. Every CONNECT is logged, opened or
// refused, so a run shows afterwards which hosts were asked for.
//
// Two kinds of site:
//   - a site served on this machine (a build, or a stripped copy): the gate answers CONNECT for
//     the site's own host name with a tunnel to a local HTTPS server that holds a certificate
//     for that name, signed by a certificate authority made for this run alone and trusted by
//     the assistant alone (NODE_EXTRA_CA_CERTS). The assistant reads https://<the site's host>/
//     as a visitor would, and absolute links in the pages, llms.txt, the sitemap and the feeds
//     lead back to the same place. No hosts file and no privileged port are needed: through a
//     proxy, the name is resolved by the gate.
//   - a live site: the gate opens tunnels to its host names through the upstream proxy this
//     machine already uses, or directly when there is none.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const hostOf = (value) => String(value || '').trim().toLowerCase().replace(/\.$/, '');

// "host:port" as a CONNECT line gives it; IPv6 in brackets.
export function splitAuthority(authority) {
  const m = /^\[([0-9a-f:.]+)\](?::(\d+))?$/i.exec(authority) || /^([a-z0-9.-]+)(?::(\d+))?$/i.exec(authority);
  if (!m) return null;
  return { host: hostOf(m[1]), port: Number(m[2] || 443) };
}

// What the gate does with one CONNECT: 'local' (the site served here), 'out' (a live site's
// host) or 'refuse'. Only port 443 is ever opened.
export function decide({ host, port }, { localHosts = [], outHosts = [] }) {
  if (port !== 443) return 'refuse';
  if (localHosts.map(hostOf).includes(host)) return 'local';
  if (outHosts.map(hostOf).includes(host)) return 'out';
  return 'refuse';
}

// A certificate authority and one server certificate for the host names, made with openssl in
// a folder of this run. Nothing is installed in the machine's trust store.
export function makeCertificates(dir, hosts) {
  fs.mkdirSync(dir, { recursive: true });
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch {
    throw new Error('openssl is needed to serve a site here under its own name; it was not found.');
  }
  const run = (args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Assistant test, this run only',
    '-keyout', 'ca.key', '-out', 'ca.crt', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${hosts[0]}`, '-keyout', 'site.key', '-out', 'site.csr']);
  fs.writeFileSync(path.join(dir, 'site.ext'), `subjectAltName=${hosts.map((h) => `DNS:${h}`).join(',')}\nextendedKeyUsage=serverAuth\n`);
  run(['x509', '-req', '-in', 'site.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-out', 'site.crt', '-extfile', 'site.ext']);
  return { ca: path.join(dir, 'ca.crt'), key: fs.readFileSync(path.join(dir, 'site.key')), cert: fs.readFileSync(path.join(dir, 'site.crt')) };
}

// An HTTPS front for a site served here over plain HTTP (check/server.js): each request goes on
// unchanged, and its path is logged, so a run lists every page the assistant read.
export async function startHttpsFront({ target, key, cert }) {
  const to = new URL(target);
  const log = [];
  const server = https.createServer({ key, cert }, (req, res) => {
    const entry = { at: new Date().toISOString(), method: req.method, path: req.url };
    log.push(entry);
    const up = http.request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: req.headers }, (r) => {
      entry.status = r.statusCode;
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', (e) => { entry.status = 502; res.writeHead(502, { 'content-type': 'text/plain' }).end(String(e.message)); });
    req.pipe(up);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { log, port: server.address().port, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}

// The upstream proxy this machine uses for the web, if any, as {host, port}.
export function upstreamProxy(env = process.env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || '';
  if (!raw) return null;
  const u = new URL(raw);
  if (u.username || u.password) throw new Error('An upstream proxy that needs a password is not supported.');
  return { host: u.hostname, port: Number(u.port || 80) };
}

// Open a tunnel to host:443, through the upstream proxy when there is one.
function openOut(host, upstream) {
  return new Promise((resolve, reject) => {
    if (!upstream) {
      const s = net.connect(443, host, () => resolve(s));
      s.once('error', reject);
      return;
    }
    const s = net.connect(upstream.port, upstream.host);
    s.once('error', reject);
    s.once('connect', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let head = Buffer.alloc(0);
    const onData = (chunk) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > 16384) { s.destroy(); reject(new Error('upstream answer too long')); } return; }
      s.off('data', onData);
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head.toString('latin1'))?.[1]);
      if (status !== 200) { s.destroy(); reject(new Error(`the upstream proxy answered ${status || 'nothing'} for ${host}`)); return; }
      const rest = head.subarray(end + 4);
      if (rest.length) s.unshift(rest);
      resolve(s);
    };
    s.on('data', onData);
  });
}

// The gate itself. `localPort` is the HTTPS front of a site served here.
export async function startGate({ localHosts = [], localPort = null, outHosts = [], upstream = upstreamProxy() } = {}) {
  const log = [];
  const sockets = new Set();
  const note = (entry) => log.push({ at: new Date().toISOString(), ...entry });
  const server = http.createServer((req, res) => {
    // A plain-HTTP proxy request is never forwarded: the site is read over HTTPS only.
    let host = '';
    try { host = hostOf(new URL(req.url).hostname); } catch { host = hostOf(req.headers.host); }
    note({ host, port: 80, decision: 'refuse', why: 'plain HTTP is not forwarded' });
    res.writeHead(403, { 'content-type': 'text/plain' }).end('Refused by the assistant test gate.\n');
  });
  server.on('connect', async (req, client, head) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => {});
    const where = splitAuthority(req.url || '');
    const decision = where ? decide(where, { localHosts, outHosts }) : 'refuse';
    const entry = { host: where?.host || String(req.url), port: where?.port ?? null, decision };
    note(entry);
    if (decision === 'refuse') { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    try {
      const out = decision === 'local'
        ? await new Promise((ok, no) => { const s = net.connect(localPort, '127.0.0.1', () => ok(s)); s.once('error', no); })
        : await openOut(where.host, upstream);
      sockets.add(out);
      out.on('close', () => sockets.delete(out));
      out.on('error', () => client.destroy());
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) out.write(head);
      out.pipe(client);
      client.pipe(out);
    } catch (e) {
      entry.decision = 'failed';
      entry.why = String(e.message);
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    close: () => new Promise((ok) => { for (const s of sockets) s.destroy(); server.close(ok); }),
  };
}

// The CA bundle the assistant trusts: the machine's own extra bundle (an intercepting proxy's
// authority, where there is one) plus this run's authority for a site served here.
export function trustBundle(dir, { runCa = null, env = process.env } = {}) {
  const parts = [];
  for (const f of new Set([env.NODE_EXTRA_CA_CERTS, env.SSL_CERT_FILE])) {
    if (f && fs.existsSync(f)) parts.push(fs.readFileSync(f, 'utf8'));
  }
  if (runCa) parts.push(fs.readFileSync(runCa, 'utf8'));
  if (!parts.length) return null;
  const file = path.join(dir, 'trust.pem');
  fs.writeFileSync(file, parts.join('\n'));
  return file;
}

// The hosts the assistant reaches directly, past the gate: its model service only.
export function modelHosts(env = process.env) {
  const hosts = new Set(['api.anthropic.com']);
  if (env.ANTHROPIC_BASE_URL) { try { hosts.add(hostOf(new URL(env.ANTHROPIC_BASE_URL).hostname)); } catch { /* not an address */ } }
  return [...hosts];
}
