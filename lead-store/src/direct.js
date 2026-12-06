// The store's own admin work, written as statements on its database, for the callers that
// reach the database without going through this Worker: the go-live step that sets a new
// site's write token (publisher/src/lead-store-database.js), and the owner's command for
// the store's other admin jobs (publisher/src/lead-store-jobs.js): the overview, a site's
// settings and a change of them, its leads and those that nobody was told of, marking them as
// seen, putting given-up notices back in line, a site's tokens, erasing a person's leads, and
// deleting a site.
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
// A site is added only if it is not there (addSite); a change of the settings of a site that
// is there is a job of its own, with the notices and the keeping times that go with it
// (changeSite, at the end of this file). A site's list of offers alone has a job of its own
// too (setOffers, below): the site's build is its source, and it moves no notice and no
// keeping time.
import { checkSite, checkOffers, SITE_ID, LEAD_ID } from './validate.js';
import { randomToken, sha256hex, tidyEmail, isEmail } from './util.js';
import { SiteLeads } from './site-leads.js';
// The rule for what a count of sources may be asked, for the callers that run it here.
export { sourcesQuery } from './sources.js';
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

// What brought a site's leads of a time, counted (sources.js): the store's own read
// (SiteLeads.sourcesReading), one statement. `query` as sourcesQuery answers it.
export function leadSources(siteId, query) {
  const { statement, options } = ofSite(siteId).sourcesReading(query);
  return { statements: [plain(statement)], shape: ([rows]) => SiteLeads.sourcesShape({ results: rows }, options) };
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

// ---- A change of a site's settings --------------------------------------------------------
//
// The admin interface changes a site's settings in one step (app.js, PUT /v1/admin/sites/<id>):
// the settings are saved, a new keeping time reaches the leads already kept
// (SiteLeads.retentionChange), and new addresses for notices take the notices that still wait
// with them (SiteLeads.noticesFollow). Here the same statements go one at a time, and a run
// may be cut off between any two. So the job is built to be safe at every cut and finished by
// running it again with the same settings:
//
//   1. What the store holds now is read: the site's settings, and three counts that show what
//      a run cut off before left undone (settingsState).
//   2. Where the site had no address for notices and gets some, the notices of the addresses
//      to come are put in line first, held back for an hour. Without them, a run cut off after
//      the save would leave every lead that nobody was told of with no notice at all, which no
//      read can tell from other leads with none. They are held back since a timed run that
//      took one up before the save would read the site as having no address, and drop it,
//      also when its pass ends after the save; held, none is due. Once the notices have
//      followed (5) they are let go, due at once, by this run or a run again. Cut off before
//      that and not run again, they go out within the hour, to the addresses of now.
//   3. Where the keeping time gets shorter, the leads are given it before the settings are,
//      so that a cut leaves none of them kept longer than the site's settings say. Where it
//      gets longer, the settings go first, for the same reason. A lead that comes in between 3
//      and 4 takes the old time from the site's row; a cut between 4 and 6 leaves it kept
//      longer until the job is run again, which finds it (keeping_off).
//   4. The settings are saved: from here on a new lead gets the new keeping time and notices
//      to the new addresses, and the timer moves a notice it finds waiting for an old address
//      to the new ones instead of sending it (noticeMoved).
//   5. The notices follow the new addresses: those of now are put in line, the count of what
//      that missed is read, and only if it is none are the notices that wait for an old
//      address taken out. So a statement that answered yes and did nothing leaves the old
//      notices where they are, for a run again.
//   6. The keeping time reaches the leads already kept, those that came in during the run too.
//   7. What the run did is read back (settingsState): the settings are those asked for, no
//      notice waits for an address that is no longer the site's, every lead's keeping time is
//      the site's, and, where the notices followed, every lead that nobody was told of has a
//      notice in line to each address of now.
//
// A run again knows what a cut left from the store alone: a notice that waits, or was given
// up, for an address that is not the site's, or a lead that waits for a notice to some of the
// site's addresses and not to all (either left by a cut between 4 and 5), or a lead whose
// keeping time is not the site's (between 3 and 6). Each statement may be run again and
// changes nothing more, and the save sets the same settings again.
//
// What a cut can leave that no read can tell: a site that had no address for notices, a lead
// that arrived in the moment between 2 and 4 (or a notice of step 2 that a timed run took up
// after the hour, of a run that took that long), and a cut between 4 and 5. That lead then has no notice, as one of a site with no address
// has; the read back counts such leads (without_notice), and the job, told to, makes the
// notices follow the addresses of now once more. A lead that a cut-off "seen" or "erase" left
// looks the same: those are finished first, by running them again.
//
// One change at a time: two runs at once with other settings can each undo the other's
// notices. The read back then finds that the settings are not those asked for, and says so.

// A count that a read answers in its one row. An answer with no row, or none that is a whole
// number, says nothing of what the store holds, and the job goes no further on it.
const count = (rows, column = 'n') => {
  const n = Array.isArray(rows) && rows.length === 1 ? rows[0]?.[column] : undefined;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('A count that the job reads answered no number, so what the store holds is not known');
  return n;
};

// What changes the store's settings rule (validate.js, checkSite) makes of the settings asked
// for, over the site's settings of now, as the admin interface makes it: a field that is
// left out keeps its value. Answers { ok: false, errors } in the store's own words.
export function checkChange(input, before) {
  const checked = checkSite(input, before);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const site = checked.site;
  const changed = Object.keys(site).filter((key) => JSON.stringify(site[key]) !== JSON.stringify(before[key]));
  const sameSet = (a, b) => a.every((x) => b.includes(x)) && b.every((x) => a.includes(x));
  return {
    ok: true,
    site,
    changed,
    // As the admin interface tells them: another set of addresses, and another keeping time.
    moved: !sameSet(before.notify_to, site.notify_to),
    shorter: site.retention_days < before.retention_days,
    longer: site.retention_days > before.retention_days,
  };
}

// The site's settings, and what a run cut off before left: notices that wait, or were given
// up, for an address that is not the site's (open_elsewhere); leads that nobody was told of
// with a notice open to one address and none to another of the site's (partly_told), and
// those with no notice open at all and none to one of the site's addresses (without_notice);
// leads whose keeping time is not the site's (keeping_off). Each read takes the site's values
// from its own row.
//
// Where all went through, each is none: a lead is written with a notice to each address the
// site has at that moment, a change of addresses gives every lead that nobody was told of one
// to each new address, and the timer moves a notice only to all the addresses of now. A lead
// partly told is what a run cut off after the save leaves where the site had an address
// before (one that the change kept, so that no open notice to an old address shows it). It is
// also, rarely, what a "seen" cut off after its first statement leaves on a site with two
// addresses, where the notice to one was being sent and then came back to wait: a change run
// then puts the other's notice in line, which the admin interface, for a change that moves no
// address, would not. Running "seen" again takes it out. A lead
// with no notice open is what a site with no address leaves, and what a cut-off "seen" (its
// notices taken out, the lead not yet marked) or "erase" (its notices gone, the lead not yet)
// leaves too: the job does not put such a lead's notices in line unless it is told to, or the
// change of addresses is its own (the admin interface puts them in line then as well).
export function settingsState(siteId) {
  const id = site(siteId);
  return {
    statements: [
      plain(recorder.prepare('SELECT * FROM sites WHERE id = ?1').bind(id)),
      { sql: `SELECT count(*) AS n FROM deliveries AS d, sites AS s WHERE s.id = ?1 AND d.site_id = ?1 AND d.kind = 'notice'
        AND d.status IN ('waiting', 'failed') AND d.target NOT IN (SELECT value FROM json_each(s.notify_to))`, params: [id] },
      // Leads that nobody was told of with no notice to one of the site's addresses, counted
      // apart: those with a notice still open (waiting, being sent, or given up) to another
      // address, and those with none.
      { sql: `SELECT coalesce(sum(open), 0) AS partly, count(*) - coalesce(sum(open), 0) AS none FROM (
          SELECT EXISTS (SELECT 1 FROM deliveries AS d WHERE d.site_id = ?1 AND d.lead_id = l.id AND d.kind = 'notice'
            AND d.status IN ('waiting', 'sending', 'failed')) AS open
          FROM leads AS l, sites AS s WHERE s.id = ?1 AND l.site_id = ?1 AND l.announced_at IS NULL
            AND EXISTS (SELECT 1 FROM json_each(s.notify_to) AS a WHERE NOT EXISTS (SELECT 1 FROM deliveries AS d
              WHERE d.site_id = ?1 AND d.lead_id = l.id AND d.kind = 'notice' AND d.target = a.value)))`, params: [id] },
      { sql: `SELECT count(*) AS n FROM leads AS l, sites AS s WHERE s.id = ?1 AND l.site_id = ?1
        AND l.expires_at <> l.received_at + s.retention_days * 86400`, params: [id] },
    ],
    shape: ([rows, open, without, keeping]) => ({
      settings: rows.length ? siteFromRow(rows[0]) : null,
      open_elsewhere: count(open),
      partly_told: count(without, 'partly'),
      without_notice: count(without, 'none'),
      keeping_off: count(keeping),
    }),
  };
}

// The save, as the admin interface saves a site's settings, of a site that is there: it adds
// no site (one that was deleted meanwhile stays deleted, and the rows a cut-off deletion left
// do not become a new site's). Answers the site's id in a row; no row, no such site.
export function savingSite(siteId, settings, at) {
  const s = settings;
  return {
    sql: `UPDATE sites SET name = ?2, origin = ?3, notify_to = ?4, offers = ?5, crm = NULLIF(?6, ''), retention_days = CAST(?7 AS INTEGER),
        limits = ?8, updated_at = CAST(?9 AS INTEGER)
      WHERE id = ?1
      RETURNING id`,
    params: [site(siteId), s.name, s.origin, JSON.stringify(s.notify_to), JSON.stringify(s.offers), s.crm ? JSON.stringify(s.crm) : '', String(s.retention_days), JSON.stringify(s.limits), seconds(at)],
  };
}

// The store's two statements that make the notices follow a site's addresses
// (SiteLeads.noticesFollow), and between them the count of what the first should have put in
// line and did not: leads that nobody was told of, or with a notice that waits for an address
// that is not among these, with no notice to one of these. None, and the second may go.
export function followingNotices(siteId, addresses, at) {
  const [putInLine, takeOld] = ofSite(siteId).noticesFollow(addresses, whole(at)).map(plain);
  const now = JSON.stringify(addresses);
  const missed = {
    sql: `SELECT count(*) AS n FROM leads AS l WHERE l.site_id = ?1
      AND (l.announced_at IS NULL OR EXISTS (SELECT 1 FROM deliveries AS d WHERE d.site_id = l.site_id AND d.lead_id = l.id AND d.kind = 'notice'
        AND d.status = 'waiting' AND d.target NOT IN (SELECT value FROM json_each(?2))))
      AND EXISTS (SELECT 1 FROM json_each(?2) AS a WHERE NOT EXISTS (SELECT 1 FROM deliveries AS d
        WHERE d.site_id = ?1 AND d.lead_id = l.id AND d.kind = 'notice' AND d.target = a.value))`,
    params: [site(siteId), now],
  };
  return { putInLine, missed, takeOld };
}

// How long the notices put in line before the save are held back (changeSite, step 2).
const HOLD = 3600;

// Lets go the notices that step 2 held back, of this run or of one cut off before: those that
// wait, never tried and never put off, for an address of now, due later than this run's time.
// A notice that the timer put off (no mailer yet, or a failed try) carries why, or a try, and
// stays as it is. Where nothing was held back, it changes nothing.
export function lettingGo(siteId, addresses, at) {
  return {
    sql: `UPDATE deliveries SET next_try_at = CAST(?3 AS INTEGER)
      WHERE site_id = ?1 AND kind = 'notice' AND status = 'waiting' AND attempts = 0 AND last_error = ''
        AND target IN (SELECT value FROM json_each(?2)) AND next_try_at > CAST(?3 AS INTEGER)
      RETURNING lead_id`,
    params: [site(siteId), JSON.stringify(addresses), seconds(at)],
  };
}

// The store's statement that gives the leads already kept a site's keeping time.
export function keepingTimes(siteId, days) {
  return plain(ofSite(siteId).retentionChange(days));
}

// The whole job, one statement at a time through run(statement), which answers the rows of
// one statement (Cloudflare's interface, or a test's database). The same code runs for the
// owner's command and in the store's tests, so the order that is tested is the order that
// runs. Answers:
//   { missing: true }                   the store has no such site; nothing was written
//   { ok: false, errors }               settings the store would refuse; nothing was written
//   { ok: true, finished, ... }         what the run did, and what the read back found;
//                                       finished: false names what is left, which a run
//                                       again with the same settings finishes.
// noticesFollow: make the notices follow the addresses of now even where no read shows that a
// run left them behind (above, "What a cut can leave").
export async function changeSite(siteId, input, at, run, { noticesFollow = false } = {}) {
  const read = async () => {
    const job = settingsState(siteId);
    const answers = [];
    for (const statement of job.statements) answers.push(await run(statement));
    return job.shape(answers);
  };
  const follow = async (addresses) => {
    const { putInLine, missed, takeOld } = followingNotices(siteId, addresses, at);
    await run(putInLine);
    const n = count(await run(missed));
    if (n > 0) return n;
    await run(takeOld);
    return 0;
  };

  const before = await read();
  if (before.settings === null) return { missing: true };
  const change = checkChange(input, before.settings);
  if (!change.ok) return change;
  const s = change.site;
  const following = change.moved || before.open_elsewhere > 0 || before.partly_told > 0 || noticesFollow;
  const done = { notices_followed: false, keeping_times_set: false };

  // Held for an hour, so that no timed run takes them up before the save (one that did would
  // find them for an address that its read of the site does not have yet, and drop them); let
  // go once the notices have followed. One run that takes longer than that is no longer safe
  // from it, and the read back may then count a lead without notice.
  const early = change.moved && before.settings.notify_to.length === 0 && s.notify_to.length > 0;
  if (early) await run(followingNotices(siteId, s.notify_to, at + HOLD).putInLine);
  if (change.shorter) {
    await run(keepingTimes(siteId, s.retention_days));
    done.keeping_times_set = true;
  }
  const saved = await run(savingSite(siteId, s, at));
  if (saved.length === 0) {
    // No row: the site was deleted meanwhile, or the save did nothing. Nothing more is sent:
    // the notices must not follow addresses that are not the site's.
    if ((await run(siteThere(siteId))).length === 0) return { missing: true, deleted_meanwhile: true };
    return { ok: true, finished: false, left: ['the save of the settings did not take'], site: before.settings, changed: change.changed, ...done, without_notice: 0 };
  }
  let missed = 0;
  if (following) {
    missed = await follow(s.notify_to);
    done.notices_followed = missed === 0;
  }
  // Every run lets go what a run held back: one cut off between 2 and here leaves them held.
  if (missed === 0 && s.notify_to.length > 0) await run(lettingGo(siteId, s.notify_to, at));
  if (change.shorter || change.longer || before.keeping_off > 0) {
    await run(keepingTimes(siteId, s.retention_days));
    done.keeping_times_set = true;
  }

  const after = await read();
  if (after.settings === null) return { missing: true, deleted_meanwhile: true };
  const left = [];
  if (Object.keys(s).some((key) => JSON.stringify(s[key]) !== JSON.stringify(after.settings[key]))) left.push('the settings are not those asked for: another change, or a save that did nothing, came between');
  if (missed > 0) left.push(`${missed} leads did not get their notices to the addresses of now, so the notices that wait for an old address were left in line`);
  if (after.open_elsewhere > 0) left.push(`${after.open_elsewhere} notices still wait, or were given up, for an address that is no longer the site's`);
  if (after.partly_told > 0) left.push(`${after.partly_told} leads that nobody was told of wait for a notice to some of the site's addresses and not to all`);
  if (after.keeping_off > 0) left.push(`${after.keeping_off} leads do not have the site's keeping time`);
  if (following && missed === 0 && after.without_notice > 0) left.push(`${after.without_notice} leads that nobody was told of have no notice in line to the site's addresses`);
  return {
    ok: true,
    finished: left.length === 0,
    left,
    site: after.settings,
    changed: change.changed,
    ...done,
    // Only where the notices did not follow in this run: leads that look as a cut between 4
    // and 5 leaves them (above). The job, told to, puts their notices in line.
    without_notice: following ? 0 : after.without_notice,
  };
}
