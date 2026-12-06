#!/usr/bin/env node
// Starts the server on this machine.
//
//   node bin/serve.js --data <folder> [--port 8787] [--check full|build-only]
//                     [--hosted]
//                     [--allow-photo-origin <origin>]... [--allow-client-origin <origin>]...
//                     [--grace <seconds>] [--limit <name>=<number>]...
//
// --hosted takes its database, file storage, check service, publisher and
//   mail service from the environment (src/hosted.js lists the settings), and
//   takes requests through the front only. Without it, all of them are the
//   stand-ins on this machine.
// --check build-only skips the browser check (for trying things out; a version
//   "passes" as soon as it builds). The default is the generator's full check.
// --allow-photo-origin lets swap_image fetch from one more origin without the
//   public-address rules, for a test host on this machine.
// --grace is how long the answers under way get to go out once the last guard
//   (below) has fired, before the process ends. The default is 5 seconds.
// --limit sets one of the limits a text, a site, a request and a caller are
//   held to; the names, and the figures they have when nothing is said, are in
//   src/limits.js and are printed at start (README, "Limits on what one request
//   and one caller cost", says why each figure is what it is):
//     the work process, in which every text is read and every site built
//     (src/work.js): work-memory (MB of heap), work-seconds, work-stack (KB),
//     work-at-once, work-waiting, read-seconds;
//     a text and a site: table-cells, nesting, built-size (MB);
//     a request: request-seconds, bodies-held (MB);
//     callers with no sign-in: signin-per-minute, signins-pending,
//     signins-per-address, clients-unused, log-unsigned, log-unsigned-all;
//     the log: log-size (MB); the previews: previews-waiting.
//
// Exit codes: 2 for a wrong command line, 70 after the last guard fired.
import { parseArgs } from 'node:util';
import { startServer } from '../src/server.js';
import { runCheck, buildOnlyCheck } from '../src/build.js';
import { limitsFromFlags, limitLines } from '../src/limits.js';
import { hostedOptions } from '../src/hosted.js';
import { holdKeys } from '../src/keys.js';

// Before anything else: the keys out of this process's environment and into
// its memory only (src/keys.js), so that no process it starts can read them
// where the environment it was started with is kept.
const { held, blanked } = holdKeys();
if (!blanked) console.error('The keys could not be written over in this process\'s starting environment (no /proc here): they are left out of every process it starts all the same.');

const { values } = parseArgs({ options: {
  data: { type: 'string' }, port: { type: 'string', default: '8787' }, check: { type: 'string', default: 'full' },
  'allow-photo-origin': { type: 'string', multiple: true, default: [] }, 'allow-client-origin': { type: 'string', multiple: true, default: [] },
  grace: { type: 'string', default: '5' }, limit: { type: 'string', multiple: true, default: [] }, hosted: { type: 'boolean', default: false },
} });
const graceMs = Number(values.grace) * 1000;
if (!values.data || !(graceMs >= 0)) { console.error('Usage: node bin/serve.js --data <folder> [--port 8787] [--check full|build-only] [--grace <seconds>] [--limit <name>=<number>]...'); process.exit(2); }
let limits;
try { limits = limitsFromFlags(values.limit); } catch (e) { console.error(e.message); process.exit(2); }
let hosted = {};
if (values.hosted) { try { hosted = await hostedOptions({ ...process.env, ...held }); } catch (e) { console.error(e.message); process.exit(2); } }
const server = await startServer({ dataDir: values.data, port: Number(values.port), check: values.check === 'build-only' ? buildOnlyCheck : runCheck, fetchAllowOrigins: values['allow-photo-origin'], clientDocumentOrigins: values['allow-client-origin'], limits, ...hosted });
console.log(`Website control server: ${server.mcpUrl}`);
console.log(`Limits: ${limitLines(limits).map((l) => l.replace(/ \(.*\)$/, '')).join(', ')}`);
const ids = await server.sites.ids();
console.log(`Sites in ${values.data}: ${ids.join(', ') || '(none; add one with bin/seed.js)'}`);
for (const id of ids) if (await server.publisher.liveVersion?.(id)) console.log(`  live copy of ${id}: ${await server.publisher.liveUrl(id)}`);

// The last guard. Every path a request takes has its own handling; this is for
// the path nobody thought of. An error that nothing listens for, or a promise
// that nothing handles, ends a Node process at once, and with it the answers
// that every other client's request was waiting for.
//
// Here the fault is written down, to the log and to the output. The server
// then takes no new request, lets the answers under way go out for --grace
// seconds at most, and ends with exit code 70. It does not go on: after a
// fault that nothing handled, a piece of work may never finish, and what waits
// behind it (the next check, the next change to that site) would wait for
// ever in a process that still looks alive. Whatever runs this command should
// start it again on a non-zero exit; it comes back clean, on the same data.
// A line that starts "last guard" is a fault to find and mend: the tests fail
// when a known path reaches it.
const GUARD_EXIT = 70;
let ending = false;
const say = (line) => {
  server.env.log({ level: 'fault', error: line });
  try { process.stderr.write(`${line}\n`); } catch { /* the log has it */ }
};
const lastGuard = (kind) => (fault) => {
  say(`last guard: ${kind}: ${fault?.stack || fault}`);
  if (ending) return;
  ending = true;
  say(`last guard: no new request is taken; the process ends with code ${GUARD_EXIT} when the answers under way have gone out, or after ${graceMs / 1000} seconds`);
  const end = () => process.exit(GUARD_EXIT);
  // Whatever happens to the orderly way out, the process ends.
  setTimeout(end, graceMs + 2000).unref();
  server.finish(graceMs).then(end, end);
};
process.on('uncaughtException', lastGuard('an error that nothing listened for'));
process.on('unhandledRejection', lastGuard('a promise that nothing handled'));
// A terminal that has gone away is no reason to stop.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
