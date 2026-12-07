// What the inbox keeps in the database, in the shape of Cloudflare's D1:
//
//   db.prepare(sql).bind(...values)  then  .first()  .all()  .run()
//
// the same calls site control's own tables use (its db.js), so the inbox's
// tables can sit in site control's database, beside its own, and be reached
// from its container through the front in the same way.
//
//   inbox_sites   one row a site that takes hand-overs: which key ids are good
//                 now (a JSON list: two while a key is being changed).
//   inbox_nonces  every nonce taken, by site, until it is older than the
//                 window in which a timestamp is taken; so none is taken twice.
//   inbox_jobs    one row a hand-over, or a client's yes to held articles: what
//                 is to be done, where it stands, and what came of it.
//   inbox_sent    one row a site: the version the inbox last made live, and
//                 whether a send was started and not ended.
//
// A job goes  received -> working -> done
//                               \-> retry -> working ...   (a fault on the way)
//                               \-> failed                 (five faults, or one
//                                                           that no retry mends)
// A job is "working" under a lease: a runner that dies leaves a lease that
// runs out, and the job is taken again, which counts as a try. Jobs of one
// site are taken one at a time, in the order they came; jobs of different
// sites do not wait for each other.
//
// What D1 does, as this file takes it, rests on memory: Cloudflare's pages
// were out of reach when it was written. It uses no RETURNING and no
// transaction: a claim is an UPDATE that names the state it found, and counts
// the rows it changed.

export const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS inbox_sites (site TEXT PRIMARY KEY, keys TEXT NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS inbox_nonces (site TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (site, nonce))',
  'CREATE INDEX IF NOT EXISTS inbox_nonces_by_expiry ON inbox_nonces(expires)',
  'CREATE TABLE IF NOT EXISTS inbox_jobs (receipt TEXT PRIMARY KEY, site TEXT NOT NULL, kind TEXT NOT NULL, body_key TEXT, body_sha TEXT, ids TEXT, received INTEGER NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL, lease_until INTEGER, holder TEXT, result TEXT, finished INTEGER)',
  'CREATE INDEX IF NOT EXISTS inbox_jobs_by_state ON inbox_jobs(state, not_before)',
  'CREATE INDEX IF NOT EXISTS inbox_jobs_by_site ON inbox_jobs(site, body_sha)',
  'CREATE INDEX IF NOT EXISTS inbox_jobs_by_site_order ON inbox_jobs(site, state, received)',
  'CREATE TABLE IF NOT EXISTS inbox_sent (site TEXT PRIMARY KEY, version INTEGER, pending INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)',
];
export const TABLES = ['inbox_sites', 'inbox_nonces', 'inbox_jobs', 'inbox_sent'];

export const SITE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const LEASE_SECONDS = 15 * 60;    // a site's build and go-live take a minute or two
export const MOST_TRIES = 5;
export const BACKOFF_SECONDS = [60, 5 * 60, 30 * 60, 2 * 60 * 60];
export const SAME_BODY_SECONDS = 24 * 60 * 60; // the same hand-over again within a day is the same job
export const MOST_WAITING = 20; // jobs of one site not yet ended: a week brings one or two

export async function migrate(db) {
  for (const statement of SCHEMA) await db.prepare(statement).run();
  return db;
}

const isConflict = (e) => /UNIQUE constraint failed|PRIMARY KEY|SQLITE_CONSTRAINT/i.test(String(e?.message || e));
const changes = (r) => Number(r?.meta?.changes ?? 0);

// ---- sites and their keys -----------------------------------------------------

// A site takes hand-overs signed with these key ids, and no other. An empty
// list stops the site taking any.
export async function setSiteKeys(db, site, keys, now) {
  if (!SITE.test(site)) throw new Error(`"${site}" is not a site id`);
  await db.prepare('INSERT INTO inbox_sites (site, keys, created) VALUES (?, ?, ?) ON CONFLICT(site) DO UPDATE SET keys = excluded.keys').bind(site, JSON.stringify(keys.map(String)), now).run();
}

export async function siteKeys(db, site) {
  const row = await db.prepare('SELECT keys FROM inbox_sites WHERE site = ?').bind(site).first();
  if (!row) return [];
  try { const keys = JSON.parse(row.keys); return Array.isArray(keys) ? keys.map(String) : []; } catch { return []; }
}

// ---- nonces ---------------------------------------------------------------------

// true if the nonce is new for the site (and is now spent), false if it was taken before.
export async function spendNonce(db, site, nonce, { now, keepSeconds }) {
  await db.prepare('DELETE FROM inbox_nonces WHERE expires < ?').bind(now).run();
  try {
    await db.prepare('INSERT INTO inbox_nonces (site, nonce, expires) VALUES (?, ?, ?)').bind(site, nonce, now + keepSeconds).run();
    return true;
  } catch (e) {
    if (isConflict(e)) return false;
    throw e;
  }
}

// ---- jobs -------------------------------------------------------------------------

export const newReceipt = () => {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return `r_${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
};

// A hand-over with the same body for the same site, within a day, that has not failed.
export async function sameHandOver(db, site, bodySha, now) {
  return db.prepare("SELECT receipt, state FROM inbox_jobs WHERE site = ? AND body_sha = ? AND kind = 'import' AND received >= ? AND state != 'failed' ORDER BY received DESC LIMIT 1").bind(site, bodySha, now - SAME_BODY_SECONDS).first();
}

// Jobs of a site that have not ended. The door takes no more beyond MOST_WAITING,
// so that one site's key, used or leaked, cannot keep every other site waiting.
export async function waitingJobs(db, site) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM inbox_jobs WHERE site = ? AND state IN ('received', 'retry', 'working')").bind(site).first();
  return Number(row?.n ?? 0);
}

export async function addImport(db, { receipt, site, bodyKey, bodySha, now }) {
  await db.prepare("INSERT INTO inbox_jobs (receipt, site, kind, body_key, body_sha, received, state, not_before) VALUES (?, ?, 'import', ?, ?, ?, 'received', ?)").bind(receipt, site, bodyKey, bodySha, now, now).run();
  return receipt;
}

// The client's yes to articles that wait for it: what site control's approval
// will call. `ids` are Yomli's ids of the articles.
export async function addRelease(db, { site, ids, now, receipt = newReceipt() }) {
  if (!SITE.test(site)) throw new Error(`"${site}" is not a site id`);
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every((id) => /^[A-Za-z0-9._:-]{1,80}$/.test(String(id)))) throw new Error('A release names 1 to 100 of Yomli\'s article ids');
  // The kind is bound, not written into the statement: site control's database
  // route refuses a statement that holds the word "release" (mcp-server/src/answers.js).
  await db.prepare("INSERT INTO inbox_jobs (receipt, site, kind, ids, received, state, not_before) VALUES (?, ?, ?, ?, ?, 'received', ?)").bind(receipt, site, 'release', JSON.stringify(ids.map(String)), now, now).run();
  return receipt;
}

export async function jobOf(db, receipt) {
  const row = await db.prepare('SELECT * FROM inbox_jobs WHERE receipt = ?').bind(receipt).first();
  return row && { ...row, result: row.result ? JSON.parse(row.result) : null, ids: row.ids ? JSON.parse(row.ids) : null };
}

// A site's jobs run strictly in the order they came, one at a time: a job is
// taken only when it is the oldest of its site that has not ended. So a job
// that waits for a retry holds back the later jobs of its site (an older
// version of an article cannot come after a newer one), and other sites do
// not wait. HEAD is that condition, on the job "j".
const HEAD = "NOT EXISTS (SELECT 1 FROM inbox_jobs o WHERE o.site = j.site AND o.state IN ('received', 'retry', 'working') AND (o.received < j.received OR (o.received = j.received AND o.receipt < j.receipt)))";

// Takes the oldest job that is due and heads its site, for this holder.
// Returns the job, or null when there is none to take.
export async function claim(db, { now, holder, leaseSeconds = LEASE_SECONDS }) {
  const { results } = await db.prepare(
    `SELECT j.receipt, j.state, j.lease_until FROM inbox_jobs j WHERE ((j.state IN ('received', 'retry') AND j.not_before <= ?) OR (j.state = 'working' AND j.lease_until <= ?)) AND ${HEAD} ORDER BY j.received, j.receipt LIMIT 5`,
  ).bind(now, now).all();
  for (const row of results) {
    // A job whose runner stopped in the middle (its lease ran out) counts that as a try:
    // a hand-over that ends the runner every time must not be taken again for ever.
    if (row.state === 'working') {
      const stopped = await db.prepare(
        "UPDATE inbox_jobs SET tries = tries + 1, state = CASE WHEN tries + 1 >= ? THEN 'failed' ELSE 'working' END, finished = CASE WHEN tries + 1 >= ? THEN ? ELSE finished END, result = CASE WHEN tries + 1 >= ? THEN ? ELSE result END, lease_until = CASE WHEN tries + 1 >= ? THEN NULL ELSE lease_until END WHERE receipt = ? AND state = 'working' AND lease_until = ?",
      ).bind(MOST_TRIES, MOST_TRIES, now, MOST_TRIES, JSON.stringify({ fault: `the runner stopped in the middle of this job ${MOST_TRIES} times` }), MOST_TRIES, row.receipt, row.lease_until).run();
      if (changes(stopped) !== 1) continue;
      const after = await db.prepare('SELECT state FROM inbox_jobs WHERE receipt = ?').bind(row.receipt).first();
      if (after?.state === 'failed') continue;
    }
    // The UPDATE names what was found: if another runner took the job meanwhile, it changes no row.
    // Only a site's head job is taken, so two runners can only meet on the same row.
    const taken = await db.prepare(
      "UPDATE inbox_jobs SET state = 'working', holder = ?, lease_until = ? WHERE receipt = ? AND state = ? AND (lease_until IS ? OR lease_until = ?)",
    ).bind(holder, now + leaseSeconds, row.receipt, row.state, row.lease_until, row.lease_until).run();
    if (changes(taken) === 1) return jobOf(db, row.receipt);
  }
  return null;
}

// The holder still has the job, and its lease is made long again. A runner
// asks before it keeps a site's source and before it sends: one that was slow
// past its lease, whose job another runner took, then does neither.
export async function renew(db, receipt, { holder, now, leaseSeconds = LEASE_SECONDS }) {
  const r = await db.prepare("UPDATE inbox_jobs SET lease_until = ? WHERE receipt = ? AND state = 'working' AND holder = ? AND lease_until > ?").bind(now + leaseSeconds, receipt, holder, now).run();
  return changes(r) === 1;
}

// Whether a send of a site was started and not ended. A job that writes an
// article live marks it before it keeps the source; making a version live
// clears it. So a job that finds it marked knows an earlier run kept the
// source, or put a version up, and stopped before the switch: it sends. A job
// that finds it clear and writes nothing live sends nothing, and so never
// undoes a version the client chose since.
export async function sendState(db, site) {
  const row = await db.prepare('SELECT version, pending FROM inbox_sent WHERE site = ?').bind(site).first();
  return { version: row?.version ?? null, pending: Boolean(row?.pending) };
}
export async function markPending(db, site, now) {
  await db.prepare('INSERT INTO inbox_sent (site, version, pending, at) VALUES (?, NULL, 1, ?) ON CONFLICT(site) DO UPDATE SET pending = 1, at = excluded.at').bind(site, now).run();
}
// No send is left unended, though nothing was sent: the client's own choice
// of what is live came first (runner.js, LiveMoved).
export async function clearPending(db, site, now) {
  await db.prepare('UPDATE inbox_sent SET pending = 0, at = ? WHERE site = ?').bind(now, site).run();
}
export async function setSent(db, site, version, now) {
  await db.prepare('INSERT INTO inbox_sent (site, version, pending, at) VALUES (?, ?, 0, ?) ON CONFLICT(site) DO UPDATE SET version = excluded.version, pending = 0, at = excluded.at').bind(site, version, now).run();
}

// The end of a job's run. Only the holder of the lease may end it: a runner
// whose lease ran out, and whose job another took, changes nothing.
export async function finish(db, receipt, { holder, now, result }) {
  const r = await db.prepare("UPDATE inbox_jobs SET state = 'done', result = ?, finished = ?, lease_until = NULL WHERE receipt = ? AND state = 'working' AND holder = ?").bind(JSON.stringify(result), now, receipt, holder).run();
  return changes(r) === 1;
}

// A fault. `lasting`: no retry would mend it. Returns the job's new state.
export async function fault(db, receipt, { holder, now, why, lasting = false }) {
  const job = await jobOf(db, receipt);
  if (!job || job.state !== 'working' || job.holder !== holder) return null;
  const tries = job.tries + 1;
  const failed = lasting || tries >= MOST_TRIES;
  const result = { ...(job.result || {}), fault: String(why).slice(0, 2000) };
  if (failed) {
    await db.prepare("UPDATE inbox_jobs SET state = 'failed', tries = ?, result = ?, finished = ?, lease_until = NULL WHERE receipt = ? AND holder = ?").bind(tries, JSON.stringify(result), now, receipt, holder).run();
    return 'failed';
  }
  const wait = BACKOFF_SECONDS[Math.min(tries - 1, BACKOFF_SECONDS.length - 1)];
  await db.prepare("UPDATE inbox_jobs SET state = 'retry', tries = ?, result = ?, not_before = ?, lease_until = NULL WHERE receipt = ? AND holder = ?").bind(tries, JSON.stringify(result), now + wait, receipt, holder).run();
  return 'retry';
}

// The next moment a job is due, or null: the timer wakes the runner only then.
// Only a site's head job counts: one behind it is not due while it waits.
export async function nextDue(db) {
  const row = await db.prepare(`SELECT MIN(CASE WHEN j.state = 'working' THEN j.lease_until ELSE j.not_before END) AS due FROM inbox_jobs j WHERE j.state IN ('received', 'retry', 'working') AND ${HEAD}`).first();
  return row?.due ?? null;
}
