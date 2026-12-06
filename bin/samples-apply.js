#!/usr/bin/env node
// A closed round of sample first screens, into the brief: which directions are built, and what
// changed in them. The next build reads it from there.
//   node bin/samples-apply.js <site folder> --record <file> [--write]
// The record is what the sample store gives for a closed round (GET /v1/samples/outcome, with
// the round's manage token). Without --write it says what it would change, and changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applySampleRound } from '../samples/apply.js';
import { BuildError } from '../core/index.js';
import { tokenTable } from '../core/foundation/load.js';

const USAGE = 'Usage: node bin/samples-apply.js <site folder> --record <file> [--write]';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { record: { type: 'string' }, write: { type: 'boolean', default: false } } });
const siteDir = positionals[0];
if (!siteDir || !values.record) { console.error(USAGE); process.exit(2); }
const file = path.join(path.resolve(siteDir), 'brief.json');
try {
  const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
  const record = JSON.parse(fs.readFileSync(values.record, 'utf8'));
  const { brief: next, outcome } = applySampleRound(brief, record, tokenTable());
  const label = (id) => next.sample_round.shown.find((s) => s.id === id)?.label ?? id;
  if (outcome.none_liked) console.log('Nobody liked any sample: nothing is set aside and nothing changes. The brief\'s reading of taste needs another look before the directions are built.');
  console.log(`Directions built: ${outcome.built.join(', ')}.`);
  for (const s of outcome.set_aside) console.log(`  set aside ${s.direction}: ${s.why}`);
  for (const c of outcome.changes) console.log(`  ${c.direction}: ${c.setting} ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)} (${label(c.sample)}, liked by ${c.by.join(', ')})`);
  for (const h of outcome.held) console.log(`  held, ${h.direction}: ${h.why}`);
  for (const d of outcome.disagreements) console.log(`  people disagree on ${label(d.sample)}: liked by ${d.liked_by.join(', ')}, disliked by ${d.disliked_by.join(', ')}`);
  if (!values.write) { console.log('Nothing written: add --write to change brief.json.'); process.exit(0); }
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), file)}. The first look builds ${outcome.built.join(', ')}: node bin/review.js ${siteDir}`);
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
