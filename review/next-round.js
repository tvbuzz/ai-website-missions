// What a decided round does to the brief: the next build reads it from there.
//
//   next_round   the chosen version becomes the chosen direction, and the accepted changes
//                become the approval's next round, in the brief's own form. The version that
//                round makes, `<direction>-r<n>`, is what the next drafts are built as
//                (core/theme/versions.js), and what the next round of the review shows.
//   approved     the version is approved as it is: who, from which link, when, seen at both
//                widths, the checks, the ticks a person gave, and the sentence they approved
//                with. A build with no direction named then makes that version.
//
// The brief is changed only here, on purpose, by our tooling, never by the store or a screen:
// a round's outcome is read from the store with the account holder's token and handed to this.
// Nothing is applied twice, nor to a brief that has moved on since the round was opened.
import { BuildError } from '../core/foundation/util.js';
import { parseVersion, roundsOf, versionOf } from '../core/theme/versions.js';
import { OUTCOME_FORMAT } from './src/outcome.js';

export function applyOutcome(brief, outcome) {
  const bad = (why) => { throw new BuildError(`This outcome cannot be applied to the brief: ${why}`); };
  if (outcome?.format !== OUTCOME_FORMAT) bad(`it is not a review outcome (${OUTCOME_FORMAT})`);
  if (outcome.brief_id !== brief.brief_id) bad(`it is the outcome of a review of brief ${outcome.brief_id}, and this is brief ${brief.brief_id}`);
  const a = brief.approval || { state: 'not_started' };
  if (a.state === 'approved') bad(`the brief is approved already, as version ${a.approved_version}`);
  const done = Math.max(0, ...(a.rounds || []).map((r) => r.n));
  if (outcome.round !== done + 1) bad(`it is the outcome of round ${outcome.round}, and the brief's next round is ${done + 1}: it was decided on what the brief held before, or it is in already`);
  const d = outcome.decision;
  const version = parseVersion(brief, d.version);
  if (!version) bad(`the brief has no version ${d.version}`);
  if (a.chosen_direction && version.direction !== a.chosen_direction) bad(`the brief's chosen direction is ${a.chosen_direction}, and the decision is on ${d.version}`);
  // The version decided on is the newest one, as the round showed it.
  const newest = a.chosen_direction ? (roundsOf(brief, a.chosen_direction).at(-1)?.version ?? a.chosen_direction) : version.direction;
  if (d.version !== newest) bad(`the decision is on ${d.version}, and the newest version of that direction is ${newest}`);
  const decider = (brief.stakeholders || []).find((s) => s.id === d.by);
  if (!decider?.is_decider) bad(`${d.by} is not the brief's decision-maker`);

  const next = structuredClone(brief);
  const approval = next.approval = { ...structuredClone(a) };
  if (d.kind === 'next_round') {
    if (!outcome.changes.length) bad('it accepts no change; a version kept as it is, is approved');
    approval.state = 'direction_chosen';
    approval.chosen_direction = version.direction;
    approval.rounds = [...(approval.rounds || []), { n: outcome.round, version: `${version.direction}-r${outcome.round}`, changes: outcome.changes.map((c) => ({ ...c })) }];
    // The version this makes must build: a change on top of something else, or on a locked
    // setting, stops here and not at the next build.
    versionOf(next, `${version.direction}-r${outcome.round}`);
    if (next.status === 'ready') next.status = 'directions_shown';
    return { brief: next, version: `${version.direction}-r${outcome.round}` };
  }
  if (d.kind === 'approved') {
    if (!d.viewed?.desktop || !d.viewed?.phone) bad('the version was not seen at both widths');
    if (!d.checks?.must_haves_met || !d.checks?.must_nots_clear || !d.checks?.proof_confirmed) bad('its checks do not all hold');
    // The account that pressed is the decision-maker's own. A brief that knows their account
    // already must know this one; one that does not, learns it here.
    if (decider.account && decider.account !== d.account) bad(`the approval came from ${d.account}, and the decision-maker's own account is ${decider.account}`);
    const who = next.stakeholders.find((s) => s.id === d.by);
    if (!who.account) who.account = d.account;
    Object.assign(approval, {
      state: 'approved',
      chosen_direction: version.direction,
      approved_version: d.version,
      approved_by: d.by,
      approved_at: d.at.replace(/\.\d+Z$/, 'Z'),
      viewed: { desktop: true, phone: true },
      checks: { must_haves_met: true, must_nots_clear: true, proof_confirmed: true },
      approved_account: d.account,
      statement: d.statement,
      ...(d.human_checks?.length ? { human_checks: d.human_checks.map((h) => ({ rule: h.rule, by: h.by, at: h.at })) } : {}),
    });
    next.status = 'approved';
    return { brief: next, version: d.version };
  }
  return bad(`it decides nothing this knows: ${d.kind}`);
}
