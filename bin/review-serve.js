#!/usr/bin/env node
// A round of the review on this machine, with the review store on the database stand-in: it
// opens the round and prints each person's own link. For a look; it forgets all when it stops.
//   node bin/review-serve.js [<round folder>] [--port <n>]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { serveReview } from '../review/serve.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '8788' } } });
const dir = positionals[0] || path.join('dist', 'sample-review');
const served = await serveReview({ dir, port: Number(values.port) });
console.log(`Round ${served.definition.n} of the review of ${served.definition.company} at ${served.url}`);
console.log('Each person opens their own link (it works on this machine only, until this stops):');
for (const p of served.definition.people) console.log(`  ${p.role}${p.decider ? ' (decides)' : ''}: ${served.links[p.id]}`);
console.log('Stop with Ctrl+C.');
