// For tests only. Loaded into a server under test with `node --import`.
//
// It makes the start of a child process fail the way Node fails it when the
// machine has no file descriptor left: the call returns a child that has no
// pipes and no process id, and the child reports its error a moment later.
// Each one is written to stderr as
//   no-children: refused a child process
//
// The server's own work processes (src/work-process.js) are let through, so
// that a test can make a change first and then see what the check does when
// its child cannot start. test/fixtures/work-faults.mjs does the same to a
// work process.
import path from 'node:path';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';

const real = childProcess.spawn;
childProcess.spawn = (command, args, ...rest) => {
  if ([].concat(args || []).some((a) => path.basename(String(a)) === 'work-process.js')) return real(command, args, ...rest);
  const child = Object.assign(new EventEmitter(), { pid: undefined, stdin: undefined, stdout: undefined, stderr: undefined, kill: () => false });
  process.stderr.write('no-children: refused a child process\n');
  process.nextTick(() => child.emit('error', Object.assign(new Error(`spawn ${command} EMFILE`), { code: 'EMFILE', syscall: `spawn ${command}` })));
  return child;
};
syncBuiltinESMExports();
