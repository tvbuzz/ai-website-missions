#!/usr/bin/env node
// The work process: one job, then it ends. Started by work.js, never by hand:
//
//   node --max-old-space-size=<MB> --max-semi-space-size=<MB> --stack-size=<KB>
//        src/work-process.js <job folder> <milliseconds it may live> <the server's process id>
//
// It reads job.json from its folder, does the job (jobs.js), writes
// answer.json beside it and ends. It opens the site's store to read. All it
// writes goes into its own folder, which the server removes afterwards, so a
// job that is refused, or that never finishes, leaves nothing behind.
//
// Everything that reads a text with the Markdown library or builds a site
// with the generator happens here and nowhere else, so that what it costs is
// held by this process's limits and not by the server's memory.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const [, , dir, lifeMs, server] = process.argv;

// If the machine runs out of memory all the same (the heap limit does not
// count what lies outside the heap), the kernel ends this process and not the
// server. Linux only; elsewhere the write fails and nothing is lost by it.
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* the limits it was started with still hold */ }

// The server ends this process when its time is up. This is for the case that
// the server itself is gone: a second thread, which a stuck reading cannot
// block, ends the process at the same deadline, and at once when its parent
// is no longer there. No reading outlives the server that asked for it.
//
// The same thread holds the clock of one reading of a client's text (see
// text.js): the main thread sets a deadline in memory both threads share
// before it reads, and clears it after. A reading that is still under way at
// its deadline cannot be stopped from within, since the library runs without
// a pause; so the second thread writes the answer that says so, and ends the
// process. The server answers that as a refusal (work.js).
const born = Date.now();
const reading = new Int32Array(new SharedArrayBuffer(8)); // [deadline in ms after `born`, 0 for none; the limit in ms]
new Worker(`
  const fs = require('node:fs');
  const path = require('node:path');
  const { workerData } = require('node:worker_threads');
  const end = () => { try { process.kill(process.pid, 'SIGKILL'); } catch { process.exit(1); } };
  setTimeout(end, workerData.ms);
  setInterval(() => { if (process.ppid !== workerData.parent) end(); }, 250);
  const reading = new Int32Array(workerData.reading);
  setInterval(() => {
    const due = Atomics.load(reading, 0);
    if (!due || Date.now() - workerData.born < due) return;
    try {
      const file = path.join(workerData.dir, 'answer.json');
      fs.writeFileSync(file + '.slow', JSON.stringify({ ok: false, out_of: 'read-time', ms: Atomics.load(reading, 1) }));
      fs.renameSync(file + '.slow', file);
    } catch { /* the server then answers as for a process that ended without a word */ }
    end();
  }, 20);
`, { eval: true, workerData: { ms: Number(lifeMs) || 30000, parent: Number(server) || process.ppid, reading: reading.buffer, born, dir } }).unref();
const readClock = {
  start: (ms) => { Atomics.store(reading, 1, ms); Atomics.store(reading, 0, Date.now() - born + ms); },
  stop: () => { Atomics.store(reading, 0, 0); },
};

function answer(a) {
  const file = path.join(dir, 'answer.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(a));
  fs.renameSync(`${file}.tmp`, file);
}

let out;
try {
  const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
  const { runJob } = await import('./jobs.js');
  (await import('./text.js')).setReadClock(readClock);
  out = await runJob(job, dir);
} catch (e) {
  // The names, not the classes: this file loads nothing before the job needs it.
  if (e?.constructor?.name === 'InputError') out = { ok: false, refuse: e.message };
  else if (e?.constructor?.name === 'StoreError') out = { ok: false, store: { code: e.code, message: e.message } };
  // The library and the generator call themselves once for every level of
  // nesting. A text that takes them past the stack is nested too deep.
  else if (e instanceof RangeError && /call stack/i.test(e.message)) out = { ok: false, refuse: 'Nothing was changed: a text here is nested too deeply to be read (quotes within quotes, lists within lists, or emphasis within emphasis, many levels down). Write it with less nesting.' };
  else if (e instanceof RangeError && /Invalid (string|array) length/i.test(e.message)) out = { ok: false, out_of: 'memory' };
  else out = { ok: false, fault: String(e?.stack || e).slice(0, 4000) };
}
try { answer(out); } catch (e) {
  try { answer({ ok: false, fault: `the answer could not be written: ${e?.message}` }); } catch { process.exit(1); }
}
process.exit(0);
