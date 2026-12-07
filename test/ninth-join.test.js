// The ninth join: three pieces built apart on the eighth join's 0.14.0, and a mend of the eighth
// join's SVG check, on one branch. Review rounds that change how a version is put together
// numbered the core 0.15.0; the agreed-versions line's second part kept 0.14.0; the mend came at
// the join. The join keeps one 0.15.0 with each line's entry under its own heading. The taste
// panels touch no file of the core. These tests hold the join where the pieces meet: the
// changelog, and a brief with one version (the agreed-versions line's only_one) whose round asks
// for a part on its home page (the review-structure line). Every business and person is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, tmp } from './helpers.js';
import { buildSite } from '../core/index.js';
import { validate } from '../core/foundation/load.js';
import { FIRST_SCREENS, LOOK_OF_SCREEN, structureOf, arrange, looksOf } from '../core/theme/structure.js';
import { buildReview, briefAsOf } from '../review/build.js';
import { applyOutcome } from '../review/next-round.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, writeBrief } from '../review/test/helpers.js';

const text = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);

test('0.15.0 is one version holding the mend, the review-structure line and the agreed-versions line\'s second part', () => {
  const log = text('core', 'CHANGELOG.md');
  const entry = (v) => log.split(/^## /m).find((s) => s.startsWith(`${v}\n`));
  const e = entry('0.15.0');
  assert.ok(e, 'a 0.15.0 entry');
  // The core has moved on since (0.15.1, the tenth join, and later); the ninth join's entry stands, just under the newer ones.
  const order = log.split(/^## /m).slice(1).map((x) => x.split('\n')[0]);
  assert.equal(order[order.indexOf('0.15.0') + 1], '0.14.0', 'the entry after the eighth join\'s');
  assert.equal(JSON.parse(text('core', 'package.json')).version, order[0], 'the package carries the newest entry\'s version');
  const linesOf = (x) => [...x.matchAll(/^### .*\(the (.+) line(?:, continued|, mended)?\)$/gm)].map((m) => m[1]);
  assert.deepEqual(linesOf(e), ['logo', 'review-structure', 'agreed-versions']);
  assert.match(e.split(/^### /m)[0], /ninth round/);
  assert.match(e.split(/^### /m)[0], /taste panels/);
  // Nothing in it still waits for a join to number it, and the eighth join's 0.14.0 keeps its two lines.
  assert.doesNotMatch(e, /renumber|On its own branch;/);
  assert.deepEqual(linesOf(entry('0.14.0')), ['agreed-versions', 'logo']);
  assert.doesNotMatch(entry('0.14.0'), /only_one|agreed-versions line, (second part|continued)/, 'the second part moved to the version that carries it');
});

// The sample's brief, as one its people agreed on in every setting that shapes a page, so that
// the merge made one direction and said why (as the agreed-versions line's own review test makes it).
const LOCKED = ['/taste/layout/hero', '/taste/layout/grid', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/density', '/taste/imagery/kind', '/taste/tone/assertiveness', '/taste/layout/align', '/taste/layout/nav'];
const WHY = 'Everyone who gave their view agreed on how the pages look and are put together. A second version would only repeat this one, so there is one: approve it, or mark what to change.';
function agreedOnAll(brief) {
  const b = briefAsOf(brief, 1);
  b.conflicts = [];
  for (const p of b.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
  for (const p of LOCKED) {
    const n = leafAt(b.taste, p);
    delete n.conflict;
    n.locked = true;
    n.state = 'agreed';
  }
  const [d1] = brief.directions;
  const kept = Object.fromEntries(LOCKED.map((p) => [p, leafAt(b.taste, p).value]));
  // Its home page leaves the questions out, which its content holds: a part a round may add.
  const order = d1.section_order.filter((t) => t !== 'faq');
  b.directions = [JSON.parse(JSON.stringify({ ...d1, carries: undefined, settings: kept, section_order: order, only_one: { why: WHY } }))];
  return b;
}

test('a brief with one version takes a round that adds a part to its home page, and builds the part', async () => {
  const site = siteCopy(sample, agreedOnAll);
  for (const f of ['content/home.md', 'content/pages/energy-audit.md']) {
    const file = path.join(site, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^(?:#.*\n)?directions:\n(?:(?: {2,}.*)?\n)*/m, ''));
  }
  const r1 = await buildReview({ siteDir: site, outDir: tmp('ninth-one-version'), browser: false, quiet: true, previews: false });
  const [v1] = r1.definition.versions;
  assert.deepEqual([r1.definition.versions.length, v1.id, v1.only_one], [1, 'd1', WHY], 'one version, and why');
  assert.ok(v1.addable.length > 0, 'the one version has parts it can add to its home page');
  const part = 'faq';
  assert.ok(v1.addable.includes(part), v1.addable.join());
  assert.ok(!v1.section_order.includes(part));

  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const people = r1.definition.people.map((p) => [p, s.as(opened.links[p.id])]);
  const [, md] = people.find(([p]) => p.decider);
  const asked = await md.put('mark', { version: 'd1', page: '/', part, verdict: 'change', aspect: 'layout', way: 'add_high' });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  for (const [, p] of people) { await scoreAll(p, [['d1', 3]]); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await md.put('base', { version: 'd1' })).status, 200);
  const lines = (await md.state()).data.decide.lines;
  assert.ok(lines.some((l) => l.key === `order:add:${part}`), `a line adds ${part}`);
  for (const l of lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'next_round');

  // The format takes the next round of a one-version brief (its one direction says why), with the part added.
  const { brief, version } = applyOutcome(readBrief(site), outcome);
  assert.equal(version, 'd1-r1');
  assert.deepEqual(validate('brief.schema.json', brief), []);
  writeBrief(site, brief);
  const built = await buildSite({ siteDir: site, outDir: tmp('ninth-one-version-built'), direction: 'd1-r1', draft: true, quiet: true });
  assert.ok(built.manifest.theme.section_order.includes(part), `${part} is on the home page: ${built.manifest.theme.section_order.join(', ')}`);
});

// Where the agreed-versions line's centred first screens meet the review-structure line's looks:
// every first screen the core draws has a look, so a centred version is read as its look, and a
// round that asks a centred version for a look gets that look's centred first screens first.
test('every first screen has a look, the centred ones too, and an asked look keeps a version\'s centred words', () => {
  for (const [look, screens] of Object.entries(FIRST_SCREENS)) for (const v of screens) assert.equal(LOOK_OF_SCREEN[v], v === 'statement-drawing' ? 'split_media' : look, v);
  const centred = { '/taste/layout/align': 'centre', '/taste/layout/grid': 'cards', '/taste/density': 'balanced' };
  const proof = structureOf({ ...centred, '/taste/layout/hero': 'proof_led' });
  assert.deepEqual(proof.firstScreen, ['quote-wide', 'names-wide']);
  assert.equal(looksOf({ first_screen: 'quote-wide', offers: 'cards' }).first_screen, 'proof_led');
  assert.equal(looksOf({ first_screen: 'row', offers: 'cards' }).first_screen, 'editorial_lead');
  // A centred statement asked for proof first opens with a customer's words wide under the words.
  const statement = structureOf({ ...centred, '/taste/layout/hero': 'statement' });
  assert.deepEqual(arrange(statement, { first_screen: 'proof_led' }, { ...centred, '/taste/layout/hero': 'statement' }).firstScreen.slice(0, 2), ['quote-wide', 'names-wide']);
  const journal = arrange(statement, { first_screen: 'editorial_lead' }, { ...centred, '/taste/layout/hero': 'statement' });
  assert.equal(journal.firstScreen[0], 'row');
});
