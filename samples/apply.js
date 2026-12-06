// A closed round of sample first screens, into the brief: what was shown, who reacted and how,
// and what that changed (steer.js). The next build reads it from there: a direction set aside is
// not built for the first look or the hand-over (core/theme/samples.js), and a change a sample
// showed is already in its direction's settings.
//
// The brief is changed only here, by our tooling, never by the store or a screen: the closed
// round's record is read from the store with the account holder's token and handed to this.
// Nothing is applied twice, nor to a brief that has moved on since the samples were drawn: the
// record carries a digest of each direction as the samples showed it.
import { BuildError } from '../core/foundation/util.js';
import { validate } from '../core/foundation/load.js';
import { directionsDistinct, resolveTheme } from '../core/theme/resolve.js';
import { directionDigest, sampleRoundProblem } from './build.js';
import { steer } from './src/steer.js';
import { RECORD_FORMAT, LIMITS, VERDICTS, personText } from './src/vocab.js';

export function applySampleRound(brief, record, table) {
  const bad = (why) => { throw new BuildError(`This round cannot be written into the brief: ${why}`); };
  if (record?.format !== RECORD_FORMAT) bad(`it is not the record of a closed round of sample first screens (${RECORD_FORMAT})`);
  if (record.brief_id !== brief.brief_id) bad(`it is a round of brief ${record.brief_id}, and this is brief ${brief.brief_id}`);
  const refused = sampleRoundProblem(brief);
  if (refused) bad(refused.replace(/^./, (c) => c.toLowerCase()));
  if (!['everyone_in', 'window'].includes(record.closed_by)) bad('the round is not closed');

  // The directions still stand as the samples showed them.
  const directions = brief.directions || [];
  const ids = directions.map((d) => d.id);
  const shown = Object.keys(record.bases || {});
  if (shown.length !== ids.length || shown.some((id) => !ids.includes(id))) bad(`the samples were drawn from directions ${shown.join(', ')}, and the brief has ${ids.join(', ')}`);
  for (const d of directions) if (record.bases[d.id] !== directionDigest(brief, d)) bad(`direction ${d.id} has changed since the samples were drawn`);

  // Who reacted: the brief's own people, one to four.
  const people = record.people || [];
  if (!people.length || people.length > LIMITS.people) bad(`a round has one to ${LIMITS.people} people`);
  for (const p of people) if (!(brief.stakeholders || []).some((s) => s.id === p.id)) bad(`${p.id} is not one of the brief's people`);
  const samples = record.samples || [];
  for (const s of samples) if (!ids.includes(s.direction)) bad(`sample ${s.id} is of a direction the brief does not have`);
  const counted = new Set(people.filter((p) => p.state !== 'passed_over').map((p) => p.id));
  for (const r of record.reactions || []) {
    if (!counted.has(r.by)) bad(`a reaction of ${r.by}, who did not hand in, is in the record`);
    if (!samples.some((s) => s.id === r.sample) || !VERDICTS.includes(r.verdict)) bad('a reaction is not to a sample of the round, or is neither like nor dislike');
    const reason = personText(r.reason ?? '', LIMITS.reason, { lines: false });
    if (!reason.ok || reason.value !== (r.reason ?? '')) bad(`a reason of ${r.by} is not as the store keeps one`);
  }
  // Everyone counted marked every sample, as the store asks before a hand-in.
  for (const id of counted) for (const s of samples) if (!(record.reactions || []).some((r) => r.by === id && r.sample === s.id)) bad(`${id} handed in without a reaction to ${s.label}`);

  const { outcome, directions: steered } = steer(brief, { samples, people, reactions: record.reactions || [] }, table);

  // In the brief's own key order, the round just after the directions.
  const round = {
    opened_at: record.opened_at, closed_at: record.closed_at, closed_by: record.closed_by,
    shown: samples.map((s) => ({ id: s.id, label: s.label, direction: s.direction, ...(s.contrast ? { contrast: s.contrast } : {}), changes: s.changes, ...(s.describe ? { describe: s.describe } : {}) })),
    people: people.map((p) => ({ id: p.id, state: p.state, ...(p.handed_in_at ? { handed_in_at: p.handed_in_at } : {}) })),
    reactions: (record.reactions || []).map((r) => ({ by: r.by, sample: r.sample, verdict: r.verdict, ...(r.reason ? { reason: r.reason } : {}), ...(r.at ? { at: r.at } : {}) })),
    outcome,
  };
  const next = {};
  for (const [k, v] of Object.entries(brief)) {
    next[k] = k === 'directions' ? steered : structuredClone(v);
    if (k === 'directions') next.sample_round = round;
  }

  // What is written must be a brief the generator takes, whose directions it can build.
  const problems = validate('brief.schema.json', next, 'brief.json');
  if (problems.length) bad(problems.join('; '));
  const alike = directionsDistinct(next, table);
  if (alike.length) bad(alike.join('; '));
  for (const id of outcome.built) {
    const p = resolveTheme(next, table, id).problems;
    if (p.length) bad(`direction ${id}: ${p.join('; ')}`);
  }
  return { brief: next, outcome };
}
