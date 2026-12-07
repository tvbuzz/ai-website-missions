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
//     the specification keeps for older clients), clients that hold a secret
//     or sign an assertion besides PKCE (client-auth.js: Gemini Enterprise,
//     the Gemini app with a client ID and secret typed in, ChatGPT by its
//     identity document), and revocation.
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
// What this sign-in has in common with the brief interview's (../../brief-chat/src/signin.js).
import {
  TTL as BASE_TTL, UNUSED_FOR, REDIRECTS_MOST, STATE_MOST, TRIES, FORM_MOST,
  sha, random, esc, label, canonical, same, OAuthError, formSource, validRedirect, redirectMatches, keepsRefreshToken,
  readText, readForm, oauthAnswer, jsonReply, tokenAnswer, resourceMetadata, serverMetadata, bearerChallenge,
  checkRegistration, registrationAnswer, readTokenRequest, checkCode, signInPage, failPage, backTo,
} from './oauth.js';
import { presented, checkSecret, checkAssertion, documentKeys, AUTH_METHODS, SECRET_METHODS, ASSERTION_ALGS } from './client-auth.js';

export const ALL_SCOPES = ['site:read', 'site:write', 'site:publish'];
// Scopes that ask how to sign in, not for a right on the site (see authorize).
const SIGN_IN_SCOPES = ['offline_access', 'openid', 'email', 'profile'];
const SCOPE_WORDS = {
  'site:read': 'Read your site: pages, posts, pictures, settings and history',
  'site:write': 'Change the draft of your site (nothing public changes)',
  'site:publish': 'Publish: make a checked draft public, and take a publish back',
};
// The shared spans (oauth.js), and a mailed code's and a client document's.
// An assistant that registered, or whose identity document was read, and that
// holds no grant a day later (UNUSED_FOR) never finished connecting: its record
// goes. TRIES wrong tries of a mailed code end a sign-in; SENDS codes may be
// asked for on one.
// The keys an identity document names are read again after keys, or, when an
// assertion does not match them, after keysRetry (the client may have changed
// its key).
const TTL = { ...BASE_TTL, mailed: 600, clientDoc: 3600, keys: 3600, keysRetry: 300 };
const SENDS = 3;

// An address as it is kept and compared: no spaces at the ends, lower case.
export const normalEmail = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const validEmail = (s) => s.length <= 254 && EMAIL.test(s);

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
    this.keysFailed = new Map();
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
      this.#q('DELETE FROM assertions WHERE expires < ?', t),
      this.#q('DELETE FROM client_auth WHERE client_id NOT IN (SELECT client_id FROM clients)'),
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
  // The account whose sign-in codes go to this address, ended or not: an address is one
  // account's at most.
  async accountWithEmail(email) {
    const address = normalEmail(email);
    if (!validEmail(address)) return null;
    return (await this.#q('SELECT id, name, email, created, ended FROM accounts WHERE email = ?', address).first()) || null;
  }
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
  // A client the studio made (kind 'static') waits for its first sign-in as long as it takes.
  async #trimClients() {
    const t = this.#seconds();
    const unused = "kind != 'static' AND client_id NOT IN (SELECT client_id FROM grants)";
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
    // A document read before, which cannot be read just now, stands for up to
    // a day from its last reading, so that a short fault at the client's host
    // does not end its connections; past that, the client is not known.
    let doc;
    try { doc = await this.fetchDocument(clientId); } catch { return known && known.fetched > this.#seconds() - UNUSED_FOR ? known : null; }
    if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return null;
    if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.length > 20 || !doc.redirect_uris.every((r) => typeof r === 'string' && r.length < 500 && validRedirect(r)) || doc.redirect_uris.join('').length > REDIRECTS_MOST) return null;
    // A public client with PKCE (none, the default), or one that signs an
    // assertion with keys the document names (private_key_jwt, as ChatGPT may).
    // A secret cannot be published, so no secret method is taken here.
    const method = doc.token_endpoint_auth_method ?? 'none';
    let keys = null;
    if (method === 'private_key_jwt') { keys = documentKeys(doc); if (!keys) return null; } else if (method !== 'none') return null;
    const client = { client_id: clientId, kind: 'document', client_name: label(doc.client_name) || new URL(clientId).hostname, redirect_uris: doc.redirect_uris, fetched: this.#seconds(), created: known?.created ?? this.#seconds() };
    if (!known) await this.#trimClients();
    await this.db.batch([
      this.#q(`INSERT INTO clients (client_id, kind, client_name, redirect_uris, created, fetched) VALUES (?, 'document', ?, ?, ?, ?)
      ON CONFLICT (client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris = excluded.redirect_uris, fetched = excluded.fetched`, clientId, client.client_name, JSON.stringify(client.redirect_uris), client.created, client.fetched),
      keys
        ? this.#q(`INSERT INTO client_auth (client_id, method, jwks_uri, jwks, keys_fetched) VALUES (?, 'private_key_jwt', ?, ?, ?)
      ON CONFLICT (client_id) DO UPDATE SET method = excluded.method, jwks_uri = excluded.jwks_uri, jwks = excluded.jwks, keys_fetched = excluded.keys_fetched`, clientId, keys.jwks_uri, keys.jwks ? JSON.stringify(keys.jwks) : null, keys.jwks ? this.#seconds() : null)
        : this.#q('DELETE FROM client_auth WHERE client_id = ?', clientId),
    ]);
    return client;
  }

  async register(body) {
    const client = checkRegistration(body, { secretMethods: SECRET_METHODS });
    const t = this.#seconds();
    // Assistants register afresh on each new connection. Registrations that
    // never led to a grant are bounded by #trimClients.
    await this.#trimClients();
    const secret = client.token_endpoint_auth_method === 'none' ? null : random('cs');
    await this.db.batch([
      this.#q("INSERT INTO clients (client_id, kind, client_name, redirect_uris, created) VALUES (?, 'registered', ?, ?, ?)", client.client_id, client.client_name, JSON.stringify(client.redirect_uris), t),
      ...(secret ? [this.#q('INSERT INTO client_auth (client_id, method, secret_hash) VALUES (?, ?, ?)', client.client_id, client.token_endpoint_auth_method, sha(secret))] : []),
    ]);
    return registrationAnswer(client, t, secret);
  }

  // A client the studio makes by hand, for an assistant that cannot register
  // itself or that is set up with a client ID and secret typed in: Gemini
  // Enterprise's custom MCP server, the Gemini app's "Advanced features",
  // ChatGPT's predefined client. Its secret is shown here once and kept only
  // as a hash. It is not let go for want of a grant (#trimClients). Its
  // secret may be sent either way (client-auth.js), whichever is named here.
  async registerStatic({ name, redirect_uris: uris, method = 'client_secret_basic' }) {
    if (!SECRET_METHODS.includes(method)) throw new Error(`The method is one of ${SECRET_METHODS.join(', ')}`);
    const client = checkRegistration({ client_name: name, redirect_uris: uris, token_endpoint_auth_method: method }, { secretMethods: SECRET_METHODS });
    const secret = random('cs');
    const t = this.#seconds();
    await this.db.batch([
      this.#q("INSERT INTO clients (client_id, kind, client_name, redirect_uris, created) VALUES (?, 'static', ?, ?, ?)", client.client_id, client.client_name, JSON.stringify(client.redirect_uris), t),
      this.#q('INSERT INTO client_auth (client_id, method, secret_hash) VALUES (?, ?, ?)', client.client_id, method, sha(secret)),
    ]);
    return registrationAnswer(client, t, secret);
  }

  // The client a token request is from, proven as its records ask: a secret
  // (Basic or in the form), a signed assertion, or, for a public client,
  // its id alone (PKCE, checked with the code, proves the rest). Throws
  // invalid_client (401) when the proof is missing or wrong.
  async #authenticate(request, f) {
    try { return await this.#authenticateClient(request, f); } catch (e) {
      // RFC 6749 5.2: a client that tried HTTP Basic is told so in the answer.
      if (e instanceof OAuthError && e.status === 401 && /^Basic\b/i.test(request.headers.get('authorization') || '')) e.challenge = 'Basic realm="token"';
      throw e;
    }
  }
  async #authenticateClient(request, f) {
    const p = presented(request, f);
    if (typeof p.clientId !== 'string' || !p.clientId) throw new OAuthError('invalid_request', 'The request names no client');
    // The client must be one this server knows now: its record, and so how it
    // proves itself, is never taken as gone (a record let go is not a public
    // client). An identity document read too long ago is read again here, so
    // a key it drops, or a change of method, holds at the next refresh.
    if (!(await this.client(p.clientId))) throw new OAuthError('invalid_client', 'This server does not know that client', 401);
    const how = await this.#q('SELECT * FROM client_auth WHERE client_id = ?', p.clientId).first();
    // A public client: PKCE (with the code) proves it. A secret or an
    // assertion from one is a mistake of the client's, and is refused rather
    // than passed over.
    if (!how) {
      if (p.assertion || (p.secret != null && p.secret !== '')) throw new OAuthError('invalid_client', 'This client is a public one: it proves itself by PKCE alone', 401);
      return p.clientId;
    }
    if (SECRET_METHODS.includes(how.method)) {
      if (p.assertion) throw new OAuthError('invalid_client', 'This client proves itself with its secret', 401);
      checkSecret(p.secret, how.secret_hash, p.via);
      return p.clientId;
    }
    if (how.method === 'private_key_jwt') {
      const t = this.#seconds();
      // The issuer, as RFC 7523bis asks; and the token endpoint, as RFC 7523
      // had it, since what ChatGPT signs could not be read. One audience only.
      const audiences = [this.issuer, `${this.issuer}/token`];
      const check = (jwks) => checkAssertion({ assertion: p.assertion, assertionType: p.assertionType, clientId: p.clientId, jwks, audiences, nowSeconds: t });
      let keys = how.jwks ? JSON.parse(how.jwks) : null;
      const stale = !keys || (how.jwks_uri && (how.keys_fetched || 0) < t - TTL.keys);
      if (stale) keys = await this.#fetchKeys(how) ?? keys;
      let ok;
      try { ok = check(keys); } catch (e) {
        // The client may have changed its key: its published set is read again, at most every few minutes.
        if (!e.keys || !how.jwks_uri || stale || (how.keys_fetched || 0) >= t - TTL.keysRetry) throw e;
        ok = check(await this.#fetchKeys(how));
      }
      // Each assertion is taken once: one shown again was copied.
      const spent = await this.#q('INSERT INTO assertions (key, expires) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', sha(`${p.clientId}\n${ok.jti}`), ok.expires).run();
      if (spent.meta.changes !== 1) throw new OAuthError('invalid_client', 'The client assertion was already used', 401);
      return p.clientId;
    }
    throw new OAuthError('invalid_client', 'The client could not be authenticated', 401);
  }

  // The key set at a client's jwks_uri, kept for TTL.keys; null if it cannot be read.
  // A set that could not be read is not asked for again for a minute, by this
  // process: a slow or failing host costs one wait a minute, not one a request.
  async #fetchKeys(how) {
    if (!how.jwks_uri) return null;
    const t = this.#seconds();
    if ((this.keysFailed.get(how.client_id) || 0) > t - 60) return null;
    let jwks;
    try { jwks = await this.fetchDocument(how.jwks_uri); } catch { jwks = null; }
    if (!jwks || !Array.isArray(jwks.keys) || JSON.stringify(jwks).length > 16 * 1024) {
      this.keysFailed.set(how.client_id, t);
      if (this.keysFailed.size > 1000) this.keysFailed.delete(this.keysFailed.keys().next().value);
      return null;
    }
    this.keysFailed.delete(how.client_id);
    await this.#q('UPDATE client_auth SET jwks = ?, keys_fetched = ? WHERE client_id = ?', JSON.stringify(jwks), this.#seconds(), how.client_id).run();
    return jwks;
  }

  // ---- metadata -----------------------------------------------------------------

  protectedResourceMetadata() {
    return resourceMetadata({ resource: this.resource, issuer: this.issuer, scopes: ALL_SCOPES, name: 'Website control' });
  }
  authorizationServerMetadata() {
    return serverMetadata({ issuer: this.issuer, scopes: ALL_SCOPES, clientDocuments: true, authMethods: AUTH_METHODS, assertionAlgs: ASSERTION_ALGS });
  }
  challenge({ error, scope, description } = {}) {
    return bearerChallenge({ issuer: this.issuer, error, scope: scope || ALL_SCOPES.join(' '), description });
  }

  // ---- the browser steps -----------------------------------------------------------

  // The pages' frame, and the way back to the assistant, are the shared ones (oauth.js).
  #page(title, inner, status = 200, extra = {}, formTo = null) { return signInPage(title, inner, { status, extra, formTo }); }
  #fail(message, status = 400, retryAfter) { return failPage(message, status, retryAfter); }
  #back(pending, params) { return backTo(pending, params, this.issuer); }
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
    // The rights asked for; a scope this server does not know is passed over.
    // Asking only for scopes that say how to sign in, not what to do, is the
    // same as asking for none: offline_access (Gemini Enterprise's way to ask
    // for a refresh token, which is given anyway), or openid, email and
    // profile, which ChatGPT asks for where they are offered. Every right is
    // then offered on the consent page, where the client chooses. Only
    // unknown rights and no known one is refused.
    const asked = String(q.scope || '').split(/\s+/).filter(Boolean);
    const known = ALL_SCOPES.filter((s) => asked.includes(s));
    const scopes = known.length || asked.every((s) => SIGN_IN_SCOPES.includes(s)) ? (known.length ? known : [...ALL_SCOPES]) : [];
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
    await this.#sweep();
    const p = await this.#pending(form.request);
    if (!p || p.account) return this.#fail('This sign-in page has expired.');
    const address = normalEmail(form.email);
    if (!validEmail(address)) return this.#emailPage(form.request, p.client_name, p.redirect_uri, 'That is not an email address.');
    let t = this.#seconds();
    // Each limit is one conditional write, so that two requests at once
    // cannot both find room: the sign-in's own count of codes asked for...
    const counted = await this.#q('UPDATE pending SET sends = sends + 1 WHERE key = ? AND account IS NULL AND sends < ? RETURNING sends', p.key, SENDS).first();
    if (!counted) { await this.#q('DELETE FROM pending WHERE key = ?', p.key).run(); return this.#fail('Too many codes were asked for on this sign-in. Start again from your assistant.', 429); }
    // All the server's mail in one minute: past mail-per-minute, no code
    // goes out, and the page says so. That bounds what the mail service is
    // asked for. Every ask that got this far takes a place, whether a mail
    // will go or not, and none is given back: so the count, and the answer,
    // are the same for an address an account has and for one none has, and
    // a request with no sign-in under way takes no place at all. The look
    // and the taking have no wait between them, so that requests at the
    // same moment cannot all see room.
    t = this.#seconds();
    if (t - this.mailMinute.start >= 60) this.mailMinute = { start: t, n: 0 };
    if (this.mailMinute.n >= this.limits.mailPerMinute) return this.#fail('The server cannot send sign-in codes just now. Wait a few minutes and start again from your assistant.', 503, 60);
    this.mailMinute.n += 1;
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
    const reply = (status, body) => jsonReply(status, body, tokenAnswer);
    try {
      const f = await readTokenRequest(request, this.resource);
      await this.#sweep();
      if (!['authorization_code', 'refresh_token'].includes(f.grant_type)) throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are offered');
      // From here on, the client is the one its proof names.
      f.client_id = await this.#authenticate(request, f);
      if (f.grant_type === 'authorization_code') {
        const h = sha(f.code || '');
        const rec = await this.#q('SELECT * FROM codes WHERE hash = ?', h).first();
        if (!rec) throw new OAuthError('invalid_grant', 'Unknown code');
        if (rec.used) {
          // A code presented twice means it leaked: what it gave is taken back.
          if (rec.grant_id) await this.revokeGrant(rec.grant_id);
          throw new OAuthError('invalid_grant', 'The code was already used');
        }
        checkCode(rec, f, this.#seconds());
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
        // Kept, not replaced: for Google's return addresses (oauth.js), and for a
        // client that proves itself at every refresh, whose refresh token is
        // worth nothing without that proof (the specification asks for a new
        // one each time of a public client only).
        const proves = Boolean(await this.#q('SELECT 1 AS yes FROM client_auth WHERE client_id = ?', grant.client_id).first());
        if (keepsRefreshToken(client) || proves) {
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
    } catch (e) { return oauthAnswer(e, { ...tokenAnswer, ...(e?.challenge ? { 'www-authenticate': e.challenge } : {}) }); }
  }

  async registration(request) {
    try {
      let body;
      try { body = JSON.parse(await readText(request, FORM_MOST)); } catch (e) { if (e instanceof OAuthError) throw e; throw new OAuthError('invalid_client_metadata', 'The registration must be JSON'); }
      return jsonReply(201, await this.register(body));
    } catch (e) { return oauthAnswer(e); }
  }

  async revocation(request) {
    let f;
    try { f = await readForm(request); } catch (e) { return oauthAnswer(e); }
    const h = sha(f.token || '');
    const refresh = await this.#q('SELECT grant_id FROM refresh WHERE hash = ?', h).first();
    if (refresh) await this.revokeGrant(refresh.grant_id);
    else await this.#q('DELETE FROM access WHERE hash = ?', h).run();
    return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
  }
}

