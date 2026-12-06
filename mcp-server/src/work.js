// The work process, seen from the server.
//
// Reading a text with the Markdown library and building a site with the
// generator can cost far more memory and time than the text is long: a few
// thousand characters have been found to take hundreds of megabytes, in more
// than one form. Inside the server's own process that cost was every client's:
// when the memory ran out, the server ended, for all sites. So the server
// does neither any more. Every job that reads a text or builds a site (see
// jobs.js) runs in a process of its own, one process a job, which is started
// with three limits set outright on its command line and is ended by the
// server when its time is up:
//
//   work-memory   the JavaScript heap it may use      (--max-old-space-size)
//   work-stack    the depth of its call stack          (--stack-size)
//   work-seconds  how long it may run, start included  (then SIGKILL)
//
// A job that runs any of them out is refused in plain words. Nothing of it is
// stored, because the work process stores nothing: it reads the store, writes
// into a folder of its own, and the server makes a version only from an
// answer that says the change is good. The server and every other site go on.
//
// A process and not a worker thread, by trial (the read-me has the figures): a
// thread's heap limit is replaced by the process's own whenever the process
// was given one, on its command line or by NODE_OPTIONS; one large allocation
// in a thread ends the whole process; and memory outside the heap is counted
// against the whole process, which the kernel then ends. A child process
// that is started with its own flags has none of the three.
//
// The lines: one job of a site at a time, a set number of processes at once
// over all sites (work-at-once), sites taken in turn, and no more than
// work-waiting jobs of one site in line; one more is refused at once. A job
// always ends: by its answer, by its limits, or because it could not start.
// Then its folder is removed and the next one starts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { InputError } from './input-error.js';
import { StoreError } from './store.js';
import { allLimits } from './limits.js';
import { childEnv } from './childenv.js';

const ENTRY = fileURLToPath(new URL('./work-process.js', import.meta.url));
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* cleared at the next start */ } };

// How large an answer or a changed file may be when the server reads it back.
// A photo may be 8 MB (images.js); a text is far smaller.
const ANSWER_MOST = 8 * 1024 * 1024;
const FILE_MOST = 12 * 1024 * 1024;
// How long a killed process may take to say that it ended.
const KILLED_WITHIN = 5000;

export const BUSY = 'The server is still working through earlier requests for this site, and has taken as many in line as it holds. This one was not started and changed nothing. Try again in a moment.';
const seconds = (n) => `${n} second${n === 1 ? '' : 's'}`;
const TOO_LONG = (n) => `Nothing was changed: reading and building this took longer than the ${seconds(n)} the server allows for one request. That happens with text that is nested or repeated in a way that is very slow to read. Write it more simply, or make the change in smaller parts.`;
const TOO_SLOW_TO_READ = (n) => `Nothing was changed: reading one of the texts sent took longer than the ${seconds(n)} the server allows for reading one text. That happens with marks that are opened and never closed, such as many *, _ or ~ signs in a row of words. Write the text more simply: close each emphasis you open, or leave the marks out.`;
const TOO_MUCH = 'Nothing was changed: reading and building this took more memory than the server allows for one request. That happens with text that grows far beyond its length when it is built, such as a very large table or very deep nesting. Write it more simply, or make the change in smaller parts.';
const TOO_DEEP = 'Nothing was changed: what was sent is nested too deeply (values within values, thousands of levels down). Send plain text and lists.';
const NOT_STARTED = 'Nothing was changed: the server could not start the work for this request just now. Try again in a moment; if it keeps happening, the client should contact the studio.';

// When this process ends, however it ends, its work processes end with it and
// their folders go. (After a kill that runs no code here, each work process
// notices that its parent is gone and ends itself; the folders are then
// cleared at the next start.)
const runners = new Set();
let hooked = false;
function endWithProcess(runner) {
  runners.add(runner);
  if (hooked) return;
  hooked = true;
  process.on('exit', () => { for (const r of runners) r.endNow(); });
}

// A file of a job's folder, read back with a limit on its size.
export function readBack(file, most = FILE_MOST) {
  const size = fs.statSync(file).size;
  if (size > most) throw new Error(`${path.basename(file)} of a work process is ${size} bytes, more than the ${most} the server reads back`);
  return fs.readFileSync(file);
}

// root: the folder the jobs' folders are made in. Whatever is in it is from an
// earlier run and is removed. Without one, a new folder in the temporary folder.
export function createWork({ root, limits = {}, log = () => {} } = {}) {
  const L = allLimits(limits);
  const own = !root;
  const base = root ? path.resolve(root) : fs.mkdtempSync(path.join(os.tmpdir(), 'site-work-'));
  // A work process of a server that was killed lives a moment longer (it ends
  // itself within a quarter of a second) and may still write here, so the
  // removal is tried again for a while before it fails the start.
  if (root) { fs.rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); fs.mkdirSync(base, { recursive: true }); }
  // The young part of the heap comes on top of work-memory; it is kept small.
  const semi = Math.max(2, Math.min(16, Math.floor(L.workMemoryMb / 16)));
  const flags = [`--max-old-space-size=${L.workMemoryMb}`, `--max-semi-space-size=${semi}`, `--stack-size=${L.workStackKb}`];

  const sites = new Map(); // site id -> { busy, waiting: [] }
  const order = []; // the sites with a job in line, in the order of their turns
  const live = new Set(); // the work processes running now
  const under = new Set(); // the jobs under way, as promises
  let running = 0;
  let closed = false;

  // lifeSeconds: how long this one may run (work-seconds unless the job has a limit of its own).
  function child(dir, lifeSeconds = L.workSeconds) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tmp = path.join(dir, 'tmp');
      // Only what a program needs to run (childenv.js): no key or secret of
      // the server's. Nothing set from outside changes the limits either: the
      // flags are on the command line, and NODE_OPTIONS is not passed.
      const env = childEnv(process.env, { TMPDIR: tmp, TMP: tmp, TEMP: tmp, FORCE_COLOR: '0' });
      let proc;
      try {
        fs.mkdirSync(tmp);
        proc = spawn(process.execPath, [...flags, ENTRY, dir, String(lifeSeconds * 1000 + 2000), String(process.pid)], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      } catch (e) { resolve({ failed: e }); return; }
      let err = '', timedOut = false, done = false, timer = null;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); live.delete(proc); resolve(r); };
      // The listener for a failed start comes first: when the machine can start
      // no process, the error arrives a moment later, and an error with no
      // listener would end the server. A process that did start is waited for.
      proc.on('error', (e) => { if (proc.pid === undefined) finish({ failed: e }); });
      proc.on('close', (code, signal) => finish({ code, signal, err, timedOut: timedOut || (signal === 'SIGKILL' && Date.now() - started >= lifeSeconds * 1000) }));
      proc.stderr?.on('data', (c) => { if (err.length < 8000) err += c; });
      proc.stderr?.on('error', () => {});
      live.add(proc);
      timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill('SIGKILL'); } catch { /* it is gone already */ }
        // A killed process says at once that it ended. Should that word never
        // come, the job ends all the same: nothing waits behind it for ever.
        timer = setTimeout(() => finish({ code: null, signal: 'SIGKILL', err, timedOut: true }), KILLED_WITHIN);
      }, lifeSeconds * 1000);
    });
  }

  // What became of the process, as the job's answer or as the error to answer with.
  function outcome(end, dir, about, lifeSeconds = L.workSeconds) {
    if (end.failed) { log({ level: 'error', ...about, error: `a work process could not be started: ${end.failed.message}` }); throw new InputError(NOT_STARTED); }
    if (end.timedOut) { log({ level: 'limit', ...about, limit: about.job === 'inbox' ? 'inbox-seconds' : 'work-seconds', is: lifeSeconds }); throw new InputError(TOO_LONG(lifeSeconds)); }
    let a = null;
    if (end.code === 0) { try { a = JSON.parse(readBack(path.join(dir, 'answer.json'), ANSWER_MOST).toString('utf8')); } catch { a = null; } }
    // One reading of a text ran past read-seconds: the work process's clock
    // wrote this one answer and ended the process, so it ended by a kill.
    if (end.signal === 'SIGKILL' && !closed) {
      let slow = null;
      try { slow = JSON.parse(readBack(path.join(dir, 'answer.json'), 4096).toString('utf8')); } catch { /* no such answer */ }
      if (slow?.out_of === 'read-time') { log({ level: 'limit', ...about, limit: 'read-seconds', is: L.readSeconds }); throw new InputError(TOO_SLOW_TO_READ(L.readSeconds)); }
    }
    if (a?.ok === true) return a;
    if (typeof a?.refuse === 'string') throw new InputError(a.refuse);
    if (a?.store) throw new StoreError(a.store.code, a.store.message);
    // A work process that the server ended itself, because it is closing, ran
    // out of nothing: its request is told so, and no limit is written down.
    if (closed && end.signal === 'SIGKILL') throw new Error('the server is closing');
    // The heap limit ends the process with a line that says so. A kill that was
    // not the server's is the kernel's, for memory outside the heap.
    if (a?.out_of === 'memory' || /out of memory|Allocation failed/i.test(end.err) || end.signal === 'SIGKILL') {
      log({ level: 'limit', ...about, limit: 'work-memory', is: L.workMemoryMb, ended: end.signal || `code ${end.code}` });
      throw new InputError(TOO_MUCH);
    }
    throw new Error(`a work process ended without an answer (code ${end.code}, signal ${end.signal}): ${a?.fault || end.err.trim().split('\n').slice(-6).join(' | ').slice(0, 1500) || 'it said nothing'}`);
  }

  async function one({ siteId, job, files, then, keep, lifeSeconds }) {
    fs.mkdirSync(base, { recursive: true });
    const dir = fs.mkdtempSync(path.join(base, 'job-'));
    let kept = false;
    try {
      // Arguments nested thousands deep pass JSON.parse but not JSON.stringify,
      // which needs the stack: that is the request's fault, and said so.
      let text;
      try { text = JSON.stringify({ ...job, limits: { tableCells: L.tableCells, nesting: L.nesting, builtBytes: L.builtBytes, readSeconds: L.readSeconds } }); } catch (e) { if (e instanceof RangeError) throw new InputError(TOO_DEEP); throw e; }
      fs.writeFileSync(path.join(dir, 'job.json'), text);
      for (const [name, data] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, path.basename(name)), data);
      const a = outcome(await child(dir, lifeSeconds), dir, { site: siteId, job: job.kind, ...(job.tool ? { tool: job.tool } : {}) }, lifeSeconds);
      const out = then ? await then(a, dir) : a;
      if (!keep) return out;
      kept = true;
      return { ...out, dir };
    } finally { if (!kept) rm(dir); }
  }

  function pump() {
    while (!closed && running < L.workAtOnce) {
      const at = order.findIndex((id) => !sites.get(id).busy);
      if (at < 0) return;
      const [id] = order.splice(at, 1);
      const s = sites.get(id);
      const item = s.waiting.shift();
      if (s.waiting.length) order.push(id); // its next job goes to the back of the line
      s.busy = true;
      running += 1;
      const p = one(item);
      under.add(p);
      const after = () => { under.delete(p); s.busy = false; running -= 1; if (!s.waiting.length) sites.delete(id); pump(); };
      p.then((v) => { after(); item.resolve(v); }, (e) => { after(); item.reject(e); });
    }
  }

  // Runs one job for a site and comes back with its answer.
  //   files  { name: Buffer } to put into the job's folder beside job.json
  //   then   (answer, folder) => result, called before the folder is removed
  //   keep   true leaves the folder to the caller, as `dir` of the result
  //   lifeSeconds  a time limit of this job's own, in place of work-seconds (the
  //          Yomli inbox's jobs: inbox-seconds); memory and stack are the same
  // It throws an InputError for what is said to the caller in plain words (a
  // refusal of the job's own, or a limit that ran out), and any other error
  // for a fault.
  function run(siteId, job, { files, then, keep = false, lifeSeconds = L.workSeconds } = {}) {
    if (closed) return Promise.reject(new Error('the server is closing'));
    let s = sites.get(siteId);
    if (!s) sites.set(siteId, s = { busy: false, waiting: [] });
    if (s.waiting.length >= L.workWaiting && (s.busy || s.waiting.length)) return Promise.reject(new InputError(BUSY));
    return new Promise((resolve, reject) => {
      s.waiting.push({ siteId, job, files, then, keep, lifeSeconds, resolve, reject });
      if (!order.includes(siteId)) order.push(siteId);
      pump();
    });
  }

  const api = {
    run,
    limits: L,
    root: base,
    // What is going on now, for the tests and for whoever looks.
    state: () => ({ processes: live.size, running, waiting: [...sites.values()].reduce((n, s) => n + s.waiting.length, 0) }),
    // Ends what runs, refuses what waits, and comes back when both are done.
    async close() {
      closed = true;
      for (const s of sites.values()) for (const w of s.waiting.splice(0)) w.reject(new Error('the server is closing'));
      order.length = 0;
      for (const p of live) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
      await Promise.allSettled([...under]);
      runners.delete(api);
      if (own) rm(base);
    },
    // The same without waiting, for the moment the process ends.
    endNow() {
      for (const p of live) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
      if (own) rm(base);
      else { try { for (const name of fs.readdirSync(base)) rm(path.join(base, name)); } catch { /* nothing there */ } }
    },
  };
  endWithProcess(api);
  return api;
}

// One runner for whatever has no server around it: the studio's command-line
// tools and the tests. It has the default limits and a folder of its own in
// the temporary folder, which goes when the process ends.
let shared = null;
export function sharedWork() {
  if (!shared) shared = createWork();
  return shared;
}
// For a command that is done: without this its runner would be closed only when the process ends.
export async function closeSharedWork() {
  if (shared) { const w = shared; shared = null; await w.close(); }
}
