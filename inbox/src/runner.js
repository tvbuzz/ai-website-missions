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
//   sites   checkout(site) -> { dir, save(), close() }   (sites.js)
//   goLive  publish(site, build) -> { version }, makeLive(site, version)
//           build is { out, pub }: the generator's output folder and its public/
//   now     seconds, as a function
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { claim, finish, fault, renew, sendState, markPending, setSent } from './queue.js';

// The generator is loaded when the first job needs it.
const core = async () => {
  const [{ buildSite, BuildError }, articles] = await Promise.all([import('../../core/index.js'), import('../../core/articles-in.js')]);
  return { buildSite, BuildError, importArticles: articles.importArticles, releaseArticle: articles.releaseArticle };
};

const short = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// What goes back to Yomli in a receipt names no folder of this machine: a path
// that does not stand in an address (after "x:" or "x/") is said as "a folder".
export const noPaths = (s) => String(s ?? '').replace(/(?<![\w:/.-])\/(?:[\w.@+-]+\/)*[\w.@+-]+/g, 'a folder');
const WENT_LIVE = new Set(['live', 'updated']);

// A fault no retry mends: the hand-over itself, or the site's settings, are wrong.
class Lasting extends Error {}
// This runner's lease ran out and another runner took the job: it stops, and changes nothing more.
class LeaseLost extends Error {}

export function createRunner({ db, files, sites, goLive, now = () => Math.floor(Date.now() / 1000), holder = `runner-${crypto.randomUUID()}`, log = () => {}, generator = core, workDir = os.tmpdir() }) {
  async function articlesOf(job) {
    const object = await files.get(job.body_key);
    if (!object) throw new Lasting(`the hand-over's file ${job.body_key} is not in the storage`);
    try { return JSON.parse(await object.text()); } catch { throw new Lasting('the hand-over\'s file is not JSON'); }
  }

  async function runJob(job) {
    const { buildSite, BuildError, importArticles, releaseArticle } = await generator();
    const outDir = fs.mkdtempSync(path.join(workDir, 'inbox-build-'));
    let site = null;
    try {
      site = await sites.checkout(job.site);
      return await runSteps(job, site, outDir, { buildSite, BuildError, importArticles, releaseArticle });
    } catch (e) {
      // What goes back to Yomli in a receipt names no folder of this machine.
      if (e && typeof e.message === 'string' && site) e.message = e.message.split(site.dir).join('the site');
      throw e;
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
      if (site) await site.close().catch(() => {});
    }
  }

  // Before a step that changes the site or what visitors see: the job is still this runner's.
  async function stillMine(job) {
    if (!(await renew(db, job.receipt, { holder, now: now() }))) throw new LeaseLost(`the lease on ${job.receipt} ran out and the job is another runner's now`);
  }

  async function runSteps(job, site, outDir, { buildSite, BuildError, importArticles, releaseArticle }) {
    let articles;
    let notes = [];
    try {
      if (job.kind === 'import') {
        const data = await articlesOf(job);
        ({ results: articles, notes } = await importArticles({ siteDir: site.dir, data }));
      } else if (job.kind === 'release') {
        articles = [];
        for (const id of job.ids) {
          try { articles.push(await releaseArticle({ siteDir: site.dir, id })); } catch (e) {
            if (!(e instanceof BuildError)) throw e;
            articles.push({ id: String(id), state: 'refused', why: short(e.message) });
          }
        }
      } else throw new Lasting(`a job of the kind "${job.kind}" is not one this runner knows`);
    } catch (e) {
      if (e instanceof BuildError) throw new Lasting(Array.isArray(e.problems) && e.problems.length ? e.problems.join('; ') : e.message);
      throw e;
    }
    const result = {
      articles: articles.map((a) => ({ id: a.id, state: a.state, ...(a.slug ? { slug: a.slug } : {}), ...(a.why ? { why: short(noPaths(a.why)) } : {}) })),
      ...(notes.length ? { notes: notes.map((n) => short(noPaths(n))) } : {}),
    };
    const wentLive = result.articles.filter((a) => WENT_LIVE.has(a.state)).map((a) => a.id);
    const pendingBefore = (await sendState(db, job.site)).pending;
    if (articles.some((a) => ['live', 'updated', 'held'].includes(a.state))) {
      await stillMine(job);
      if (wentLive.length) await markPending(db, job.site, now());
      await site.save();
    }
    // Nothing written live now, and no earlier send left unended: the live site needs nothing.
    if (!wentLive.length && !pendingBefore) {
      result.note = 'nothing new went live, so nothing was sent';
      return result;
    }
    const built = await buildSite({ siteDir: site.dir, outDir, quiet: true }).catch((e) => {
      throw new Error(`the site did not build after the import: ${e instanceof BuildError && e.problems?.length ? e.problems.slice(0, 3).join('; ') : e.message}`);
    });
    if (built.draft) {
      result.note = 'the site is still a draft, so it was not sent; the articles are in its source for its first publish';
      return result;
    }
    await stillMine(job);
    const up = await goLive.publish(job.site, { out: built.out, pub: built.pub }, { message: `Yomli: ${wentLive.join(', ') || 'an earlier hand-over'}` });
    await stillMine(job);
    await goLive.makeLive(job.site, up.version);
    await setSent(db, job.site, up.version, now());
    result.published = { version: up.version };
    return result;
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
