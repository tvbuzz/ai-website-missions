#!/usr/bin/env node
// Build one site.  node bin/build.js <site folder> [--out <folder>] [--direction <id>] [--draft]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildSite, BuildError } from '../core/index.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, direction: { type: 'string' }, draft: { type: 'boolean', default: false } },
});
const siteDir = positionals[0];
if (!siteDir) { console.error('Usage: node bin/build.js <site folder> [--out <folder>] [--direction <id>] [--draft]'); process.exit(2); }
try {
  await buildSite({ siteDir, outDir: values.out || path.join('dist', path.basename(path.resolve(siteDir))), direction: values.direction, draft: values.draft });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
