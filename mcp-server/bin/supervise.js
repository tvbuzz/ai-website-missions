#!/usr/bin/env node
// Keeps a command running: starts it, and starts it again when it ends, as
// the container's first process. bin/serve.js ends with exit code 70 after
// its last guard fired, and asks to be started again; any other end is
// started again too, after a pause that grows while ends come quickly
// (1, 2, 4 ... 60 seconds), and goes back to 1 second after a run of ten
// minutes. Before each start, every process left of the run before is ended:
// the command runs as a process group of its own, and the group is ended.
//
//   node bin/supervise.js -- node bin/serve.js --data /data --hosted
//
// A stop signal to the supervisor (SIGTERM, SIGINT) is passed to the group,
// and the supervisor ends when the command has.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { holdKeys } from '../src/keys.js';

// The keys out of this process's environment (src/keys.js): they are passed
// on to the command at each start, and the command takes them out of its own.
// And one name for this run of the supervisor, given to the command at each
// start as SERVER_NAME: every start of the command is the same server, which
// may take up a lease an earlier start left (src/golive.js), and a server in
// another container has another name.
const { held } = holdKeys();
const serverName = process.env.SERVER_NAME || `site-control-${crypto.randomBytes(8).toString('hex')}`;

const at = process.argv.indexOf('--');
const command = at >= 0 ? process.argv.slice(at + 1) : [];
if (!command.length) { console.error('Usage: node bin/supervise.js -- <command> [arguments]'); process.exit(2); }

let child = null;
let stopping = false;
let pause = 1000;
const say = (what) => console.error(JSON.stringify({ at: new Date().toISOString(), supervisor: what }));
const endGroup = (pid, signal = 'SIGKILL') => { try { process.kill(-pid, signal); } catch { /* the group is gone */ } };

function start() {
  const started = Date.now();
  child = spawn(command[0], command.slice(1), { stdio: 'inherit', detached: true, env: { ...process.env, ...held, SERVER_NAME: serverName } });
  child.on('error', (e) => say(`could not start: ${e.message}`));
  child.on('exit', (code, signal) => {
    const pid = child.pid;
    endGroup(pid);
    if (stopping) { process.exit(code ?? 0); return; }
    pause = Date.now() - started > 600000 ? 1000 : Math.min(pause * 2, 60000);
    say(`ended with ${signal || `code ${code}`}${code === 70 ? ' (its last guard fired)' : ''}; starting again in ${pause / 1000} s`);
    setTimeout(start, pause);
  });
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => { stopping = true; if (child?.pid) endGroup(child.pid, signal); setTimeout(() => process.exit(0), 10000).unref(); });
}
start();
