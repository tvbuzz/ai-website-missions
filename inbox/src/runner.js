// The inbox's runner: it takes the jobs the door wrote (receive.js), and for
// each one does what a person did by hand before:
//
//   1. takes the site's source as it stands (sites.checkout),
//   2. writes the articles into it, each tried in a build first, or held
//      (core/articles-in.js: importArticles, or releaseArticle for a client's yes),
//   3. keeps the changed source (site.save) before anything goes out, so the
//      source is never behind what visitors see,
//   4. builds the site to publish, into a folder of its own,
//   5. hands the build to the go-live module: a new version, made live
//      (goLive.publish, then goLive.makeLive).
//
// Steps 4 and 5 run when an article went live in this job, or when an earlier
// run wrote one live and stopped before its version was made live (a mark kept
// per site in the database, set before the source is kept and cleared once a
// version is live). Otherwise nothing is sent: a job that only holds or
// refuses an article does not touch the live site, and so never undoes a
// version the client chose since. The go-live module sends nothing for a build
// that is the same as its latest version, so a send done twice costs a look.
// Before it keeps the source and before it sends, the runner makes sure the
// job is still its own (its lease).
//
// A site that is still a draft (not approved by its client) is never sent:
// the articles wait in its source for its first publish.
//
// It runs where Node and the generator are: in site control's container, woken
// by the door (and by the Worker's timer, in case a wake was lost). Nothing in
// it needs a person.
//
// What it is given, so that the tests can stand in for each part:
//   db      the database (queue.js)
//   files   the file storage, as an R2 binding: get(key) -> { text() } | null
//   prepare how a job's site is made ready (below; local.js, or site control's inbox.js)
//   goLive  publish(site, build) -> { version }, makeLive(site, version, { seen }) -> { head?, live? }
//           seen is build.liveSeen, what was live at the job's hold check,
//           where prepare gives one; makeLive throws LiveMoved if that changed.
//           head (on the answer, or on the LiveMoved) is the draft's version
//           at that moment, and live the version then live, for prepare's keep()
//           build is { out, pub, version? }: the generator's output folder, its public/, and the store's version where save() made one
//   now     seconds, as a function
import crypto from 'node:crypto';
import { claim, finish, fault, renew, sendState, markPending, setSent, clearPending } from './queue.js';

const short = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// What goes back to Yomli in a receipt names no folder of this machine: a path
// that does not stand in an address (after "x:" or "x/") is said as "a folder".
export const noPaths = (s) => String(s ?? '').replace(/(?<![\w:/.-])\/(?:[\w.@+-]+\/)*[\w.@+-]+/g, 'a folder');
export const WENT_LIVE = new Set(['live', 'updated']);

// A fault no retry mends: the hand-over itself, or the site's settings, are wrong.
export class Lasting extends Error {}
// The switch was refused: what is live changed since the job's hold check
// (its client published or took a version back), so the live site is theirs
// as it stands. The job ends with this as its note, and sends nothing more.
export class LiveMoved extends Error {}
// This runner's lease ran out and another runner took the job: it stops, and changes nothing more.
class LeaseLost extends Error {}

// How a job's site is made ready (steps 1 to 4), passed in as `prepare`:
//   prepare(job, { data, build, pendingBefore }) -> { articles, notes, built, buildError, hold?, save(), keep?(), close() }
// keep({ version, head, live }), where given, runs after the go-live step: if the
// client took the site back meanwhile and their draft no longer holds the
// articles, it puts them back into it, or says why it could not
// ({ held } | { put: version } | { lost: why }, and live where what is live
// holds them). The receipt then says where the articles are, or that Yomli
// must send them again (state "send_again", and the list send_again).
// built may carry the version that save() made (site control's store); hold,
// where set, says why nothing is sent though an article went live (the site's
// draft is its client's: mcp-server/src/inbox.js). This file loads no part of
// the generator: on this machine, local.js passes a prepare that runs it here;
// in site control, its work process runs it (mcp-server/src/jobs.js, "inbox").
export function createRunner({ db, files, goLive, prepare, now = () => Math.floor(Date.now() / 1000), holder = `runner-${crypto.randomUUID()}`, log = () => {} }) {
  if (typeof prepare !== 'function') throw new Error('The runner needs a prepare: local.js gives one for this machine, mcp-server/src/inbox.js one for site control');
  const steps = prepare;

  async function articlesOf(job) {
    const object = await files.get(job.body_key);
    if (!object) throw new Lasting(`the hand-over's file ${job.body_key} is not in the storage`);
    try { return JSON.parse(await object.text()); } catch { throw new Lasting('the hand-over\'s file is not JSON'); }
  }

  // Before a step that changes the site or what visitors see: the job is still this runner's.
  async function stillMine(job) {
    if (!(await renew(db, job.receipt, { holder, now: now() }))) throw new LeaseLost(`the lease on ${job.receipt} ran out and the job is another runner's now`);
  }

  async function runJob(job) {
    const data = job.kind === 'import' ? await articlesOf(job) : undefined;
    const pendingBefore = (await sendState(db, job.site)).pending;
    // The site is built only when it will be sent: an article went live in
    // this job, or an earlier send was left unended.
    const site = await steps(job, { data, pendingBefore, build: (list) => pendingBefore || list.some((a) => WENT_LIVE.has(a.state)) });
    try {
      return await runSteps(job, site, pendingBefore);
    } finally {
      await site.close().catch(() => {});
    }
  }

  async function runSteps(job, site, pendingBefore) {
    const { articles, notes = [] } = site;
    const result = {
      articles: articles.map((a) => ({ id: a.id, state: a.state, ...(a.slug ? { slug: a.slug } : {}), ...(a.why ? { why: short(noPaths(a.why)) } : {}) })),
      ...(notes.length ? { notes: notes.map((n) => short(noPaths(n))) } : {}),
    };
    const wentLive = result.articles.filter((a) => WENT_LIVE.has(a.state)).map((a) => a.id);
    if (articles.some((a) => ['live', 'updated', 'held'].includes(a.state))) {
      await stillMine(job);
      if (wentLive.length && !site.hold) await markPending(db, job.site, now());
      await site.save();
    }
    // Held: the articles are written into the client's draft, and nothing is
    // sent. The receipt says so for each one, so that Yomli does not count as
    // live an article that waits for the client's publish.
    if (site.hold) {
      heldInDraft(result, site.hold);
      result.note = short(noPaths(site.hold));
      return result;
    }
    // Nothing written live now, and no earlier send left unended: the live site needs nothing.
    if (!wentLive.length && !pendingBefore) {
      result.note = 'nothing new went live, so nothing was sent';
      return result;
    }
    if (site.buildError || !site.built) throw new Error(site.buildError || 'the site was not built after the import');
    if (site.built.draft) {
      heldInDraft(result, 'the site is still a draft, so it was not sent; it is in the site\'s source, and goes live with its first publish');
      result.note = 'the site is still a draft, so it was not sent; the articles are in its source for its first publish';
      return result;
    }
    await stillMine(job);
    const up = await goLive.publish(job.site, { ...site.built }, { message: `Yomli: ${wentLive.join(', ') || 'an earlier hand-over'}` });
    await stillMine(job);
    let switched = null, moved = null;
    try {
      switched = await goLive.makeLive(job.site, up.version, { seen: site.built.liveSeen });
    } catch (e) {
      if (!(e instanceof LiveMoved)) throw e;
      moved = e;
      // Nothing of this job is left for a later one to send over the client's choice.
      await clearPending(db, job.site, now());
    }
    if (!moved) await setSent(db, job.site, up.version, now());
    // The client may have taken the site back while the build went up. Their
    // take-back stands; the articles must not vanish with no word, so they are
    // put back into the client's draft, or the receipt asks for them again.
    const at = moved ?? switched;
    const kept = await keepAfterTakeBack(site, { version: up.version, head: at?.head, live: at?.live });
    if (moved) return afterLiveMoved(result, kept, up.version);
    result.published = { version: up.version };
    if (kept.put != null) {
      result.note = short(`its client took the draft back to an earlier version while the articles were being sent; they are live, and were put back into the client's new draft too (version ${kept.put}), so the client's next publish keeps them`);
    } else if (kept.lost) {
      sendAgain(result, `it is live, but ${kept.lost}; so the client's draft does not hold it, and their next publish would take it off`);
    }
    return result;
  }

  // What keep() says (prepare's, where it has one): { held }, { put }, or { lost: why }.
  async function keepAfterTakeBack(site, at) {
    if (typeof site.keep !== 'function') return { held: true };
    try { return (await site.keep(at)) ?? { held: true }; } catch (e) {
      log(`inbox: the articles could not be put back into the draft: ${short(e?.message || e)}`);
      return { lost: 'they could not be put back into the client\'s draft' };
    }
  }

  // The switch was refused: what is live is the client's choice, and stands.
  function afterLiveMoved(result, kept, version) {
    if (kept.lost) {
      sendAgain(result, `it did not go live: its client took the site back to an earlier version while it was being sent, and ${kept.lost}`);
      return result;
    }
    if (kept.live) {
      result.note = 'what is live changed while the articles were being sent: its client published a version that holds them, so they are live with it';
      return result;
    }
    heldInDraft(result, 'its client changed what is live (a publish or a take-back) while it was being sent; it is in the client\'s draft, and goes live with their next publish');
    result.note = short(`what is live changed while the articles were being sent (its client published or took a version back), so the inbox did not make its version ${version} live over that; the articles are in the client's draft${kept.put != null ? ` (put back into it as version ${kept.put})` : ''}, and go live with the client's next publish`);
    return result;
  }

  // An article written in to go live, that this job did not send: the receipt
  // marks it held, with why, in place of live or updated.
  function heldInDraft(result, why) {
    for (const a of result.articles) {
      if (WENT_LIVE.has(a.state)) {
        a.state = 'held';
        a.why = short(noPaths(`not live yet: ${why}`));
      }
    }
  }

  // Plainly, for Yomli: these articles are not kept anywhere they would go
  // live from, and need sending again.
  function sendAgain(result, why) {
    const ids = [];
    for (const a of result.articles) {
      if (WENT_LIVE.has(a.state) || a.state === 'held') {
        a.state = 'send_again';
        a.why = short(noPaths(`${why}: send it again`));
        ids.push(a.id);
      }
    }
    result.send_again = ids;
    const which = !ids.length ? 'the articles of an earlier hand-over, which had not gone live,' : ids.length === 1 ? 'the article of this hand-over' : `the ${ids.length} articles of this hand-over`;
    result.note = short(noPaths(`not kept: ${which} must be sent again (${why})`), 600);
  }

  // Takes one job and runs it. Returns { receipt, state } or null when no job is due.
  async function runOne() {
    const job = await claim(db, { now: now(), holder });
    if (!job) return null;
    log(`inbox: ${job.kind} ${job.receipt} for ${job.site}, try ${job.tries + 1}`);
    try {
      const result = await runJob(job);
      if (!(await finish(db, job.receipt, { holder, now: now(), result }))) {
        log(`inbox: ${job.receipt} ended here, but its lease had run out; another runner has it`);
        return { receipt: job.receipt, state: 'lost' };
      }
      log(`inbox: ${job.receipt} done: ${result.articles.map((a) => `${a.id} ${a.state}`).join(', ')}${result.published ? `; version ${result.published.version} live` : ''}`);
      return { receipt: job.receipt, state: 'done', result };
    } catch (e) {
      if (e instanceof LeaseLost) { log(`inbox: ${short(e.message)}`); return { receipt: job.receipt, state: 'lost' }; }
      const state = await fault(db, job.receipt, { holder, now: now(), why: short(noPaths(e?.message || e), 1500), lasting: e instanceof Lasting });
      log(`inbox: ${job.receipt} ${state}: ${short(e?.message || e)}`);
      return { receipt: job.receipt, state, why: short(e?.message || e) };
    }
  }

  // Runs every job that is due, up to `most`, and returns what came of each.
  async function runDue({ most = 50 } = {}) {
    const ran = [];
    for (let i = 0; i < most; i++) {
      const one = await runOne();
      if (!one) break;
      ran.push(one);
    }
    return ran;
  }

  return { runOne, runDue, holder };
}
