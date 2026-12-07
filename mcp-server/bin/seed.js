#!/usr/bin/env node
// Sets up one site from a folder in the generator's layout, as version 1.
//
//   node bin/seed.js --data <folder> --site <id> --account <id> [--email <address>] [--from ../sites/sample]
//                    [--name "Shown name"] [--timezone Europe/London] [--live] [--check full|build-only]
//
// --email is where the account's sign-in codes are mailed (for a new account).
//
// --live also previews version 1 and makes it live in the stand-in publisher.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openData, seedSite, goLive } from '../src/admin.js';
import { runCheck, buildOnlyCheck } from '../src/build.js';
import { closeSharedWork } from '../src/work.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: {
  data: { type: 'string' }, site: { type: 'string' }, account: { type: 'string' }, from: { type: 'string', default: path.join(here, '..', '..', 'sites', 'sample') },
  name: { type: 'string' }, email: { type: 'string' }, timezone: { type: 'string', default: 'UTC' }, live: { type: 'boolean', default: false }, check: { type: 'string', default: 'full' }, url: { type: 'string', default: 'http://localhost:8787' },
} });
if (!values.data || !values.site || !values.account) { console.error('Usage: node bin/seed.js --data <folder> --site <id> --account <id> [--from <site folder>] [--timezone Europe/London] [--live]'); process.exit(2); }
const data = await openData(values.data, values.url);
const store = await seedSite(data, { id: values.site, account: values.account, email: values.email, from: values.from, name: values.name, timezone: values.timezone });
console.log(`Site "${values.site}" of account "${values.account}": version ${store.head()} from ${values.from}`);
if (values.live) { const n = await goLive({ store, publisher: data.publisher, db: data.db, check: values.check === 'build-only' ? buildOnlyCheck : runCheck }); console.log(`Version ${n} is live in the stand-in publisher.`); }
// The build-only check runs in a work process; its runner is closed with the command.
await closeSharedWork();
data.close();
