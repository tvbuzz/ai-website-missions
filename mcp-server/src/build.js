// Checking a version before it may go live, two ways, and what both share.
//
// runCheck: the generator's check command in a process of its own: it builds,
//   serves the pages on this machine and opens every one in a browser. A preview
//   runs it. If the check cannot run, the answer is "not passed": a version is
//   never published on the strength of a check that did not happen.
// buildOnlyCheck: a check that only builds, in a work process (see work.js).
//
// Nothing here builds in the server's own process. The build that every change
// to the draft goes through first is a job of the work process as well
// (jobs.js), so the generator and the Markdown library are never loaded here.
//
// The generator is used exactly as it is (../../core and ../../bin/check.js);
// nothing of it is changed from here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { InputError } from './input-error.js';
import { sharedWork, readBack } from './work.js';
import { childEnv } from './childenv.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '..', '..');
const CHECK = path.join(REPO, 'bin', 'check.js');
// The generator's image script, which draws a post's social image. The check
// asks every post for one, the build does not draw it, and a post written by
// conversation has none: so before the check, the image script draws the
// missing ones into the check's own copy of the site (and nothing else), and
// what is checked and published has them. It also draws the smaller copies
// of each photo a client sent that the pages show (a phone is then sent one of
// those, not the camera's full-size file). No version is changed by it: the
// cards are drawn again at each preview, and the copies come back with the
// check's answer (copies), for its preview's record to keep (photoCopiesOf,
// below; store.js): every later build of a version that shows the same photo
// then has them, the ones that go live with no check included, and no preview
// draws them twice.
const DRAW = path.join(REPO, 'bin', 'render-assets.js');

// A copy the image script drew, by its name in the assets folder.
export const DRAWN_COPY = /^img\/([A-Za-z0-9][A-Za-z0-9._-]*?)-(\d{1,6})w(\.(?:jpe?g|png|webp))$/i;

const scratch = (prefix, under = os.tmpdir()) => fs.mkdtempSync(path.join(under, prefix));
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });
// How long the output of a check that has ended may stay open before the check counts as over.
const STILL_OPEN = 3000;

// What the generator said, in words an assistant can act on: without the
// temporary folder names, and with file names turned into what a client calls them.
export function plainProblems(list, siteDir) {
  return [].concat(list).map((p) => String(p).split(siteDir).join('the site')
    .replace(/content\/pages\/((?:[a-z0-9-]+\/){0,2}[a-z0-9-]+)\.md/g, 'the page file "$1"')
    .replace(/content\/articles\/([a-z0-9-]+)\.md/g, 'the post "$1"')
    .replace(/content\/home\.md/g, 'the home page')
    .replace(/site\.json/g, 'the settings')
    .slice(0, 400));
}

// group: the check and all it starts get a process group of their own, and
// the whole group is ended when the check is over or out of time, so that no
// browser it started stays behind. The check service runs it so.
function run(cmd, args, { timeoutMs, cwd, group = false }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(process.env, { FORCE_COLOR: '0' }), detached: group });
    const endGroup = () => { if (group && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ } } };
    // The check starts a browser, and nothing here limits its memory. Should
    // the machine or its memory group run short while it runs, the kernel is
    // to end the check and not the server: the child is marked as the first
    // to go, at once, and the mark passes to everything it starts. Linux only;
    // elsewhere the write fails and nothing is lost by it.
    if (child.pid) { try { fs.writeFileSync(`/proc/${child.pid}/oom_score_adj`, '1000'); } catch { /* no such mark on this system */ } }
    let out = '', err = '', timer = null, gone = null, late = false, done = false;
    const cap = (s, chunk) => (s.length < 400000 ? s + chunk : s);
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(gone); endGroup(); resolve(r); };
    // The listener for a failed start comes first, and the pipes are not taken
    // for granted: when the machine can start no process (no descriptor left),
    // the child has no pipes and reports its error a moment later, and an
    // error with no listener would end the server.
    child.on('error', (e) => finish({ code: null, out, err: `${err}\n${e.message}`, failed: true }));
    child.on('close', (code, signal) => finish({ code, signal, out, err, late }));
    // A process that has ended says so twice: once at its end, and once more
    // when its output has been read to the last byte. The second never comes
    // while something the check started still holds that output open, as a
    // browser may that outlives a check which was ended. The check is over
    // all the same, a moment after its process is: checks run one at a time,
    // and every site's next one waits behind this one.
    child.on('exit', (code, signal) => {
      gone = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish({ code, signal, out, err, late }); }, STILL_OPEN);
    });
    child.stdout?.on('data', (c) => { out = cap(out, c); });
    child.stderr?.on('data', (c) => { err = cap(err, c); });
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    timer = setTimeout(() => { late = true; child.kill('SIGKILL'); endGroup(); }, timeoutMs);
  });
}

// One check at a time: each one starts a browser.
let queue = Promise.resolve();
const inTurn = (fn) => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };

// The generator's full check on version n. Returns
// { passed, ran, summary, problems, outDir, dir, manifest, drawn, copies } and
// leaves the build in outDir for the publisher; the caller removes `dir`.
// copies: the photos' smaller copies drawn for it, [{ name, file }], name as
// in the assets folder (img/photo-640w.jpg), file inside `dir`.
// group: see run(); scratchDir: where its folder goes (the system's by default).
// draw: the image script run first (see DRAW); by default only before the
// generator's own check, so that a test's stand-in check starts nothing else.
export function runCheck(store, n, { timeoutMs = 180000, script = CHECK, group = false, scratchDir, draw = script === CHECK ? DRAW : null } = {}) {
  return inTurn(async () => {
    const dir = scratch('site-check-', scratchDir);
    const siteDir = path.join(dir, 'site');
    const outDir = path.join(dir, 'out');
    store.materialize(n, siteDir);
    // The copies kept from an earlier preview go in first, so they are not drawn again.
    store.addPhotoCopies?.(n, siteDir);
    const started = Date.now();
    // The drawing shares the check's time. If it fails, the check goes on
    // and names the post whose image is missing, as it did before.
    let drawn = [];
    let copies = [];
    if (draw) {
      const d = await run(process.execPath, [draw, siteDir, '--missing-article-cards', '--missing-photo-sizes'], { timeoutMs, cwd: REPO, group });
      if (d.code === 0) {
        drawn = [...d.out.matchAll(/^\s+social\/([a-z0-9-]+)\.jpg\s/gm)].map((m) => m[1]);
        copies = [...d.out.matchAll(/^\s+(img\/\S+)\s/gm)].map((m) => m[1]).filter((name) => DRAWN_COPY.test(name))
          .map((name) => ({ name, file: path.join(siteDir, 'assets', name) })).filter((c) => fs.existsSync(c.file));
      }
    }
    const r = await run(process.execPath, [script, siteDir, '--out', outDir], { timeoutMs: Math.max(1000, timeoutMs - (Date.now() - started)), cwd: REPO, group });
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const text = `${r.out}\n${r.err}`;
    const result = /^## Result: (.*)$/m.exec(r.out)?.[1] || '';
    const built = fs.existsSync(path.join(outDir, 'build.json'));
    const manifest = built ? JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8')) : null;
    // Rules of the site's brief that the check leaves to a person. They never
    // stop a publish; the assistant is told which they are.
    const forAPerson = [...r.out.matchAll(/^\|\s*Brief rule [^:|]+:\s*(.*?)\s*\|\s*person\s*\|/gm)].map((m) => m[1]).slice(0, 20);
    const base = { dir, outDir: built ? outDir : null, manifest, seconds, kind: 'full', forAPerson, drawn, copies };
    if (r.code === 0 && /^pass\b/.test(result)) return { ...base, ran: true, passed: true, summary: result.replace(/^pass\.\s*/, ''), problems: [] };
    // Code 1 is the check's own "did not pass", and it then writes its result
    // line or "The build stopped:". Node gives code 1 as well to a check that
    // ended on an error of its own; that check did not run, and its last
    // words are its fault, not the site's: they go to the log, not to the client.
    const verdict = result || /The build stopped:/.test(text);
    if (r.code === 1 && verdict) {
      const misses = r.out.split(/^## Result: .*$/m)[1]?.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) || [];
      const stopped = /The build stopped:/.test(text) ? text.split('The build stopped:')[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) : [];
      const problems = plainProblems(misses.length ? misses : stopped.length ? stopped : [text.trim().split('\n').slice(-3).join(' ')], siteDir);
      return { ...base, ran: true, passed: false, summary: stopped.length && !misses.length ? 'The site does not build.' : `The check found ${problems.length} problem${problems.length === 1 ? '' : 's'}.`, problems };
    }
    // The check itself did not finish: no browser, a crash, or it ran out of time.
    // A kill that was not this server's own, at the time limit, is the system's: it was short of memory.
    const why = r.late ? `it did not finish within ${Math.round(timeoutMs / 1000)} seconds` : r.signal === 'SIGKILL' ? 'it was ended before it finished, which happens when the server is short of memory; try again in a moment' : r.code === 2 ? 'the browser it needs is not installed on this server' : 'it stopped on a fault of its own, which the studio can see in the server\'s log';
    const fault = r.late || r.signal === 'SIGKILL' || r.code === 2 ? null : { code: r.code, signal: r.signal, last: String(r.err || r.out).trim().split('\n').slice(-5).join('\n').slice(-1000) };
    return { ...base, ran: false, passed: false, summary: `The check could not run: ${why}. Nothing can be published until it runs.`, problems: [], ...(fault ? { fault } : {}) };
  });
}

// A check that only builds. For tests of everything around the check, where
// starting a browser for each case would prove nothing new. Never the default.
// The build runs in a work process: the server's own (`work`), or the shared
// one of a command-line tool.
export async function buildOnlyCheck(store, n, { work = sharedWork() } = {}) {
  const none = { kind: 'build-only', problems: [], dir: null, outDir: null, manifest: null };
  let b;
  try { b = await work.run(store.site.id, { kind: 'build', store: store.dir, version: n }, { keep: true }); } catch (e) {
    // The build ran out of its limits, or could not start: the check did not run.
    if (e instanceof InputError) return { ...none, ran: false, passed: false, summary: `The check could not run: the build did not finish. ${e.message}` };
    throw e;
  }
  // The build's folder was kept for the publisher. Whoever gets it removes it
  // (cleanup); on every way out of here that hands it to nobody, it goes now.
  let handed = false;
  try {
    if (!b.built) return { ...none, ran: true, passed: false, summary: 'The site does not build.', problems: b.problems };
    const outDir = path.join(b.dir, 'out');
    const manifest = JSON.parse(readBack(path.join(outDir, 'build.json')).toString('utf8'));
    const summary = `${manifest.pages.length} pages built. (Build only: the browser check was not run.)`;
    handed = true;
    return { ran: true, passed: true, kind: 'build-only', summary, problems: [], dir: b.dir, outDir, manifest };
  } finally { if (!handed) { try { rm(b.dir); } catch { /* cleared at the next start */ } } }
}

export const cleanup = (dir) => { if (dir) rm(dir); };

// What a preview's record keeps of the photos' smaller copies, for version n
// checked with the answer r (photo_copies; store.js, photoCopiesOf): those the
// check drew, their contents kept now, and those on record that it was given,
// so that a record made again for the same version still names them. Read
// before the caller removes r.dir. A copy that cannot be read or placed is
// left out: it is drawn again at the next preview.
export async function photoCopiesOf(store, n, r) {
  if (!store.photoCopiesOf || !store.keepCopies) return [];
  const tree = store.tree(n);
  const drawn = [];
  for (const c of Array.isArray(r?.copies) ? r.copies : []) {
    const m = DRAWN_COPY.exec(String(c?.name ?? ''));
    const of = m && tree[`assets/img/${m[1]}${m[3]}`];
    if (!of || Object.hasOwn(tree, `assets/${c.name}`)) continue;
    let data;
    try { data = fs.readFileSync(c.file); } catch { continue; }
    if (!data.length) continue;
    drawn.push({ of, width: Number(m[2]), data });
  }
  let hashes = [];
  // The storage not answering costs the copies, never the preview.
  try { if (drawn.length) hashes = await store.keepCopies(drawn.map((d) => d.data)); } catch { drawn.length = 0; }
  const kept = store.photoCopiesOf(tree).map(({ of, width, sha }) => ({ of, width, sha }));
  const out = new Map(kept.map((c) => [`${c.of}:${c.width}`, c]));
  drawn.forEach((d, i) => out.set(`${d.of}:${d.width}`, { of: d.of, width: d.width, sha: hashes[i] }));
  return [...out.values()];
}
