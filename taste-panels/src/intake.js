// A panel gives its brief: each person, in their own conversation with their own assistant,
// through the brief interview's tools, as the brief-chat tests drive it (signed in, over the
// MCP handler). A person on the chat path answers question by question; one on the paste path
// pastes a brief they wrote, and answers in the chat what it left open. At the playback, the
// assistant offers what it read between the lines and the person agrees to what sounds like
// them. Then the decision-maker settles the board.
//
// The person's words come from the writer, the readings from the stand-in assistant. The
// decision of what sounds like them, at the playback and on the board, is the person's own,
// from their hidden taste: the one place here the taste is read, and only by its owner.
import { server, call } from '../../brief-chat/test/helpers.js';
import { createIntake, exportBriefs } from '../../brief-chat/src/intake.js';
import { said as sayAnswer, pasteOf, PASTE_LABELS } from './writer.js';
import { readAnswer } from './reader.js';
import { READERS } from './oracle.js';
import { fit, DIALS } from './taste.js';

const FACTS = new Set([1, 3, 4, 5, 6, 7, 10]);

// What one person says to a question, and what their assistant reads of it.
function turn(panel, person, n, again) {
  if (FACTS.has(n)) return { question: n, said: panel.facts[n].said, reading: panel.facts[n].reading };
  const said = sayAnswer(person, panel, n, again);
  if (said == null) return { question: n, said: 'skip', skipped: true };
  return { question: n, said, reading: readAnswer(n, said).reading };
}

// The paste, as the person's own assistant reads it: every value with the words it rests on.
function pasteAnswers(panel, person, text) {
  const answers = [];
  for (const n of [1, 3, 4, 5, 6, 7]) {
    const { said, reading } = panel.facts[n];
    answers.push({ question: n, reading, quotes: Object.fromEntries(Object.keys(reading).map((k) => [k, said])) });
  }
  for (const n of [8, 9, 11, 12, 13]) {
    const line = text.split('\n').find((l) => l.startsWith(`${PASTE_LABELS[n]}: `));
    if (!line) continue;
    const { reading, quotes } = readAnswer(n, line.slice(PASTE_LABELS[n].length + 2));
    answers.push({ question: n, reading, quotes });
  }
  return answers;
}

// Does this reading sound like them? A person agrees to a reading of a setting they don't mind,
// or one that sits well with what they like; they turn down one they would not live with.
const agrees = (person, r) => { const pref = person.taste[r.setting]; return !pref?.care || fit(r.setting, pref, r.value) >= 0.6; };

// The best side of a card for this person, by their own taste; else what the board recommends.
function sideFor(person, card) {
  const pref = person.taste[card.field];
  const sides = (card.sides || []).filter((s) => s.value !== undefined);
  if (pref?.care && DIALS[card.field] && sides.length) {
    const scored = sides.map((s) => ({ s, f: fit(card.field, pref, Array.isArray(s.value) ? s.value[0] : s.value) ?? 0 }));
    scored.sort((a, b) => b.f - a.f);
    return scored[0].s.value;
  }
  return card.recommended?.value ?? sides[0]?.value;
}

export async function giveBrief(panel, { reader = 'keyword', today = '2026-12-07' } = {}) {
  const srv = server();
  srv.clock.set(today);
  const decider = panel.people.find((p) => p.decides);
  const made = createIntake(srv.store, { label: panel.company, deciderRole: decider.role, today: srv.clock.today(), testData: true });
  const codes = { [decider.who]: made.code };
  for (const p of panel.people) if (p !== decider) codes[p.who] = (await call(srv.handle, made.code, 'invite_stakeholder', { role: p.role })).data.invitation;
  const record = { people: {}, board: [], settled: [] };

  for (const person of [decider, ...panel.people.filter((p) => p !== decider)]) {
    const code = codes[person.who];
    const mine = { path: person.path, turns: [], pasted: null, offered: [], agreed: [], declined: [] };
    record.people[person.who] = mine;
    if (person.path === 'paste') {
      const text = pasteOf(person, panel);
      const r = await call(srv.handle, code, 'paste_my_brief', { text, answers: pasteAnswers(panel, person, text) });
      if (!r.ok) throw new Error(`${panel.id}/${person.who}: the paste was refused: ${r.message}`);
      mine.pasted = { text, dropped: r.data.not_used ?? r.data.dropped ?? [], still_to_ask: r.data.still_to_ask ?? r.data.to_ask ?? null };
    }
    let again = null;
    let lastQ = null;
    for (let guard = 0; guard < 60; guard++) {
      const st = await call(srv.handle, code, 'start_interview');
      const q = st.data?.question;
      if (!q?.number) break;
      if (q.number !== lastQ) again = null;
      lastQ = q.number;
      const t = turn(panel, person, q.number, again);
      const a = await call(srv.handle, code, 'answer', t);
      if (!a.ok) throw new Error(`${panel.id}/${person.who}, question ${q.number}: ${a.message}`);
      mine.turns.push({ q: q.number, said: t.said, follow_up: a.data.follow_up ?? null });
      again = a.data.follow_up ?? null;
    }
    // The playback: what the assistant read between the lines, offered; the person agrees or not.
    const draft = await call(srv.handle, code, 'show_draft_brief');
    if (!draft.ok) throw new Error(`${panel.id}/${person.who}: no draft: ${draft.message}`);
    const open = new Set(Object.keys(draft.data.readings_you_may_offer?.settings || {}));
    const liked = mine.turns.filter((x) => x.q === 8).map((x) => x.said).join(' ') || (mine.pasted ? (mine.pasted.text.split('\n').find((l) => l.startsWith('Sites I like: ')) || '').slice(14) : '');
    const offered = READERS[reader](liked, open).slice(0, 6);
    mine.offered = offered;
    mine.agreed = offered.filter((r) => agrees(person, r));
    mine.declined = offered.filter((r) => !agrees(person, r));
    const fin = await call(srv.handle, code, 'finish_my_brief', { confirmed: true, ...(mine.agreed.length ? { readings: mine.agreed } : {}) });
    if (!fin.ok) throw new Error(`${panel.id}/${person.who}: the brief was not handed in: ${fin.message}`);
  }

  // The board: each person settles what is theirs to settle, the decision-maker last and most.
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (const person of [...panel.people.filter((p) => p !== decider), decider]) {
      const st = await call(srv.handle, codes[person.who], 'intake_status');
      for (const card of (st.data.board || []).filter((c) => c.state === 'open')) {
        const value = sideFor(person, card);
        if (value === undefined) continue;
        const r = await call(srv.handle, codes[person.who], 'settle_disagreement', { card: card.card, value, reason: 'What we want.' });
        if (r.ok) { moved = true; record.settled.push({ by: person.who, field: card.field ?? card.question, value }); }
      }
    }
    if (!moved) break;
  }
  record.board = (await call(srv.handle, made.code, 'intake_status')).data.board;
  const out = exportBriefs(srv.store, made.intake, srv.clock.today());
  return { brief: out.merged, record, intake: made.intake, store: srv.store };
}
