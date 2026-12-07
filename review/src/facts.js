// What the pages state that nobody has confirmed yet, and the decision-maker's answer to each.
//
// A draft marks every such fact "to confirm" (core/foundation/unconfirmed.js). The round lists
// them, beside approval, so that the one person who decides can settle each:
//
//   confirm   the words stand as they are: the next build shows them without the mark
//   correct   the words are wrong: the next build shows the decision-maker's words in their
//             place (a line of the brief's proof only), and holds the old words as words that
//             may not be shown, so that the team's copy that still says them stops the build
//   drop      the fact goes: the next build leaves it out of every page and the schema data
//
// A fact comes from one of three places, and the round says which:
//   proof     a line of the brief's proof marked confirm_first: the client's own words, which
//             the brief keeps; it can be confirmed, corrected or dropped
//   person    a person of the site's settings marked to_confirm: confirmed, or dropped (a
//             build to publish then leaves them out, as it does while they wait)
//   settings  a fact of its own in the settings' list of what is unconfirmed: confirmed, or
//             dropped (its words stay held, so that a build to publish stops where the team's
//             copy still says them, until the team takes them out)
//             A fact of its own that names its place in the brief (field), as one drawn from
//             the client's old site does, can also be corrected where the brief holds words
//             there: the brief takes the decision-maker's words. Corrected or dropped, its old
//             words stay held in the list, as a dropped fact's do. The round shows the address
//             the words were drawn from (source).
//
// What the decision-maker types to correct a fact is outside text, kept as text: bounded,
// cleaned, refused where it holds a character that shows as nothing (vocab.js), and never read
// as markup here or by the build, which escapes every value of the brief.
import { personText } from './vocab.js';

export const FACT_ANSWERS = ['confirm', 'correct', 'drop'];
export const FACT_FROM = { proof: ['confirm', 'correct', 'drop'], person: ['confirm', 'drop'], settings: ['confirm', 'correct', 'drop'] };
// The place in the brief that a fact of the settings names: a JSON pointer whose step into a
// list names an item by its id (/offers/o2).
export const FACT_FIELD = /^(?:\/[A-Za-z0-9_-]{1,64}){1,6}$/;
const FACT_SOURCE = /^https?:\/\/[^\s"<>]{1,1990}$/;
// A fact's id in the round: a proof line's own id, or "person:<id>", or "settings:<id>".
export const FACT_ID = /^(?:(?:person|settings):)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const FACT_WORDS = 300;
const PLACE = /^(?:\/(?:[a-z0-9._~%-]+\/)*|[A-Za-z0-9._-]{1,64})$/;
// A quotation, as the intake writes one: the words in quotation marks, then who said them.
const QUOTATION = /["“«][^"“”«»]+["”»]/;

// Words compared as a reader compares them: without capitals, accents and punctuation.
export const folded = (s) => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The round's list, as our tooling opens it: what is wrong with it, in words.
export function checkFacts(facts) {
  if (facts === undefined) return [];
  if (!Array.isArray(facts) || facts.length > 60) return ['facts must list at most 60 facts'];
  const bad = [];
  for (const f of facts) {
    const at = `fact ${String(f?.id).slice(0, 40)}`;
    if (!FACT_ID.test(f?.id ?? '')) { bad.push('a fact needs an id: a line of the brief\'s proof, person:<id> or settings:<id>'); continue; }
    if (!FACT_FROM[f.from]) bad.push(`${at} must say where it comes from: ${Object.keys(FACT_FROM).join(', ')}`);
    else if (!Array.isArray(f.may) || !f.may.length || f.may.some((a) => !FACT_FROM[f.from].includes(a))) bad.push(`${at} may be answered only ${FACT_FROM[f.from].join(', ')}`);
    if (typeof f.says !== 'string' || !f.says.length || f.says.length > 1200) bad.push(`${at} needs the words it says`);
    if (f.kind != null && !/^[a-z_]{1,40}$/.test(f.kind)) bad.push(`${at} has a kind that is not a plain name`);
    if (f.field != null && (f.from !== 'settings' || typeof f.field !== 'string' || !FACT_FIELD.test(f.field))) bad.push(`${at} names a place in the brief that is not one: a fact of the settings may name one, as /company/since`);
    if (f.source != null && (typeof f.source !== 'string' || !FACT_SOURCE.test(f.source))) bad.push(`${at} names where it was drawn from as something that is not a web address`);
    if (f.from === 'settings' && f.field == null && f.may?.includes('correct')) bad.push(`${at} may be corrected only where it names its place in the brief`);
    if (!Array.isArray(f.on ?? []) || (f.on ?? []).length > 40 || (f.on ?? []).some((p) => typeof p !== 'string' || !PLACE.test(p))) bad.push(`${at} must list the pages and files it stands on`);
  }
  if (new Set(facts.map((f) => f?.id)).size !== facts.length) bad.push('two facts share an id');
  return bad;
}

// What the round shows as said already (stated): a fact of the settings that the client's own
// lines, cleared to show, state whole. Shown with those lines' words, and answered by nobody.
const PROOF_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function checkStated(stated, facts = []) {
  if (stated === undefined) return [];
  if (!Array.isArray(stated) || stated.length > 60) return ['stated must list at most 60 facts'];
  const bad = [];
  for (const f of stated) {
    const at = `stated fact ${String(f?.id).slice(0, 40)}`;
    if (typeof f?.id !== 'string' || !f.id.startsWith('settings:') || !FACT_ID.test(f.id)) { bad.push('a stated fact needs an id: settings:<id>'); continue; }
    if (typeof f.says !== 'string' || !f.says.length || f.says.length > 1200) bad.push(`${at} needs the words it says`);
    if (!Array.isArray(f.by) || !f.by.length || f.by.length > 5 || f.by.some((l) => !PROOF_ID.test(l?.id ?? '') || typeof l.says !== 'string' || !l.says.length || l.says.length > 1200)) bad.push(`${at} must name the client's lines that state it, each with its words`);
    if (f.field != null && (typeof f.field !== 'string' || !FACT_FIELD.test(f.field))) bad.push(`${at} names a place in the brief that is not one`);
    if (f.source != null && (typeof f.source !== 'string' || !FACT_SOURCE.test(f.source))) bad.push(`${at} names where it was drawn from as something that is not a web address`);
    if ((facts || []).some((x) => x?.id === f.id)) bad.push(`${at} is also listed to confirm`);
  }
  if (new Set(stated.map((f) => f?.id)).size !== stated.length) bad.push('two stated facts share an id');
  return bad;
}

// One answer, as the decision-maker sends it: { ok, kept } or { ok: false, reason }.
export function factAnswer(fact, body) {
  if (!fact) return { ok: false, reason: 'This round lists no such fact.' };
  if (!fact.may.includes(body.answer)) return { ok: false, reason: `This fact is answered ${fact.may.join(', ')}.` };
  if (body.answer !== 'correct') {
    if (body.words != null && body.words !== '') return { ok: false, reason: 'Only a correction carries words.' };
    return { ok: true, kept: { fact: fact.id, answer: body.answer } };
  }
  const w = personText(body.words, FACT_WORDS, { lines: false });
  if (!w.ok) return { ok: false, reason: `The corrected words ${w.reason}.` };
  if (!w.value) return { ok: false, reason: 'Type the words as they should stand.' };
  if (folded(w.value) === folded(fact.says)) return { ok: false, reason: 'Those are the words as they stand: confirm them instead.' };
  if (!folded(w.value)) return { ok: false, reason: 'The corrected words need letters or figures.' };
  if (fact.kind === 'testimonial' && !QUOTATION.test(w.value)) return { ok: false, reason: 'A quotation is written as the words in quotation marks, then who said them.' };
  if (/\/email$/.test(fact.field ?? '') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(w.value)) return { ok: false, reason: 'An email address is written as name@example.com.' };
  return { ok: true, kept: { fact: fact.id, answer: 'correct', words: w.value } };
}

// The present decision-maker's answers, by fact. Only theirs count, as with ticks and the choices
// for what we can't build (gates.js): a hand-over clears the answers, and one written as the role
// moved is not the new decision-maker's. The brief would refuse it (next-round.js).
export const factsAnswered = (round) => {
  const d = (round.people || []).find((p) => p.decider);
  return Object.fromEntries(Object.entries(round.facts || {}).filter(([, a]) => d && a.by === d.id));
};

// The facts of the round that have no answer yet from the present decision-maker.
export const factsOpen = (round) => { const answered = factsAnswered(round); return (round.def.facts || []).filter((f) => !answered[f.id]); };

// What the outcome keeps of each answer: who answered, when, and what the fact said then.
export const factsOutcome = (round) => { const answered = factsAnswered(round); return (round.def.facts || []).filter((f) => answered[f.id]).map((f) => {
  const a = answered[f.id];
  return { id: f.id, from: f.from, ...(f.kind ? { kind: f.kind } : {}), ...(f.field ? { field: f.field } : {}), answer: a.answer, was: f.says, ...(a.answer === 'correct' ? { words: a.words } : {}), by: a.by, at: new Date(a.at * 1000).toISOString() };
}); };

// The place a pointer names in a brief: { parent, key, value }, or null where there is none. A
// step into a list names an item by its id.
export function pointAt(doc, pointer) {
  const steps = String(pointer).split('/').slice(1);
  let parent = null, key = null, value = doc;
  for (const step of steps) {
    if (value == null || typeof value !== 'object') return null;
    parent = value;
    if (Array.isArray(value)) { key = value.findIndex((x) => x?.id === step); if (key < 0) return null; } else key = step;
    value = value[key];
  }
  return value === undefined ? null : { parent, key, value };
}

// A value of the brief as the decision-maker reads it, in one line.
export function sayValue(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(sayValue).filter(Boolean).join(' · ');
  if (v.step) return [v.step, v.takes].filter(Boolean).join(', ');
  if (v.name) return [v.name, v.job_title, v.one_liner].filter(Boolean).join(', ');
  if ('published' in v) return v.line || (v.published ? 'Prices are published' : 'Prices on request');
  return Object.values(v).map(sayValue).filter(Boolean).join(' · ');
}

// The places in a brief that the format requires: such a fact is confirmed or corrected, never dropped.
const KEPT = new Set(['/company/name', '/company/one_liner']);
// How a fact at a place in the brief may be answered.
export function answersAt(brief, field) {
  const at = pointAt(brief, field);
  if (!at) return null;
  const may = ['confirm'];
  if (typeof at.value === 'string') may.push('correct');
  const lastOffer = /^\/offers\/[^/]+$/.test(field) && (brief.offers || []).length <= 1;
  if (!KEPT.has(field) && !lastOffer) may.push('drop');
  return may;
}
