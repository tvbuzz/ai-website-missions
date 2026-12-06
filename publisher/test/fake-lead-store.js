// A stand-in for the lead store, for the tests of the step "store-token".
//
// It plays the two sides of the store that the step and a published site
// meet, and nothing else of it:
//
//   its admin interface, over HTTP on this machine: look a site up, add one,
//   list a site's tokens, make one, withdraw one
//   the address a site's form function sends an enquiry to, with the site's
//   own write token (handler, for the fake Cloudflare's service link)
//
// Written from the store's own code as it is in this repository (lead-store/
// src/app.js): the addresses, the statuses, the words of each refusal, what a
// token looks like, and that the store keeps a token's hash and lists its
// first twelve characters as the token's id. Three things it does not copy,
// none of which the step rests on: of a new site's settings it checks the
// name and the address only; a withdrawn token stays in its list for good,
// where the store clears it after a while; and a removed site's tokens stay
// in the list as withdrawn, where the store deletes them. The step is tried against that
// code itself in store-token-whole-path.test.js; this file is
// for the many cases where a test has to cut a line or look inside the store.
//
// Every value here is made up, new on every run, and opens nothing anywhere.

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

// A made-up admin token, of the shape the store reads.
export const madeUpAdminToken = () => `made-up-admin-${randomBytes(24).toString('base64url')}`;

const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');
const SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{20,200})$/;

export async function startFakeLeadStore({ adminToken = madeUpAdminToken() } = {}) {
  const sites = new Map(); // id -> settings
  const tokens = []; // { hash, site, scope, label, created_at, revoked_at }
  const leads = []; // { site, lead }
  const refused = []; // enquiries that came with no token the store knows
  const calls = []; // every admin request: "PUT /v1/admin/sites/x 201"
  const given = []; // every token the store ever showed, as it showed it
  let clock = Date.parse('2026-12-01T09:00:00Z');
  const now = () => new Date((clock += 1000)).toISOString();

  const json = (status, body) => ({ status, body });
  const refuse = (status, error, message) => json(status, { ok: false, error, message });

  function mint(site, scope, label) {
    const token = `ls_${scope === 'write' ? 'w' : 'm'}_${randomBytes(32).toString('base64url')}`;
    const hash = sha256Hex(token);
    tokens.push({ hash, site, scope, label: String(label ?? '').replace(/[^\w .-]/g, '').slice(0, 60), created_at: now(), revoked_at: null });
    given.push(token);
    return { token, id: hash.slice(0, 12) };
  }

  function admin(method, path, body) {
    const m = /^\/sites\/([^/]+)(\/.*)?$/.exec(path);
    if (!m || !SITE_ID.test(m[1])) return null;
    const [, id, rest = ''] = m;
    const before = sites.get(id);
    if (rest === '') {
      if (method === 'GET') return before ? json(200, { ok: true, site: { id, ...before } }) : refuse(404, 'not_found', 'No such site.');
      if (method === 'PUT') {
        if (body === undefined) return refuse(400, 'bad_request', 'The body is not JSON.');
        const errors = {};
        // The store checks more of a site's settings than this (lead-store/
        // src/validate.js). These two, in the store's words.
        if (typeof body?.name !== 'string' || !body.name.trim() || body.name.length > 100 || /[<>"]/.test(body.name)) errors.name = 'A site needs a name of at most 100 characters, without < > or ".';
        if (typeof body?.origin !== 'string' || !/^https:\/\/[^/?#@]+\/?$/.test(body.origin)) errors.origin = 'The origin is the site\'s address, like https://www.example.com, and nothing after it.';
        if (Object.keys(errors).length > 0) return json(422, { ok: false, error: 'invalid', message: Object.values(errors).join(' '), fields: errors });
        sites.set(id, { ...body });
        return json(before ? 200 : 201, { ok: true, site: { id, ...body } });
      }
      return null;
    }
    if (!before) return refuse(404, 'not_found', 'No such site.');
    if (rest === '/tokens') {
      if (method === 'GET') {
        return json(200, {
          ok: true,
          tokens: tokens.filter((token) => token.site === id).map((token) => ({ id: token.hash.slice(0, 12), scope: token.scope, label: token.label, created_at: token.created_at, revoked_at: token.revoked_at })),
        });
      }
      if (method === 'POST') {
        const scope = body?.scope;
        if (scope !== 'write' && scope !== 'manage') return refuse(422, 'invalid', 'A token is for "write" (a site\'s form function) or "manage" (the client\'s export and delete).');
        const made = mint(id, scope, body?.label);
        return json(201, { ok: true, token: made.token, id: made.id, scope });
      }
      return null;
    }
    const tokenId = /^\/tokens\/([0-9a-f]{12})$/.exec(rest);
    if (tokenId && method === 'DELETE') {
      const found = tokens.filter((token) => token.site === id && token.hash.startsWith(tokenId[1]) && token.revoked_at === null);
      for (const token of found) token.revoked_at = now();
      return found.length > 0 ? json(200, { ok: true, revoked: found.length }) : refuse(404, 'not_found', 'This site has no such token in use.');
    }
    return null;
  }

  function route(method, path, bearer, body) {
    if (!path.startsWith('/v1/')) return refuse(404, 'not_found', 'No such address.');
    const isAdmin = bearer === adminToken;
    const own = bearer === null ? null : tokens.find((token) => token.hash === sha256Hex(bearer) && token.revoked_at === null && sites.has(token.site));
    if (!isAdmin && !own) return refuse(401, 'unauthorized', 'A valid token is needed.');
    if (path.startsWith('/v1/admin/')) {
      if (!isAdmin) return refuse(403, 'forbidden', 'This token may not do that.');
      return admin(method, path.slice('/v1/admin'.length), body) ?? refuse(404, 'not_found', 'No such address, or not with this method.');
    }
    if (isAdmin) return refuse(403, 'forbidden', 'This token may not do that.');
    if (path === '/v1/leads' && method === 'POST') {
      if (own.scope !== 'write') return refuse(403, 'forbidden', 'This token may not do that.');
      leads.push({ site: own.site, lead: body });
      return json(201, { ok: true });
    }
    return refuse(404, 'not_found', 'No such address, or not with this method.');
  }

  const parse = (text) => {
    if (text === '') return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };

  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url, 'http://127.0.0.1');
      const bearer = BEARER.exec(request.headers.authorization ?? '')?.[1] ?? null;
      const answer = route(request.method, url.pathname.replace(/\/+$/, ''), bearer, parse(Buffer.concat(chunks).toString('utf8')));
      calls.push(`${request.method} ${url.pathname} ${answer.status}`);
      response.writeHead(answer.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    adminToken,
    calls,
    // What a site's form function reaches over the service link.
    handler: async (request) => {
      const bearer = BEARER.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
      const text = await request.text();
      const answer = route(request.method, new URL(request.url).pathname, bearer, parse(text));
      if (answer.status === 401) refused.push(new URL(request.url).pathname);
      return Response.json(answer.body, { status: answer.status });
    },
    // Looks inside the store. None of this is a call that the step makes.
    hasSite: (id) => sites.has(id),
    settingsOf: (id) => sites.get(id) ?? null,
    tokensOf: (id) => tokens.filter((token) => token.site === id).map((token) => ({ id: token.hash.slice(0, 12), scope: token.scope, label: token.label, revoked: token.revoked_at !== null })),
    inUse: (id, scope = 'write') => tokens.filter((token) => token.site === id && token.scope === scope && token.revoked_at === null).map((token) => token.hash.slice(0, 12)),
    leadsOf: (id) => leads.filter((entry) => entry.site === id).map((entry) => entry.lead),
    allLeads: () => leads,
    refused,
    // Every token the store ever showed, whole: for the search that proves
    // none of them appears in anything the step writes.
    given: () => [...given],
    // What a person does at the store by hand.
    addSite(id, settings = { name: 'A Made-up Site', origin: 'https://www.example.com' }) {
      sites.set(id, { ...settings });
    },
    removeSite(id) {
      sites.delete(id);
      for (const token of tokens) if (token.site === id && token.revoked_at === null) token.revoked_at = now();
    },
    mintByHand: (id, { scope = 'write', label = 'by hand' } = {}) => mint(id, scope, label),
    withdrawByHand(id, tokenId) {
      for (const token of tokens) if (token.site === id && token.hash.startsWith(tokenId) && token.revoked_at === null) token.revoked_at = now();
    },
    async close() {
      await new Promise((done) => server.close(done));
    },
  };
}
