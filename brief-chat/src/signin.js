// Sign-in: how an assistant (Claude, ChatGPT, Gemini) connects to the brief interview.
//
// None of the three can send a fixed code of ours with each request: they sign in with
// OAuth 2.1, as a remote MCP server asks. So this server is its own sign-in server, by the
// same flow and the same rules as site control's (mcp-server/src/auth.js on its own branch):
//   - the protected resource's metadata (RFC 9728), named in every 401's WWW-Authenticate;
//   - the authorization server's metadata (RFC 8414), the authorization-code flow with PKCE
//     (S256 only), refresh tokens, dynamic client registration and revocation;
//   - the same limits: a sign-in lasts ten minutes, five wrong tries end it, a code is used
//     once, a token is stored only as its SHA-256, a replaced refresh token shown again cuts
//     the grant off, and Google's assistant keeps its refresh token as it asks.
// The one difference is how a person proves who they are. Site control mails a code to the
// address of an account. Here there are no accounts: a person has the code the decision-maker
// or the team gave them, and types it once, on the sign-in page, never into a chat.
//
// An invitation works once. On first use it is spent, and the page shows the person a code of
// their own, which only they have seen, for connecting another assistant later. So a code that
// passed through the decision-maker's chat is worth nothing once its person has signed in, and
// a person who finds it spent knows someone else used it. The token names the intake and the
// person, and nothing in a request can name another.
//
// What the two servers have in common is one module, site control's oauth.js: the metadata,
// the redirect rules, registration, the token request and the code's checks, the pages' frame.
// Only the way a person proves who they are, and where the records are kept, are this file's.
//
// What the specification asks of a server rests on the team's earlier reading: its site is out
// of reach from here. Client identity documents (the address-as-client-id way) are not taken:
// all three assistants fall back to registration, and taking them would mean fetching pages.
import crypto from 'node:crypto';
import { newCode } from './store.js';
import {
  TTL, TRIES, STATE_MOST, UNUSED_FOR,
  sha, random, esc, canonical, same, OAuthError, formSource, redirectMatches, keepsRefreshToken,
  readForm, readRegistration, registrationAnswer, readTokenRequest, checkCode, oauthAnswer, jsonReply, tokenAnswer,
  resourceMetadata, serverMetadata, bearerChallenge, signInPage, failPage, backTo,
} from '../../mcp-server/src/oauth.js';

export const SCOPE = 'brief';
const LIMITS = { clientsUnused: 500, pendingPerCaller: 5, pendingAll: 200 };
// The answers of the machine steps are read from any page: an assistant's own may ask.
const ANY = { 'access-control-allow-origin': '*' };

// store: the intake store (store.js); issuer: this server's own fixed address, never a
// request's; intakes: { whoIs(grant) -> { label, role } | null, signedIn(grant, clientName) }.
export class SignIn {
  constructor({ store, issuer, intakes, now = () => Date.now(), limits = {} }) {
    this.store = store;
    this.issuer = issuer.replace(/\/$/, '');
    this.resource = `${this.issuer}/mcp`;
    this.intakes = intakes;
    this.now = now;
    this.limits = { ...LIMITS, ...limits };
  }

  #t() { return Math.floor(this.now() / 1000); }
  // All sign-in records are one document, read, changed and written in one step with no wait
  // between (store.signin), so two requests cannot both take one code.
  #state(change) { return this.store.signin((s) => { this.#sweep(s); return change(s); }); }
  #sweep(s) {
    const t = this.#t();
    for (const k of ['pending', 'codes', 'access', 'refresh']) {
      s[k] ??= {};
      for (const [h, r] of Object.entries(s[k])) if (r.expires < t - (k === 'codes' ? 86400 : 0)) delete s[k][h];
    }
    s.clients ??= {};
    s.grants ??= {};
    const used = new Set(Object.values(s.grants).map((g) => g.client_id));
    for (const [id, c] of Object.entries(s.clients)) if (!used.has(id) && c.created < t - UNUSED_FOR) delete s.clients[id];
  }

  // ---- metadata -----------------------------------------------------------------------------
  protectedResourceMetadata() {
    return resourceMetadata({ resource: this.resource, issuer: this.issuer, scopes: [SCOPE], name: 'Website brief interview' });
  }
  authorizationServerMetadata() {
    return serverMetadata({ issuer: this.issuer, scopes: [SCOPE] });
  }
  challenge({ error } = {}) {
    return bearerChallenge({ issuer: this.issuer, error, scope: SCOPE });
  }

  // ---- tokens ---------------------------------------------------------------------------------
  // The check every request to /mcp passes. Returns { intake, person, grant } or null.
  verify(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    return this.#state((s) => {
      const a = s.access[sha(token)];
      const g = a && a.expires >= this.#t() ? s.grants[a.grant_id] : null;
      if (!g || g.revoked || g.resource !== this.resource) return null;
      return { intake: g.intake, person: g.person, grant: g.id, through: g.client_name };
    });
  }

  // Every grant of one person ends: for a withdrawn person, or a code they say was misused.
  revokePerson(intake, person) {
    this.#state((s) => {
      for (const g of Object.values(s.grants)) if (g.intake === intake && g.person === person && !g.revoked) this.#revoke(s, g.id);
    });
  }
  #revoke(s, id) {
    const g = s.grants[id];
    if (!g || g.revoked) return false;
    g.revoked = new Date(this.now()).toISOString();
    for (const k of ['access', 'refresh']) for (const [h, r] of Object.entries(s[k])) if (r.grant_id === id) delete s[k][h];
    return true;
  }
  #tokens(s, grantId, { keepRefresh } = {}) {
    const access = random('at');
    s.access[sha(access)] = { grant_id: grantId, expires: this.#t() + TTL.access };
    const out = { access_token: access, token_type: 'Bearer', expires_in: TTL.access, scope: SCOPE };
    if (keepRefresh) out.refresh_token = keepRefresh;
    else { const r = random('rt'); s.refresh[sha(r)] = { grant_id: grantId, expires: this.#t() + TTL.refresh }; out.refresh_token = r; }
    return out;
  }

  // ---- the browser steps --------------------------------------------------------------------
  #page(title, inner, status = 200, formTo = null) { return signInPage(title, inner, { status, formTo }); }
  #fail(message, status = 400) { return failPage(message, status); }
  #back(p, params) { return backTo(p, params, this.issuer); }
  #codePage(id, clientName, error) {
    return this.#page('Sign in', `<h1>Connect ${esc(clientName)} to your website brief</h1>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/authorize/code"><input type="hidden" name="request" value="${esc(id)}">
<label>The code you were given<input type="text" name="code" autocomplete="off" autofocus required maxlength="100"></label>
<button type="submit">Continue</button></form>
<p class="note">Type it here only, never into a chat. An invitation works once: after that, this page gives you a code of your own.</p>`);
  }

  authorize(request, { caller = 'unknown' } = {}) {
    const q = Object.fromEntries(new URL(request.url).searchParams);
    const t = this.#t();
    const out = this.#state((s) => {
      const pend = Object.values(s.pending);
      if (pend.filter((p) => p.caller === caller).length >= this.limits.pendingPerCaller) return { fail: ['Too many sign-ins from this address are under way. Finish one, or wait ten minutes.', 429] };
      if (pend.length >= this.limits.pendingAll) return { fail: ['Too many sign-ins are under way on this server just now. Wait a few minutes.', 503] };
      const client = typeof q.client_id === 'string' ? s.clients[q.client_id] : null;
      if (!client) return { fail: ['The assistant that sent you here is not known to this server.'] };
      if (!q.redirect_uri || !client.redirect_uris.some((r) => redirectMatches(r, q.redirect_uri))) return { fail: ['The assistant asked to be sent back to an address it has not registered.'] };
      if (q.state != null && q.state.length > STATE_MOST) return { fail: ['The assistant sent a sign-in request that is too long.'] };
      const p = { client_id: q.client_id, client_name: client.client_name, redirect_uri: q.redirect_uri, state: q.state ?? null };
      if (q.response_type !== 'code') return { back: [p, { error: 'unsupported_response_type' }] };
      if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return { back: [p, { error: 'invalid_request', error_description: 'PKCE with S256 is required' }] };
      if (q.resource && canonical(q.resource) !== this.resource) return { back: [p, { error: 'invalid_target', error_description: 'This server issues tokens for itself only' }] };
      const id = crypto.randomBytes(24).toString('base64url');
      s.pending[sha(id)] = { ...p, caller: String(caller).slice(0, 100), code_challenge: q.code_challenge, tries: 0, expires: t + TTL.pending };
      return { page: [id, client.client_name] };
    });
    if (out.fail) return this.#fail(...out.fail);
    if (out.back) return this.#back(...out.back);
    return this.#codePage(...out.page);
  }

  // The code step: an invitation (spent here, and swapped for the person's own code) or the
  // person's own code. Then the page asks whether to allow the assistant.
  async code(request) {
    let form;
    try { form = await readForm(request); } catch { return this.#fail('The form that was sent is not one this page makes.'); }
    const typed = typeof form.code === 'string' ? form.code.trim() : '';
    const out = this.#state((s) => {
      const key = typeof form.request === 'string' && form.request.length <= 100 ? sha(form.request) : null;
      const p = key && s.pending[key];
      if (!p || p.person) return { fail: 'This sign-in page has expired.' };
      const found = this.store.takeCode(typed, () => newCode());
      if (!found.grant) {
        p.tries += 1;
        if (p.tries >= TRIES) { delete s.pending[key]; return { fail: 'Too many wrong codes. Start again from your assistant.' }; }
        return { again: [p.client_name, found.spent ? 'That invitation has been used already. If it was not you who used it, tell the person who invited you: they can withdraw it and invite you again.' : 'That code is not right.'] };
      }
      const who = this.intakes.whoIs(found.grant);
      if (!who) { delete s.pending[key]; return { fail: 'That code no longer names anyone in a brief.' }; }
      const ticket = crypto.randomBytes(24).toString('base64url');
      Object.assign(p, { intake: found.grant.intake, person: found.grant.person, ticket: sha(ticket), expires: this.#t() + TTL.pending });
      return { allow: { ticket, who, own: found.own, p } };
    });
    if (out.fail) return this.#fail(out.fail);
    if (out.again) return this.#codePage(form.request, ...out.again);
    const { ticket, who, own, p } = out.allow;
    return this.#page('Allow access', `<h1>Allow ${esc(p.client_name)} to take your part of the brief?</h1>
<p>The brief for <strong>${esc(who.label)}</strong>, where you answer as <strong>${esc(who.role)}</strong>. It will see and change your own answers only.</p>
${own ? `<p>Your invitation is now used up. This is your own code, for connecting another assistant later. It is shown once, here only: keep it somewhere safe and give it to nobody.</p><p class="own">${esc(own)}</p>` : ''}
<form method="post" action="/authorize/decision"><input type="hidden" name="request" value="${esc(form.request)}"><input type="hidden" name="ticket" value="${esc(ticket)}">
<button type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny" class="quiet">Cancel</button></form>
<p class="note">It will return to <code>${esc(new URL(p.redirect_uri).host)}</code>.</p>`, 200, formSource(p.redirect_uri));
  }

  async decide(request) {
    let form;
    try { form = await readForm(request); } catch { return this.#fail('The form that was sent is not one this page makes.'); }
    const out = this.#state((s) => {
      const key = typeof form.request === 'string' && form.request.length <= 100 ? sha(form.request) : null;
      const p = key && s.pending[key];
      if (!p || !p.person || typeof form.ticket !== 'string' || !same(p.ticket, sha(form.ticket))) return { fail: 'This page has expired.' };
      delete s.pending[key];
      if (form.decision !== 'allow') return { back: [p, { error: 'access_denied' }] };
      const code = random('ac');
      s.codes[sha(code)] = { client_id: p.client_id, client_name: p.client_name, redirect_uri: p.redirect_uri, code_challenge: p.code_challenge, intake: p.intake, person: p.person, expires: this.#t() + TTL.code };
      return { back: [p, { code }] };
    });
    if (out.fail) return this.#fail(out.fail);
    return this.#back(...out.back);
  }

  // ---- the machine steps --------------------------------------------------------------------
  async token(request) {
    const reply = (status, body) => jsonReply(status, body, { ...tokenAnswer, ...ANY });
    try {
      const f = await readTokenRequest(request, this.resource);
      const made = this.#state((s) => {
        if (f.grant_type === 'authorization_code') {
          const h = sha(f.code || '');
          const rec = s.codes[h];
          if (!rec) throw new OAuthError('invalid_grant', 'Unknown code');
          // A code shown twice leaked: what it gave is taken back.
          if (rec.used) { if (rec.grant_id) this.#revoke(s, rec.grant_id); throw new OAuthError('invalid_grant', 'The code was already used'); }
          checkCode(rec, f, this.#t());
          const id = `grant_${crypto.randomBytes(9).toString('base64url')}`;
          s.grants[id] = { id, intake: rec.intake, person: rec.person, client_id: rec.client_id, client_name: rec.client_name, resource: this.resource, created: new Date(this.now()).toISOString(), revoked: null };
          rec.used = this.#t();
          rec.grant_id = id;
          return { out: this.#tokens(s, id), grant: s.grants[id] };
        }
        if (f.grant_type === 'refresh_token') {
          const h = sha(f.refresh_token || '');
          const rec = s.refresh[h];
          if (!rec) throw new OAuthError('invalid_grant', 'Unknown refresh token');
          if (rec.used) { this.#revoke(s, rec.grant_id); throw new OAuthError('invalid_grant', 'The refresh token was already used'); }
          const g = s.grants[rec.grant_id];
          if (!g || g.revoked || rec.expires < this.#t()) throw new OAuthError('invalid_grant', 'The refresh token is no longer valid');
          if (g.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
          if (!this.intakes.whoIs(g)) { this.#revoke(s, g.id); throw new OAuthError('invalid_grant', 'The grant no longer holds'); }
          const client = s.clients[g.client_id] || { redirect_uris: [] };
          if (keepsRefreshToken(client)) { rec.expires = this.#t() + TTL.refresh; return { out: this.#tokens(s, g.id, { keepRefresh: f.refresh_token }) }; }
          rec.used = this.#t();
          return { out: this.#tokens(s, g.id) };
        }
        throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are offered');
      });
      if (made.grant) this.intakes.signedIn(made.grant);
      return reply(200, made.out);
    } catch (e) { return oauthAnswer(e, { ...tokenAnswer, ...ANY }); }
  }

  async registration(request) {
    try {
      const client = { ...(await readRegistration(request)), created: this.#t() };
      this.#state((s) => {
        // Registrations that never led to a grant are bounded: the oldest go first.
        const used = new Set(Object.values(s.grants).map((g) => g.client_id));
        const unused = Object.entries(s.clients).filter(([id]) => !used.has(id)).sort((a, b) => a[1].created - b[1].created);
        for (const [id] of unused.slice(0, Math.max(0, unused.length - this.limits.clientsUnused + 1))) delete s.clients[id];
        s.clients[client.client_id] = client;
      });
      return jsonReply(201, registrationAnswer(client, client.created), ANY);
    } catch (e) { return oauthAnswer(e, ANY); }
  }

  async revocation(request) {
    let f;
    try { f = await readForm(request); } catch { return new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400, headers: { 'content-type': 'application/json' } }); }
    this.#state((s) => {
      const h = sha(f.token || '');
      if (s.refresh[h]) this.#revoke(s, s.refresh[h].grant_id);
      else delete s.access[h];
    });
    return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
  }
}
