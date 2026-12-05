#!/usr/bin/env node
// Starts the server on this machine.
//
//   node bin/serve.js --data <folder> [--port 8787] [--check full|build-only]
//                     [--allow-photo-origin <origin>]... [--allow-client-origin <origin>]...
//
// --check build-only skips the browser check (for trying things out; a version
//   "passes" as soon as it builds). The default is the generator's full check.
// --allow-photo-origin lets swap_image fetch from one more origin without the
//   public-address rules, for a test host on this machine.
import { parseArgs } from 'node:util';
import { startServer } from '../src/server.js';
import { runCheck, buildOnlyCheck } from '../src/build.js';

const { values } = parseArgs({ options: {
  data: { type: 'string' }, port: { type: 'string', default: '8787' }, check: { type: 'string', default: 'full' },
  'allow-photo-origin': { type: 'string', multiple: true, default: [] }, 'allow-client-origin': { type: 'string', multiple: true, default: [] },
} });
if (!values.data) { console.error('Usage: node bin/serve.js --data <folder> [--port 8787] [--check full|build-only]'); process.exit(2); }
const server = await startServer({ dataDir: values.data, port: Number(values.port), check: values.check === 'build-only' ? buildOnlyCheck : runCheck, fetchAllowOrigins: values['allow-photo-origin'], clientDocumentOrigins: values['allow-client-origin'] });
console.log(`Website control server: ${server.mcpUrl}`);
console.log(`Sites in ${values.data}: ${server.sites.ids().join(', ') || '(none; add one with bin/seed.js)'}`);
for (const id of server.sites.ids()) if (server.publisher.liveVersion(id)) console.log(`  live copy of ${id}: ${server.publisher.liveUrl(id)}`);

// The last guard. Every path a request takes has its own handling; this is for
// the path nobody thought of. An error that nothing listens for, or a promise
// that nothing handles, would end this process, and with it every client's
// site, for one request. Here it is written down and the server goes on
// answering. A line that starts "last guard" is a fault to find and mend, not
// a state to run in: the tests fail when a known path reaches it.
const lastGuard = (kind) => (fault) => {
  const line = `last guard: ${kind}: ${fault?.stack || fault}`;
  server.env.log({ level: 'fault', error: line });
  try { process.stderr.write(`${line}\n`); } catch { /* the log has it */ }
};
process.on('uncaughtException', lastGuard('an error that nothing listened for'));
process.on('unhandledRejection', lastGuard('a promise that nothing handled'));
// A terminal that has gone away is no reason to stop either.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
