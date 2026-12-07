// A must-have no site built here can ever have, said as soon as the person gives it: in the
// reply to question 13, in the playback, after a pasted brief is read, and on the decision-
// maker's board. The list and its words are the review's (review/src/cannot-build.js), so the
// intake and the approval say the same thing. Nothing is taken out of anyone's brief: the
// must-have stays as they said it, unless they change it themselves.
import { cannotBuild, choicesFor } from '../../review/src/cannot-build.js';

const HOW = 'Tell them now, in plain words: we can\'t build these, why, and what we can do instead. Never drop one yourself. They may change the must-have now (revisit_question 13: to what we can do instead, in their own words), or keep it as it is: it stays in the brief, and before approving the site the decision-maker chooses what the site does in its place, or to leave it out.';

// The notice, or null when every must-have is one we build.
export function cannotBuildNotice(mustHaves = [], { how = HOW } = {}) {
  const items = mustHaves.map((r) => [r, cannotBuild(r, 'must_have')]).filter(([, e]) => e)
    .map(([r, e]) => ({ must_have: r.text, what: e.what, why: e.why, we_can_instead: choicesFor(e).filter((c) => c.id !== 'leave_out').map((c) => c.text) }));
  return items.length ? { items, how } : null;
}

export const DECIDER_HOW = 'Your brief holds must-haves no site we build can have. They stay in the brief as your people said them. When you approve a version, you choose for each what the site does in its place, or to leave it out; the approval says what you chose.';
