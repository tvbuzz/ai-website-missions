// What a round of sample first screens changes in the brief: which directions are built, and
// which of their settings change. Pure: the same brief and the same reactions give the same
// outcome, so a test can say exactly what a reaction does, and the record says why.
//
// Who counts: everyone who handed in, late or not; nothing of a person who was passed over (the
// round went on without them). Each counted person marked every sample liked or disliked.
//
// The rules, the same for every person (the decision-maker decides later, at the first look):
//
//   - Nobody liked anything: nothing is set aside and nothing changes. The outcome says so
//     (none_liked), because then the brief's reading of taste needs another look before any
//     direction is built, and the team, not this file, decides what that look is.
//   - A direction is set aside when nobody liked any of its samples (as it stands, or with one
//     thing changed) and somebody disliked it as it stands. A direction one person liked stays,
//     however many disliked it: a disagreement is shown, never averaged away.
//   - A sample with one thing changed changes its direction when more people liked it than
//     liked the direction as it stands (likes less dislikes, each against the other) and at least one
//     person liked it. The change is made only while the direction can still be drawn and still
//     looks like a different site from every other direction built; else it is held, with why.
//   - Every sample one person liked and another disliked is a disagreement, by name.
import { effectiveSettings, resolveTheme, directionsDistinct, tasteLeaves } from '../../core/theme/resolve.js';
import { changeWords } from './plan.js';

const COUNTED = new Set(['reacted', 'reacted_late']);
const plural = (n, one, many) => (n === 1 ? one : many);
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// round: { samples: [{ id, label, direction, contrast?, changes }], people: [{ id, state }], reactions: [{ by, sample, verdict }] }
//   returns { outcome, directions }: the outcome as the brief keeps it, and the brief's
//   directions with the changes made and a line for each in takes_from.
export function steer(brief, round, table) {
  const directions = brief.directions || [];
  const counted = round.people.filter((p) => COUNTED.has(p.state)).map((p) => p.id);
  const roleOf = (id) => (brief.stakeholders || []).find((s) => s.id === id)?.role ?? id;
  // Each counted person's verdict on each sample: the last one they gave.
  const verdicts = new Map();
  for (const r of round.reactions) if (counted.includes(r.by)) verdicts.set(`${r.by}\0${r.sample}`, r.verdict);
  const tally = (sample) => ({
    liked: counted.filter((p) => verdicts.get(`${p}\0${sample.id}`) === 'like'),
    disliked: counted.filter((p) => verdicts.get(`${p}\0${sample.id}`) === 'dislike'),
  });
  const net = (t) => t.liked.length - t.disliked.length;
  const tallies = new Map(round.samples.map((s) => [s.id, tally(s)]));

  const disagreements = round.samples
    .filter((s) => tallies.get(s.id).liked.length && tallies.get(s.id).disliked.length)
    .map((s) => ({ sample: s.id, liked_by: tallies.get(s.id).liked, disliked_by: tallies.get(s.id).disliked }));
  const anyLiked = round.samples.some((s) => tallies.get(s.id).liked.length);
  const outcome = { built: directions.map((d) => d.id), set_aside: [], changes: [], held: [], disagreements, none_liked: counted.length > 0 && !anyLiked };
  if (!anyLiked) return { outcome, directions };

  const own = (d) => round.samples.find((s) => s.direction === d.id && !s.contrast);
  const ofDirection = (d) => round.samples.filter((s) => s.direction === d.id);

  // Set aside: nobody liked any sample of it, and somebody disliked it as it stands.
  for (const d of directions) {
    const base = own(d);
    if (!base) continue;
    const samples = ofDirection(d);
    if (samples.some((s) => tallies.get(s.id).liked.length)) continue;
    const { disliked } = tallies.get(base.id);
    if (!disliked.length) continue;
    const carried = (d.carries || []).flatMap((c) => c.side || []);
    const why = [
      `Nobody liked it: ${disliked.length} of ${counted.length} ${plural(counted.length, 'person', 'people')} who reacted disliked ${base.label}, the direction as it stands`,
      samples.length > 1 ? `, and nobody liked ${plural(samples.length - 1, 'the sample', 'any of the samples')} that changed one thing of it` : '',
      carried.length ? `. It carried a side of a disagreement for ${list([...new Set(carried)].map(roleOf))}, who ${carried.some((p) => counted.includes(p)) ? 'did not like it either' : 'did not react'}` : '',
      '.',
    ].join('');
    outcome.set_aside.push({ direction: d.id, why, disliked_by: disliked });
  }
  const aside = new Set(outcome.set_aside.map((s) => s.direction));
  outcome.built = directions.filter((d) => !aside.has(d.id)).map((d) => d.id);

  // Changes: a sample with one thing changed, liked more than its direction as it stands.
  const candidates = [];
  for (const d of directions) {
    if (aside.has(d.id)) continue;
    const base = own(d);
    for (const s of ofDirection(d).filter((x) => x.contrast)) {
      const t = tallies.get(s.id);
      if (!t.liked.length) continue;
      if (base && net(t) <= net(tallies.get(base.id))) continue;
      candidates.push({ d, s, t, lead: net(t) - (base ? net(tallies.get(base.id)) : 0) });
    }
  }
  // The clearest first: it is the one kept if two cannot both be made.
  candidates.sort((a, b) => b.lead - a.lead || b.t.liked.length - a.t.liked.length || (a.s.id < b.s.id ? -1 : 1));

  const leaves = tasteLeaves(brief.taste || {});
  let current = directions.map((d) => ({ ...d, settings: { ...d.settings }, takes_from: [...(d.takes_from || [])] }));
  const shownAs = (s) => `${s.label} (${changeWords(s.contrast, s.changes)})`;
  for (const { d, s, t } of candidates) {
    const at = current.findIndex((x) => x.id === d.id);
    const before = effectiveSettings(brief, current[at]).settings;
    const entries = Object.entries(s.changes).filter(([k, v]) => JSON.stringify(before[k]) !== JSON.stringify(v));
    const hold = (why) => outcome.held.push({ direction: d.id, sample: s.id, why });
    if (!entries.length) { hold(`${shownAs(s)} was liked more than the direction as it stands, and the direction already has what it showed.`); continue; }
    const locked = entries.filter(([k]) => leaves[k]?.locked).map(([k]) => k);
    if (locked.length) { hold(`${shownAs(s)} was liked more, and changes ${list(locked)}, which the brief locks.`); continue; }
    const next = current.map((x, i) => (i === at ? { ...x, settings: { ...x.settings, ...Object.fromEntries(entries) } } : x));
    const trial = { ...brief, directions: next, sample_round: { outcome: { set_aside: outcome.set_aside } } };
    let problems;
    try { problems = resolveTheme({ ...trial, approval: undefined }, table, d.id).problems; } catch (e) { problems = [String(e.message)]; }
    if (problems.length) { hold(`${shownAs(s)} was liked more, but with the direction's other changes it cannot be drawn: ${problems[0]}`); continue; }
    const alike = directionsDistinct(trial, table);
    if (alike.length) { hold(`${shownAs(s)} was liked more, but the change would make two directions look like one site: ${alike[0]}.`); continue; }
    current = next;
    for (const [setting, to] of entries) outcome.changes.push({ direction: d.id, setting, from: before[setting], to, sample: s.id, by: t.liked });
    const words = changeWords(s.contrast, s.changes);
    for (const by of t.liked) current[at].takes_from.push({ by, what: `${words[0].toUpperCase()}${words.slice(1)}: liked in the sample first screens (${s.label})` });
  }
  // takes_from only where a line was added, so that a direction nobody changed stays as it was.
  const out = current.map((x, i) => {
    const was = directions[i];
    const { takes_from: tf, ...rest } = x;
    return tf.length !== (was.takes_from || []).length ? { ...rest, takes_from: tf } : { ...rest, ...(was.takes_from ? { takes_from: was.takes_from } : {}) };
  });
  // Keep the brief's own key order in each direction.
  return { outcome, directions: out.map((x, i) => Object.fromEntries([...Object.keys(directions[i]), ...Object.keys(x)].filter((k, j, all) => all.indexOf(k) === j && k in x).map((k) => [k, x[k]]))) };
}
