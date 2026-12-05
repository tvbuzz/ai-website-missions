#!/usr/bin/env node
// The brief's format is written once: core/schema/brief.schema.json (what a brief may
// hold), taste-tokens.json (what each look setting means) and marks.json (the marks a
// rule's test may look for). The intake keeps a copy of the same three files beside its
// receiving check. core/schema/format.lock.json holds the digest of each; the tests fail
// when a file here no longer matches it, and the intake's check fails when its copy does not.
//
//   node bin/format-lock.js                    are the files here the ones the lock names?
//   node bin/format-lock.js --write            a file changed on purpose: write its new digest
//   node bin/format-lock.js --compare <folder> is that folder's copy the same, byte for byte?
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const schemaDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'schema');
export const LOCK = 'format.lock.json';
export const FILES = ['brief.schema.json', 'taste-tokens.json', 'marks.json'];
export const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const readLock = (dir = schemaDir) => JSON.parse(fs.readFileSync(path.join(dir, LOCK), 'utf8'));

// What differs between the lock and the files in a folder; nothing when they agree.
export function drift(dir = schemaDir, lock = readLock()) {
  const out = [];
  for (const name of FILES) {
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) { out.push(`${name} is missing from ${dir}`); continue; }
    if (digest(f) !== lock.files[name]?.sha256) out.push(`${name} in ${dir} is not the file the lock names`);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--write') {
    const lock = {
      about: 'The digest (SHA-256) of each file that states the brief\'s format. The generator\'s tests and the intake\'s receiving check both read this file: a format file that no longer matches it, in either place, fails by name. Written by: node bin/format-lock.js --write',
      files: Object.fromEntries(FILES.map((name) => [name, { sha256: digest(path.join(schemaDir, name)) }])),
    };
    fs.writeFileSync(path.join(schemaDir, LOCK), `${JSON.stringify(lock, null, 2)}\n`);
    console.log(`Wrote ${path.join('core', 'schema', LOCK)}. Copy the ${FILES.length} files and the lock to the intake's folder, so that both places hold the same format.`);
  } else {
    const dir = args[0] === '--compare' ? args[1] : schemaDir;
    if (!dir) { console.error('Usage: node bin/format-lock.js [--write | --compare <folder>]'); process.exit(2); }
    const problems = drift(dir);
    if (args[0] === '--compare' && !problems.length && fs.existsSync(path.join(dir, LOCK)) && digest(path.join(dir, LOCK)) !== digest(path.join(schemaDir, LOCK))) problems.push(`${LOCK} in ${dir} is not this repository's`);
    for (const p of problems) console.error(p);
    console.log(problems.length ? `The format has drifted: ${problems.length} file${problems.length === 1 ? '' : 's'}.` : `The format files in ${dir} are the ones the lock names.`);
    process.exit(problems.length ? 1 : 0);
  }
}
