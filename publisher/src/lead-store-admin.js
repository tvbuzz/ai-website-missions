// The one place that talks to the lead store's own admin interface, and only
// for the step in store-token.js: look a site up, add it, list its tokens,
// have the store make a write token, withdraw one.
//
// Written from the lead store as it is in this repository (lead-store/src/
// app.js and its readme, "The store's addresses"), and tried against that code
// in test/store-token-whole-path.test.js.
//
//   getSite        GET    /v1/admin/sites/{id}                 404 when the store has no such site
//   putSite        PUT    /v1/admin/sites/{id}                 201 for a new site
//   listTokens     GET    /v1/admin/sites/{id}/tokens          each token's id, scope, label, and whether it was withdrawn
//   mintWriteToken POST   /v1/admin/sites/{id}/tokens          201 with the token, shown this once, and its id
//   revokeToken    DELETE /v1/admin/sites/{id}/tokens/{id}     404 when the site has no such token in use
//
// Two secrets pass through here. The admin token is read from one environment
// variable at the moment of each call, travels in one header, and is blanked
// from every message. A site's new write token arrives in the answer to
// mintWriteToken and is handed to the caller, and to nobody else: of that
// answer nothing is ever put into a message, whether the call succeeds or
// fails, but the store's own short word for a refusal, and that only if it
// is one of a fixed list (STORE_WORDS).
//
// The address is the caller's to give, and it is an address on this machine
// or nothing: a store run here, as the tests run one. The store on Cloudflare
// has no address for its admin interface, and gets none: the step reaches it
// through its own database with Cloudflare's key (lead-store-database.js),
// and the admin token, which opens every site's enquiries, never travels
// over a network. The publisher's readme says why ("Where the store's admin
// door answers").

import { createHash } from 'node:crypto';
import { scrub } from './redact.js';

export const ADMIN_TOKEN_VARIABLE = 'LEAD_STORE_ADMIN_TOKEN';

// The store reads a bearer token of this shape and no other (lead-store/src/
// app.js, whoIs). A site's token, as the store makes one, has it too.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,200}$/;
const TOKEN_ID = /^[0-9a-f]{12}$/;
export const STORE_SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

// Cloudflare's own interface. The store's admin token never goes there,
// whatever address the step is given for the store.
const CLOUDFLARE_HOSTS = /(^|\.)api\.cloudflare\.com\.?$/i;

// A host and its port, for comparing two addresses. The names of this
// machine are one host: "localhost" beside "127.0.0.1" is the same place. A
// dot at the end of a name is the same name, and an address with no port
// has the port of its kind.
const hostName = (parsed) => parsed.hostname.toLowerCase().replace(/\.$/, '');
// Where a plain http address is taken: these three names and no other.
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
// For comparing, every name that reaches this machine counts as one.
const thisMachine = (parsed) => LOOPBACK.includes(hostName(parsed)) || hostName(parsed) === '[::ffff:7f00:1]' || /^127(\.\d{1,3}){3}$/.test(hostName(parsed));
const portOf = (parsed) => parsed.port || (parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '');
const hostKey = (parsed) => `${thisMachine(parsed) ? 'this machine' : hostName(parsed)}:${portOf(parsed)}`;
const hostOf = (url) => {
  try {
    return hostKey(new URL(url));
  } catch {
    return null;
  }
};

// The only place the admin token may travel to: this machine, by one of its
// three names, over plain http, with no name, password, query or fragment in
// the address. Every other address is refused before anything is sent, an
// https one too: the store on Cloudflare has no address for its admin
// interface, and an address that is not the store's would be handed the
// token for every site's leads. And never to an address in "not": the one
// that this run's calls to Cloudflare go to (on this machine, the tests'
// fake), nor to Cloudflare's own interface.
export function adminMayGoTo(url, { not = [] } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (CLOUDFLARE_HOSTS.test(parsed.hostname)) return false;
  if (not.some((other) => hostOf(other) === hostKey(parsed))) return false;
  return parsed.protocol === 'http:' && LOOPBACK.includes(parsed.hostname);
}

export class LeadStoreError extends Error {
  constructor(message, { status = null, code = null, step = null } = {}) {
    super(message);
    this.name = 'LeadStoreError';
    this.status = status;
    this.code = code;
    this.step = step;
  }
}

// Whether a refusal says for certain that the store did not do what was
// asked. No answer at all, a timeout, a server error or an answer that
// cannot be read leave that open.
export function storeCertainlyRefused(error) {
  return error instanceof LeadStoreError && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 408;
}

// The admin token as it is used: read now, with a pasted space or line break
// cut off. Refused if it is not of the shape the store reads.
export function readAdminToken(env) {
  const raw = env?.[ADMIN_TOKEN_VARIABLE];
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const token = raw.trim();
  if (!TOKEN_SHAPE.test(token)) {
    throw new LeadStoreError(`The value of ${ADMIN_TOKEN_VARIABLE} is not of the shape the lead store reads (20 to 200 letters, digits, "-" and "_"), so nothing was sent`);
  }
  return token;
}

// The variable's value as it stands and as it is used, for blanking.
export function adminSecretsOf(env) {
  const raw = env?.[ADMIN_TOKEN_VARIABLE];
  return typeof raw === 'string' && raw.trim() !== '' ? [raw, raw.trim()] : [];
}

const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

// The short words that the store answers a refusal with (lead-store/src/
// app.js).
const STORE_WORDS = ['bad_format', 'bad_request', 'bad_site', 'confirm', 'failed', 'forbidden', 'invalid', 'no_site', 'not_configured', 'not_found', 'rate_limited', 'too_large', 'unauthorized'];

// notAt: addresses that the admin token must not go to, whatever baseUrl
// says: where this run's calls to Cloudflare go.
export function createLeadStoreAdmin({ baseUrl, env = process.env, fetch: fetcher = globalThis.fetch, timeoutMs = 30_000, notAt = [] }) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  // A mark of the store's address, for a note of which store was asked: it
  // can be compared with the mark of another run, and the address cannot be
  // had from it. Null for an address that is none. Two addresses that
  // adminMayGoTo takes for one place have one mark.
  let mark = null;
  try {
    const parsed = new URL(base);
    mark = sha256Hex(`${parsed.protocol}//${hostKey(parsed)}${parsed.pathname.replace(/\/+$/, '')}`).slice(0, 12);
  } catch {
    mark = null;
  }
  const siteUrl = (site) => `${base}/v1/admin/sites/${encodeURIComponent(site)}`;

  // quiet: nothing of the answer's body goes into a message, not even on a
  // refusal, but one of the store's own short words. For the one call whose
  // answer holds a token.
  async function call({ step, method, url, body, allow = [], quiet = false }) {
    if (!adminMayGoTo(base, { not: notAt })) {
      throw new LeadStoreError(
        `"${step}" was addressed to a lead store at an address that is not on this machine, that holds a name, a password or a query, or that is where this run's calls to Cloudflare go, so nothing was sent. The admin token goes to a store on this machine only, like "http://127.0.0.1:8787": a store on Cloudflare is reached through its own database, with no --store-url.`,
        { step },
      );
    }
    const token = readAdminToken(env);
    if (token === null) {
      throw new LeadStoreError(`The environment variable ${ADMIN_TOKEN_VARIABLE} is not set, so nothing was sent to the lead store`, { step });
    }
    const secrets = [token, env?.[ADMIN_TOKEN_VARIABLE]];
    const headers = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetcher(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect would carry the admin token to another address: refused.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // The request may or may not have arrived. It is not sent again here:
      // the caller decides what a lost answer means.
      throw new LeadStoreError(scrub(`Could not reach the lead store for "${step}": ${error?.cause?.message ?? error?.message ?? 'unknown error'}`, secrets), { step });
    }
    let data = null;
    try {
      const text = await response.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const ok = response.status >= 200 && response.status <= 299;
    if (ok || allow.includes(response.status)) return { status: response.status, data };
    // The store's own short word for the refusal, if it is one, and its
    // sentence. Of a quiet call only the word, and that only if it is one of
    // the store's own: nothing that an answer could carry a token in.
    const word = typeof data?.error === 'string' && /^[a-z_]{1,40}$/.test(data.error) && scrub(data.error, secrets) === data.error ? data.error : null;
    const code = quiet && !STORE_WORDS.includes(word) ? null : word;
    const said = !quiet && typeof data?.message === 'string' ? scrub(data.message, secrets).slice(0, 300) : '';
    throw new LeadStoreError(`The lead store refused "${step}" (HTTP ${response.status})${code ? `: ${code}` : ''}${said ? `. ${said}` : ''}`, {
      status: response.status,
      code,
      step,
    });
  }

  return {
    mark,
    // Whether the store knows the site. Nothing of its settings is kept.
    async getSite(site) {
      const { status, data } = await call({ step: 'look the site up at the lead store', method: 'GET', url: siteUrl(site), allow: [404] });
      if (status === 404) return null;
      if (data?.ok !== true || !data.site || typeof data.site !== 'object') {
        throw new LeadStoreError('The lead store answered the look for the site, and its answer is not a site', { step: 'look the site up at the lead store' });
      }
      return { there: true };
    },

    // The site's offers as the store keeps them; null for a site that it
    // does not have.
    async siteOffers(site) {
      const step = "read the site's offers at the lead store";
      const { status, data } = await call({ step, method: 'GET', url: siteUrl(site), allow: [404] });
      if (status === 404) return null;
      if (data?.ok !== true || !data.site || typeof data.site !== 'object') throw new LeadStoreError('The lead store answered the look for the site, and its answer is not a site', { step });
      return data.site.offers ?? {};
    },

    // Adds a site that the store does not have. settings: its name, its
    // address and the rest, as the store's readme lists them.
    async putSite(site, settings) {
      const step = 'add the site to the lead store';
      const { data } = await call({ step, method: 'PUT', url: siteUrl(site), body: settings });
      if (data?.ok !== true) throw new LeadStoreError('The lead store answered the new site, and its answer does not say that it was kept', { step });
      return { added: true };
    },

    // A site's tokens: for each its id (the first twelve characters of the
    // hash the store keeps, which the store itself lists), what it is for,
    // its label, and whether it was withdrawn. null when the store has no
    // such site.
    async listTokens(site) {
      const step = "list the site's tokens at the lead store";
      const { status, data } = await call({ step, method: 'GET', url: `${siteUrl(site)}/tokens`, allow: [404] });
      if (status === 404) return null;
      if (data?.ok !== true || !Array.isArray(data.tokens)) throw new LeadStoreError("The lead store answered the look for the site's tokens, and its answer holds no list", { step });
      return data.tokens.map((token) => {
        if (!TOKEN_ID.test(String(token?.id ?? ''))) throw new LeadStoreError("The lead store's list of tokens holds an entry with no id", { step });
        return { id: token.id, scope: String(token.scope ?? ''), label: String(token.label ?? ''), revoked: token.revoked_at !== null && token.revoked_at !== undefined };
      });
    },

    // Has the store make a write token for the site. The store shows it this
    // once and keeps only its hash; it is handed to the caller and to nobody
    // else. An answer that does not hold a token of the store's shape, with
    // the id that belongs to it, is an answer that cannot be used: what the
    // store did is then not known, and nothing of the answer is repeated.
    // Such an answer may be from whatever stands in front of the store, so
    // it carries no status and none of the store's words: the caller does
    // not take the store's call to be over on it.
    async mintWriteToken(site, label) {
      const step = 'have the lead store make a write token';
      const { data } = await call({ step, method: 'POST', url: `${siteUrl(site)}/tokens`, body: { scope: 'write', label }, quiet: true });
      const token = data?.token;
      const id = data?.id;
      const sound = data?.ok === true && data.scope === 'write' && typeof token === 'string' && TOKEN_SHAPE.test(token) && typeof id === 'string' && TOKEN_ID.test(id) && sha256Hex(token).slice(0, 12) === id;
      if (!sound) {
        throw new LeadStoreError('The lead store answered the request for a write token, and its answer holds no token of the shape it gives them, with the id that belongs to it', { step });
      }
      return { token, id };
    },

    // Withdraws one token of a site. Answers false when the site has no such
    // token in use (it was withdrawn already, or the site is gone).
    async revokeToken(site, tokenId) {
      const step = 'withdraw a token at the lead store';
      if (!TOKEN_ID.test(String(tokenId))) throw new LeadStoreError('A token is withdrawn by its id, twelve hexadecimal characters', { step });
      const { status } = await call({ step, method: 'DELETE', url: `${siteUrl(site)}/tokens/${tokenId}`, allow: [404] });
      return status !== 404;
    },
  };
}
