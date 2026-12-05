// Building a version with the generator, two ways.
//
// tryBuild: the generator's own build, in this process, on a throwaway copy.
//   Every change to the draft goes through it first, so the draft always builds.
//   It takes well under a second. It also says how large the pages and feeds
//   came out, and a change that would take a site past its limit is not saved
//   (see write in tools.js).
// runCheck: the generator's check command in a process of its own: it builds,
//   serves the pages on this machine and opens every one in a browser. A preview
//   runs it. If the check cannot run, the answer is "not passed": a version is
//   never published on the strength of a check that did not happen.
//
// The generator is used exactly as it is (../../core and ../../bin/check.js);
// nothing of it is changed from here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSite, BuildError } from '../../core/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '..', '..');
const CHECK = path.join(REPO, 'bin', 'check.js');

const scratch = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// What the generator said, in words an assistant can act on: without the
// temporary folder names, and with file names turned into what a client calls them.
export function plainProblems(list, siteDir) {
  return [].concat(list).map((p) => String(p).split(siteDir).join('the site')
    .replace(/content\/pages\/([a-z0-9-]+)\.md/g, 'the page file "$1"')
    .replace(/content\/articles\/([a-z0-9-]+)\.md/g, 'the post "$1"')
    .replace(/content\/home\.md/g, 'the home page')
    .replace(/site\.json/g, 'the settings')
    .slice(0, 400));
}

// The pages and feeds of a build, in bytes: every text file a visitor's browser
// or a feed reader is sent. Pictures are not counted.
function textBytes(dir) {
  let n = 0;
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile() && /\.(html|xml|json|txt)$/.test(f.name)) n += fs.statSync(path.join(f.parentPath ?? f.path, f.name)).size;
  return n;
}

// Builds a tree that is not a version yet. Returns { ok, problems, warnings,
// pages, bytes }: bytes is the size of the pages and feeds it built.
export async function tryBuild(store, tree) {
  const dir = scratch('site-try-');
  const siteDir = path.join(dir, 'site');
  const outDir = path.join(dir, 'out');
  try {
    store.materializeTree(tree, siteDir);
    const { manifest, pub } = await buildSite({ siteDir, outDir, quiet: true });
    return { ok: true, problems: [], warnings: manifest.warnings || [], pages: manifest.pages.map((p) => ({ path: p.path, kind: p.kind, sha: p.sha })), bytes: textBytes(pub) };
  } catch (e) {
    if (e instanceof BuildError) return { ok: false, problems: plainProblems(e.problems, siteDir) };
    // Anything else the generator throws on odd input is still "this does not build".
    return { ok: false, problems: plainProblems([`The generator could not build this: ${e.message}`], siteDir) };
  } finally { rm(dir); }
}

// Builds a version for keeping: the folder holds public/, worker/ and build.json.
// The caller owns the folder and removes it.
export async function buildVersion(store, n) {
  const dir = scratch('site-build-');
  const siteDir = path.join(dir, 'site');
  const outDir = path.join(dir, 'out');
  store.materialize(n, siteDir);
  try {
    const { manifest } = await buildSite({ siteDir, outDir, quiet: true });
    return { ok: true, dir, outDir, manifest };
  } catch (e) {
    rm(dir);
    return { ok: false, problems: plainProblems(e instanceof BuildError ? e.problems : [e.message], siteDir) };
  }
}

function run(cmd, args, { timeoutMs, cwd }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0' } });
    let out = '', err = '', timer = null;
    const cap = (s, chunk) => (s.length < 400000 ? s + chunk : s);
    // The listener for a failed start comes first, and the pipes are not taken
    // for granted: when the machine can start no process (no descriptor left),
    // the child has no pipes and reports its error a moment later, and an
    // error with no listener would end the server.
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, out, err: `${err}\n${e.message}`, failed: true }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, out, err }); });
    child.stdout?.on('data', (c) => { out = cap(out, c); });
    child.stderr?.on('data', (c) => { err = cap(err, c); });
    timer = setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs);
  });
}

// One check at a time: each one starts a browser.
let queue = Promise.resolve();
const inTurn = (fn) => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };

// The generator's full check on version n. Returns
// { passed, ran, summary, problems, outDir, dir, manifest } and leaves the build
// in outDir for the publisher; the caller removes `dir`.
export function runCheck(store, n, { timeoutMs = 180000 } = {}) {
  return inTurn(async () => {
    const dir = scratch('site-check-');
    const siteDir = path.join(dir, 'site');
    const outDir = path.join(dir, 'out');
    store.materialize(n, siteDir);
    const started = Date.now();
    const r = await run(process.execPath, [CHECK, siteDir, '--out', outDir], { timeoutMs, cwd: REPO });
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const text = `${r.out}\n${r.err}`;
    const result = /^## Result: (.*)$/m.exec(r.out)?.[1] || '';
    const built = fs.existsSync(path.join(outDir, 'build.json'));
    const manifest = built ? JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8')) : null;
    // Rules of the site's brief that the check leaves to a person. They never
    // stop a publish; the assistant is told which they are.
    const forAPerson = [...r.out.matchAll(/^\|\s*Brief rule [^:|]+:\s*(.*?)\s*\|\s*person\s*\|/gm)].map((m) => m[1]).slice(0, 20);
    const base = { dir, outDir: built ? outDir : null, manifest, seconds, kind: 'full', forAPerson };
    if (r.code === 0 && /^pass\b/.test(result)) return { ...base, ran: true, passed: true, summary: result.replace(/^pass\.\s*/, ''), problems: [] };
    if (r.code === 1) {
      const misses = r.out.split(/^## Result: .*$/m)[1]?.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) || [];
      const stopped = /The build stopped:/.test(text) ? text.split('The build stopped:')[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) : [];
      const problems = plainProblems(misses.length ? misses : stopped.length ? stopped : [text.trim().split('\n').slice(-3).join(' ')], siteDir);
      return { ...base, ran: true, passed: false, summary: stopped.length && !misses.length ? 'The site does not build.' : `The check found ${problems.length} problem${problems.length === 1 ? '' : 's'}.`, problems };
    }
    // The check itself did not finish: no browser, a crash, or it ran out of time.
    const why = r.signal === 'SIGKILL' ? `it did not finish within ${Math.round(timeoutMs / 1000)} seconds` : r.code === 2 ? 'the browser it needs is not installed on this server' : `it stopped unexpectedly (${String(r.err || r.out).trim().split('\n').slice(-1)[0].slice(0, 200)})`;
    return { ...base, ran: false, passed: false, summary: `The check could not run: ${why}. Nothing can be published until it runs.`, problems: [] };
  });
}

// A check that only builds. For tests of everything around the check, where
// starting a browser for each case would prove nothing new. Never the default.
export async function buildOnlyCheck(store, n) {
  const b = await buildVersion(store, n);
  if (!b.ok) return { ran: true, passed: false, kind: 'build-only', summary: 'The site does not build.', problems: b.problems, dir: null, outDir: null, manifest: null };
  return { ran: true, passed: true, kind: 'build-only', summary: `${b.manifest.pages.length} pages built. (Build only: the browser check was not run.)`, problems: [], dir: b.dir, outDir: b.outDir, manifest: b.manifest };
}

export const cleanup = (dir) => { if (dir) rm(dir); };
