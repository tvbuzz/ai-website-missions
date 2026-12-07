// The page colour and the corners go one step by the build, as the strength of colour and the
// space do: a person who wants a darker page or squarer corners says so with a mark, and the
// decision-maker sees a line that changes that setting, not a record nobody builds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesFor } from '../src/lines.js';
import { ASPECTS } from '../src/vocab.js';

const def = (settings, locked = []) => ({
  versions: [{ id: 'd1', name: 'Version one', settings, section_order: ['hero', 'offers', 'cta_band'], pages: [{ kind: 'home', path: '/', title: 'Home' }] }],
  locked, rules: [], people: [{ id: 'p1', role: 'Owner' }, { id: 'p2', role: 'Office manager' }],
});
const mark = (by, part, aspect, way) => ({ by, version: 'd1', page: '/', part, verdict: 'change', aspect, way, comment: '', at: 1 });

test('the screen offers a lighter or darker page, and rounder or squarer corners', () => {
  assert.deepEqual(Object.keys(ASPECTS.colour.ways), ['calmer', 'stronger', 'lighter', 'darker', 'other']);
  assert.deepEqual(Object.keys(ASPECTS.shape.ways), ['rounder', 'squarer', 'other']);
});

test('a darker page and squarer corners are lines the build makes, one step each', () => {
  const lines = linesFor(def({ '/taste/colour/scheme': 'light', '/taste/shape/radius': 'medium' }), [mark('p1', 'hero', 'colour', 'darker'), mark('p2', 'offers', 'shape', 'squarer')], [], 'd1');
  const byKey = Object.fromEntries(lines.map((l) => [l.key, l]));
  assert.deepEqual(byKey['set:/taste/colour/scheme:"mixed"'].changes, [{ setting: '/taste/colour/scheme', from: 'light', to: 'mixed' }]);
  assert.equal(byKey['set:/taste/colour/scheme:"mixed"'].kind, 'setting');
  assert.match(byKey['set:/taste/colour/scheme:"mixed"'].what, /page colour from light to mixed, on every page/);
  assert.deepEqual(byKey['set:/taste/shape/radius:"small"'].changes, [{ setting: '/taste/shape/radius', from: 'medium', to: 'small' }]);
  assert.match(byKey['set:/taste/shape/radius:"small"'].what, /corners from medium to small/);
});

test('a lighter and a darker page are two lines, and only one can be accepted', () => {
  const lines = linesFor(def({ '/taste/colour/scheme': 'mixed', '/taste/shape/radius': 'none' }), [mark('p1', 'hero', 'colour', 'darker'), mark('p2', 'hero', 'colour', 'lighter')], [], 'd1');
  const [dark, light] = ['set:/taste/colour/scheme:"dark"', 'set:/taste/colour/scheme:"light"'].map((k) => lines.find((l) => l.key === k));
  assert.ok(dark && light);
  assert.deepEqual(dark.alternatives, [light.key]);
});

test('at the end of its values, a corner step is a record for a person', () => {
  const [line] = linesFor(def({ '/taste/colour/scheme': 'light', '/taste/shape/radius': 'pill' }), [mark('p1', 'offers', 'shape', 'rounder')], [], 'd1');
  assert.equal(line.kind, 'record');
  assert.match(line.what, /already at its end \(pill\)/);
});

test('a page colour the brief\'s own colours fix is not stepped: a person decides', () => {
  const [line] = linesFor(def({ '/taste/colour/scheme': 'light', '/taste/colour/palette': { background: '#FFFFFF', ink: '#111111' } }), [mark('p1', 'hero', 'colour', 'darker')], [], 'd1');
  assert.equal(line.kind, 'record');
  assert.deepEqual(line.changes, []);
  assert.match(line.what, /comes with the brief's own colours/);
});

test('a locked page colour is a line that reopens it, never a change made on the quiet', () => {
  const [line] = linesFor(def({ '/taste/colour/scheme': 'light' }, ['/taste/colour/scheme']), [mark('p1', 'hero', 'colour', 'darker')], [], 'd1');
  assert.equal(line.kind, 'setting');
  assert.equal(line.reopens.length, 1);
});
