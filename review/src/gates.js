// What has to be true before the decision-maker can decide, and before they can approve.
// The store holds every press to these; the screen shows the same reasons, in the same words.
//
// The team's rules, as written in the intake design and decided since:
//   - approval is one named person's act: the decision-maker's, from their own link;
//   - a stakeholder who has handed in nothing five working days after the round opened is
//     passed over: the round goes on without them, and what they send later is marked late;
//   - the decision-maker gives their own marks before they see anyone else's, and decides
//     only once every other person has handed in or been passed over;
//   - a version is approved only as it is: seen at a desktop's width and at a phone's, every
//     must-have met, every must-not clear (those a program cannot test ticked by the
//     decision-maker), every fact that waits answered by the decision-maker (confirmed,
//     corrected or dropped: facts.js), and no change of it still accepted.
//     Silence, the end of a window, a remark, another person's press and a payment approve nothing.
import { workingDaysAfter } from './days.js';
import { factsOpen } from './facts.js';

export const passedOverAt = (round) => workingDaysAfter(round.opened_at);

export function personState(round, person, now) {
  if (person.handed_in_at != null) return person.handed_in_at >= passedOverAt(round) ? 'handed_in_late' : 'handed_in';
  return now >= passedOverAt(round) ? 'passed_over' : 'working';
}

export const deciderOf = (round) => round.people.find((p) => p.decider);

// The people the decision-maker still waits for.
export const waitingFor = (round, now) => round.people.filter((p) => !p.decider && personState(round, p, now) === 'working');

// The versions a person must score before they hand in.
export const toScore = (round, by) => round.def.versions.filter((v) => v.choosable && !round.scores.some((s) => s.by === by && s.version === v.id));

function common(round, now) {
  const why = [];
  if (round.state !== 'open') why.push(round.state === 'approved' ? 'This round ended with an approval.' : 'This round is decided: its changes are going into the next drafts.');
  const d = deciderOf(round);
  if (!d) why.push('Nobody is named to decide.');
  else if (d.handed_in_at == null) why.push('You decide once you have handed in your own marks.');
  const waiting = waitingFor(round, now);
  if (waiting.length) why.push(`Waiting for ${waiting.map((p) => p.role).join(', ')}. Anyone still silent on ${new Date(passedOverAt(round) * 1000).toISOString().slice(0, 10)} is passed over.`);
  if (round.def.conflicts_open) why.push(`The brief has ${round.def.conflicts_open} disagreement${round.def.conflicts_open > 1 ? 's' : ''} still open, which come first.`);
  return why;
}

// Before the chosen version and the accepted changes go to the next build.
export function sendGate(round, lines, now) {
  const why = common(round, now);
  if (!round.base) why.push('Choose the version to work from.');
  const open = lines.filter((l) => !round.answers[l.key]);
  if (open.length) why.push(`${open.length} change${open.length > 1 ? 's have' : ' has'} no answer yet.`);
  if (!lines.some((l) => round.answers[l.key]?.answer === 'accept')) why.push('No change is accepted: to keep a version as it is, approve it.');
  return why;
}

// Before one version is approved, as it is.
export function approveGate(round, lines, versionId, now) {
  const why = common(round, now);
  const v = round.def.versions.find((x) => x.id === versionId);
  if (!v) return [...why, 'This round has no such version.'];
  if (!v.choosable) why.push(`${v.name} is shown to compare only: approve the newest version.`);
  const d = deciderOf(round);
  const seen = (width) => round.views.some((x) => x.by === d?.id && x.version === v.id && x.width === width);
  if (!seen('desktop')) why.push(`Open ${v.name} at a desktop's width first.`);
  if (!seen('phone')) why.push(`Open ${v.name} at a phone's width first.`);
  const c = v.checks || {};
  if (c.must_haves_met !== true) why.push(`Not every must-have is met${c.reasons?.length ? `: ${c.reasons.join('; ')}` : '.'}`);
  if (c.must_nots_clear !== true) why.push('Not every must-not is clear.');
  // A round that lists its unconfirmed facts asks the decision-maker to answer each: confirm,
  // correct or drop. One built before it did waits, as it did, for the brief to confirm them.
  if (Array.isArray(round.def.facts)) {
    const open = factsOpen(round);
    if (open.length) why.push(`Some facts on the pages still wait for the company to confirm them: confirm, correct or drop ${open.length === 1 ? 'it' : `each of the ${open.length}`} under "Facts to confirm" (${open.map((f) => `"${f.says.length > 60 ? `${f.says.slice(0, 60)}…` : f.says}"`).join('; ')}).`);
  } else if (c.proof_confirmed !== true) why.push(`Some facts on the pages still wait for the company to confirm them${c.waiting?.length ? ` (${c.waiting.join('; ')})` : ''}.`);
  const unticked = (c.human || []).filter((r) => !round.ticks.some((t) => t.version === v.id && t.rule === r.id && t.by === d?.id));
  if (unticked.length) why.push(`Tick what only a person can check: ${unticked.map((r) => `"${r.text}"`).join(', ')}.`);
  if (round.base === v.id && lines.some((l) => round.answers[l.key]?.answer === 'accept')) why.push('You accepted changes to this version: send them to the next drafts, or decline them, before you approve it as it is.');
  return why;
}

// The sentence shown at the press, with the version's number in it.
export const approvalStatement = (v) => `I approve version ${v.id} of ${v.name} as the design of our site. The full site will now be built from it.`;
