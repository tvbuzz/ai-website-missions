// What a round hands to the next build, once the decision-maker has decided.
//
//   next_round   the version to work from, and each accepted change, in the brief's own form
//                for a round's changes: { setting, from, to, what, asked_by, problem }. A
//                change the build makes names its setting; one a person makes (new words, a
//                picture, a point the brief must reopen) names none, and is a record.
//   approved     the version approved as it is, with what the brief's approval keeps: who,
//                from which link, when, the two widths it was seen at, the checks, the ticks
//                a person gave, and the sentence they approved with.
//
// Both carry the choice made for each must-have no site here can have (`cannot_build`), with the
// round it was made in: the brief keeps it, and a choice made in one round holds in the next until
// the decision-maker changes it.
//
// Both say how the person who decided came to decide: `link` is where their link came from
// (the round's opening, or the account holder's naming of a new decision-maker), and `moves`
// lists each time the decision moved in the round, so that the next build can follow it from
// the brief's decision-maker to the one who decided, and check each step.
//
// Both carry the decision-maker's answer to each fact the round listed as unconfirmed (`facts`):
// confirmed, corrected (with the words as they should stand) or dropped, who answered and when,
// and what the fact said when they answered. The next build follows them (next-round.js).
// And, where the round listed any, the answer to each fact the schema data lacks that only the
// company can give (`schema_facts`): what was given, or that there is none, who and when.
//
// Beside it: the changes kept for after approval, the declined ones, and the scores of everyone
// who handed in, so that the product can learn which settings people change most between the
// first look and the end.
import { SECTION_ORDER, moved } from './lines.js';
import { factsOutcome } from './facts.js';
import { schemaFactsOutcome } from './schema-facts.js';
import { ARRANGEMENT, STRUCTURE_POINTS, placeAdded, structurePoints } from './vocab.js';
import { choicesFor, LEAVE_OUT } from './cannot-build.js';

export const OUTCOME_FORMAT = 'review-outcome/1';
const day = (iso) => iso.slice(0, 10);

function said(line, roleOf) {
  const who = line.asked_by.map(roleOf).join(', ');
  return `${line.what} (asked by ${who}${line.late ? ', late' : ''})`;
}
// What the decision-maker chose between the two, where a line put back a change an earlier
// round accepted (lines.js): built, and marked in its words as a settlement, so that the next
// round's line that would put it back again is a reopening for the team (build.js reads it).
export const SETTLED = 'Settled by the decision-maker, between the two: ';
const problemOf = (line, roleOf) => line.comments.map((c) => `${roleOf(c.by)}: ${c.text}`).join(' · ').slice(0, 1200) || undefined;

// The decided version's must-haves we can't build, each with the choice made for it, and the
// round it was made in: a choice carried from an earlier round keeps that round's number.
function cannotOf(round, versionId, kind, by) {
  // An approval names the approved version's; a round sent on keeps every choice the round asked
  // for, from each version that could be chosen, once each. Only the choices of the one who
  // decided count, as at approval's gate: one written as the role moved is not theirs, and the
  // brief would refuse the whole outcome for it.
  const rules = kind === 'approved'
    ? round.def.versions.find((x) => x.id === versionId)?.checks?.cannot || []
    : [...new Map(round.def.versions.filter((x) => x.choosable).flatMap((x) => x.checks?.cannot || []).map((r) => [r.id, r])).values()];
  return rules.filter((r) => round.cannot?.[r.id]?.by === by && choicesFor(r).some((x) => x.id === round.cannot[r.id].choice)).map((r) => {
    const c = round.cannot[r.id];
    const picked = choicesFor(r).find((x) => x.id === c.choice);
    return { rule: r.id, text: r.text, kind: r.kind, what: r.what, why: r.why, choice: c.choice, ...(c.choice !== LEAVE_OUT && picked ? { instead: picked.text } : {}), by: c.by, at: day(new Date(c.at * 1000).toISOString()), round: c.from_round ?? round.n };
  });
}

export function outcomeOf(round, lines, decision) {
  const roleOf = (id) => round.people.find((p) => p.id === id)?.role ?? id;
  const answered = (a) => lines.filter((l) => round.answers[l.key]?.answer === a);
  const item = (l, extra = {}) => ({ ...extra, what: said(l, roleOf), asked_by: l.asked_by[0], ...(problemOf(l, roleOf) ? { problem: problemOf(l, roleOf) } : {}) });
  const changes = [];
  if (decision.kind === 'next_round') {
    const base = round.def.versions.find((v) => v.id === round.base);
    let order = base.section_order || [];
    const accepted = answered('accept');
    // The order lines each work on what the one before left: leaving out first, then adding,
    // then moving; within each, what the decision-maker settled between two first.
    const step = (l) => (l.op.drop ? 0 : l.op.add ? 1 : 2);
    const builds = (l) => l.settles || (!l.reopens.length && !l.breaks.length);
    const orderLines = accepted.filter((l) => l.kind === 'order' && builds(l))
      .sort((a, b) => step(a) - step(b) || Number(Boolean(b.settles)) - Number(Boolean(a.settles)));
    // A version keeps its identity: past its limit of structural points, what is accepted is a
    // record for a person, never built (the store lets only one of two such lines be accepted;
    // this holds whatever reached here).
    const looks = { ...(base.looks || {}) };
    const keyOf = Object.fromEntries(Object.entries(ARRANGEMENT).map(([k, a]) => [a.setting, k]));
    const within = (l) => {
      const next = { ...looks };
      for (const c of l.changes) if (keyOf[c.setting]) next[keyOf[c.setting]] = c.to;
      const ord = l.kind === 'order' && l.op.add ? placeAdded(order, l.op.add, l.op.where) : order;
      const after = structurePoints(base.origin, next, ord).length;
      if (after > STRUCTURE_POINTS && after > structurePoints(base.origin, looks, order).length) return false;
      Object.assign(looks, next);
      return true;
    };
    const settled = (l, c) => { if (l.settles) c.what = `${SETTLED}${c.what}`; return c; };
    for (const l of accepted) {
      if (!builds(l)) {
        changes.push(item(l, {}));
        changes.at(-1).what = `Reopen, with the decision-maker's agreement: ${[...l.reopens, ...l.breaks.map((b) => `the ${b.list === 'must_have' ? 'must-have' : 'must-not'} "${b.text}"`)].join('; ')}. Asked: ${changes.at(-1).what}`;
        continue;
      }
      if (l.kind === 'order') continue;
      if (!l.changes.length) { changes.push(item(l)); continue; }
      if (!within(l)) { changes.push(item(l)); changes.at(-1).what = `Kept for a person, past the version's limit of structural changes: ${changes.at(-1).what}`; continue; }
      for (const c of l.changes) changes.push(settled(l, item(l, { setting: c.setting, from: c.from, to: c.to })));
    }
    // The moves work on what the one before left, so a later move can swap back the two parts
    // a settlement of this round just put in order: that one is kept for a person, not built,
    // or the two would cancel out and come back next round.
    const swapped = (l) => (l.op.move ? [l.op.move, order[order.indexOf(l.op.move) + l.op.by]].sort().join() : null);
    const settledNow = new Set();
    for (const l of orderLines) {
      if (l.op.add && !within(l)) { changes.push(item(l)); changes.at(-1).what = `Kept for a person, past the version's limit of structural changes: ${changes.at(-1).what}`; continue; }
      const to = l.op.drop ? order.filter((s) => s !== l.op.drop) : l.op.add ? placeAdded(order, l.op.add, l.op.where) : moved(order, l.op.move, l.op.by);
      if (to.join() === order.join()) continue;
      const pair = swapped(l);
      if (!l.settles && pair && settledNow.has(pair)) { changes.push(item(l)); changes.at(-1).what = `Kept for a person, as it would put back what the decision-maker settled in this round: ${changes.at(-1).what}`; continue; }
      if (l.settles && pair) settledNow.add(pair);
      changes.push(settled(l, item(l, { setting: SECTION_ORDER, from: order, to })));
      order = to;
    }
  }
  const brief = (l) => ({ key: l.key, what: said(l, roleOf), asked_by: l.asked_by, ...(l.comments.length ? { comments: l.comments } : {}) });
  return {
    format: OUTCOME_FORMAT,
    site: round.def.site,
    brief_id: round.def.brief_id,
    round: round.n,
    decision: {
      kind: decision.kind,
      by: decision.by,
      account: decision.account,
      link: decision.link,
      moves: round.moves ?? [],
      at: decision.at,
      version: decision.version,
      ...(decision.kind === 'approved' ? {
        viewed: { desktop: true, phone: true },
        checks: { must_haves_met: true, must_nots_clear: true, proof_confirmed: true },
        human_checks: round.ticks.filter((t) => t.version === decision.version).map((t) => ({ rule: t.rule, by: t.by, at: day(new Date(t.at * 1000).toISOString()) })),
        statement: decision.statement,
      } : {}),
      // Each must-have no site here can have, as the decision-maker chose for it: in an approval,
      // what the site does in its place, or that it is left out; on the way to the next round, the
      // choice the brief keeps, so that the next round starts from it and does not ask again.
      ...(cannotOf(round, decision.version, decision.kind, decision.by).length ? { cannot_build: cannotOf(round, decision.version, decision.kind, decision.by) } : {}),
    },
    changes,
    facts: factsOutcome(round),
    ...(schemaFactsOutcome(round).length ? { schema_facts: schemaFactsOutcome(round) } : {}),
    later: answered('later').map(brief),
    declined: answered('decline').map(brief),
    scores: round.scores.filter((s) => round.people.some((p) => p.id === s.by && p.handed_in_at != null)).map((s) => ({ by: s.by, version: s.version, score: s.score, ...(s.works ? { works: s.works } : {}), ...(s.turn_down ? { turn_down: s.turn_down } : {}) })),
  };
}
