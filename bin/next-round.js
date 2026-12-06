#!/usr/bin/env node
// A decided round, into the brief: the chosen version and the accepted changes become the
// approval's next round, or the approval itself. The next build then makes that version.
//   node bin/next-round.js <site folder> --outcome <file> [--write]
// Without --write it says what it would change, and changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applyOutcome } from '../review/next-round.js';
import { BuildError } from '../core/index.js';

const USAGE = 'Usage: node bin/next-round.js <site folder> --outcome <file> [--write]';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { outcome: { type: 'string' }, write: { type: 'boolean', default: false } } });
const siteDir = positionals[0];
if (!siteDir || !values.outcome) { console.error(USAGE); process.exit(2); }
const file = path.join(path.resolve(siteDir), 'brief.json');
try {
  const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
  const outcome = JSON.parse(fs.readFileSync(values.outcome, 'utf8'));
  const { brief: next, version } = applyOutcome(brief, outcome);
  const d = outcome.decision;
  console.log(d.kind === 'approved'
    ? `Round ${outcome.round}: version ${version} approved by ${d.by}.`
    : `Round ${outcome.round}: the next drafts are version ${version}, with ${outcome.changes.length} change${outcome.changes.length === 1 ? '' : 's'}:`);
  for (const c of d.kind === 'approved' ? [] : outcome.changes) console.log(`  - ${c.setting ? `${c.setting}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}` : 'a record'}: ${c.what}`);
  if (!values.write) { console.log('Nothing written: add --write to change brief.json.'); process.exit(0); }
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), file)}. Build version ${version}: node bin/build.js ${siteDir} --draft`);
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
