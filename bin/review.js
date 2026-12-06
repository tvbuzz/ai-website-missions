#!/usr/bin/env node
// One round of the client's review, as a folder: the screen, and each version of the round
// built as a draft. Nothing is sent: opening the round in the review store is its own step.
//   node bin/review.js <site folder> [--out <folder>] [--as-of-round <n>] [--no-browser]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildReview } from '../review/build.js';
import { BuildError } from '../core/index.js';

const USAGE = 'Usage: node bin/review.js <site folder> [--out <folder>] [--as-of-round <n>] [--no-browser]';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, 'as-of-round': { type: 'string' }, 'no-browser': { type: 'boolean', default: false } },
});
const siteDir = positionals[0];
if (!siteDir) { console.error(USAGE); process.exit(2); }
const asOf = values['as-of-round'];
if (asOf != null && !/^[1-9][0-9]{0,3}$/.test(asOf)) { console.error(`--as-of-round takes a round's number, from 1\n${USAGE}`); process.exit(2); }
try {
  await buildReview({ siteDir, outDir: values.out || path.join('dist', `${path.basename(path.resolve(siteDir))}-review`), asOfRound: asOf == null ? undefined : Number(asOf), browser: !values['no-browser'] });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
