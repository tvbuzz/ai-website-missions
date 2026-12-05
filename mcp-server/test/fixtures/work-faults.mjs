// For tests only. Loaded into a server under test with `node --import`, or
// imported by a test that starts work processes itself.
//
// It reaches the server's work processes (src/work-process.js) and nothing
// else. Each of them is started with test/fixtures/in-work.mjs loaded into it,
// which does what a job's own words ask for: see there. And the variable
// WORK_FAULT, read at every start, makes the start itself go wrong:
//
//   no-start     the start fails as it does when the machine has no file
//                descriptor left: no pipes, no process id, an error a moment later
//   never-ends   the process seems to start, cannot be ended, and never says
//                that it ended
//
// Each of the two is written to stderr as
//   work-faults: <which> for a work process
import path from 'node:path';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const IN_WORK = fileURLToPath(new URL('./in-work.mjs', import.meta.url));
const real = childProcess.spawn;
childProcess.spawn = (command, args, ...rest) => {
  const list = [].concat(args || []);
  const at = list.findIndex((a) => path.basename(String(a)) === 'work-process.js');
  if (at < 0) return real(command, args, ...rest);
  const fault = process.env.WORK_FAULT;
  if (fault === 'no-start' || fault === 'never-ends') {
    process.stderr.write(`work-faults: ${fault} for a work process\n`);
    if (fault === 'never-ends') return Object.assign(new EventEmitter(), { pid: 0, stdin: undefined, stdout: undefined, stderr: new EventEmitter(), kill: () => true });
    const child = Object.assign(new EventEmitter(), { pid: undefined, stdin: undefined, stdout: undefined, stderr: undefined, kill: () => false });
    process.nextTick(() => child.emit('error', Object.assign(new Error(`spawn ${command} EMFILE`), { code: 'EMFILE', syscall: `spawn ${command}` })));
    return child;
  }
  return real(command, [...list.slice(0, at), '--import', IN_WORK, ...list.slice(at)], ...rest);
};
syncBuiltinESMExports();
