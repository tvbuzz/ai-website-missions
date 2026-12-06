#!/usr/bin/env node
// A round of sample first screens, as a folder: the screen each person reacts on, and every
// sample, each the top of a home page drawn from the brief's directions. Nothing is sent:
// opening the round in the sample store is its own step.
//   node bin/samples.js <site folder> [--out <folder>] [--before-first-look]
// --before-first-look draws the samples from the brief as it stood before the first look, for a
// brief that has moved on since (the sample site's is approved).
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildSamples } from '../samples/build.js';
import { BuildError } from '../core/index.js';

const USAGE = 'Usage: node bin/samples.js <site folder> [--out <folder>] [--before-first-look]';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, 'before-first-look': { type: 'boolean', default: false } } });
const siteDir = positionals[0];
if (!siteDir) { console.error(USAGE); process.exit(2); }
try {
  await buildSamples({ siteDir, outDir: values.out || path.join('dist', `${path.basename(path.resolve(siteDir))}-samples`), beforeFirstLook: values['before-first-look'] });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
