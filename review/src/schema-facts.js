// What the site's schema data lacks that only the company can give, and the decision-maker's
// answer to each.
//
// Search engines and AI assistants read a page's schema data to tell who the business is, when a
// case study was written and by whom. Four things a build can't make up, and won't: the company's
// own pages elsewhere (its LinkedIn page, its entry in a register), the day each case study was
// first published, who wrote each case study, and who writes the company's articles. The build
// lists each one missing, with what it costs on the site's schema score (core/foundation/
// schema-facts.js); the round lists them once (round.json's `schema_facts`), and the decision-maker
// answers each beside approval:
//
//   give   the fact itself: the addresses, the day, the person. The next build states it.
//   none   the company has none, or won't give it: the site goes without, and the brief keeps the
//          answer (approval.facts_not_given), so the next round shows it as still missing,
//          with its cost, and does not wait on it again.
//
// Approval waits until each is answered, as it waits for the facts to confirm (facts.js): the
// client is asked for every one before the design is approved. What the decision-maker types is
// outside text, kept as text: bounded, cleaned, refused where it holds a character that shows as
// nothing (vocab.js), never read as markup here or by the build, which escapes every value of the
// brief. An address is kept only as a plain public https address.
import { personText } from './vocab.js';

export const SCHEMA_FACTS = ['profiles', 'case_study_date', 'case_study_author', 'articles_writer'];
export const SCHEMA_ANSWERS = ['give', 'none'];
// A fact's id in the round: "profiles", "articles_writer", or "<fact>:<proof line or page>".
export const SCHEMA_FACT_ID = /^(?:profiles|articles_writer|(?:case_study_date|case_study_author):(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|\/(?:[a-z0-9._~%-]+\/)*))$/;
const PLACE = /^\/(?:[a-z0-9._~%-]+\/)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_PROFILES = 5;
const NAME_MAX = 120;

// What each asks for, in the screen's words and the gate's.
export const ASKS = {
  profiles: 'The addresses of the company\'s own pages elsewhere, such as its LinkedIn page or its entry in a register',
  case_study_date: 'The day this case study was first published, from your records',
  case_study_author: 'Who wrote this case study: their name, their job, and a public profile of theirs',
  articles_writer: 'Who writes your articles: their name, their job, and a public profile of theirs',
};

// A real day on the calendar, written as the brief writes one.
export const realDay = (s) => DAY.test(String(s)) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// A public web address, as a person would give one for a profile: https, a host with a dot, no
// name, password or port before it, no markup, and at most 300 long.
export function profileAddress(v) {
  // No space, and none of the marks a typed address never holds but a pasted bit of markup does.
  if (typeof v !== 'string' || !v || v.length > 300 || /[\s<>"'`{}|\\^]/.test(v)) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !u.hostname.includes('.') || u.href.length > 300) return null;
  if (/^(localhost|[\d.]+|\[.*\])$/i.test(u.hostname)) return null;
  // Kept as a browser writes it (a small-letter host, a "/" after a bare host), so that the
  // build's footer links and the schema data read the same address.
  return u.href;
}

// The round's list, as our tooling opens it: what is wrong with it, in words.
export function checkSchemaFacts(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 60) return ['schema_facts must list at most 60 facts'];
  const bad = [];
  for (const f of list) {
    const at = `schema fact ${String(f?.id).slice(0, 60)}`;
    if (!SCHEMA_FACT_ID.test(f?.id ?? '') || !SCHEMA_FACTS.includes(f.fact) || !f.id.startsWith(f.fact)) { bad.push('a schema fact needs an id that names what it is: profiles, articles_writer, or case_study_date or case_study_author with its proof line or page'); continue; }
    if (typeof f.cost !== 'number' || !Number.isFinite(f.cost) || f.cost < 0 || f.cost > 100) bad.push(`${at} needs its cost in points of the schema score's 100`);
    if (typeof f.says !== 'string' || !f.says.length || f.says.length > 600) bad.push(`${at} needs the words it is about`);
    if (f.proof != null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(f.proof)) bad.push(`${at} names a proof line that is not a plain id`);
    if (f.has != null && f.has !== 'name') bad.push(`${at} may say only that a name is known`);
    if (!Array.isArray(f.pages ?? []) || (f.pages ?? []).length > 40 || (f.pages ?? []).some((p) => typeof p !== 'string' || !PLACE.test(p))) bad.push(`${at} must list the pages it is about`);
    if (f.not_given != null && (typeof f.not_given !== 'object' || typeof f.not_given.by !== 'string' || !realDay(f.not_given.at) || !Number.isInteger(f.not_given.round) || f.not_given.round < 1)) bad.push(`${at} says it was not given earlier without who, when and in which round`);
  }
  if (new Set(list.map((f) => f?.id)).size !== list.length) bad.push('two schema facts share an id');
  return bad;
}

function personGiven(body, { needJob }) {
  const name = personText(body.name, NAME_MAX, { lines: false });
  if (!name.ok) return { ok: false, reason: `The name ${name.reason}.` };
  if (!/[\p{L}]/u.test(name.value)) return { ok: false, reason: 'Type the person\'s name as it should be shown: a named person, not a team.' };
  if (/^(the\s+)?(team|staff|editors?|editorial team|marketing|everyone|us|we|company)$/i.test(name.value)) return { ok: false, reason: 'A team is what the site says now: give a named person, or answer that there is none.' };
  const job = personText(body.job_title, NAME_MAX, { lines: false });
  if (!job.ok) return { ok: false, reason: `The job ${job.reason}.` };
  if (needJob && !job.value) return { ok: false, reason: 'Give their job too, as the site should show it.' };
  const p = profilesGiven(body.profiles, { required: false });
  if (!p.ok) return p;
  return { ok: true, value: { name: name.value, ...(job.value ? { job_title: job.value } : {}), ...(p.value.length ? { profiles: p.value } : {}) } };
}

function profilesGiven(v, { required }) {
  if (v == null || (Array.isArray(v) && !v.length)) return required ? { ok: false, reason: 'Give at least one address, or answer that there is none.' } : { ok: true, value: [] };
  if (!Array.isArray(v) || v.length > MAX_PROFILES) return { ok: false, reason: `Give one to ${MAX_PROFILES} addresses.` };
  const out = [];
  for (const x of v) {
    const a = profileAddress(typeof x === 'string' ? x.trim() : x);
    if (!a) return { ok: false, reason: `"${String(x).slice(0, 80)}" is not a public web address that starts with https://.` };
    if (!out.includes(a)) out.push(a);
  }
  return { ok: true, value: out };
}

// One answer, as the decision-maker sends it: { ok, kept } or { ok: false, reason }. today is
// the day of the answer (YYYY-MM-DD): a case study can't have been first published after it.
export function schemaAnswer(fact, body, today) {
  if (!fact) return { ok: false, reason: 'This round lists no such fact.' };
  if (!SCHEMA_ANSWERS.includes(body.answer)) return { ok: false, reason: 'Give the fact, or answer that there is none.' };
  const extra = Object.keys(body).filter((k) => !['fact', 'answer', 'profiles', 'day', 'name', 'job_title'].includes(k));
  if (extra.length) return { ok: false, reason: `This answer takes no "${String(extra[0]).slice(0, 30)}".` };
  if (body.answer === 'none') {
    if (['profiles', 'day', 'name', 'job_title'].some((k) => body[k] != null && body[k] !== '')) return { ok: false, reason: 'An answer that there is none carries nothing else.' };
    return { ok: true, kept: { fact: fact.id, answer: 'none' } };
  }
  const only = (keys) => ['profiles', 'day', 'name', 'job_title'].filter((k) => !keys.includes(k) && body[k] != null && body[k] !== '');
  if (fact.fact === 'profiles') {
    if (only(['profiles']).length) return { ok: false, reason: 'This fact takes addresses alone.' };
    const p = profilesGiven(body.profiles, { required: true });
    return p.ok ? { ok: true, kept: { fact: fact.id, answer: 'give', given: { profiles: p.value } } } : p;
  }
  if (fact.fact === 'case_study_date') {
    if (only(['day']).length) return { ok: false, reason: 'This fact takes a day alone.' };
    if (!realDay(body.day)) return { ok: false, reason: 'Give the day as it is on the calendar, year first: 2024-03-15.' };
    if (body.day > today) return { ok: false, reason: 'That day has not come yet: give the day it was first published.' };
    return { ok: true, kept: { fact: fact.id, answer: 'give', given: { day: body.day } } };
  }
  if (only(['name', 'job_title', 'profiles']).length) return { ok: false, reason: 'This fact takes a person: a name, a job and their profiles.' };
  const p = personGiven(body, { needJob: fact.fact === 'articles_writer' });
  return p.ok ? { ok: true, kept: { fact: fact.id, answer: 'give', given: p.value } } : p;
}

// The present decision-maker's answers, by fact. Only theirs count, as with the facts to confirm
// (facts.js, factsAnswered), ticks and the choices for what we can't build: one written by the one
// before them, as the role moved, is not theirs, and the brief would refuse it (next-round.js).
export const schemaFactsAnswered = (round) => {
  const d = (round.people || []).find((p) => p.decider);
  return Object.fromEntries(Object.entries(round.given || {}).filter(([, a]) => d && a.by === d.id));
};

// The round's facts as the present decision-maker sees them: a "there is none" from an earlier
// round counts only while the one who said it decides. After the role moves, within the round, the
// new decision-maker is asked for it like any other, and never told that they answered it.
export const schemaFactsList = (round) => {
  const d = (round.people || []).find((p) => p.decider);
  return (round.def.schema_facts || []).map((f) => {
    if (!f.not_given || (d && f.not_given.by === d.id)) return f;
    const { not_given: _, ...rest } = f;
    return rest;
  });
};

// The facts of the round still to be answered: not answered in this round by the present
// decision-maker, and not said by them in an earlier one to be missing for good.
export const schemaFactsOpen = (round) => { const answered = schemaFactsAnswered(round); return schemaFactsList(round).filter((f) => !answered[f.id] && !f.not_given); };

// What the outcome keeps of each answer: who answered, when, and what was given.
export const schemaFactsOutcome = (round) => { const answered = schemaFactsAnswered(round); return (round.def.schema_facts || []).filter((f) => answered[f.id]).map((f) => {
  const a = answered[f.id];
  return { id: f.id, fact: f.fact, ...(f.proof ? { proof: f.proof } : {}), about: f.says, cost: f.cost, answer: a.answer, ...(a.answer === 'give' ? { given: a.given } : {}), by: a.by, at: new Date(a.at * 1000).toISOString() };
}); };
