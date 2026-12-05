#!/usr/bin/env node
// Read a finished folder for facts that nobody has confirmed.
//   node bin/read-again.js <site folder> <built folder>
// The build stops on such a fact, and the check reads what it serves. Neither sees a folder
// that was changed by hand after its build. This reads one as it stands, by the build's own
// rule (core/foundation/unconfirmed.js), and changes nothing. A fact that carries a draft's
// mark passes; one the brief says may not be shown never does. Exit 1 on a find.
import fs from 'node:fs';
import path from 'node:path';
import { loadSite } from '../core/foundation/load.js';
import { waitingFacts, readAgain, sayFinds, NOT_READ } from '../core/foundation/unconfirmed.js';
import { BuildError } from '../core/index.js';

const USAGE = 'Usage: node bin/read-again.js <site folder> <built folder>';
const [siteDir, given] = process.argv.slice(2);
if (!siteDir || !given || siteDir.startsWith('--')) { console.error(USAGE); process.exit(2); }

// Files of words: a page, a feed, a list, a picture drawn in SVG. Styles and scripts are the
// core's own, and a picture made of pixels holds no text a program could read.
const WORDS = /\.(html?|xml|json|txt|md|svg|webmanifest)$/i;
try {
  const { brief, settings } = loadSite(siteDir, { allowDraft: true });
  const waiting = waitingFacts(brief, settings);
  if (waiting.problems.length) throw new BuildError(waiting.problems);
  // A build's folder holds the site under "public", beside the build's own record.
  const top = path.resolve(given);
  if (!fs.existsSync(top) || !fs.statSync(top).isDirectory()) throw new BuildError(`${given} is not a folder`);
  const root = fs.existsSync(path.join(top, 'public')) && fs.existsSync(path.join(top, 'build.json')) ? path.join(top, 'public') : top;
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && WORDS.test(e.name)) files[path.relative(root, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(root);
  const finds = readAgain(files, waiting.facts);
  const read = Object.keys(files).filter((f) => !(f in NOT_READ)).length;
  if (finds.length) {
    console.error(`${path.relative(process.cwd(), root) || root}: ${read} files read for ${waiting.facts.length} waiting fact${waiting.facts.length === 1 ? '' : 's'}.`);
    for (const line of sayFinds(finds)) console.error(`- ${line}`);
    process.exit(1);
  }
  console.log(`${path.relative(process.cwd(), root) || root}: ${read} files read for ${waiting.facts.length} waiting fact${waiting.facts.length === 1 ? '' : 's'}. None of them states one without its mark.`);
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exit(1);
}
