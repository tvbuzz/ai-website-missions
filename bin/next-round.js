#!/usr/bin/env node
// A decided round, into the brief: the chosen version and the accepted changes become the
// approval's next round, or the approval itself. The next build then makes that version.
// The decision-maker's answers to the facts that waited go into the brief's proof, and those
// about the site's own settings (a person, a fact of its own) into site.json. What they gave for
// the schema data (the company's pages elsewhere, a case study's day or author, who writes the
// articles) goes into the brief too, and what they said the company does not have, into its approval.
//   node bin/next-round.js <site folder> --outcome <file> [--write]
// Without --write it says what it would change, and changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applyOutcome, applySettingsFacts, cannotBuildLeft, schemaFactsLeft } from '../review/next-round.js';
import { BuildError } from '../core/index.js';

const USAGE = 'Usage: node bin/next-round.js <site folder> --outcome <file> [--write]';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { outcome: { type: 'string' }, write: { type: 'boolean', default: false } } });
const siteDir = positionals[0];
if (!siteDir || !values.outcome) { console.error(USAGE); process.exit(2); }
const file = path.join(path.resolve(siteDir), 'brief.json');
const settingsFile = path.join(path.resolve(siteDir), 'site.json');
try {
  const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
  const outcome = JSON.parse(fs.readFileSync(values.outcome, 'utf8'));
  const { brief: next, version } = applyOutcome(brief, outcome);
  const d = outcome.decision;
  console.log(d.kind === 'approved'
    ? `Round ${outcome.round}: version ${version} approved by ${d.by}.`
    : `Round ${outcome.round}: the next drafts are version ${version}, with ${outcome.changes.length} change${outcome.changes.length === 1 ? '' : 's'}:`);
  for (const c of d.kind === 'approved' ? [] : outcome.changes) console.log(`  - ${c.setting ? `${c.setting}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}` : 'a record'}: ${c.what}`);
  const facts = outcome.facts ?? [];
  if (facts.length) console.log(`The facts that waited, as ${d.by} answered them:`);
  for (const f of facts) console.log(`  - ${f.id}: ${f.answer === 'correct' ? `corrected to ${JSON.stringify(f.words)}` : f.answer === 'confirm' ? 'confirmed' : 'dropped'} (it said ${JSON.stringify(f.was)})`);
  const given = outcome.schema_facts ?? [];
  if (given.length) console.log(`The facts for the schema data, as ${d.by} answered them:`);
  for (const f of given) console.log(`  - ${f.id}: ${f.answer === 'none' ? 'none: the site goes without it' : `given ${JSON.stringify(f.given)}`} (worth about ${f.cost} points of the schema score)`);
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const own = applySettingsFacts(settings, outcome);
  for (const l of [...own.left, ...schemaFactsLeft(brief, outcome), ...cannotBuildLeft(outcome)]) console.log(`  Left for the team: ${l}.`);
  const settingsChange = JSON.stringify(own.settings) !== JSON.stringify(settings);
  if (!values.write) { console.log(`Nothing written: add --write to change brief.json${settingsChange ? ' and site.json' : ''}.`); process.exit(0); }
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  if (settingsChange) { fs.writeFileSync(settingsFile, `${JSON.stringify(own.settings, null, 2)}\n`); console.log(`Wrote ${path.relative(process.cwd(), settingsFile)}.`); }
  console.log(`Wrote ${path.relative(process.cwd(), file)}. Build version ${version}: node bin/build.js ${siteDir} --draft`);
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
