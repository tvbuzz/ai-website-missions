// For tests only. Loaded into a server under test with `node --import`.
//
// In place of the generator's check it starts a small real process that finds
// one problem and ends at once, as a check does, but leaves a process of its
// own behind that keeps the check's output open, as a browser may that
// outlives a check which was ended. The one left behind goes when the server
// is gone, and after half a minute in any case. Each time is written to
// stderr as
//   check-leaves-a-child: a check ends and leaves a process holding its output
//
// Only the check's child (bin/check.js) is treated so. The server's own work
// processes start as always, so that a test can make a change first.
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const LEFT = `const until = Date.now() + 30000; setInterval(() => { try { process.kill(${process.pid}, 0); } catch { process.exit(0); } if (Date.now() > until) process.exit(0); }, 100);`;
const CHECK = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(LEFT)}], { stdio: 'inherit' }); console.log('## Result: 1 problem.\\n- A problem that the test made up'); process.exit(1);`;

const real = childProcess.spawn;
childProcess.spawn = (command, args, ...rest) => {
  if (![].concat(args || []).some((a) => path.basename(String(a)) === 'check.js')) return real(command, args, ...rest);
  process.stderr.write('check-leaves-a-child: a check ends and leaves a process holding its output\n');
  return real(process.execPath, ['-e', CHECK], ...rest);
};
syncBuiltinESMExports();
