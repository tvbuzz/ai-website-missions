// A chosen value asked on a version the decision-maker did not choose carries to the one they
// chose wherever it differs there, as the read-me says, also when the version it was asked on
// has that value already (a person likes its typeface and says so). The tenth join's mend: such
// an ask gave no line at all, since one step on from the value it asked for is nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesFor } from '../src/lines.js';

const FACE = '/taste/type/heading_class';
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', 'hero', 'offers', 'cta_band', 'footer'] }];
const order = ['hero', 'offers', 'cta_band'];
const origin = { looks: { first_screen: 'split_media', lists: 'cards' }, section_order: order };
const version = (id, face) => ({
  id, name: `Version ${id}`, settings: { '/taste/layout/hero': 'split_media', '/taste/layout/grid': 'cards', [FACE]: face, '/taste/density': 'balanced' },
  section_order: order, pages, looks: { ...origin.looks }, origin, addable: [],
});
const def = (versions) => ({ versions, locked: [], rules: [], people: [{ id: 'p1', role: 'Owner' }, { id: 'p2', role: 'Office manager' }] });
const mark = (v, way) => ({ by: 'p2', version: v, page: '/', part: 'hero', verdict: 'change', aspect: 'typeface', way, comment: '', at: 1 });

test('a typeface asked on another version that has it already carries to the chosen one', () => {
  const lines = linesFor(def([version('d1', 'serif_modern'), version('d2', 'slab')]), [mark('d2', 'slab')], [], 'd1');
  const line = lines.find((l) => l.key === 'set:/taste/type/heading_class:"slab"');
  assert.ok(line, `lines: ${lines.map((l) => l.key).join(', ') || 'none'}`);
  assert.deepEqual(line.changes, [{ setting: FACE, from: 'serif_modern', to: 'slab' }]);
  assert.deepEqual(line.on, ['d2']);
});

test('a typeface asked on another version still carries where that version has another', () => {
  const lines = linesFor(def([version('d1', 'serif_modern'), version('d2', 'sans_humanist')]), [mark('d2', 'slab')], [], 'd1');
  assert.deepEqual(lines.find((l) => l.key === 'set:/taste/type/heading_class:"slab"')?.changes, [{ setting: FACE, from: 'serif_modern', to: 'slab' }]);
});

test('nothing carries where the chosen version has that typeface already', () => {
  assert.deepEqual(linesFor(def([version('d1', 'slab'), version('d2', 'slab')]), [mark('d2', 'slab')], [], 'd1'), []);
});
