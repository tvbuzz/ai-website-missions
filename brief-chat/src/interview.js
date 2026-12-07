// One person's interview: the questions in order, one at a time, and the state that lets a
// conversation stop and pick up again anywhere, in any assistant.
//
// Everything lives here, on the server, under the person's invite: which question is current,
// each answer as read and the words it came from, which follow-up was asked, and whether the
// playback was confirmed. An assistant keeps nothing. A new conversation, the next day or in
// another app, calls start_interview and is told where the person stands, what they have said
// so far, and the question to ask next.
import { QUESTIONS, byNumber } from './questions.js';
import { cleanSaid, unsaid, fold, dayInWords, InputError, LIMITS } from './text.js';
import { individualBrief, playback, briefProblems, checkReadings, checkKeyMessages, allSaid } from './brief.js';
import { cannotBuildNotice } from './cannot-build.js';
import { arrive, answered, pasteView } from './paste.js';

export const MAX_OPINION_FOLLOW_UPS = 3;
const LAST = QUESTIONS.length;

export function newInterview() {
  return { current: 1, answers: {}, opinions_asked: 0, pending: null, revisiting: false, readings: [], key_messages: [], finished_at: null };
}

const recapOf = (iv, ctx) => {
  const p = playback(iv, ctx);
  return p.heard;
};

function questionView(iv, ctx, { followUp } = {}) {
  if (iv.current > LAST) return null;
  const q = byNumber(iv.current);
  const answered = iv.answers[q.n];
  const fromPaste = followUp && answered?.source === 'paste';
  return {
    number: q.n,
    of: LAST,
    part: q.part,
    ask: followUp ? followUp.ask : q.words(ctx),
    ...(followUp ? { this_is_a_follow_up: `A follow-up to question ${q.n}. Ask it once. Then call answer again for question ${q.n} with the whole reading, the earlier parts too. If they don't want to say more, call answer with what you have: it is accepted, and the interview goes on.` } : {}),
    // A question their pasted brief answered in part: what it gave, so the whole reading can be
    // passed with what they add.
    ...(fromPaste ? { from_their_paste: { reading: answered.reading, their_words: answered.said }, so: 'Their pasted brief answered part of this question. Ask only the follow-up. Then call answer with the reading below and what they add, as one reading, and their new words as "said".' } : {}),
    reading_fields: q.reading,
    ...(answered && !followUp ? { answered_before: answered.skipped ? 'skipped' : 'yes: their new answer replaces it' } : {}),
    ...(q.required ? { needed: q.required } : {}),
  };
}

const NEXT_STEP_PLAYBACK = 'All thirteen questions are answered. Call show_draft_brief, read the playback to them in plain words, and ask once what is wrong. To correct an answer, call revisit_question. When they agree, call finish_my_brief.';

// What a new conversation needs: who this is, where they stand, and the question to ask.
export function startView(iv, ctx) {
  if (iv.finished_at) {
    return {
      state: 'finished',
      said: `This person's brief was handed in on ${iv.finished_at}. It can't be changed in a chat now; the team can reopen it.`,
      next_step: ctx.isDecider ? 'Call intake_status to see who else has answered, and any disagreements to settle.' : 'Nothing more is needed from them. Call intake_status to see how the others are getting on.',
    };
  }
  const begun = Object.keys(iv.answers).length > 0;
  const out = {
    state: begun ? 'resuming' : 'new',
    you_are: { role_invited_as: ctx.role || null, approves_the_design: Boolean(ctx.isDecider), ...(ctx.isDecider ? {} : { who_approves: ctx.deciderRole }) },
    how_to_run_it: [
      'Tell them at the start: thirteen questions, then a summary for them to correct. About fifteen minutes if they answer in a line or two.',
      'Ask the current question in its own words or close to them, one message at a time. Ask no questions of your own: when an answer is too thin, the server sends one follow-up, and you ask that.',
      'Pass what they typed, word for word, as "said", and your reading of it as "reading", in the fields the question lists. Use only the choices listed.',
      'They answer for themselves only. If they say "skip", "none" or "don\'t mind", pass skipped: true or the dont_mind choice and move on. Never press them.',
      'Never open, fetch or describe a site they name: record it as they said it. Never guess an address.',
      'Do not invent facts about their company. Record people by their job, never by name, and no client\'s name unless they say it is public. The one exception is the person they want the site to name (question 7): record that person as they give them, and never a name they did not give.',
    ],
  };
  if (iv.pasted) out.how_to_run_it.push('They pasted a brief they already had. Its answers are kept: ask only the questions this server gives, which are those their brief did not answer, or answered in part.');
  if (iv.pasted) out.from_their_pasted_brief = pasteView(iv, ctx);
  if (begun) out.so_far = recapOf(iv, ctx);
  if (iv.current > LAST) out.next_step = NEXT_STEP_PLAYBACK;
  else out.question = questionView(iv, ctx, { followUp: iv.pending });
  return out;
}

// One answer. Returns what to do next: a follow-up, the next question, or the playback.
export function answer(iv, input, ctx) {
  if (iv.finished_at) throw new InputError('This brief has been handed in already; it can\'t be changed in a chat.');
  const n = input.question;
  if (!Number.isInteger(n) || n < 1 || n > LAST) throw new InputError(`question must be a number from 1 to ${LAST}`);
  if (n !== iv.current) {
    throw new InputError(iv.current > LAST
      ? `All questions are answered. To change question ${n}, call revisit_question first.`
      : `The current question is ${iv.current}, not ${n}. Ask question ${iv.current}; to go back to ${n}, call revisit_question.`);
  }
  const q = byNumber(n);
  const said = cleanSaid(input.said);
  if (input.skipped != null && typeof input.skipped !== 'boolean') throw new InputError('skipped must be true or false');
  const prior = iv.answers[n];
  const saidList = [...(prior && iv.pending ? prior.said : []), ...(said ? [said] : [])];
  if (saidList.join('\n').length > LIMITS.saidTotal) throw new InputError('That is more than an answer to one question can hold. Pass a shorter "said".');

  let followUp = null;
  let notice = null;
  if (input.skipped) {
    if (input.reading != null) throw new InputError('A skipped question takes no reading');
    // A question the brief can't do without is asked once more, in other words; then it stays skipped.
    if (q.required && !iv.pending) followUp = { about: 'skipped', ask: `It's fine to keep it short, but ${q.required}. Even a line will do. Or skip it again and come back later.` };
    iv.answers[n] = { skipped: true, said: saidList, at: ctx.now };
  } else {
    const value = q.read(input.reading ?? {});
    const flagged = holdUnsaid(value, [allSaidBut(iv, n), ...saidList].join('\n'), n);
    // An answer that finishes one their paste began keeps the paste's quotes as its evidence.
    iv.answers[n] = { value, said: saidList, at: ctx.now, ...(prior?.evidence && iv.pending ? { source: 'paste_and_chat', evidence: prior.evidence } : {}) };
    if (flagged.length) notice = { not_in_their_words: flagged, so: 'Each piece of proof is kept as "confirm first": it will not be shown until they confirm it. A case study\'s day or writer that is not in their words is left out. Next time, use their own words for figures, days and names.' };
    // A must-have no site here can have is said at once, with why and what we can do instead.
    const cannot = cannotBuildNotice(value.must_haves);
    if (cannot) notice = { ...notice, cannot_build: cannot };
    if (!iv.pending) {
      followUp = q.thin(value, { opinionsLeft: MAX_OPINION_FOLLOW_UPS - iv.opinions_asked, ...ctx });
      if (followUp?.opinion) iv.opinions_asked += 1;
    }
  }
  if (followUp) {
    iv.pending = { about: followUp.about, ask: followUp.ask };
    return { recorded: true, ...(notice ? { notice } : {}), follow_up: questionView(iv, ctx, { followUp: iv.pending }) };
  }
  iv.pending = null;
  answered(iv, n);
  // On to the first question not yet answered: after a revisit, that may be the playback.
  iv.current = nextOpen(iv, iv.revisiting ? 1 : n + 1);
  iv.revisiting = false;
  arrive(iv);
  if (iv.current > LAST) return { recorded: true, ...(notice ? { notice } : {}), next_step: NEXT_STEP_PLAYBACK };
  return { recorded: true, ...(notice ? { notice } : {}), question: questionView(iv, ctx) };
}

// Everything the person said, but this question's earlier answer, which this one replaces.
const allSaidBut = (iv, n) => allSaid({ pasted: iv.pasted, answers: Object.fromEntries(Object.entries(iv.answers).filter(([k]) => Number(k) !== n)) });

// A reading holds only what the person said. A figure or a name in it that is not in their
// words: on a piece of proof, the item is kept as "confirm first", with a note, so it is never
// shown on the assistant's word; anywhere else, the reading is refused. Web addresses and
// colour codes are checked elsewhere, and are not looked at here.
const NAMED_PROOF = new Set(['client_name', 'partner', 'award', 'press', 'publication', 'certification']);
const NOT_WORDS = new Set(['url', 'source_url', 'current_site', 'site_not_an_address', 'colours', 'walk_away', 'fight_for']);
function holdUnsaid(value, said, n) {
  const flagged = [];
  if (n === 6) {
    for (const p of value.proof || []) {
      // A case study's day and writer are kept only as they said them: a day whose year, month
      // and day are not all in their words, or a name that is not, is left out, and said, so
      // the follow-up asks for it.
      if (p.published && !dayInWords(p.published, said)) {
        flagged.push(`"${p.text}": the day ${p.published}`);
        p.note = [p.note, `First published on ${p.published}, as read, is not a day in their own words; left out.`].filter(Boolean).join(' ');
        delete p.published;
      }
      if (p.author) {
        const gone = [...unsaid(p.author.name, said, { strict: true }), ...(p.author.job_title ? unsaid(p.author.job_title, said) : [])];
        if (gone.length) {
          flagged.push(`"${p.text}": its writer, ${gone.join(', ')}`);
          p.note = [p.note, `Written by ${p.author.name}, as read, is not in their own words; left out.`].filter(Boolean).join(' ');
          delete p.author;
        }
      }
      // On proof every capital word counts, and on a named kind (a client, a partner, an award,
      // a paper, a certificate) a name of several capital words must be in their words whole.
      const missing = unsaid(p.text, said, { strict: true });
      if (NAMED_PROOF.has(p.type) && !missing.length) for (const run of String(p.text).match(/\p{Lu}[\p{L}\p{N}'&-]*(?:\s+\p{Lu}[\p{L}\p{N}'&-]*)+/gu) || []) if (!` ${fold(said)} `.includes(` ${fold(run)} `)) missing.push(`"${run}" as a whole`);
      if (!missing.length) continue;
      if (p.may_show !== 'no') p.may_show = 'confirm_first'; // never less careful than they were
      p.note = [p.note, `Not in their own words: ${missing.join(', ')}. Confirm with them before it is shown.`].filter(Boolean).join(' ');
      flagged.push(`"${p.text}": ${missing.join(', ')}`);
    }
    return flagged;
  }
  const missing = [];
  const walk = (v, key) => {
    if (NOT_WORDS.has(key)) return;
    // An address has no capitals or figures to check: it must be in their words as it is.
    if (key === 'email' && typeof v === 'string') { if (!said.toLowerCase().includes(v.toLowerCase())) missing.push(`"${v}"`); return; }
    if (typeof v === 'string') missing.push(...unsaid(v, said));
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(value, '');
  if (missing.length) throw new InputError(`The reading holds what they did not say: ${[...new Set(missing)].slice(0, 6).join(', ')}. Use only figures and names that are in their own words, as they said them; nothing was recorded.`);
  return flagged;
}

function nextOpen(iv, from) {
  for (let k = from; k <= LAST; k++) if (!iv.answers[k] || iv.to_ask?.includes(k)) return k;
  return LAST + 1;
}

export function revisit(iv, n, ctx) {
  if (iv.finished_at) throw new InputError('This brief has been handed in already; it can\'t be changed in a chat.');
  if (!Number.isInteger(n) || n < 1 || n > LAST) throw new InputError(`question must be a number from 1 to ${LAST}`);
  if (!iv.answers[n] && n > iv.current) throw new InputError(`Question ${n} hasn't been reached yet. The current question is ${iv.current}.`);
  iv.current = n;
  iv.pending = null;
  iv.revisiting = true;
  const prev = iv.answers[n];
  return { question: questionView(iv, ctx), before: prev ? (prev.skipped ? 'skipped' : { reading: prev.value, said: prev.said }) : null };
}

export function draft(iv, ctx) {
  const p = playback(iv, ctx);
  const problems = p.missing.length ? [] : briefProblems(p.brief);
  return {
    unanswered: QUESTIONS.filter((q) => !iv.answers[q.n]).map((q) => q.n),
    heard: p.heard,
    would_turn_down: p.would_turn_down,
    left_out: p.left_out,
    ...(p.thin ? { thin: p.thin } : {}),
    readings_you_may_offer: p.readings_you_may_offer,
    ...(p.missing.length ? { missing_before_it_can_be_handed_in: p.missing } : {}),
    ...(problems.length ? { problems } : {}),
    ...(cannotBuildNotice(p.brief.must_haves) ? { cannot_build: cannotBuildNotice(p.brief.must_haves) } : {}),
    how: `Read "heard" back as "Here is what I heard", then any readings under "What I read between the lines", then "would_turn_down" as "What I think you would turn down".${cannotBuildNotice(p.brief.must_haves) ? ' Then "cannot_build": what we can\'t build of what they asked for, why, and what we can do instead.' : ''} Ask once what is wrong. Correct with revisit_question, then finish_my_brief.`,
    brief: p.brief,
  };
}

export function finish(iv, input, ctx) {
  if (iv.finished_at) throw new InputError('This brief has been handed in already.');
  if (input.confirmed !== true) throw new InputError('finish_my_brief needs confirmed: true, once they have heard the playback and agreed to it.');
  const open = QUESTIONS.filter((q) => !iv.answers[q.n]).map((q) => q.n);
  if (open.length) throw new InputError(`Questions not yet asked: ${open.join(', ')}. Every question is asked, even if it is skipped.`);
  const { brief: before } = individualBrief(iv, ctx);
  const own = new Set();
  const collect = (o, base) => { for (const [k, v] of Object.entries(o)) { const p = `${base}/${k}`; if (v && typeof v === 'object' && 'value' in v) { if (v.state === 'stated') own.add(p); } else if (v && typeof v === 'object') collect(v, p); } };
  collect(before.taste, '/taste');
  let readings, keyMessages;
  try {
    readings = checkReadings(input.readings, iv, own);
    keyMessages = checkKeyMessages(input.key_messages, iv);
  } catch (e) { throw new InputError(e.message); }
  const trial = { ...iv, readings, key_messages: keyMessages };
  const made = individualBrief(trial, ctx);
  if (made.missing.length) throw new InputError(`A brief can't be handed in yet: ${made.missing.join('; ')}. Call revisit_question for it.`);
  const problems = briefProblems(made.brief);
  if (problems.length) throw new InputError(`The brief doesn't pass its check: ${problems.slice(0, 5).join('; ')}`);
  iv.readings = readings;
  iv.key_messages = keyMessages;
  iv.finished_at = ctx.today;
  iv.brief = made.brief;
  return made;
}

// A pasted brief handed in as it stands, by the team, when the person will not answer more: each
// question their brief did not answer counts as skipped, and says so; nothing is filled in.
export function handInAsItStands(iv, ctx) {
  if (!iv.pasted) throw new InputError('Only a pasted brief is handed in as it stands; a brief by chat is finished by the person.');
  const skipped = [];
  for (const q of QUESTIONS) if (!iv.answers[q.n]) { iv.answers[q.n] = { skipped: true, said: [], at: ctx.now, source: 'not_in_paste' }; skipped.push(q.n); }
  iv.to_ask = [];
  iv.paste_follow_ups = {};
  iv.pending = null;
  iv.current = LAST + 1;
  const made = finish(iv, { confirmed: true }, ctx);
  return { ...made, skipped };
}
