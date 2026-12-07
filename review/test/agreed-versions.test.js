// A brief whose people agreed on the look: the first screen, the page colour, the heading type,
// the kind of picture and the voice are locked, and only the grid and the density are left free.
// No two directions can differ on four of the seven main settings, so the merge makes two that
// share everything agreed and are put together differently instead (the token table's rule for
// an agreed brief, primary_dials.when_agreed). The round shows both; the decision-maker chooses
// the second, and the brief takes the outcome and still holds to its format. The company is the
// sample's, made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { validate, tokenTable } from '../../core/foundation/load.js';
import { directionsDistinct, agreedTooMuch, structureApart } from '../../core/theme/resolve.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, tmp } from './helpers.js';

const LOCKED = ['/taste/layout/hero', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/imagery/kind', '/taste/tone/assertiveness'];
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);

// The sample's brief, as one its people agreed on: the figures first, everyone's choice.
function agreed(brief) {
  const b = briefAsOf(brief, 1);
  b.conflicts = [];
  for (const p of [...LOCKED, '/taste/layout/grid', '/taste/density']) {
    const n = leafAt(b.taste, p);
    delete n.conflict;
    n.locked = LOCKED.includes(p);
    n.state = 'agreed';
  }
  const [d1, d2] = brief.directions;
  const order = d1.section_order;
  // Every direction carries what was agreed, as the merge writes it.
  const kept = Object.fromEntries(LOCKED.map((p) => [p, leafAt(b.taste, p).value]));
  // The second keeps every locked setting; it sets its lists in ruled columns, centres its words
  // (so its figures stand in a band under them), and shows the proof after what it offers.
  const swapped = [...order];
  [swapped[1], swapped[3]] = [swapped[3], swapped[1]];
  b.directions = [
    { ...d1, name: 'Measured, with a panel of figures', carries: undefined, settings: { ...kept, '/taste/layout/grid': 'cards' } },
    { ...d2, id: 'd2', name: 'Measured, with a band of figures', organising_idea: 'The figures first, in a band under centred words, and what it offers before the proof.', carries: undefined, settings: { ...kept, '/taste/layout/grid': 'ruled_columns', '/taste/layout/align': 'centre' }, section_order: swapped },
  ].map((d) => JSON.parse(JSON.stringify(d)));
  return b;
}

test('a brief its people agreed on shows two versions on one first screen, and takes a choice of the second', async () => {
  const table = tokenTable();
  const site = siteCopy(sample, agreed);
  // The sample's words for a third direction go with it: this brief has two.
  for (const f of ['content/home.md', 'content/pages/energy-audit.md']) {
    const file = path.join(site, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^ {2}d3:\n(?:(?: {4}.*)?\n)*/m, ''));
  }
  const brief = readBrief(site);
  assert.deepEqual(validate('brief.schema.json', brief), []);
  // The dials rule cannot hold: the two share the first screen and five more of the seven.
  assert.equal(agreedTooMuch(brief, table), true);
  assert.equal(brief.directions[0].settings['/taste/layout/hero'], brief.directions[1].settings['/taste/layout/hero']);
  // The core's check takes them, as put together differently: the first screen wholly, the
  // header (centred words carry the name over the menu), the offers, the case studies, the
  // articles and the order of the home page.
  assert.deepEqual(directionsDistinct(brief, table), []);
  const apart = structureApart(brief, table, ...brief.directions);
  assert.deepEqual(apart.on, ['first_screen', 'header', 'offers', 'case_studies', 'insights', 'section_order']);
  assert.equal(apart.distance, 7);

  const out = tmp('agreed');
  const r1 = await buildReview({ siteDir: site, outDir: out, browser: false, quiet: true, previews: false });
  assert.deepEqual(r1.definition.versions.map((v) => [v.id, v.choosable]), [['d1', true], ['d2', true]]);
  // Both versions keep every locked setting, and their home pages are put together differently.
  for (const p of LOCKED) assert.deepEqual(r1.definition.versions[1].settings[p], r1.definition.versions[0].settings[p], p);
  const home = (v) => fs.readFileSync(path.join(out, 'public', 'v', v, 'index.html'), 'utf8');
  assert.match(home('d1'), /class="hero hero--[a-z-]+ fs-panel/);
  assert.match(home('d2'), /class="hero hero--[a-z-]+ fs-band/);
  const sections = (v) => [...home(v).matchAll(/data-section="([a-z_]+)"/g)].map((m) => m[1]);
  assert.notDeepEqual(sections('d2'), sections('d1'));
  assert.deepEqual([...sections('d2')].sort(), [...sections('d1')].sort(), 'the same sections, in another order');

  // The decision-maker chooses the second, with one change, and the round sends its outcome.
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const people = r1.definition.people.map((p) => [p, s.as(opened.links[p.id])]);
  const [, md] = people.find(([p]) => p.decider);
  await md.put('mark', { version: 'd2', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter.' });
  for (const [, p] of people) { await scoreAll(p, [['d1', 3], ['d2', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await md.put('base', { version: 'd2' })).status, 200);
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'next_round');
  assert.equal(outcome.decision.version, 'd2');

  // The brief takes it: the second direction chosen, its first round written, the format kept.
  const { brief: next, version } = applyOutcome(brief, outcome);
  assert.equal(version, 'd2-r1');
  assert.equal(next.approval.chosen_direction, 'd2');
  assert.equal(next.status, 'directions_shown');
  assert.deepEqual(validate('brief.schema.json', next), []);
  assert.deepEqual(directionsDistinct(next, table), []);
});
