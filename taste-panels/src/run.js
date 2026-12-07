// One panel, end to end: the brief by chat (or paste), the site folder, and review rounds on the
// review store (on the stand-in database) until the decision-maker approves, the round limit is
// reached, or nobody can move it on. Each round is built by the review's own build, opened in
// the store by its own call, seen in Chromium by every person's eyes, and decided through the
// store's own API, exactly as the screen calls it; its outcome goes into the brief by the
// review's own next-round step.
//
// Beside the people, a judge keeps score. The judge may read what the people may not: each
// version's own build record (theme settings, and what the first screen and lists were drawn
// as), and every person's hidden taste. Nothing the judge reads goes to a person.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import { buildReview, partsOf } from '../../review/build.js';
import { applyOutcome } from '../../review/next-round.js';
import { createReviewStore } from '../../review/src/app.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { buildSite } from '../../core/build.js';
import { tasteLeaves } from '../../core/theme/resolve.js';
import { giveBrief } from './intake.js';
import { react, decide, LAYOUT_WAYS } from './person.js';
import { serveFolder } from './eyes.js';
import { DIALS, SECTIONS, matchOf, blendOf, rejects, scoreOf, builtFeatures, ceilingOf } from './taste.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const migrations = path.join(root, 'review', 'migrations');
const SCHEMA = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(migrations, f), 'utf8')).join('\n');
const REVIEW = 'https://review.example';

// The review store, on the stand-in database, with a clock that moves a day for each round.
async function reviewStore(startDay = '2026-12-14') {
  const db = d1Standin();
  await db.exec(SCHEMA);
  const admin = `taste-panels-admin-${crypto.randomBytes(9).toString('hex')}`;
  const time = { ms: Date.parse(`${startDay}T09:00:00Z`) };
  const store = createReviewStore({ clock: () => time.ms, log: () => {} });
  const env = { DB: db, ADMIN_TOKEN_SHA256: crypto.createHash('sha256').update(admin).digest('hex') };
  const call = async (token, method, address, body) => {
    const res = await store.fetch(new Request(`${REVIEW}${address}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  return { admin, call, time };
}

// What the brief itself says, before any direction: its own value of each setting.
function briefFeatures(brief) {
  const leaves = tasteLeaves(brief.taste || {});
  const out = {};
  for (const p of Object.keys(DIALS)) if (leaves[p]) out[p] = Array.isArray(leaves[p].value) ? leaves[p].value[0] : leaves[p].value;
  out[SECTIONS] = (brief.content?.home_sections || []).map((s) => s.type);
  return out;
}

// The judge's numbers for one set of features.
function scoreFor(people, features) {
  const per = Object.fromEntries(people.map((p) => { const m = matchOf(p.taste, features); return [p.who, { match: round(m.match), score: scoreOf(m), rejects: rejects(m), breakers: m.breakers }]; }));
  return { blend: round(blendOf(people, features)), per, anyone_rejects: people.filter((p) => per[p.who].rejects).map((p) => p.who) };
}
const round = (x) => Math.round(x * 1000) / 1000;

// The build record of one version, for the judge.
async function truthOf(siteDir, version) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-panels-truth-'));
  try {
    const built = await buildSite({ siteDir, outDir: out, direction: version, draft: true, quiet: true });
    return builtFeatures(built.manifest);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

// layout, scope: how the decision-maker judges a line that changes the layout (person.js): from
// the drawing beside it on the screen (the default), from its words alone, or by foresight.
export async function runPanel(panel, { eyes, reader = 'keyword', maxRounds = 6, happyAt = 4, layout = 'drawn', scope = 'structural', workDir, log = () => {} } = {}) {
  if (!LAYOUT_WAYS.includes(layout)) throw new Error(`The decision-maker judges layout lines ${LAYOUT_WAYS.join(', ')}, not "${layout}"`);
  if (!['structural', 'layout'].includes(scope)) throw new Error(`The lines judged so are "structural" or "layout", not "${scope}"`);
  const work = workDir || fs.mkdtempSync(path.join(os.tmpdir(), `taste-panels-${panel.id}-`));
  const result = { panel: panel.id, company: panel.company, business: panel.business, people: panel.people.map((p) => ({ who: p.who, role: p.role, decides: Boolean(p.decides), path: p.path })), reader, happy_at: happyAt, layout, scope, rounds: [] };
  const people = panel.people;
  const decider = people.find((p) => p.decides);
  result.ceiling = scoreFor(people, ceilingOf(people).features);

  // ---- the brief --------------------------------------------------------------------------
  const given = await giveBrief(panel, { reader });
  result.brief = {
    status: given.brief?.status ?? null,
    readings: Object.fromEntries(Object.entries(given.record.people).map(([who, r]) => [who, { offered: r.offered.length, agreed: r.agreed.map((x) => `${x.setting}=${x.value}`), declined: r.declined.map((x) => `${x.setting}=${x.value}`), follow_ups: r.turns.filter((t) => t.follow_up).length, pasted_dropped: r.pasted?.dropped?.length ?? null }])),
    settled: given.record.settled,
    directions: (given.brief?.directions || []).map((d) => d.id),
    locked: Object.entries(tasteLeaves(given.brief?.taste || {})).filter(([, n]) => n.locked).map(([p]) => p),
  };
  if (given.brief?.status !== 'ready') { result.end = { kind: 'brief_not_ready' }; return result; }
  result.brief.score = scoreFor(people, briefFeatures(given.brief));

  const siteDir = path.join(work, panel.id);
  writeSite(siteDir, given.brief, panel.SITE);
  fs.mkdirSync(path.join(siteDir, 'assets', 'img'), { recursive: true });
  for (const [name, svg] of Object.entries(panel.images || {})) fs.writeFileSync(path.join(siteDir, 'assets', 'img', `${name}.svg`), svg);

  // ---- the rounds -------------------------------------------------------------------------
  const store = await reviewStore();
  const intents = new Map();
  for (let n = 1; n <= maxRounds; n++) {
    const outDir = path.join(work, `round-${n}`);
    // The drawings of layout changes are built only where the decision-maker looks at them.
    const { definition } = await buildReview({ siteDir, outDir, quiet: true, previews: layout === 'drawn' });
    const opened = await store.call(store.admin, 'POST', '/v1/rounds', definition);
    if (opened.status !== 201) throw new Error(`${panel.id}: round ${n} did not open: ${opened.status} ${JSON.stringify(opened.data)}`);
    const served = await serveFolder(path.join(outDir, 'public'));
    const r = { n, versions: [], acts: [] };
    result.rounds.push(r);
    try {
      // What each version is (the judge), and what it looks like (the eyes, the same for everyone).
      const seen = {};
      for (const v of definition.versions) {
        const truth = await truthOf(siteDir, v.id);
        const home = v.pages.find((p) => p.kind === 'home') || v.pages[0];
        const look = await eyes.see(`${served.url}/v/${v.id}/`, home.parts);
        seen[v.id] = look.seen;
        r.versions.push({ id: v.id, direction: v.direction, choosable: v.choosable, truth, seen: look.seen, judge: scoreFor(people, truth), checks: { must_haves_met: v.checks.must_haves_met, must_nots_clear: v.checks.must_nots_clear, proof_confirmed: v.checks.proof_confirmed, human: v.checks.human.length } });
      }
      const as = (who) => {
        const token = opened.data.links[definition.people.find((p) => p.role === people.find((x) => x.who === who).role)?.id];
        return { get: (what) => store.call(token, 'GET', `/api/review/${what}`), put: (what, b) => store.call(token, 'PUT', `/api/review/${what}`, b), post: (what, b = {}) => store.call(token, 'POST', `/api/review/${what}`, b) };
      };
      const must = (res, what) => { if (res.status !== 200) throw new Error(`${panel.id}, round ${n}, ${what}: ${res.status} ${JSON.stringify(res.data).slice(0, 400)}`); return res.data; };

      // Everyone but the decision-maker first; then the decision-maker, who hands in last.
      for (const person of [...people.filter((p) => p !== decider), decider]) {
        const me = as(person.who);
        const state = must(await me.get('state'), `${person.who} reads the screen`);
        const turn = react(person, state, seen);
        for (const s of turn.scores) must(await me.put('score', { version: s.version, score: s.score, works: s.works, turn_down: s.turn_down }), `${person.who} scores ${s.version}`);
        for (const m of turn.marks) { must(await me.put('mark', m.body), `${person.who} marks ${m.body.part}`); if (m.body.comment) intents.set(m.body.comment, m.intent); }
        for (const b of turn.borrows) must(await me.put('borrow', b), `${person.who} takes ${b.set} from ${b.from}`);
        must(await me.post('hand-in'), `${person.who} hands in`);
        r.acts.push({ who: person.who, favourite: turn.favourite, scores: Object.fromEntries(turn.scores.map((s) => [s.version, s.score])), marks: turn.marks.map((m) => `${m.body.part}:${m.body.verdict}${m.body.aspect ? `/${m.body.aspect}/${m.body.way}` : ''}`), borrows: turn.borrows.map((b) => `${b.set}<-${b.from}`) });
      }

      // The decision-maker: the version to work from, the lines, and the decision.
      const me = as(decider.who);
      let state = must(await me.get('state'), 'the decision-maker reads the screen');
      const choosable = state.versions.filter((v) => v.choosable).map((v) => v.id);
      const mean = (id) => { const all = [...(state.others?.scores || []), ...state.mine.scores].filter((s) => s.version === id); return all.reduce((a, s) => a + s.score, 0) / Math.max(1, all.length); };
      const own = r.acts.find((a) => a.who === decider.who).favourite;
      const base = panel.decider_style === 'team' && choosable.length > 1 ? [...choosable].sort((a, b) => mean(b) - mean(a) || (a === own ? -1 : b === own ? 1 : 0))[0] : own;
      state = must(await me.put('base', { version: base }), 'the decision-maker chooses the version to work from');
      // The drawing beside each line, seen by the same eyes as the versions, as the screen shows it.
      const drawn = {};
      if (layout === 'drawn') {
        for (const l of state.decide.lines) {
          if (!l.preview || drawn[l.preview.path]) continue;
          const html = fs.readFileSync(path.join(outDir, 'public', l.preview.path), 'utf8');
          drawn[l.preview.path] = (await eyes.see(`${served.url}${l.preview.path}`, partsOf(html), { drawing: true })).seen;
        }
      }
      const d = decide(decider, state, seen, { style: panel.decider_style, intents, lastRound: n === maxRounds, happyAt, layout, scope, drawn });
      for (const a of d.answers) {
        const res = await me.put('answer', { line: a.line, answer: a.answer, ...(a.reopen ? { reopen: true } : {}) });
        if (res.status !== 200) a.refused = res.data?.error ?? res.status;
      }
      state = must(await me.get('state'), 'the decision-maker reads the lines again');
      r.base = base;
      r.lines = state.decide.lines.map((l) => ({ key: l.key, kind: l.kind, what: l.what, asked_by: l.asked_by.length, answer: state.decide.answers[l.key]?.answer ?? null, builds: l.kind !== 'record' && !l.reopens.length && !l.breaks.length, reopens: l.reopens.length > 0, elsewhere: (l.on || []).length > 0,
        setting: l.changes.length === 1 ? l.changes[0].setting : null, drawn: l.preview ? (l.preview.otherwise ? 'otherwise' : 'yes') : l.cannot_draw ? 'cannot' : null, ...(l.seen_on ? { seen_on: l.seen_on.length } : {}) }));
      r.decision = d.decision;
      if (d.decision === 'approve') {
        for (const width of ['desktop', 'phone']) must(await me.post('view', { version: base, width }), `the decision-maker opens ${base} at a ${width}'s width`);
        // What only a person can check: the decision-maker ticks each, having looked.
        for (const h of state.decide.approve[base]?.human || []) must(await me.put('tick', { version: base, rule: h.id }), `the decision-maker ticks "${h.text}"`);
        // A must-have no site here can have is no box to tick: the decision-maker takes the first
        // way we can do in its place, as a person who still wants the thing would.
        for (const c of state.decide.approve[base]?.cannot || []) {
          // A choice made in an earlier round holds: it is not made again.
          const had = state.decide.cannot?.[c.id];
          if (had && c.choices.some((x) => x.id === had.choice)) { (r.cannot_build ??= []).push({ asked: c.text, chose: had.choice, ...(had.from_round ? { from_round: had.from_round } : {}) }); continue; }
          const pick = c.choices.find((x) => x.id !== 'leave_out') ?? c.choices[0];
          must(await me.put('cannot', { rule: c.id, choice: pick.id }), `the decision-maker chooses, in place of "${c.text}": ${pick.text}`);
          (r.cannot_build ??= []).push({ asked: c.text, chose: pick.id });
        }
        // The facts the schema data lacks that only the company can give: a panel's client is
        // invented and keeps no records, so the decision-maker answers each that there is none,
        // as a person without them would. Nothing is made up, and the build is unchanged.
        for (const f of state.decide.schema_facts?.list || []) {
          if (f.not_given || state.decide.schema_facts.answers?.[f.id]) continue;
          must(await me.put('schema-fact', { fact: f.id, answer: 'none' }), `the decision-maker answers that there is none: ${f.says}`);
          (r.schema_facts_none ??= []).push(f.id);
        }
        const s2 = must(await me.get('state'), 'the decision-maker reads the approval');
        const gate = s2.decide.approve[base];
        if (gate.why.length) { r.decision = 'approval_refused'; r.why = gate.why; }
        else must(await me.post('approve', { version: base, statement: gate.statement }), 'the decision-maker approves');
      } else if (d.decision === 'send') {
        const res = await me.post('send');
        if (res.status !== 200) { r.decision = 'send_refused'; r.why = res.data?.why ?? res.data; }
      }
    } finally { await served.close(); }

    if (r.decision === 'approve') {
      const v = r.versions.find((x) => x.id === r.base);
      result.end = { kind: 'approved', round: n, version: r.base, ...v.judge, truth: v.truth };
      break;
    }
    if (r.decision !== 'send') { const v = r.versions.find((x) => x.id === r.base); result.end = { kind: r.decision, round: n, version: r.base, ...v.judge, truth: v.truth, why: r.why ?? null }; break; }
    // The round's outcome goes into the brief, as the next round's build reads it.
    const manage = opened.data.manage;
    const outcome = await store.call(manage, 'GET', '/v1/round/outcome');
    const briefFile = path.join(siteDir, 'brief.json');
    // The review's own next-round step may refuse an outcome it cannot write into the brief: that
    // is where the flow stops, as it would for a real client.
    let next;
    try { next = applyOutcome(JSON.parse(fs.readFileSync(briefFile, 'utf8')), outcome.data).brief; }
    catch (e) { r.changes = outcome.data.changes.map((c) => ({ setting: c.setting ?? null, to: c.to ?? null, what: c.what.slice(0, 160) })); const v = r.versions.find((x) => x.id === r.base); result.end = { kind: 'next_round_refused', round: n, version: r.base, ...v.judge, truth: v.truth, why: String(e.message).replace(/\s+/g, ' ').slice(0, 600) }; break; }
    fs.writeFileSync(briefFile, `${JSON.stringify(next, null, 2)}\n`);
    r.changes = outcome.data.changes.map((c) => ({ setting: c.setting ?? null, to: c.to ?? null, what: c.what.slice(0, 160) }));
    store.time.ms += 86400000;
    log(`${panel.id}: round ${n} sent back with ${r.changes.length} change(s)`);
  }
  if (!result.end) {
    const last = result.rounds.at(-1);
    const v = last.versions.find((x) => x.id === last.base) || last.versions[0];
    result.end = { kind: 'round_limit', round: maxRounds, version: v.id, ...v.judge, truth: v.truth };
  }
  if (!workDir) fs.rmSync(work, { recursive: true, force: true });
  return result;
}
