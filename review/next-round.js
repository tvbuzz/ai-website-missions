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
//
// The decision is the brief's decision-maker's, or of the person it moved to in the round: handed
// over by the decision-maker, or named by the account holder once the one named had been silent
// for five working days. The outcome lists each move; each is checked here, from the brief's
// decision-maker to the one who decided, and the brief then names that person to decide.
import { BuildError } from '../core/foundation/util.js';
import { validate } from '../core/foundation/load.js';
import { parseVersion, roundsOf, versionOf } from '../core/theme/versions.js';
import { OUTCOME_FORMAT } from './src/outcome.js';
import { workingDaysAfter } from './src/days.js';

const seconds = (iso) => Math.floor(Date.parse(iso) / 1000);

// The brief written back must hold to the brief's format, or no build reads it again: a brief
// that cannot be read stops every build of the site, the one live included. One case the format
// rules out is said in words: a brief with a single direction may be "directions_shown" or
// "approved" only where that direction says it is the only one (only_one). The merge says so
// where everyone who spoke agreed on so much that nothing they left free puts a second together
// differently enough; it makes two everywhere else. A single direction that does not say so (one
// cut by hand, or one whose second could not be made for another reason) is refused, and nothing
// is written.
function held(next, version, bad) {
  const dirs = next.directions || [];
  if (dirs.length < 2 && !dirs[0]?.only_one && ['directions_shown', 'approved'].includes(next.status)) {
    bad(`the brief has a single direction that does not say it is the only one, and the brief's format asks for two or more once a version has been chosen or approved (brief.schema.json: directions, when the status is "${next.status}"). The merge makes one alone, and says why on it (only_one), only where everyone who spoke agreed on so much that nothing they left free puts a second together differently enough. Nothing is written`);
  }
  const faults = validate('brief.schema.json', next, 'brief.json');
  if (faults.length) bad(`the brief it would write does not hold to the brief's format: ${faults.join('; ')}. Nothing is written`);
  return { brief: next, version };
}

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
  // From the brief's decision-maker to the one who decided, one move at a time.
  if (!['opening', 'named'].includes(d.link)) bad(`the decision came from a link the account holder gave in place of ${d.by}'s own (${d.link ?? 'its origin not recorded'}), which does not decide`);
  const stakeholder = (id) => (brief.stakeholders || []).find((s) => s.id === id);
  const moves = d.moves ?? [];
  let holder = (brief.stakeholders || []).find((s) => s.is_decider)?.id;
  let since = null; // when the decision came to the present holder by a move in the round
  for (const m of moves) {
    if (m.from !== holder) bad(`the decision moved from ${m.from}, and at that point the decision-maker was ${holder}`);
    if (!stakeholder(m.to)) bad(`the decision moved to ${m.to}, who is not one of the brief's people`);
    if (stakeholder(m.to).status === 'passed_over') bad(`the decision moved to ${m.to}, whom the brief passed over`);
    if (m.how === 'named') {
      if (!m.silent_since || seconds(m.at) < workingDaysAfter(seconds(m.silent_since))) bad(`${m.to} was named to decide before ${m.from} had been silent for five working days`);
      // A move is the receiver's act: their silence cannot have begun before it.
      if (since != null && seconds(m.silent_since) < seconds(since)) bad(`${m.to} was named to decide while ${m.from} had held the decision only since ${since}, so ${m.from}'s silence cannot have begun at ${m.silent_since}`);
    } else if (m.how !== 'hand_over') bad(`the decision moved in a way this does not know: ${m.how}`);
    holder = m.to;
    since = m.at;
  }
  if (d.by !== holder) bad(`${d.by} is not the brief's decision-maker${moves.length ? `: the decision moved to ${holder}` : ''}`);
  // A link given with a naming decides only for a person the account holder named under the five-day rule.
  if (d.link === 'named' && !moves.some((m) => m.how === 'named' && m.to === d.by)) bad(`${d.by} decided from a link given with a naming, but the decision did not come to them that way`);
  const decider = stakeholder(d.by);

  const next = structuredClone(brief);
  // The brief names the one who decided as its decision-maker from now on.
  if (moves.length) for (const s of next.stakeholders) s.is_decider = s.id === d.by;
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
    return held(next, `${version.direction}-r${outcome.round}`, bad);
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
    return held(next, d.version, bad);
  }
  return bad(`it decides nothing this knows: ${d.kind}`);
}
