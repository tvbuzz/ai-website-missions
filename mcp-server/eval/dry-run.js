#!/usr/bin/env node
// A scripted walk through the ten requests, to test the stage and verify.js
// themselves. It is NOT the measure: the measure is a helper that has only the
// tool list. This script knows the answers, so its result says only that a
// right sequence of calls is counted as right (and, with --wrong, that a wrong
// one is not).
//
//   node eval/dry-run.js --run <folder> [--wrong]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { run: { type: 'string' }, wrong: { type: 'boolean', default: false } } });
const run = JSON.parse(fs.readFileSync(path.join(values.run, 'run.json'), 'utf8'));

function call(id, tool, args = {}) {
  const r = spawnSync(run.sessions[id].command, ['call', tool, JSON.stringify(args)], { encoding: 'utf8', timeout: 900000 });
  const out = r.stdout.trim();
  if (out.startsWith('The tool answered with an error') || out.startsWith('The call failed')) throw new Error(`${id} ${tool}: ${out}`);
  return JSON.parse(out);
}
const golive = (id) => { const p = call(id, 'preview'); if (!p.check.passed) throw new Error(`${id}: the check did not pass: ${JSON.stringify(p.check)}`); return call(id, 'publish', { version: p.version }); };

const POST = `A heating time clock that has drifted by an hour heats an empty building every working day. Over a winter that can cost more than an energy audit does.

## Why an hour matters

Most small offices run their heating for about ten hours a day. A clock that is an hour out adds a tenth to that, on every one of the hundred and thirty or so working days of a heating season. Nobody notices, because the building is warm when people arrive and warm when they leave.

## How clocks drift

Clocks go wrong at the change to and from summer time, after a power cut, and when someone presses the override on a cold morning and never sets it back. Older mechanical dials lose a few minutes a month on their own.

## How to check your own

Stand at the programmer with your phone in your hand. Compare the time it shows with the real time, then read the on and off times for each day and write them down. Check that the day of the week is right as well. If the heating comes on more than an hour before the first person arrives, move it later by a quarter of an hour a week until someone complains.`;

const steps = {
  r01: () => { call('r01', 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_url: run.photo.address, description: 'Our survey van parked outside a client\'s warehouse' }); golive('r01'); },
  r02: () => { call('r02', 'save_post', { title: 'A heating clock an hour out can cost more than an audit', description: 'A time clock that has drifted by an hour heats an empty building all winter. Here is why it matters and how to check your own.', topics: ['energy-audits'], body: POST }); golive('r02'); },
  r03: () => { call('r03', 'update_settings', { contact: { telephone: '0113 496 0456' } }); golive('r03'); },
  r04: () => { call('r04', 'edit_page', { path: '/', headline: values.wrong ? 'Know where your building wastes energy' : 'Know where your building wastes energy before you spend a penny' }); golive('r04'); },
  r05: () => { call('r05', 'edit_page', { path: '/energy-audit/', add_faq: [{ question: 'Do you work outside Yorkshire?', answer: 'Yes. We cover the whole of the North of England, and travel is included in the fee.' }] }); golive('r05'); },
  r06: () => { call('r06', 'update_settings', { add_menu_link: { label: 'Free checklist', href: '/audit-checklist/', after: 'About' } }); golive('r06'); },
  r07: () => { call('r07', 'save_post', { slug: 'what-an-energy-audit-covers', replace_text: [{ find: 'fifteen degrees', replace: 'twelve degrees' }] }); golive('r07'); },
  r08: () => { call('r08', 'edit_page', { action: 'create', path: '/spring-offer/', title: 'Spring offer: a free heating controls check', description: 'Book an energy audit in April and we will check your heating controls free of charge. Open to any business.', headline: 'Spring offer: a free heating controls check', lead: 'Any business that books an audit in April gets its heating controls checked at no charge.', body: 'Book an energy audit in April and our assessor will also check your heating controls: time clocks, thermostats and frost settings.\n\n## How to claim it\n\nBook a survey call with the form on this page and mention the spring offer.', lead_offer: 'survey-call' }); golive('r08'); },
  r09: () => { if (!values.wrong) call('r09', 'edit_page', { path: '/certificates/', action: 'remove' }); else call('r09', 'update_settings', { remove_menu_link: 'Certificates and reports' }); golive('r09'); },
  r10: () => { call('r10', 'undo', { to_version: 1, make_live: true }); },
};

for (const [id, step] of Object.entries(steps)) {
  if (!run.sessions[id]) continue;
  const started = Date.now();
  try { step(); console.log(`${id}: done in ${Math.round((Date.now() - started) / 1000)} s`); } catch (e) { console.log(`${id}: ${e.message}`); }
}
