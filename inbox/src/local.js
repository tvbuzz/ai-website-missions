// The inbox's steps that run the generator: the articles written into a
// site's source, each tried in a build first, and the site built to publish.
// runner.js loads none of this; on this machine the runner is made here, with
// a prepare that runs them in this process (createRunner below), and in site
// control they run in its work process (mcp-server/src/jobs.js, "inbox").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunner as runnerWith, Lasting, WENT_LIVE } from './runner.js';

export { Lasting, WENT_LIVE };

const short = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// The generator is loaded when the first job needs it.
const core = async () => {
  const [{ buildSite, BuildError }, articles, files] = await Promise.all([import('../../core/index.js'), import('../../core/articles-in.js'), import('../../core/foundation/files.js')]);
  const yomli = await import('../../core/foundation/inbound/yomli.js');
  return { buildSite, BuildError, importArticles: articles.importArticles, releaseArticle: articles.releaseArticle, onSite: (siteDir) => articles.fromYomliOnSite(files.siteRoot(siteDir)), canonicalLink: yomli.canonicalLink };
};

// The articles of a hand-over: one, a list, or { articles: [...] } (as the core reads them).
const listOf = (data) => (Array.isArray(data) ? data : Array.isArray(data?.articles) ? data.articles : data && typeof data === 'object' ? [data] : null);
export const GONE = 'it is an edit of an article that is no longer on the site (taken off, or taken back by its client), so it was not put back';

// An article marked update_only (the feed pickup marks an edit of an item it
// took before so) changes the article the site has, live or held, and is never
// written in where the site has none any more. An edit of a copy the site
// never took, since the same article was there by another route (the core's
// "same"), goes to the core's import, which answers so; it makes no page there
// either. Everything else goes to the core's import as it came. Results keep
// the hand-over's order.
async function importWithEdits({ siteDir, data, g }) {
  const list = listOf(data);
  if (!list || !list.some((a) => a?.update_only === true)) return g.importArticles({ siteDir, data });
  // A generator that cannot say what the site holds takes no edit: none is put in by mistake.
  const there = typeof g.onSite === 'function' ? g.onSite(siteDir) : new Map();
  // The pages by the article's own address, for the edit of a copy that another route's page stands for.
  // Only a page by the other route stands for it: within one route the ids decide (the core's rule).
  const route = (via) => (via === 'feed' ? 'feed' : 'yomli');
  const addresses = new Set();
  if (typeof g.canonicalLink === 'function') for (const had of there.values()) if (had.meta?.yomli?.link) addresses.add(`${had.meta.yomli.account}\n${had.meta.yomli.link}\n${route(had.meta.yomli.via)}`);
  const standsFor = (a) => {
    if (typeof g.canonicalLink !== 'function') return false;
    const link = g.canonicalLink(a.url);
    return Boolean(link) && addresses.has(`${String(a.account ?? '').trim()}\n${link}\n${route(a.via) === 'feed' ? 'yomli' : 'feed'}`);
  };
  const gone = new Map();
  const take = [];
  list.forEach((a, i) => {
    const { update_only: edit, ...rest } = a && typeof a === 'object' ? a : { value: a };
    if (edit === true && !there.has(String(a.id)) && !standsFor(a)) gone.set(i, { id: a.id == null ? null : String(a.id), state: 'refused', why: GONE, notes: [] });
    else take.push(a && typeof a === 'object' ? rest : a);
  });
  const done = take.length ? await g.importArticles({ siteDir, data: { articles: take } }) : { results: [], notes: [] };
  const results = [];
  let k = 0;
  for (let i = 0; i < list.length; i++) results.push(gone.get(i) ?? done.results[k++]);
  return { results, notes: done.notes };
}

// Steps 2 and 4 on a folder that holds a site's source: the articles written
// in (each tried in a build first, or held), then, where `build` says so for
// what was written, the site built to publish into outDir. The same steps run
// on this machine (localPrepare) and in site control's work process (its
// jobs.js), where one job has a memory and a time limit.
//
//   kind     "import" (data: the hand-over) or "release" (ids)
//   build    (articles) => whether to build after writing them in
// Returns { articles, notes, built: { out, pub, draft } | null, buildError }.
// Throws Lasting for what no retry mends.
export async function writeAndBuild({ siteDir, outDir, kind, data, ids, build, generator = core }) {
  const { buildSite, BuildError, importArticles, releaseArticle, onSite, canonicalLink } = await generator();
  let articles;
  let notes = [];
  try {
    if (kind === 'import') {
      ({ results: articles, notes } = await importWithEdits({ siteDir, data, g: { importArticles, onSite, canonicalLink } }));
    } else if (kind === 'release') {
      articles = [];
      for (const id of ids) {
        try { articles.push(await releaseArticle({ siteDir, id })); } catch (e) {
          if (!(e instanceof BuildError)) throw e;
          articles.push({ id: String(id), state: 'refused', why: short(e.message) });
        }
      }
    } else throw new Lasting(`a job of the kind "${kind}" is not one this runner knows`);
  } catch (e) {
    if (e instanceof BuildError) throw new Lasting(Array.isArray(e.problems) && e.problems.length ? e.problems.join('; ') : e.message);
    throw e;
  }
  let built = null;
  let buildError = null;
  if (build(articles)) {
    try {
      const b = await buildSite({ siteDir, outDir, quiet: true });
      built = { out: b.out, pub: b.pub, draft: Boolean(b.draft) };
    } catch (e) {
      buildError = `the site did not build after the import: ${e instanceof BuildError && e.problems?.length ? e.problems.slice(0, 3).join('; ') : e.message}`;
    }
  }
  return { articles, notes, built, buildError };
}

// The steps on this machine: the site's source is a folder (sites.js), and the
// generator runs in this process. Site control's container passes a prepare
// of its own, which runs them in its bounded work process (mcp-server/src/inbox.js).
export function localPrepare({ sites, generator = core, workDir = os.tmpdir() }) {
  return async (job, { data, build }) => {
    const outDir = fs.mkdtempSync(path.join(workDir, 'inbox-build-'));
    let site = null;
    const close = async () => {
      fs.rmSync(outDir, { recursive: true, force: true });
      if (site) await site.close().catch(() => {});
    };
    try {
      site = await sites.checkout(job.site);
      const done = await writeAndBuild({ siteDir: site.dir, outDir, kind: job.kind, data, ids: job.ids, build, generator });
      if (done.buildError) done.buildError = done.buildError.split(site.dir).join('the site');
      return { ...done, save: () => site.save(), close };
    } catch (e) {
      // What goes back to Yomli in a receipt names no folder of this machine.
      if (e && typeof e.message === 'string' && site) e.message = e.message.split(site.dir).join('the site');
      await close();
      throw e;
    }
  };
}

// A runner on this machine: the site's source is a folder (sites.js:
// checkout(site) -> { dir, save(), close() }), and the generator runs here.
export function createRunner({ sites, generator = core, workDir = os.tmpdir(), prepare, ...rest }) {
  return runnerWith({ ...rest, prepare: prepare || localPrepare({ sites, generator, workDir }) });
}
