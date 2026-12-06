// The server's keys, out of its environment.
//
// A process on Linux keeps the environment it was started with in its own
// memory, and any process of the same user can read it, as long as the
// process lives, from /proc/<its id>/environ: changing or deleting a
// variable later does not touch that copy. The processes this server starts
// get no key (childenv.js), but the second look at a2c74a7 showed that one of
// them could still read every key from the server's starting environment,
// and from the supervisor's above it. So both, as their first act, take the
// keys into their own memory and write over each key's value where the
// starting environment holds it; the variable stays, with nothing in it, and
// is then deleted. What the starting environment shows after that is the
// names and the settings that are no secret.
//
// What counts as a key: the names the hosted server takes as secrets, and any
// name that says it is one. Other settings (addresses, the account id) stay.
//
// This closes the environment, not the process: a process that may trace the
// server can still read its memory. That takes another user, or a kernel that
// stops a process of the same user from tracing it (Yama's ptrace_scope, set
// on most Linux systems); the read-me says so.
import fs from 'node:fs';

export const KEY_NAMES = ['FRONT_SECRET', 'INTERNAL_SECRET', 'CLOUDFLARE_API_TOKEN', 'MAIL_KEY', 'CHECK_SECRET'];
const SAYS_KEY = /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|_KEY$|^KEY$|API_?KEY)/i;
export const isKeyName = (name) => KEY_NAMES.includes(name) || SAYS_KEY.test(name);

// Where this process's starting environment lies in its memory: two fields of
// /proc/self/stat (env_start and env_end, the 50th and 51st). Null elsewhere.
function startingBlock() {
  try {
    const stat = fs.readFileSync('/proc/self/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = Number(fields[47]);
    const end = Number(fields[48]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) return null;
    return { start, end };
  } catch { return null; }
}

// Writes zeros over the values of the named variables in this process's
// starting environment. Answers whether the block was reached; true when no
// such variable is in it.
function blankStarting(names) {
  const at = startingBlock();
  if (!at) return false;
  let block;
  try { block = fs.readFileSync('/proc/self/environ'); } catch { return false; }
  const spans = [];
  let from = 0;
  while (from < block.length) {
    let to = block.indexOf(0, from);
    if (to < 0) to = block.length;
    const eq = block.indexOf(61, from); // "="
    if (eq > from && eq < to && names.has(block.toString('utf8', from, eq)) && to > eq + 1) spans.push([eq + 1, to]);
    from = to + 1;
  }
  if (!spans.length) return true;
  let fd;
  try {
    fd = fs.openSync('/proc/self/mem', 'r+');
    for (const [a, b] of spans) fs.writeSync(fd, Buffer.alloc(b - a), 0, b - a, at.start + a);
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
  try { return !spans.some(([a, b]) => fs.readFileSync('/proc/self/environ').subarray(a, b).some((c) => c !== 0)); } catch { return false; }
}

// Takes the keys out of env (this process's own, by default): answers them,
// as names and values, and whether the starting environment could be written
// over (false on a system with no /proc, where there is none to read).
export function holdKeys(env = process.env) {
  const held = {};
  for (const name of Object.keys(env)) if (isKeyName(name) && env[name] !== undefined) held[name] = env[name];
  const names = new Set(Object.keys(held));
  const blanked = env === process.env ? blankStarting(names) : true;
  for (const name of names) delete env[name];
  return { held, blanked };
}
