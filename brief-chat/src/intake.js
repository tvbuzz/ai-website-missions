// An intake: one client's brief, from one person or from several, each in their own
// conversation. It is set up with its decision-maker named, as the merge rules require before
// anyone answers. The decision-maker may then invite the others. Each person gets a code of
// their own, which is their sign-in here: it names the intake and the person, and nothing a
// request says can name another.
import crypto from 'node:crypto';
import { newInterview, startView, answer, revisit, draft, finish } from './interview.js';
import { merge } from './merge.js';
import { WORKING_DAYS, workingDaysBetween, deadline } from './days.js';
import { clean, slug, InputError, LIMITS } from './text.js';
import { newCode, MAX_PEOPLE, StoreError } from './store.js';
import { tokenTable } from '../../core/foundation/load.js';

const tokens = tokenTable();

export function createIntake(store, { label, deciderRole, today, testData = false }) {
  const name = clean(label, LIMITS.word);
  const role = clean(deciderRole, LIMITS.word);
  if (!name || !role) throw new InputError('An intake needs a label and the decision-maker\'s job');
  const id = `${slug(name, 30)}-${crypto.randomBytes(3).toString('hex')}`;
  const intake = { id, label: name, created_at: today, test_data: Boolean(testData), people: [], decisions: {}, opened: {}, log: [] };
  const code = addPerson(intake, { role, isDecider: true, today });
  store.create(intake);
  store.addCode(code.code, { intake: id, person: code.person });
  return { intake: id, person: code.person, code: code.code };
}

function addPerson(intake, { role, isDecider, today }) {
  if (intake.people.length >= MAX_PEOPLE) throw new InputError(`An intake takes ${MAX_PEOPLE} people at most`);
  const id = `s${intake.people.length + 1}`;
  intake.people.push({ id, role, is_decider: isDecider, invited_at: today, status: 'invited', interview: newInterview() });
  return { person: id, code: newCode() };
}

export async function invite(store, grant, { role }, today) {
  const r = clean(role, LIMITS.word);
  if (!r) throw new InputError('Say the new person\'s job: a title, not a name.');
  const out = await store.update(grant.intake, (intake) => {
    const me = person(intake, grant.person);
    if (!me.is_decider) throw new InputError('Only the decision-maker can invite people to this brief.');
    return addPerson(intake, { role: r, isDecider: false, today });
  });
  store.addCode(out.code, { intake: grant.intake, person: out.person });
  return {
    invited: { role: r, as: out.person },
    code: out.code,
    how: 'Give this code to that person yourself. In their own assistant they connect to this server with it, and answer alone; nobody sees their answers until everyone has answered or five working days have passed. This server sends nothing to anyone.',
    passed_over_on: deadline(today),
  };
}

const person = (intake, id) => {
  const p = intake.people.find((x) => x.id === id);
  if (!p) throw new StoreError('no_person', 'This code no longer names anyone in this intake');
  return p;
};

// Time: a person invited and silent for five working days is passed over (never the
// decision-maker: the work waits for them). A brief that comes after that is a late one.
export function tick(intake, today) {
  for (const p of intake.people) {
    if (p.status === 'invited' && !p.is_decider && workingDaysBetween(p.invited_at, today) >= WORKING_DAYS) {
      p.status = 'passed_over';
      p.passed_over_at = deadline(p.invited_at);
    }
  }
}

function ctxFor(intake, p, today) {
  const decider = intake.people.find((x) => x.is_decider);
  const q1 = p.interview.answers[1]?.value;
  return {
    today, now: new Date().toISOString(), personId: p.id, role: p.interview.answers[2]?.value?.role || p.role, isDecider: p.is_decider,
    deciderRole: decider?.role, company: q1?.name, hasSite: Boolean(q1?.current_site), intakeLabel: intake.label, testData: intake.test_data,
  };
}

// ---- one person's own interview -----------------------------------------------------------------
export async function interviewStep(store, grant, today, step, input = {}) {
  return store.update(grant.intake, (intake) => {
    tick(intake, today);
    const p = person(intake, grant.person);
    const ctx = ctxFor(intake, p, today);
    if (step === 'start') return startView(p.interview, ctx);
    if (step === 'answer') { const r = answer(p.interview, input, ctx); return r; }
    if (step === 'revisit') return revisit(p.interview, input.question, ctx);
    if (step === 'draft') return draft(p.interview, ctx);
    if (step === 'finish') {
      const made = finish(p.interview, input, ctx);
      p.brief = made.brief;
      p.role = made.brief.stakeholders[0].role;
      p.lens = made.brief.stakeholders[0].lens;
      p.answered_at = today;
      p.status = p.status === 'passed_over' ? 'answered_late' : 'answered';
      intake.log.push({ at: today, what: `${p.id} handed in their brief` });
      return {
        handed_in: true,
        ...(p.status === 'answered_late' ? { late: 'This brief came after the five working days had run out. It is kept and compared; it reopens a settled point only if the decision-maker agrees.' } : {}),
        ...(made.notes.length ? { left_out: made.notes } : {}),
        ...(made.mainWithView < 4 ? { thin: 'Few of the main look settings are this person\'s own view; they will be shown as choices in the directions.' } : {}),
        next_step: p.is_decider ? 'Call intake_status to see who else has answered.' : 'Nothing more is needed from them. They may call intake_status later to see the board once everyone has answered.',
      };
    }
    throw new Error(`unknown step ${step}`);
  });
}

// ---- the whole intake: who has answered, the board, and the merged brief ----------------------------
export function mergedOf(intake, today) {
  const decider = intake.people.find((p) => p.is_decider);
  const waiting = intake.people.filter((p) => p.status === 'invited');
  if (!decider || decider.status !== 'answered' || waiting.length) return null;
  // A disagreement exists from the day the last brief it waited for came in, or its writer was
  // passed over: its time limit runs from then, whether or not anyone has looked yet.
  const since = intake.people.map((p) => (p.status === 'passed_over' ? p.passed_over_at : p.answered_at)).filter(Boolean).sort().pop() || today;
  return merge({ people: intake.people.map(({ interview, ...p }) => p), decisions: intake.decisions, opened: intake.opened, today, since: since < today ? since : today, intakeId: intake.id, testData: intake.test_data, tokens });
}

export async function status(store, grant, today) {
  return store.update(grant.intake, (intake) => {
    tick(intake, today);
    const me = person(intake, grant.person);
    const people = intake.people.map((p) => ({
      who: p.role, ...(p.id === me.id ? { you: true } : {}), approves: p.is_decider,
      state: { invited: Object.keys(p.interview.answers).length ? `answering: question ${Math.min(p.interview.current, 13)} of 13` : 'not started', answered: 'handed in', passed_over: 'passed over: silent for five working days', answered_late: 'handed in late' }[p.status],
      ...(p.status === 'invited' && !p.is_decider ? { passed_over_on: deadline(p.invited_at) } : {}),
    }));
    const m = mergedOf(intake, today);
    if (!m) {
      const decider = intake.people.find((p) => p.is_decider);
      return { people, merged: false, why: decider.status !== 'answered' ? 'The decision-maker hasn\'t handed in their own brief yet; the work waits for them.' : 'Waiting for the others to answer, or for five working days to pass.' };
    }
    const allIn = intake.people.every((p) => p.status !== 'invited');
    return {
      people,
      merged: true,
      state: m.brief.status === 'ready' ? 'ready: nothing is left open, and the directions are made' : 'disagreements to settle',
      board: allIn ? m.board.map(({ key, may_settle, lens_owner, ...card }) => ({ ...card, ...(card.state === 'open' ? { you_may_settle: may_settle.includes(me.id) } : {}) })) : [],
      ...(m.brief.directions ? { directions: m.brief.directions.map((d) => ({ name: d.name, role: d.role, idea: d.organising_idea, first_five_seconds: d.first_five_seconds, ...(d.sets_aside ? { sets_aside: d.sets_aside } : {}), ...(d.risks ? { risks: d.risks } : {}) })) } : {}),
      ...(m.notes.length ? { notes: m.notes } : {}),
      how: 'Show each open card as its question, each side with who holds it, how strongly and why, and who settles it. Nobody votes. The person who may settle a card does so with settle_disagreement.',
    };
  });
}

export async function settle(store, grant, today, { card, value, reason }) {
  return store.update(grant.intake, (intake) => {
    tick(intake, today);
    const me = person(intake, grant.person);
    const m = mergedOf(intake, today);
    if (!m) throw new InputError('There is nothing to settle yet: not everyone has answered.');
    const c = m.board.find((x) => x.card === card);
    if (!c) throw new InputError(`There is no card ${clean(String(card), 10)}. The cards are: ${m.board.map((x) => x.card).join(', ') || 'none'}`);
    if (c.kind === 'pure_taste') throw new InputError('Nobody settles a question of pure taste in words: each direction takes one side, and choosing a direction settles it.');
    if (c.state !== 'open') throw new InputError(`Card ${card} is settled already.`);
    if (!c.may_settle.includes(me.id)) throw new InputError(c.kind === 'fact' ? 'This is a question of fact: the person whose field it is settles it, or the decision-maker.' : 'Only the decision-maker settles this card.');
    const record = m.brief.conflicts.find((x) => x.id === card);
    const side = record.positions.find((x) => JSON.stringify(x.value) === JSON.stringify(value));
    if (!side) throw new InputError(`The value must be one that a side asked for: ${record.positions.map((x) => JSON.stringify(x.value)).join(' or ')}. Nothing in between.`);
    const why = clean(reason, LIMITS.sentence);
    let method;
    if (record.kind === 'fact') method = c.lens_owner === me.id ? 'lens_owner' : 'decider';
    else if (record.kind === 'audience_answerable') {
      method = JSON.stringify(record.recommendation?.value) === JSON.stringify(value) ? 'audience_evidence' : 'decider';
      if (method === 'decider' && !why) throw new InputError('Overruling the recommendation needs a reason, in the decision-maker\'s words.');
    } else method = 'decider';
    intake.decisions[c.key] = { value, by: me.id, method, at: today, ...(why ? { reason: why } : {}) };
    intake.log.push({ at: today, what: `${me.id} settled ${c.key}` });
    const after = mergedOf(intake, today);
    return { settled: card, value, how: method, open_left: after.board.filter((x) => x.state === 'open').map((x) => x.card), state: after.brief.status };
  });
}

// For the team: the merged brief and each person's own, as files the generator and the merge
// check read.
export function exportBriefs(store, intakeId, today) {
  const intake = store.read(intakeId);
  tick(intake, today);
  const m = mergedOf(intake, today);
  return { merged: m?.brief || null, own: intake.people.filter((p) => p.brief).map((p) => p.brief), board: m?.board || [], notes: m?.notes || [] };
}
