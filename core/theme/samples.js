// Which of a brief's directions are built for the first look.
//
// Before any version is built, each of the client's people reacts to sample first screens drawn
// from the directions (samples/ in this repository). The round's outcome is written into the
// brief once (`sample_round`): a direction nobody liked, and somebody disliked, is set aside, and
// a change a sample showed is already in its direction's settings. So the one thing a build has
// to read is which directions are still in: the review's first round and the hand-over build
// those, and number them among themselves. A direction set aside stays in the brief, with why,
// and is still built when it is named.
//
// Nothing here is a setting of its own: a brief with no sample round builds every direction, as
// before.

export function directionsBuilt(brief) {
  const all = brief?.directions || [];
  const out = brief?.sample_round?.outcome;
  if (!out) return all;
  const aside = new Set((out.set_aside || []).map((s) => s.direction));
  const kept = all.filter((d) => !aside.has(d.id));
  // A round that set every direction aside would leave nothing to build. Its outcome cannot say
  // so (it keeps them all and says none_liked), so a brief edited by hand into that state builds
  // every direction rather than none.
  return kept.length ? kept : all;
}
