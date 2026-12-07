// Where the runner finds a site's source, and where it keeps it after a change.
//
//   checkout(site) -> { dir, save(), close() }
//
// The runner works on a copy (dir). save() puts the copy in the source's
// place in one step; close() throws the copy away. So a job that stops half
// way leaves the source as it was.
//
// folderSites(root): each site is the folder <root>/<site>, as the sites of
// this repository are. It serves the tests and a run on one machine. In site
// control's container the source of a site is a version in its store; the
// same three calls there are: materialize the site's latest version into a
// folder; make a new version from the folder; remove the folder. That adapter
// is left to the join of the two branches (see the read-me).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SITE } from './queue.js';

export function folderSites(root, { workDir = os.tmpdir() } = {}) {
  const base = path.resolve(root);
  // A save that stopped between its two renames left the source under a name
  // ending ".old-..." and none at its own: it is put back before anything else.
  const recover = (site, source) => {
    if (fs.existsSync(source)) return;
    const old = fs.readdirSync(base).filter((n) => n.startsWith(`${site}.old-`)).sort().at(-1);
    if (old) fs.renameSync(path.join(base, old), source);
  };
  return {
    async checkout(site) {
      if (!SITE.test(site)) throw new Error(`"${site}" is not a site id`);
      const source = path.join(base, site);
      recover(site, source);
      if (!fs.existsSync(path.join(source, 'site.json'))) throw new Error(`There is no site "${site}" here`);
      const work = fs.mkdtempSync(path.join(workDir, `inbox-site-${site}-`));
      const dir = path.join(work, 'site');
      try { fs.cpSync(source, dir, { recursive: true }); } catch (e) { fs.rmSync(work, { recursive: true, force: true }); throw e; }
      return {
        dir,
        async save() {
          // The copy goes in beside the source, then takes its name; the old source goes last.
          const stamp = `${Date.now()}-${process.pid}`;
          const next = `${source}.next-${stamp}`;
          const old = `${source}.old-${stamp}`;
          try { fs.cpSync(dir, next, { recursive: true }); } catch (e) { fs.rmSync(next, { recursive: true, force: true }); throw e; }
          fs.renameSync(source, old);
          try { fs.renameSync(next, source); } catch (e) { fs.renameSync(old, source); fs.rmSync(next, { recursive: true, force: true }); throw e; }
          fs.rmSync(old, { recursive: true, force: true });
        },
        async close() { fs.rmSync(work, { recursive: true, force: true }); },
      };
    },
  };
}
