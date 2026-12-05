// For tests only. Loaded into a server under test with `node --import`.
//
// It puts a fault of the kind nobody has found yet in the middle of a check.
// The check's child process seems to start; then an error is raised that
// nothing listens for, and the child never says that it ended. The check's
// turn is therefore never over. Each one is written to stderr as
//   fault-in-check: a check began and will never end
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';

childProcess.spawn = () => {
  const child = Object.assign(new EventEmitter(), { pid: undefined, stdin: undefined, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
  process.stderr.write('fault-in-check: a check began and will never end\n');
  setImmediate(() => { new EventEmitter().emit('error', new Error('a fault in the middle of a check, made by the test')); });
  return child;
};
syncBuiltinESMExports();
