#!/usr/bin/env node
// For the team: set up an intake, and take its briefs out for the generator.
//
//   node bin/intake.js new --label "<company or project>" --decider "<the decision-maker's job>" [--data <folder>] [--test-data]
//       Prints the decision-maker's code. Give it to them yourself; this sends nothing.
//   node bin/intake.js export <intake id> --out <folder> [--data <folder>]
//       Writes brief.json (the merged brief, once everyone has answered) and each person's own
//       brief beside it as <brief id>.json, which the merge check reads, and the logo the site
//       will wear, if anyone sent one, as logo.<ending>.
//   node bin/intake.js paste <intake id> --file <brief.txt> (--person <s1..> | --as "<their job>") [--reading <reading.json>] [--data <folder>]
//       Hands in a brief that came pasted (by email, or from a document): read by the server's
//       reader (BRIEF_READER_KEY and BRIEF_READER_MODEL), or from --reading, a reading made
//       elsewhere in paste_my_brief's shape. Every value is checked against the text. Prints what
//       was read, what was not used and why, and the questions still to ask. --as adds the person
//       and prints their code, which signs their own assistant in to answer those questions.
//   node bin/intake.js hand-in <intake id> --person <s1..> [--data <folder>]
//       Hands a pasted brief in as it stands: the questions it left open count as skipped, and
//       the brief says so. Nothing is filled in.
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createIntake, exportBriefs, pasteStep, addPastedPerson, interviewStep } from '../src/intake.js';
import { modelReader } from '../src/reader.js';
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
  const { merged, own, notes, sitesBothWays, logo } = exportBriefs(store, id, today());
  fs.mkdirSync(out, { recursive: true });
  for (const b of own) fs.writeFileSync(path.join(out, `${b.brief_id}.json`), `${JSON.stringify(b, null, 2)}\n`);
  if (merged) fs.writeFileSync(path.join(out, 'brief.json'), `${JSON.stringify(merged, null, 2)}\n`);
  // The logo the site will wear, as the client sent it (checked when it came): logo.<ending>.
  if (logo) { fs.copyFileSync(logo.path, path.join(out, `logo.${logo.ext}`)); console.log(`logo.${logo.ext}: ${logo.width} by ${logo.height}, from the ${logo.from}`); }
  console.log(merged ? `brief.json: ${merged.status}, ${merged.conflicts.length} cards, ${merged.directions?.length || 0} directions` : 'Not merged yet: not everyone has answered.');
  for (const n of notes) console.log(`note: ${n}`);
  for (const x of sitesBothWays) console.log(`liked by the ${x.liked_by}, turned down by the ${x.turned_down_by}: ${x.site}`);
} else if (cmd === 'paste') {
  const id = rest[0];
  const file = arg('--file');
  if (!id || !file || (!arg('--person') && !arg('--as'))) { console.log('Usage: node bin/intake.js paste <intake id> --file <brief.txt> (--person <s1..> | --as "<their job>") [--reading <reading.json>]'); process.exit(1); }
  const text = fs.readFileSync(path.resolve(file), 'utf8');
  const given = arg('--reading') ? JSON.parse(fs.readFileSync(path.resolve(arg('--reading')), 'utf8')) : null;
  const reader = given ? null : modelReader();
  if (!given && !reader) { console.log('No reader: set BRIEF_READER_KEY and BRIEF_READER_MODEL, or pass --reading <reading.json>. Nothing was stored.'); process.exit(1); }
  let who = arg('--person');
  if (!who) { const added = await addPastedPerson(store, id, { role: arg('--as') }, today()); who = added.person; console.log(`added ${who}; their code: ${added.code}\nGive it to them yourself: it signs their own assistant in to answer what their brief left open.`); }
  try {
    const out = await pasteStep(store, { intake: id, person: who }, today(), { text, ...(given ? { answers: given.answers, key_messages: given.key_messages, set_aside: given.set_aside } : {}) }, reader);
    console.log(JSON.stringify(out, null, 2));
  } catch (e) { console.log(e.message); process.exitCode = 1; }
} else if (cmd === 'hand-in') {
  const id = rest[0];
  try {
    const out = await interviewStep(store, { intake: id, person: arg('--person') }, today(), 'hand_in');
    console.log(JSON.stringify(out, null, 2));
  } catch (e) { console.log(e.message); process.exitCode = 1; }
} else {
  console.log('Usage: node bin/intake.js new --label <label> --decider <job> | export <intake id> --out <folder> | paste <intake id> --file <text> (--person <id> | --as <job>) | hand-in <intake id> --person <id>');
  process.exitCode = 1;
}
