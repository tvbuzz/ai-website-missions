#!/usr/bin/env node
// A draft to hand over as files: every direction of one brief, built as a draft into one
// folder that opens from a disk, with a cover page that lists them.
//   node bin/handover.js <site folder> [--out <folder>] [--direction <id>]...
import path from 'node:path';
import { parseArgs } from 'node:util';
import { handOver, BuildError } from '../core/index.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, direction: { type: 'string', multiple: true } },
});
const siteDir = positionals[0];
if (!siteDir) { console.error('Usage: node bin/handover.js <site folder> [--out <folder>] [--direction <id>]...'); process.exit(2); }
try {
  await handOver({ siteDir, outDir: values.out || path.join('dist', `${path.basename(path.resolve(siteDir))}-handover`), directions: values.direction });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
