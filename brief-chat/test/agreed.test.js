// A brief its people agreed on: the merge still makes two directions where the brief leaves
// anything free that puts the pages together differently, each true to every agreed setting,
// and says why where it cannot. The brief is the sample's (a made-up firm), its settings locked
// as if every person had asked for the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDirections } from '../src/directions.js';
import { MAIN } from '../src/brief.js';
import { validate, tokenTable } from '../../core/foundation/load.js';
import { directionsDistinct, structureApart } from '../../core/theme/resolve.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tokens = tokenTable();
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);

// The sample's brief before its directions were made, with `locked` agreed on by everyone and
// the rest left free.
function agreedOn(locked, hero, edit = () => {}) {
  const b = JSON.parse(fs.readFileSync(path.join(root, 'sites', 'sample', 'brief.json'), 'utf8'));
  delete b.directions;
  delete b.approval;
  b.status = 'ready';
  b.conflicts = [];
  for (const p of [...MAIN, '/taste/layout/align', '/taste/layout/nav']) {
    const n = leafAt(b.taste, p);
    delete n.conflict;
    n.locked = locked.includes(p);
    n.state = n.locked ? 'agreed' : 'inferred';
  }
  leafAt(b.taste, '/taste/layout/hero').value = hero;
  edit(b);
  const made = makeDirections(b, { said: [], packages: { opposing: [] }, deciderId: 's1', tokens });
  return { brief: { ...b, directions: made.directions }, notes: made.notes };
}

test('every main setting agreed: two directions on one first screen, put together differently', () => {
  const { brief, notes } = agreedOn([...MAIN, '/taste/layout/nav'], 'split_media');
  assert.deepEqual(validate('brief.schema.json', brief), []);
  assert.equal(brief.directions.length, 2, notes.join(' '));
  const [d1, d2] = brief.directions;
  for (const p of MAIN) assert.deepEqual(d2.settings[p], d1.settings[p], `both keep ${p}`);
  // The one thing nobody fixed, the alignment, moves: the picture goes under centred words, and
  // the home page meets the proof before the offers.
  assert.deepEqual([d1.settings['/taste/layout/align'] ?? 'left', d2.settings['/taste/layout/align']], ['left', 'centre']);
  assert.deepEqual(structureApart(brief, tokens, d1, d2).on, ['first_screen', 'section_order']);
  assert.deepEqual(directionsDistinct(brief, tokens), []);
  assert.deepEqual([d1.name, d2.name], ['The Showcase, side by side', 'The Showcase, stacked']);
  assert.match(notes.join(' '), /The second keeps every setting they agreed on and is put together differently: the first screen, the order of the home page\./);
});

test('with the grid and the density left free, each first screen gets a second direction of its own family', () => {
  const locked = ['/taste/layout/hero', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/imagery/kind', '/taste/tone/assertiveness', '/taste/layout/nav'];
  for (const hero of ['statement', 'split_media', 'data_led', 'editorial_lead', 'proof_led']) {
    const { brief, notes } = agreedOn(locked, hero);
    assert.equal(brief.directions.length, 2, `${hero}: ${notes.join(' ')}`);
    const [d1, d2] = brief.directions;
    assert.equal(d2.settings['/taste/layout/hero'], hero);
    for (const p of locked.filter((x) => MAIN.includes(x))) assert.deepEqual(d2.settings[p], d1.settings[p], `${hero}: both keep ${p}`);
    assert.deepEqual(directionsDistinct(brief, tokens), [], hero);
    assert.ok(structureApart(brief, tokens, d1, d2).distance >= tokens.primary_dials.when_agreed.min_different, hero);
    // Told apart on the screen by how they are put together, not by a number.
    assert.notEqual(d1.name, d2.name, hero);
    assert.notEqual(d1.organising_idea, d2.organising_idea, hero);
    assert.doesNotMatch(`${d1.name} ${d2.name}`, /\d/, hero);
  }
});

test('where nothing left free puts a second direction together differently enough, one is made, and the note says why', () => {
  // Proof first, every main setting, the alignment and the menu agreed: the theme draws the same
  // structure whatever is left, and only the order of the home page could change.
  const { brief, notes } = agreedOn([...MAIN, '/taste/layout/align', '/taste/layout/nav'], 'proof_led');
  assert.equal(brief.directions.length, 1);
  assert.match(notes.join(' '), /Everyone agrees on almost everything \(7 of the seven main settings are fixed, the first screen among them\), and what nobody fixed changes too little of how the pages are put together \(1 of the 3 needed, a wholly different first screen counting twice\)\. One is made/);
});

test('a brief whose people disagree on the look keeps three directions, each four main settings apart', () => {
  const { brief } = agreedOn([], 'data_led');
  assert.equal(brief.directions.length, 3);
  assert.equal(new Set(brief.directions.map((d) => d.settings['/taste/layout/hero'])).size, 3);
  assert.deepEqual(directionsDistinct(brief, tokens), []);
});
