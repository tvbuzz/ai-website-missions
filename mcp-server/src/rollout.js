// A new shared core, rolled out to the sites that are already live, with no
// person in the loop.
//
// The goal's promise: something new is added to the core once, and every
// site gets it. A site gets a core change at its next build; this module is
// what builds the sites that nobody touches. For each live site it
//
//   1. builds the content that is live now on the core this server runs, and
//      runs the same check a client's preview runs (env.check): the build's
//      own gates (a fact that waits for the client, one that may never be
//      shown, a broken schema graph) stop it there;
//   2. compares the new build with the build that is live, file by file. A
//      change a visitor would see is not rolled out: what the client signed
//      off stays as it is until the client's own next publish (allowVisible
//      lifts that for one roll-out). The host's header rules, robots.txt
//      and a page's robots tag count as seen: they decide whether the site
//      can be found and how its pages load. Where a browser is at hand, the
//      scorecard reads both builds, and a site whose schema, feeds, links or
//      page basics would score lower stays as it is;
//   3. writes the step into the site's version log: a version of its own,
//      by "core roll-out", with the content of the live version unchanged.
//      A draft that was ahead of the live site is put back on top as the
//      next version, so the client's draft is exactly what it was;
//   4. puts the build up under that version and makes it live through the
//      same publisher, so the host's own refusals (the store's token, the
//      site's offers, a draft) stop it as they stop any publish, and writes
//      the entry in the live log. The client, or their assistant, sees the
//      step in get_history and takes it back with undo. If the host refuses,
//      a further version says in the history that the update did not go live.
//
// A site that fails any of it stays on its last good version, and the run's
// report names it with the reason.
//
// Not all at once: sites go in waves (one site first, then up to a quarter,
// then the rest), and after each wave every site it moved is looked at once
// more as the host serves it: with the go-live module, every file is fetched
// from the site's live address and compared with the build. A site that fails
// that look is taken back. Too many failures stop the run, and stopping turns
// the hold on.
//
// The hold is the one switch. While it is on, no site is moved to a new
// core; every site that a roll-out moved to the core under suspicion is
// taken back to the build it served before, the last good core; and nothing
// built on that core goes live, not a client's publish, not an undo to such
// a build, not a new site's first go-live (heldCoreRefusal, which tools.js
// and admin.js ask). A site that went live on that core by a publish of its
// own before the hold is not taken back, since that would undo the client's
// own words without their say: the hold names it (stayed). The switch
// is one row in the database, read before every site a run moves and at
// every pass of the runner, so every server obeys it. Only a person, or a
// command, turns it off again (release); a release starts the roll-out
// afresh.
//
// What stays as it is, and is named as such: a site that has never been
// live; a site whose settings make it a draft; a site whose live build is
// on this core already; a site whose client took a roll-out back (it stays
// on the core it went back to until its own next publish, which builds on
// the current core like every publish). A site whose new build would show a
// fact that waits for its client fails the build's own gate and stays as
// it is. policy.holdWaitingSites keeps back, besides, every site whose brief
// or settings list such a fact at all, bar a fact that the client's own
// cleared lines state whole (waitingFor).
//
// Nothing here loads the generator in the server's process: the check runs
// where it always runs (build.js, checker.js), the core's identity is read
// by a process of its own (core-identity.js), and so is the scorecard
// (score-process.js), and so is the core's rule for what a client's own
// cleared lines state (stated-process.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnv } from './childenv.js';
import { PublishError, LiveMoved } from './publisher.js';
import { StoreError } from './store.js';
import { photoCopiesOf } from './build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..', '..');

// Who a roll-out's versions and live entries are by, in every site's log.
export const ROLLOUT_BY = Object.freeze({ account: 'studio', assistant: Object.freeze({ name: 'core roll-out' }) });
export const ROLLOUT_TOOL = 'core_rollout';

// How a site's live log names the two steps of this module.
export const HOW = { rolled: 'core_rollout', back: 'core_back' };
// Who turned the hold on when a run stopped itself. Such a hold is about the
// core that failed: it lapses when the server builds with another core. A
// hold a person turns on lasts until a person turns it off.
export const STOPPED_ITSELF = 'the roll-out';

export const DEFAULT_POLICY = Object.freeze({
  // The waves, each a number of sites or a share of all the run's sites,
  // counted from the start of the run: one site first, then up to a quarter,
  // then all.
  waves: Object.freeze([Object.freeze({ sites: 1 }), Object.freeze({ share: 0.25 }), Object.freeze({ share: 1 })]),
  // The run stops, and the hold goes on, when this many sites have failed,
  stopAfterFailures: 3,
  // or when more than this share of the sites tried have failed, once at least `shareAfter` were tried,
  stopAboveShare: 0.25,
  shareAfter: 4,
  // or when every site of the first wave failed.
  stopIfFirstWaveFails: true,
  // A change a visitor would see goes out only on the client's own next publish, unless this says otherwise.
  allowVisible: false,
  // Keep back every site whose brief or settings list a fact that waits for the client (see the head of this file).
  holdWaitingSites: false,
});

const rm = (dir) => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); };
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const plain = (e) => String(e?.message || e).slice(0, 400);

// ---- the core this server builds with ---------------------------------------------

// The core's name, version and digest, as a build records them, read by a
// process of its own (core-identity.js; importing the core here would load
// the generator into the server's process). coreDir: the folder of the core;
// the repository's own by default.
export function probeCore(coreDir = path.join(REPO, 'core'), { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, 'core-identity.js'), path.resolve(coreDir)], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(process.env) });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { reject(new Error(`the core's version could not be read: ${err.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`)); return; }
      try { const c = JSON.parse(out); if (!c.digest) throw new Error('no digest'); resolve(c); } catch (e) { reject(new Error(`the core's version could not be read: ${e.message}`)); }
    });
  });
}

// ---- what a build holds, and what differs between two --------------------------------

// Every file under a folder, by its path with "/", to the sha256 of its bytes.
// Only plain files: a shortcut is not followed.
export function filesOf(dir) {
  const out = {};
  const root = path.resolve(dir);
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[p] = sha256(fs.readFileSync(path.join(root, p)));
    }
  };
  if (fs.existsSync(root)) walk('');
  return out;
}

// Files that decide who gets the site and how, though no visitor reads them:
// the host's header rules (what a browser may load, what search engines may
// keep), its redirects, and robots.txt. A core change to them could hide every
// site from search or break its pages, so it goes out only with the client's
// own publish, as a change a visitor sees does.
const DECIDES = /(^|\/)(_headers|_redirects|robots\.txt)$/i;
// Files that only programs read: feeds, the sitemap, llms.txt, data files.
// A change in them is the foundation's.
const MACHINE = /(^|\/)llms\.txt$|\.(xml|json|txt)$/i;
// What a visitor does not see of a page: the schema data, the head's
// statements for feed readers and share cards, and the hints that only
// change how fast it loads. Everything else of the page (its title, its
// style, its body, the scripts and pictures it names) is seen, and so are
// the tags that tell search engines whether to keep it (robots, googlebot,
// bingbot), for the reason above.
const UNSEEN_IN_PAGE = [
  /<script type="application\/ld\+json">[\s\S]*?<\/script>/gi,
  /<meta\s(?![^>]*\b(?:charset|http-equiv)\b)(?![^>]*\bname="(?:viewport|theme-color|color-scheme|robots|googlebot|bingbot)")[^>]*>/gi,
  /<link\s[^>]*\brel="(?:canonical|alternate|license|me|author|sitemap|preconnect|dns-prefetch|preload|prefetch|modulepreload)"[^>]*>/gi,
];
export const seenPart = (html) => UNSEEN_IN_PAGE.reduce((t, re) => t.replace(re, ''), String(html)).replace(/\s+/g, ' ').trim();

// Compares the public files of two builds. Answers which files differ and
// whether a visitor would see any of it:
//   same        true when every file is the same
//   foundation  files that differ only where a visitor does not look
//   visible     files that differ where a visitor looks (a page's body or
//               style, a picture, a script, a page added or gone, a redirect),
//               or in what decides who gets the site (header rules,
//               robots.txt, a page's robots tag)
export function compareBuilds(oldDir, newDir) {
  const a = filesOf(oldDir), b = filesOf(newDir);
  const all = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const foundation = [], visible = [];
  for (const p of all) {
    if (a[p] === b[p]) continue;
    if (DECIDES.test(p)) { visible.push(p); continue; }
    if (MACHINE.test(p)) { foundation.push(p); continue; }
    if (/\.html?$/i.test(p) && a[p] && b[p]) {
      const seenA = seenPart(fs.readFileSync(path.join(oldDir, p), 'utf8'));
      const seenB = seenPart(fs.readFileSync(path.join(newDir, p), 'utf8'));
      (seenA === seenB ? foundation : visible).push(p);
      continue;
    }
    visible.push(p);
  }
  return { same: foundation.length === 0 && visible.length === 0, foundation, visible };
}

// ---- the scorecard, where a browser is at hand ----------------------------------------

const SCORE_SCRIPT = path.join(here, 'score-process.js');
const PARTS = ['schema', 'feeds', 'links', 'basics'];

// Scores the build in each folder (each holds public/) with the scorecard's
// schema, feeds, links and page basics, in a process of its own. Answers
// { ran: false, why } where it cannot run (no browser on this machine), and
// otherwise { ran: true, old, new, lower: [the parts that score lower] }.
// Speed is not scored: its runs vary by more than a core change is likely to
// move it, and it takes a minute a site.
export function scoreBuilds(oldDir, newDir, { timeoutMs = 240000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCORE_SCRIPT, oldDir, newDir], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(process.env), detached: true });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => { late = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, timeoutMs);
    child.stdout.on('data', (c) => { if (out.length < 200000) out += c; });
    child.stderr.on('data', (c) => { if (err.length < 200000) err += c; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ran: false, why: `the scorecard could not start: ${plain(e)}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
      if (late) { resolve({ ran: false, failed: true, why: `the scorecard did not finish within ${Math.round(timeoutMs / 1000)} seconds` }); return; }
      if (code === 2) { resolve({ ran: false, why: 'no browser on this machine, so the scorecard does not apply here' }); return; }
      if (code !== 0) { resolve({ ran: false, failed: true, why: `the scorecard stopped: ${err.trim().split('\n').slice(-2).join(' ').slice(0, 300)}` }); return; }
      try {
        const { old: before, new: after } = JSON.parse(out);
        const lower = PARTS.filter((p) => typeof before[p] === 'number' && typeof after[p] === 'number' && after[p] < before[p]);
        resolve({ ran: true, old: before, new: after, lower });
      } catch (e) { resolve({ ran: false, failed: true, why: `the scorecard's answer could not be read: ${plain(e)}` }); }
    });
  });
}

// ---- a site's facts that wait for its client --------------------------------------

// The facts a site's brief and settings list as waiting for the client: a
// proof line that may not be shown yet, a person to confirm, an entry of
// the settings' own list (foundation/unconfirmed.js names the same three).
// An entry that the client's own cleared lines state whole (a year drafted
// from an old site, "1998", beside their "Trading since 1998") waits for
// nobody: `stated` holds the ids of such entries, as the core's rule names
// them (statedEntries), the same rule by which the build looks for nothing
// of it and the review asks nothing of it, so all three agree. Only for
// policy.holdWaitingSites.
export function waitingFor(brief, settings, stated = new Set()) {
  const out = [];
  for (const p of brief?.proof || []) if (p && p.may_show !== 'yes' && p.may_show !== 'no') out.push(`proof line ${p.id}`);
  for (const person of settings?.people || []) if (person?.to_confirm === true) out.push(`the person ${person.id}`);
  for (const e of settings?.unconfirmed || []) {
    if (e?.id && stated.has(e.id)) continue;
    out.push(e?.id ? `"${e.id}" in the settings' list of what is unconfirmed` : `proof line ${e?.proof}`);
  }
  return out;
}

// The ids of the settings' own entries that the client's cleared lines state
// whole, by the core's rule (statedByProof), read by a process of its own
// (stated-process.js). None where there is no such entry to ask about, or
// where the answer cannot be had: then every entry still waits, as before.
const STATED_SCRIPT = path.join(here, 'stated-process.js');
export function statedEntries(brief, settings, { timeoutMs = 30000 } = {}) {
  if (!Array.isArray(settings?.unconfirmed) || !settings.unconfirmed.some((e) => e?.id)) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    const none = () => resolve(new Set());
    let child;
    try { child = spawn(process.execPath, [STATED_SCRIPT], { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'], env: childEnv(process.env) }); } catch { none(); return; }
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { if (out.length < 200000) out += c; });
    child.stderr.on('data', () => {});
    for (const s of [child.stdin, child.stdout, child.stderr]) s.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); none(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { none(); return; }
      try { const ids = JSON.parse(out); resolve(new Set(Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [])); } catch { none(); }
    });
    child.stdin.end(JSON.stringify({ brief: brief ?? {}, settings: settings ?? {} }));
  });
}

// ---- the record of a roll-out --------------------------------------------------------

// One row of core_rollout for the hold, one for the run.
const get = async (db, name) => { const row = await db.prepare('SELECT value FROM core_rollout WHERE name = ?').bind(name).first(); return row ? JSON.parse(row.value) : null; };
const put = (db, name, value) => db.prepare('INSERT INTO core_rollout (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').bind(name, JSON.stringify(value)).run();

// The hold, as the database has it: { on, at, by, why, core } or null.
export const readHold = (db) => get(db, 'hold');
// The switch, without acting on it: every server's runner acts at its next
// pass, and a run reads it before every site. core: the core under suspicion.
export async function setHold(db, { on, why = null, by = 'a person', core = null, at = new Date().toISOString() }) {
  const value = { on: on === true, at, by, ...(why ? { why: String(why).slice(0, 300) } : {}), ...(core ? { core } : {}) };
  await put(db, 'hold', value);
  return value;
}
export const readRun = (db) => get(db, 'run');

// While the hold is on and names a core, nothing built on that core goes
// live: not a client's publish, not an undo that puts such a build back, not
// a new site's first go-live. Answers the words of the refusal, or null.
// core: the core a build records (a preview's record has it), or null for
// one that records none, which is not refused.
export async function heldCoreRefusal(db, core) {
  if (!core?.digest) return null;
  const hold = await readHold(db);
  if (!hold?.on || !hold.core?.digest || hold.core.digest !== core.digest) return null;
  return `The studio has held back the shared core this version was built on (${hold.core.version}), so nothing built on it goes live until the studio lifts the hold. Nothing was changed; the draft is kept. Tell the client the change is saved and waits for the studio, and try again later`;
}

// One server runs the roll-out at a time: a pass holds the 'lease' row, and
// renews it while it runs. A lease that ran out (its server stopped) is
// taken over. The switch needs no lease: a run reads it before every site.
async function takeLease(db, holder, seconds) {
  const now = Date.now();
  const got = await db.prepare("INSERT INTO core_rollout (name, value) VALUES ('lease', ?1) ON CONFLICT (name) DO UPDATE SET value = excluded.value WHERE json_extract(core_rollout.value, '$.until') < ?2 OR json_extract(core_rollout.value, '$.holder') = ?3")
    .bind(JSON.stringify({ holder, until: now + seconds * 1000 }), now, holder).run();
  return got?.meta?.changes === 1;
}
const dropLease = (db, holder) => db.prepare("DELETE FROM core_rollout WHERE name = 'lease' AND json_extract(value, '$.holder') = ?").bind(holder).run();

// ---- the roll-out ---------------------------------------------------------------------

// sites, db: as the server has them (store.js, db.js);
// publisher: the server's publisher (publisher.js or golive.js);
// check: the server's check, (store, n) => the check's answer (build.js, checker.js);
// core: the core this server builds with, { version, digest }, or a function
//   that answers it; read by probeCore() by default;
// score: (oldDir, newDir) => the scorecard's answer (scoreBuilds), or null for none;
// liveCheck: ({ id, version, files, publisher }) => { ok, why }: the look at a
//   site as the host serves it, after its wave (liveServesChecked by default);
// inSiteLine: (siteId, fn) => runs fn when no tool of this process is
//   changing that site or its live state (tools.js); without it, fn at once;
// policy: see DEFAULT_POLICY.
export function coreRollout({ sites, db, publisher, check, core = () => probeCore(), score = null, liveCheck = liveServesChecked, inSiteLine = (id, fn) => fn(), policy = {}, log = () => {}, now = () => new Date(), leaseSeconds = 600 }) {
  if (!sites || !db || !publisher || !check) throw new Error('coreRollout needs the sites, the database, the publisher and the check');
  const P = { ...DEFAULT_POLICY, ...policy };
  const holder = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  let coreNow = null;
  const target = async () => {
    if (coreNow) return coreNow;
    const c = typeof core === 'function' ? await core() : core;
    if (!c?.digest) throw new Error('the core to roll out has no digest');
    coreNow = { version: String(c.version), digest: String(c.digest) };
    return coreNow;
  };
  const stamp = () => now().toISOString();
  // One pass at a time in this process: the runner's timer, a command and a test never cross.
  let line = Promise.resolve();
  const inTurn = (fn) => { const next = line.then(fn, fn); line = next.catch(() => {}); return next; };

  // ---- one site ----

  // The build a site serves now, and the version whose content it is.
  const liveOf = (store) => {
    const entry = store.live();
    if (!entry) return null;
    return { entry, build: entry.serves_build_of ?? entry.version, content: entry.version };
  };
  const coreOfBuild = (store, run, id, build) => store.preview(build)?.core ?? run.known?.[id]?.[build] ?? null;
  const clientTookBack = (logEntries) => {
    const last = logEntries.at(-1);
    if (!last || last.how !== 'take_back') return false;
    const lastPublish = logEntries.findLastIndex((e) => e.how === 'publish');
    return logEntries.findLastIndex((e) => e.how === HOW.rolled) > lastPublish;
  };

  // What a site is, before anything is built: a reason it stays as it is, or null.
  async function stays(store, run, id, t) {
    const live = liveOf(store);
    if (!live) return { outcome: 'skipped', reason: 'it has never been live' };
    let settings = {}, brief = {};
    try { settings = JSON.parse(store.readText(live.content, 'site.json') || '{}'); } catch { /* the check says what is wrong */ }
    try { brief = JSON.parse(store.readText(live.content, 'brief.json') || '{}'); } catch { /* the same */ }
    if (settings.draft === true) return { outcome: 'skipped', reason: 'its settings make it a draft' };
    const c = coreOfBuild(store, run, id, live.build);
    if (c?.digest === t.digest) return { outcome: 'skipped', reason: 'its live build is on this core already', on_core: true };
    if (clientTookBack(store.liveLog())) return { outcome: 'skipped', reason: 'its client took a core roll-out back; it stays on the core it went back to until its own next publish' };
    if (P.holdWaitingSites) {
      // The core's rule is asked only where it can free the site: no proof line or person waits.
      let waiting = waitingFor(brief, settings);
      if (waiting.length && !waitingFor(brief, { ...settings, unconfirmed: [] }).length) waiting = waitingFor(brief, settings, await statedEntries(brief, settings));
      if (waiting.length) return { outcome: 'skipped', reason: `facts wait for its client: ${waiting.slice(0, 5).join(', ')}${waiting.length > 5 ? ', …' : ''}` };
    }
    return null;
  }

  // Builds, checks, compares and, if all holds, makes live one site. Answers
  // its outcome; never throws for the site's own sake.
  async function rollSite(id, run, t) {
    const store = await sites.open(id);
    const kept = await stays(store, run, id, t);
    if (kept) return kept;
    const live = liveOf(store);
    const fromCore = coreOfBuild(store, run, id, live.build);
    const from = { version: live.content, build: live.build, core: fromCore?.version ?? null };
    const r = await check(store, live.content);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'core-rollout-'));
    try {
      if (r.ran !== true) return { outcome: 'failed', from, reason: `the check could not run: ${r.summary}` };
      if (r.passed !== true || !r.outDir) return { outcome: 'failed', from, reason: `the new build did not pass its check: ${r.summary}`, problems: (r.problems || []).slice(0, 10) };
      const built = r.manifest?.core;
      if (built?.digest !== t.digest) return { outcome: 'failed', from, reason: `the check built it on core ${built?.version ?? 'unknown'} (${built?.digest ?? 'no digest'}), not on the core being rolled out` };
      if (r.manifest?.draft === true) return { outcome: 'failed', from, reason: 'the new build is a draft, and a draft is never made live' };
      // The build that is live now, as the host serves it.
      const oldPub = path.join(work, 'old', 'public');
      const serving = await publisher.liveVersion(id);
      if (serving !== live.build) return { outcome: 'failed', from, reason: `the publisher has the build of version ${serving} live, and the site's log says ${live.build}; the next start settles the two` };
      const exported = await exportBuild(publisher, id, null, oldPub);
      if (!exported) return { outcome: 'failed', from, reason: `the build that is live (of version ${live.build}) could not be read back from the publisher, so the two cannot be compared` };
      const newPub = path.join(r.outDir, 'public');
      const diff = compareBuilds(oldPub, newPub);
      if (diff.same) {
        // Built on this core already, though nothing recorded it: remembered, so the next pass does not build it again.
        run.known = run.known || {};
        run.known[id] = { ...(run.known[id] || {}), [live.build]: t };
        return { outcome: 'skipped', reason: 'the new build is the live build, byte for byte', on_core: true };
      }
      if (diff.visible.length && !P.allowVisible) {
        return { outcome: 'held', from, reason: `the new core changes what a visitor sees (${diff.visible.slice(0, 5).join(', ')}${diff.visible.length > 5 ? `, and ${diff.visible.length - 5} more` : ''}); it goes out with the client's own next publish, after their preview`, visible: diff.visible.length };
      }
      let scored = null;
      if (score) {
        scored = await score(path.dirname(oldPub), r.outDir);
        if (scored?.failed) return { outcome: 'failed', from, reason: scored.why };
        if (scored?.ran && scored.lower.length) return { outcome: 'failed', from, reason: `the new build scores lower on ${scored.lower.join(', ')} (${scored.lower.map((p) => `${scored.old[p]} to ${scored.new[p]}`).join('; ')})`, scores: { old: scored.old, new: scored.new } };
      }
      const files = filesOf(newPub);
      const went = await goLive(id, { r, t, live, fromCore, diff });
      if (went.outcome) return { ...went, from };
      return { outcome: 'live', from, to: { version: went.version, core: t.version }, changed: diff.foundation.length, ...(scored?.ran ? { scores: { old: scored.old, new: scored.new } } : scored ? { scores: scored.why } : {}), files };
    } catch (e) {
      if (e instanceof PublishError) return { outcome: 'failed', from, reason: `the host refused it: ${plain(e)}` };
      log({ level: 'error', site: id, rollout: `a fault: ${e?.stack || e}`.slice(0, 2000) });
      return { outcome: 'failed', from, reason: `a fault of the roll-out's own: ${plain(e)}` };
    } finally { rm(work); rm(r.dir); }
  }

  // In the site's line: the version, the draft put back on top, the upload,
  // the switch, and the log. Nothing is written if the hold went on or the
  // site moved since the check began.
  //
  // The version is written before its build goes up. The store gives a
  // version number out once, over all servers, so once it is written that
  // number is this step's alone: a client's edit on another server meanwhile
  // becomes the next number, or finds that the site moved on. Had the build
  // gone up first, under a number the store had not given out yet, it could
  // replace a client's preview of that same number made meanwhile on another
  // server, and the client's publish would then serve this build in place of
  // their words. If the build then does not go live, a version after it says
  // so in the history.
  function goLive(id, { r, t, live, fromCore, diff }) {
    return inSiteLine(id, async () => {
      if ((await readHold(db))?.on) return { outcome: 'stopped', reason: 'the hold went on before it went live' };
      const store = await sites.open(id);
      const now = store.live();
      if (!now || now.version !== live.entry.version || now.at !== live.entry.at) return { outcome: 'skipped', reason: 'its live site changed while it was being checked; the next pass looks again' };
      const head = store.head();
      const details = { core: t, from_core: fromCore ?? null, foundation_files_changed: diff.foundation.length };
      let rolled;
      try {
        rolled = await store.commit({ base: head, tree: store.tree(live.content), by: ROLLOUT_BY, tool: ROLLOUT_TOOL, restores: live.content, details, summary: `Rebuilt on the shared core ${t.version} by the studio's core update. The content is that of version ${live.content}, unchanged.` });
      } catch (e) {
        if (e instanceof StoreError && e.code === 'conflict') return { outcome: 'skipped', reason: 'its client changed the site while it was being checked, so nothing was written; the client\'s next publish builds on this core' };
        throw e;
      }
      let draft = null, madeLive = false;
      try {
        if (!store.same(head, live.content)) {
          draft = await store.commit({ base: rolled.version, tree: store.tree(head), by: ROLLOUT_BY, tool: ROLLOUT_TOOL, restores: head, details: { core: t, draft_put_back: true }, summary: `The draft as it stood before the core update (the content of version ${head}), put back on top. Nothing of the draft changed; it is not live.` });
        }
        const { url } = await publisher.preview(id, rolled.version, r.outDir);
        const photoCopies = await photoCopiesOf(store, live.content, r);
        await store.recordPreview(rolled.version, { by: ROLLOUT_BY, preview_address: url, ...(photoCopies.length ? { photo_copies: photoCopies } : {}), core: r.manifest.core, check: { ran: true, passed: true, kind: r.kind, summary: r.summary, problems: [], seconds: r.seconds ?? null }, pages: r.manifest.pages.map((p) => ({ path: p.path, sha: p.sha })) });
        // The switch is made only while the build it was rebuilt from is still
        // the one live, as the go-live module reads it under the site's lease
        // over all servers: a client who published on another server since
        // (during the upload, or before it) keeps their words live. The site's
        // log is written under the same lease, so no other server's switch
        // can land between the switch and its entry.
        await publisher.makeLive(id, rolled.version, {
          onlyIfLive: live.build,
          afterSwitch: async () => { madeLive = true; await store.setLive(rolled.version, { by: ROLLOUT_BY, how: HOW.rolled }); },
        });
      } catch (e) {
        if (e instanceof LiveMoved && !madeLive) {
          await noteNotLive(store, { rolled, live, t, why: `its client made version ${e.live ?? 'another'} live meanwhile`, nowLive: e.live }).catch((f) => log({ level: 'error', site: id, rollout: `the note that version ${rolled.version} did not go live could not be written: ${plain(f)}` }));
          return { outcome: 'skipped', reason: `its client made version ${e.live ?? 'another'} live while the rebuild went up, so the rebuild was not switched over it; the client's next publish builds on this core` };
        }
        if (!madeLive) await noteNotLive(store, { rolled, live, t, why: e instanceof PublishError ? `the host refused it (${plain(e)})` : 'the server stopped it' }).catch((f) => log({ level: 'error', site: id, rollout: `the note that version ${rolled.version} did not go live could not be written: ${plain(f)}` }));
        throw e;
      }
      await store.event({ kind: 'core_rollout', outcome: 'live', core: t, version: rolled.version, from_version: live.content, ...(draft ? { draft_put_back_as: draft.version } : {}) });
      return { version: rolled.version };
    });
  }

  // A version after one that did not go live, with the same content as the
  // newest, so that the client's history does not end on a step that never
  // happened. Not written if the publisher has that version live after all.
  async function noteNotLive(store, { rolled, live, t, why, nowLive }) {
    if ((await publisher.liveVersion(store.site.id)) === rolled.version) return null;
    const head = store.head();
    const stands = nowLive === undefined ? `The live site is still version ${live.content}, as it was` : `The live site is version ${nowLive ?? 'none'}, as its client made it`;
    return store.commit({ base: head, tree: store.tree(head), by: ROLLOUT_BY, tool: ROLLOUT_TOOL, restores: head, details: { core: t, not_live: rolled.version }, summary: `The core update of version ${rolled.version} did not go live: ${why}. ${stands}, and the draft is unchanged.` });
  }

  // Takes one site back from a roll-out step to the build it served before.
  // Only a step of this module's is taken back, and only to the core under
  // suspicion (or any, with core null). A site its client published on the
  // core under suspicion is not taken back: that would undo the client's own
  // words without their say. It is named instead ({ stayed: true }); while
  // the hold is on, no publish built on that core goes live (heldCoreRefusal).
  function takeBack(id, { why, core: suspect = null }) {
    return inSiteLine(id, async () => {
      const store = await sites.open(id);
      const logEntries = store.liveLog();
      const entry = logEntries.at(-1);
      if (entry && entry.how !== HOW.rolled && entry.how !== HOW.back && suspect) {
        const servedCore = store.preview(entry.serves_build_of ?? entry.version)?.core;
        return servedCore?.digest === suspect.digest ? { site: id, stayed: true, version: entry.version, how: entry.how } : null;
      }
      if (entry?.how !== HOW.rolled) return null;
      const rolledCore = store.preview(entry.serves_build_of ?? entry.version)?.core;
      if (suspect && rolledCore?.digest !== suspect.digest) return null;
      const before = logEntries.at(-2);
      if (!before) return null;
      const build = before.serves_build_of ?? before.version;
      await publisher.takeBack(id, build);
      await store.setLive(before.version, { by: ROLLOUT_BY, how: HOW.back, serves: build });
      await store.event({ kind: 'core_rollout', outcome: 'taken_back', core: rolledCore ?? null, version: before.version, why });
      return { site: id, back_to: before.version, build, from: entry.version };
    });
  }

  // Every site that a roll-out moved to the core under suspicion goes back.
  // Those whose client published on that core stay, and are named (stayed).
  async function holdAll(hold) {
    const back = [], failed = [], stayed = [];
    for (const id of await sites.ids()) {
      try {
        const b = await takeBack(id, { why: hold.why || 'the hold is on', core: hold.core ?? null });
        if (b?.stayed) stayed.push({ site: b.site, version: b.version, why: `version ${b.version} went live on the held core by ${b.how === 'take_back' ? 'an undo' : 'a publish'}, not by the roll-out; taking it back would undo that, so it stays, and nothing more built on that core goes live while the hold is on` });
        else if (b) back.push(b);
      } catch (e) {
        failed.push({ site: id, reason: plain(e) });
        log({ level: 'error', site: id, rollout: `the hold could not take it back: ${plain(e)}` });
      }
    }
    if (stayed.length) log({ level: 'info', rollout: `the hold leaves ${stayed.length} site${stayed.length === 1 ? '' : 's'} live on core ${hold.core?.version} by a publish of their own: ${stayed.map((x) => x.site).join(', ')}` });
    return { back, failed, stayed };
  }

  // ---- waves ----

  const tried = (run) => Object.values(run.sites).filter((s) => ['live', 'failed', 'taken_back'].includes(s.outcome));
  const failures = (run) => Object.values(run.sites).filter((s) => s.outcome === 'failed' || s.outcome === 'taken_back');
  function tooMany(run) {
    const t = tried(run).length, f = failures(run).length;
    if (f >= P.stopAfterFailures) return `${f} sites failed, and the run stops at ${P.stopAfterFailures}`;
    if (t >= P.shareAfter && f / t > P.stopAboveShare) return `${f} of the ${t} sites tried failed, more than ${Math.round(P.stopAboveShare * 100)}%`;
    const first = run.waves[0];
    if (P.stopIfFirstWaveFails && first?.done && first.sites.length && first.sites.every((id) => ['failed', 'taken_back'].includes(run.sites[id]?.outcome))) return 'every site of the first wave failed';
    return null;
  }
  // How many of the run's sites the wave after `done` waves reaches, counted from the start.
  function reach(k, total) {
    const w = P.waves[Math.min(k, P.waves.length - 1)];
    const n = w.sites != null ? w.sites : Math.ceil((w.share ?? 1) * total);
    return Math.min(total, Math.max(1, n));
  }

  async function startRun(t) {
    const run = { id: crypto.randomBytes(6).toString('hex'), core: t, started: stamp(), order: [], sites: {}, waves: [], known: {} };
    for (const id of await sites.ids()) {
      try {
        const store = await sites.open(id);
        const kept = await stays(store, run, id, t);
        if (kept) { if (!kept.on_core) run.sites[id] = kept; continue; }
        run.order.push(id);
      } catch (e) { run.sites[id] = { outcome: 'failed', reason: `it could not be opened: ${plain(e)}` }; }
    }
    run.total = run.order.length;
    await put(db, 'run', run);
    log({ level: 'info', rollout: `a roll-out of core ${t.version} (${t.digest}) begins: ${run.total} live sites to rebuild` });
    return run;
  }

  async function stop(run, why) {
    run.stopped = { at: stamp(), why };
    await put(db, 'run', run);
    const hold = await setHold(db, { on: true, why: `the roll-out stopped itself: ${why}`, by: STOPPED_ITSELF, core: run.core, at: stamp() });
    log({ level: 'error', rollout: `the roll-out of core ${run.core.version} stopped: ${why}; the hold is on` });
    const held = await holdAll(hold);
    run.hold = { at: stamp(), back: held.back.map((b) => b.site), failed: held.failed, stayed: held.stayed };
    await put(db, 'run', run);
    return held;
  }

  // One pass. With the hold on: every site the roll-out moved to the core
  // under suspicion goes back, and nothing else happens. Otherwise: up to
  // maxWaves waves of the run of the current core, started if there is none.
  async function pass({ maxWaves = Infinity } = {}) {
    // The hold is obeyed even when the core cannot be read.
    let t = null, unread = null;
    try { t = await target(); } catch (e) { unread = e; }
    let hold = await readHold(db);
    if (t && hold?.on && hold.by === STOPPED_ITSELF && hold.core?.digest && hold.core.digest !== t.digest) {
      hold = await setHold(db, { on: false, by: STOPPED_ITSELF, why: `core ${t.version} replaced core ${hold.core.version}, which the roll-out stopped on`, at: stamp() });
      log({ level: 'info', rollout: hold.why });
    }
    if (hold?.on) {
      const held = await holdAll(hold);
      return { held: true, hold, ...held, run: await readRun(db) };
    }
    if (!t) throw unread;
    let run = await readRun(db);
    if (!run || run.core?.digest !== t.digest || run.released) run = await startRun(t);
    if (run.stopped || run.finished) return { run };
    let waves = 0;
    while (waves < maxWaves) {
      const done = run.order.filter((id) => run.sites[id]).length;
      if (done >= run.order.length) break;
      const k = run.waves.length;
      const upTo = Math.max(done + 1, reach(k, run.total));
      const wave = { n: k + 1, started: stamp(), sites: [] };
      run.waves.push(wave);
      const moved = [];
      for (const id of run.order) {
        if (run.sites[id]) continue;
        if (run.order.filter((x) => run.sites[x]).length >= upTo) break;
        const holdNow = await readHold(db);
        if (holdNow?.on) { wave.done = stamp(); await put(db, 'run', run); return { run, interrupted: 'the hold went on', ...(await holdAll(holdNow)) }; }
        let out;
        try { out = await rollSite(id, run, t); } catch (e) { out = { outcome: 'failed', reason: `it could not be rolled out: ${plain(e)}` }; }
        if (out.outcome === 'stopped') { wave.done = stamp(); await put(db, 'run', run); return { run, interrupted: out.reason, ...(await holdAll(await readHold(db))) }; }
        const { files, ...kept } = out;
        run.sites[id] = { ...kept, at: stamp(), wave: wave.n };
        wave.sites.push(id);
        if (out.outcome === 'live') moved.push({ id, version: out.to.version, files });
        else if (out.outcome !== 'live') { try { const store = await sites.open(id); if (['failed', 'held'].includes(out.outcome)) await store.event({ kind: 'core_rollout', outcome: out.outcome, core: t, reason: out.reason }); } catch { /* the report names it all the same */ } }
        await put(db, 'run', run);
        const why = out.outcome === 'failed' ? tooMany(run) : null;
        if (why) { wave.done = stamp(); await stop(run, why); return { run, stopped: why }; }
      }
      // The look after the wave: each site it moved, as the host serves it.
      for (const m of moved) {
        let seen;
        try { seen = await liveCheck({ id: m.id, version: m.version, files: m.files, publisher }); } catch (e) { seen = { ok: false, why: `the look could not be taken: ${plain(e)}` }; }
        if (seen?.ok) continue;
        const why = `after its wave, the host's copy did not hold: ${seen?.why || 'no answer'}`;
        let back = null;
        try { back = await takeBack(m.id, { why, core: t }); } catch (e) { log({ level: 'error', site: m.id, rollout: `it could not be taken back: ${plain(e)}` }); }
        run.sites[m.id] = { ...run.sites[m.id], outcome: 'taken_back', reason: why, ...(back ? { back_to: back.back_to } : { back_to: null }) };
      }
      wave.done = stamp();
      await put(db, 'run', run);
      const why = tooMany(run);
      if (why) { await stop(run, why); return { run, stopped: why }; }
      waves += 1;
    }
    if (run.order.every((id) => run.sites[id])) { run.finished = stamp(); await put(db, 'run', run); log({ level: 'info', rollout: summaryLine(run) }); }
    return { run };
  }

  // A pass under the lease, renewed while it runs.
  async function leased(options) {
    if (!(await takeLease(db, holder, leaseSeconds))) return { busy: 'another server is running the roll-out' };
    const renew = setInterval(() => { takeLease(db, holder, leaseSeconds).catch((e) => log({ level: 'error', rollout: `the lease could not be renewed: ${plain(e)}` })); }, Math.max(1000, (leaseSeconds * 1000) / 3));
    renew.unref?.();
    try { return await pass(options); } finally { clearInterval(renew); await dropLease(db, holder).catch(() => {}); }
  }

  return {
    target,
    // One pass, in turn with any other.
    run: (options) => inTurn(() => leased(options)),
    // The switch on: the database first, so every run stops before its next
    // site, then every site moved to the core under suspicion goes back.
    hold: ({ why = 'held by a person', by = 'a person' } = {}) => inTurn(async () => {
      const run = await readRun(db);
      const hold = await setHold(db, { on: true, why, by, core: run?.core ?? null, at: stamp() });
      return { hold, ...(await holdAll(hold)) };
    }),
    // The switch off. The next pass starts the roll-out of the current core afresh.
    release: ({ by = 'a person' } = {}) => inTurn(async () => {
      const hold = await setHold(db, { on: false, by, at: stamp() });
      const run = await readRun(db);
      if (run) { run.released = stamp(); await put(db, 'run', run); }
      return { hold };
    }),
    status: async () => ({ hold: await readHold(db), run: await readRun(db) }),
  };
}

// ---- reading a build back, and the look after a wave -----------------------------------

// The public files of a kept build, written into `dir`, from either
// publisher. True when written.
export async function exportBuild(publisher, siteId, version, dir) {
  if (typeof publisher.exportVersion !== 'function') return false;
  const written = await publisher.exportVersion(siteId, version, dir);
  return Boolean(written) && fs.existsSync(path.join(dir, 'index.html'));
}

// The publisher has the version live, its record of what is live is the
// build that was checked, file for file, and, with the go-live module, the
// host serves that build: every file is fetched from the site's live address
// and its bytes compared (the module's own verify). With the stand-in
// publisher, its folder is what it serves.
export async function liveServesChecked({ id, version, files, publisher }) {
  const live = await publisher.liveVersion(id);
  if (live !== version) return { ok: false, why: `the publisher has version ${live} live, not ${version}` };
  if (typeof publisher.exportLive !== 'function' && typeof publisher.folderForLive !== 'function') return { ok: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-rollout-live-'));
  try {
    let folder = null;
    if (typeof publisher.exportLive === 'function') { await publisher.exportLive(id, path.join(dir, 'live')); folder = path.join(dir, 'live'); } else folder = publisher.folderForLive(id);
    const served = filesOf(folder);
    const missing = Object.keys(files).filter((p) => served[p] !== files[p]);
    const extra = Object.keys(served).filter((p) => !(p in files));
    if (missing.length || extra.length) return { ok: false, why: `${missing.length} files differ from the build that was checked and ${extra.length} are not in it (${[...missing, ...extra].slice(0, 3).join(', ')})` };
    if (typeof publisher.verifyLive === 'function') {
      const seen = await publisher.verifyLive(id);
      if (!seen.ok) return { ok: false, why: `the host serves ${seen.mismatches.length} of the ${seen.checked} files otherwise than the build that went live (${seen.mismatches.slice(0, 3).join(', ')})` };
    }
    return { ok: true };
  } finally { rm(dir); }
}

// ---- the report for the team ----------------------------------------------------------

const WORDS = { live: 'made live on the new core', failed: 'failed, and stays on its last good version', held: 'held back: a visitor would see the change', taken_back: 'taken back after its wave', skipped: 'stays as it is' };
export function summaryLine(run) {
  const by = {};
  for (const s of Object.values(run?.sites || {})) by[s.outcome] = (by[s.outcome] || 0) + 1;
  return `core ${run?.core?.version} (${run?.core?.digest}): ${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ') || 'no site'}${run?.stopped ? `; stopped: ${run.stopped.why}` : ''}`;
}

// The run, in words for the team: what happened to each site, and why.
export function rolloutReport({ run, hold }) {
  const lines = [];
  lines.push(`# Core roll-out${run ? `: core ${run.core.version} (${run.core.digest})` : ''}`, '');
  if (hold?.on) lines.push(`**The hold is on** since ${hold.at}, by ${hold.by}${hold.why ? `: ${hold.why}` : ''}. No site moves to a new core, and every site the roll-out moved${hold.core ? ` to core ${hold.core.version}` : ''} serves its last good build${hold.core ? `. Nothing built on core ${hold.core.version} goes live while it is on; a site that went live on it by a publish of its own stays as published` : ''}.`, '');
  if (!run) { lines.push('No roll-out has run.'); return `${lines.join('\n')}\n`; }
  lines.push(`Started ${run.started}${run.finished ? `, finished ${run.finished}` : ''}${run.stopped ? `, stopped ${run.stopped.at}: ${run.stopped.why}` : ''}. ${run.total} live sites to rebuild, in ${run.waves.length} wave${run.waves.length === 1 ? '' : 's'} so far.`, '');
  const order = ['failed', 'taken_back', 'held', 'live', 'skipped'];
  for (const outcome of order) {
    const these = Object.entries(run.sites).filter(([, s]) => s.outcome === outcome);
    if (!these.length) continue;
    lines.push(`## ${these.length} ${WORDS[outcome]}`, '');
    for (const [id, s] of these.sort(([a], [b]) => a.localeCompare(b))) {
      const tail = outcome === 'live' ? `version ${s.to.version}, from version ${s.from.version}${s.from.core ? ` on core ${s.from.core}` : ''}` : s.reason;
      lines.push(`- **${id}**${s.wave ? ` (wave ${s.wave})` : ''}: ${tail}`);
      for (const p of s.problems || []) lines.push(`  - ${p}`);
    }
    lines.push('');
  }
  const waiting = run.order.filter((id) => !run.sites[id]);
  if (waiting.length) lines.push(`## ${waiting.length} not reached yet`, '', ...waiting.map((id) => `- ${id}`), '');
  return `${lines.join('\n')}\n`;
}
