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
//     the specification keeps for older clients), and revocation.
// What the specification asks of a server, as this file takes it, rests on
// memory: its site was out of reach when this was written (see the read-me).
//
// How a client proves who they are: the email address of their account, and
// a code mailed to it. The sign-in page asks for the address; if an account
// has it, a code of eight digits goes there, and the page asks for the code.
// The code works on the sign-in it was asked for and nowhere else, once, for
// ten minutes, and five wrong tries end that sign-in. The page answers the
// same whether an account has the address or not, so it tells nobody which
// addresses are clients'. How the mail goes out is a mailer (mail.js): which
// service sends it is the owner's choice; the tests and a run on one machine
// use stand-ins that send nothing.
//
// Everything is kept in the database (db.js), a row a record, and each change
// that must happen once (a code used, a refresh token replaced) is one
// conditional statement, so that two requests at the same moment cannot both
// make it.
//
// issueDirect() hands out a token without the browser steps, for tests and
// for the measured runs on this machine. It is not reachable over HTTP.
import crypto from 'node:crypto';
import { guardedFetch } from './images.js';
import { allLimits } from './limits.js';
import { isConflict } from './db.js';

export const ALL_SCOPES = ['site:read', 'site:write', 'site:publish'];
const SCOPE_WORDS = {
  'site:read': 'Read your site: pages, posts, pictures, settings and history',
  'site:write': 'Change the draft of your site (nothing public changes)',
  'site:publish': 'Publish: make a checked draft public, and take a publish back',
};
const TTL = { access: 3600, refresh: 30 * 24 * 3600, code: 300, pending: 600, mailed: 600, clientDoc: 3600 };
// An assistant that registered, or whose identity document was read, and that
// holds no grant a day later never finished connecting: its record goes.
const UNUSED_FOR = 86400;
// The callback addresses of one assistant, all together, in characters.
const REDIRECTS_MOST = 2000;
// What an assistant may ask to have handed back unchanged, in characters.
const STATE_MOST = 512;
// Tries of a mailed code on one sign-in, and codes asked for on one sign-in.
const TRIES = 5;
const SENDS = 3;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const random = (prefix) => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
// The source a page's form-action names for an assistant's return address:
// its origin for a web address, its scheme for an app's own (cursor:), and
// nothing for anything else.
function formSource(uri) {
  try {
    const u = new URL(uri);
    const source = ['http:', 'https:'].includes(u.protocol) ? u.origin : u.protocol;
    return /^[a-z][a-z0-9+.-]*:(\/\/[a-z0-9.[\]:-]+)?$/i.test(source) ? source : null;
  } catch { return null; }
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A name to show, from text only: anything else (a list a thousand deep, say,
// whose String() needs the stack) is no name.
const label = (s, max = 100) => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, max);
const canonical = (u) => { try { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); } catch { return null; } };
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
// An address as it is kept and compared: no spaces at the ends, lower case.
export const normalEmail = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const validEmail = (s) => s.length <= 254 && EMAIL.test(s);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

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

const grantOf = (row) => row && ({ id: row.id, account: row.account, site: row.site, scopes: JSON.parse(row.scopes), client_id: row.client_id, client_name: row.client_name, resource: row.resource, created: row.created, revoked: row.revoked });
const clientOf = (row) => row && ({ client_id: row.client_id, kind: row.kind, client_name: row.client_name, redirect_uris: JSON.parse(row.redirect_uris), created: row.created, fetched: row.fetched });

export class Auth {
  // db: the database (db.js); sites: the sites (store.js); mailer: how a
  // sign-in code is mailed (mail.js); now: the clock, in milliseconds.
  constructor({ db, issuer, resource, sites, mailer, now = () => Date.now(), allowOrigins = [], fetchDocument, limits = {}, log } = {}) {
    if (!db || !sites) throw new Error('Auth needs the database and the sites');
    this.db = db;
    this.limits = allLimits(limits);
    this.issuer = issuer.replace(/\/$/, '');
    this.resource = canonical(resource || `${this.issuer}/mcp`);
    this.sites = sites;
    this.mailer = mailer || { send: async () => { throw new Error('No mailer is set up: sign-in codes cannot be sent'); } };
    this.now = now;
    this.log = log || (() => {});
    this.allowOrigins = allowOrigins;
    this.fetchDocument = fetchDocument || (async (url) => JSON.parse((await guardedFetch(url, { allowOrigins: this.allowOrigins, maxBytes: 64 * 1024, ms: 5000, redirects: 0, accept: 'application/json' })).body.toString('utf8')));
    this.swept = 0;
    // The codes mailed in this minute, by this process. Each server process
    // counts its own; there is one where the server is hosted.
    this.mailMinute = { start: 0, n: 0 };
  }

  #seconds() { return Math.floor(this.now() / 1000); }
  #q(sql, ...values) { return this.db.prepare(sql).bind(...values); }

  // Records past their time go, at most once a minute. A used refresh token
  // stays as long as it would have held: shown again, it means two parties
  // hold it, and the grant is cut off.
  async #sweep() {
    const t = this.#seconds();
    if (t - this.swept < 60) return;
    this.swept = t;
    await this.db.batch([
      this.#q('DELETE FROM pending WHERE expires < ?', t),
      this.#q('DELETE FROM codes WHERE expires < ?', t - 86400),
      this.#q('DELETE FROM access WHERE expires < ?', t),
      this.#q('DELETE FROM refresh WHERE expires < ?', t),
      this.#q('DELETE FROM mail_sent WHERE at < ?', t - 3600),
    ]);
  }

  // ---- accounts and sites -----------------------------------------------------

  // An account, with the address its sign-in codes go to. The product's own
  // account pages make these; here the studio's command-line tool does.
  async createAccount({ id, name, email }) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id || '')) throw new Error('An account id is lower-case letters, digits and hyphens');
    const address = email == null ? null : normalEmail(email);
    if (address !== null && !validEmail(address)) throw new Error('That is not an email address');
    try {
      await this.#q('INSERT INTO accounts (id, name, email, created) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING', id, label(name || id), address, new Date(this.now()).toISOString()).run();
      if (address) await this.#q('UPDATE accounts SET email = ? WHERE id = ? AND email IS NULL', address, id).run();
    } catch (e) { if (isConflict(e)) throw new Error('Another account has that address'); throw e; }
    return this.account(id);
  }
  async account(id) { return (await this.#q('SELECT id, name, email, created, ended FROM accounts WHERE id = ?', String(id)).first()) || null; }
  // An account that has ended signs in no more, and its grants stop at once (verifyAccess).
  async endAccount(id) { await this.#q('UPDATE accounts SET ended = ? WHERE id = ? AND ended IS NULL', new Date(this.now()).toISOString(), id).run(); }
  sitesOf(accountId) { return this.sites.ofAccount(accountId); }

  // ---- grants and tokens --------------------------------------------------------

  async #grantStatements({ account, site, scopes, client }) {
    const acct = await this.account(account);
    if (!acct || acct.ended || !(await this.sites.owns(account, site))) throw new OAuthError('access_denied', 'That account has no such site');
    const id = `grant_${crypto.randomBytes(9).toString('base64url')}`;
    const clean = ALL_SCOPES.filter((s) => scopes.includes(s));
    if (!clean.includes('site:read')) clean.unshift('site:read');
    const grant = { id, account, site, scopes: clean, client_id: client.client_id, client_name: client.client_name, resource: this.resource, created: new Date(this.now()).toISOString(), revoked: null };
    return { grant, statement: this.#q('INSERT INTO grants (id, account, site, scopes, client_id, client_name, resource, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, account, site, JSON.stringify(clean), grant.client_id, grant.client_name, grant.resource, grant.created) };
  }
  #tokenStatements(grant, { refresh = true, keepRefresh = null } = {}) {
    const access = random('at');
    const statements = [this.#q('INSERT INTO access (hash, grant_id, expires) VALUES (?, ?, ?)', sha(access), grant.id, this.#seconds() + TTL.access)];
    const out = { access_token: access, token_type: 'Bearer', expires_in: TTL.access, scope: grant.scopes.join(' ') };
    if (keepRefresh) out.refresh_token = keepRefresh;
    else if (refresh) { const r = random('rt'); statements.push(this.#q('INSERT INTO refresh (hash, grant_id, expires) VALUES (?, ?, ?)', sha(r), grant.id, this.#seconds() + TTL.refresh)); out.refresh_token = r; }
    return { out, statements };
  }

  // A token without the browser steps. For tests and local runs only.
  async issueDirect({ account, site, scopes = ALL_SCOPES, clientName = 'direct', seconds = TTL.access }) {
    const { grant, statement } = await this.#grantStatements({ account, site, scopes, client: { client_id: `direct:${label(clientName, 60)}`, client_name: label(clientName, 60) } });
    const access = random('at');
    await this.db.batch([statement, this.#q('INSERT INTO access (hash, grant_id, expires) VALUES (?, ?, ?)', sha(access), grant.id, this.#seconds() + seconds)]);
    return { access_token: access, grant };
  }

  // The check every request passes: is this a live token for this server, and
  // for which account, site and rights? Returns the grant, or null. One query.
  async verifyAccess(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const row = await this.#q(`SELECT g.*, a.expires AS token_expires, c.ended AS account_ended FROM access a JOIN grants g ON g.id = a.grant_id
      LEFT JOIN accounts c ON c.id = g.account WHERE a.hash = ?`, sha(token)).first();
    if (!row || row.token_expires < this.#seconds() || row.revoked || row.account_ended) return null;
    if (row.resource !== this.resource) return null; // issued for another server
    return grantOf(row);
  }

  async listGrants(accountId) {
    const rows = (await this.#q('SELECT * FROM grants WHERE account = ? ORDER BY created', accountId).all()).results;
    return rows.map(grantOf).map((g) => ({ id: g.id, site: g.site, assistant: g.client_name, rights: g.scopes, since: g.created, cut_off: g.revoked }));
  }
  async revokeGrant(id) {
    const [cut] = await this.db.batch([
      this.#q('UPDATE grants SET revoked = ? WHERE id = ? AND revoked IS NULL', new Date(this.now()).toISOString(), String(id)),
      this.#q('DELETE FROM access WHERE grant_id = ?', String(id)),
      this.#q('DELETE FROM refresh WHERE grant_id = ?', String(id)),
    ]);
    return cut.meta.changes === 1;
  }

  // ---- clients ------------------------------------------------------------------

  // Records of assistants that hold no grant are kept for a day, and no more
  // than clients-unused of them: the oldest go first. Such an assistant only
  // needs its record between registering and the start of its sign-in, a
  // matter of seconds, so a caller that registers without end pushes out only
  // its own. Called before a record is added.
  async #trimClients() {
    const t = this.#seconds();
    const unused = 'client_id NOT IN (SELECT client_id FROM grants)';
    await this.#q(`DELETE FROM clients WHERE COALESCE(created, fetched, 0) < ? AND ${unused}`, t - UNUSED_FOR).run();
    const n = (await this.#q(`SELECT COUNT(*) AS n FROM clients WHERE ${unused}`).first()).n;
    if (n >= this.limits.clientsUnused) await this.#q(`DELETE FROM clients WHERE client_id IN (SELECT client_id FROM clients WHERE ${unused} ORDER BY COALESCE(created, fetched, 0) LIMIT ?)`, n - this.limits.clientsUnused + 1).run();
  }

  async client(clientId) {
    if (typeof clientId !== 'string' || !clientId || clientId.length > 2000) return null;
    const known = clientOf(await this.#q('SELECT * FROM clients WHERE client_id = ?', clientId).first());
    if (known && known.kind !== 'document') return known;
    if (!/^https:\/\/[^/]+\/.+/.test(clientId) && !this.allowOrigins.some((o) => clientId.startsWith(`${o}/`))) return null;
    if (known && known.fetched > this.#seconds() - TTL.clientDoc) return known;
    // A client that publishes its identity: its id is the address of a document that names it.
    let doc;
    try { doc = await this.fetchDocument(clientId); } catch { return null; }
    if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return null;
    if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.length > 20 || !doc.redirect_uris.every((r) => typeof r === 'string' && r.length < 500 && validRedirect(r)) || doc.redirect_uris.join('').length > REDIRECTS_MOST) return null;
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none') return null; // only public clients with PKCE
    const client = { client_id: clientId, kind: 'document', client_name: label(doc.client_name) || new URL(clientId).hostname, redirect_uris: doc.redirect_uris, fetched: this.#seconds(), created: known?.created ?? this.#seconds() };
    if (!known) await this.#trimClients();
    await this.#q(`INSERT INTO clients (client_id, kind, client_name, redirect_uris, created, fetched) VALUES (?, 'document', ?, ?, ?, ?)
      ON CONFLICT (client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris = excluded.redirect_uris, fetched = excluded.fetched`, clientId, client.client_name, JSON.stringify(client.redirect_uris), client.created, client.fetched).run();
    return client;
  }

  async register(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthError('invalid_client_metadata', 'The registration must be a JSON object');
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((r) => typeof r === 'string' && r.length < 500)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a list of 1 to 10 addresses');
    if (uris.join('').length > REDIRECTS_MOST) throw new OAuthError('invalid_redirect_uri', `The redirect addresses come to more than ${REDIRECTS_MOST} characters together`);
    if (!uris.every(validRedirect)) throw new OAuthError('invalid_redirect_uri', 'Each redirect address must be https, or http on localhost, without a fragment');
    if (body.grant_types !== undefined && (!Array.isArray(body.grant_types) || !body.grant_types.every((g) => typeof g === 'string') || !body.grant_types.includes('authorization_code'))) throw new OAuthError('invalid_client_metadata', 'Only the authorization_code grant (with refresh_token) is offered');
    const t = this.#seconds();
    // Assistants register afresh on each new connection. Registrations that
    // never led to a grant are bounded by #trimClients.
    await this.#trimClients();
    const client = { client_id: `client_${crypto.randomBytes(12).toString('base64url')}`, client_name: label(body.client_name) || 'An assistant', redirect_uris: uris };
    await this.#q("INSERT INTO clients (client_id, kind, client_name, redirect_uris, created) VALUES (?, 'registered', ?, ?, ?)", client.client_id, client.client_name, JSON.stringify(uris), t).run();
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

  // formTo: where a form on the page may lead besides this server. The consent
  // page's answer is sent on to the assistant's address, and a browser holds
  // a form to its page's form-action through a redirect, too.
  #page(title, inner, status = 200, extra = {}, formTo = null) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f1;color:#1c1c1a}main{max-width:30rem;margin:8vh auto;padding:2rem;background:#fff;border:1px solid #d9d9d2;border-radius:10px}h1{font-size:1.35rem;margin:0 0 1rem}label{display:block;margin:.6rem 0}input[type=text],input[type=email]{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #888;border-radius:6px}button{font:inherit;padding:.6rem 1.1rem;border-radius:6px;border:1px solid #1c1c1a;background:#1c1c1a;color:#fff;margin:.8rem .5rem 0 0;cursor:pointer}button.quiet{background:#fff;color:#1c1c1a}.note{color:#555;font-size:.9rem}.err{color:#a40000}code{background:#eee;padding:0 .25rem;border-radius:3px}</style></head><body><main>${inner}</main></body></html>`;
    return new Response(html, { status, headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
      // No script, no outside files, and no other site may show this page inside its own.
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${formTo ? ` ${formTo}` : ''}; frame-ancestors 'none'; base-uri 'none'`, 'x-frame-options': 'DENY',
      ...extra,
    } });
  }
  #fail(message, status = 400, retryAfter) { return this.#page('This connection cannot be made', `<h1>This connection cannot be made</h1><p>${esc(message)}</p><p class="note">Nothing was changed. Close this window and start again from your assistant.</p>`, status, retryAfter ? { 'retry-after': String(retryAfter) } : {}); }
  #back(pending, params) {
    const u = new URL(pending.redirect_uri);
    for (const [k, v] of Object.entries({ ...params, state: pending.state, iss: this.issuer })) if (v != null) u.searchParams.set(k, v);
    return new Response(null, { status: 303, headers: { location: u.href, 'cache-control': 'no-store' } });
  }
  async #pending(id) {
    if (typeof id !== 'string' || !id || id.length > 100) return null;
    const p = await this.#q('SELECT * FROM pending WHERE key = ?', sha(id)).first();
    return p && p.expires >= this.#seconds() ? p : null;
  }

  async authorize(request, { caller = 'unknown' } = {}) {
    const url = new URL(request.url);
    const q = Object.fromEntries(url.searchParams);
    await this.#sweep();
    // Each start of a sign-in is kept for ten minutes. A caller may have
    // signins-per-address of them under way, and all callers together
    // signins-pending; past either, a new one is refused, and none under way
    // is pushed out. Looked at before anything is fetched or written.
    const t = this.#seconds();
    const mine = (await this.#q('SELECT COUNT(*) AS n FROM pending WHERE caller = ? AND expires >= ?', caller, t).first()).n;
    if (mine >= this.limits.signinsPerAddress) return this.#fail('Too many sign-ins from this address are under way. Finish one, or wait ten minutes, and start again from your assistant.', 429, TTL.pending);
    const all = (await this.#q('SELECT COUNT(*) AS n FROM pending WHERE expires >= ?', t).first()).n;
    if (all >= this.limits.signinsPending) return this.#fail('Too many sign-ins are under way on this server just now. Wait a few minutes and start again from your assistant.', 503, 120);
    const client = await this.client(q.client_id);
    if (!client) return this.#fail('The assistant that sent you here is not known to this server.');
    if (!q.redirect_uri || !client.redirect_uris.some((r) => redirectMatches(r, q.redirect_uri))) return this.#fail('The assistant asked to be sent back to an address it has not registered.');
    if (q.state != null && q.state.length > STATE_MOST) return this.#fail('The assistant sent a sign-in request that is too long.');
    const pending = { client_id: client.client_id, redirect_uri: q.redirect_uri, state: q.state ?? null };
    // From here on the assistant is known, so a fault goes back to it, as the standard says.
    if (q.response_type !== 'code') return this.#back(pending, { error: 'unsupported_response_type' });
    if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return this.#back(pending, { error: 'invalid_request', error_description: 'PKCE with S256 is required' });
    if (q.resource && canonical(q.resource) !== this.resource) return this.#back(pending, { error: 'invalid_target', error_description: 'This server issues tokens for itself only' });
    const asked = String(q.scope || '').split(/\s+/).filter(Boolean);
    const scopes = asked.length ? ALL_SCOPES.filter((s) => asked.includes(s)) : [...ALL_SCOPES];
    if (!scopes.length) return this.#back(pending, { error: 'invalid_scope' });
    const id = crypto.randomBytes(24).toString('base64url');
    await this.#q('INSERT INTO pending (key, caller, client_id, client_name, redirect_uri, state, code_challenge, scopes, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      sha(id), String(caller).slice(0, 100), client.client_id, client.client_name, q.redirect_uri, pending.state, q.code_challenge, JSON.stringify(scopes), t + TTL.pending).run();
    return this.#emailPage(id, client.client_name, q.redirect_uri);
  }

  #emailPage(id, clientName, redirectUri, error) {
    return this.#page('Sign in', `<h1>Connect ${esc(clientName)} to your website</h1>
<p><strong>${esc(clientName)}</strong> (it will return to <code>${esc(new URL(redirectUri).host)}</code>) is asking to work on your website for you.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/authorize/email"><input type="hidden" name="request" value="${esc(id)}">
<label>The email address of your account<input type="email" name="email" autocomplete="email" autofocus required maxlength="254"></label>
<button type="submit">Send me a code</button></form>
<p class="note">We mail a code to that address. Type it on the next page.</p>`);
  }

  #codePage(id, clientName, error) {
    return this.#page('Sign in', `<h1>Type the code we mailed you</h1>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<p>If an account uses the address you gave, a mail with a code of eight digits is on its way to it. It may take a minute.</p>
<form method="post" action="/authorize/code"><input type="hidden" name="request" value="${esc(id)}">
<label>The code<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" autofocus required maxlength="20"></label>
<button type="submit">Continue</button></form>
<p class="note">The code works once, for ten minutes, on this page only, to connect ${esc(clientName)}. Never type it anywhere else. No mail? Check the address, and start again from your assistant.</p>`);
  }

  // The address step. The answer is the same page whether an account has the
  // address or not; only an address that is no address at all is sent back.
  async email(request) {
    let form;
    try { form = await readForm(request); } catch (e) { if (e instanceof OAuthError) return this.#fail('The form that was sent is not one this page makes.', e.status); throw e; }
    // All the server's mail in one minute: past mail-per-minute, no code goes
    // out, and the page says so. That bounds what the mail service is asked
    // for. A place in the minute is taken here, with no wait between the look
    // and the taking, so that requests at the same moment cannot all see room;
    // it is given back on every way out that sends nothing.
    let t = this.#seconds();
    if (t - this.mailMinute.start >= 60) this.mailMinute = { start: t, n: 0 };
    if (this.mailMinute.n >= this.limits.mailPerMinute) return this.#fail('The server cannot send sign-in codes just now. Wait a few minutes and start again from your assistant.', 503, 60);
    this.mailMinute.n += 1;
    const minute = this.mailMinute;
    let sent = false;
    try {
      await this.#sweep();
      const p = await this.#pending(form.request);
      if (!p || p.account) return this.#fail('This sign-in page has expired.');
      const address = normalEmail(form.email);
      if (!validEmail(address)) return this.#emailPage(form.request, p.client_name, p.redirect_uri, 'That is not an email address.');
      t = this.#seconds();
      // Each limit is one conditional write, so that two requests at once
      // cannot both find room: the sign-in's own count of codes asked for...
      const counted = await this.#q('UPDATE pending SET sends = sends + 1 WHERE key = ? AND account IS NULL AND sends < ? RETURNING sends', p.key, SENDS).first();
      if (!counted) { await this.#q('DELETE FROM pending WHERE key = ?', p.key).run(); return this.#fail('Too many codes were asked for on this sign-in. Start again from your assistant.', 429); }
      // ...and the address's codes in the hour: a place is taken only if the
      // count is under the limit when it is written.
      const emailHash = sha(address);
      const place = await this.#q('INSERT INTO mail_sent (email_hash, at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM mail_sent WHERE email_hash = ? AND at >= ?) < ?', emailHash, t, emailHash, t - 3600, this.limits.mailPerAddress).run();
      const account = await this.#q('SELECT id, name FROM accounts WHERE email = ? AND ended IS NULL', address).first();
      const code = String(crypto.randomInt(0, 1e8)).padStart(8, '0');
      const send = Boolean(account) && place.meta.changes === 1;
      // A code is kept only where it went out; for an address no account has,
      // or one that had its codes for this hour, none will match.
      await this.#q('UPDATE pending SET email_hash = ?, code_hash = ?, code_expires = ?, code_account = ?, tries = 0 WHERE key = ?',
        emailHash, send ? sha(`${p.key}:${code}`) : null, t + TTL.mailed, send ? account.id : null, p.key).run();
      if (send) {
        sent = true;
        // The page does not wait for the mail service: an answer that came
        // later for an address with an account would tell which ones have one.
        // A mail that fails is written in the log, and the client asks again.
        Promise.resolve().then(() => this.mailer.send({
          to: address,
          subject: `Your code to connect ${p.client_name} to your website`,
          text: [`Someone asked to connect ${p.client_name} to the website of ${account.name}.`, '', `If that was you, type this code on the page that asked for it: ${code.slice(0, 4)} ${code.slice(4)}`, '', 'It works once, for ten minutes. If it was not you, ignore this mail: nothing happens without the code.'].join('\n'),
        })).catch((e) => this.log({ level: 'error', error: `a sign-in code could not be mailed: ${e?.message || e}` }));
      } else if (account) this.log({ level: 'limit', limit: 'mail-per-address', note: 'A sign-in code was asked for an address that had its codes for this hour; none was sent.' });
      return this.#codePage(form.request, p.client_name);
    } finally {
      if (!sent && this.mailMinute === minute) this.mailMinute.n -= 1;
    }
  }

  async code(request) {
    let form;
    try { form = await readForm(request); } catch (e) { if (e instanceof OAuthError) return this.#fail('The form that was sent is not one this page makes.', e.status); throw e; }
    await this.#sweep();
    const p = await this.#pending(form.request);
    if (!p || p.account || !p.email_hash) return this.#fail('This sign-in page has expired.');
    const typed = String(form.code || '').replace(/\D/g, '');
    const good = p.code_hash && p.code_expires >= this.#seconds() && same(sha(`${p.key}:${typed}`), p.code_hash);
    if (!good) {
      const tried = await this.#q('UPDATE pending SET tries = tries + 1 WHERE key = ? RETURNING tries', p.key).first();
      if (!tried || tried.tries >= TRIES) { await this.#q('DELETE FROM pending WHERE key = ?', p.key).run(); return this.#fail('Too many wrong codes. Start again from your assistant.'); }
      return this.#codePage(form.request, p.client_name, 'That code is not right, or it has expired.');
    }
    const account = await this.account(p.code_account);
    const sites = account && !account.ended ? await this.sitesOf(account.id) : [];
    if (!sites.length) { await this.#q('DELETE FROM pending WHERE key = ?', p.key).run(); return this.#fail('Your account has no website yet.'); }
    const ticket = crypto.randomBytes(24).toString('base64url');
    // The code goes as it is used: of two requests with it, one goes on.
    const took = await this.#q('UPDATE pending SET account = ?, ticket = ?, code_hash = NULL, expires = ? WHERE key = ? AND code_hash = ? AND tries < ?', account.id, sha(ticket), this.#seconds() + TTL.pending, p.key, p.code_hash, TRIES).run();
    if (took.meta.changes !== 1) return this.#fail('This sign-in page has expired.');
    const scopes = JSON.parse(p.scopes);
    const rights = ALL_SCOPES.filter((s) => scopes.includes(s) || s === 'site:read');
    return this.#page('Allow access', `<h1>Allow ${esc(p.client_name)} to work on your website?</h1>
<form method="post" action="/authorize/decision"><input type="hidden" name="request" value="${esc(form.request)}"><input type="hidden" name="ticket" value="${esc(ticket)}">
<p><strong>Which website</strong></p>
${sites.map((s, i) => `<label><input type="radio" name="site" value="${esc(s.id)}"${i === 0 ? ' checked' : ''} required> ${esc(s.name)}</label>`).join('')}
<p><strong>What it may do</strong></p>
${rights.map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}" checked${s === 'site:read' ? ' disabled' : ''}> ${esc(SCOPE_WORDS[s])}</label>`).join('')}
<p class="note">It can work on this one website only. You can cut it off at any time; ask the studio. It will return to <code>${esc(new URL(p.redirect_uri).host)}</code>.</p>
<button type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny" class="quiet">Cancel</button></form>`, 200, {}, formSource(p.redirect_uri));
  }

  async decide(request) {
    let form;
    try { form = await readForm(request, { multi: ['scope'] }); } catch (e) { if (e instanceof OAuthError) return this.#fail('The form that was sent is not one this page makes.', e.status); throw e; }
    await this.#sweep();
    const p = await this.#pending(form.request);
    // The ticket was shown only on the page that followed a correct code, so a
    // request forged from another site cannot carry it.
    if (!p || !p.account || !p.ticket || typeof form.ticket !== 'string' || !same(p.ticket, sha(form.ticket))) return this.#fail('This page has expired.');
    // The sign-in ends here, whatever is decided; of two decisions, one counts.
    const ended = await this.#q('DELETE FROM pending WHERE key = ? AND ticket = ?', p.key, p.ticket).run();
    if (ended.meta.changes !== 1) return this.#fail('This page has expired.');
    if (form.decision !== 'allow') return this.#back(p, { error: 'access_denied' });
    if (typeof form.site !== 'string' || !(await this.sites.owns(p.account, form.site))) return this.#fail('That website does not belong to your account.', 403);
    const allowed = JSON.parse(p.scopes);
    const scopes = ['site:read', ...(form.scope || []).filter((s) => allowed.includes(s) && ALL_SCOPES.includes(s))];
    const code = random('ac');
    await this.#q('INSERT INTO codes (hash, client_id, client_name, redirect_uri, code_challenge, account, site, scopes, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      sha(code), p.client_id, p.client_name, p.redirect_uri, p.code_challenge, p.account, form.site, JSON.stringify([...new Set(scopes)]), this.#seconds() + TTL.code).run();
    return this.#back(p, { code });
  }

  // ---- the token endpoint -------------------------------------------------------------

  async token(request) {
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' } });
    try {
      if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') || '')) throw new OAuthError('invalid_request', 'The token endpoint takes a form-encoded body');
      const f = await readForm(request);
      await this.#sweep();
      if (f.resource && canonical(f.resource) !== this.resource) throw new OAuthError('invalid_target', 'This server issues tokens for itself only');
      if (f.grant_type === 'authorization_code') {
        const h = sha(f.code || '');
        const rec = await this.#q('SELECT * FROM codes WHERE hash = ?', h).first();
        if (!rec) throw new OAuthError('invalid_grant', 'Unknown code');
        if (rec.used) {
          // A code presented twice means it leaked: what it gave is taken back.
          if (rec.grant_id) await this.revokeGrant(rec.grant_id);
          throw new OAuthError('invalid_grant', 'The code was already used');
        }
        if (rec.expires < this.#seconds()) throw new OAuthError('invalid_grant', 'The code has expired');
        if (rec.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The code was issued to another client');
        if (rec.redirect_uri !== f.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
        if (!f.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(f.code_verifier) || crypto.createHash('sha256').update(f.code_verifier).digest('base64url') !== rec.code_challenge) throw new OAuthError('invalid_grant', 'The PKCE verifier does not match');
        const { grant, statement } = await this.#grantStatements({ account: rec.account, site: rec.site, scopes: JSON.parse(rec.scopes), client: { client_id: rec.client_id, client_name: rec.client_name } });
        const { out, statements } = this.#tokenStatements(grant);
        // The code is used in the same step as the grant is made: of two
        // requests with it, one gets a grant, and the other finds it used.
        const [used] = await this.db.batch([this.#q('UPDATE codes SET used = ?, grant_id = ? WHERE hash = ? AND used IS NULL', this.#seconds(), grant.id, h), statement, ...statements]);
        if (used.meta.changes !== 1) { await this.revokeGrant(grant.id); throw new OAuthError('invalid_grant', 'The code was already used'); }
        return reply(200, out);
      }
      if (f.grant_type === 'refresh_token') {
        const h = sha(f.refresh_token || '');
        const rec = await this.#q('SELECT * FROM refresh WHERE hash = ?', h).first();
        if (!rec) throw new OAuthError('invalid_grant', 'Unknown refresh token');
        if (rec.used) {
          // A replaced refresh token coming back means two parties hold it: cut the grant off.
          await this.revokeGrant(rec.grant_id);
          throw new OAuthError('invalid_grant', 'The refresh token was already used');
        }
        const grant = grantOf(await this.#q('SELECT * FROM grants WHERE id = ?', rec.grant_id).first());
        if (!grant || grant.revoked || rec.expires < this.#seconds()) throw new OAuthError('invalid_grant', 'The refresh token is no longer valid');
        if (grant.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
        // The site must still be the account's, and the account open. A
        // database that does not answer is an error of the server's, which
        // leaves the grant as it is.
        const acct = await this.account(grant.account);
        if (!acct || acct.ended || !(await this.sites.owns(grant.account, grant.site))) { await this.revokeGrant(grant.id); throw new OAuthError('invalid_grant', 'The grant no longer holds'); }
        const client = clientOf(await this.#q('SELECT * FROM clients WHERE client_id = ?', grant.client_id).first()) || { redirect_uris: [] };
        if (keepsRefreshToken(client)) {
          const { out, statements } = this.#tokenStatements(grant, { keepRefresh: f.refresh_token });
          await this.db.batch([this.#q('UPDATE refresh SET expires = ? WHERE hash = ?', this.#seconds() + TTL.refresh, h), ...statements]);
          return reply(200, out);
        }
        const { out, statements } = this.#tokenStatements(grant);
        const [used] = await this.db.batch([this.#q('UPDATE refresh SET used = ? WHERE hash = ? AND used IS NULL', this.#seconds(), h), ...statements]);
        if (used.meta.changes !== 1) { await this.revokeGrant(grant.id); throw new OAuthError('invalid_grant', 'The refresh token was already used'); }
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
      return reply(201, await this.register(body));
    } catch (e) {
      if (e instanceof OAuthError) return reply(e.status, { error: e.code, error_description: e.message });
      throw e;
    }
  }

  async revocation(request) {
    let f;
    try { f = await readForm(request); } catch (e) { if (e instanceof OAuthError) return new Response(JSON.stringify({ error: e.code, error_description: e.message }), { status: e.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); throw e; }
    const h = sha(f.token || '');
    const refresh = await this.#q('SELECT grant_id FROM refresh WHERE hash = ?', h).first();
    if (refresh) await this.revokeGrant(refresh.grant_id);
    else await this.#q('DELETE FROM access WHERE hash = ?', h).run();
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
