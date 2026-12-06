// The store's own admin work, written as statements on its database, for the one caller
// that reaches the database without going through this Worker: the go-live step that sets
// a new site's write token (publisher/src/lead-store-database.js).
//
// Why that step does not use the admin interface: the store has no public address, and
// should keep none. Whoever reaches the admin interface with the admin token opens every
// site's enquiries, so an address for it would be a second way into all of them, beside
// the Cloudflare account itself. The step holds the owner's Cloudflare key already, and
// that key can already do everything the admin token can (it can replace this Worker's
// code). So the step writes these few rows through Cloudflare's own interface to the
// database, with that key, and the admin interface stays where it is: behind no address,
// and, with ADMIN_TOKEN_SHA256 left unset, answering nobody at all.
//
// The statements are the store's, kept here beside the tables they write, so that a change
// to the tables shows in the store's own tests. Every value is bound, never joined into
// the text. Cloudflare's interface takes the values of a statement as text: a whole number
// is sent as text and cast in the statement, which a STRICT table needs.
//
// Each statement answers what it did in its own rows (RETURNING), so that the caller does
// not have to read how many rows changed from the answer's other fields.
//
// What these statements do NOT do: change a site that the store has (a site is added only
// if it is not there), make a manage token, or touch a lead.
import { checkSite, SITE_ID } from './validate.js';
import { randomToken, sha256hex } from './util.js';

// The store keeps a token's label in letters, digits, space, "." and "-", at most 60.
// The admin interface (app.js) cleans a label with this same rule.
export const cleanLabel = (label) => String(label ?? '').replace(/[^\w .-]/g, '').slice(0, 60);

// A token's id, as the store lists it: the first twelve characters of the hash it keeps.
export const TOKEN_ID = /^[0-9a-f]{12}$/;

const seconds = (at) => {
  if (!Number.isSafeInteger(at) || at <= 0) throw new Error('A time for the lead store is whole seconds since 1970');
  return String(at);
};
const site = (id) => {
  if (!SITE_ID.test(String(id))) throw new Error(`"${id}" is not a site id the lead store takes`);
  return String(id);
};

// Whether the store has the site: one row, or none.
export function siteThere(siteId) {
  return { sql: 'SELECT id FROM sites WHERE id = ?1', params: [site(siteId)] };
}

// Adds a site that the store does not have, with the settings checked by the store's own
// rule (validate.js, checkSite), as the admin interface checks them. A site that is there
// already is left exactly as it is: the statement then answers no row.
// Answers { ok: false, errors } for settings the store would refuse, in its own words.
export function addSite(siteId, settings, at) {
  const checked = checkSite(settings, null);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const s = checked.site;
  return {
    ok: true,
    sql: `INSERT INTO sites (id, name, origin, notify_to, offers, crm, retention_days, limits, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, NULLIF(?6, ''), CAST(?7 AS INTEGER), ?8, CAST(?9 AS INTEGER), CAST(?9 AS INTEGER))
      ON CONFLICT (id) DO NOTHING
      RETURNING id`,
    // crm is the one column that may be empty: sent as no text, kept as null.
    params: [site(siteId), s.name, s.origin, JSON.stringify(s.notify_to), JSON.stringify(s.offers), s.crm ? JSON.stringify(s.crm) : '', String(s.retention_days), JSON.stringify(s.limits), seconds(at)],
  };
}

// A site's tokens, as the admin interface lists them: the id (never the whole hash), what
// it is for, its label, when it was made and withdrawn.
export function listTokens(siteId) {
  return {
    sql: 'SELECT substr(hash, 1, 12) AS id, scope, label, created_at, revoked_at FROM tokens WHERE site_id = ?1 ORDER BY created_at, id',
    params: [site(siteId)],
  };
}

// A new write token for a site the store has. The token is made here, by the store's own
// rule (util.js, randomToken), and only its SHA-256 goes into the statement: the token
// itself is for the caller alone, which hands it to the site's Worker and to nobody else.
// The statement adds the row only where the site is there, and answers the token's id in
// a row; no row means no such site, and nothing was written.
export async function newWriteToken(siteId, label, at, { makeToken = randomToken } = {}) {
  const token = makeToken('write');
  const hash = await sha256hex(token);
  return {
    token,
    id: hash.slice(0, 12),
    sql: `INSERT INTO tokens (hash, site_id, scope, label, created_at)
      SELECT ?1, ?2, 'write', ?3, CAST(?4 AS INTEGER)
      WHERE EXISTS (SELECT 1 FROM sites WHERE id = ?2)
      RETURNING substr(hash, 1, 12) AS id`,
    params: [hash, site(siteId), cleanLabel(label), seconds(at)],
  };
}

// Withdraws a token of a site that is in use, as the admin interface does. Answers a row
// for each token withdrawn: none when the site has no such token in use.
export function withdrawToken(siteId, tokenId, at) {
  if (!TOKEN_ID.test(String(tokenId))) throw new Error('A token is withdrawn by its id, twelve hexadecimal characters');
  return {
    sql: `UPDATE tokens SET revoked_at = CAST(?3 AS INTEGER)
      WHERE site_id = ?1 AND substr(hash, 1, 12) = ?2 AND revoked_at IS NULL
      RETURNING substr(hash, 1, 12) AS id`,
    params: [site(siteId), String(tokenId), seconds(at)],
  };
}
