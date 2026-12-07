// A simulated person on the review screen: what they score, mark, take from another version,
// and, for the decision-maker, which version they work from, which changes they accept, and
// whether they send the round back or approve.
//
// A person acts on two things only: their own hidden taste, and what the screen shows them,
// which is the versions as their eyes saw them (eyes.js), the parts of each page as the screen
// lists them, the change lines the screen writes out, and other people's scores and marks once
// they have handed in. Nothing here reads a build's record, a direction's settings or a brief.
// A comment one person writes is read by another as the words say (`intent` below is those
// words' meaning, kept beside them so the reader of the comment does not have to parse them).
import { DIALS, SECTIONS, HIGH, fit, matchOf, scoreOf } from './taste.js';
import { say } from './writer.js';
import { ASPECTS, placeAdded, stepFrom } from '../../review/src/vocab.js';

// The ways the screen offers that the build makes by itself: one step along a setting. They are
// read from the screen's own list of ways (what a person sees on it), so a way added there is a
// way the people here can use.
const STEPS = {};
for (const [aspect, a] of Object.entries(ASPECTS)) {
  for (const [way, w] of Object.entries(a.ways)) if (w.step && DIALS[w.step.setting]) (STEPS[w.step.setting] ||= { aspect, ways: [] }).ways.push({ way, step: w.step });
}
// The sets that can be taken whole from another version, and the settings of a taste each carries.
const SETS = {
  colour: ['/taste/colour/scheme', '/taste/colour/saturation'],
  type: ['/taste/type/heading_class', '/taste/type/heading_case', '/taste/type/heading_weight'],
  shape: ['/taste/shape/radius'],
};
// Where on the page a person points to ask for something the screen has no way for.
const PART_FOR = { '/taste/layout/hero': 'hero', '/taste/layout/grid': 'offers', '/taste/layout/align': 'hero', '/taste/colour/scheme': 'hero', '/taste/type/heading_class': 'hero', '/taste/type/heading_case': 'hero', '/taste/shape/radius': 'offers' };
const ASPECT_FOR = { '/taste/layout/hero': 'layout', '/taste/layout/grid': 'layout', '/taste/layout/align': 'layout', '/taste/colour/scheme': 'colour', '/taste/type/heading_class': 'type', '/taste/type/heading_case': 'type', '/taste/shape/radius': 'other' };
const MAX_MARKS = 4;

const careOf = (taste, p) => taste[p]?.care ?? 0;
const pageOf = (version) => version.pages.find((p) => p.kind === 'home') || version.pages[0];

// The way along a setting, as the screen steps it, that brings it nearest what the person likes;
// null where no step helps.
function stepToward(pointer, pref, value) {
  const now = fit(pointer, pref, value);
  const best = STEPS[pointer].ways.map((w) => ({ ...w, v: stepFrom(w.step, value) })).filter((x) => x.v !== undefined)
    .map((x) => ({ ...x, f: fit(pointer, pref, x.v) })).sort((x, y) => y.f - x.f)[0];
  return best && best.f > now ? best : null;
}

// What a person thinks of one version, as they see it.
export function judge(person, seen) {
  const m = matchOf(person.taste, seen);
  const per = Object.entries(m.per).filter(([p]) => p !== SECTIONS && careOf(person.taste, p) >= 1);
  const best = per.filter(([, f]) => f === 1).sort((a, b) => careOf(person.taste, b[0]) - careOf(person.taste, a[0]))[0];
  const worst = per.filter(([, f]) => f < 0.6).sort((a, b) => careOf(person.taste, b[0]) * (1 - b[1]) - careOf(person.taste, a[0]) * (1 - a[1]))[0];
  return {
    match: m.match, breakers: m.breakers, score: scoreOf(m),
    works: best ? cap(say(person, best[0], seen[best[0]]) ?? DIALS[best[0]].label) : '',
    turn_down: worst ? `The ${DIALS[worst[0]].label}: I want ${say(person, worst[0], person.taste[worst[0]].like?.[0]) ?? 'something else'}` : '',
  };
}
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// A person's turn on the screen: scores for every version they must score, then marks and sets
// taken from another version, on the one they would build on. Returns the calls to make.
export function react(person, state, seen) {
  const choosable = state.versions.filter((v) => v.choosable);
  const scores = choosable.map((v) => ({ version: v.id, ...judge(person, seen[v.id]) }));
  const favourite = [...scores].sort((a, b) => b.match - a.match)[0].version;
  const target = state.versions.find((v) => v.id === favourite);
  const now = seen[favourite];
  const home = pageOf(target);
  const free = home.parts.filter((p) => p !== 'header' && p !== 'footer');
  const asks = [];

  // The order of the home page: parts they never want, and parts they want higher.
  const wish = person.taste[SECTIONS];
  if (wish?.care) {
    for (const part of wish.never || []) if (free.includes(part) && part !== 'hero') asks.push({ weight: wish.care, mark: { part, verdict: 'drop', comment: `No ${part.replace(/_/g, ' ')} on the home page, please.` }, intent: { order: 'drop', part } });
    const order = now[SECTIONS] || free;
    for (const part of wish.high || []) {
      const i = order.indexOf(part);
      if (i >= HIGH) asks.push({ weight: wish.care, mark: { part, verdict: 'change', aspect: 'layout', way: 'move_up', comment: 'Higher up, please.' }, intent: { order: 'up', part } });
      // A part the page does not show, where the screen offers to add it (its own list of ways,
      // and the version's own list of parts it can take): the way that puts it nearest the top.
      else if (i < 0 && (target.addable || []).includes(part)) {
        const adds = Object.entries(ASPECTS.layout.ways).filter(([, w]) => w.add).map(([way, w]) => ({ way, at: placeAdded(order, part, w.add).indexOf(part) })).sort((a, b) => a.at - b.at);
        if (adds.length) asks.push({ weight: wish.care, mark: { part, verdict: 'change', aspect: 'layout', way: adds[0].way, comment: '' }, intent: { order: 'add', part } });
      }
    }
  }
  // The settings: a step where the screen has one, a whole set from another version where one
  // looks right, else words for the team.
  const borrows = [];
  const wanting = Object.keys(DIALS).filter((p) => careOf(person.taste, p) >= 1 && now[p] !== undefined && fit(p, person.taste[p], now[p]) < 1)
    .sort((a, b) => careOf(person.taste, b) * (1 - fit(b, person.taste[b], now[b])) - careOf(person.taste, a) * (1 - fit(a, person.taste[a], now[a])));
  for (const p of wanting) {
    const pref = person.taste[p];
    const weight = careOf(person.taste, p) * (1 - fit(p, pref, now[p]));
    if (STEPS[p]) {
      const s = stepToward(p, pref, now[p]);
      if (s) { asks.push({ weight, step: p, mark: { verdict: 'change', aspect: STEPS[p].aspect, way: s.way, comment: '' }, intent: { setting: p, to: s.v } }); continue; }
    }
    const set = Object.entries(SETS).find(([, ps]) => ps.includes(p))?.[0];
    if (set && !borrows.some((b) => b.set === set)) {
      // The version whose whole set would suit them best, if it suits them better than this one's.
      const gain = (other) => { const after = { ...now }; for (const q of SETS[set]) if (seen[other][q] !== undefined) after[q] = seen[other][q]; return matchOf(person.taste, after).match - matchOf(person.taste, now).match; };
      const from = state.versions.filter((v) => v.id !== favourite && seen[v.id]).map((v) => ({ id: v.id, g: gain(v.id) })).sort((a, b) => b.g - a.g)[0];
      if (from && from.g > 0.005) { borrows.push({ set, from: from.id, weight }); continue; }
    }
    const like = pref.like?.[0];
    const words = like !== undefined ? say(person, p, like) : null;
    if (words) asks.push({ weight, mark: { part: PART_FOR[p], verdict: 'change', aspect: STEPS[p]?.aspect ?? ASPECT_FOR[p], way: 'other', comment: `I would want ${words}.` }, intent: { setting: p, to: like } });
  }

  // A person makes a few marks, the ones that matter most to them, each on a part of its own.
  const marks = [];
  const used = new Set();
  for (const a of asks.sort((x, y) => y.weight - x.weight)) {
    if (marks.length >= MAX_MARKS) break;
    let part = a.mark.part;
    const adding = a.intent.order === 'add';
    if (!adding && (!part || used.has(part) || !home.parts.includes(part))) part = a.mark.part && !used.has(a.mark.part) && home.parts.includes(a.mark.part) ? a.mark.part : free.find((x) => !used.has(x)) ?? home.parts.find((x) => !used.has(x));
    // An order ask is about its own part, and only that one.
    if (a.intent.order && part !== a.mark.part) continue;
    if (!part) break;
    used.add(part);
    marks.push({ body: { version: favourite, page: home.path, ...a.mark, part }, intent: a.intent });
  }
  return { scores, favourite, marks, borrows: borrows.slice(0, 2).map((b) => ({ into: favourite, from: b.from, set: b.set })) };
}

// How the decision-maker comes to know what a line that changes the layout would look like:
//   'drawn'      from the drawing beside the line on the screen, read by the same eyes as the
//                versions (`drawn`: what each drawing looks like, by its page). A line with no
//                drawing looks like nothing: its words alone cannot be pictured.
//   'words'      from its words alone, which cannot be pictured: the line looks like nothing.
//   'foresight'  as the build will make it, foreseen exactly (an invented person can; a real
//                client cannot): how the panels judged such lines before they were drawn.
// `scope` says which lines that is: 'structural', another first screen or other lists (what a
// version's structure is); 'layout', also a part of the home page moved, left out or added, and
// another heading typeface. Every other line is judged as before, from what it says it changes.
export const LAYOUT_WAYS = ['drawn', 'words', 'foresight'];
const STRUCTURAL = ['/arrangement/first_screen', '/arrangement/lists'];
const LAYOUT = [...STRUCTURAL, SECTIONS, '/taste/type/heading_class'];
const pictured = (line, scope) => line.kind !== 'record' && line.changes.length > 0 && line.changes.every((c) => (scope === 'layout' ? LAYOUT : STRUCTURAL).includes(c.setting));

// What a change line would do to the base, as the decision-maker sees it: the base as seen,
// with the line's changes on top (a set taken from another version looks as that version did).
function after(base, line, seen, intents, { layout = 'foresight', scope = 'structural', drawn = {} } = {}) {
  const out = { ...base };
  if (layout !== 'foresight' && pictured(line, scope)) {
    const looks = layout === 'drawn' && line.preview ? drawn[line.preview.path] : null;
    return looks ? { ...out, ...looks } : out;
  }
  const borrowFrom = /^borrow:([^:]+):([^:]+)/.exec(line.key);
  if (borrowFrom && !line.reopens.length) {
    const [, from, set] = borrowFrom;
    for (const q of SETS[set] || []) if (seen[from]?.[q] !== undefined) out[q] = seen[from][q];
    return out;
  }
  for (const c of line.changes) {
    if (c.setting === SECTIONS) out[SECTIONS] = c.to.filter((x) => x !== 'header' && x !== 'footer');
    else if (DIALS[c.setting]) out[c.setting] = c.to;
    // A line that changes how a setting looks says which (another first screen, other lists).
    else if (DIALS[c.looks]) out[c.looks] = c.to;
  }
  // A line for a person to make: what its asker meant, as their words say.
  if (line.kind === 'record') for (const c of line.comments || []) { const i = intents.get(c.text); if (i?.setting) out[i.setting] = i.to; }
  return out;
}

// The decision-maker's answers to the lines, and their decision. style 'own' goes by their own
// taste; 'team' also weighs what the others scored and asked for.
export function decide(person, state, seen, { style = 'own', intents = new Map(), lastRound = false, happyAt = 4, layout = 'foresight', scope = 'structural', drawn = {} } = {}) {
  const base = state.round.base;
  const now = seen[base];
  const mine = matchOf(person.taste, now).match;
  const lines = state.decide.lines;
  const others = (state.others?.scores || []).filter((s) => s.version === base);
  const answers = [];
  const ranked = lines.map((l) => ({ l, d: matchOf(person.taste, after(now, l, seen, intents, { layout, scope, drawn })).match - mine, others: l.asked_by.filter((b) => b !== state.me.id).length }))
    .sort((a, b) => b.d - a.d);
  const accepted = new Set();
  for (const { l, d, others: n } of ranked) {
    const goAlong = style === 'team' ? d >= -0.03 && n > 0 : d >= 0 && n > 0;
    let answer = d > 0.001 || goAlong ? 'accept' : 'decline';
    // The screen says the next drafts could not be built with it: a person who reads that declines.
    if (layout === 'drawn' && l.cannot_draw) answer = 'decline';
    if (answer === 'accept' && l.alternatives.some((k) => accepted.has(k))) answer = 'decline';
    if (answer === 'accept') accepted.add(l.key);
    answers.push({ line: l.key, answer, ...(answer === 'accept' && (l.reopens.length || l.breaks.length) ? { reopen: true } : {}), d, kind: l.kind, builds: l.kind !== 'record' && !l.reopens.length && !l.breaks.length });
  }
  const own = scoreOf(matchOf(person.taste, now));
  const lowest = Math.min(own, ...others.map((s) => s.score));
  const buildable = answers.filter((a) => a.answer === 'accept' && a.builds).length;
  // Approve what they are happy with; send back what the build can still change; at the last
  // round, approve what they can live with.
  const happy = own >= happyAt && (style === 'own' || lowest >= 3);
  let decision;
  if (happy && !buildable) decision = 'approve';
  else if (buildable) decision = 'send';
  else if (lastRound ? own >= 3 : happyAt <= 4 && own >= 3 && (style === 'own' || lowest >= 3)) decision = 'approve';
  else if (answers.some((a) => a.answer === 'accept')) decision = 'send';
  else decision = 'stuck';
  if (decision === 'approve') for (const a of answers) if (a.answer === 'accept') a.answer = 'later';
  return { answers, decision, own, lowest };
}
