// The numbers of a run, panel by panel and step by step, and the same as Markdown.
//
// Every match is the judge's: what was built (or, for the brief, what the brief itself says),
// against each person's hidden taste, from 0 to 1; a panel's blend counts every person the same.
// The steps, in the order the flow takes them:
//   ceiling      the best blend any one setting at a time could give (no brief, no rules)
//   brief        the merged brief's own settings
//   offered      the best version of the first round
//   chosen       the version the decision-maker worked from in the first round
//   final        the approved version, or the one the flow stopped on
import { DIALS } from './taste.js';

const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
const mean = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

// One panel's row.
export function summarise(result) {
  const first = result.rounds[0];
  const offered = first ? Math.max(...first.versions.map((v) => v.judge.blend)) : null;
  const chosen = first ? first.versions.find((v) => v.id === first.base)?.judge.blend ?? null : null;
  const lines = result.rounds.flatMap((r) => r.lines || []);
  const accepted = lines.filter((l) => l.answer === 'accept' || l.answer === 'later');
  const marks = result.rounds.flatMap((r) => r.acts.flatMap((a) => a.marks));
  // Asks that went nowhere: marks a person made on a version other than the one worked from.
  const lost = result.rounds.reduce((n, r) => n + r.acts.filter((a) => a.favourite !== r.base).reduce((m, a) => m + a.marks.length + a.borrows.length, 0), 0);
  const end = result.end || {};
  return {
    panel: result.panel, company: result.company, business: result.business,
    people: result.people.length, paths: [...new Set(result.people.map((p) => p.path))].join('+'),
    reader: result.reader,
    directions: result.brief?.directions?.length ?? 0,
    end: end.kind, rounds: end.round ?? null, approved: end.kind === 'approved',
    ceiling: r3(result.ceiling.blend), brief: r3(result.brief?.score?.blend), offered: r3(offered), chosen: r3(chosen), final: r3(end.blend),
    per: Object.fromEntries(Object.entries(end.per || {}).map(([who, p]) => [who, { match: p.match, score: p.score, rejects: p.rejects }])),
    decider: result.people.find((p) => p.decides)?.who,
    rejects: end.anyone_rejects ?? [],
    brief_rejects: result.brief?.score?.anyone_rejects ?? [],
    readings: Object.fromEntries(Object.entries(result.brief?.readings || {}).map(([who, r]) => [who, { offered: r.offered, agreed: r.agreed.length }])),
    marks: marks.length,
    marks_no_way: marks.filter((m) => m.endsWith('/other')).length,
    lines: lines.length, lines_build: lines.filter((l) => l.builds).length, lines_record: lines.filter((l) => l.kind === 'record').length,
    accepted_build: accepted.filter((l) => l.builds).length, accepted_record: accepted.filter((l) => l.kind === 'record').length,
    lost_asks: lost,
    lines_elsewhere: lines.filter((l) => l.elsewhere).length,
  };
}

// How often the eyes saw what was built, setting by setting, over every version of every round.
export function eyesAgree(results) {
  const tally = {};
  for (const res of results) for (const r of res.rounds) for (const v of r.versions) {
    for (const p of Object.keys(DIALS)) {
      if (v.truth[p] === undefined || v.seen[p] === undefined) continue;
      const t = (tally[p] ||= { same: 0, all: 0, misses: {} });
      t.all++;
      if (String(v.truth[p]) === String(v.seen[p])) t.same++;
      else { const k = `${v.truth[p]} seen as ${v.seen[p]}`; t.misses[k] = (t.misses[k] || 0) + 1; }
    }
  }
  return tally;
}

// Did each person, in the first round, favour the version that suited them best (by what was built)?
export function choices(results) {
  const out = [];
  for (const res of results) {
    const r = res.rounds[0];
    if (!r || r.versions.length < 2) continue;
    for (const a of r.acts) {
      const truth = (id) => r.versions.find((v) => v.id === id)?.judge.per[a.who]?.match ?? null;
      const best = Math.max(...r.versions.filter((v) => v.choosable !== false).map((v) => truth(v.id)));
      out.push({ panel: res.panel, who: a.who, favourite: a.favourite, regret: r3(best - truth(a.favourite)) });
    }
  }
  return out;
}

// The steps' losses, averaged over the panels (a gain is negative).
export function steps(rows, exactRows = []) {
  const exact = Object.fromEntries(exactRows.map((r) => [r.panel, r]));
  const d = (f) => r3(mean(rows.map(f)));
  return {
    brief_capture: d((r) => (r.brief == null ? null : r.ceiling - r.brief)),
    brief_reading: exactRows.length ? d((r) => (exact[r.panel]?.brief == null || r.brief == null ? null : exact[r.panel].brief - r.brief)) : null,
    versions_offered: d((r) => (r.offered == null ? null : r.brief - r.offered)),
    choice_on_screen: d((r) => (r.chosen == null ? null : r.offered - r.chosen)),
    rounds: d((r) => (r.final == null || r.chosen == null ? null : r.chosen - r.final)),
  };
}

const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const signed = (x) => (x == null ? '–' : `${x > 0 ? '−' : '+'}${Math.abs(Math.round(x * 100))} pts`);
const END = { approved: 'approved', round_limit: 'round limit', stuck: 'stuck', approval_refused: 'approval refused', send_refused: 'sending refused', next_round_refused: 'next round refused', brief_not_ready: 'brief not ready' };

// The Markdown of one run (and, beside it, the same panels with a perfect reader, if run).
export function markdown(results, { exact = [], title = 'Taste panels: a run' } = {}) {
  const rows = results.map(summarise);
  const exactRows = exact.map(summarise);
  const s = steps(rows, exactRows);
  const out = [`# ${title}`, ''];
  out.push('| Panel | People | Brief by | Versions | End | Rounds | Ceiling | Brief | Best offered | Chosen | Final | Turned down at the end |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.company} (${r.business}) | ${r.people} | ${r.paths} | ${r.directions} | ${END[r.end] ?? r.end} | ${r.rounds ?? '–'} | ${pct(r.ceiling)} | ${pct(r.brief)} | ${pct(r.offered)} | ${pct(r.chosen)} | ${pct(r.final)} | ${r.rejects.length ? r.rejects.join(', ') : 'nobody'} |`);
  out.push('', '## Each person at the end', '', '| Panel | Person | Match | Score they would give |', '|---|---|---|---|');
  for (const r of rows) for (const [who, p] of Object.entries(r.per)) out.push(`| ${r.company} | ${who}${who === r.decider ? ' (decides)' : ''} | ${pct(p.match)} | ${p.score}${p.rejects ? ' (would turn it down)' : ''} |`);
  out.push('', '## Steps (average loss over the panels; a gain shows as +)', '');
  out.push('| Step | Change in the blend |', '|---|---|');
  out.push(`| Brief, against the best possible | ${signed(s.brief_capture)} |`);
  if (s.brief_reading != null) out.push(`| … of which reading the words (against a perfect reader) | ${signed(s.brief_reading)} |`);
  out.push(`| Versions offered, against the brief | ${signed(s.versions_offered)} |`);
  out.push(`| Choice on the review screen | ${signed(s.choice_on_screen)} |`);
  out.push(`| Rounds of changes | ${signed(s.rounds)} |`);
  out.push('', '## The review screen', '');
  out.push('| Panel | Marks | Marks with no way on the screen | Lines | Lines the build makes | Accepted that build | Accepted that build nothing | Asks on a version not worked from | Lines from those asks |', '|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.company} | ${r.marks} | ${r.marks_no_way} | ${r.lines} | ${r.lines_build} | ${r.accepted_build} | ${r.accepted_record} | ${r.lost_asks} | ${r.lines_elsewhere} |`);
  const eyes = eyesAgree(results);
  out.push('', '## What the people saw, against what was built', '', '| Setting | Seen as built | Misses |', '|---|---|---|');
  for (const [p, t] of Object.entries(eyes)) out.push(`| ${DIALS[p].label} | ${t.same} of ${t.all} | ${Object.entries(t.misses).map(([k, n]) => `${k} (${n})`).join('; ') || '–'} |`);
  const ch = choices(results);
  if (ch.length) {
    out.push('', '## First-round favourites', '', '| Panel | Person | Favourite | Lost against their best version |', '|---|---|---|---|');
    for (const c of ch) out.push(`| ${c.panel} | ${c.who} | ${c.favourite} | ${pct(c.regret)} |`);
  }
  const why = results.filter((r) => r.end?.why).map((r) => `- ${r.company}: ${Array.isArray(r.end.why) ? r.end.why.join(' ') : r.end.why}`);
  if (why.length) out.push('', '## Where the flow stopped', '', ...why);
  return { text: `${out.join('\n')}\n`, rows, steps: s, eyes, choices: ch };
}
