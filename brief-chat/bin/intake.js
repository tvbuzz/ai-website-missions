#!/usr/bin/env node
// For the team: set up an intake, and take its briefs out for the generator.
//
//   node bin/intake.js new --label "<company or project>" --decider "<the decision-maker's job>" [--data <folder>] [--test-data]
//       Prints the decision-maker's code. Give it to them yourself; this sends nothing.
//   node bin/intake.js export <intake id> --out <folder> [--data <folder>]
//       Writes brief.json (the merged brief, once everyone has answered) and each person's own
//       brief beside it as <brief id>.json, which the merge check reads.
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createIntake, exportBriefs } from '../src/intake.js';
import { today } from '../src/days.js';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (name, fallback) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : fallback; };
const store = openStore(path.resolve(arg('--data', '.brief-chat-data')));

if (cmd === 'new') {
  const out = createIntake(store, { label: arg('--label'), deciderRole: arg('--decider'), today: today(), testData: rest.includes('--test-data') });
  console.log(`intake ${out.intake}\ndecision-maker's code: ${out.code}`);
} else if (cmd === 'export') {
  const id = rest[0];
  const out = path.resolve(arg('--out', '.'));
  const { merged, own, notes } = exportBriefs(store, id, today());
  fs.mkdirSync(out, { recursive: true });
  for (const b of own) fs.writeFileSync(path.join(out, `${b.brief_id}.json`), `${JSON.stringify(b, null, 2)}\n`);
  if (merged) fs.writeFileSync(path.join(out, 'brief.json'), `${JSON.stringify(merged, null, 2)}\n`);
  console.log(merged ? `brief.json: ${merged.status}, ${merged.conflicts.length} cards, ${merged.directions?.length || 0} directions` : 'Not merged yet: not everyone has answered.');
  for (const n of notes) console.log(`note: ${n}`);
} else {
  console.log('Usage: node bin/intake.js new --label <label> --decider <job> | export <intake id> --out <folder>');
  process.exitCode = 1;
}
