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
import { FACT_FROM, FACT_WORDS, FACT_FIELD, folded, pointAt, sayValue, answersAt } from './src/facts.js';
import { personText } from './src/vocab.js';
import { cannotBuild, choicesFor, LEAVE_OUT } from './src/cannot-build.js';
import { SCHEMA_FACTS, realDay as aRealDay, profileAddress, MAX_PROFILES } from './src/schema-facts.js';

const seconds = (iso) => Math.floor(Date.parse(iso) / 1000);

// The decision-maker's answers to the facts the round listed as unconfirmed, into the brief's
// proof, in the brief's own format (no field is added to it):
//   confirm   may_show becomes yes, with confirmed_by (the one who decided) and confirmed_at
//   correct   the line takes the decision-maker's words, and is confirmed as above. Unless the
//             new words hold the old ones whole, the old words stay in the brief as a line of
//             their own, "<id>-old-r<round>", that may not be shown (may_show: no, type
//             statistic, so that only its sentence, figures and dates are looked for): the
//             team's copy that still says the old words, or a figure of copy that names the
//             line and still gives the old figure, stops the next build, by name, in place of
//             showing what the decision-maker corrected
//   drop      may_show becomes no: the next build leaves out every figure, quotation and case
//             study that stands on the line, in a draft as in a build to publish, and stops
//             where the team's copy still states it
// Who answered and when is kept on the line (confirmed_by, confirmed_at; for a drop, in its
// note, which is never printed) and whole in the outcome. Facts of the site's settings (a
// person, a fact of its own) are not the brief's: applySettingsFacts writes them.
function applyFacts(next, outcome, bad) {
  const facts = outcome.facts ?? [];
  if (!Array.isArray(facts)) bad('its facts are not a list');
  const day = (at) => String(at).slice(0, 10);
  const seen = new Set();
  for (const f of facts) {
    if (!FACT_FROM[f?.from] || !FACT_FROM[f.from].includes(f.answer)) bad(`it answers a fact in a way this does not know: ${String(f?.id).slice(0, 40)} ${String(f?.answer).slice(0, 20)}`);
    if (seen.has(f.id)) bad(`it answers the fact ${f.id} twice`);
    seen.add(f.id);
    if (f.by !== outcome.decision.by) bad(`the fact ${f.id} was answered by ${f.by}, who did not decide this round`);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(String(f.at))) bad(`the fact ${f.id} has no time it was answered`);
    if (f.from === 'settings' && f.field != null) { applyField(next, f, outcome, bad); continue; }
    if (f.from === 'settings' && f.answer === 'correct') bad(`the fact ${f.id} is corrected and names no place in the brief to write the words`);
    if (f.from !== 'proof') continue;
    const line = next.proof.find((p) => p.id === f.id);
    if (!line) bad(`the brief has no proof line ${f.id}`);
    if (line.may_show !== 'confirm_first') bad(`the brief's proof line ${f.id} no longer waits to be confirmed (it is "${line.may_show}")`);
    if (line.text !== f.was) bad(`the brief's proof line ${f.id} now says "${line.text}", and the decision-maker answered it as "${f.was}"`);
    if (f.answer === 'drop') {
      line.may_show = 'no';
      line.note = [line.note, `Dropped by ${f.by} at review round ${outcome.round}, ${day(f.at)}: never shown.`].filter(Boolean).join(' ');
      continue;
    }
    if (f.answer === 'correct') {
      const w = personText(f.words, FACT_WORDS, { lines: false });
      if (!w.ok || !w.value || w.value !== f.words || !folded(w.value)) bad(`the corrected words of ${f.id} are not words this takes${w.ok ? '' : `: they ${w.reason}`}`);
      if (folded(w.value) === folded(line.text)) bad(`the corrected words of ${f.id} are the words as they stand`);
      const old = line.text;
      line.text = w.value;
      if (!` ${folded(w.value)} `.includes(` ${folded(old)} `)) {
        const id = `${f.id}-old-r${outcome.round}`;
        if (next.proof.some((p) => p.id === id)) bad(`the brief already has a proof line ${id}`);
        next.proof.splice(next.proof.indexOf(line) + 1, 0, { id, type: 'statistic', text: old, may_show: 'no', note: `The words of ${f.id} before ${f.by} corrected them at review round ${outcome.round}, ${day(f.at)}: never shown. Copy that still says them stops the build: write it from ${f.id}.` });
      }
    }
    line.may_show = 'yes';
    line.confirmed_by = f.by;
    line.confirmed_at = day(f.at);
  }
}

// A fact the brief holds that nobody at the client had said yet (one drawn from their old
// site), answered: confirmed, it stands; corrected, the brief takes the decision-maker's words;
// dropped, it leaves the brief (a price line takes its prices with it, and a part left empty
// goes too). Its entry in site.json is applySettingsFacts's.
function applyField(next, f, outcome, bad) {
  if (typeof f.field !== 'string' || !FACT_FIELD.test(f.field)) bad(`the fact ${f.id} names a place in the brief that is not one`);
  const at = pointAt(next, f.field);
  if (!at) bad(`the brief has nothing at ${f.field} any more, which the fact ${f.id} answered`);
  if (sayValue(at.value) !== f.was) bad(`the brief at ${f.field} now says "${sayValue(at.value)}", and the decision-maker answered it as "${f.was}"`);
  const may = answersAt(next, f.field);
  if (!may.includes(f.answer)) bad(`the fact ${f.id} cannot be ${f.answer === 'drop' ? 'dropped' : 'corrected'}: the brief ${f.answer === 'drop' ? 'needs it' : 'holds no words there'}`);
  if (f.answer === 'correct') {
    const w = personText(f.words, FACT_WORDS, { lines: false });
    if (!w.ok || !w.value || w.value !== f.words || !folded(w.value)) bad(`the corrected words of ${f.id} are not words this takes${w.ok ? '' : `: they ${w.reason}`}`);
    if (folded(w.value) === folded(at.value)) bad(`the corrected words of ${f.id} are the words as they stand`);
    at.parent[at.key] = w.value;
  } else if (f.answer === 'drop') {
    if (f.field === '/buying/pricing/line') delete next.buying.pricing;
    else if (Array.isArray(at.parent)) at.parent.splice(at.key, 1);
    else delete at.parent[at.key];
    for (const part of ['contact', 'pricing']) if (next.buying?.[part] && !Object.keys(next.buying[part]).length) delete next.buying[part];
    if (next.buying && !Object.keys(next.buying).length) delete next.buying;
  }
}

// The answers to facts of the site's settings, into site.json: a person confirmed loses
// to_confirm; a fact of its own confirmed leaves the list of what is unconfirmed. A dropped
// person keeps to_confirm, so that a build to publish leaves them out, as it does while they
// wait; a dropped fact keeps its words in the list, with a note, so that a build to publish
// stops where the team's copy still says them. Words added to a proof line the decision-maker
// corrected move to the line that holds the old words, which is what they said.
// Returns { settings, left }: the settings to write, and what is left for the team, in words.
export function applySettingsFacts(settings, outcome) {
  const next = structuredClone(settings);
  const left = [];
  const day = (at) => String(at).slice(0, 10);
  for (const f of outcome.facts ?? []) {
    if (f.from === 'person') {
      const person = (next.people || []).find((p) => `person:${p.id}` === f.id);
      if (!person) { left.push(`site.json has no person ${f.id.slice(7)} any more: their answer (${f.answer}) is not written`); continue; }
      if (f.answer === 'confirm') delete person.to_confirm;
      else left.push(`${person.name} was dropped by ${f.by}: a build to publish leaves them out while site.json marks them to_confirm. Take them out of the copy, then out of site.json`);
    } else if (f.from === 'settings') {
      const id = f.id.slice('settings:'.length);
      const i = (next.unconfirmed || []).findIndex((e) => e.id === id);
      if (i < 0) { left.push(`site.json's list of what is unconfirmed has no "${id}" any more: its answer (${f.answer}) is not written`); continue; }
      if (f.answer === 'confirm') next.unconfirmed.splice(i, 1);
      else if (next.unconfirmed[i].field) {
        // A fact of the brief's own place, corrected or dropped: the brief has the answer, and the
        // words as they stood stay held, under a name of their own, so that a build to publish
        // stops where a page still says them (a page carried over from the old site, say). Not
        // where the new words hold the old ones: they would stop every build.
        const e = next.unconfirmed[i];
        const kept = f.answer === 'correct' ? e.words.filter((w) => !` ${folded(f.words)} `.includes(` ${folded(w)} `)) : e.words;
        const oldId = `${id}-old-r${outcome.round}`;
        next.unconfirmed.splice(i, 1, ...(kept.length && !next.unconfirmed.some((x) => x.id === oldId) ? [{ id: oldId, words: kept, ...(e.source ? { source: e.source } : {}), note: `The words of ${e.field} before ${f.by} ${f.answer === 'correct' ? 'corrected' : 'dropped'} them at review round ${outcome.round}, ${day(f.at)}. A build to publish stops where a page still says them: take them out of the copy, then this entry out of the list.` }] : []));
        if (kept.length) left.push(`"${id}" was ${f.answer === 'correct' ? 'corrected' : 'dropped'} by ${f.by}: a build to publish stops while a page still says ${kept.map((w) => `"${w}"`).join(', ')}. Take the words out of the copy, then the entry "${oldId}" out of site.json`);
      } else {
        const e = next.unconfirmed[i];
        const said = `Dropped by ${f.by} at review round ${outcome.round}, ${day(f.at)}: take these words out of the copy, then this entry out of the list.`;
        if (!String(e.note ?? '').includes(said)) e.note = [e.note, said].filter(Boolean).join(' ');
        left.push(`"${id}" was dropped by ${f.by}: a build to publish stops while the copy still says ${e.words.map((w) => `"${w}"`).join(', ')}. Take the words out of the copy, then the entry out of site.json`);
      }
    } else if (f.from === 'proof' && f.answer === 'correct') {
      for (const e of next.unconfirmed || []) if (e.proof === f.id && !` ${folded(f.words)} `.includes(` ${folded(f.was)} `)) e.proof = `${f.id}-old-r${outcome.round}`;
    }
  }
  if (next.unconfirmed && !next.unconfirmed.length) delete next.unconfirmed;
  return { settings: next, left };
}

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

// The choice made for each must-have no site here can have, into the brief's approval
// (approval.cannot_build), whichever way the round was decided: the next round's review starts
// from it, and does not ask again, and the generator reads a chosen link to a social page from it.
// What the round's outcome lists is what holds now: a choice the decision-maker cleared in the
// round, or one a new decision-maker did not make again, is no longer kept. Each must be about a
// must-have the brief still holds in those words, be one of the ways offered for it (or leave_out),
// and be the choice of the one who decided.
const realDay = (at) => /^\d{4}-\d{2}-\d{2}$/.test(String(at)) && !Number.isNaN(Date.parse(`${at}T00:00:00Z`)) && new Date(`${at}T00:00:00Z`).toISOString().slice(0, 10) === at;
function applyCannot(approval, brief, outcome, bad) {
  const d = outcome.decision;
  const list = d.cannot_build ?? [];
  if (!Array.isArray(list)) bad('its choices for what can\'t be built are not a list');
  const seen = new Set();
  const kept = [];
  for (const c of list) {
    const r = (brief.must_haves || []).find((x) => x.id === c?.rule);
    if (!r || r.text !== c.text) bad(`the choice for "${String(c?.text).slice(0, 80)}", a must-have we can't build, is about a must-have this brief does not hold in those words`);
    const entry = cannotBuild(r);
    if (!entry || !choicesFor(entry).some((x) => x.id === c.choice)) bad(`the choice "${String(c.choice).slice(0, 40)}" for "${r.text.slice(0, 80)}" is not one of the ways offered for it`);
    if (seen.has(c.rule)) bad(`it chooses twice for the must-have ${c.rule}`);
    seen.add(c.rule);
    if (c.by !== d.by) bad(`the choice for "${r.text.slice(0, 80)}" was made by ${c.by}, who did not decide this round`);
    if (!realDay(c.at)) bad(`the choice for "${r.text.slice(0, 80)}" has no day it was made`);
    const from = c.round ?? outcome.round;
    if (!Number.isInteger(from) || from < 1 || from > outcome.round) bad(`the choice for "${r.text.slice(0, 80)}" names a round it cannot have been made in (${String(c.round).slice(0, 10)})`);
    const words = choicesFor(entry).find((x) => x.id === c.choice);
    kept.push({ rule: r.id, text: r.text, kind: entry.kind, choice: c.choice, ...(c.choice !== LEAVE_OUT ? { instead: words.text } : {}), by: c.by, at: c.at, round: from });
  }
  if (kept.length) approval.cannot_build = kept;
  else delete approval.cannot_build;
  return kept;
}

// The decision-maker's answers to the facts the schema data lacks that only the company can give,
// into the brief, in its own fields:
//   profiles            the addresses join company.profiles (five at most)
//   case_study_date     the day becomes published on the case study's proof line
//   case_study_author   the person becomes author on the case study's proof line
//   articles_writer     the person becomes company.person, who signs the articles; where the brief
//                       names that person already, they sign; where it names another, nothing is
//                       written over them, and it is left for the team
//   none                the fact joins approval.facts_not_given: the next round lists it still,
//                       with its cost, and does not wait on it again
// A fact given leaves approval.facts_not_given. A case study with no proof line is the team's own
// page: what was given for it is left for the team to write on the page. Returns what is left.
const nameFolded = (s) => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
function applySchemaFacts(next, approval, outcome, bad) {
  const list = outcome.schema_facts ?? [];
  if (!Array.isArray(list)) bad('its facts for the schema data are not a list');
  const left = [];
  const seen = new Set();
  const told = [...(approval.facts_not_given || [])];
  const forget = (f) => { for (let i = told.length - 1; i >= 0; i--) if (told[i].fact === f.fact && (told[i].proof ?? null) === (f.proof ?? null)) told.splice(i, 1); };
  const person = (g, where) => {
    const name = String(g?.name ?? '').trim();
    if (!name || name.length > 120) bad(`${where} gives no name`);
    const out = { name };
    if (g.job_title != null) { if (typeof g.job_title !== 'string' || !g.job_title.trim() || g.job_title.length > 120) bad(`${where} gives a job that is not words`); out.job_title = g.job_title.trim(); }
    if (g.profiles != null) out.profiles = addresses(g.profiles, where);
    return out;
  };
  const addresses = (v, where) => {
    if (!Array.isArray(v) || !v.length || v.length > MAX_PROFILES || v.some((x) => profileAddress(x) !== x)) bad(`${where} gives addresses that are not plain public https addresses, one to ${MAX_PROFILES}`);
    return [...new Set(v)];
  };
  for (const f of list) {
    if (!SCHEMA_FACTS.includes(f?.fact) || !['give', 'none'].includes(f.answer)) bad(`it answers a fact for the schema data in a way this does not know: ${String(f?.id).slice(0, 60)}`);
    if (seen.has(f.id)) bad(`it answers the fact ${f.id} twice`);
    seen.add(f.id);
    if (f.by !== outcome.decision.by) bad(`the fact ${f.id} was answered by ${f.by}, who did not decide this round`);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(String(f.at))) bad(`the fact ${f.id} has no time it was answered`);
    const line = f.proof != null ? next.proof.find((p) => p.id === f.proof) : null;
    if (f.proof != null && !line) bad(`the brief has no proof line ${f.proof}`);
    if (line && line.type !== 'case_study') bad(`the brief's proof line ${f.proof} is not a case study`);
    if (f.answer === 'none') {
      forget(f);
      told.push({ fact: f.fact, ...(f.proof != null ? { proof: f.proof } : {}), by: f.by, at: String(f.at).slice(0, 10), round: outcome.round });
      continue;
    }
    forget(f);
    const g = f.given ?? {};
    if (f.fact === 'profiles') {
      const all = [...new Set([...(next.company.profiles || []), ...addresses(g.profiles, `the profiles given by ${f.by}`)])];
      if (all.length > MAX_PROFILES) bad(`the company would have ${all.length} profiles, and the brief keeps ${MAX_PROFILES} at most`);
      next.company.profiles = all;
    } else if (f.fact === 'case_study_date') {
      if (!aRealDay(g.day) || g.day > String(f.at).slice(0, 10)) bad(`the day given for ${f.id} is not a day before the answer`);
      if (line) line.published = g.day;
      else left.push(`${f.by} gave ${g.day} as the day the case study "${f.about}" was first published. It stands on no proof line: write date: ${g.day} on its page`);
    } else if (f.fact === 'case_study_author') {
      const p = person(g, `the author given for ${f.id}`);
      if (line) line.author = p;
      else left.push(`${f.by} named ${p.name} as the author of the case study "${f.about}". It stands on no proof line: write the author on its page`);
    } else if (f.fact === 'articles_writer') {
      const p = person(g, `the writer given by ${f.by}`);
      if (!p.job_title) bad(`the writer given by ${f.by} has no job`);
      const named = next.company.person;
      if (!named) next.company.person = { ...p, signs_articles: true };
      else if (nameFolded(named.name) === nameFolded(p.name)) {
        named.signs_articles = true;
        if (p.profiles) named.profiles = [...new Set([...(named.profiles || []), ...p.profiles])].slice(0, MAX_PROFILES);
      } else left.push(`${f.by} named ${p.name} (${p.job_title}) as the one who writes the articles, and the brief names ${named.name} as its person. Sign the articles with an author line, or make ${p.name} the brief's person`);
    }
  }
  if (told.length) approval.facts_not_given = told;
  else delete approval.facts_not_given;
  return left;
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
  applyFacts(next, outcome, bad);
  const approval = next.approval = { ...structuredClone(a) };
  const chosen = applyCannot(approval, brief, outcome, bad);
  applySchemaFacts(next, approval, outcome, bad);
  if (d.kind === 'next_round') {
    if (!outcome.changes.length) bad('it accepts no change; a version kept as it is, is approved');
    approval.state = 'direction_chosen';
    approval.chosen_direction = version.direction;
    // The round keeps the choices as they stood when it was decided: the round after it, looked
    // at again, starts from them, whatever is chosen later.
    approval.rounds = [...(approval.rounds || []), { n: outcome.round, version: `${version.direction}-r${outcome.round}`, changes: outcome.changes.map((c) => ({ ...c })), ...(chosen.length ? { cannot_build: structuredClone(chosen) } : {}) }];
    // The version this makes must build: a change on top of something else, or on a locked
    // setting, stops here and not at the next build.
    versionOf(next, `${version.direction}-r${outcome.round}`);
    if (next.status === 'ready') next.status = 'directions_shown';
    return held(next, `${version.direction}-r${outcome.round}`, bad);
  }
  if (d.kind === 'approved') {
    if (!d.viewed?.desktop || !d.viewed?.phone) bad('the version was not seen at both widths');
    if (!d.checks?.must_haves_met || !d.checks?.must_nots_clear || !d.checks?.proof_confirmed) bad('its checks do not all hold');
    // A must-have we can't build stays in the brief as the client said it: the choice made for it
    // is in the approval's words (applyCannot has checked that it is about a must-have this brief
    // still holds, and kept it in the brief's approval).
    for (const c of d.cannot_build || []) {
      if (!String(d.statement || '').includes(`"${c.text}"`)) bad(`the approval's words do not name "${String(c.text).slice(0, 80)}", a must-have we can't build, and the choice made for it`);
    }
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

// What the decision-maker's answers to the facts for the schema data leave for the team: what was
// given for a case study that stands on no line of the brief's proof, and a writer other than the
// brief's person. The brief takes the rest (applyOutcome).
export function schemaFactsLeft(brief, outcome) {
  const next = structuredClone(brief);
  const approval = { ...(next.approval || { state: 'not_started' }) };
  try { return applySchemaFacts(next, approval, outcome, (why) => { throw new BuildError(why); }); } catch { return []; }
}

// What the team does for each must-have we can't build, as the decision-maker chose: add what
// was chosen in its place, or nothing, as it is left out. The must-have stays in the brief.
// Only an approval leaves work: a choice on the way to the next round is the brief's to keep, and
// may still change.
export function cannotBuildLeft(outcome) {
  if (outcome.decision?.kind !== 'approved') return [];
  return (outcome.decision?.cannot_build || []).map((c) => (c.instead
    ? `"${c.text}" can't be built (${c.what.toLowerCase()}); ${c.by} chose, in its place: ${c.instead.charAt(0).toLowerCase()}${c.instead.slice(1)}. Add it to the site`
    : `"${c.text}" can't be built (${c.what.toLowerCase()}); ${c.by} chose to leave it out. Nothing to add`));
}
