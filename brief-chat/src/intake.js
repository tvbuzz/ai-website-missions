// An intake: one client's brief, from one person or from several, each in their own
// conversation. It is set up with its decision-maker named, as the merge rules require before
// anyone answers. The decision-maker may then invite the others, and withdraw them. Each person
// gets an invitation of their own, which they type once on the sign-in page (signin.js); there
// it is swapped for a code only they have seen. The sign-in names the intake and the person,
// and nothing a request says can name another.
import crypto from 'node:crypto';
import { newInterview, startView, answer, revisit, draft, finish, handInAsItStands } from './interview.js';
import { takePaste, cleanPaste } from './paste.js';
import { READING_RULES, OUTPUT_SHAPE, readingGuide, ReaderError } from './reader.js';
import { merge } from './merge.js';
import { WORKING_DAYS, workingDaysBetween, deadline } from './days.js';
import { clean, idPart, fold, InputError, LIMITS } from './text.js';
import { newCode, MAX_PEOPLE, StoreError } from './store.js';
import { tokenTable } from '../../core/foundation/load.js';
import { logoAsk, logoHeard, chosenLogo } from './logo.js';
import { cannotBuildNotice, DECIDER_HOW } from './cannot-build.js';

const tokens = tokenTable();

export function createIntake(store, { label, deciderRole, today, testData = false }) {
  const name = clean(label, LIMITS.word);
  const role = clean(deciderRole, LIMITS.word);
  if (!name || !role) throw new InputError('An intake needs a label and the decision-maker\'s job');
  const id = `${idPart(name, 30)}-${crypto.randomBytes(3).toString('hex')}`;
  const intake = { id, label: name, created_at: today, test_data: Boolean(testData), people: [], decisions: {}, opened: {}, log: [] };
  const code = addPerson(intake, { role, isDecider: true, today });
  store.create(intake);
  store.addCode(code.code, { intake: id, person: code.person });
  return { intake: id, person: code.person, code: code.code };
}

function addPerson(intake, { role, isDecider, today }) {
  if (intake.people.length >= MAX_PEOPLE) throw new InputError(`An intake takes ${MAX_PEOPLE} people at most`);
  const id = `s${intake.people.length + 1}`;
  intake.people.push({ id, role, invited_as: role, is_decider: isDecider, invited_at: today, status: 'invited', interview: newInterview() });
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
    invitation: out.code,
    how: 'Give this invitation to that person yourself, outside this chat if you can. When they connect their own assistant to this server, the sign-in page asks for it; it works once, and then they get a code of their own. Do not use it yourself: once used, it is spent, and the board shows each sign-in. They answer alone; nobody sees their answers until everyone has answered or five working days have passed. This server sends nothing to anyone.',
    passed_over_on: deadline(today),
  };
}

const person = (intake, id) => {
  const p = intake.people.find((x) => x.id === id);
  if (!p) throw new StoreError('no_person', 'This sign-in no longer names anyone in this intake');
  if (p.status === 'withdrawn') throw new StoreError('withdrawn', 'The decision-maker has withdrawn this person from the brief. Nothing more is needed from them.');
  return p;
};

// The decision-maker takes a colleague off the brief: their invitation and code stop working,
// every assistant they connected is cut off, and nobody waits for them. What they said is
// kept on record in the intake, and is not merged.
export async function withdraw(store, grant, { who }, today, signIn) {
  const w = clean(who, LIMITS.word);
  if (!w) throw new InputError('Say whom to withdraw, by the job they were invited as.');
  const out = await store.update(grant.intake, (intake) => {
    const me = person(intake, grant.person);
    if (!me.is_decider) throw new InputError('Only the decision-maker can withdraw people from this brief.');
    const live = intake.people.filter((p) => !p.is_decider && p.status !== 'withdrawn');
    const hit = live.filter((p) => [p.invited_as, p.role].some((r) => r && fold(r) === fold(w)));
    if (hit.length !== 1) throw new InputError(hit.length ? `More than one person was invited as ${w}; nobody was withdrawn.` : `Nobody still on this brief was invited as "${w}". They are: ${live.map((p) => p.invited_as || p.role).join(', ') || 'nobody'}.`);
    const p = hit[0];
    p.status = 'withdrawn';
    p.withdrawn_at = today;
    intake.log.push({ at: today, what: `${me.id} withdrew ${p.id}` });
    return { id: p.id, role: p.invited_as || p.role };
  });
  store.withdraw(grant.intake, out.id);
  signIn?.revokePerson(grant.intake, out.id);
  return { withdrawn: out.role, how: 'Their invitation and own code no longer work, and any assistant they connected is cut off. Nobody waits for them now. To ask them again, invite them afresh: they start from the first question.' };
}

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
    if (step === 'answer') {
      const r = answer(p.interview, input, ctx);
      // Question 7 heard whether there is a logo; the file itself comes through send_logo.
      const ask = input.question === 7 && !r.follow_up ? logoAsk(p) : null;
      return ask ? { ...r, logo_file: ask } : r;
    }
    if (step === 'revisit') return revisit(p.interview, input.question, ctx);
    if (step === 'draft') return { ...draft(p.interview, ctx), logo: logoHeard(p) };
    if (step === 'finish' || step === 'hand_in') {
      const made = step === 'finish' ? finish(p.interview, input, ctx) : handInAsItStands(p.interview, ctx);
      p.brief = made.brief;
      // The job they gave is kept beside the one they were invited as, never in its place.
      p.role = made.brief.stakeholders[0].role;
      p.invited_as ??= p.role;
      p.lens = made.brief.stakeholders[0].lens;
      p.answered_at = today;
      p.status = p.status === 'passed_over' ? 'answered_late' : 'answered';
      intake.log.push({ at: today, what: step === 'finish' ? `${p.id} handed in their brief` : `the team handed in ${p.id}'s pasted brief as it stands; not in it and not asked: ${made.skipped.join(', ') || 'nothing'}` });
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

// ---- a brief that already exists, pasted in -------------------------------------------------------
// The person's own assistant reads it (answers given), or this server's reader does (none given,
// and a reader set up). With neither, the reply says how to read it, and nothing is stored.
// The reader is called outside the intake's lock: reading takes time, and others may answer.
export async function pasteStep(store, grant, today, input, reader, by = 'assistant') {
  const text = cleanPaste(input.text);
  let reading = input.answers != null ? { answers: input.answers, key_messages: input.key_messages, set_aside: input.set_aside } : null;
  if (!reading) {
    const intake = store.read(grant.intake);
    const p = person(intake, grant.person);
    if (p.interview.finished_at) throw new InputError('This brief has been handed in already; a paste can\'t change it now.');
    if (!reader) {
      return {
        stored: false,
        read_it_yourself: { rules: READING_RULES, answer_with: OUTPUT_SHAPE, questions: readingGuide() },
        next_step: 'Read the pasted brief into the questions\' fields by these rules, then call paste_my_brief again with the same text, word for word, and your reading under answers. Nothing was stored yet.',
      };
    }
    try {
      const out = await reader(text);
      reading = { answers: out?.answers, key_messages: out?.key_messages, set_aside: out?.set_aside };
    } catch (e) {
      if (e instanceof ReaderError) throw new InputError(e.message);
      throw new InputError('The brief could not be read just now. Nothing was stored. Try again later, or answer the questions in the chat.');
    }
    by = 'reader';
  }
  return store.update(grant.intake, (intake) => {
    tick(intake, today);
    const p = person(intake, grant.person);
    const ctx = ctxFor(intake, p, today);
    const view = takePaste(p.interview, { text, ...reading }, ctx, { by });
    intake.log.push({ at: today, what: `${p.id} pasted a brief (${text.length} characters, read by ${by === 'reader' ? 'the server\'s reader' : 'their assistant'})` });
    // A pasted brief can't carry a file: when it does not say there is no logo, the file is asked for.
    const ask = logoAsk(p);
    return { stored: true, ...view, ...(ask ? { logo_file: ask } : {}) };
  });
}

// For the team: a person whose brief came in pasted, by email or otherwise, added by job. Returns
// their code, which signs their own assistant in to answer what their brief left open.
export async function addPastedPerson(store, intakeId, { role }, today) {
  const r = clean(role, LIMITS.word);
  if (!r) throw new InputError('Say the person\'s job: a title, not a name.');
  const out = await store.update(intakeId, (intake) => addPerson(intake, { role: r, isDecider: false, today }));
  store.addCode(out.code, { intake: intakeId, person: out.person });
  return out;
}

// A site one person likes and another would turn down: shown beside the board, with each side's
// reasons in their words. It is no card: nothing waits on it, and the designer reads both.
export function sitesBothWays(people) {
  // One site, by its address or by its name: either in common is the same site.
  const keys = (r) => {
    const out = [];
    if (r.url) { try { out.push(new URL(r.url).hostname.replace(/^www\./, '')); } catch { /* words */ } }
    if (r.name) out.push(fold(r.name));
    return out;
  };
  const roleOf = (p) => p.role || p.invited_as || p.id;
  const out = [];
  const said = people.filter((p) => p.brief && ['answered', 'answered_late'].includes(p.status));
  for (const a of said) for (const like of a.brief.references.liked) {
    const k = keys(like);
    if (!k.length) continue;
    for (const b of said) {
      if (b === a) continue;
      for (const dis of b.brief.references.disliked) {
        if (!keys(dis).some((x) => k.includes(x))) continue;
        out.push({ site: like.name || like.url || dis.name || dis.url, liked_by: roleOf(a), because: like.because.map((x) => x.note), turned_down_by: roleOf(b), because_not: dis.because.map((x) => x.note) });
      }
    }
  }
  return out;
}

// ---- the whole intake: who has answered, the board, and the merged brief ----------------------------
export function mergedOf(intake, today) {
  const people = intake.people.filter((p) => p.status !== 'withdrawn');
  const decider = people.find((p) => p.is_decider);
  const waiting = people.filter((p) => p.status === 'invited');
  if (!decider || decider.status !== 'answered' || waiting.length) return null;
  // A disagreement exists from the day the last brief it waited for came in, or its writer was
  // passed over: its time limit runs from then, whether or not anyone has looked yet.
  const since = people.map((p) => (p.status === 'passed_over' ? p.passed_over_at : p.answered_at)).filter(Boolean).sort().pop() || today;
  return merge({ people: people.map(({ interview, sign_ins, ...p }) => p), decisions: intake.decisions, opened: intake.opened, today, since: since < today ? since : today, intakeId: intake.id, testData: intake.test_data, tokens });
}

export async function status(store, grant, today) {
  return store.update(grant.intake, (intake) => {
    tick(intake, today);
    const me = person(intake, grant.person);
    const people = intake.people.map((p) => ({
      who: p.role, ...(p.invited_as && fold(p.invited_as) !== fold(p.role) ? { invited_as: p.invited_as } : {}), ...(p.id === me.id ? { you: true } : {}), approves: p.is_decider,
      state: { invited: Object.keys(p.interview.answers).length ? `answering: question ${Math.min(p.interview.current, 13)} of 13` : 'not started', answered: 'handed in', passed_over: 'passed over: silent for five working days', answered_late: 'handed in late', withdrawn: 'withdrawn by the decision-maker' }[p.status],
      ...(p.status === 'invited' && !p.is_decider ? { passed_over_on: deadline(p.invited_at) } : {}),
      // Each sign-in, and through which assistant: an invitation used by someone else shows here.
      ...(me.is_decider || p.id === me.id ? { signed_in: (p.sign_ins || []).map((x) => `${x.at}, through ${x.through}`) } : {}),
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
      board: allIn ? m.board.map(({ key, may_settle, lens_owner, overrulable, ...card }) => ({ ...card, ...(card.state === 'open' || overrulable ? { you_may_settle: may_settle.includes(me.id) } : {}) })) : [],
      // Rules in words can't be compared by a program: the decision-maker reads them before any
      // direction is made.
      ...(me.is_decider && m.rulesInWords.length ? { rules_in_words_to_read: m.rulesInWords } : {}),
      ...(me.is_decider && cannotBuildNotice(m.brief.must_haves) ? { cannot_build: cannotBuildNotice(m.brief.must_haves, { how: DECIDER_HOW }) } : {}),
      ...(m.brief.directions ? { directions: m.brief.directions.map((d) => ({ name: d.name, role: d.role, idea: d.organising_idea, first_five_seconds: d.first_five_seconds, ...(d.sets_aside ? { sets_aside: d.sets_aside } : {}), ...(d.risks ? { risks: d.risks } : {}) })) } : {}),
      ...(m.notes.length ? { notes: m.notes } : {}),
      ...(allIn && sitesBothWays(intake.people).length ? { sites_liked_and_turned_down: sitesBothWays(intake.people), about_these: 'One person likes a site another would turn down. It is no card and settles nothing: both views go to the designer, each in the person\'s words.' } : {}),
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
    if (c.state !== 'open' && !(c.overrulable && c.may_settle.includes(me.id))) throw new InputError(`Card ${card} is settled already.`);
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
  return { merged: m?.brief || null, own: intake.people.filter((p) => p.brief).map((p) => p.brief), board: m?.board || [], notes: m?.notes || [], sitesBothWays: m ? sitesBothWays(intake.people) : [], logo: chosenLogo(store, intake) };
}
