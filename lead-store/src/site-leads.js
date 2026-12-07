// The leads of ONE site. This is the only code that reads or writes a lead, and it cannot
// be made without a site: every statement below binds this.site as ?1, and no method takes
// a site from its caller. So "one site can never read another's" does not rest on each
// route remembering a WHERE clause; it rests on this one file.
import { parse, sha256hex } from './util.js';
import { DEFAULT_LIMITS, SITE_ID } from './validate.js';
import { bySource, GROUPINGS } from './sources.js';

const PAGE = 500;
// The most leads one count of sources reads; a time with more says so, and counts the newest.
export const SOURCES_CAP = 5000;
// A notice that is still on its way is given this long before its lead counts as one that
// nobody was told of. The first four tries fall within it.
export const NOTICE_GRACE = 3600;
// "Nobody has been told of this lead": no notice for it went out and nobody marked it as
// seen, and no notice is still on its way within the hour of grace. `n` is the number of
// the bound value that holds the time an hour ago.
export const untold = (n) => `announced_at IS NULL AND (received_at <= ?${n} OR NOT EXISTS (SELECT 1 FROM deliveries AS d WHERE d.site_id = leads.site_id AND d.lead_id = leads.id AND d.kind = 'notice' AND d.status IN ('waiting', 'sending')))`;
// How many letters of a visitor's text a notice is built from, for the lead `l`: the lengths
// of its message, name, address, page, campaign tags and offer keys, added up. It reads
// lengths and no word of a lead. Every statement below that puts a notice in line writes
// this count on the notice's own row (`letters`), from the lead as it is kept, in the same
// step: so the timer's list of what is due knows each notice's size without reading a lead,
// and can ask for the ordinary ones and the long ones apart (deliveries.js). A lead's text
// never changes once it is kept, so the count on the row stays true. A row that is no
// notice has 0: a download mail holds nothing a visitor typed, and a hand-over to a CRM is
// given the whole lead and builds no mail here (no adapter exists yet, and one that builds
// much from the text will have to be counted too). The table refuses a row with no count,
// a notice with 0 and anything else with more (migrations/0001_init.sql).
// The database counts whole characters; one that a script holds as two halves counts once.
// The tags and the keys are counted as they are kept, with their brackets and quotes, which
// is a little more than the notice shows of them. Both lists of keys count: the site's own
// offers too, since a key that the site drops later is shown as the sender's.
// The landing page and the host that brought the visitor are shown in the notice too, so they
// count (both are empty, and count nothing, on a lead that carries neither).
export const leadLetters = (l) => `length(${l}.message) + length(${l}.name) + length(${l}.email) + length(${l}.page) + length(${l}.campaign) + length(${l}.offers) + length(${l}.offers_unlisted) + length(${l}.landing) + length(${l}.referrer)`;
const NOTICES = "SELECT count(*) FROM deliveries AS d WHERE d.site_id = leads.site_id AND d.lead_id = leads.id AND d.kind = 'notice'";
const stamp = (seconds) => new Date(seconds * 1000).toISOString();

function shape(row) {
  return {
    id: row.id,
    received_at: stamp(row.received_at),
    expires_at: stamp(row.expires_at),
    name: row.name,
    email: row.email,
    message: row.message,
    // The site's own offers that were asked for, and beside them the keys that came with
    // the form and are no offer of this site: the sender chose those, not we.
    offers: parse(row.offers, []),
    offers_unlisted: parse(row.offers_unlisted, []),
    page: row.page,
    campaign: parse(row.campaign, {}),
    // What brought the lead, beside the campaign tags (sources.js): the first page of the visit,
    // the host of the site whose link led there, and whether any of it could be kept.
    landing: row.landing,
    referrer: row.referrer,
    source_basis: row.source_basis,
    host: row.host,
    returning_visitor: Boolean(row.returning_visitor),
    // When somebody was first told of it, by a notice or by marking it as seen; null until then.
    announced_at: row.announced_at ? stamp(row.announced_at) : null,
  };
}

const COLUMNS = `id, received_at, expires_at, name, email, message, offers, offers_unlisted, page, campaign, landing, referrer, source_basis, host, announced_at,
  (visitor <> '' AND EXISTS (SELECT 1 FROM leads AS earlier WHERE earlier.site_id = leads.site_id AND earlier.visitor = leads.visitor AND earlier.received_at < leads.received_at)) AS returning_visitor`;

export class SiteLeads {
  constructor(db, site) {
    if (typeof site !== 'string' || !SITE_ID.test(site)) throw new Error('SiteLeads needs the id of one site');
    this.db = db;
    this.site = site;
    Object.freeze(this);
  }

  static shape(row) { return shape(row); }

  static fingerprint(site, lead) {
    return sha256hex(JSON.stringify([site, lead.email, lead.message, lead.offers, lead.page]));
  }

  async has(id) {
    return Boolean(await this.db.prepare('SELECT 1 AS found FROM leads WHERE site_id = ?1 AND id = ?2').bind(this.site, id).first('found'));
  }

  // The same person sending the same words twice within two minutes: a double press or a reload.
  async twin(fingerprint, at) {
    return this.db.prepare('SELECT id FROM leads WHERE site_id = ?1 AND fingerprint = ?2 AND received_at > ?3 ORDER BY received_at DESC LIMIT 1')
      .bind(this.site, fingerprint, at - 120).first('id');
  }

  // Counts this sender in, unless a limit is reached. The check and the count are one
  // statement, so two forms that arrive together cannot both slip under the limit.
  async admit(sender, at, siteLimits = {}) {
    const limits = { ...DEFAULT_LIMITS, ...siteLimits };
    const who = sender || '-';
    const done = await this.db.prepare(`INSERT INTO sends (site_id, sender, at)
      SELECT ?1, ?2, ?3
      WHERE (SELECT count(*) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 600) < ?4
        AND (SELECT count(*) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 86400) < ?5
        AND (SELECT count(*) FROM sends WHERE site_id = ?1 AND at > ?3 - 3600) < ?6`)
      .bind(this.site, who, at, limits.per_sender_10_minutes, limits.per_sender_day, limits.per_site_hour).run();
    if (done.meta.changes === 1) return { ok: true };
    // Refused. Say when the next form can be taken: when the oldest counted form has left
    // every window that is full, so the longest of those waits.
    const seen = await this.db.prepare(`SELECT
        (SELECT count(*) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 600) AS short_count,
        (SELECT min(at) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 600) AS short_first,
        (SELECT count(*) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 86400) AS day_count,
        (SELECT min(at) FROM sends WHERE site_id = ?1 AND sender = ?2 AND at > ?3 - 86400) AS day_first,
        (SELECT count(*) FROM sends WHERE site_id = ?1 AND at > ?3 - 3600) AS hour_count,
        (SELECT min(at) FROM sends WHERE site_id = ?1 AND at > ?3 - 3600) AS hour_first`)
      .bind(this.site, who, at).first();
    const full = [];
    if (seen && seen.short_count >= limits.per_sender_10_minutes) full.push(['sender', seen.short_first + 600]);
    if (seen && seen.day_count >= limits.per_sender_day) full.push(['sender_day', seen.day_first + 86400]);
    if (seen && seen.hour_count >= limits.per_site_hour) full.push(['site', seen.hour_first + 3600]);
    // None full any more: the window moved on between the two statements. Try again at once.
    const [which, free] = full.sort((a, b) => b[1] - a[1])[0] || ['sender', at + 1];
    return { ok: false, which, retryAfter: Math.max(1, free - at) };
  }

  async downloadsTo(email, at) {
    return this.db.prepare(`SELECT count(*) AS n FROM deliveries AS d JOIN leads AS l ON l.site_id = d.site_id AND l.id = d.lead_id
      WHERE d.site_id = ?1 AND d.kind = 'download' AND d.status <> 'skipped' AND l.email = ?2 AND l.received_at > ?3 - 86400`)
      .bind(this.site, email, at).first('n');
  }

  // The lead and what has to go out for it are written together or not at all. The keeping
  // time is read from the site's own row in the same statement, so a lead that arrives while
  // the time is being changed, or while the site is being deleted, cannot keep an old date
  // or outlive its site: with no site there is no row to read, and nothing is written.
  async add(lead, { at, fingerprint, deliveries }) {
    const statements = [
      this.db.prepare(`INSERT INTO leads (site_id, id, received_at, expires_at, name, email, message, offers, page, campaign, host, visitor, fingerprint, offers_unlisted, landing, referrer, source_basis)
        SELECT ?1, ?2, ?3, ?3 + s.retention_days * 86400, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16 FROM sites AS s WHERE s.id = ?1
        ON CONFLICT (site_id, id) DO NOTHING`)
        .bind(this.site, lead.id, at, lead.name, lead.email, lead.message, JSON.stringify(lead.offers), lead.page, JSON.stringify(lead.campaign), lead.host, lead.visitor, fingerprint, JSON.stringify(lead.offers_unlisted || []), lead.landing || '', lead.referrer || '', lead.source_basis || ''),
      // The notices: one for each address the site has at the moment the lead is written, read
      // from the site's own row in this same step and not from what the caller read a moment
      // before. So a lead that arrives while the addresses are being changed is in line for
      // the old ones (and the change, which comes after it, moves them) or for the new ones,
      // and never for none or for only some.
      // Each carries the letters of the lead's text, counted from the lead's own row as the
      // statement above has just kept it (or as it was kept before, for a lead that was
      // already there): what a run will build the notice from, and not what the caller holds.
      this.db.prepare(`INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at, letters)
        SELECT ?1, ?2, 'notice', a.value, 'waiting', ?3, ${leadLetters('l')} FROM sites AS s, json_each(s.notify_to) AS a, leads AS l
        WHERE s.id = ?1 AND l.site_id = ?1 AND l.id = ?2
        ON CONFLICT (site_id, lead_id, kind, target) DO NOTHING`)
        .bind(this.site, lead.id, at),
      // A download or a hand-over: no notice, so no letters.
      ...deliveries.map((d) => this.db.prepare(`INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at, last_error, letters)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 0 WHERE EXISTS (SELECT 1 FROM leads WHERE site_id = ?1 AND id = ?2)
        ON CONFLICT (site_id, lead_id, kind, target) DO NOTHING`)
        .bind(this.site, lead.id, d.kind, d.target, d.status, at, d.reason || '')),
    ];
    // Says nothing when no lead was written, and otherwise how many notices were put in
    // line with it: none means that no mail will tell anyone of this lead.
    const [first, notices] = await this.db.batch(statements);
    return first.meta.changes === 1 ? { notices: notices.meta.changes } : null;
  }

  // The statement that reads one lead, for a caller that reads several in one batch; its
  // row is given its form by SiteLeads.shape.
  reading(id) {
    return this.db.prepare(`SELECT ${COLUMNS} FROM leads WHERE site_id = ?1 AND id = ?2`).bind(this.site, id);
  }

  async get(id) {
    const row = await this.reading(id).first();
    return row ? shape(row) : null;
  }

  // Newest first. `before` is the cursor that the last page gave.
  async list({ limit = 50, before = '' } = {}) {
    const { statement, size } = this.listing({ limit, before });
    return SiteLeads.listShape(await statement.all(), size);
  }

  // The read behind list(), for a caller that runs it itself (direct.js), and the form its
  // answer is given.
  listing({ limit = 50, before = '' } = {}) {
    const size = Math.min(PAGE, Math.max(1, Math.trunc(Number(limit)) || 50));
    const [t, ...rest] = String(before).split('.');
    const cursorTime = /^\d{1,12}$/.test(t) ? Number(t) : null;
    const cursorId = rest.join('.');
    const statement = cursorTime === null
      ? this.db.prepare(`SELECT ${COLUMNS} FROM leads WHERE site_id = ?1 ORDER BY received_at DESC, id DESC LIMIT ?2`).bind(this.site, size + 1)
      : this.db.prepare(`SELECT ${COLUMNS} FROM leads WHERE site_id = ?1 AND (received_at < ?3 OR (received_at = ?3 AND id < ?4)) ORDER BY received_at DESC, id DESC LIMIT ?2`).bind(this.site, size + 1, cursorTime, cursorId);
    return { statement, size };
  }

  static listShape(answer, size) {
    const page = answer.results.slice(0, size);
    const last = page.at(-1);
    return { leads: page.map(shape), next: answer.results.length > size && last ? `${last.received_at}.${last.id}` : null };
  }

  // What brought this site's leads of a time, counted (sources.js). The read takes no name, no
  // address and no message unless `contacts` asks for the name and the address; it reads at
  // most `cap` leads, newest first, and one more to say that there were more.
  async sources(query = {}) {
    const { statement, options } = this.sourcesReading(query);
    return SiteLeads.sourcesShape(await statement.all(), options);
  }

  sourcesReading({ from, to, by = 'channel', contacts = false, latest = 3, cap = SOURCES_CAP } = {}) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) throw new Error('A time to count leads in runs from one whole second to a later one');
    if (!GROUPINGS.includes(by)) throw new Error(`Leads are counted by one of: ${GROUPINGS.join(', ')}`);
    const size = Math.min(SOURCES_CAP, Math.max(1, Math.trunc(Number(cap)) || SOURCES_CAP));
    const columns = `id, received_at, offers, page, campaign, landing, referrer, source_basis${contacts === true ? ', name, email' : ''}`;
    const statement = this.db.prepare(`SELECT ${columns} FROM leads WHERE site_id = ?1 AND received_at >= ?2 AND received_at < ?3 ORDER BY received_at DESC, id DESC LIMIT ?4`)
      .bind(this.site, from, to, size + 1);
    return { statement, options: { by, cap: size, contacts: contacts === true, latest: Math.min(10, Math.max(0, Math.trunc(Number(latest)) || 0)), from, to } };
  }

  static sourcesShape(answer, { by, cap, contacts, latest, from, to }) {
    const rows = answer.results.map((r) => ({
      id: r.id,
      received_at: stamp(r.received_at),
      offers: parse(r.offers, []),
      page: r.page,
      campaign: parse(r.campaign, {}),
      landing: r.landing,
      referrer: r.referrer,
      source_basis: r.source_basis,
      ...(contacts ? { name: r.name, email: r.email } : {}),
    }));
    return { from: stamp(from), to: stamp(to), ...bySource(rows, { by, cap, contacts, latest }) };
  }

  // Every lead of this site, page by page, for an export.
  async* all() {
    let before = '';
    for (;;) {
      const { leads, next } = await this.list({ limit: PAGE, before });
      yield* leads;
      if (!next) return;
      before = next;
    }
  }

  async count() {
    return this.db.prepare('SELECT count(*) AS n FROM leads WHERE site_id = ?1').bind(this.site).first('n');
  }

  // The leads nobody has been told of, the longest wait first, and how many there are.
  // Each says why: the site had no address for notices ("no_address"), the notice was given
  // up ("failed"), or it has been on its way for more than an hour ("late").
  async unannounced({ at, limit = 50 }) {
    return SiteLeads.unannouncedShape(await this.db.batch(this.unannouncedReading({ at, limit })));
  }

  // The two reads behind unannounced(), for a caller that runs them itself (direct.js), and
  // the form its answers are given. One source for both ways, so the two cannot drift.
  unannouncedReading({ at, limit = 50 }) {
    const size = Math.min(PAGE, Math.max(1, Math.trunc(Number(limit)) || 50));
    return [
      this.db.prepare(`SELECT count(*) AS n FROM leads INDEXED BY leads_unannounced WHERE site_id = ?1 AND ${untold(2)}`).bind(this.site, at - NOTICE_GRACE),
      this.db.prepare(`SELECT ${COLUMNS}, (${NOTICES}) AS notices, (${NOTICES} AND d.status IN ('waiting', 'sending')) AS notices_open
        FROM leads INDEXED BY leads_unannounced WHERE site_id = ?1 AND ${untold(2)} ORDER BY received_at, id LIMIT ?3`).bind(this.site, at - NOTICE_GRACE, size),
    ];
  }

  static unannouncedShape([count, rows]) {
    const why = (row) => (row.notices === 0 ? 'no_address' : (row.notices_open ? 'late' : 'failed'));
    return { count: count.results[0].n, leads: rows.results.map((row) => ({ ...shape(row), why: why(row) })) };
  }

  async countUnannounced(at) {
    return this.db.prepare(`SELECT count(*) AS n FROM leads INDEXED BY leads_unannounced WHERE site_id = ?1 AND ${untold(2)}`).bind(this.site, at - NOTICE_GRACE).first('n');
  }

  // Someone has read these leads: they leave the list of those nobody was told of. Only the
  // leads that are named, so that one that came in a moment ago is never marked unread.
  //
  // A notice that still waits for one of them, or was given up, goes in the same step: it
  // would tell the client of an enquiry they have read. So a lead that was marked as seen is
  // not mailed later, not when a provider comes back and not when the site's address changes.
  // A notice that is being sent in this very moment may still go out. Its row is set aside
  // ("skipped"): if the mail goes, the row says so, and if it does not, nothing puts it back
  // in line, since the run puts back only a row that is still its own (see deliveries.js).
  //
  // This holds for every lead that is named, also one that a notice already announced: a
  // second address of the site that still waited for its mail gets none. So the answer says
  // both, how many leads were marked and how many notices were taken out of the line. A
  // notice that was set aside while it was being sent is not among them: that mail may still
  // go, and "withdrawn" is said only of a mail that will not.
  async markSeen(ids, at) {
    const [gone, , done] = await this.db.batch(this.markingSeen(ids, at));
    return { marked: done.meta.changes, withdrawn: gone.meta.changes };
  }

  // The three statements of markSeen(), in this order, for a caller that runs them itself
  // (direct.js). Each may be run again and changes nothing more; run one at a time and cut
  // off between two, the lead is left on the list of those nobody was told of until they
  // are run again, and no mail goes out for it meanwhile.
  markingSeen(ids, at) {
    const named = JSON.stringify(ids);
    return [
      this.db.prepare(`DELETE FROM deliveries WHERE site_id = ?1 AND kind = 'notice' AND status IN ('waiting', 'failed') AND lead_id IN (SELECT value FROM json_each(?2))`)
        .bind(this.site, named),
      this.db.prepare(`UPDATE deliveries SET status = 'skipped', done_at = ?3, claimed_at = NULL, last_error = 'the lead was marked as seen while this notice was being sent'
        WHERE site_id = ?1 AND kind = 'notice' AND status = 'sending' AND lead_id IN (SELECT value FROM json_each(?2))`)
        .bind(this.site, named, at),
      this.db.prepare('UPDATE leads SET announced_at = ?2 WHERE site_id = ?1 AND announced_at IS NULL AND id IN (SELECT value FROM json_each(?3))')
        .bind(this.site, at, named),
    ];
  }

  // The statement that writes down that a notice for this lead went out, for the caller to
  // run in one step with the notice's own row. The first notice counts; later ones change nothing.
  announcing(id, at) {
    return this.db.prepare('UPDATE leads SET announced_at = ?3 WHERE site_id = ?1 AND id = ?2 AND announced_at IS NULL').bind(this.site, id, at);
  }

  // The site's addresses for notices have changed. These two statements make the notices
  // follow, for the caller to run in one step with the change of the site's settings, so
  // that a new address is never saved while a notice still waits for the old one:
  //   - every lead nobody has been told of, and every lead with a notice still waiting for an
  //     address that is no longer the site's, gets a waiting notice to each address of now
  //     (one it already has, sent or not, stays as it is);
  //   - a notice that waits for an address that is no longer the site's, or was given up
  //     there, goes. One that went out stays, as the record that it did.
  // A notice put in line here carries the letters of its lead's text, like every other.
  noticesFollow(addresses, at) {
    const now = JSON.stringify(addresses);
    return [
      this.db.prepare(`INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at, letters)
        SELECT ?1, l.id, 'notice', a.value, 'waiting', ?3, ${leadLetters('l')} FROM leads AS l, json_each(?2) AS a
        WHERE l.site_id = ?1 AND (l.announced_at IS NULL OR EXISTS (SELECT 1 FROM deliveries AS d
          WHERE d.site_id = l.site_id AND d.lead_id = l.id AND d.kind = 'notice' AND d.status = 'waiting' AND d.target NOT IN (SELECT value FROM json_each(?2))))
        ON CONFLICT (site_id, lead_id, kind, target) DO NOTHING`)
        .bind(this.site, now, at),
      this.db.prepare(`DELETE FROM deliveries WHERE site_id = ?1 AND kind = 'notice' AND status IN ('waiting', 'failed') AND target NOT IN (SELECT value FROM json_each(?2))`)
        .bind(this.site, now),
    ];
  }

  // One notice was about to go to an address that is no longer the site's: a row that the
  // change above could not see (it was being sent just then, or its lead arrived in the
  // same moment). It is not sent. It goes, and the lead waits for the addresses of now.
  //
  // Both statements act only while that row is still the run's own ("sending"). A lead that
  // was marked as seen in that very moment has had the row set aside: then nothing is put in
  // line, or a mail would come later about an enquiry the client has read, and the row stays
  // as the record of it. The second statement's count says which of the two happened.
  noticeMoved(id, oldAddress, addresses, at) {
    return [
      this.db.prepare(`INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at, letters)
        SELECT ?1, l.id, 'notice', a.value, 'waiting', ?4, ${leadLetters('l')} FROM leads AS l, json_each(?3) AS a WHERE l.site_id = ?1 AND l.id = ?2
          AND EXISTS (SELECT 1 FROM deliveries AS d WHERE d.site_id = ?1 AND d.lead_id = ?2 AND d.kind = 'notice' AND d.target = ?5 AND d.status = 'sending')
        ON CONFLICT (site_id, lead_id, kind, target) DO NOTHING`)
        .bind(this.site, id, JSON.stringify(addresses), at, oldAddress),
      this.db.prepare(`DELETE FROM deliveries WHERE site_id = ?1 AND lead_id = ?2 AND kind = 'notice' AND target = ?3 AND status = 'sending'`)
        .bind(this.site, id, oldAddress),
    ];
  }

  async remove(id) {
    const [, gone] = await this.db.batch([
      this.db.prepare('DELETE FROM deliveries WHERE site_id = ?1 AND lead_id = ?2').bind(this.site, id),
      this.db.prepare('DELETE FROM leads WHERE site_id = ?1 AND id = ?2').bind(this.site, id),
    ]);
    return gone.meta.changes;
  }

  // Everything this site holds of one person, by their address.
  async erase(email) {
    const [, gone] = await this.db.batch(this.erasing(email));
    return gone.meta.changes;
  }

  // The two statements of erase(), for a caller that runs them itself (direct.js). Either
  // may be run again. Cut off between the two, what was to go out for the person's leads is
  // gone and the leads are not yet; a run of the timer drops a row whose lead is gone.
  erasing(email) {
    return [
      this.db.prepare('DELETE FROM deliveries WHERE site_id = ?1 AND lead_id IN (SELECT id FROM leads WHERE site_id = ?1 AND email = ?2)').bind(this.site, email),
      this.db.prepare('DELETE FROM leads WHERE site_id = ?1 AND email = ?2').bind(this.site, email),
    ];
  }

  // Three counts for a caller that runs the statements above one at a time (direct.js), to
  // say what a run did, or that a run was cut off: how many of the named leads nobody was
  // told of yet, how many leads a person's address has here, and what the store holds of
  // this site, table by table.
  unannouncedOfReading(ids) {
    return this.db.prepare('SELECT count(*) AS n FROM leads WHERE site_id = ?1 AND announced_at IS NULL AND id IN (SELECT value FROM json_each(?2))').bind(this.site, JSON.stringify(ids));
  }

  byAddressReading(email) {
    return this.db.prepare('SELECT count(*) AS n FROM leads WHERE site_id = ?1 AND email = ?2').bind(this.site, email);
  }

  // Notices of the named leads that still wait, or were given up and could be put back in
  // line: none should be left once the leads are marked as seen.
  openNoticesOfReading(ids) {
    return this.db.prepare(`SELECT count(*) AS n FROM deliveries WHERE site_id = ?1 AND kind = 'notice' AND status IN ('waiting', 'failed') AND lead_id IN (SELECT value FROM json_each(?2))`).bind(this.site, JSON.stringify(ids));
  }

  holdingsReading() {
    return this.db.prepare(`SELECT (SELECT count(*) FROM sites WHERE id = ?1) AS site, (SELECT count(*) FROM tokens WHERE site_id = ?1) AS tokens,
      (SELECT count(*) FROM leads WHERE site_id = ?1) AS leads, (SELECT count(*) FROM deliveries WHERE site_id = ?1) AS deliveries,
      (SELECT count(*) FROM sends WHERE site_id = ?1) AS sends`).bind(this.site);
  }

  // The site leaves: its leads, what was to go out for them, its counts, its tokens and its settings.
  async removeEverything() {
    const results = await this.db.batch(this.removingEverything());
    return { leads: results[3].meta.changes, site: results[1].meta.changes };
  }

  // The statements of removeEverything(). Here they go in one step, so their order changes
  // nothing. A caller that runs them one at a time (direct.js, through Cloudflare's
  // interface) gets them in an order that is safe at every cut: the tokens go first, so no
  // site's token opens anything of it; then the site's row, so no lead can be written for it
  // any more (a lead is written only from its site's own row, in one step, see add()); then
  // what was to go out, the leads, each in one statement, and the counts. Every statement may
  // be run again and changes nothing more, so a run cut off is finished by running them all
  // again. What a cut leaves is no site with some of its rows: the timer reads none of them
  // (its line starts from the sites), the overview names the site id among the leftovers
  // (deliveries.js, LEFTOVERS), and direct.js will not add a site of that id until the
  // deletion is finished, or the rows would become the new site's.
  removingEverything() {
    return [
      this.db.prepare('DELETE FROM tokens WHERE site_id = ?1').bind(this.site),
      this.db.prepare('DELETE FROM sites WHERE id = ?1').bind(this.site),
      this.db.prepare('DELETE FROM deliveries WHERE site_id = ?1').bind(this.site),
      this.db.prepare('DELETE FROM leads WHERE site_id = ?1').bind(this.site),
      this.db.prepare('DELETE FROM sends WHERE site_id = ?1').bind(this.site),
    ];
  }

  // A shorter or longer keeping time reaches the leads already kept. This is the statement,
  // for the caller to run in one step with the change of the site's settings.
  retentionChange(days) {
    return this.db.prepare('UPDATE leads SET expires_at = received_at + ?2 * 86400 WHERE site_id = ?1').bind(this.site, days);
  }
}
