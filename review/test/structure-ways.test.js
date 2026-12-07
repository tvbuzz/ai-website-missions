// How a version is put together can change in a round, one choice at a time: the kind of first
// screen, how lists are set out, the heading typeface, and a part added to the home page. Each is
// a line the build makes from the core's fixed blocks; a version keeps its identity, so past two
// structural changes from its direction as first shown a person decides. Asks made on a version
// the decision-maker did not choose reach them as lines on the version they chose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesFor } from '../src/lines.js';
import { outcomeOf } from '../src/outcome.js';
import { ASPECTS, placeAdded, structurePoints } from '../src/vocab.js';
import { makeStore, definition } from './helpers.js';

const HERO = '/taste/layout/hero';
const GRID = '/taste/layout/grid';
const FACE = '/taste/type/heading_class';
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', 'hero', 'offers', 'cta_band', 'footer'] }];
const order = ['hero', 'offers', 'cta_band'];
const origin = { looks: { first_screen: 'split_media', lists: 'cards' }, section_order: order };
const version = (id, over = {}) => ({
  id, name: `Version ${id}`, settings: { [HERO]: 'split_media', [GRID]: 'cards', [FACE]: 'serif_modern', '/taste/density': 'balanced' },
  section_order: order, pages, looks: { ...origin.looks }, origin, addable: ['faq', 'proof_bar'], ...over,
});
const def = (versions = [version('d1')], locked = []) => ({ versions, locked, rules: [], people: [{ id: 'p1', role: 'Owner' }, { id: 'p2', role: 'Office manager' }] });
let at = 0;
const mark = (by, part, aspect, way, v = 'd1') => ({ by, version: v, page: '/', part, verdict: 'change', aspect, way, comment: '', at: at++ });
const byKey = (lines) => Object.fromEntries(lines.map((l) => [l.key, l]));

test('the screen offers the kind of first screen, the way lists are set out, the heading typeface, and adding a part', () => {
  assert.deepEqual(Object.keys(ASPECTS.first_screen.ways), ['statement', 'picture', 'figures', 'articles', 'proof', 'other']);
  assert.deepEqual(Object.keys(ASPECTS.lists.ways), ['cards', 'ruled', 'rows', 'feature', 'other']);
  assert.deepEqual(Object.keys(ASPECTS.typeface.ways), ['serif_classic', 'serif_modern', 'slab', 'sans_humanist', 'sans_grotesque', 'sans_geometric', 'mono', 'other']);
  assert.equal(ASPECTS.layout.ways.add_high.add, 'high');
  assert.equal(ASPECTS.layout.ways.add_low.add, 'low');
});

test('another first screen and other lists are lines the build makes, as the version\'s own arrangement', () => {
  const lines = byKey(linesFor(def(), [mark('p1', 'hero', 'first_screen', 'statement'), mark('p2', 'offers', 'lists', 'ruled')], [], 'd1'));
  const screen = lines['set:/arrangement/first_screen:"statement"'];
  assert.equal(screen.kind, 'setting');
  assert.deepEqual(screen.changes, [{ setting: '/arrangement/first_screen', from: null, to: 'statement', looks: HERO, look_from: 'split_media' }]);
  assert.match(screen.what, /^One strong sentence: first screen from a picture beside the words to one strong sentence, on every page$/);
  const lists = lines['set:/arrangement/lists:"ruled_columns"'];
  assert.match(lists.what, /lists from cards to ruled columns/);
  // Two structural changes are within the limit, so either can be accepted with the other.
  assert.deepEqual(screen.alternatives, []);
});

test('a heading typeface is chosen by name, and a typeface it has already is a record', () => {
  const lines = linesFor(def(), [mark('p1', 'hero', 'typeface', 'sans_grotesque'), mark('p2', 'offers', 'typeface', 'serif_modern')], [], 'd1');
  const [chosen, same] = lines;
  assert.deepEqual(chosen.changes, [{ setting: FACE, from: 'serif_modern', to: 'sans_grotesque' }]);
  assert.match(chosen.what, /heading typeface from a modern serif to a plain sans-serif/);
  assert.equal(same.kind, 'record');
  assert.match(same.what, /The heading typeface is already so, so a person decides/);
});

test('a first screen it looks like already is a record, not a change', () => {
  const [line] = linesFor(def(), [mark('p1', 'hero', 'first_screen', 'picture')], [], 'd1');
  assert.equal(line.kind, 'record');
  assert.match(line.what, /looks so already/);
});

test('a locked first screen is reopened by another look, but not by its own', () => {
  const locked = [HERO];
  const [other] = linesFor(def(undefined, locked), [mark('p1', 'hero', 'first_screen', 'figures')], [], 'd1');
  assert.equal(other.reopens.length, 1);
  assert.match(other.reopens[0], /first screen was agreed and locked/);
  // Agreed as one strong sentence and drawn with a picture: asking for the sentence alone keeps what was agreed.
  const agreed = version('d1', { settings: { ...version('d1').settings, [HERO]: 'statement' }, looks: { first_screen: 'split_media', lists: 'cards' } });
  const [own] = linesFor(def([agreed], locked), [mark('p1', 'hero', 'first_screen', 'statement')], [], 'd1');
  assert.equal(own.kind, 'setting');
  assert.deepEqual(own.reopens, []);
});

test('a part the version can show is added to the home page, under the first screen or above its close', () => {
  assert.deepEqual(placeAdded(order, 'faq', 'high'), ['hero', 'faq', 'offers', 'cta_band']);
  assert.deepEqual(placeAdded(['hero', 'offers', 'cta_band', 'contact_form'], 'faq', 'low'), ['hero', 'offers', 'faq', 'cta_band', 'contact_form']);
  const lines = byKey(linesFor(def(), [mark('p1', 'faq', 'layout', 'add_low')], [], 'd1'));
  assert.deepEqual(lines['order:add:faq'].changes, [{ setting: '/section_order', from: order, to: ['hero', 'offers', 'faq', 'cta_band'] }]);
  assert.match(lines['order:add:faq'].what, /Add Questions to the home page, lower down/);
});

test('a version keeps its identity: a third structural change is a record for a person, and two that would make three are alternatives', () => {
  const twice = version('d1', { looks: { first_screen: 'statement', lists: 'ruled_columns' }, arrangement: { first_screen: 'statement', lists: 'ruled_columns' } });
  assert.deepEqual(structurePoints(origin, twice.looks, order), ['first_screen', 'lists']);
  const [third] = linesFor(def([twice]), [mark('p1', 'faq', 'layout', 'add_high')], [], 'd1');
  assert.equal(third.kind, 'record');
  assert.match(third.what, /change a third part of how its pages are put together, after its first screen and its lists, and make it another direction, so a person decides/);
  // Changing a look it has already changed is no new point.
  const [again] = linesFor(def([twice]), [mark('p1', 'offers', 'lists', 'feature')], [], 'd1');
  assert.equal(again.kind, 'setting');

  const once = version('d1', { looks: { first_screen: 'statement', lists: 'cards' }, arrangement: { first_screen: 'statement' } });
  const lines = byKey(linesFor(def([once]), [mark('p1', 'offers', 'lists', 'ruled'), mark('p2', 'faq', 'layout', 'add_high')], [], 'd1'));
  assert.deepEqual(lines['set:/arrangement/lists:"ruled_columns"'].alternatives, ['order:add:faq']);
  assert.deepEqual(lines['order:add:faq'].alternatives, ['set:/arrangement/lists:"ruled_columns"']);
});

test('asks on a version the decision-maker did not choose reach them, on the version they chose', () => {
  const d2 = version('d2', { settings: { ...version('d2').settings, '/taste/density': 'airy' } });
  const lines = byKey(linesFor(def([version('d1'), d2]), [
    mark('p2', 'hero', 'first_screen', 'statement', 'd2'),
    mark('p2', 'offers', 'space', 'tighter', 'd2'), // d2 tighter is balanced: d1 has it already
    mark('p1', 'offers', 'space', 'more_room', 'd2'), // past d2's end: nothing to carry
    mark('p2', 'offers', 'words', 'shorter', 'd2'),
  ], [{ by: 'p2', into: 'd2', from: 'd1', set: 'type' }], 'd1'));
  const screen = lines['set:/arrangement/first_screen:"statement"'];
  assert.deepEqual(screen.on, ['d2']);
  assert.equal(lines['set:/taste/density:"balanced"'], undefined);
  assert.equal(Object.keys(lines).some((k) => k.startsWith('set:/taste/density')), false);
  const words = lines['note:d2:/:offers:change:words:shorter'];
  assert.match(words.what, /\(asked on Version d2\)/);
  // A set taken from the chosen version into another changes nothing on the chosen one.
  assert.equal(Object.keys(lines).some((k) => k.startsWith('borrow:')), false);
});

test('a step asked on another version carries only where it moves the chosen one the same way', () => {
  const d2 = version('d2', { settings: { ...version('d2').settings, '/taste/density': 'dense' } });
  const lines = byKey(linesFor(def([version('d1'), d2]), [mark('p2', 'offers', 'space', 'more_room', 'd2')], [], 'd1'));
  // More room on d2 (dense) is balanced, which is what d1 has: nothing to do.
  assert.equal(Object.keys(lines).length, 0);
  const d3 = version('d3', { settings: { ...version('d3').settings, '/taste/density': 'balanced' } });
  const more = byKey(linesFor(def([version('d1'), d3]), [mark('p2', 'offers', 'space', 'more_room', 'd3')], [], 'd1'));
  assert.deepEqual(more['set:/taste/density:"airy"'].changes, [{ setting: '/taste/density', from: 'balanced', to: 'airy' }]);
  assert.deepEqual(more['set:/taste/density:"airy"'].on, ['d3']);
});

test('the outcome adds a part where it was asked, and holds a version to its limit whatever was accepted', () => {
  const once = version('d1', { looks: { first_screen: 'statement', lists: 'cards' }, arrangement: { first_screen: 'statement' } });
  const d = def([once]);
  const lines = linesFor(d, [mark('p1', 'offers', 'lists', 'ruled'), mark('p2', 'faq', 'layout', 'add_high')], [], 'd1');
  const round = { def: d, base: 'd1', n: 2, people: d.people, moves: [], ticks: [], scores: [], answers: Object.fromEntries(lines.map((l) => [l.key, { answer: 'accept' }])) };
  const out = outcomeOf(round, lines, { kind: 'next_round', by: 'p1', version: 'd1' });
  const built = out.changes.filter((c) => c.setting);
  assert.deepEqual(built.map((c) => c.setting), ['/arrangement/lists']);
  const kept = out.changes.find((c) => !c.setting);
  assert.match(kept.what, /^Kept for a person, past the version's limit of structural changes: Add Questions to the home page, under the first screen/);

  const fresh = def();
  const add = linesFor(fresh, [mark('p1', 'faq', 'layout', 'add_high')], [], 'd1');
  const r2 = { ...round, def: fresh, answers: { 'order:add:faq': { answer: 'accept' } } };
  const [c] = outcomeOf(r2, add, { kind: 'next_round', by: 'p1', version: 'd1' }).changes;
  assert.deepEqual([c.setting, c.to], ['/section_order', ['hero', 'faq', 'offers', 'cta_band']]);
});

test('the store takes a part to add only on the home page, and only one the version can show', async () => {
  const s = await makeStore();
  const d = definition();
  d.versions = d.versions.map((v) => ({ ...v, addable: v.id === 'd1' ? ['testimonials'] : [] }));
  const { links } = await s.open(d);
  const p = s.as(links.s2);
  const add = (version, page, part) => p.put('mark', { version, page, part, verdict: 'change', aspect: 'layout', way: 'add_high' });
  assert.equal((await add('d1', '/', 'testimonials')).status, 200);
  const notAddable = await add('d1', '/', 'pricing');
  assert.equal(notAddable.status, 422);
  assert.match(notAddable.data.message, /Only a part this version can show goes onto its home page: Testimonials/);
  assert.equal((await add('d1', '/about/', 'testimonials')).status, 422);
  assert.match((await add('d2', '/', 'testimonials')).data.message, /it has none to add/);
  // Any other way still needs a part that is on the page.
  assert.equal((await p.put('mark', { version: 'd1', page: '/', part: 'testimonials', verdict: 'change', aspect: 'lists', way: 'cards' })).status, 422);
  const state = (await p.state()).data;
  assert.deepEqual(state.versions.find((v) => v.id === 'd1').addable, ['testimonials']);
});
