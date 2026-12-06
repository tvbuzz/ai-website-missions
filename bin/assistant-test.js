#!/usr/bin/env node
// The assistant test: does a real assistant, reading only one site, answer a buyer's questions
// about the business right?
//
//   node bin/assistant-test.js <target> --questions <file> [--runs N] [--label name] [--out folder]
//                              [--strip] [--budget USD] [--model name] [--judge-model name]
//                              [--no-judge] [--readers N] [--timeout-min N]
//   node bin/assistant-test.js --compare <out folder> <out folder> ...
//   node bin/assistant-test.js --regrade <out folder> --questions <file> [--judge-model name] [--readers N]
//
// A target is a site folder (built here first), a built site (a folder with public/), a folder
// of static files, or the https address of a live site. A site served here is reached by the
// assistant at its own address (the question file's "site"); a live one through this machine's
// usual route. Either way the assistant can reach no other host. See check/assistant/README.md.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadQuestions, compareMarkdown } from '../check/assistant/grade.js';
import { runTest, regradeTest } from '../check/assistant/run.js';

const USAGE = 'Usage: node bin/assistant-test.js <site folder | built folder | static folder | https address> --questions <file> [--runs N] [--label name] [--out folder] [--strip] [--budget USD] [--model name] [--judge-model name] [--no-judge] [--readers N] [--timeout-min N]\n       node bin/assistant-test.js --compare <out folder>...\n       node bin/assistant-test.js --regrade <out folder> --questions <file> [--judge-model name] [--readers N]';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    questions: { type: 'string' }, runs: { type: 'string', default: '3' }, label: { type: 'string' }, out: { type: 'string' },
    strip: { type: 'boolean', default: false }, budget: { type: 'string', default: '3' }, model: { type: 'string' }, 'judge-model': { type: 'string' },
    'no-judge': { type: 'boolean', default: false }, readers: { type: 'string', default: '3' }, 'timeout-min': { type: 'string', default: '20' }, compare: { type: 'boolean', default: false }, regrade: { type: 'string' }, help: { type: 'boolean', default: false },
  },
});

if (values.help) { console.log(USAGE); process.exit(0); }

if (values.compare) {
  if (positionals.length < 1) { console.error(USAGE); process.exit(2); }
  const summaries = positionals.map((d) => JSON.parse(fs.readFileSync(path.join(d, 'summary.json'), 'utf8')));
  console.log(compareMarkdown(summaries));
  process.exit(0);
}

const readers = Number(values.readers);
if (!Number.isInteger(readers) || readers < 1 || readers > 5) { console.error('--readers must be a whole number from 1 to 5.'); process.exit(2); }

if (values.regrade) {
  if (!values.questions) { console.error(USAGE); process.exit(2); }
  let regradeSet;
  try { regradeSet = loadQuestions(values.questions); } catch (e) { console.error(e.message); process.exit(2); }
  const outDir = path.resolve(values.regrade);
  await regradeTest({ set: regradeSet, outDir, judgeModel: values['judge-model'] || null, readers, timeoutMs: Number(values['timeout-min']) * 60 * 1000, log: (line) => console.error(line) });
  console.log(fs.readFileSync(path.join(outDir, 'report.md'), 'utf8'));
  process.exit(0);
}

if (positionals.length !== 1 || !values.questions) { console.error(USAGE); process.exit(2); }
const target = positionals[0];
let set;
try { set = loadQuestions(values.questions); } catch (e) { console.error(e.message); process.exit(2); }
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 10) { console.error('--runs must be a whole number from 1 to 10.'); process.exit(2); }
const label = values.label || (/^https:/.test(target) ? new URL(target).hostname : path.basename(path.resolve(target))) + (values.strip ? '-stripped' : '');
const outDir = path.resolve(values.out || path.join('dist', 'assistant-test', label));

const summary = await runTest({
  set, target, label, runs, outDir, strip: values.strip,
  budget: Number(values.budget) || null, model: values.model || null, judgeModel: values['judge-model'] || null,
  judge: !values['no-judge'], readers, timeoutMs: Number(values['timeout-min']) * 60 * 1000,
  log: (line) => console.error(line),
});
console.log(fs.readFileSync(path.join(outDir, 'report.md'), 'utf8'));
console.log(`\nEverything the runs saw and said: ${outDir}`);
const failed = summary.runsDetail.filter((r) => r.error);
if (failed.length) { console.error(`${failed.length} run(s) gave no usable answers: ${failed.map((r) => `run ${r.run}: ${r.error}`).join('; ')}`); process.exit(1); }
