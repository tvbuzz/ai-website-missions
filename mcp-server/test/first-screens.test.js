// The home page's main picture against every first screen the core draws. Site control learned
// the first screens of the eighth join; the ninth join added three centred ones (row, quote-wide,
// names-wide). Joined in the tenth, each first screen either shows the picture or is named when
// the picture is refused or taken out: none falls back to "something other than a picture".
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_SCREENS } from '../../core/theme/structure.js';
import { homePictureShown } from '../src/jobs.js';

const screens = [...new Set(Object.values(FIRST_SCREENS).flat())];

test('every first screen the core draws is known to the home picture', () => {
  assert.equal(screens.length, 14);
  for (const s of screens) {
    let refused = null;
    try { homePictureShown(s, true); } catch (e) { refused = e.message; }
    if (refused === null) continue; // a first screen with a place for the picture
    assert.doesNotMatch(refused, /something other than a picture/, s);
    assert.doesNotMatch(homePictureShown(s, false).shown, /opens with its words\.$/, s);
  }
});

test('a centred first screen refuses a picture and says what it opens with', () => {
  assert.throws(() => homePictureShown('row', true), /opens the home page with its newest articles side by side/);
  assert.throws(() => homePictureShown('quote-wide', true), /a client's own words, wide under the headline/);
  assert.throws(() => homePictureShown('names-wide', true), /names that vouch for the business, in a row/);
});
