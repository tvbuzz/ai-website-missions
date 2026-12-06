// What goes out for a lead, and the housekeeping.
//
// A lead and the list of what has to go out for it are written in one step (site-leads.js).
// Sending happens afterwards, from that list: right after the lead is kept, and again on a
// timer for whatever did not go through. So a mail provider that is down delays a notice;
// it never loses one, and it never makes the visitor's form fail.
import { now, parse, safeReason, isEmail } from './util.js';
import { SiteLeads, NOTICE_GRACE, untold } from './site-leads.js';
import { noticeMessage, downloadMessage } from './notify.js';
import { checkMessage } from './mail.js';

// After a failure wait a minute, then five, and so on. After the sixth wait comes one last
// try: seven in all, the last one about a day and a half after the first.
export const BACKOFF = [60, 300, 1800, 7200, 21600, 86400];
export const MAX_ATTEMPTS = BACKOFF.length + 1;
// A send that was claimed and never finished (the Worker was cut off) is released after
// this. It is longer than the longest a timed run may take, so a run still at work is
// never taken for one that was cut off.
const STALE_CLAIM = 1800;
// With no mailer or no sender's address yet, look again this often. It costs no attempt.
const NOT_READY_WAIT = 900;
// One timed run builds notices from at most this many letters of visitors' text. The time to
// build a notice grows with the letters of what the visitor typed, and a run has little
// processor time (10 ms on Cloudflare's free plan), which a Worker cannot measure for
// itself: its clock stands still while it computes. So the run counts letters, before it
// takes anything on: each notice's row says how long its lead's text is (the count is
// written with the row, see site-leads.js), and the run claims only what fits. A notice that
// does not fit is not touched at all: it keeps its place in the line, its tries and its next
// time, and a later run takes it.
//
// How the number was chosen: from whole runs measured on one machine, in Node, each in a
// process that had sent nothing before, counting the run's own script and not the database's
// time; each figure is the middle of nine or twenty-one such runs, and single runs lay up to
// half as much again above it (the read-me has the figures, and what they leave open).
// Forty ordinary enquiries of 350 to 550 letters took 5 to 6 ms. With no bound, forty of
// the longest hostile leads a form can bring took 16 to 30. With the bound at 24,000, the
// worst lines of waiting notices we could make took 6 to 7 ms: up to a millisecond over the
// ordinary run. A lower bound made the worst run no quicker that we could measure (6 to
// 6.6 ms at 8,000), since forty notices of any kind cost about that much; a higher one cost
// about 0.07 ms for each further 1,000 letters (7.5 to 8.5 ms at 40,000, 10 to 11 at 80,000).
// So 24,000 is about the most of a stranger's text that can be let in before it shows in a
// run's time. It is three notices of the longest leads (5,000 letters of message and some
// 2,400 around it, a landing page and a referring host among them), or forty notices of up
// to 600 letters each.
export const RUN_LETTERS = 24000;
// The bound of this store: a plain setting of the same name may give another whole number,
// for a plan with more processor time. Anything else leaves the number above, and the run
// says so in its log. A small number is taken as it is: a run then sends few notices.
export function runLetters(env) {
  const set = env?.RUN_LETTERS;
  const n = typeof set === 'number' ? set : (typeof set === 'string' && /^[0-9]{1,12}$/.test(set.trim()) ? Number(set.trim()) : 0);
  return Number.isSafeInteger(n) && n >= 1 ? n : RUN_LETTERS;
}
const settingRefused = (env) => {
  const set = env?.RUN_LETTERS;
  return set !== undefined && set !== null && set !== '' && runLetters(env) !== Number(typeof set === 'string' ? set.trim() : set);
};
// How far down the line a timed run looks. The line is kept as two, by the size that stands
// on each row: the rows with no text to build and the notices of ordinary length (up to 600
// letters) in one, the longer notices in the other, each in the order of its next time. And
// each of the two is read site by site: one site's flood is one site's line, and the run
// gives every site that has something due a turn (see `fair` below). So however many rows
// of one kind or of one site wait, the rows of the other kind and of the other sites are in
// what the run reads: no kind and no site can hide another behind it. (Whether a run then
// has room for them is the bound's matter: with the store's own bound it has, see the walk
// below.)
// What "long" is stands in the table (migrations/0001_init.sql), which works it out from
// the count, and in the index the lists are read by. The run goes by the row's own mark and
// holds no number for it, so the mark does not follow a bound that is set.
// A run reads, for each kind, the sites whose head of that kind is due, the forty (as many
// as a run has places) whose heads have waited longest, and of each of those sites the
// head of its line of that kind: two hundred rows shared among them, so a site alone is
// read two hundred deep, as the one line was, two sites a hundred deep each, five forty
// deep, forty sites five deep: about two hundred rows of each kind however many sites wait,
// as before, since every row read is the Worker's to turn into an object and walk. With six
// or more sites a run may so read fewer than its forty places: then only a site with more
// rows waiting than were read of it sends fewer, and that is a flooded site. Two hundred is
// a choice and was not measured: five runs' worth of rows. Among the long ones it lets a run find a shorter one that fits behind
// longer ones that do not. A row past what is read of its own site and kind is not read by
// this run, whatever it is. The rows name a lead and hold no word of it, only the count of
// its letters, and the database reads no lead to list them.
const LOOK = 200;
// The order of the line: by next time, and where two rows have the same, by their own key.
// The index holds each site's two lists in this order, so the database sorts no row.
const LINE = ['next_try_at', 'site_id', 'lead_id', 'kind', 'target'];
const ahead = (a, b) => {
  for (const key of LINE) if (a[key] !== b[key]) return a[key] < b[key];
  return false;
};
// Two lists, each in the order of the line, as one line again, each row in its place.
function inLine(plain, long) {
  const line = [];
  let i = 0;
  let j = 0;
  while (i < plain.length && j < long.length) line.push(ahead(long[j], plain[i]) ? long[j++] : plain[i++]);
  while (i < plain.length) line.push(plain[i++]);
  while (j < long.length) line.push(long[j++]);
  return line;
}
// The sites' lines as one line in which each site takes its turn: the first row of every
// site, then the second of every site, and so on, the sites in the order of their first
// rows. So the head of the whole line still comes first, and a site with two hundred rows
// waiting takes one place in each round, as a site with one does: five enquiries for one
// client behind two hundred for another go with the next run.
export function fair(lines) {
  const order = lines.filter((l) => l.length).sort((a, b) => (ahead(a[0], b[0]) ? -1 : ahead(b[0], a[0]) ? 1 : 0));
  const line = [];
  for (let round = 0; order.length; round += 1) {
    for (let k = 0; k < order.length;) {
      if (round < order[k].length) { line.push(order[k][round]); k += 1; } else order.splice(k, 1);
    }
  }
  return line;
}
// The timer's two questions for the line, in the order a batch asks them.
//   SITES: the sites whose head of one kind is due, the head's time beside each, those
//   whose heads have waited longest first. Each site is one look into the index, at the
//   head of its own line of that kind, so it costs by the number of sites, which are our
//   clients, and not by what a stranger sends. A row of a site that is not there is never
//   read: the Worker deletes a site in one step with every row of it, and a deletion through
//   Cloudflare's interface that was cut off leaves rows that LEFTOVERS, below, names.
//   HEAD: the head of one site's line of one kind, read by the index in its order.
export const SITES = "SELECT id, first FROM (SELECT s.id AS id, (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = ?2 AND d.site_id = s.id) AS first FROM sites AS s) WHERE first <= ?1 ORDER BY first, id LIMIT ?3";
export const HEAD = "SELECT d.site_id, d.lead_id, d.kind, d.target, d.attempts, d.letters, d.long, d.next_try_at FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = ?2 AND d.site_id = ?3 AND d.next_try_at <= ?1 ORDER BY d.next_try_at, d.lead_id, d.kind, d.target LIMIT ?4";
// For the overview: the site ids that still have leads, rows of what was to go out, or
// tokens, and no site. Only a deletion through Cloudflare's interface that was cut off
// leaves such rows (site-leads.js, removingEverything); running it again takes them. Reads
// site ids alone, by each table's index that starts with the site, so it costs by the rows
// the store holds; a daily read of a small store's tables is within any plan.
export const LEFTOVERS = "SELECT site_id FROM (SELECT DISTINCT site_id FROM leads UNION SELECT DISTINCT site_id FROM deliveries UNION SELECT DISTINCT site_id FROM tokens) WHERE site_id NOT IN (SELECT id FROM sites) ORDER BY site_id LIMIT 100";
// For the overview: when the oldest waiting row was due, of either kind and any site. Two
// looks into the index for each site.
export const OLDEST = "SELECT min(t) AS t FROM (SELECT (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = 0 AND d.site_id = s.id) AS t FROM sites AS s UNION ALL SELECT (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = 1 AND d.site_id = s.id) FROM sites AS s)";

export function siteFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    origin: row.origin,
    notify_to: parse(row.notify_to, []),
    offers: parse(row.offers, {}),
    crm: row.crm ? parse(row.crm, null) : null,
    retention_days: row.retention_days,
    limits: parse(row.limits, {}),
  };
}

const ONE = 'site_id = ?1 AND lead_id = ?2 AND kind = ?3 AND target = ?4';

// A write that must not be lost is tried twice. Answers what the database said to it, or
// nothing when it did not go through.
async function settle(statement, log, what) {
  try { return await statement.run(); } catch { /* once more */ }
  try { return await statement.run(); } catch (e) { log(`${what}: ${safeReason(e)}`); return null; }
}
// The database took the write and changed no row by it: the row was no longer this run's own.
const refused = (answer) => Boolean(answer) && answer.meta?.changes === 0;

// Two writes that belong together, as one thing to settle: both are kept or neither.
const together = (db, statements) => ({ run: () => db.batch(statements) });

// Why no mail can go out yet, or nothing when it can. A sender's address that is no plain
// address is a fault in our settings, not in any one mail: the mails wait for it to be
// mended, like for a mailer that is not there yet, and none of them is given up.
export function mailNotReady(env, mailer) {
  const raw = typeof env.MAIL_FROM === 'string' ? env.MAIL_FROM.trim().toLowerCase() : '';
  if (!mailer) return { from: '', why: 'no mailer is set' };
  if (!raw) return { from: '', why: 'no address to send from is set (MAIL_FROM)' };
  if (!isEmail(raw)) return { from: '', why: 'the address to send from is not one plain address (MAIL_FROM)' };
  return { from: raw, why: '' };
}

// Sends what is due. `only` narrows it to one lead, for the pass right after that lead is kept.
//
// The database is asked as few times as the work allows: Cloudflare's free plan gives one
// run fifty questions to the database, and a batch counts as one. So the timer's pass costs
// four questions and one more for each thing it sends, however many sites and leads are in
// it (one when nothing is due); the pass right after a lead is kept has no cut-off sends
// to look for, and costs three.
export async function deliver(env, { mailer, crm, clock, log, only = null, limit = 25 }) {
  const db = env.DB;
  const at = now(clock);
  const { from, why } = mailNotReady(env, mailer);
  // "dropped": claimed, and then there was nothing left to send it for. Its lead or its site
  // was deleted meanwhile, or its lead was marked as seen while it was being sent.
  const done = { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 0 };

  const size = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 25));
  // The timer's rows come with the letters of their lead's text, as it stands on each row:
  // see RUN_LETTERS. It asks for the line in two questions to the database, as it asked
  // before it gave each site a turn: the first batch puts back what a cut-off run left
  // claimed and finds the sites that have something due, of each kind; the second reads the
  // head of each of those sites' lines. The pass right after a lead is kept is not bound and
  // asks as it always did: it sends one lead's mail, at most five notices of one text, which
  // cost a run less here than forty ordinary enquiries cost the timer; and a notice it left
  // behind would wait for the timer with no provider being down, behind whatever waits there.
  let due;
  if (only) {
    due = (await db.prepare("SELECT site_id, lead_id, kind, target, attempts FROM deliveries WHERE site_id = ?1 AND lead_id = ?2 AND status = 'waiting' AND next_try_at <= ?3 ORDER BY kind, target LIMIT ?4").bind(only.site, only.lead, at, size).all()).results;
  } else {
    // Sends that a cut-off run left claimed. One that was cut off at its last try is given up.
    // They are back in line before the sites are looked at, in the same batch.
    const cut = 'the run that was sending this was cut off';
    const [, , plainSites, longSites] = await db.batch([
      db.prepare("UPDATE deliveries SET status = 'failed', done_at = ?1, claimed_at = NULL, last_error = ?3 WHERE status = 'sending' AND claimed_at < ?2 AND attempts >= ?4").bind(at, at - STALE_CLAIM, cut, MAX_ATTEMPTS),
      db.prepare("UPDATE deliveries SET status = 'waiting', claimed_at = NULL, last_error = ?2 WHERE status = 'sending' AND claimed_at < ?1").bind(at - STALE_CLAIM, cut),
      db.prepare(SITES).bind(at, 0, size),
      db.prepare(SITES).bind(at, 1, size),
    ]);
    const kinds = [[0, plainSites.results], [1, longSites.results]];
    const heads = kinds.flatMap(([long, sites]) => sites.map((site) => ({ long, site: site.id, deep: Math.ceil(LOOK / sites.length) })));
    const read = heads.length ? await db.batch(heads.map((h) => db.prepare(HEAD).bind(at, h.long, h.site, h.deep))) : [];
    const lines = new Map();
    heads.forEach((h, i) => {
      const [plain, long] = lines.get(h.site) || [[], []];
      lines.set(h.site, h.long ? [plain, read[i].results] : [read[i].results, long]);
    });
    due = fair([...lines.values()].map(([plain, long]) => inLine(plain, long)));
  }
  if (!due.length) return done;

  // What this pass takes on: at most `size` things, and notices only while the text they are
  // built from stays within the bound. It goes down the line twice.
  //   First, in the order of the line: every row with no text of a visitor's to build, the
  //   first notice it comes to, however long (so every run makes headway, and a notice at
  //   the head of the line never waits for good), and every notice of ordinary length that
  //   still fits. Ordinary is what the table does not mark as long: up to 600 letters, an
  //   even share of the store's own bound for each place in the run. So a line of long texts
  //   cannot use up the room of the enquiries behind it: with the store's own bound, the
  //   one long notice at the head leaves room for some twenty-seven of the full 600 letters.
  //   (A bound set below the size of that one notice leaves none, and a run then sends the
  //   head of the line alone.)
  //   Then, with the room that is left, the longer ones in the order of the line.
  // A notice that is not taken is not written to: its row stays as it is, to the last column,
  // so it loses no try and no place, and it reads to everything else in the store (a lead
  // marked as seen, a site's new address, a deleted lead) like a notice no run has looked at.
  // Mail that cannot go yet is put off below and built by nobody, so it counts no letters.
  const isMail = (d) => d.kind === 'notice' || d.kind === 'download';
  const bound = only ? Infinity : runLetters(env);
  if (!only && settingRefused(env)) log(`the setting RUN_LETTERS is no whole number from 1: a run builds notices from at most ${bound} letters, the store's own number`);
  const textOf = (d) => (isMail(d) && why ? 0 : Number(d.letters) || 0);
  const picked = new Set();
  const passed = [];
  let letters = 0;
  for (const d of due) {
    if (picked.size === size) break;
    const text = textOf(d);
    if (text && letters && (d.long || letters + text > bound)) { passed.push(d); continue; }
    letters += text;
    picked.add(d);
  }
  let held = 0;
  for (const d of passed) {
    const text = textOf(d);
    if (picked.size === size || letters + text > bound) { held += 1; continue; }
    letters += text;
    picked.add(d);
  }
  const taken = due.filter((d) => picked.has(d));
  if (held) {
    done.waiting += held;
    // Counts only: nothing of a site or a person.
    log(`${held} ${held === 1 ? 'notice waits' : 'notices wait'} for a later run, with no try used: one run builds notices from at most ${bound} letters of visitors' text`);
  }

  // One batch: mail that cannot go yet is put off, and everything else is claimed. Two passes
  // that run together both see a row; only one of them changes it, and that one sends.
  const firstStep = await db.batch(taken.map((d) => (isMail(d) && why
    ? db.prepare(`UPDATE deliveries SET next_try_at = ?5, last_error = ?6 WHERE ${ONE} AND status = 'waiting'`).bind(d.site_id, d.lead_id, d.kind, d.target, at + NOT_READY_WAIT, why)
    : db.prepare(`UPDATE deliveries SET status = 'sending', claimed_at = ?5, attempts = attempts + 1 WHERE ${ONE} AND status = 'waiting' AND next_try_at <= ?5`).bind(d.site_id, d.lead_id, d.kind, d.target, at))));
  const claimed = [];
  taken.forEach((d, i) => {
    if (isMail(d) && why) done.waiting += 1;
    else if (firstStep[i].meta.changes === 1) claimed.push(d);
  });
  if (!claimed.length) return done;

  // One batch: the sites and the leads of what was claimed. A lead is read through its own
  // site, like every other read of a lead.
  const siteIds = [...new Set(claimed.map((d) => d.site_id))];
  const leadKeys = [...new Set(claimed.map((d) => `${d.site_id} ${d.lead_id}`))];
  const read = await db.batch([
    ...siteIds.map((id) => db.prepare('SELECT * FROM sites WHERE id = ?1').bind(id)),
    ...leadKeys.map((k) => { const [site, lead] = k.split(' '); return new SiteLeads(db, site).reading(lead); }),
  ]);
  const sites = new Map(siteIds.map((id, i) => [id, read[i].results[0] ? siteFromRow(read[i].results[0]) : null]));
  const leads = new Map(leadKeys.map((k, i) => [k, read[siteIds.length + i].results[0] ? SiteLeads.shape(read[siteIds.length + i].results[0]) : null]));

  for (const d of claimed) {
    const one = [d.site_id, d.lead_id, d.kind, d.target];
    const tag = `${d.kind} (site ${d.site_id}, lead ${d.lead_id})`;
    const attempt = d.attempts + 1;
    const site = sites.get(d.site_id);
    const lead = site ? leads.get(`${d.site_id} ${d.lead_id}`) : null;
    if (!site || !lead) {
      // Deleted in the meantime: there is nothing left to send, and nothing is sent.
      await settle(db.prepare(`DELETE FROM deliveries WHERE ${ONE}`).bind(...one), log, `delivery not cleared: ${tag}`);
      done.dropped += 1;
      continue;
    }
    if (d.kind === 'notice' && !site.notify_to.includes(d.target)) {
      // The site's addresses changed after this notice was put in line, and the change did
      // not catch it. It is not sent to an address that the site, as this pass read it, no
      // longer has: it is put in line for the addresses the site has now. The site is read
      // once, when the pass begins (a read for each mail would not fit the fifty questions a
      // run may ask), so a change that lands while a pass is at work does not reach the mails
      // that pass has already claimed: at most the forty of one run.
      // Only a row that is still this run's own is moved: one that was set aside meanwhile,
      // because its lead was marked as seen, stays aside, and nothing is put in line for it.
      const moved = await settle(together(db, new SiteLeads(db, d.site_id).noticeMoved(d.lead_id, d.target, site.notify_to, at)), log, `notice not moved to the site's addresses of now: ${tag}`);
      if (moved && refused(moved[1])) done.dropped += 1;
      else if (moved) done.moved += 1;
      continue;
    }

    let reference = '';
    let fault = null;
    try {
      // Every mail is checked here, at the one place mail leaves from, whatever the mailer
      // behind the interface checks itself.
      if (d.kind === 'notice') {
        ({ id: reference } = await mailer.send(checkMessage(noticeMessage({ site, lead, to: d.target, from }))));
      } else if (d.kind === 'download') {
        if (!site.offers[d.target]?.download_url) throw Object.assign(new Error('the offer has no download any more'), { temporary: false });
        ({ id: reference } = await mailer.send(checkMessage(downloadMessage({ site, lead, offerKey: d.target, from }))));
      } else {
        const adapter = crm?.get(d.target);
        if (!adapter || site.crm?.adapter !== d.target) throw Object.assign(new Error('the site no longer names this CRM adapter'), { temporary: false });
        ({ reference } = await adapter.forward({ lead, site: { id: site.id, name: site.name, origin: site.origin }, settings: site.crm.settings || {}, env, fetch: (...a) => fetch(...a) }));
      }
    } catch (e) {
      fault = e || new Error('unknown');
    }

    if (!fault) {
      // It went out. Writing that down is kept apart from the sending: a database that
      // stumbles here must not make the send look failed, or the same mail would go again
      // at once. If it cannot be written down even at the second try, the row stays claimed
      // and is tried again later: a second copy is then possible, and each mail carries a
      // key by which a provider can refuse one.
      const sent = db.prepare(`UPDATE deliveries SET status = 'sent', done_at = ?5, reference = ?6, last_error = '', claimed_at = NULL WHERE ${ONE}`)
        .bind(...one, at, String(reference || '').slice(0, 200));
      // A notice that went out means the client was told: the lead says so from now on, in
      // one step with the notice's own row, so the two can never disagree.
      await settle(d.kind === 'notice' ? together(db, [sent, new SiteLeads(db, d.site_id).announcing(d.lead_id, at)]) : sent,
        log, `sent, but that could not be written down, so a second copy may go out: ${tag}`);
      done.sent += 1;
      continue;
    }
    // An unknown fault is taken as temporary: better one mail late than one never sent.
    // Either way only a row that is still this run's own is changed: one that was set aside
    // meanwhile, because its lead was marked as seen, stays aside and is not tried again. The
    // counts and the log say what was written down, so such a row is neither "waiting" nor
    // "failed": it is counted with what was dropped.
    const again = fault.temporary !== false && attempt < MAX_ATTEMPTS;
    const reason = safeReason(fault);
    if (again) {
      const back = await settle(db.prepare(`UPDATE deliveries SET status = 'waiting', next_try_at = ?5, last_error = ?6, claimed_at = NULL WHERE ${ONE} AND status = 'sending'`).bind(...one, at + BACKOFF[attempt - 1], reason), log, `delivery not put back in line: ${tag}`);
      if (refused(back)) done.dropped += 1;
      else done.waiting += 1;
    } else {
      const given = await settle(db.prepare(`UPDATE deliveries SET status = 'failed', done_at = ?5, last_error = ?6, claimed_at = NULL WHERE ${ONE} AND status = 'sending'`).bind(...one, at, reason), log, `delivery not marked as failed: ${tag}`);
      if (refused(given)) { done.dropped += 1; continue; }
      done.failed += 1;
      // The line names the site, the lead's id and the reason; nothing of the person.
      log(`delivery failed for good: ${tag}: ${reason}`);
    }
  }
  return done;
}

// What was given up is put back in line, for one site or for all: after a mail provider was
// down for longer than the tries last, or after a sender's address was mended.
export async function retryFailed(env, { clock, site = null }) {
  return (await retryingFailed(env.DB, { at: now(clock), site }).run()).meta.changes;
}

// The statement of retryFailed(), for a caller that runs it itself (direct.js). Run again,
// it finds nothing more to put back.
export function retryingFailed(db, { at, site = null }) {
  return site
    ? db.prepare("UPDATE deliveries SET status = 'waiting', attempts = 0, next_try_at = ?1, done_at = NULL WHERE status = 'failed' AND site_id = ?2").bind(at, site)
    : db.prepare("UPDATE deliveries SET status = 'waiting', attempts = 0, next_try_at = ?1, done_at = NULL WHERE status = 'failed'").bind(at);
}

// Old leads go, with what was to be sent for them; so do the counts of who sent how often.
export async function expire(env, { clock }) {
  const db = env.DB;
  const at = now(clock);
  // Each statement finds its rows by an index (leads by expiry, sends by time), so a run
  // costs by what it deletes and not by how much the store holds. A lead's rows of what
  // went out are always deleted in one step with the lead, here and everywhere else, so
  // there is no sweep for rows whose lead is gone.
  const [, leads, sends] = await db.batch([
    db.prepare('DELETE FROM deliveries WHERE (site_id, lead_id) IN (SELECT site_id, id FROM leads WHERE expires_at <= ?1)').bind(at),
    db.prepare('DELETE FROM leads WHERE expires_at <= ?1').bind(at),
    db.prepare('DELETE FROM sends WHERE at < ?1').bind(at - 2 * 86400),
    db.prepare('DELETE FROM tokens WHERE revoked_at IS NOT NULL AND revoked_at < ?1').bind(at - 30 * 86400),
  ]);
  return { leads: leads.meta.changes, sends: sends.meta.changes };
}

// The leads nobody has been told of, counted for each site that has any: for our own
// backend's overview and the timer's log line. Counts and times only, nothing of a person.
export async function unannouncedBySite(env, { clock }) {
  return unannouncedBySiteShape(await unannouncedBySiteReading(env.DB, now(clock)).all());
}

// Its statement and the form of its answer, for a caller that runs it itself (direct.js).
export function unannouncedBySiteReading(db, at) {
  return db.prepare(`SELECT site_id, count(*) AS n, min(received_at) AS oldest FROM leads INDEXED BY leads_unannounced WHERE ${untold(1)} GROUP BY site_id ORDER BY site_id LIMIT 1000`)
    .bind(at - NOTICE_GRACE);
}
export function unannouncedBySiteShape(answer) {
  const sites = answer.results.map((r) => ({ id: r.site_id, count: r.n, oldest: new Date(r.oldest * 1000).toISOString() }));
  return { total: sites.reduce((sum, s) => sum + s.count, 0), sites };
}

// The counts of the admin interface's health answer, as statements: what waits and what was
// given up, the head of the line, how many sites and leads. For the admin interface and for
// a caller that runs them itself (direct.js). Counts and times only.
export function healthReading(db) {
  return {
    deliveries: db.prepare('SELECT status, count(*) AS n FROM deliveries GROUP BY status'),
    oldest: db.prepare(OLDEST),
    sites: db.prepare('SELECT count(*) AS n FROM sites'),
    leads: db.prepare('SELECT count(*) AS n FROM leads'),
  };
}

export async function maintain(env, deps) {
  const expired = await expire(env, deps);
  // Forty a run: on the free plan a run may call out fifty times and ask the database fifty
  // times. Forty mails are forty calls out, and forty-six questions with the six around them.
  const delivered = await deliver(env, { ...deps, limit: 40 });
  // With no mail that reaches the client, the log is where we hear of it: one line for each
  // run while any lead has reached nobody. It names sites and counts, and no person.
  const unannounced = await unannouncedBySite(env, deps);
  if (unannounced.total) {
    const shown = unannounced.sites.slice(0, 20).map((s) => `${s.id} (${s.count})`).join(', ');
    deps.log(`${unannounced.total} ${unannounced.total === 1 ? 'enquiry has' : 'enquiries have'} reached nobody yet: ${shown}${unannounced.sites.length > 20 ? ', and more' : ''}. Read them with: publisher store-admin unannounced {id} (on Cloudflare), or at /v1/admin/sites/{id}/leads/unannounced (a store on one's own machine)`);
  }
  return { expired, delivered, unannounced: unannounced.total };
}
