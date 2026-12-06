// Sign-in: who may do what to which site.
//
// A token stands for one grant: one account, one site, and the rights given
// (read, write, publish), through one assistant. The server reads the site from
// the grant and from nowhere else. A token is a long random string; only its
// SHA-256 is stored, so the stored data cannot be used as a token, and a grant
// can be cut off at any moment.
//
// This file is both halves of the standard sign-in flow for a remote MCP server:
//   - the protected resource: its metadata (RFC 9728) and the check of a token;
//   - the authorization server: metadata (RFC 8414), the authorization-code
//     flow with PKCE (S256 only), refresh tokens, client registration two ways
//     (a client's published identity document, and dynamic registration, which
//     the current specification keeps for older clients), and revocation.
//
// Stand-ins, said plainly:
//   - Accounts. A client proves who they are with a one-time code that an
//     operator issues on the command line. The real product has its own
//     accounts (an emailed sign-in link); this takes their place.
//   - Storage. One JSON file, rewritten whole. A database takes its place.
//   - issueDirect() hands out a token without the browser steps, for tests and
//     for the measured runs on this machine. It is not reachable over HTTP.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { guardedFetch } from './images.js';
import { allLimits } from './limits.js';

export const ALL_SCOPES = ['site:read', 'site:write', 'site:publish'];
const SCOPE_WORDS = {
  'site:read': 'Read your site: pages, posts, pictures, settings and history',
  'site:write': 'Change the draft of your site (nothing public changes)',
  'site:publish': 'Publish: make a checked draft public, and take a publish back',
};
const TTL = { access: 3600, refresh: 30 * 24 * 3600, code: 300, pending: 600, signin: 600, clientDoc: 3600 };
// An assistant that registered, or whose identity document was read, and that
// holds no grant a day later never finished connecting: its record goes.
const UNUSED_FOR = 86400;
// The callback addresses of one assistant, all together, in characters.
const REDIRECTS_MOST = 2000;
// A record by its key, and never one that every object has (__proto__, constructor, toString).
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const random = (prefix) => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A name to show, from text only: anything else (a list a thousand deep, say,
// whose String() needs the stack) is no name.
const label = (s, max = 100) => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, max);
const canonical = (u) => { try { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); } catch { return null; } };
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

function validRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK.test(u.hostname);
}

// A registered redirect address must match exactly. One exception, from the
// rules for apps on the user's own machine: on a loopback address the port may
// differ, because such an app listens on whatever port is free.
function redirectMatches(registered, given) {
  if (registered === given) return true;
  try {
    const a = new URL(registered), b = new URL(given);
    if (a.protocol !== 'http:' || b.protocol !== 'http:' || !LOOPBACK.test(a.hostname) || !LOOPBACK.test(b.hostname)) return false;
    return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.hash;
  } catch { return false; }
}

// Google's assistant asks that a refresh token is not replaced when it is
// used; the others expect it to be. So the rule goes by client.
const keepsRefreshToken = (client) => client.redirect_uris.length > 0 && client.redirect_uris.every((r) => { try { return /^oauth-redirect(-sandbox|-test)?\.googleusercontent\.com$/.test(new URL(r).hostname); } catch { return false; } });

class OAuthError extends Error {
  constructor(code, description, status = 400) { super(description); this.code = code; this.status = status; }
}

export class Auth {
  constructor({ dir, issuer, resource, sites, now = () => Date.now(), allowOrigins = [], fetchDocument, limits = {} } = {}) {
    this.limits = allLimits(limits);
    // The sign-ins under way, by the caller that began them: in memory only,
    // since each lasts ten minutes and a new start begins with none.
    this.pendingBy = new Map();
    this.file = path.join(path.resolve(dir), 'auth.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.issuer = issuer.replace(/\/$/, '');
    this.resource = canonical(resource || `${this.issuer}/mcp`);
    this.sites = sites;
    this.now = now;
    this.allowOrigins = allowOrigins;
    this.fetchDocument = fetchDocument || (async (url) => JSON.parse((await guardedFetch(url, { allowOrigins: this.allowOrigins, maxBytes: 64 * 1024, ms: 5000, redirects: 0, accept: 'application/json' })).body.toString('utf8')));
    this.db = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    for (const k of ['accounts', 'clients', 'signin', 'pending', 'codes', 'grants', 'access', 'refresh']) this.db[k] ||= {};
  }

  #save() {
    const tmp = `${this.file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    // A write that fails half way (a full disk) leaves no file behind.
    try { fs.writeFileSync(tmp, JSON.stringify(this.db), { mode: 0o600 }); fs.renameSync(tmp, this.file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } throw e; }
    this.seen = fs.statSync(this.file).mtimeMs;
  }
  // Picks up what the command-line tools wrote while the server was running.
  reload() {
    try {
      const m = fs.statSync(this.file).mtimeMs;
      if (m === this.seen) return;
      this.db = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const k of ['accounts', 'clients', 'signin', 'pending', 'codes', 'grants', 'access', 'refresh']) this.db[k] ||= {};
      this.seen = m;
    } catch { /* no file yet */ }
  }
  #seconds() { return Math.floor(this.now() / 1000); }
  #sweep() {
    const t = this.#seconds();
    for (const k of ['signin', 'pending', 'codes', 'access', 'refresh']) for (const [id, v] of Object.entries(this.db[k])) if (v.expires < t - 86400 || (k !== 'refresh' && k !== 'codes' && v.expires < t)) delete this.db[k][id];
  }

  // ---- accounts and sites -----------------------------------------------------

  createAccount({ id, name }) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id || '')) throw new Error('An account id is lower-case letters, digits and hyphens');
    this.db.accounts[id] ||= { id, name: label(name || id), created: new Date(this.now()).toISOString() };
    this.#save();
    return this.db.accounts[id];
  }
  account(id) { return own(this.db.accounts, id) || null; }
  sitesOf(accountId) { return this.sites.ids().map((id) => this.sites.open(id).site).filter((s) => s.account === accountId); }

  // The stand-in for account sign-in: a code the operator hands to the client.
  issueSignInCode(accountId) {
    if (!this.account(accountId)) throw new Error('No such account');
    const code = `${crypto.randomBytes(4).toString('hex')}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase();
    this.db.signin[sha(code)] = { account: accountId, expires: this.#seconds() + TTL.signin };
    this.#save();
    return code;
  }

  // ---- grants and tokens --------------------------------------------------------

  #grant({ account, site, scopes, client }) {
    const acct = this.account(account);
    const owned = this.sitesOf(account).some((s) => s.id === site);
    if (!acct || !owned) throw new OAuthError('access_denied', 'That account has no such site');
    const id = `grant_${crypto.randomBytes(9).toString('base64url')}`;
    const clean = ALL_SCOPES.filter((s) => scopes.includes(s));
    if (!clean.includes('site:read')) clean.unshift('site:read');
    this.db.grants[id] = { id, account, site, scopes: clean, client_id: client.client_id, client_name: client.client_name, resource: this.resource, created: new Date(this.now()).toISOString(), revoked: null };
    return this.db.grants[id];
  }
  #tokens(grant, { refresh = true, keepRefresh = null } = {}) {
    const access = random('at');
    this.db.access[sha(access)] = { grant: grant.id, expires: this.#seconds() + TTL.access };
    const out = { access_token: access, token_type: 'Bearer', expires_in: TTL.access, scope: grant.scopes.join(' ') };
    if (keepRefresh) out.refresh_token = keepRefresh;
    else if (refresh) { const r = random('rt'); this.db.refresh[sha(r)] = { grant: grant.id, expires: this.#seconds() + TTL.refresh, used: null }; out.refresh_token = r; }
    return out;
  }

  // A token without the browser steps. For tests and local runs only.
  issueDirect({ account, site, scopes = ALL_SCOPES, clientName = 'direct', seconds = TTL.access }) {
    const grant = this.#grant({ account, site, scopes, client: { client_id: `direct:${label(clientName, 60)}`, client_name: label(clientName, 60) } });
    const access = random('at');
    this.db.access[sha(access)] = { grant: grant.id, expires: this.#seconds() + seconds };
    this.#save();
    return { access_token: access, grant };
  }

  // The check every request passes: is this a live token for this server, and
  // for which account, site and rights? Returns the grant, or null.
  verifyAccess(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const rec = own(this.db.access, sha(token));
    if (!rec || rec.expires < this.#seconds()) return null;
    const grant = own(this.db.grants, rec.grant);
    if (!grant || grant.revoked) return null;
    if (grant.resource !== this.resource) return null; // issued for another server
    return grant;
  }

  listGrants(accountId) { return Object.values(this.db.grants).filter((g) => g.account === accountId).map((g) => ({ id: g.id, site: g.site, assistant: g.client_name, rights: g.scopes, since: g.created, cut_off: g.revoked })); }
  revokeGrant(id) {
    const g = own(this.db.grants, id);
    if (!g || g.revoked) return false;
    g.revoked = new Date(this.now()).toISOString();
    for (const k of ['access', 'refresh']) for (const [h, v] of Object.entries(this.db[k])) if (v.grant === id) delete this.db[k][h];
    this.#save();
    return true;
  }

  // ---- clients ------------------------------------------------------------------

  // Records of assistants that hold no grant are kept for a day, and no more
  // than clients-unused of them: the oldest go first. Such an assistant only
  // needs its record between registering and the start of its sign-in, a
  // matter of seconds, so a caller that registers without end pushes out only
  // its own. Called before a record is added.
  #trimClients() {
    const t = this.#seconds();
    const inUse = new Set(Object.values(this.db.grants).map((g) => g.client_id));
    const unused = Object.entries(this.db.clients).filter(([id]) => !inUse.has(id)).map(([id, c]) => [id, c.created ?? c.fetched ?? 0]);
    for (const [id, at] of unused) if (at < t - UNUSED_FOR) delete this.db.clients[id];
    const left = unused.filter(([id]) => Object.hasOwn(this.db.clients, id)).sort((a, b) => a[1] - b[1]);
    while (left.length >= this.limits.clientsUnused) delete this.db.clients[left.shift()[0]];
  }

  async client(clientId) {
    if (typeof clientId !== 'string' || !clientId || clientId.length > 2000) return null;
    const known = own(this.db.clients, clientId);
    if (known && known.kind !== 'document') return known;
    if (!/^https:\/\/[^/]+\/.+/.test(clientId) && !this.allowOrigins.some((o) => clientId.startsWith(`${o}/`))) return null;
    if (known && known.fetched > this.#seconds() - TTL.clientDoc) return known;
    // A client that publishes its identity: its id is the address of a document that names it.
    let doc;
    try { doc = await this.fetchDocument(clientId); } catch { return null; }
    if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return null;
    if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.length > 20 || !doc.redirect_uris.every((r) => typeof r === 'string' && r.length < 500 && validRedirect(r)) || doc.redirect_uris.join('').length > REDIRECTS_MOST) return null;
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none') return null; // only public clients with PKCE
    const client = { client_id: clientId, kind: 'document', client_name: label(doc.client_name) || new URL(clientId).hostname, redirect_uris: doc.redirect_uris, fetched: this.#seconds() };
    if (!known) this.#trimClients();
    this.db.clients[clientId] = client;
    this.#save();
    return client;
  }

  register(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthError('invalid_client_metadata', 'The registration must be a JSON object');
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((r) => typeof r === 'string' && r.length < 500)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a list of 1 to 10 addresses');
    if (uris.join('').length > REDIRECTS_MOST) throw new OAuthError('invalid_redirect_uri', `The redirect addresses come to more than ${REDIRECTS_MOST} characters together`);
    if (!uris.every(validRedirect)) throw new OAuthError('invalid_redirect_uri', 'Each redirect address must be https, or http on localhost, without a fragment');
    if (body.grant_types !== undefined && (!Array.isArray(body.grant_types) || !body.grant_types.every((g) => typeof g === 'string') || !body.grant_types.includes('authorization_code'))) throw new OAuthError('invalid_client_metadata', 'Only the authorization_code grant (with refresh_token) is offered');
    const t = this.#seconds();
    // Assistants register afresh on each new connection. Registrations that
    // never led to a grant are bounded by #trimClients.
    this.#trimClients();
    const client = { client_id: `client_${crypto.randomBytes(12).toString('base64url')}`, kind: 'registered', client_name: label(body.client_name) || 'An assistant', redirect_uris: uris, created: t };
    this.db.clients[client.client_id] = client;
    this.#save();
    return { client_id: client.client_id, client_id_issued_at: t, client_name: client.client_name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
  }

  // ---- metadata -----------------------------------------------------------------

  protectedResourceMetadata() {
    return { resource: this.resource, authorization_servers: [this.issuer], scopes_supported: ALL_SCOPES, bearer_methods_supported: ['header'], resource_name: 'Website control' };
  }
  authorizationServerMetadata() {
    const i = this.issuer;
    return {
      issuer: i, authorization_endpoint: `${i}/authorize`, token_endpoint: `${i}/token`, registration_endpoint: `${i}/register`, revocation_endpoint: `${i}/revoke`,
      response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...ALL_SCOPES, 'offline_access'],
      client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
    };
  }
  challenge({ error, scope, description } = {}) {
    const parts = [`resource_metadata="${this.issuer}/.well-known/oauth-protected-resource/mcp"`];
    if (error) parts.unshift(`error="${error}"`);
    parts.push(`scope="${scope || ALL_SCOPES.join(' ')}"`);
    if (description) parts.push(`error_description="${description.replace(/["\\]/g, '')}"`);
    return `Bearer ${parts.join(', ')}`;
  }

  // ---- the browser steps -----------------------------------------------------------

  #page(title, inner, status = 200) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f1;color:#1c1c1a}main{max-width:30rem;margin:8vh auto;padding:2rem;background:#fff;border:1px solid #d9d9d2;border-radius:10px}h1{font-size:1.35rem;margin:0 0 1rem}label{display:block;margin:.6rem 0}input[type=text]{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #888;border-radius:6px}button{font:inherit;padding:.6rem 1.1rem;border-radius:6px;border:1px solid #1c1c1a;background:#1c1c1a;color:#fff;margin:.8rem .5rem 0 0;cursor:pointer}button.quiet{background:#fff;color:#1c1c1a}.note{color:#555;font-size:.9rem}.err{color:#a40000}code{background:#eee;padding:0 .25rem;border-radius:3px}</style></head><body><main>${inner}</main></body></html>`;
    return new Response(html, { status, headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
      // No script, no outside files, and no other site may show this page inside its own.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'x-frame-options': 'DENY',
    } });
  }
  #fail(message, status = 400) { return this.#page('This connection cannot be made', `<h1>This connection cannot be made</h1><p>${esc(message)}</p><p class="note">Nothing was changed. Close this window and start again from your assistant.</p>`, status); }
  #back(pending, params) {
    const u = new URL(pending.redirect_uri);
    for (const [k, v] of Object.entries({ ...params, state: pending.state, iss: this.issuer })) if (v != null) u.searchParams.set(k, v);
    return new Response(null, { status: 303, headers: { location: u.href, 'cache-control': 'no-store' } });
  }

  async authorize(request, { caller = 'unknown' } = {}) {
    const url = new URL(request.url);
    const q = Object.fromEntries(url.searchParams);
    this.#sweep();
    // Each start of a sign-in is kept for ten minutes. A caller may have
    // signins-per-address of them under way, and all callers together
    // signins-pending; past either, a new one is refused, and none under way
    // is pushed out. Looked at before anything is fetched or written.
    const t = this.#seconds();
    for (const [who, list] of this.pendingBy) { const live = list.filter((x) => x.expires >= t && Object.hasOwn(this.db.pending, x.key)); if (live.length) this.pendingBy.set(who, live); else this.pendingBy.delete(who); }
    const mine = this.pendingBy.get(caller) || [];
    if (mine.length >= this.limits.signinsPerAddress) return this.#fail('Too many sign-ins from this address are under way. Finish one, or wait ten minutes, and start again from your assistant.', 429);
    if (Object.keys(this.db.pending).length >= this.limits.signinsPending) return this.#fail('Too many sign-ins are under way on this server just now. Wait a few minutes and start again from your assistant.', 503);
    const client = await this.client(q.client_id);
    if (!client) return this.#fail('The assistant that sent you here is not known to this server.');
    if (!q.redirect_uri || !client.redirect_uris.some((r) => redirectMatches(r, q.redirect_uri))) return this.#fail('The assistant asked to be sent back to an address it has not registered.');
    const pending = { client_id: client.client_id, redirect_uri: q.redirect_uri, state: q.state ?? null };
    // From here on the assistant is known, so a fault goes back to it, as the standard says.
    if (q.response_type !== 'code') return this.#back(pending, { error: 'unsupported_response_type' });
    if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return this.#back(pending, { error: 'invalid_request', error_description: 'PKCE with S256 is required' });
    if (q.resource && canonical(q.resource) !== this.resource) return this.#back(pending, { error: 'invalid_target', error_description: 'This server issues tokens for itself only' });
    const asked = String(q.scope || '').split(/\s+/).filter(Boolean);
    const scopes = asked.length ? ALL_SCOPES.filter((s) => asked.includes(s)) : [...ALL_SCOPES];
    if (!scopes.length) return this.#back(pending, { error: 'invalid_scope' });
    const id = crypto.randomBytes(24).toString('base64url');
    this.db.pending[sha(id)] = { ...pending, code_challenge: q.code_challenge, scopes, client_name: client.client_name, expires: this.#seconds() + TTL.pending, account: null, tries: 0, ticket: null };
    this.#save();
    if (this.pendingBy.size < 100000 || this.pendingBy.has(caller)) this.pendingBy.set(caller, [...mine, { key: sha(id), expires: this.#seconds() + TTL.pending }]);
    return this.#signInPage(id, client, q.redirect_uri);
  }

  #signInPage(id, client, redirectUri, error) {
    return this.#page('Sign in', `<h1>Connect ${esc(client.client_name)} to your website</h1>
<p><strong>${esc(client.client_name)}</strong> (it will return to <code>${esc(new URL(redirectUri).host)}</code>) is asking to work on your website for you.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/authorize/signin"><input type="hidden" name="request" value="${esc(id)}">
<label>Your sign-in code<input type="text" name="code" autocomplete="one-time-code" autofocus required></label>
<button type="submit">Continue</button></form>
<p class="note">The studio gives you this code. It works once and for ten minutes. Never type it anywhere but on this page.</p>`);
  }

  async signIn(request) {
    let form;
    try { form = await readForm(request); } catch (e) { if (e instanceof OAuthError) return this.#fail('The form that was sent is not one this page makes.', e.status); throw e; }
    this.#sweep();
    const p = this.db.pending[sha(form.request || '')];
    if (!p || p.expires < this.#seconds()) return this.#fail('This sign-in page has expired.');
    const client = { client_name: p.client_name };
    const rec = this.db.signin[sha(String(form.code || '').trim().toUpperCase())];
    if (!rec || rec.expires < this.#seconds()) {
      p.tries += 1;
      if (p.tries >= 5) { delete this.db.pending[sha(form.request)]; this.#save(); return this.#fail('Too many wrong codes. Start again from your assistant.'); }
      this.#save();
      return this.#signInPage(form.request, client, p.redirect_uri, 'That code is not right, or it has expired.');
    }
    delete this.db.signin[sha(String(form.code).trim().toUpperCase())];
    const sites = this.sitesOf(rec.account);
    if (!sites.length) { this.#save(); return this.#fail('Your account has no website yet.'); }
    const ticket = crypto.randomBytes(24).toString('base64url');
    Object.assign(p, { account: rec.account, ticket: sha(ticket), expires: this.#seconds() + TTL.pending });
    this.#save();
    const rights = ALL_SCOPES.filter((s) => p.scopes.includes(s) || s === 'site:read');
    return this.#page('Allow access', `<h1>Allow ${esc(p.client_name)} to work on your website?</h1>
<form method="post" action="/authorize/decision"><input type="hidden" name="request" value="${esc(form.request)}"><input type="hidden" name="ticket" value="${esc(ticket)}">
<p><strong>Which website</strong></p>
${sites.map((s, i) => `<label><input type="radio" name="site" value="${esc(s.id)}"${i === 0 ? ' checked' : ''} required> ${esc(s.name)}</label>`).join('')}
<p><strong>What it may do</strong></p>
${rights.map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}" checked${s === 'site:read' ? ' disabled' : ''}> ${esc(SCOPE_WORDS[s])}</label>`).join('')}
<p class="note">It can work on this one website only. You can cut it off at any time; ask the studio. It will return to <code>${esc(new URL(p.redirect_uri).host)}</code>.</p>
<button type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny" class="quiet">Cancel</button></form>`);
  }

  async decide(request) {
    let form;
    try { form = await readForm(request, { multi: ['scope'] }); } catch (e) { if (e instanceof OAuthError) return this.#fail('The form that was sent is not one this page makes.', e.status); throw e; }
    this.#sweep();
    const key = sha(form.request || '');
    const p = this.db.pending[key];
    // The ticket was shown only on the page that followed a correct sign-in code,
    // so a request forged from another site cannot carry it.
    if (!p || p.expires < this.#seconds() || !p.account || !p.ticket || !form.ticket || !crypto.timingSafeEqual(Buffer.from(p.ticket), Buffer.from(sha(form.ticket)))) return this.#fail('This page has expired.');
    delete this.db.pending[key];
    if (form.decision !== 'allow') { this.#save(); return this.#back(p, { error: 'access_denied' }); }
    if (!this.sitesOf(p.account).some((s) => s.id === form.site)) { this.#save(); return this.#fail('That website does not belong to your account.', 403); }
    const scopes = ['site:read', ...(form.scope || []).filter((s) => p.scopes.includes(s) && ALL_SCOPES.includes(s))];
    const code = random('ac');
    this.db.codes[sha(code)] = { client_id: p.client_id, client_name: p.client_name, redirect_uri: p.redirect_uri, code_challenge: p.code_challenge, account: p.account, site: form.site, scopes: [...new Set(scopes)], expires: this.#seconds() + TTL.code, used: null, grant: null };
    this.#save();
    return this.#back(p, { code });
  }

  // ---- the token endpoint -------------------------------------------------------------

  async token(request) {
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' } });
    try {
      if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') || '')) throw new OAuthError('invalid_request', 'The token endpoint takes a form-encoded body');
      const f = await readForm(request);
      this.#sweep();
      if (f.resource && canonical(f.resource) !== this.resource) throw new OAuthError('invalid_target', 'This server issues tokens for itself only');
      if (f.grant_type === 'authorization_code') {
        const rec = this.db.codes[sha(f.code || '')];
        if (!rec) throw new OAuthError('invalid_grant', 'Unknown code');
        if (rec.used) {
          // A code presented twice means it leaked: what it gave is taken back.
          if (rec.grant) this.revokeGrant(rec.grant);
          throw new OAuthError('invalid_grant', 'The code was already used');
        }
        if (rec.expires < this.#seconds()) throw new OAuthError('invalid_grant', 'The code has expired');
        if (rec.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The code was issued to another client');
        if (rec.redirect_uri !== f.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
        if (!f.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(f.code_verifier) || crypto.createHash('sha256').update(f.code_verifier).digest('base64url') !== rec.code_challenge) throw new OAuthError('invalid_grant', 'The PKCE verifier does not match');
        const grant = this.#grant({ account: rec.account, site: rec.site, scopes: rec.scopes, client: { client_id: rec.client_id, client_name: rec.client_name } });
        rec.used = this.#seconds(); rec.grant = grant.id;
        const out = this.#tokens(grant);
        this.#save();
        return reply(200, out);
      }
      if (f.grant_type === 'refresh_token') {
        const h = sha(f.refresh_token || '');
        const rec = this.db.refresh[h];
        if (!rec) throw new OAuthError('invalid_grant', 'Unknown refresh token');
        const grant = this.db.grants[rec.grant];
        if (rec.used) {
          // A replaced refresh token coming back means two parties hold it: cut the grant off.
          this.revokeGrant(rec.grant);
          throw new OAuthError('invalid_grant', 'The refresh token was already used');
        }
        if (!grant || grant.revoked || rec.expires < this.#seconds()) throw new OAuthError('invalid_grant', 'The refresh token is no longer valid');
        if (grant.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
        // The site must still be the account's.
        if (!this.sitesOf(grant.account).some((s) => s.id === grant.site)) { this.revokeGrant(grant.id); throw new OAuthError('invalid_grant', 'The grant no longer holds'); }
        const client = this.db.clients[grant.client_id] || { redirect_uris: [] };
        let out;
        if (keepsRefreshToken(client)) { rec.expires = this.#seconds() + TTL.refresh; out = this.#tokens(grant, { keepRefresh: f.refresh_token }); } else { rec.used = this.#seconds(); out = this.#tokens(grant); }
        this.#save();
        return reply(200, out);
      }
      throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are offered');
    } catch (e) {
      if (e instanceof OAuthError) return reply(e.status, { error: e.code, error_description: e.message });
      throw e;
    }
  }

  async registration(request) {
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    try {
      const text = await readText(request, 16 * 1024);
      let body;
      try { body = JSON.parse(text); } catch { throw new OAuthError('invalid_client_metadata', 'The registration must be JSON'); }
      return reply(201, this.register(body));
    } catch (e) {
      if (e instanceof OAuthError) return reply(e.status, { error: e.code, error_description: e.message });
      throw e;
    }
  }

  async revocation(request) {
    let f;
    try { f = await readForm(request); } catch (e) { if (e instanceof OAuthError) return new Response(JSON.stringify({ error: e.code, error_description: e.message }), { status: e.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); throw e; }
    const h = sha(f.token || '');
    if (this.db.refresh[h]) this.revokeGrant(this.db.refresh[h].grant);
    else if (this.db.access[h]) { delete this.db.access[h]; this.#save(); }
    return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
  }
}

async function readText(request, max) {
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length > max) throw new OAuthError('invalid_request', 'The request is too large', 413);
  return buf.toString('utf8');
}
async function readForm(request, { multi = [] } = {}) {
  const params = new URLSearchParams(await readText(request, 16 * 1024));
  const out = {};
  for (const [k, v] of params) { if (multi.includes(k)) (out[k] ||= []).push(v); else out[k] = v; }
  return out;
}
