// A newer shared core, for the roll-out's tests: a copy of the repository's
// core, check and commands in a folder of its own, with one change a site
// owner never sees and one stricter rule.
//
//   the new practice  the WebSite node of every page names its copyright
//                     holder, the business (a foundation change: schema only)
//   the stricter rule a site whose settings give no telephone does not build
//
// Its version is the repository's with "-next" after it, so its digest is
// another. Nothing in the repository's own core changes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { childEnv } from '../src/childenv.js';
import { runCheck } from '../src/build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '..', '..');
const run = promisify(execFile);

const change = (file, from, to) => {
  const text = fs.readFileSync(file, 'utf8');
  if (text.split(from).length !== 2) throw new Error(`the next core's change does not fit ${file} any more`);
  fs.writeFileSync(file, text.replace(from, to));
};

export function nextCore({ stricter = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'core-next-'));
  for (const d of ['core', 'bin', 'check']) fs.cpSync(path.join(REPO, d), path.join(root, d), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'));
  const coreDir = path.join(root, 'core');
  change(path.join(coreDir, 'foundation', 'jsonld', 'nodes', 'website.js'), '    publisher: ref(id.org),\n  }),', '    publisher: ref(id.org),\n    copyrightHolder: ref(id.org),\n  }),');
  if (stricter) change(path.join(coreDir, 'build.js'), '  if (waiting.problems.length) throw new BuildError(waiting.problems);\n', "  if (waiting.problems.length) throw new BuildError(waiting.problems);\n  if (!settings.organization?.telephone) throw new BuildError(['site.json: organization.telephone is missing. This core asks every site for a telephone number, for the Organization in its schema']);\n");
  const pkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8'));
  pkg.version = `${pkg.version}-next`;
  fs.writeFileSync(path.join(coreDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

  // The build alone, on this core, as the server's build-only check gives it
  // (build.js): for the tests of everything around the check.
  async function buildCheck(store, n) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-next-build-'));
    const siteDir = path.join(dir, 'site');
    const outDir = path.join(dir, 'out');
    store.materialize(n, siteDir);
    const script = `const m = await import(${JSON.stringify(pathToFileURL(path.join(coreDir, 'index.js')).href)}); try { await m.buildSite({ siteDir: process.argv[1], outDir: process.argv[2], quiet: true }); } catch (e) { if (e instanceof m.BuildError) { process.stdout.write(JSON.stringify(e.problems)); process.exit(3); } throw e; }`;
    try {
      await run(process.execPath, ['--input-type=module', '-e', script, siteDir, outDir], { cwd: root, env: childEnv(process.env), maxBuffer: 1 << 24 });
    } catch (e) {
      if (e.code === 3) return { ran: true, passed: false, kind: 'build-only', summary: 'The site does not build.', problems: JSON.parse(e.stdout), dir, outDir: null, manifest: null };
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8'));
    return { ran: true, passed: true, kind: 'build-only', summary: `${manifest.pages.length} pages built. (Build only: the browser check was not run.)`, problems: [], dir, outDir, manifest };
  }

  return {
    root, coreDir, buildCheck,
    // The generator's full check, in a browser, from this core's own command.
    fullCheck: (store, n) => runCheck(store, n, { script: path.join(root, 'bin', 'check.js') }),
    close: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

// A copy of a site folder with no telephone, which the brief then does not
// ask every page for either: it builds on the repository's core, and not on
// the next one.
export function siteWithNoTelephone(from) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-no-phone-'));
  fs.cpSync(from, dir, { recursive: true });
  const settings = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8'));
  delete settings.organization.telephone;
  fs.writeFileSync(path.join(dir, 'site.json'), `${JSON.stringify(settings, null, 2)}\n`);
  const brief = JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
  const tel = /^\+?[\d ]+$/;
  brief.must_haves = brief.must_haves.filter((m) => !(m.check && tel.test(String(m.check.target || '')) && String(m.text).toLowerCase().includes('phone')));
  fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
  return dir;
}
