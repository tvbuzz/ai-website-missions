// What a person can say about a sample, and the sizes the store keeps to. A reason is a person's
// own words and outside text: bounded, cleaned, refused where it holds a character that shows as
// nothing, and never read as markup. The cleaning is the review's own (review/src/vocab.js).
//
// This file is read by the store (a Worker), the build and the step that writes a closed
// round into the brief.
export { personText, NAME } from '../../review/src/vocab.js';

export const VERDICTS = ['like', 'dislike'];
export const CONTRASTS = ['type', 'colour', 'density', 'imagery'];

export const LIMITS = {
  reason: 200,
  actsPerRound: 2000,
  body: 4 * 1024,
  samples: 12,
  people: 4,
};

// What a closed round hands to the step that writes it into the brief (samples/apply.js).
export const RECORD_FORMAT = 'sample-round/1';
