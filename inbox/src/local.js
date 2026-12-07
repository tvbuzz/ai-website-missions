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
  const [{ buildSite, BuildError }, articles] = await Promise.all([import('../../core/index.js'), import('../../core/articles-in.js')]);
  return { buildSite, BuildError, importArticles: articles.importArticles, releaseArticle: articles.releaseArticle };
};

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
  const { buildSite, BuildError, importArticles, releaseArticle } = await generator();
  let articles;
  let notes = [];
  try {
    if (kind === 'import') {
      ({ results: articles, notes } = await importArticles({ siteDir, data }));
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
