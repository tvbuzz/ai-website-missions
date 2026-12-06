// How an assistant proves who it is at the token endpoint, beyond PKCE.
//
// Most assistants are public clients: they hold no secret, and PKCE alone
// ties a code to the one that asked for it. Some are not:
//   - Gemini Enterprise, and the Gemini app when its server has no
//     registration, take a client ID and a secret typed in by whoever sets
//     the connection up, and send the secret with HTTP Basic (Gemini
//     Enterprise's default) or in the form.
//   - A client that registers itself may ask for a secret
//     (token_endpoint_auth_method client_secret_basic or client_secret_post).
//   - ChatGPT, known by its published identity document, may prove itself
//     with a short assertion signed by a key the document names
//     (private_key_jwt: RFC 7523, its section 2.2 and 3).
// This file reads what a token request carries for that, and checks a signed
// assertion. auth.js decides which a client must use and keeps the records.
// PKCE is asked of every client all the same.
import crypto from 'node:crypto';
import { OAuthError, same, sha } from './oauth.js';

export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
// The signatures taken on an assertion: RSA (PKCS #1 v1.5 and PSS) and the
// P-256 curve, each with SHA-256. No shared-secret signature, and never none.
export const ASSERTION_ALGS = ['RS256', 'PS256', 'ES256'];
export const SECRET_METHODS = ['client_secret_basic', 'client_secret_post'];
// The ways a client may prove itself, as the metadata names them.
export const AUTH_METHODS = ['none', ...SECRET_METHODS, 'private_key_jwt'];
// The longest assertion read, the longest it may live, and the clock's play.
const ASSERTION_MOST = 8 * 1024;
export const ASSERTION_LIFE = 3600;
const SKEW = 60;

const invalidClient = (description) => new OAuthError('invalid_client', description, 401);

function unBase64url(part) {
  if (typeof part !== 'string' || !/^[A-Za-z0-9_-]*$/.test(part)) throw invalidClient('The client assertion is not a signed token');
  return Buffer.from(part, 'base64url');
}
function jsonPart(part) {
  try { const v = JSON.parse(unBase64url(part).toString('utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (e) { if (e instanceof OAuthError) throw e; }
  throw invalidClient('The client assertion is not a signed token');
}

// What a token request carries to say which client it is and to prove it:
//   { clientId, secret, via: 'basic' | 'post' | null, assertion, assertionType }
// From HTTP Basic (RFC 6749 2.3.1: the id and secret each form-encoded) or the
// form. An id given two ways must be the same.
export function presented(request, form) {
  let basic = null;
  const header = request.headers.get('authorization') || '';
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (header && !m && /^Basic\b/i.test(header)) throw invalidClient('The client\'s Basic credentials cannot be read');
  if (m) {
    const text = Buffer.from(m[1], 'base64').toString('utf8');
    const colon = text.indexOf(':');
    if (colon < 0) throw invalidClient('The client\'s Basic credentials cannot be read');
    const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { throw invalidClient('The client\'s Basic credentials cannot be read'); } };
    basic = { id: decode(text.slice(0, colon)), secret: decode(text.slice(colon + 1)) };
  }
  let clientId = form.client_id ?? null;
  if (basic) {
    if (clientId != null && clientId !== basic.id) throw new OAuthError('invalid_request', 'client_id names another client than the Basic credentials');
    clientId = basic.id;
  }
  if (basic && form.client_secret != null) throw new OAuthError('invalid_request', 'The client secret was sent two ways');
  const assertion = typeof form.client_assertion === 'string' ? form.client_assertion : null;
  if (assertion && (basic || form.client_secret != null)) throw new OAuthError('invalid_request', 'The client proved itself two ways');
  if (assertion && clientId == null) {
    // RFC 7523 3: the assertion's subject is the client; the form may leave its id out.
    const parts = assertion.split('.');
    if (parts.length === 3 && assertion.length <= ASSERTION_MOST) { const sub = jsonPart(parts[1]).sub; if (typeof sub === 'string') clientId = sub; }
  }
  return { clientId, secret: basic ? basic.secret : form.client_secret ?? null, via: basic ? 'basic' : form.client_secret != null ? 'post' : null, assertion, assertionType: form.client_assertion_type ?? null };
}

// A secret held to the hash kept of it.
export function checkSecret(secret, hash, via) {
  if (typeof secret !== 'string' || !secret || !hash || !same(sha(secret), hash)) {
    const e = invalidClient('The client could not be authenticated');
    if (via === 'basic') e.challenge = 'Basic realm="token"';
    throw e;
  }
}

// The keys of a set (RFC 7517) that may have signed with `alg`, by `kid` if the header names one.
function candidates(jwks, alg, kid) {
  const keys = Array.isArray(jwks?.keys) ? jwks.keys.slice(0, 20) : [];
  return keys.filter((k) => k && typeof k === 'object'
    && (k.use === undefined || k.use === 'sig')
    && (k.alg === undefined || k.alg === alg)
    && (kid === undefined || k.kid === kid)
    && (alg === 'ES256' ? k.kty === 'EC' && k.crv === 'P-256' : k.kty === 'RSA'));
}

function verifies(alg, key, data, signature) {
  let publicKey;
  try { publicKey = crypto.createPublicKey({ key: { kty: key.kty, n: key.n, e: key.e, crv: key.crv, x: key.x, y: key.y }, format: 'jwk' }); } catch { return false; }
  if (alg === 'RS256') return crypto.verify('sha256', data, publicKey, signature);
  if (alg === 'PS256') return crypto.verify('sha256', data, { key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature);
  if (alg === 'ES256') return signature.length === 64 && crypto.verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
  return false;
}

// A client's assertion, checked: its form, signature (by one of `jwks`), who it
// is from and for, and its time. Returns { jti, expires } for the caller to
// spend once; throws invalid_client otherwise. `audiences`: the addresses it
// may be made out to (the token endpoint, and the issuer, as RFC 7523bis has it).
export function checkAssertion({ assertion, assertionType, clientId, jwks, audiences, nowSeconds }) {
  if (assertionType !== ASSERTION_TYPE) throw invalidClient(`client_assertion_type must be ${ASSERTION_TYPE}`);
  if (typeof assertion !== 'string' || assertion.length > ASSERTION_MOST) throw invalidClient('The client assertion is missing or too long');
  const parts = assertion.split('.');
  if (parts.length !== 3) throw invalidClient('The client assertion is not a signed token');
  const header = jsonPart(parts[0]);
  const claims = jsonPart(parts[1]);
  const signature = unBase64url(parts[2]);
  if (!ASSERTION_ALGS.includes(header.alg)) throw invalidClient(`The client assertion must be signed with one of ${ASSERTION_ALGS.join(', ')}`);
  if (header.crit !== undefined) throw invalidClient('The client assertion names extensions this server does not know');
  if (header.kid !== undefined && typeof header.kid !== 'string') throw invalidClient('The client assertion names its key wrongly');
  const keys = candidates(jwks, header.alg, header.kid);
  const data = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
  if (!keys.some((k) => verifies(header.alg, k, data, signature))) { const e = invalidClient('The client assertion\'s signature does not match the client\'s published keys'); e.keys = true; throw e; }
  if (claims.iss !== clientId || claims.sub !== clientId) throw invalidClient('The client assertion is not from this client');
  // One audience, this server: an assertion made out to others besides could
  // have been asked for by one of them (RFC 7523bis, audience injection).
  const aud = Array.isArray(claims.aud) && claims.aud.length === 1 ? claims.aud[0] : claims.aud;
  if (typeof aud !== 'string' || !audiences.includes(aud.replace(/\/$/, ''))) throw invalidClient('The client assertion must be made out to this server alone');
  if (typeof claims.exp !== 'number' || claims.exp < nowSeconds - SKEW) throw invalidClient('The client assertion has expired');
  if (claims.exp > nowSeconds + ASSERTION_LIFE) throw invalidClient('The client assertion lives too long');
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > nowSeconds + SKEW)) throw invalidClient('The client assertion is not valid yet');
  if (claims.iat !== undefined && (typeof claims.iat !== 'number' || claims.iat > nowSeconds + SKEW)) throw invalidClient('The client assertion was made in the future');
  if (typeof claims.jti !== 'string' || !claims.jti || claims.jti.length > 200) throw invalidClient('The client assertion has no identifier (jti)');
  return { jti: claims.jti, expires: Math.min(claims.exp, nowSeconds + ASSERTION_LIFE) + SKEW };
}

// The keys a published identity document gives: inline (`jwks`) or at an
// address (`jwks_uri`). Returns { jwks, jwks_uri } to keep, or null if the
// document gives neither in a usable form.
export function documentKeys(doc) {
  if (doc.jwks !== undefined) return doc.jwks && Array.isArray(doc.jwks.keys) && doc.jwks.keys.length && JSON.stringify(doc.jwks).length <= 16 * 1024 ? { jwks: doc.jwks, jwks_uri: null } : null;
  if (typeof doc.jwks_uri === 'string' && doc.jwks_uri.length < 500) { try { const u = new URL(doc.jwks_uri); if (!u.hash && !u.username && !u.password) return { jwks: null, jwks_uri: u.href }; } catch { /* not an address */ } }
  return null;
}
