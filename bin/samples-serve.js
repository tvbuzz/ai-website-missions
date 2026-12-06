#!/usr/bin/env node
// A round of sample first screens on this machine, with the sample store on the database
// stand-in: it opens the round and prints each person's own link. For a look; it forgets all
// when it stops.
//   node bin/samples-serve.js [<round folder>] [--port <n>]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { serveSamples } from '../samples/serve.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '8789' } } });
const dir = positionals[0] || path.join('dist', 'sample-samples');
const served = await serveSamples({ dir, port: Number(values.port) });
console.log(`The sample first screens of ${served.definition.company} at ${served.url}`);
console.log('Each person opens their own link (it works on this machine only, until this stops):');
for (const p of served.definition.people) console.log(`  ${p.role}: ${served.links[p.id]}`);
console.log('Stop with Ctrl+C.');
