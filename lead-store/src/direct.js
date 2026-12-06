// The store's own admin work, written as statements on its database, for the callers that
// reach the database without going through this Worker: the go-live step that sets a new
// site's write token (publisher/src/lead-store-database.js), and the owner's command for
// the store's other admin jobs (publisher/src/lead-store-jobs.js): the overview, a site's
// settings, its leads and those that nobody was told of, marking them as seen, putting given-up
// notices back in line, a site's tokens, erasing a person's leads, and deleting a site.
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
// Where a job is one the admin interface does too, its statements are not written again
// here: they are taken from the store's own code (site-leads.js, deliveries.js) by a
// stand-in for the database that keeps a statement's text and values instead of running it
// (recorder, below). So the two ways cannot drift apart. Such a job may be several
// statements, which the store's code runs in one step; through Cloudflare's interface they
// go one at a time, in an order that is safe at every cut, and each may be run again (the
// comments at each one in site-leads.js say what a cut leaves).
//
// What these statements do NOT do: change a site that the store has (a site is added only
// if it is not there, and a change of its settings has no way here: the read-me, "The
// boundary"), bar its list of offers (setOffers, below), or move a lead's keeping time.
import { checkSite, checkOffers, SITE_ID, LEAD_ID } from './validate.js';
import { randomToken, sha256hex, tidyEmail, isEmail } from './util.js';
import { SiteLeads } from './site-leads.js';
import { siteFromRow, retryingFailed, unannouncedBySiteReading, unannouncedBySiteShape, healthReading, LEFTOVERS } from './deliveries.js';

// A value as Cloudflare's interface takes it: text. A whole number goes as its digits.
const asText = (value) => {
  if (typeof value === 'string') return value;
  if (Number.isSafeInteger(value)) return String(value);
  throw new Error('A value for the lead store is text or a whole number');
};
// A stand-in for the database that runs nothing: prepare() and bind() answer the statement
// as its text and values, the form that Cloudflare's interface takes. With it the store's
// own code hands over its statements without running them.
const recorder = Object.freeze({
  prepare: (sql) => Object.freeze({ sql, params: [], bind: (...values) => Object.freeze({ sql, params: values.map(asText) }) }),
});
const plain = ({ sql, params }) => ({ sql, params: [...params] });
const ofSite = (siteId) => new SiteLeads(recorder, site(siteId));

// The store keeps a token's label in letters, digits, space, "." and "-", at most 60.
// The admin interface (app.js) cleans a label with this same rule.
export const cleanLabel = (label) => String(label ?? '').replace(/[^\w .-]/g, '').slice(0, 60);

// A token's id, as the store lists it: the first twelve characters of the hash it keeps.
export const TOKEN_ID = /^[0-9a-f]{12}$/;

const seconds = (at) => {
  if (!Number.isSafeInteger(at) || at <= 0) throw new Error('A time for the lead store is whole seconds since 1970');
  return String(at);
};
const whole = (at) => Number(seconds(at));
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
// already is left exactly as it is: the statement then answers no row. So is a site id
// whose leads, notices or tokens are still in the store with no site: what a deletion that
// was cut off leaves (deleteSite, below). Those rows would otherwise become the new site's,
// and the timer would mail the old enquiries to the new site's addresses; the deletion is
// finished first.
// Answers { ok: false, errors } for settings the store would refuse, in its own words.
export function addSite(siteId, settings, at) {
  const checked = checkSite(settings, null);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const s = checked.site;
  return {
    ok: true,
    sql: `INSERT INTO sites (id, name, origin, notify_to, offers, crm, retention_days, limits, created_at, updated_at)
      SELECT ?1, ?2, ?3, ?4, ?5, NULLIF(?6, ''), CAST(?7 AS INTEGER), ?8, CAST(?9 AS INTEGER), CAST(?9 AS INTEGER)
      WHERE NOT EXISTS (SELECT 1 FROM leads WHERE site_id = ?1) AND NOT EXISTS (SELECT 1 FROM deliveries WHERE site_id = ?1)
        AND NOT EXISTS (SELECT 1 FROM tokens WHERE site_id = ?1)
      ON CONFLICT (id) DO NOTHING
      RETURNING id`,
    // crm is the one column that may be empty: sent as no text, kept as null.
    params: [site(siteId), s.name, s.origin, JSON.stringify(s.notify_to), JSON.stringify(s.offers), s.crm ? JSON.stringify(s.crm) : '', String(s.retention_days), JSON.stringify(s.limits), seconds(at)],
  };
}

// A site's list of offers, put in place of the one it has: the site's own settings name its
// offers (core/schema/site.schema.json, lead_offers), and the go-live module holds the
// store's list to them. Of a site's settings, this one alone is changed here. It moves
// nothing else: a notice goes to the site's addresses whatever its offers are, and a download
// that still waits for an offer that lost its file, or was taken out, is given up when its turn
// comes (deliveries.js says "the offer has no download any more"). One statement, the same
// each time it runs. It answers the offers kept, in a row; no row means no such site, and
// nothing was written.
// Answers { ok: false, errors } for offers the store would refuse, in its own words.
export function setOffers(siteId, offers, at) {
  const checked = checkOffers(offers);
  if (checked.error) return { ok: false, errors: { offers: checked.error } };
  return {
    ok: true,
    sql: 'UPDATE sites SET offers = ?2, updated_at = CAST(?3 AS INTEGER) WHERE id = ?1 RETURNING offers',
    params: [site(siteId), JSON.stringify(checked.offers), seconds(at)],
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
  return newToken(siteId, 'write', label, at, { makeToken });
}

// The same for either scope. A manage token has no command that makes it on Cloudflare (the
// read-me, "The boundary", says why); the statement is here for the step that will hand
// one to a client's own place, and is tested beside the admin interface's own.
export async function newToken(siteId, scope, label, at, { makeToken = randomToken } = {}) {
  if (scope !== 'write' && scope !== 'manage') throw new Error('A token is for "write" or "manage"');
  const token = makeToken(scope);
  const hash = await sha256hex(token);
  return {
    token,
    id: hash.slice(0, 12),
    sql: `INSERT INTO tokens (hash, site_id, scope, label, created_at)
      SELECT ?1, ?2, ?5, ?3, CAST(?4 AS INTEGER)
      WHERE EXISTS (SELECT 1 FROM sites WHERE id = ?2)
      RETURNING substr(hash, 1, 12) AS id`,
    params: [hash, site(siteId), cleanLabel(label), seconds(at), scope],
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

// ---- The store's other admin jobs, for the owner's command ---------------------------------
//
// Each job answers { statements, shape }: statements to run in the order given, each on its
// own, and shape(answers) to make the answer from their rows (a list of rows per statement,
// in the same order), where the job reads anything.

// The overview of the admin interface's health and unannounced answers, over all sites:
// how many sites and leads, what waits and what was given up, how long the head of the line
// has waited, and for each site the leads that nobody was told of (a count and the oldest).
// Counts and times only, nothing of a person. With the list of sites, as the admin
// interface lists them.
export function overview(at) {
  const read = healthReading(recorder);
  const statements = [read.sites, read.leads, read.deliveries, read.oldest, unannouncedBySiteReading(recorder, whole(at)), recorder.prepare('SELECT id, name, origin, created_at FROM sites ORDER BY id LIMIT 1000'), recorder.prepare(LEFTOVERS)].map(plain);
  return {
    statements,
    shape([sites, leads, deliveries, oldest, unannounced, list, leftovers]) {
      const head = oldest[0]?.t ?? null;
      return {
        sites: sites[0].n,
        leads: leads[0].n,
        deliveries: Object.fromEntries(deliveries.map((r) => [r.status, r.n])),
        unannounced: unannouncedBySiteShape({ results: unannounced }),
        oldest_waiting_seconds: head === null ? null : Math.max(0, at - head),
        site_list: list.map((r) => ({ id: r.id, name: r.name, origin: r.origin, created_at: new Date(r.created_at * 1000).toISOString() })),
        // Site ids with rows and no site: a deletion that was cut off. Running it again finishes it.
        leftovers: leftovers.map((r) => r.site_id),
      };
    },
  };
}

// A site's settings, as the admin interface shows them; null for a site the store does not have.
export function siteSettings(siteId) {
  return {
    statements: [plain(recorder.prepare('SELECT * FROM sites WHERE id = ?1').bind(site(siteId)))],
    shape: ([rows]) => (rows.length ? siteFromRow(rows[0]) : null),
  };
}

// A site's leads that nobody was told of, the longest wait first, each with why, as the
// admin interface and the client's own address answer them: these hold what people wrote.
export function unannouncedLeads(siteId, at, limit = 50) {
  return {
    statements: ofSite(siteId).unannouncedReading({ at: whole(at), limit }).map(plain),
    shape: ([count, rows]) => SiteLeads.unannouncedShape([{ results: count }, { results: rows }]),
  };
}

// A site's leads, newest first, a page at a time, as the admin interface and the client's
// own address list them: these hold what people wrote. `before` is the cursor that the
// last page gave.
export function leads(siteId, { limit = 50, before = '' } = {}) {
  const { statement, size } = ofSite(siteId).listing({ limit, before });
  return { statements: [plain(statement)], shape: ([rows]) => SiteLeads.listShape({ results: rows }, size) };
}

// Leads of a site that someone has read: they leave the list of those nobody was told of,
// and a notice that still waits for them goes. By their ids, at most 500, as the client's
// own address takes them.
export function markSeen(siteId, ids, at) {
  const named = Array.isArray(ids) ? ids.map((id) => String(id).toLowerCase()) : [];
  if (!named.length || named.length > 500 || named.some((id) => !LEAD_ID.test(id))) throw new Error('Name the leads that were read by their ids, at most 500');
  // The store's three statements, then the first two again. One at a time, a notice can
  // change between them: one being sent when the second ran may come back to wait, or be
  // given up, or be moved to the site's addresses of now (deliveries.js), after the first
  // had looked. Once the lead is marked, the timer puts no new notice in line for it, so
  // the first two, run again, leave no notice of it that could still go out, but one that
  // is being sent in that very moment, as in the store's own one step.
  const [withdraw, setAside, mark] = ofSite(siteId).markingSeen(named, whole(at)).map(plain);
  return { statements: [withdraw, setAside, mark, withdraw, setAside] };
}
// Notices of the named leads that could still go out: none, once they are marked.
export function openNotices(siteId, ids) {
  markSeen(siteId, ids, 1);
  return {
    statements: [plain(ofSite(siteId).openNoticesOfReading(ids.map((id) => String(id).toLowerCase())))],
    shape: ([rows]) => rows[0].n,
  };
}
// How many of the named leads are still on that list, to say what a run did.
export function stillUnannounced(siteId, ids) {
  markSeen(siteId, ids, 1);
  return {
    statements: [plain(ofSite(siteId).unannouncedOfReading(ids.map((id) => String(id).toLowerCase())))],
    shape: ([rows]) => rows[0].n,
  };
}

// What was given up goes back in line, for one site or for all, and how much was given up.
export function retryFailed(at, siteId = null) {
  return { statements: [plain(retryingFailed(recorder, { at: whole(at), site: siteId === null ? null : site(siteId) }))] };
}
export function failedCount(siteId = null) {
  const statement = siteId === null
    ? recorder.prepare("SELECT count(*) AS n FROM deliveries WHERE status = 'failed'")
    : recorder.prepare("SELECT count(*) AS n FROM deliveries WHERE status = 'failed' AND site_id = ?1").bind(site(siteId));
  return { statements: [plain(statement)], shape: ([rows]) => rows[0].n };
}

// Everything a site holds of one person, by the address they typed, as the client's own
// address erases it. The address is tidied and checked by the store's own rule.
export function erase(siteId, email) {
  const address = tidyEmail(email);
  if (!isEmail(address)) throw new Error('Name the address whose leads are to be deleted');
  return { statements: ofSite(siteId).erasing(address).map(plain), address };
}
export function leadsOf(siteId, email) {
  erase(siteId, email);
  return {
    statements: [plain(ofSite(siteId).byAddressReading(tidyEmail(email)))],
    shape: ([rows]) => rows[0].n,
  };
}

// A site leaves the store: its tokens, its settings, what was to go out, its leads and its
// counts, in that order (site-leads.js, removingEverything, says why the order is safe).
export function deleteSite(siteId) {
  return { statements: ofSite(siteId).removingEverything().map(plain) };
}
// What the store holds of a site, table by table: before a deletion, and after it, where
// anything but nothing means that it was cut off and is to be run again.
export function holdings(siteId) {
  return {
    statements: [plain(ofSite(siteId).holdingsReading())],
    shape: ([rows]) => ({ site: rows[0].site, tokens: rows[0].tokens, leads: rows[0].leads, deliveries: rows[0].deliveries, sends: rows[0].sends }),
  };
}
