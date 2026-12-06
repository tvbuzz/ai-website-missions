#!/usr/bin/env node
// Whether each page and each form of a built site offers a fitting next step (check/next-steps.js).
//   node bin/next-steps.js <built folder> [--json]
import { parseArgs } from 'node:util';
import { checkNextSteps, sayNextSteps } from '../check/next-steps.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean', default: false } } });
if (!positionals[0]) { console.error('Usage: node bin/next-steps.js <built folder> [--json]'); process.exit(2); }
const r = checkNextSteps(positionals[0]);
console.log(values.json ? JSON.stringify(r, null, 1) : sayNextSteps(r));
process.exit(r.problems.length ? 1 : 0);
