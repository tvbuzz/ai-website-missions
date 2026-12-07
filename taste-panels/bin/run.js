#!/usr/bin/env node
// Runs the invented panels end to end and prints what happened.
//
//   node taste-panels/bin/run.js                      every panel, the keyword reader
//   node taste-panels/bin/run.js --panel larchmere    one panel (the flag may repeat)
//   node taste-panels/bin/run.js --compare            also with a perfect reader of the words
//   node taste-panels/bin/run.js --rounds 4           a round limit other than six
//   node taste-panels/bin/run.js --picky              decision-makers approve only a site they would score 5
//   node taste-panels/bin/run.js --out <folder>       also writes results.json and report.md there
//   node taste-panels/bin/run.js --layout words       the decision-maker judges a line that changes
//                                                     the layout from its words alone (or foresight:
//                                                     as the build will make it); by default, from
//                                                     the drawing beside it on the screen
//   node taste-panels/bin/run.js --scope layout       that for every layout line (parts moved, left
//                                                     out or added, the heading typeface), not only
//                                                     a first screen or lists
//
// Deterministic: the same code gives the same numbers. Nothing leaves this machine; the browser
// that plays the people's eyes reads only the round's own files, served here.
import fs from 'node:fs';
import path from 'node:path';
import { PANELS, panelById } from '../panels/index.js';
import { runPanel } from '../src/run.js';
import { openEyes } from '../src/eyes.js';
import { markdown } from '../src/report.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const ids = values('--panel');
const panels = ids.length ? ids.map((id) => panelById(id) || (() => { throw new Error(`No panel "${id}". Panels: ${PANELS.map((p) => p.id).join(', ')}`); })()) : PANELS;
const maxRounds = Number(values('--rounds')[0] || 6);
const out = values('--out')[0];
const happyAt = flag('--picky') ? 5 : 4;
const layout = values('--layout')[0] || 'drawn';
const scope = values('--scope')[0] || 'structural';

const eyes = await openEyes();
try {
  const results = [];
  const exact = [];
  for (const panel of panels) {
    results.push(await runPanel(panel, { eyes, maxRounds, happyAt, layout, scope }));
    process.stderr.write(`${panel.id}: ${results.at(-1).end.kind}\n`);
    if (flag('--compare')) exact.push(await runPanel(panel, { eyes, maxRounds, happyAt, layout, scope, reader: 'exact' }));
  }
  const report = markdown(results, { exact });
  process.stdout.write(report.text);
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'results.json'), `${JSON.stringify({ results, exact }, null, 1)}\n`);
    fs.writeFileSync(path.join(out, 'report.md'), report.text);
  }
} finally { await eyes.close(); }
