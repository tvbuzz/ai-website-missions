// Two structural lines that together would take a version past its limit are alternatives, of
// which one can be accepted. A line that reopens what the brief locked is kept apart from that
// count (it is accepted only as a reopening), and the two lines must see each other the same way
// whichever was marked first. The tenth join's mend: the count read the other line's reopenings
// before they were worked out, for a line marked later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesFor } from '../src/lines.js';

const HERO = '/taste/layout/hero';
const GRID = '/taste/layout/grid';
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', 'hero', 'offers', 'cta_band', 'footer'] }];
const order = ['hero', 'offers', 'cta_band'];
const origin = { looks: { first_screen: 'split_media', lists: 'cards' }, section_order: order };
// Its lists were changed once already: one structural change of its two.
const version = {
  id: 'd1', name: 'Version d1', settings: { [HERO]: 'split_media', [GRID]: 'ruled_columns', '/taste/type/heading_class': 'serif_modern', '/taste/density': 'balanced' },
  section_order: order, pages, looks: { first_screen: 'split_media', lists: 'ruled_columns' }, arrangement: { lists: 'ruled_columns' }, origin, addable: ['faq'],
};
const def = { versions: [version], locked: [HERO], rules: [], people: [{ id: 'p1', role: 'Owner' }, { id: 'p2', role: 'Office manager' }] };
const mark = (by, part, aspect, way, at) => ({ by, version: 'd1', page: '/', part, verdict: 'change', aspect, way, comment: '', at });

for (const [label, addFirst] of [['the part added first', true], ['the first screen asked first', false]]) {
  test(`a reopening line and a structural one are not alternatives by the limit, with ${label}`, () => {
    const add = mark('p1', 'faq', 'layout', 'add_high', addFirst ? 0 : 1);
    const screen = mark('p2', 'hero', 'first_screen', 'figures', addFirst ? 1 : 0);
    const lines = linesFor(def, addFirst ? [add, screen] : [screen, add], [], 'd1');
    const added = lines.find((l) => l.key === 'order:add:faq');
    const asked = lines.find((l) => l.key.startsWith('set:/arrangement/first_screen'));
    assert.ok(added && asked, lines.map((l) => l.key).join(', '));
    assert.equal(asked.reopens.length, 1, 'the first screen was locked');
    assert.deepEqual(added.alternatives, [], 'the add does not wait on the reopening');
    assert.deepEqual(asked.alternatives, [], 'nor the reopening on the add');
  });
}
