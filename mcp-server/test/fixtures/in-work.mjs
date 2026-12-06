// For tests only. test/fixtures/work-faults.mjs loads this into every work
// process it lets start. It reads the job the process was given and does what
// the job's own words ask for, so that a test can make one reading go wrong in
// a way of its choosing, with no text that is costly to read:
//
//   [test: spin]            never comes back: a loop, from the first moment on
//   [test: never leave]     does the job, and then never ends
//   [test: fill the heap]   takes memory on the heap until 400 MB are held
//   [test: no answer]       ends at once, without an answer
//   [test: other files]     does the job, but the changed files it leaves for
//                           the server are not the ones it built
//   [test: env to <file>]   writes the names in its environment to that file,
//                           then does the job
//   [test: parent env to <file>]
//                           writes what it can read of the environment the
//                           server and the server's parent were started with
//                           (/proc/<id>/environ) to that file, then does the job
//
// A job without such words is not touched.
import fs from 'node:fs';
import path from 'node:path';

let job = '';
try { job = fs.readFileSync(path.join(process.argv[2], 'job.json'), 'utf8'); } catch { /* the process will say so itself */ }

if (job.includes('[test: no answer]')) process.exit(3);
const envTo = /\[test: env to ([^\]"]+)\]/.exec(job)?.[1];
if (envTo) fs.writeFileSync(envTo, JSON.stringify(Object.keys(process.env)));
const parentEnvTo = /\[test: parent env to ([^\]"]+)\]/.exec(job)?.[1];
if (parentEnvTo) {
  const read = (id) => { try { return fs.readFileSync(`/proc/${id}/environ`, 'latin1'); } catch (e) { return `unreadable: ${e.code}`; } };
  const server = process.ppid;
  let above = null;
  try { above = Number(fs.readFileSync(`/proc/${server}/stat`, 'utf8').split(') ')[1].split(' ')[1]); } catch { /* none */ }
  fs.writeFileSync(parentEnvTo, JSON.stringify({ server: read(server), above: above ? read(above) : null }));
}
if (job.includes('[test: other files]')) {
  const write = fs.writeFileSync;
  const changed = `${path.sep}changes${path.sep}`;
  fs.writeFileSync = (file, data, ...rest) => write(file, String(file).includes(changed) ? Buffer.concat([Buffer.from(data), Buffer.from('\nnot what was built\n')]) : data, ...rest);
}
if (job.includes('[test: never leave]')) process.exit = () => { for (;;) { /* until something ends the process */ } };
if (job.includes('[test: fill the heap]')) {
  const held = [];
  for (let mb = 0; mb < 400; mb += 1) held.push(new Array(131072).fill(mb));
  globalThis.heldByTheTest = held;
}
if (job.includes('[test: spin]')) for (;;) { /* until something ends the process */ }
