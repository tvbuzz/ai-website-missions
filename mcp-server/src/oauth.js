// The sign-in both of the team's MCP servers use: site control (auth.js) and
// the brief interview (../../brief-chat/src/signin.js). Each is its own OAuth
// 2.1 authorization server for the assistants (Claude, ChatGPT, Gemini), by the
// same flow and the same rules; they differ only in how a person proves who
// they are (a code mailed to an account's address; a code the team gave) and
// in where the records are kept (the database; the intake store). What is the
// same is here, once, so that a rule mended in one is mended in both:
//
//   - the metadata of the protected resource (RFC 9728) and of the
//     authorization server (RFC 8414), and the WWW-Authenticate challenge;
//   - which redirect addresses a registration may name and how one given at
//     sign-in must match it, and the registration's answer;
//   - the token request's form and target, and the checks on a code (once,
//     in time, for the client and the address it was issued to, and PKCE with
//     S256 only);
//   - which assistant keeps its refresh token when it uses it (Google's);
//   - how a client may prove itself at the token endpoint, where a server
//     takes more than PKCE alone (site control does: a secret, or a signed
//     assertion; the brief interview takes PKCE alone);
//   - the sign-in pages' frame: no script, no outside file, never inside
//     another site's page, and a form that leads only here or to the
//     assistant's own address;
//   - reading a request's body to a limit, and the answers in JSON.
import crypto from 'node:crypto';

// Seconds: an access token, a refresh token, a code, a sign-in under way.
export const TTL = { access: 3600, refresh: 30 * 24 * 3600, code: 300, pending: 600 };
// Wrong tries that end one sign-in under way.
export const TRIES = 5;
// The longest "state" an assistant may send, and the redirect addresses of one registration together.
export const STATE_MOST = 512;
export const REDIRECTS_MOST = 2000;
// A registration that led to no grant within a day may be let go.
export const UNUSED_FOR = 86400;
// The largest body a sign-in request may have.
export const FORM_MOST = 16 * 1024;
export const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

export const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const random = (prefix) => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A name to show, from text only: anything else (a list a thousand deep, say,
// whose String() needs the stack) is no name. Control characters and the ones
// that turn text around are taken out.
export const label = (s, max = 100) => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, max);
export const canonical = (u) => { try { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); } catch { return null; } };
// Two strings compared in a time that does not depend on where they differ.
export const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class OAuthError extends Error {
  constructor(code, description, status = 400) { super(description); this.code = code; this.status = status; }
}

// The source a page's form-action names for an assistant's return address:
// its origin for a web address, its scheme for an app's own (cursor:), and
// nothing for anything else.
export function formSource(uri) {
  try {
    const u = new URL(uri);
    const source = ['http:', 'https:'].includes(u.protocol) ? u.origin : u.protocol;
    return /^[a-z][a-z0-9+.-]*:(\/\/[a-z0-9.[\]:-]+)?$/i.test(source) ? source : null;
  } catch { return null; }
}

export function validRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK.test(u.hostname);
}

// A registered redirect address must match exactly. One exception, from the
// rules for apps on the user's own machine: on a loopback address the port may
// differ, because such an app listens on whatever port is free.
export function redirectMatches(registered, given) {
  if (registered === given) return true;
  try {
    const a = new URL(registered), b = new URL(given);
    if (a.protocol !== 'http:' || b.protocol !== 'http:' || !LOOPBACK.test(a.hostname) || !LOOPBACK.test(b.hostname)) return false;
    return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.hash;
  } catch { return false; }
}

// Google asks that a refresh token is not replaced when it is used: its
// guide for connected apps in the Gemini app says to "avoid rotating the
// Refresh Token" and to return the same one with a later expiry. Those apps
// come back through oauth-redirect(-sandbox, -test).googleusercontent.com.
// Gemini Enterprise comes back through vertexaisearch.cloud.google.com, and
// its page says nothing on rotation; it is held to Google's rule too, as the
// safer reading. The others expect a new one each time. So the rule goes by
// the client's return addresses.
const GOOGLE_RETURN = (u) => /^oauth-redirect(-sandbox|-test)?\.googleusercontent\.com$/.test(u.hostname) || (u.hostname === 'vertexaisearch.cloud.google.com' && u.pathname === '/oauth-redirect');
export const keepsRefreshToken = (client) => client.redirect_uris.length > 0 && client.redirect_uris.every((r) => { try { const u = new URL(r); return u.protocol === 'https:' && GOOGLE_RETURN(u); } catch { return false; } });

// ---- reading a request ---------------------------------------------------------

// The body as text, read as it comes and refused past `max` bytes.
export async function readText(request, max = FORM_MOST) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > max) throw new OAuthError('invalid_request', 'The request is too large', 413);
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const c of request.body) {
      size += c.byteLength;
      if (size > max) throw new OAuthError('invalid_request', 'The request is too large', 413);
      chunks.push(Buffer.from(c));
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

// A form's fields; a name in `multi` keeps every value it was given, as a list.
export async function readForm(request, { multi = [] } = {}) {
  const out = {};
  for (const [k, v] of new URLSearchParams(await readText(request))) { if (multi.includes(k)) (out[k] ||= []).push(v); else out[k] = v; }
  return out;
}

// ---- answers in JSON ------------------------------------------------------------

export const jsonReply = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
// An OAuthError as the answer the specification gives it; any other error goes on.
export function oauthAnswer(e, extra = {}) {
  if (e instanceof OAuthError) return jsonReply(e.status, { error: e.code, error_description: e.message }, extra);
  throw e;
}

// ---- metadata --------------------------------------------------------------------

export const resourceMetadata = ({ resource, issuer, scopes, name }) => ({ resource, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ['header'], resource_name: name });

// authMethods: how a client may prove itself at the token endpoint ('none' is
// PKCE alone); assertionAlgs: the signatures taken on a client's assertion,
// where 'private_key_jwt' is among the methods.
export function serverMetadata({ issuer: i, scopes, clientDocuments = false, authMethods = ['none'], assertionAlgs = [] }) {
  return {
    issuer: i, authorization_endpoint: `${i}/authorize`, token_endpoint: `${i}/token`, registration_endpoint: `${i}/register`, revocation_endpoint: `${i}/revoke`,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: authMethods, revocation_endpoint_auth_methods_supported: ['none'],
    ...(authMethods.includes('private_key_jwt') && assertionAlgs.length ? { token_endpoint_auth_signing_alg_values_supported: assertionAlgs } : {}),
    scopes_supported: [...scopes, 'offline_access'],
    ...(clientDocuments ? { client_id_metadata_document_supported: true } : {}),
    authorization_response_iss_parameter_supported: true,
  };
}

// What a 401 names: where the resource's metadata is, and the scope to ask for.
export function bearerChallenge({ issuer, scope, error, description }) {
  const parts = [`resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`];
  if (error) parts.unshift(`error="${error}"`);
  parts.push(`scope="${scope}"`);
  if (description) parts.push(`error_description="${description.replace(/["\\]/g, '')}"`);
  return `Bearer ${parts.join(', ')}`;
}

// ---- registration --------------------------------------------------------------------

// The fields of a registration that are kept, or the OAuthError that says what is wrong.
// secretMethods: the ways of proving itself with a secret that a registering
// client may ask for and be given (site control: client_secret_basic and
// client_secret_post). A client that asks for one gets it, and a secret; any
// other ask gets 'none' (PKCE alone), which the standard for registration lets
// a server answer in place of what was asked.
export function checkRegistration(body, { secretMethods = [] } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthError('invalid_client_metadata', 'The registration must be a JSON object');
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((r) => typeof r === 'string' && r.length < 500)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a list of 1 to 10 addresses');
  if (uris.join('').length > REDIRECTS_MOST) throw new OAuthError('invalid_redirect_uri', `The redirect addresses come to more than ${REDIRECTS_MOST} characters together`);
  if (!uris.every(validRedirect)) throw new OAuthError('invalid_redirect_uri', 'Each redirect address must be https, or http on localhost, without a fragment');
  if (body.grant_types !== undefined && (!Array.isArray(body.grant_types) || !body.grant_types.every((g) => typeof g === 'string') || !body.grant_types.includes('authorization_code'))) throw new OAuthError('invalid_client_metadata', 'Only the authorization_code grant (with refresh_token) is offered');
  const method = secretMethods.includes(body.token_endpoint_auth_method) ? body.token_endpoint_auth_method : 'none';
  return { client_id: `client_${crypto.randomBytes(12).toString('base64url')}`, client_name: label(body.client_name) || 'An assistant', redirect_uris: uris, token_endpoint_auth_method: method };
}

export async function readRegistration(request) {
  let body;
  try { body = JSON.parse(await readText(request)); } catch (e) { if (e instanceof OAuthError) throw e; throw new OAuthError('invalid_client_metadata', 'The registration must be JSON'); }
  return checkRegistration(body);
}

// `secret`: the client's secret, shown in this answer once and kept only as a hash.
export const registrationAnswer = (client, issuedAt, secret) => ({ client_id: client.client_id, client_id_issued_at: issuedAt, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_name: client.client_name, redirect_uris: client.redirect_uris, token_endpoint_auth_method: secret ? client.token_endpoint_auth_method : 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });

// ---- the token endpoint -------------------------------------------------------------------

// The token request's fields, once its form and its target are right.
export async function readTokenRequest(request, resource) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') || '')) throw new OAuthError('invalid_request', 'The token endpoint takes a form-encoded body');
  const f = await readForm(request);
  if (f.resource && canonical(f.resource) !== resource) throw new OAuthError('invalid_target', 'This server issues tokens for itself only');
  return f;
}

// A code that is known and not used yet (the caller looks at both, and takes
// back what a code shown twice gave): in time, for this client and this
// address, and with the verifier its challenge was made from.
export function checkCode(rec, f, nowSeconds) {
  if (rec.expires < nowSeconds) throw new OAuthError('invalid_grant', 'The code has expired');
  if (rec.client_id !== f.client_id) throw new OAuthError('invalid_grant', 'The code was issued to another client');
  if (rec.redirect_uri !== f.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
  if (!f.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(f.code_verifier) || crypto.createHash('sha256').update(f.code_verifier).digest('base64url') !== rec.code_challenge) throw new OAuthError('invalid_grant', 'The PKCE verifier does not match');
}

export const tokenAnswer = { 'cache-control': 'no-store', pragma: 'no-cache' };

// ---- the browser steps ------------------------------------------------------------------

const STYLE = 'body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f1;color:#1c1c1a}main{max-width:30rem;margin:8vh auto;padding:2rem;background:#fff;border:1px solid #d9d9d2;border-radius:10px}h1{font-size:1.35rem;margin:0 0 1rem}label{display:block;margin:.6rem 0}input[type=text],input[type=email]{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #888;border-radius:6px}button{font:inherit;padding:.6rem 1.1rem;border-radius:6px;border:1px solid #1c1c1a;background:#1c1c1a;color:#fff;margin:.8rem .5rem 0 0;cursor:pointer}button.quiet{background:#fff;color:#1c1c1a}.note{color:#555;font-size:.9rem}.err{color:#a40000}.own{font:600 1.1rem ui-monospace,monospace;background:#eef4ee;padding:.6rem;border-radius:6px;word-break:break-all}code{background:#eee;padding:0 .25rem;border-radius:3px}';

// formTo: where a form on the page may lead besides this server. The consent
// page's answer is sent on to the assistant's address, and a browser holds a
// form to its page's form-action through a redirect, too.
export function signInPage(title, inner, { status = 200, extra = {}, formTo = null } = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${inner}</main></body></html>`;
  return new Response(html, { status, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    // No script, no outside files, and no other site may show this page inside its own.
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${formTo ? ` ${formTo}` : ''}; frame-ancestors 'none'; base-uri 'none'`, 'x-frame-options': 'DENY',
    ...extra,
  } });
}

export const failPage = (message, status = 400, retryAfter) => signInPage('This connection cannot be made', `<h1>This connection cannot be made</h1><p>${esc(message)}</p><p class="note">Nothing was changed. Close this window and start again from your assistant.</p>`, { status, extra: retryAfter ? { 'retry-after': String(retryAfter) } : {} });

// Back to the assistant's address, with the answer, its state and who answered.
export function backTo(pending, params, issuer) {
  const u = new URL(pending.redirect_uri);
  for (const [k, v] of Object.entries({ ...params, state: pending.state, iss: issuer })) if (v != null) u.searchParams.set(k, v);
  return new Response(null, { status: 303, headers: { location: u.href, 'cache-control': 'no-store' } });
}
