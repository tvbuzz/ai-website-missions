// The review store: a client's people look at a site's versions, mark them, and one named
// person decides. One Worker with a D1 database, in the lead store's pattern.
//
// Who may do what is decided by the token alone, never by anything in a body or an address:
//
//   a person's LINK token     (rv_p_) their own marks, scores and views in one round; if they are
//                             the decision-maker, also the round's decisions. A link names one
//                             person in one round: no request can name another.
//   the round's MANAGE token  (rv_m_) for the account holder, or our tooling on their behalf:
//                             read the round and what it decided, give a person who is not the
//                             decision-maker a new link, and name a new decision-maker once the
//                             one named has been silent for five working days.
//   the ADMIN token           opens a round. Only where ADMIN_TOKEN_SHA256 is set.
//
// The manage token never acts as the decision-maker. It cannot give the decision-maker a new
// link; a link it gave in place of someone's own can mark but not decide; and the one link it
// gives that can decide is the one it gets when it names a new decision-maker under the
// five-day rule, which the outcome records as such. Marks, scores and sets taken are a person's
// own until they hand in: the manage token sees none of them before, and the person can change
// none of them after.
//
// Every statement binds the round that the token names. No token is kept, only its SHA-256.
// What a person types is outside text: bounded, cleaned, refused where it holds a character
// that shows as nothing; it is kept and returned as text and never read as markup here.
import { json, refuse, now, iso, sha256hex, sameText, randomToken, randomId, readJson } from './util.js';
import { VERDICTS, ASPECTS, SETS, LIMITS, NAME, PAGE, personText, partLabel } from './vocab.js';
import { linesFor, LAYOUT, SECTION_ORDER } from './lines.js';
import { personState, passedOverAt, deciderOf, toScore, sendGate, approveGate, approvalStatement, listOf } from './gates.js';
import { outcomeOf } from './outcome.js';
import { workingDaysAfter } from './days.js';
import { checkFacts, checkStated, factAnswer, factsAnswered } from './facts.js';
import { checkSchemaFacts, schemaAnswer, schemaFactsAnswered } from './schema-facts.js';
import { choicesFor } from './cannot-build.js';

const MAX_DEFINITION = 256 * 1024;
const API = '/api/review/';

// --- the round's definition, as our tooling opens it ----------------------------------------
const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
// A version's must-haves we can't build (build.js, from cannot-build.js): optional, as a round
// built before they were listed has none.
const checkCannot = (list) => list === undefined || (Array.isArray(list) && list.length <= 20 && list.every((r) => r && NAME.test(r.id ?? '') && str(r.text, 600) && str(r.what, 200) && str(r.why, 600)
  && Array.isArray(r.instead) && r.instead.length >= 1 && r.instead.length <= 3 && r.instead.every((i) => i && NAME.test(i.id ?? '') && i.id !== 'leave_out' && str(i.text, 300))));
// A version's earlier accepted changes, from the brief's own rounds: a line that would put one
// back is held for the decision-maker (lines.js). A change to the home page's order holds two
// lists of plain names; any other, a setting's value, small.
const SETTING = /^\/[a-z0-9_]+(\/[a-z0-9_]+){0,5}$/;
const small = (x) => { try { return JSON.stringify(x ?? null).length <= 2000; } catch { return false; } };
const checkHistory = (list) => list === undefined || (Array.isArray(list) && list.length <= 80 && list.every((h) => h && Number.isInteger(h.round) && h.round >= 1 && str(h.what, 600)
  && typeof h.setting === 'string' && SETTING.test(h.setting) && 'from' in h && 'to' in h && (h.settled === undefined || h.settled === true)
  && (h.setting === '/section_order' ? [h.from, h.to].every((o) => Array.isArray(o) && o.length <= 40 && o.every((x) => NAME.test(x))) : small(h.from) && small(h.to))));
// The drawings of a version's layout changes (review/previews.js): each names the change it
// draws, by a layout setting and the value it goes to, and a page of this version's own folder.
// Only a version that can be chosen has them; the store hands each to the line that asks for it.
const PREVIEW_PAGE = /^\/v\/([A-Za-z0-9_-]{1,64})\/preview-[A-Za-z0-9_-]{1,80}\.html$/;
const names = (list, max) => Array.isArray(list) && list.length <= max && list.every((x) => NAME.test(x));
function checkPreviews(v) {
  if (v.previews === undefined) return true;
  if (!Array.isArray(v.previews) || v.previews.length > 160 || !v.choosable) return false;
  // Each is a drawing (its page, the part it points at, what it drew) or, where the build would
  // not make that change, why not (`cannot`), with no page.
  return v.previews.every((p) => p && LAYOUT.includes(p.setting)
    && (p.setting === SECTION_ORDER ? names(p.to, 40) && p.to.length >= 1 : NAME.test(p.to ?? ''))
    && (p.cannot !== undefined
      ? str(p.cannot, 300) && p.path === undefined
      : PREVIEW_PAGE.exec(p.path ?? '')?.[1] === v.id && typeof p.focus === 'string' && names(p.focus.split(' '), 2)
        && (p.drew === undefined || (p.drew && typeof p.drew === 'object' && !Array.isArray(p.drew) && (p.drew.parts === undefined || names(p.drew.parts, 40))))));
}
function checkDefinition(d) {
  const bad = [];
  const need = (ok, what) => { if (!ok) bad.push(what); };
  if (!d || typeof d !== 'object') return ['the definition is not an object'];
  need(NAME.test(d.site ?? ''), 'site must be a plain name');
  need(str(d.brief_id, 120), 'brief_id must be text');
  need(str(d.company, 160), 'company must be text');
  need(Number.isInteger(d.n) && d.n >= 1 && d.n <= 999, 'n must be a whole number from 1');
  need(Array.isArray(d.versions) && d.versions.length >= 1 && d.versions.length <= 6, 'versions must list one to six versions');
  for (const v of d.versions || []) {
    need(NAME.test(v.id ?? '') && NAME.test(v.direction ?? ''), `a version's id and direction must be plain names (${String(v.id).slice(0, 40)})`);
    need(str(v.name, 80), `version ${v.id} needs a name`);
    need(typeof v.choosable === 'boolean', `version ${v.id} must say whether it can be chosen`);
    need(v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings), `version ${v.id} needs its settings`);
    need(Array.isArray(v.section_order) && v.section_order.every((s) => NAME.test(s)), `version ${v.id} needs its home page's order of sections`);
    need(Array.isArray(v.pages) && v.pages.length >= 1 && v.pages.length <= 24, `version ${v.id} must list one to 24 pages`);
    for (const p of v.pages || []) need(PAGE.test(p.path ?? '') && str(p.title, 200) && NAME.test(p.kind ?? '') && Array.isArray(p.parts) && p.parts.length <= 40 && p.parts.every((x) => NAME.test(x)), `version ${v.id} has a page that is not a path with a title, a kind and its parts`);
    need(v.checks && typeof v.checks === 'object', `version ${v.id} needs its checks`);
    need(v.only_one === undefined || (str(v.only_one, 600) && d.versions.length === 1), `version ${v.id} may say why it is the only one, in up to 600 characters, only where it is the round's one version`);
    need(v.addable === undefined || (Array.isArray(v.addable) && v.addable.length <= 40 && v.addable.every((s) => NAME.test(s))), `version ${v.id}'s parts to add must be a list of plain names`);
    need(v.origin === undefined || (v.origin && typeof v.origin === 'object' && !Array.isArray(v.origin) && (v.origin.section_order === undefined || (Array.isArray(v.origin.section_order) && v.origin.section_order.every((s) => NAME.test(s))))), `version ${v.id}'s first form must be its settings and home page's order`);
    need(checkHistory(v.history), `version ${v.id}'s earlier changes must each be a round, a setting, the value before and after, and what was asked`);
    need(v.looks === undefined || (v.looks && typeof v.looks === 'object' && !Array.isArray(v.looks)), `version ${v.id}'s looks must be a group of fields`);
    need(v.arrangement === undefined || (v.arrangement && typeof v.arrangement === 'object' && !Array.isArray(v.arrangement)), `version ${v.id}'s arrangement must be a group of fields`);
    need(v.earlier === undefined || (v.earlier === true && v.choosable === false), `version ${v.id} can be shown from an earlier round only to compare`);
    need(checkPreviews(v), `version ${v.id}'s drawings of layout changes must each name a layout setting, the value it goes to, its page in this version's folder and the part that changed`);
    need(checkCannot(v.checks?.cannot), `version ${v.id} lists a must-have we can't build that is not an id and text, with what it is, why, and one to three ways to do instead`);
  }
  need(new Set((d.versions || []).map((v) => v.id)).size === (d.versions || []).length, 'two versions share an id');
  need((d.versions || []).some((v) => v.choosable), 'at least one version must be one that can be chosen');
  need(Array.isArray(d.people) && d.people.length >= 1 && d.people.length <= 12, 'people must list one to twelve people');
  for (const p of d.people || []) need(NAME.test(p.id ?? '') && str(p.role, 80) && typeof p.decider === 'boolean', 'each person needs an id, a role (their job, never a name) and whether they decide');
  need((d.people || []).filter((p) => p.decider).length === 1, 'exactly one person decides');
  need(new Set((d.people || []).map((p) => p.id)).size === (d.people || []).length, 'two people share an id');
  need(Array.isArray(d.locked ?? []) && Array.isArray(d.rules ?? []), 'locked and rules must be lists');
  need(Number.isInteger(d.conflicts_open ?? 0), 'conflicts_open must be a whole number');
  bad.push(...checkFacts(d.facts));
  bad.push(...checkSchemaFacts(d.schema_facts));
  bad.push(...checkCarried(d));
  bad.push(...checkStated(d.stated, d.facts));
  return bad;
}

// The choices for must-haves we can't build that the round starts from, carried from an earlier
// round by the brief (review/build.js, carriedChoices): each about such a must-have of a version
// that can be chosen, one of the ways offered for it, made by the round's decision-maker in an
// earlier round. The store keeps them as the decision-maker's own choices, which they may change.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function checkCarried(d) {
  if (d.cannot_chosen === undefined) return [];
  const list = d.cannot_chosen;
  if (!Array.isArray(list) || list.length > 20) return ['cannot_chosen must be a list of up to 20 choices'];
  const decider = Array.isArray(d.people) ? d.people.find((p) => p?.decider)?.id : undefined;
  const offered = (d.versions || []).filter((v) => v?.choosable).flatMap((v) => (Array.isArray(v.checks?.cannot) ? v.checks.cannot : []));
  const bad = [];
  const seen = new Set();
  for (const c of list) {
    const r = offered.find((x) => x?.id === c?.rule);
    // A rule that is not well formed is refused by checkCannot; its ways are not read here.
    if (!r || !checkCannot([r]) || !choicesFor(r).some((x) => x.id === c.choice)) { bad.push(`a choice carried from an earlier round is not one of the ways offered for a must-have of this round that we can't build (${String(c?.rule).slice(0, 40)})`); continue; }
    if (seen.has(c.rule)) bad.push(`two choices are carried for ${c.rule}`);
    seen.add(c.rule);
    if (c.by !== decider) bad.push(`the choice carried for ${c.rule} was made by ${String(c.by).slice(0, 40)}, who does not decide this round`);
    if (!DAY.test(String(c.at)) || Number.isNaN(Date.parse(`${c.at}T00:00:00Z`)) || new Date(`${c.at}T00:00:00Z`).toISOString().slice(0, 10) !== c.at) bad.push(`the choice carried for ${c.rule} has no day it was made`);
    if (!Number.isInteger(c.round) || c.round < 1 || c.round >= d.n) bad.push(`the choice carried for ${c.rule} is not from an earlier round`);
  }
  return bad;
}

// A carried choice is kept at the start of the day it was made: the brief keeps the day alone.
const carriedAt = (c) => Math.floor(Date.parse(`${c.at}T00:00:00Z`) / 1000);

// --- what the store keeps, read back as one round ---------------------------------------------
async function loadRound(db, id) {
  const q = (sql) => db.prepare(sql).bind(id);
  const [r, people, marks, scores, views, borrows, answers, ticks, moves, facts, cannot, given] = await db.batch([
    q('SELECT * FROM rounds WHERE id = ?1'),
    q('SELECT id, role, decider, account, link_from, handed_in_at, last_act_at FROM people WHERE round_id = ?1 ORDER BY rowid'),
    q('SELECT by, version, page, part, verdict, aspect, way, comment, at, late FROM marks WHERE round_id = ?1 ORDER BY at, rowid'),
    q('SELECT by, version, score, works, turn_down, at FROM scores WHERE round_id = ?1 ORDER BY at, rowid'),
    q('SELECT by, version, width, at FROM views WHERE round_id = ?1 ORDER BY at, rowid'),
    q('SELECT by, into_v, from_v, set_name, at, late FROM borrows WHERE round_id = ?1 ORDER BY at, rowid'),
    q('SELECT line, answer, reopen, by, at FROM answers WHERE round_id = ?1'),
    q('SELECT version, rule, by, at FROM ticks WHERE round_id = ?1'),
    q("SELECT by, act, body, at FROM history WHERE round_id = ?1 AND act IN ('hand-over', 'decider') ORDER BY seq"),
    q('SELECT fact, answer, words, by, at FROM facts WHERE round_id = ?1'),
    q('SELECT rule, choice, by, at FROM cannot_build WHERE round_id = ?1'),
    q('SELECT fact, answer, given, by, at FROM schema_facts WHERE round_id = ?1'),
  ]);
  const row = r.results[0];
  if (!row) return null;
  const def = JSON.parse(row.definition);
  return {
    id: row.id, n: row.n, state: row.state, base: row.base, opened_at: row.opened_at, decided_at: row.decided_at, decided_by: row.decided_by, acts: row.acts,
    def,
    outcome: row.outcome ? JSON.parse(row.outcome) : null,
    people: people.results.map((p) => ({ ...p, decider: p.decider === 1 })),
    marks: marks.results.map((m) => ({ ...m, late: m.late === 1, aspect: m.aspect ?? undefined, way: m.way ?? undefined })),
    scores: scores.results,
    views: views.results,
    borrows: borrows.results.map((b) => ({ by: b.by, into: b.into_v, from: b.from_v, set: b.set_name, at: b.at, late: b.late === 1 })),
    answers: Object.fromEntries(answers.results.map((a) => [a.line, { answer: a.answer, reopen: a.reopen === 1, by: a.by, at: a.at }])),
    ticks: ticks.results,
    // The decision-maker's answer to each fact the round lists as unconfirmed.
    facts: Object.fromEntries(facts.results.map((f) => [f.fact, { answer: f.answer, ...(f.words != null ? { words: f.words } : {}), by: f.by, at: f.at }])),
    // The decision-maker's answer to each fact the schema data lacks that only the company can give.
    given: Object.fromEntries(given.results.map((g) => [g.fact, { answer: g.answer, ...(g.given != null ? { given: JSON.parse(g.given) } : {}), by: g.by, at: g.at }])),
    // The decision-maker's choice for each must-have no site here can have. One carried from an
    // earlier round, and not changed since, says which round it was made in.
    cannot: Object.fromEntries(cannot.results.map((c) => {
      const was = (def.cannot_chosen || []).find((x) => x.rule === c.rule && x.choice === c.choice && x.by === c.by && carriedAt(x) === c.at);
      return [c.rule, { choice: c.choice, by: c.by, at: c.at, ...(was ? { from_round: was.round } : {}) }];
    })),
    // How the decision moved in this round, in order: handed over by the decision-maker, or
    // named by the account holder after five working days of silence.
    moves: moves.results.map((h) => {
      const body = JSON.parse(h.body);
      return h.act === 'hand-over'
        ? { how: 'hand_over', from: h.by, to: body.to, at: iso(h.at) }
        : { how: 'named', from: body.from, to: body.to, by: 'account', silent_since: body.silent_since, at: iso(h.at) };
    }),
  };
}

// The marks that count for the round's list: those of people who have handed in. A person
// still at work may change their mind; one who handed in late is in, marked late.
function countedLines(round) {
  const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
  return linesFor(round.def, round.marks.filter((m) => done.has(m.by)), round.borrows.filter((b) => done.has(b.by)), round.base);
}

export function createReviewStore({ clock = Date.now, log = (line) => console.error(line) } = {}) {
  async function whoIs(request, env) {
    const m = /^Bearer (rv_[pm]_[A-Za-z0-9_-]{40,60}|[A-Za-z0-9_-]{20,200})$/.exec(request.headers.get('authorization') || '');
    if (!m) return null;
    const hash = await sha256hex(m[1]);
    if (m[1].startsWith('rv_p_')) {
      const row = await env.DB.prepare('SELECT round_id, id, account, link_from FROM people WHERE token_hash = ?1').bind(hash).first();
      return row ? { person: row.id, round: row.round_id, account: row.account, link: row.link_from } : null;
    }
    if (m[1].startsWith('rv_m_')) {
      const row = await env.DB.prepare('SELECT id FROM rounds WHERE manage_hash = ?1').bind(hash).first();
      return row ? { manage: true, round: row.id, account: 'account' } : null;
    }
    const adminHash = String(env.ADMIN_TOKEN_SHA256 || '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(adminHash) && sameText(hash, adminHash)) return { admin: true };
    return null;
  }

  // One act: the change itself, its line in the history, and the round's count of acts.
  async function act(db, round, who, name, body, statements) {
    if (round.acts >= LIMITS.actsPerRound) return refuse(429, 'too_many', 'This round has taken as many changes as one round may. The account holder can open a new round.');
    const at = now(clock);
    await db.batch([
      ...statements(at),
      db.prepare('INSERT INTO history (round_id, by, account, act, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(round.id, who.person ?? 'account', who.account, name, JSON.stringify(body), at),
      db.prepare('UPDATE rounds SET acts = acts + 1 WHERE id = ?1').bind(round.id),
      ...(who.person ? [db.prepare('UPDATE people SET last_act_at = ?1 WHERE round_id = ?2 AND id = ?3').bind(at, round.id, who.person)] : []),
    ]);
    return null;
  }

  // --- opening a round ----------------------------------------------------------------------
  // With an Idempotency-Key, a round is opened once for that key. The same key again finds that
  // round: if nobody has acted in it yet, its links and manage token are made anew and given in
  // the answer (200, "again"), and the first answer's no longer open anything, since only their
  // digests were kept and whoever asks again has lost them. A round in which someone has acted
  // is refused (409): its links are out, and the manage token reads it. A key that opened a
  // round for another site or round number is refused too.
  const OPEN_KEY = /^[A-Za-z0-9_-]{16,128}$/;
  async function openedBefore(env, key, d) {
    const row = await env.DB.prepare('SELECT id, site, n, state, acts, opened_at, definition FROM rounds WHERE open_key = ?1').bind(key).first();
    if (!row) return null;
    if (row.site !== d.site || row.n !== d.n) return refuse(409, 'key_used', `This key opened round ${row.n} of another site or number. Send a new key for a new round.`);
    const acted = await env.DB.prepare('SELECT COUNT(*) AS n FROM people WHERE round_id = ?1 AND (handed_in_at IS NOT NULL OR last_act_at IS NOT NULL)').bind(row.id).first();
    if (row.state !== 'open' || row.acts > 0 || acted.n > 0) return refuse(409, 'round_in_use', 'The round this key opened is in use: its links are with its people. Read it with its manage token.', { round: row.id });
    const def = JSON.parse(row.definition);
    const manage = randomToken('m');
    const links = {};
    const at = now(clock);
    const statements = [env.DB.prepare('UPDATE rounds SET manage_hash = ?1 WHERE id = ?2').bind(await sha256hex(manage), row.id)];
    for (const p of def.people) {
      const token = randomToken('p');
      links[p.id] = token;
      statements.push(env.DB.prepare('UPDATE people SET token_hash = ?1 WHERE round_id = ?2 AND id = ?3').bind(await sha256hex(token), row.id, p.id));
    }
    statements.push(env.DB.prepare('INSERT INTO history (round_id, by, account, act, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(row.id, 'account', 'admin', 'open-again', JSON.stringify({ site: row.site, n: row.n }), at));
    await env.DB.batch(statements);
    log(`review: round ${row.id} of ${row.site}, round ${row.n}, asked for again by its key: new links`);
    return json(200, { ok: true, again: true, round: row.id, opened_at: iso(row.opened_at), passed_over_at: iso(workingDaysAfter(row.opened_at)), links, manage });
  }

  async function openRound(request, env) {
    const key = request.headers.get('idempotency-key');
    if (key != null && !OPEN_KEY.test(key)) return refuse(400, 'bad_key', 'An Idempotency-Key is 16 to 128 letters, digits, "-" or "_".');
    const body = await readJson(request, MAX_DEFINITION);
    if (body.tooLarge) return refuse(413, 'too_large', `A round's definition is at most ${MAX_DEFINITION / 1024} KB.`);
    if (body.broken) return refuse(400, 'bad_request', 'The body is not JSON.');
    const bad = checkDefinition(body.value);
    if (bad.length) return json(422, { ok: false, error: 'invalid', message: bad.join('; ') });
    const d = body.value;
    if (key != null) {
      const before = await openedBefore(env, key, d);
      if (before) return before;
    }
    const id = randomId('r');
    const manage = randomToken('m');
    const links = {};
    const at = now(clock);
    const statements = [env.DB.prepare('INSERT INTO rounds (id, site, n, definition, opened_at, manage_hash, open_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(id, d.site, d.n, JSON.stringify(d), at, await sha256hex(manage), key ?? null)];
    for (const p of d.people) {
      const token = randomToken('p');
      links[p.id] = token;
      statements.push(env.DB.prepare('INSERT INTO people (round_id, id, role, decider, token_hash, account) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, p.id, p.role, p.decider ? 1 : 0, await sha256hex(token), randomId('a')));
    }
    statements.push(env.DB.prepare('INSERT INTO history (round_id, by, account, act, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, 'account', 'admin', 'open', JSON.stringify({ site: d.site, n: d.n, versions: d.versions.map((v) => v.id), people: d.people.map((p) => p.id) }), at));
    // A choice made in an earlier round for a must-have we can't build holds here, as the
    // decision-maker's own, until they change it: approval does not ask for it again.
    for (const c of d.cannot_chosen || []) {
      statements.push(env.DB.prepare('INSERT INTO cannot_build (round_id, rule, choice, by, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, c.rule, c.choice, c.by, carriedAt(c)));
      statements.push(env.DB.prepare('INSERT INTO history (round_id, by, account, act, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, 'account', 'admin', 'cannot-carried', JSON.stringify({ rule: c.rule, choice: c.choice, by: c.by, round: c.round }), at));
    }
    try { await env.DB.batch(statements); } catch (e) {
      // Two asks with one key at the same moment: the second finds the first's round.
      if (key != null && /UNIQUE|constraint/i.test(String(e?.message || e))) {
        const before = await openedBefore(env, key, d);
        if (before) return before;
      }
      throw e;
    }
    log(`review: opened round ${id} of ${d.site}, round ${d.n}`);
    return json(201, { ok: true, round: id, opened_at: iso(at), passed_over_at: iso(workingDaysAfter(at)), links, manage });
  }

  // --- what a person's screen shows ---------------------------------------------------------
  function stateFor(round, me, at) {
    const self = round.people.find((p) => p.id === me);
    const handedIn = self.handed_in_at != null;
    const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
    const others = handedIn ? {
      marks: round.marks.filter((m) => m.by !== me && done.has(m.by)),
      scores: round.scores.filter((s) => s.by !== me && done.has(s.by)),
      borrows: round.borrows.filter((b) => b.by !== me && done.has(b.by)),
    } : null;
    const out = {
      ok: true,
      me: { id: me, role: self.role, decider: self.decider, state: personState(round, self, at), handed_in: handedIn, to_score: toScore(round, me).map((v) => v.id) },
      round: { n: round.n, company: round.def.company, state: round.state, base: round.base, opened_at: iso(round.opened_at), passed_over_at: iso(passedOverAt(round)) },
      people: round.people.map((p) => ({ id: p.id, role: p.role, decider: p.decider, state: personState(round, p, at) })),
      versions: round.def.versions.map((v) => ({ id: v.id, direction: v.direction, name: v.name, idea: v.idea, first_five_seconds: v.first_five_seconds, choosable: v.choosable, compare_to: v.compare_to, only_one: v.only_one, ...(v.earlier ? { earlier: true } : {}), pages: v.pages, section_order: v.section_order, addable: v.addable || [] })),
      mine: {
        marks: round.marks.filter((m) => m.by === me),
        scores: round.scores.filter((s) => s.by === me),
        borrows: round.borrows.filter((b) => b.by === me),
        views: round.views.filter((v) => v.by === me),
      },
      others,
    };
    if (self.decider && handedIn) {
      const lines = round.base ? countedLines(round) : [];
      out.decide = {
        // Only their own choices for what we can't build, as approval's gate counts them: one written
        // by the one before them, as the role moved, is not shown as made.
        lines, answers: round.answers, ticks: round.ticks, cannot: Object.fromEntries(Object.entries(round.cannot || {}).filter(([, c]) => c.by === me)),
        facts: { list: round.def.facts || [], answers: factsAnswered(round), stated: round.def.stated || [] },
        schema_facts: { list: round.def.schema_facts || [], answers: schemaFactsAnswered(round) },
        send: sendGate(round, lines, at),
        approve: Object.fromEntries(round.def.versions.filter((v) => v.choosable).map((v) => [v.id, { why: approveGate(round, lines, v.id, at), statement: approvalStatement(v, round), human: (v.checks?.human || []).map((r) => ({ ...r, list: listOf(round, r) })), cannot: (v.checks?.cannot || []).map((r) => ({ ...r, choices: choicesFor(r) })) }])),
      };
    }
    if (round.outcome) out.outcome = round.outcome;
    return out;
  }

  // --- a person's acts ----------------------------------------------------------------------
  async function personAct(request, env, who, path) {
    const round = await loadRound(env.DB, who.round);
    if (!round) return refuse(404, 'no_round', 'This round is gone.');
    const at = now(clock);
    const self = round.people.find((p) => p.id === who.person);
    if (request.method === 'GET' && path === 'state') return json(200, stateFor(round, who.person, at));

    if (!['PUT', 'POST', 'DELETE'].includes(request.method)) return refuse(405, 'method', 'That is not something this address does.');
    // A post that is not JSON from a page is refused: a form of another site cannot send one.
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return refuse(415, 'json_only', 'Send JSON.');
    const body = await readJson(request, LIMITS.body);
    if (body.tooLarge) return refuse(413, 'too_large', `A request is at most ${LIMITS.body / 1024} KB.`);
    if (body.broken) return refuse(400, 'bad_request', 'The body is not JSON.');
    const b = body.value ?? {};
    if (round.state !== 'open') return refuse(409, 'decided', round.state === 'approved' ? 'This round ended with an approval: nothing more can be marked here.' : 'This round is decided. Your view counts in the next round.');
    const late = personState(round, self, at) === 'passed_over' || personState(round, self, at) === 'handed_in_late';
    // What a person handed in is kept as they gave it: the others, and the decision-maker's
    // answers, rest on it. Changing it afterwards would put words in the outcome that the
    // decision-maker never saw, and let a first look be rewritten after seeing everyone else's.
    const own = ['PUT mark', 'DELETE mark', 'PUT score', 'PUT borrow', 'DELETE borrow'];
    if (self.handed_in_at != null && own.includes(`${request.method} ${path}`)) return refuse(409, 'handed_in', 'You have handed in: your scores and marks are kept as you gave them. What you think now counts in the next round.');
    const version = (id) => round.def.versions.find((v) => v.id === id);
    const done = (name, kept, statements) => act(env.DB, round, who, name, kept, statements).then(async (stop) => stop || json(200, stateFor(await loadRound(env.DB, round.id), who.person, now(clock))));

    switch (`${request.method} ${path}`) {
      case 'PUT mark': {
        const v = version(b.version);
        const page = v?.pages.find((p) => p.path === b.page);
        if (!page) return refuse(422, 'invalid', 'This round has no such version or page.');
        // A part the home page can take is marked to be added: it is not on the page yet.
        const adding = b.verdict === 'change' && ASPECTS[b.aspect]?.ways?.[b.way]?.add;
        if (adding) {
          if (page.kind !== 'home' || !(v.addable || []).includes(b.part)) return refuse(422, 'invalid', `Only a part this version can show goes onto its home page${(v.addable || []).length ? `: ${v.addable.map(partLabel).join(', ')}` : '; it has none to add'}.`);
        } else if (!page.parts.includes(b.part)) return refuse(422, 'invalid', 'That page has no such part.');
        if (!VERDICTS.includes(b.verdict)) return refuse(422, 'invalid', 'A mark is keep, change or drop.');
        if (b.verdict === 'change') {
          if (!ASPECTS[b.aspect]) return refuse(422, 'invalid', `A change says what it is about: ${Object.keys(ASPECTS).join(', ')}.`);
          if (!ASPECTS[b.aspect].ways[b.way ?? 'other']) return refuse(422, 'invalid', `A change of ${b.aspect} goes one of these ways: ${Object.keys(ASPECTS[b.aspect].ways).join(', ')}.`);
        } else if (b.aspect != null || b.way != null) return refuse(422, 'invalid', 'Only a change says what it is about.');
        const comment = personText(b.comment, LIMITS.comment);
        if (!comment.ok) return refuse(422, 'invalid', `The comment ${comment.reason}.`);
        const has = round.marks.some((m) => m.by === who.person && m.version === v.id && m.page === page.path && m.part === b.part);
        if (!has && round.marks.filter((m) => m.by === who.person).length >= LIMITS.marksPerPerson) return refuse(429, 'too_many', `One person can make ${LIMITS.marksPerPerson} marks in a round.`);
        const kept = { version: v.id, page: page.path, part: b.part, verdict: b.verdict, ...(b.verdict === 'change' ? { aspect: b.aspect, way: b.way ?? 'other' } : {}), comment: comment.value, late };
        return done('mark', kept, (t) => [env.DB.prepare(`INSERT INTO marks (round_id, by, version, page, part, verdict, aspect, way, comment, at, late) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
          ON CONFLICT (round_id, by, version, page, part) DO UPDATE SET verdict = excluded.verdict, aspect = excluded.aspect, way = excluded.way, comment = excluded.comment, at = excluded.at, late = excluded.late`)
          .bind(round.id, who.person, kept.version, kept.page, kept.part, kept.verdict, kept.aspect ?? null, kept.way ?? null, kept.comment, t, late ? 1 : 0)]);
      }
      case 'DELETE mark': {
        const has = round.marks.some((m) => m.by === who.person && m.version === b.version && m.page === b.page && m.part === b.part);
        if (!has) return refuse(404, 'no_mark', 'You have no mark there.');
        return done('unmark', { version: b.version, page: b.page, part: b.part }, () => [env.DB.prepare('DELETE FROM marks WHERE round_id = ?1 AND by = ?2 AND version = ?3 AND page = ?4 AND part = ?5').bind(round.id, who.person, b.version, b.page, b.part)]);
      }
      case 'PUT score': {
        const v = version(b.version);
        if (!v) return refuse(422, 'invalid', 'This round has no such version.');
        if (!Number.isInteger(b.score) || b.score < 1 || b.score > 5) return refuse(422, 'invalid', 'A score is a whole number from 1 to 5.');
        const works = personText(b.works, LIMITS.line, { lines: false });
        const turn = personText(b.turn_down, LIMITS.line, { lines: false });
        if (!works.ok) return refuse(422, 'invalid', `"What works" ${works.reason}.`);
        if (!turn.ok) return refuse(422, 'invalid', `"What would make you turn it down" ${turn.reason}.`);
        const kept = { version: v.id, score: b.score, works: works.value, turn_down: turn.value };
        return done('score', kept, (t) => [env.DB.prepare(`INSERT INTO scores (round_id, by, version, score, works, turn_down, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
          ON CONFLICT (round_id, by, version) DO UPDATE SET score = excluded.score, works = excluded.works, turn_down = excluded.turn_down, at = excluded.at`).bind(round.id, who.person, v.id, b.score, kept.works, kept.turn_down, t)]);
      }
      case 'POST view': {
        const v = version(b.version);
        if (!v || !['desktop', 'phone'].includes(b.width)) return refuse(422, 'invalid', 'A view names a version of this round, and a width: desktop or phone.');
        if (round.views.some((x) => x.by === who.person && x.version === v.id && x.width === b.width)) return json(200, stateFor(round, who.person, at));
        return done('view', { version: v.id, width: b.width }, (t) => [env.DB.prepare('INSERT INTO views (round_id, by, version, width, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING').bind(round.id, who.person, v.id, b.width, t)]);
      }
      case 'PUT borrow':
      case 'DELETE borrow': {
        const into = version(b.into), from = version(b.from);
        if (!into?.choosable || !from || from.id === into.id || !SETS[b.set]) return refuse(422, 'invalid', `Take a set (${Object.keys(SETS).join(', ')}) from one version of this round into another that can be chosen.`);
        if (request.method === 'DELETE') return done('unborrow', { into: into.id, from: from.id, set: b.set }, () => [env.DB.prepare('DELETE FROM borrows WHERE round_id = ?1 AND by = ?2 AND into_v = ?3 AND from_v = ?4 AND set_name = ?5').bind(round.id, who.person, into.id, from.id, b.set)]);
        return done('borrow', { into: into.id, from: from.id, set: b.set, late }, (t) => [env.DB.prepare('INSERT INTO borrows (round_id, by, into_v, from_v, set_name, at, late) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT DO NOTHING').bind(round.id, who.person, into.id, from.id, b.set, t, late ? 1 : 0)]);
      }
      case 'POST hand-in': {
        const missing = toScore(round, who.person);
        if (missing.length) return refuse(409, 'scores_first', `Give each version a score first: ${missing.map((v) => v.name).join(', ')}.`);
        if (self.handed_in_at != null) return json(200, stateFor(round, who.person, at));
        return done('hand-in', { late }, (t) => [env.DB.prepare('UPDATE people SET handed_in_at = ?1 WHERE round_id = ?2 AND id = ?3 AND handed_in_at IS NULL').bind(t, round.id, who.person)]);
      }
    }

    // The decision-maker's acts. Everyone else is told whose they are.
    const decisions = ['PUT base', 'PUT answer', 'PUT tick', 'PUT fact', 'DELETE fact', 'PUT schema-fact', 'DELETE schema-fact', 'PUT cannot', 'DELETE cannot', 'POST send', 'POST approve', 'POST hand-over'];
    if (!decisions.includes(`${request.method} ${path}`)) return refuse(404, 'no_route', 'Nothing answers at this address.');
    if (!self.decider) return refuse(403, 'not_decider', `Only ${deciderOf(round)?.role ?? 'the decision-maker'} decides in this round.`);
    if (who.link === 'replaced') return refuse(403, 'replaced_link', 'This link was given by the account holder in place of your own, so it can mark but not decide: nobody but you may act as the decision-maker. Hand the role to another person, or wait: after five working days of silence the account holder can name a new decision-maker, who gets a link that decides.');
    if (self.handed_in_at == null && path !== 'hand-over') return refuse(409, 'hand_in_first', 'Hand in your own marks first: you decide once you have given yours.');
    const lines = round.base ? countedLines(round) : [];
    if (path === 'fact') {
      const fact = (round.def.facts || []).find((f) => f.id === b.fact);
      if (request.method === 'DELETE') {
        if (!round.facts[fact?.id]) return refuse(404, 'no_answer', 'You have given no answer to that fact.');
        return done('unfact', { fact: fact.id }, () => [env.DB.prepare('DELETE FROM facts WHERE round_id = ?1 AND fact = ?2').bind(round.id, fact.id)]);
      }
      const a = factAnswer(fact, b);
      if (!a.ok) return refuse(422, 'invalid', a.reason);
      return done('fact', a.kept, (t) => [env.DB.prepare(`INSERT INTO facts (round_id, fact, answer, words, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT (round_id, fact) DO UPDATE SET answer = excluded.answer, words = excluded.words, by = excluded.by, at = excluded.at`).bind(round.id, a.kept.fact, a.kept.answer, a.kept.words ?? null, who.person, t)]);
    }
    if (path === 'schema-fact') {
      // A fact the site's schema data lacks that only the company can give: the decision-maker
      // gives it, or answers that there is none.
      const fact = (round.def.schema_facts || []).find((f) => f.id === b.fact);
      if (request.method === 'DELETE') {
        if (!round.given[fact?.id]) return refuse(404, 'no_answer', 'You have given no answer to that fact.');
        return done('unschema-fact', { fact: fact.id }, () => [env.DB.prepare('DELETE FROM schema_facts WHERE round_id = ?1 AND fact = ?2').bind(round.id, fact.id)]);
      }
      const a = schemaAnswer(fact, b, new Date(at * 1000).toISOString().slice(0, 10));
      if (!a.ok) return refuse(422, 'invalid', a.reason);
      return done('schema-fact', a.kept, (t) => [env.DB.prepare(`INSERT INTO schema_facts (round_id, fact, answer, given, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT (round_id, fact) DO UPDATE SET answer = excluded.answer, given = excluded.given, by = excluded.by, at = excluded.at`).bind(round.id, a.kept.fact, a.kept.answer, a.kept.given ? JSON.stringify(a.kept.given) : null, who.person, t)]);
    }
    if (path === 'cannot') {
      // A must-have no site here can have: the decision-maker chooses one of the ways we can do
      // instead, or to leave it out. The must-have stays in the brief either way. Only a version
      // that can be chosen asks it: one shown from an earlier round, to compare, never does.
      // A choice kept for this round can always be taken back, whichever version listed its rule.
      if (request.method === 'DELETE' && typeof b.rule === 'string' && Object.hasOwn(round.cannot, b.rule)) {
        return done('uncannot', { rule: b.rule }, () => [env.DB.prepare('DELETE FROM cannot_build WHERE round_id = ?1 AND rule = ?2').bind(round.id, b.rule)]);
      }
      const rule = round.def.versions.filter((v) => v.choosable).flatMap((v) => v.checks?.cannot || []).find((r) => r.id === b.rule);
      if (!rule) return refuse(422, 'invalid', 'This round has no such must-have that we can\'t build.');
      if (request.method === 'DELETE') return refuse(404, 'no_answer', 'You have made no choice for that must-have.');
      if (!choicesFor(rule).some((c) => c.id === b.choice)) return refuse(422, 'invalid', `Choose one of: ${choicesFor(rule).map((c) => c.id).join(', ')}.`);
      return done('cannot', { rule: rule.id, choice: b.choice }, (t) => [env.DB.prepare(`INSERT INTO cannot_build (round_id, rule, choice, by, at) VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT (round_id, rule) DO UPDATE SET choice = excluded.choice, by = excluded.by, at = excluded.at`).bind(round.id, rule.id, b.choice, who.person, t)]);
    }
    switch (path) {
      case 'base': {
        const v = version(b.version);
        if (!v?.choosable) return refuse(422, 'invalid', 'Choose one of the versions that can be chosen.');
        if (round.base === v.id) return json(200, stateFor(round, who.person, at));
        // The list is the chosen version's: answers given to another version's list do not carry over.
        return done('base', { version: v.id }, () => [env.DB.prepare('UPDATE rounds SET base = ?1 WHERE id = ?2').bind(v.id, round.id), env.DB.prepare('DELETE FROM answers WHERE round_id = ?1').bind(round.id)]);
      }
      case 'answer': {
        const l = lines.find((x) => x.key === b.line);
        if (!l) return refuse(422, 'invalid', 'The list has no such change.');
        if (!['accept', 'decline', 'later'].includes(b.answer)) return refuse(422, 'invalid', 'Answer accept, decline or later.');
        const reopen = b.answer === 'accept' && (l.reopens.length || l.breaks.length);
        if (reopen && b.reopen !== true && l.settles) return refuse(409, 'reopens', `This change puts back a settled point: ${l.reopens.join('; ')}. Choose between the two once: decline it to keep what was settled, or accept it, saying so (reopen: true), to change it. What you choose is built, and settles it.`);
        if (reopen && b.reopen !== true) return refuse(409, 'reopens', `This change reopens a settled point: ${[...l.reopens, ...l.breaks.map((x) => `the ${x.list === 'must_have' ? 'must-have' : 'must-not'} "${x.text}"`)].join('; ')}. Accept it as a reopening only if you agree to reopen that point; the team then takes it back to the brief.`);
        if (b.answer === 'accept') {
          const clash = l.alternatives.find((k) => round.answers[k]?.answer === 'accept');
          if (clash) return refuse(409, 'clash', `You accepted another change to the same thing: "${lines.find((x) => x.key === clash)?.what}". Decline that one first.`);
        }
        return done('answer', { line: l.key, answer: b.answer, reopen: Boolean(reopen) }, (t) => [env.DB.prepare(`INSERT INTO answers (round_id, line, answer, reopen, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
          ON CONFLICT (round_id, line) DO UPDATE SET answer = excluded.answer, reopen = excluded.reopen, by = excluded.by, at = excluded.at`).bind(round.id, l.key, b.answer, reopen ? 1 : 0, who.person, t)]);
      }
      case 'tick': {
        const v = version(b.version);
        const rule = v?.checks?.human?.find((r) => r.id === b.rule);
        if (!rule) return refuse(422, 'invalid', 'That version has no such thing for a person to check.');
        if (b.ticked === false) return done('untick', { version: v.id, rule: rule.id }, () => [env.DB.prepare('DELETE FROM ticks WHERE round_id = ?1 AND version = ?2 AND rule = ?3').bind(round.id, v.id, rule.id)]);
        return done('tick', { version: v.id, rule: rule.id }, (t) => [env.DB.prepare('INSERT INTO ticks (round_id, version, rule, by, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING').bind(round.id, v.id, rule.id, who.person, t)]);
      }
      case 'send': {
        const why = sendGate(round, lines, at);
        if (why.length) return refuse(409, 'not_yet', why.join(' '), { why });
        const outcome = outcomeOf(round, lines, { kind: 'next_round', by: who.person, account: who.account, link: who.link, at: iso(at), version: round.base });
        return done('send', { base: round.base, changes: outcome.changes.length }, (t) => [env.DB.prepare("UPDATE rounds SET state = 'decided', decided_at = ?1, decided_by = ?2, outcome = ?3 WHERE id = ?4 AND state = 'open'").bind(t, who.person, JSON.stringify(outcome), round.id)]);
      }
      case 'approve': {
        const v = version(b.version);
        const why = approveGate(round, lines, b.version, at);
        if (why.length) return refuse(409, 'not_yet', why.join(' '), { why });
        // The press carries the sentence it was shown with: an approval of other words, or of
        // another version, is not this one.
        if (b.statement !== approvalStatement(v, round)) return refuse(422, 'statement', 'The approval must carry the sentence shown with it, for this version.');
        const outcome = outcomeOf(round, lines, { kind: 'approved', by: who.person, account: who.account, link: who.link, at: iso(at), version: v.id, statement: b.statement });
        return done('approve', { version: v.id, statement: b.statement }, (t) => [env.DB.prepare("UPDATE rounds SET state = 'approved', base = ?1, decided_at = ?2, decided_by = ?3, outcome = ?4 WHERE id = ?5 AND state = 'open'").bind(v.id, t, who.person, JSON.stringify(outcome), round.id)]);
      }
      case 'hand-over': {
        const to = round.people.find((p) => p.id === b.to);
        if (!to || to.id === who.person) return refuse(422, 'invalid', 'Name another person of this round.');
        if (to.link_from === 'replaced') return refuse(409, 'replaced_link', `${to.role}'s link was given by the account holder in place of their own, so it cannot decide. Hand the role to another person.`);
        return done('hand-over', { to: to.id }, (t) => deciderMoves(env.DB, round, to.id, t));
      }
    }
    return refuse(404, 'no_route', 'Nothing answers at this address.');
  }

  // The decider moves: the old one first, so the round never has two. The move counts as the
  // new decider's last act, at its time: their five working days of silence, before the account
  // holder may name someone in their place, start here and not at some older act of theirs.
  const deciderMoves = (db, round, to, at) => [
    db.prepare('UPDATE people SET decider = 0 WHERE round_id = ?1 AND decider = 1').bind(round.id),
    db.prepare('UPDATE people SET decider = 1, last_act_at = ?3 WHERE round_id = ?1 AND id = ?2').bind(round.id, to, at),
    // What the decider answered was theirs: a new decider starts the list again.
    db.prepare('DELETE FROM answers WHERE round_id = ?1').bind(round.id),
    db.prepare('DELETE FROM ticks WHERE round_id = ?1').bind(round.id),
    db.prepare('DELETE FROM facts WHERE round_id = ?1').bind(round.id),
    db.prepare('DELETE FROM cannot_build WHERE round_id = ?1').bind(round.id),
    db.prepare('DELETE FROM schema_facts WHERE round_id = ?1').bind(round.id),
  ];

  // --- the account holder's acts ------------------------------------------------------------
  async function manageAct(request, env, who, path) {
    const round = await loadRound(env.DB, who.round);
    if (!round) return refuse(404, 'no_round', 'This round is gone.');
    const at = now(clock);
    if (request.method === 'GET' && path === 'round') {
      const history = await env.DB.prepare('SELECT seq, by, account, act, body, at FROM history WHERE round_id = ?1 ORDER BY seq').bind(round.id).all();
      const { def, moves, ...rest } = round;
      // A person's marks, scores and sets taken are theirs until they hand in, here as on every
      // screen: the account holder sees that they are at work, and not what they think yet.
      const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
      const ownActs = ['mark', 'unmark', 'score', 'borrow', 'unborrow'];
      return json(200, { ok: true,
        round: { ...rest, marks: round.marks.filter((m) => done.has(m.by)), scores: round.scores.filter((x) => done.has(x.by)), borrows: round.borrows.filter((b) => done.has(b.by)),
          opened_at: iso(round.opened_at), passed_over_at: iso(passedOverAt(round)), site: def.site, brief_id: def.brief_id, versions: def.versions.map((v) => v.id), people: round.people.map((p) => ({ ...p, account: undefined, state: personState(round, p, at) })) },
        history: history.results.map((h) => ({ ...h, body: ownActs.includes(h.act) && !done.has(h.by) ? null : JSON.parse(h.body) })) });
    }
    if (request.method === 'GET' && path === 'outcome') return round.outcome ? json(200, round.outcome) : refuse(404, 'not_decided', 'This round is not decided yet.');
    if (request.method !== 'POST') return refuse(405, 'method', 'That is not something this address does.');
    const body = await readJson(request, LIMITS.body);
    if (body.tooLarge || body.broken) return refuse(400, 'bad_request', 'Send a small JSON body.');
    const b = body.value ?? {};
    if (path === 'decider') {
      if (round.state !== 'open') return refuse(409, 'decided', 'This round is decided.');
      const current = deciderOf(round);
      const to = round.people.find((p) => p.id === b.to);
      if (!to || to.id === current?.id) return refuse(422, 'invalid', 'Name another person of this round.');
      // Only after five working days of silence: until then the decision-maker may still answer,
      // and only they can hand the role on.
      const silentSince = Math.max(round.opened_at, current?.last_act_at ?? round.opened_at);
      const free = workingDaysAfter(silentSince);
      if (current && at < free) return refuse(409, 'not_silent', `The decision-maker can be replaced once they have been silent for five working days: from ${iso(free).slice(0, 10)}. Until then only they can hand the role on.`);
      // The one new link the account holder gets that can decide: the named person's, given
      // with the naming, recorded so here and in the outcome. Their old link stops.
      const token = randomToken('p');
      const account = randomId('a');
      const hash = await sha256hex(token);
      const stop = await act(env.DB, round, who, 'decider', { from: current?.id ?? null, to: to.id, silent_since: iso(silentSince), link: 'named' }, (t) => [
        ...deciderMoves(env.DB, round, to.id, t),
        env.DB.prepare("UPDATE people SET token_hash = ?1, account = ?2, link_from = 'named' WHERE round_id = ?3 AND id = ?4").bind(hash, account, round.id, to.id),
      ]);
      return stop || json(200, { ok: true, decider: to.id, link: token });
    }
    if (path === 'link') {
      const person = round.people.find((p) => p.id === b.person);
      if (!person) return refuse(422, 'invalid', 'Name a person of this round.');
      // Never the decision-maker's: a link the account holder holds must not decide or approve
      // as them, nor shut them out. If theirs went astray, after five working days of silence
      // the account holder names a new decision-maker, and the outcome says so.
      if (person.decider) return refuse(409, 'decider_link', `A new link for the decision-maker is not given here: only ${person.role} acts as the decision-maker, from their own link. Once they have been silent for five working days, the account holder can name a new decision-maker.`);
      const token = randomToken('p');
      const account = randomId('a');
      const hash = await sha256hex(token);
      // The old link stops at once; the person's marks stay theirs. A new link is a new account,
      // and it marks but does not decide.
      const stop = await act(env.DB, round, who, 'link', { person: person.id }, () => [env.DB.prepare("UPDATE people SET token_hash = ?1, account = ?2, link_from = 'replaced' WHERE round_id = ?3 AND id = ?4").bind(hash, account, round.id, person.id)]);
      return stop || json(200, { ok: true, person: person.id, link: token });
    }
    return refuse(404, 'no_route', 'Nothing answers at this address.');
  }

  async function handle(request, env) {
    const url = new URL(request.url);
    const who = await whoIs(request, env);
    if (url.pathname === '/v1/rounds' && request.method === 'POST') {
      if (!who?.admin) return refuse(who ? 403 : 401, 'forbidden', 'Opening a round needs the admin token.');
      return openRound(request, env);
    }
    if (url.pathname.startsWith('/v1/round/')) {
      if (!who?.manage) return refuse(who ? 403 : 401, 'forbidden', "This needs the round's manage token.");
      return manageAct(request, env, who, url.pathname.slice('/v1/round/'.length));
    }
    if (url.pathname.startsWith(API)) {
      if (!who?.person) return refuse(401, 'no_link', 'Open the review from your own link.');
      return personAct(request, env, who, url.pathname.slice(API.length));
    }
    return null;
  }

  return {
    // Answers the store's addresses, and null for any other, which the Worker hands to the static files.
    handle,
    async fetch(request, env) {
      try {
        return (await handle(request, env)) ?? refuse(404, 'no_route', 'Nothing answers at this address.');
      } catch (e) {
        log(`review: ${String(e?.message || e).slice(0, 200).replace(/\s+/g, ' ')}`);
        return refuse(500, 'failed', 'The review store failed. Nothing was kept from this request.');
      }
    },
  };
}
