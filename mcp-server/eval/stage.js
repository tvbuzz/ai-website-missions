// The two forms the measured runs can be set on (harness.js --form):
//
//   local    one server process on this machine, as `bin/serve.js` starts it:
//            its database file, its storage folder, the local publisher, and
//            the generator's full check in a child process. A token is handed
//            out directly, as the studio would on one machine.
//   hosted   the hosted form of the read-me, every part of it on this machine:
//            the front (front/front.js) as the only door from outside, holding
//            stand-ins of the database (D1) and the file storage (R2); the
//            server behind it, which reaches both only through the front's
//            inner doors; the check service, which runs the generator's full
//            check, browser and all; the go-live module, publishing to a
//            stand-in of Cloudflare's interface (publisher/test); and mail,
//            sent through the same code as a hosted server's, to a stand-in
//            that keeps it. A helper's token comes from a real sign-in through
//            the front: the assistant registers, the client types the address,
//            the code arrives by mail and is typed back, the client allows the
//            one site, and the code is traded for a token with PKCE.
//
// Nothing here reaches outside this machine. The go-live module's calls go
// through a fetch that refuses any address but 127.0.0.1 (publisher/test).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { startServer } from '../src/server.js';
import { runCheck } from '../src/build.js';
import { hostedOptions } from '../src/hosted.js';
import { checkService } from '../src/checker.js';
import { localDatabase } from '../src/db.js';
import { folderBucket } from '../src/bucket.js';
import { handleFront } from '../../front/front.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';

const secret = () => crypto.randomBytes(24).toString('base64url');
const listen = (server, port = 0) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
const closeHttp = (server) => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });

export async function localStage({ dataDir, port, fetchAllowOrigins }) {
  const server = await startServer({ dataDir, port, check: runCheck, fetchAllowOrigins });
  return {
    form: 'local', server, check: runCheck, mcpUrl: server.mcpUrl, port: server.port,
    email: () => null,
    signIn: async (site, clientName) => {
      const { access_token, grant } = await server.auth.issueDirect({ account: `acct-${site}`, site, clientName, seconds: 6 * 3600 });
      return { access_token, grant: grant.id };
    },
    liveFolder: (id) => server.publisher.folderForLive(id),
    close: () => server.close(),
  };
}

// A Node server that hands each request to a fetch-style handler, as the
// platform would hand it to a Worker. The caller's address is the platform's
// header, as Cloudflare sets it.
async function serve(handler, port = 0) {
  const server = http.createServer(async (req, res) => {
    try {
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const headers = new Headers(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
      // As the platform would say it: each loopback address of this machine
      // stands for one caller's public address (127.0.0.1, the helpers' own
      // calls, for 198.51.100.7; 127.0.0.n, a client's browser, for 198.51.100.n).
      const n = /^(?:::ffff:)?127\.0\.0\.(\d+)$/.exec(req.socket.remoteAddress)?.[1];
      headers.set('cf-connecting-ip', n && n !== '1' ? `198.51.100.${n}` : '198.51.100.7');
      const response = await handler(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: hasBody ? req : undefined, duplex: 'half' }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) { if (!res.headersSent) res.writeHead(500); res.end(String(e?.message || e)); }
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${server.address().port}`, port: server.address().port, close: () => closeHttp(server) };
}

export async function hostedStage({ dir, dataDir, port = 0, fetchAllowOrigins = [] }) {
  fs.mkdirSync(dir, { recursive: true });
  const key = madeUpKey();
  const account = crypto.randomBytes(16).toString('hex');
  const fake = await startFakeCloudflare({ apiToken: key, accountId: account });
  const env = {
    FRONT_SECRET: secret(), INTERNAL_SECRET: secret(), CHECK_SECRET: secret(),
    DB: await localDatabase(path.join(dir, 'd1.db')), FILES: folderBucket(path.join(dir, 'r2')),
  };
  // The check service runs the generator's full check, as it would in its container.
  const checker = checkService({ dir: path.join(dir, 'check-service'), secret: env.CHECK_SECRET });
  let serverUrl = null;
  const front = await serve((request) => handleFront(request, env, {
    toServer: (r) => { const u = new URL(r.url); return fetch(new URL(u.pathname + u.search, serverUrl), { method: r.method, headers: r.headers, body: r.body, redirect: 'manual', duplex: 'half' }); },
    toChecker: (r) => checker(r),
  }), port);

  // Mail goes out through the hosted server's own mailer (an HTTPS request to
  // a mail service), and lands here instead.
  const MAIL = 'https://mail.example.test/v1/send';
  const mail = [];
  const fetchFromServer = async (input, init = {}) => {
    if (String(input) === MAIL) { mail.push({ ...JSON.parse(init.body), at: new Date().toISOString() }); return new Response('{"id":"queued"}', { status: 200 }); }
    return fetch(input, init);
  };
  const options = await hostedOptions({
    PUBLIC_URL: front.url, FRONT_SECRET: env.FRONT_SECRET, INTERNAL_URL: front.url, INTERNAL_SECRET: env.INTERNAL_SECRET,
    CLOUDFLARE_ACCOUNT_ID: account, WORKERS_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key,
    MAIL_URL: MAIL, MAIL_KEY: 'made-up-mail-key', MAIL_FROM: 'sign-in@site-control.example',
  }, { fetch: fetchFromServer, apiBase: fake.apiBase, publisherFetch: localOnlyFetch, sleep: noWait });
  const server = await startServer({ dataDir, ...options, host: '127.0.0.1', fetchAllowOrigins });
  serverUrl = `http://127.0.0.1:${server.port}`;
  const codeFor = (to) => { const m = [...mail].reverse().find((x) => x.to === to); return m ? /(\d{4}) (\d{4})/.exec(m.text)?.slice(1).join('') ?? null : null; };

  // A client's sign-in, from the assistant's registration to its token, all
  // through the front, as an assistant and a person in a browser would go.
  // Each sign-in comes from an address of its own, as each client's browser
  // would: the sign-in pages count their requests by address.
  let browsers = 1;
  async function signIn(site, clientName) {
    const email = `${site}@example.test`;
    const from = `127.0.0.${(browsers = browsers >= 250 ? 2 : browsers + 1)}`;
    const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
      const u = new URL(url);
      const data = body == null ? null : Buffer.from(String(body));
      const req = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname + u.search, method, localAddress: from, headers: { ...headers, ...(data ? { 'content-length': data.length } : {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, headers: new Headers(Object.entries(res.headers).filter(([, v]) => typeof v === 'string')), text: async () => text, json: async () => JSON.parse(text) }); });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
    const form = (url, fields) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) });
    const field = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
    const callback = 'https://claude.ai/api/mcp/auth_callback';
    const reg = await fetch(`${front.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: clientName, redirect_uris: [callback], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) });
    const client = await reg.json();
    if (!client.client_id) throw new Error(`Registration was refused: ${JSON.stringify(client)}`);
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const u = new URL(`${front.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, state: crypto.randomBytes(8).toString('hex'), code_challenge: challenge, code_challenge_method: 'S256', resource: `${front.url}/mcp`, scope: 'site:read site:write site:publish' })) u.searchParams.set(k, v);
    const request = field(await (await fetch(u)).text(), 'request');
    if (!request) throw new Error('The sign-in page did not open');
    const sent = mail.length;
    await form(`${front.url}/authorize/email`, { request, email });
    for (let i = 0; i < 100 && mail.length === sent; i++) await new Promise((r) => setTimeout(r, 20));
    const code = codeFor(email);
    if (!code) throw new Error(`No code was mailed to ${email}`);
    const consent = await (await form(`${front.url}/authorize/code`, { request, code })).text();
    const ticket = field(consent, 'ticket');
    if (!ticket) throw new Error(`The code was not taken: ${consent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
    const body = new URLSearchParams({ request, ticket, site, decision: 'allow' });
    for (const s of ['site:write', 'site:publish']) body.append('scope', s);
    const back = await form(`${front.url}/authorize/decision`, body);
    const to = new URL(back.headers.get('location'));
    const tokens = await (await form(`${front.url}/token`, { grant_type: 'authorization_code', code: to.searchParams.get('code'), client_id: client.client_id, redirect_uri: callback, code_verifier: verifier, resource: `${front.url}/mcp` })).json();
    if (!tokens.access_token) throw new Error(`No token: ${JSON.stringify(tokens)}`);
    // Which grant the sign-in made, read as the studio would read it.
    const grant = (await env.DB.prepare('SELECT id FROM grants WHERE client_id = ?').bind(client.client_id).first())?.id;
    return { access_token: tokens.access_token, refresh_token: tokens.refresh_token, client_id: client.client_id, token_url: `${front.url}/token`, resource: `${front.url}/mcp`, grant };
  }

  // Where a person's browser would open the sites. A request whose Host is a
  // site's own workers.dev name (the live one, or a version's preview) is
  // answered by the stand-in of Cloudflare, as the edge would answer it; so
  // are live-<site>.localhost and p-<site>-<version>.localhost, short names
  // for the same, with a redirect turned back into the local name.
  // /_stage/export?site=&version= writes a kept build (the live one without
  // version) into a folder of the stage's and names it, and /_stage/hosting
  // shows a site's record: what verify.js reads. They need the stage's own
  // key, which only run.json holds; they are the stage's, not the server's.
  let exports = 0;
  const stageKey = crypto.randomBytes(16).toString('hex');
  const workersDev = `.${fake.subdomain}.workers.dev`;
  const visitors = http.createServer(async (req, res) => {
    try {
      const host = String(req.headers.host || '').split(':')[0].toLowerCase();
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname.startsWith('/_stage/') && u.searchParams.get('key') !== stageKey) { res.writeHead(404).end('nothing here'); return; }
      if (host.endsWith(workersDev)) {
        const answer = await fake.siteFetch(`https://${host}${req.url}`, { method: req.method, headers: { accept: req.headers.accept || '*/*' }, redirect: 'manual' });
        res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
        return;
      }
      if (host === '127.0.0.1' && u.pathname === '/_stage/export') {
        const site = u.searchParams.get('site'); const v = u.searchParams.get('version');
        const to = path.join(dir, 'exports', String(++exports), site);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        const out = await server.publisher.exportVersion(site, v == null ? null : Number(v), to);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ dir: out }));
        return;
      }
      if (host === '127.0.0.1' && u.pathname === '/_stage/hosting') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await server.publisher.hostingOf(u.searchParams.get('site'))));
        return;
      }
      let m; let base = null;
      if ((m = /^live-([a-z0-9-]+)\.localhost$/.exec(host))) base = await server.publisher.liveUrl(m[1]);
      else if ((m = /^p-([a-z0-9-]+)-(\d+)\.localhost$/.exec(host))) base = (await server.publisher.hostingOf(m[1])).versions[m[2]]?.url ?? null;
      if (!base) { res.writeHead(404).end('nothing here'); return; }
      const answer = await fake.siteFetch(new URL(req.url.slice(1), base), { method: req.method, headers: { accept: req.headers.accept || '*/*' }, redirect: 'manual' });
      const headers = Object.fromEntries(answer.headers);
      if (headers.location) headers.location = headers.location.replace(new URL(base).origin, `http://${req.headers.host}`);
      res.writeHead(answer.status, headers).end(Buffer.from(await answer.arrayBuffer()));
    } catch (e) { if (!res.headersSent) res.writeHead(500); res.end(String(e?.message || e)); }
  });
  await listen(visitors);
  const visitorPort = visitors.address().port;

  return {
    form: 'hosted', server, check: options.check, mcpUrl: `${front.url}/mcp`, port: front.port, visitorPort, stageKey,
    db: path.join(dir, 'd1.db'), bucket: path.join(dir, 'r2'), mail, fake,
    email: (site) => `${site}@example.test`,
    signIn,
    liveFolder: async (id) => {
      const to = path.join(dir, 'exports', String(++exports), id);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      return server.publisher.exportLive(id, to);
    },
    close: async () => { await server.close(); await front.close(); await closeHttp(visitors); await fake.close(); env.DB.close(); },
  };
}
