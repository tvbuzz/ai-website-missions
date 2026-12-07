// A review's test against 52b1854: an SVG whose script element carries a namespace prefix that
// the logo check drops ("x:", "i:", ...) or that sits inside <metadata> passes svgProblem, and so
// the build, which then serves the file as it was, script included. Every name is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { svgProblem } from '../core/foundation/logo.js';
import { minimal, tmp, copyOf } from './helpers.js';

const XHTML = 'http://www.w3.org/1999/xhtml';
const bad = [
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="${XHTML}" width="64" height="64"><rect width="64" height="64"/><x:script>steal()</x:script></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:i="http://www.w3.org/2000/svg" width="64" height="64"><i:script>steal()</i:script></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><metadata><h:script xmlns:h="${XHTML}">steal()</h:script></metadata></svg>`,
];

test('the logo check refuses a script element under any namespace prefix', () => {
  for (const svg of bad) assert.notEqual(svgProblem(svg), null, svg);
});

test('the build refuses an SVG asset whose script hides behind a prefix', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.writeFileSync(path.join(d, 'assets/icon.svg'), bad[0]));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('svg-prefixed'), quiet: true }), /can't be served/);
});
