// Two versions when a brief's people agree. Where they agreed on the first screen, or left fewer
// than four of the seven main settings free, no two directions can differ on four of them; the
// token table's rule for an agreed brief (primary_dials.when_agreed) lets two directions share
// what was agreed and asks them to be put together differently instead. The firm is the
// sample's, made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { directionsDistinct, agreedTooMuch, arrangementsOf, structureApart } from '../core/index.js';
import { tokenTable } from '../core/foundation/load.js';
import { structureOf } from '../core/theme/structure.js';
import { sample } from './helpers.js';

const table = tokenTable();
const brief = () => JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8'));
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);
const LOCKED = ['/taste/layout/hero', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/imagery/kind', '/taste/tone/assertiveness'];

// The sample's brief with LOCKED agreed by everyone, and two directions on its first screen.
function agreed(hero, second, order) {
  const b = brief();
  for (const p of LOCKED) leafAt(b.taste, p).locked = true;
  leafAt(b.taste, '/taste/layout/hero').value = hero;
  const kept = Object.fromEntries(LOCKED.map((p) => [p, leafAt(b.taste, p).value]));
  const [d1, d2] = b.directions;
  b.directions = [
    { ...d1, settings: { ...kept, '/taste/layout/grid': 'cards' } },
    { ...d2, settings: { ...kept, ...second }, ...(order ? { section_order: order } : { section_order: d1.section_order }) },
  ];
  return b;
}

test('the rule for an agreed brief is in the token table: three arrangements apart, the first screen counting twice', () => {
  const rule = table.primary_dials.when_agreed;
  assert.equal(rule.min_different, 3);
  assert.deepEqual(rule.arrangements, ['first_screen', 'header', 'offers', 'case_studies', 'method', 'insights', 'inside_pages', 'section_order']);
  assert.deepEqual(rule.counts_twice, ['first_screen']);
  assert.match(rule.about, /No direction changes a locked setting/);
  // The sample's people disagree on the look: the dials rule holds there, as before.
  assert.equal(agreedTooMuch(brief(), table), false);
  // A locked first screen, or fewer than four of the seven free, is an agreed brief.
  assert.equal(agreedTooMuch(agreed('data_led', {}), table), true);
  const three = brief();
  for (const p of ['/taste/colour/scheme', '/taste/type/heading_class', '/taste/imagery/kind', '/taste/tone/assertiveness']) leafAt(three.taste, p).locked = true;
  assert.equal(agreedTooMuch(three, table), true);
});

test('two directions of an agreed brief share its first screen and are taken when put together differently', () => {
  const b = agreed('data_led', { '/taste/layout/grid': 'ruled_columns', '/taste/layout/align': 'centre' });
  const [d1, d2] = b.directions;
  // A panel of figures beside the words, and a band of them under centred words: wholly different.
  assert.deepEqual([arrangementsOf(b, table, d1).first_screen, arrangementsOf(b, table, d2).first_screen], [['panel'], ['band']]);
  const apart = structureApart(b, table, d1, d2);
  assert.deepEqual(apart.on, ['first_screen', 'offers', 'case_studies', 'insights']);
  assert.equal(apart.distance, 5);
  assert.deepEqual(directionsDistinct(b, table), []);
});

test('two directions of an agreed brief put together alike are refused, in words that say by how much', () => {
  // Only the grid moves, and the home page shows no list it sets out: one of the three needed.
  const b = agreed('split_media', { '/taste/layout/grid': 'ruled_columns' });
  b.content.home_sections = b.content.home_sections.filter((s) => ['hero', 'proof_bar', 'cta_band', 'contact_form'].includes(s.type));
  for (const d of b.directions) d.section_order = ['hero', 'proof_bar', 'cta_band', 'contact_form'];
  assert.deepEqual(structureApart(b, table, ...b.directions), { on: [], distance: 0 });
  assert.match(directionsDistinct(b, table).join('\n'), /Directions "d1" and "d2" are too alike: the brief's people agreed on too much for them to differ on 4 of the 7 main settings, and they are put together alike \(0 of the 3 needed/);
  // A first screen one may fall back to the other's counts once: a sentence set to the left
  // shows a drawing only where its words name one.
  const s = agreed('statement', { '/taste/layout/align': 'centre' });
  const apart = structureApart(s, table, ...s.directions);
  assert.deepEqual(apart.on, ['first_screen', 'offers']);
  assert.equal(apart.distance, 2);
  assert.match(directionsDistinct(s, table).join('\n'), /only in first_screen, offers \(2 of the 3 needed, a wholly different first screen counting twice\)/);
  // With the proof put after the offers on the centred one's home page, it is enough.
  const order = [...s.directions[0].section_order];
  [order[1], order[3]] = [order[3], order[1]];
  s.directions[1].section_order = order;
  assert.deepEqual(directionsDistinct(s, table), []);
});

test('where the brief leaves its first screen free, two directions that share it are still refused', () => {
  const b = brief();
  b.directions[1].settings = { ...b.directions[1].settings, '/taste/layout/hero': b.directions[0].settings['/taste/layout/hero'] };
  assert.match(directionsDistinct(b, table).join('\n'), /Directions "d1" and "d2" are too alike: they differ only on /);
});

test('centred words set a statement\'s and a journal\'s lists by the grid, a sentence alone, and figures in a band', () => {
  const at = (hero, more = {}) => structureOf({ '/taste/layout/hero': hero, '/taste/layout/grid': 'cards', ...more });
  const centre = { '/taste/layout/align': 'centre' };
  // A statement: set left, a drawing beside the sentence where it has one, and offers in rows.
  assert.deepEqual([at('statement').firstScreen, at('statement').offers], [['statement-drawing', 'statement'], 'rows']);
  assert.deepEqual([at('statement', centre).firstScreen, at('statement', centre).offers], [['statement'], 'cards']);
  // A journal: set left, case studies as a table and articles as a list; centred, by the grid.
  assert.deepEqual([at('editorial_lead').cases, at('editorial_lead').insights], ['table', 'list']);
  assert.deepEqual([at('editorial_lead', centre).cases, at('editorial_lead', centre).insights], ['cards', 'cards']);
  // Figures: a panel beside the words, or a band under them where the words are centred.
  assert.deepEqual([at('data_led').firstScreen, at('data_led', centre).firstScreen], [['panel'], ['band']]);
  // A single column is rows for every family, centred or not.
  assert.equal(at('statement', { ...centre, '/taste/layout/grid': 'single_column' }).offers, 'rows');
});
