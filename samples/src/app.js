// The sample store: each of a client's people (one to four) marks every sample first screen
// liked or disliked, with a reason if they have one, from their own link. One Worker with a D1
// database, in the review store's pattern (review/src/app.js).
//
// Who may do what is decided by the token alone, never by anything in a body or an address:
//
//   a person's LINK token     (fs_p_) their own reactions in one round, and their hand-in. A link
//                             names one person in one round: no request can name another.
//   the round's MANAGE token  (fs_m_) for the account holder, or our tooling on their behalf:
//                             read the round, close it once the window has passed, and read
//                             the closed round's record. It never reacts as anyone.
//   the ADMIN token           opens a round. Only where ADMIN_TOKEN_SHA256 is set.
//
// Each person's reactions are their own until they hand in: nobody else sees them before, the
// account holder included, and the person can change none of them after. After handing in, a
// person sees the reactions of everyone else who has handed in, and where they disagree.
//
// The round closes by itself when the last person hands in. A person who has handed in nothing
// five working days after the round opened is passed over: the account holder can then close
// the round without them, and nothing of theirs counts. Until it is closed they may still hand
// in, and count, marked late.
//
// No link is given twice: a person who lost theirs is passed over when the window ends, and the
// round goes on without them. So nobody but the person reacts as them.
//
// Every statement binds the round the token names. No token is kept, only its SHA-256.
import { json, refuse, now, iso, sha256hex, sameText, readJson } from '../../review/src/util.js';
import { workingDaysAfter } from '../../review/src/days.js';
import { VERDICTS, CONTRASTS, LIMITS, NAME, RECORD_FORMAT, personText } from './vocab.js';

const MAX_DEFINITION = 64 * 1024;
const API = '/api/samples/';
const MANAGE = '/v1/samples/';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// fs_p_ a person's link, fs_m_ the account holder's, fs_r_ a round's id and fs_a_ a link's (no secrets).
const randomToken = (kind) => `fs_${kind}_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
const randomId = (kind) => `fs_${kind}_${b64url(crypto.getRandomValues(new Uint8Array(12)))}`;

// --- the round's definition, as the build wrote it (round.json) ------------------------------
const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const plainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export function checkDefinition(d) {
  const bad = [];
  const need = (ok, what) => { if (!ok) bad.push(what); };
  if (!plainObject(d)) return ['the definition is not an object'];
  need(NAME.test(d.site ?? ''), 'site must be a plain name');
  need(str(d.brief_id, 120), 'brief_id must be text');
  need(str(d.company, 160), 'company must be text');
  need(Array.isArray(d.people) && d.people.length >= 1 && d.people.length <= LIMITS.people, `people must list one to ${LIMITS.people} people`);
  for (const p of d.people || []) need(NAME.test(p?.id ?? '') && str(p?.role, 80), 'each person needs an id and a role (their job, never a name)');
  need(new Set((d.people || []).map((p) => p?.id)).size === (d.people || []).length, 'two people share an id');
  need(Array.isArray(d.samples) && d.samples.length >= 1 && d.samples.length <= LIMITS.samples, `samples must list one to ${LIMITS.samples} samples`);
  for (const s of d.samples || []) {
    need(NAME.test(s?.id ?? '') && NAME.test(s?.direction ?? '') && str(s?.label, 40), `a sample needs an id, a direction and a label (${String(s?.id).slice(0, 40)})`);
    need(s?.contrast == null || CONTRASTS.includes(s.contrast), `sample ${s?.id}: a contrast is one of ${CONTRASTS.join(', ')}`);
    need(plainObject(s?.changes) && Object.keys(s.changes).every((k) => /^\/taste\/[a-z_/]+$/.test(k)) && (s.contrast == null) === (Object.keys(s.changes).length === 0), `sample ${s?.id}: changes are taste settings, and only a contrast has any`);
    need(s?.path === `/samples/${s?.id}/`, `sample ${s?.id}: its path is /samples/${s?.id}/`);
    need(s?.describe == null || str(s.describe, 300), `sample ${s?.id}: describe is text`);
  }
  need(new Set((d.samples || []).map((s) => s?.id)).size === (d.samples || []).length, 'two samples share an id');
  need(new Set((d.samples || []).map((s) => s?.label)).size === (d.samples || []).length, 'two samples share a label');
  need(plainObject(d.bases) && Object.keys(d.bases).length >= 1 && Object.entries(d.bases).every(([k, v]) => NAME.test(k) && /^[0-9a-f]{16}$/.test(v)), 'bases must give each direction its digest');
  need((d.samples || []).every((s) => Object.hasOwn(d.bases || {}, s?.direction)), 'every sample\'s direction is among the bases');
  return bad;
}

// --- what the store keeps, read back as one round ---------------------------------------------
async function loadRound(db, id) {
  const q = (sql) => db.prepare(sql).bind(id);
  const [r, people, reactions] = await db.batch([
    q('SELECT * FROM rounds WHERE id = ?1'),
    q('SELECT id, role, account, handed_in_at, last_act_at FROM people WHERE round_id = ?1 ORDER BY rowid'),
    q('SELECT by, sample, verdict, reason, at FROM reactions WHERE round_id = ?1 ORDER BY at, rowid'),
  ]);
  const row = r.results[0];
  if (!row) return null;
  return {
    id: row.id, site: row.site, brief_id: row.brief_id, state: row.state, opened_at: row.opened_at, closed_at: row.closed_at, closed_by: row.closed_by, acts: row.acts,
    def: JSON.parse(row.definition), people: people.results, reactions: reactions.results,
  };
}

const passedOverAt = (round) => workingDaysAfter(round.opened_at);
// working, handed_in, handed_in_late, passed_over
export function personState(round, p, at) {
  if (p.handed_in_at != null) return p.handed_in_at >= passedOverAt(round) ? 'handed_in_late' : 'handed_in';
  return at >= passedOverAt(round) ? 'passed_over' : 'working';
}
// The samples a person still has to mark before they hand in.
const toMark = (round, by) => round.def.samples.filter((s) => !round.reactions.some((r) => r.by === by && r.sample === s.id));

// Each sample one person liked and another disliked, among those given: never averaged away.
export function disagreementsOf(samples, reactions) {
  return samples.map((s) => ({
    sample: s.id,
    liked_by: reactions.filter((r) => r.sample === s.id && r.verdict === 'like').map((r) => r.by),
    disliked_by: reactions.filter((r) => r.sample === s.id && r.verdict === 'dislike').map((r) => r.by),
  })).filter((x) => x.liked_by.length && x.disliked_by.length);
}

// The closed round, for the step that writes it into the brief: what was shown, who reacted and
// how, and what each person's silence came to. Only the reactions of people who handed in count.
function recordOf(round) {
  const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
  const state = (p) => (p.handed_in_at == null ? 'passed_over' : p.handed_in_at >= passedOverAt(round) ? 'reacted_late' : 'reacted');
  return {
    format: RECORD_FORMAT,
    site: round.site, brief_id: round.brief_id, round: round.id,
    opened_at: iso(round.opened_at), closed_at: iso(round.closed_at), closed_by: round.closed_by,
    samples: round.def.samples.map(({ path, ...s }) => s),
    bases: round.def.bases,
    people: round.people.map((p) => ({ id: p.id, role: p.role, state: state(p), ...(p.handed_in_at != null ? { handed_in_at: iso(p.handed_in_at) } : {}) })),
    reactions: round.reactions.filter((r) => done.has(r.by)).map((r) => ({ by: r.by, sample: r.sample, verdict: r.verdict, ...(r.reason ? { reason: r.reason } : {}), at: iso(r.at) })),
  };
}

export function createSampleStore({ clock = Date.now, log = (line) => console.error(line) } = {}) {
  async function whoIs(request, env) {
    const m = /^Bearer (fs_[pm]_[A-Za-z0-9_-]{40,60}|[A-Za-z0-9_-]{20,200})$/.exec(request.headers.get('authorization') || '');
    if (!m) return null;
    const hash = await sha256hex(m[1]);
    if (m[1].startsWith('fs_p_')) {
      const row = await env.DB.prepare('SELECT round_id, id, account FROM people WHERE token_hash = ?1').bind(hash).first();
      return row ? { person: row.id, round: row.round_id, account: row.account } : null;
    }
    if (m[1].startsWith('fs_m_')) {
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
  async function openRound(request, env) {
    const body = await readJson(request, MAX_DEFINITION);
    if (body.tooLarge) return refuse(413, 'too_large', `A round's definition is at most ${MAX_DEFINITION / 1024} KB.`);
    if (body.broken) return refuse(400, 'bad_request', 'The body is not JSON.');
    const bad = checkDefinition(body.value);
    if (bad.length) return json(422, { ok: false, error: 'invalid', message: bad.join('; ') });
    const d = body.value;
    // Only what the store reads is kept: nothing else of a body is stored or shown.
    const def = {
      site: d.site, brief_id: d.brief_id, company: d.company,
      people: d.people.map((p) => ({ id: p.id, role: p.role })),
      samples: d.samples.map((s) => ({ id: s.id, label: s.label, direction: s.direction, ...(s.contrast ? { contrast: s.contrast } : {}), changes: s.changes, ...(s.describe ? { describe: s.describe } : {}), path: s.path })),
      bases: d.bases,
    };
    const id = randomId('r');
    const manage = randomToken('m');
    const links = {};
    const at = now(clock);
    const statements = [env.DB.prepare('INSERT INTO rounds (id, site, brief_id, definition, opened_at, manage_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, def.site, def.brief_id, JSON.stringify(def), at, await sha256hex(manage))];
    for (const p of def.people) {
      const token = randomToken('p');
      links[p.id] = token;
      statements.push(env.DB.prepare('INSERT INTO people (round_id, id, role, token_hash, account) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, p.id, p.role, await sha256hex(token), randomId('a')));
    }
    statements.push(env.DB.prepare('INSERT INTO history (round_id, by, account, act, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, 'account', 'admin', 'open', JSON.stringify({ site: def.site, samples: def.samples.map((s) => s.id), people: def.people.map((p) => p.id) }), at));
    await env.DB.batch(statements);
    log(`samples: opened round ${id} of ${def.site}`);
    return json(201, { ok: true, round: id, opened_at: iso(at), passed_over_at: iso(workingDaysAfter(at)), links, manage });
  }

  // --- what a person's screen shows ---------------------------------------------------------
  function stateFor(round, me, at) {
    const self = round.people.find((p) => p.id === me);
    const handedIn = self.handed_in_at != null;
    const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
    // Everyone else's, once this person has handed in: of those who have handed in too.
    const seen = handedIn ? round.reactions.filter((r) => done.has(r.by)) : null;
    return {
      ok: true,
      me: { id: me, role: self.role, state: personState(round, self, at), handed_in: handedIn, to_mark: toMark(round, me).map((s) => s.id) },
      round: { company: round.def.company, state: round.state, opened_at: iso(round.opened_at), passed_over_at: iso(passedOverAt(round)), ...(round.closed_at ? { closed_at: iso(round.closed_at), closed_by: round.closed_by } : {}) },
      people: round.people.map((p) => ({ id: p.id, role: p.role, state: personState(round, p, at) })),
      // People react to what they see: a sample is shown by its letter and its look in words,
      // never by the direction it came from or what it changed.
      samples: round.def.samples.map((s) => ({ id: s.id, label: s.label, path: s.path, describe: s.describe ?? '' })),
      mine: round.reactions.filter((r) => r.by === me).map(({ sample, verdict, reason, at: t }) => ({ sample, verdict, reason, at: iso(t) })),
      others: seen ? seen.filter((r) => r.by !== me).map(({ by, sample, verdict, reason }) => ({ by, sample, verdict, reason })) : null,
      disagreements: seen ? disagreementsOf(round.def.samples, seen) : null,
    };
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
    if (round.state !== 'open') return refuse(409, 'closed', 'This round is closed: what everyone thought is with the team, and goes into the directions they build.');
    // What a person handed in is kept as they gave it: the others saw it, and the outcome rests on it.
    if (self.handed_in_at != null && path !== 'hand-in') return refuse(409, 'handed_in', 'You have handed in: your reactions are kept as you gave them.');
    const done = (name, kept, statements) => act(env.DB, round, who, name, kept, statements).then(async (stop) => stop || json(200, stateFor(await loadRound(env.DB, round.id), who.person, now(clock))));
    const sample = round.def.samples.find((s) => s.id === b.sample);

    switch (`${request.method} ${path}`) {
      case 'PUT reaction': {
        if (!sample) return refuse(422, 'invalid', 'This round has no such sample.');
        if (!VERDICTS.includes(b.verdict)) return refuse(422, 'invalid', 'A reaction is like or dislike.');
        const reason = personText(b.reason, LIMITS.reason, { lines: false });
        if (!reason.ok) return refuse(422, 'invalid', `The reason ${reason.reason}.`);
        const kept = { sample: sample.id, verdict: b.verdict, reason: reason.value };
        return done('react', kept, (t) => [env.DB.prepare(`INSERT INTO reactions (round_id, by, sample, verdict, reason, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
          ON CONFLICT (round_id, by, sample) DO UPDATE SET verdict = excluded.verdict, reason = excluded.reason, at = excluded.at`).bind(round.id, who.person, sample.id, kept.verdict, kept.reason, t)]);
      }
      case 'DELETE reaction': {
        if (!sample || !round.reactions.some((r) => r.by === who.person && r.sample === sample.id)) return refuse(404, 'no_reaction', 'You have no reaction to that sample.');
        return done('unreact', { sample: sample.id }, () => [env.DB.prepare('DELETE FROM reactions WHERE round_id = ?1 AND by = ?2 AND sample = ?3').bind(round.id, who.person, sample.id)]);
      }
      case 'POST hand-in': {
        if (self.handed_in_at != null) return json(200, stateFor(round, who.person, at));
        const missing = toMark(round, who.person);
        if (missing.length) return refuse(409, 'mark_first', `Mark every sample liked or disliked first: ${missing.map((s) => s.label).join(', ')}.`, { missing: missing.map((s) => s.id) });
        const late = at >= passedOverAt(round);
        // The last person in closes the round: everyone has said what they think.
        const last = round.people.every((p) => p.id === who.person || p.handed_in_at != null);
        return done('hand-in', { late, ...(last ? { closes: 'everyone_in' } : {}) }, (t) => [
          env.DB.prepare('UPDATE people SET handed_in_at = ?1 WHERE round_id = ?2 AND id = ?3 AND handed_in_at IS NULL').bind(t, round.id, who.person),
          ...(last ? [env.DB.prepare("UPDATE rounds SET state = 'closed', closed_at = ?1, closed_by = 'everyone_in' WHERE id = ?2 AND state = 'open'").bind(t, round.id)] : []),
        ]);
      }
    }
    return refuse(404, 'no_route', 'Nothing answers at this address.');
  }

  // --- the account holder's acts ------------------------------------------------------------
  async function manageAct(request, env, who, path) {
    const round = await loadRound(env.DB, who.round);
    if (!round) return refuse(404, 'no_round', 'This round is gone.');
    const at = now(clock);
    const done = new Set(round.people.filter((p) => p.handed_in_at != null).map((p) => p.id));
    if (request.method === 'GET' && path === 'round') {
      // A person's reactions are theirs until they hand in, here as on every screen: the
      // account holder sees that they are at work, and not what they think yet.
      const history = await env.DB.prepare('SELECT seq, by, account, act, body, at FROM history WHERE round_id = ?1 ORDER BY seq').bind(round.id).all();
      const seen = round.reactions.filter((r) => done.has(r.by));
      return json(200, {
        ok: true,
        round: {
          id: round.id, site: round.site, brief_id: round.brief_id, state: round.state, opened_at: iso(round.opened_at), passed_over_at: iso(passedOverAt(round)),
          ...(round.closed_at ? { closed_at: iso(round.closed_at), closed_by: round.closed_by } : {}),
          samples: round.def.samples,
          people: round.people.map((p) => ({ id: p.id, role: p.role, state: personState(round, p, at), ...(p.handed_in_at != null ? { handed_in_at: iso(p.handed_in_at) } : {}) })),
          reactions: seen.map((r) => ({ ...r, at: iso(r.at) })),
          disagreements: disagreementsOf(round.def.samples, seen),
        },
        history: history.results.map((h) => ({ ...h, at: iso(h.at), body: ['react', 'unreact'].includes(h.act) && !done.has(h.by) ? null : JSON.parse(h.body) })),
      });
    }
    if (request.method === 'GET' && path === 'outcome') return round.state === 'closed' ? json(200, recordOf(round)) : refuse(404, 'not_closed', 'This round is not closed yet.');
    if (request.method !== 'POST' || path !== 'close') return refuse(404, 'no_route', 'Nothing answers at this address.');
    if (round.state !== 'open') return json(200, { ok: true, state: round.state, closed_by: round.closed_by });
    // Only once the window has passed: until then everyone may still say what they think.
    const waiting = round.people.filter((p) => p.handed_in_at == null);
    if (at < passedOverAt(round)) return refuse(409, 'not_yet', `Waiting for ${waiting.map((p) => p.role).join(', ')}. The round can be closed without them from ${iso(passedOverAt(round)).slice(0, 10)}.`);
    const stop = await act(env.DB, round, who, 'close', { passed_over: waiting.map((p) => p.id) }, (t) => [env.DB.prepare("UPDATE rounds SET state = 'closed', closed_at = ?1, closed_by = 'window' WHERE id = ?2 AND state = 'open'").bind(t, round.id)]);
    return stop || json(200, { ok: true, state: 'closed', closed_by: 'window', passed_over: waiting.map((p) => p.id) });
  }

  async function handle(request, env) {
    const url = new URL(request.url);
    const who = await whoIs(request, env);
    if (url.pathname === `${MANAGE}rounds` && request.method === 'POST') {
      if (!who?.admin) return refuse(who ? 403 : 401, 'forbidden', 'Opening a round needs the admin token.');
      return openRound(request, env);
    }
    if (url.pathname.startsWith(MANAGE)) {
      if (!who?.manage) return refuse(who ? 403 : 401, 'forbidden', "This needs the round's manage token.");
      return manageAct(request, env, who, url.pathname.slice(MANAGE.length));
    }
    if (url.pathname.startsWith(API)) {
      if (!who?.person) return refuse(401, 'no_link', 'Open the samples from your own link.');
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
        log(`samples: ${String(e?.message || e).slice(0, 200).replace(/\s+/g, ' ')}`);
        return refuse(500, 'failed', 'The sample store failed. Nothing was kept from this request.');
      }
    },
  };
}
