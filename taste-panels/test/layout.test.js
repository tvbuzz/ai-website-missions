// How the decision-maker judges a line that changes the layout: from the drawing beside it on
// the screen, from its words alone, or by foresight of what the build will make. No browser:
// the screen's state and what the eyes saw are made by hand, for one invented person.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, LAYOUT_WAYS } from '../src/person.js';

const HERO = '/taste/layout/hero';
const GRID = '/taste/layout/grid';
const FACE = '/taste/type/heading_class';
// A person who wants one strong sentence as the first screen, and cares about little else.
const person = { who: 'owner', decides: true, taste: { [HERO]: { like: ['statement'], hate: ['data_led'], care: 2 }, [GRID]: { like: ['cards'], care: 1 }, [FACE]: { like: ['slab'], care: 1 } } };
// The version they work from, as the eyes saw it: a first screen led by figures.
const seen = { d1: { [HERO]: 'data_led', [GRID]: 'cards', [FACE]: 'serif_classic', '/section_order': ['hero', 'offers', 'cta_band'] } };
const line = (key, changes, over = {}) => ({ key, kind: 'setting', what: key, changes, asked_by: ['owner'], askers: ['owner'], comments: [], reopens: [], breaks: [], alternatives: [], kept_by: [], parts: [], ...over });
const stateWith = (lines) => ({ round: { base: 'd1' }, me: { id: 'owner' }, decide: { lines }, others: { scores: [] } });
const statement = line('first', [{ setting: '/arrangement/first_screen', looks: HERO, from: null, to: 'statement' }], { preview: { path: '/v/d1/preview-first-screen-statement.html', focus: 'hero' } });
const answerOf = (d, key) => d.answers.find((a) => a.line === key).answer;

test('the ways a decision-maker can judge a layout line', () => {
  assert.deepEqual(LAYOUT_WAYS, ['drawn', 'words', 'foresight']);
});

test('by foresight, another first screen is judged as the build will make it', () => {
  const d = decide(person, stateWith([statement]), seen, { layout: 'foresight' });
  assert.equal(answerOf(d, 'first'), 'accept');
});

test('from its words alone, another first screen cannot be pictured: it looks like nothing, and nobody else asked for it', () => {
  const d = decide(person, stateWith([statement]), seen, { layout: 'words' });
  assert.equal(answerOf(d, 'first'), 'decline');
  assert.equal(d.answers[0].d, 0);
});

test('from the drawing, it is judged as the drawing looks to the eyes: what was drawn, also where the build drew something else', () => {
  const drawnAsAsked = { '/v/d1/preview-first-screen-statement.html': { ...seen.d1, [HERO]: 'statement' } };
  assert.equal(answerOf(decide(person, stateWith([statement]), seen, { layout: 'drawn', drawn: drawnAsAsked }), 'first'), 'accept');
  // The build had nothing to fill one strong sentence with, and drew figures again: no gain seen.
  const drawnOtherwise = { '/v/d1/preview-first-screen-statement.html': { ...seen.d1 } };
  assert.equal(answerOf(decide(person, stateWith([statement]), seen, { layout: 'drawn', drawn: drawnOtherwise }), 'first'), 'decline');
  // A line with no drawing on the screen looks like nothing.
  const bare = { ...statement, preview: undefined };
  assert.equal(answerOf(decide(person, stateWith([bare]), seen, { layout: 'drawn', drawn: drawnAsAsked }), 'first'), 'decline');
});

test('a line the screen says the next drafts could not be built with is declined, even where others asked for it', () => {
  const drop = line('drop', [{ setting: '/section_order', from: ['hero', 'offers', 'cta_band'], to: ['hero', 'cta_band'] }], { kind: 'order', op: { drop: 'offers' }, asked_by: ['owner', 'manager'], cannot_draw: 'The brief requires What we offer on the home page: the next drafts could not be built without it.' });
  assert.equal(answerOf(decide(person, stateWith([drop]), seen, { layout: 'drawn', scope: 'layout' }), 'drop'), 'decline');
});

test('the scope: a structural line (a first screen, lists) is judged so by default; a typeface or a part moved only with scope "layout"', () => {
  const slab = line('slab', [{ setting: FACE, from: 'serif_classic', to: 'slab' }], { preview: { path: '/v/d1/preview-typeface-slab.html', focus: 'hero' } });
  // Structural scope: the typeface is a setting it says it changes, foreseen as before.
  assert.equal(answerOf(decide(person, stateWith([slab]), seen, { layout: 'words' }), 'slab'), 'accept');
  // Layout scope: from its words alone it looks like nothing; from the drawing, as drawn.
  assert.equal(answerOf(decide(person, stateWith([slab]), seen, { layout: 'words', scope: 'layout' }), 'slab'), 'decline');
  const drawn = { '/v/d1/preview-typeface-slab.html': { ...seen.d1, [FACE]: 'slab' } };
  assert.equal(answerOf(decide(person, stateWith([slab]), seen, { layout: 'drawn', scope: 'layout', drawn }), 'slab'), 'accept');
  // Any other line is judged as before, whatever the way: a colour step is foreseen from its words.
  const calmer = line('calmer', [{ setting: '/taste/colour/saturation', from: 'vivid', to: 'muted' }]);
  const fond = { ...person, taste: { ...person.taste, '/taste/colour/saturation': { like: ['muted'], care: 2 } } };
  for (const layout of LAYOUT_WAYS) assert.equal(answerOf(decide(fond, stateWith([calmer]), { d1: { ...seen.d1, '/taste/colour/saturation': 'vivid' } }, { layout, scope: 'layout' }), 'calmer'), 'accept', layout);
});
