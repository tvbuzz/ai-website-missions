// One list a round: what the people asked of the version the decision-maker chose to work
// from, as lines the decision-maker accepts, declines or keeps for after approval.
//
// What a person asked of another version of the round reaches the list too, where it means
// something for the version worked from: a value they chose, a step the base has not already
// taken that way, a part to leave out, move or add, a set to take, or their words. An ask the
// base already meets is no line. Each such line says on which version it was asked.
//
// Structure (first screen, lists, parts added to the home page) changes one choice at a time,
// to what the core's templates draw. A version may differ from its direction as first shown
// on at most two such points (vocab.js): a line that would make a third is a record for a
// person, and two lines that together would are alternatives, of which one can be accepted.
//
// Each line is either something the build makes by itself (a setting one step on, a section
// left out or moved, a whole set taken from another version), or a record of what a person
// asked that a person has to make (new words, a picture, "something else"). The same ask from
// several people is one line with all their names. Asks that pull one setting two ways are
// two lines, and only one of them can be accepted.
//
// Two people can also pull one setting back and forth across rounds: stronger colour, then
// calmer, then stronger again, each accepted in turn until the round limit. A line that would
// put back a change the decision-maker accepted in an earlier round of the version (a setting,
// the arrangement, or the home page's order) is a settled point: the screen shows the two side
// by side, what was settled and what is asked now, and the decision-maker keeps the one or
// agrees to reopen it for the other, once. A plain accept never builds it again.
//
// A line is never refused in silence. Where it would change a setting the brief has locked,
// or break one of the brief's own rules, it says so; accepted, it goes on as a record that
// the decision-maker agreed to reopen that point, which the team then takes back to the
// brief, as the merge rules say. It is never made by the build on the quiet.
//
// No imports but the vocabulary: the store runs this, and so can the next build.
import { ARRANGEMENT, ASPECTS, SETS, STRUCTURE_POINTS, partLabel, placeAdded, settingLabel, sayValue, stepFrom, structurePoints } from './vocab.js';

const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const same = (a, b) => canon(a) === canon(b);
export const SECTION_ORDER = '/section_order';

// What a rule of the brief says of a value, for the rules a change could touch.
function ruleBroken(rule, setting, value) {
  const { type, target } = rule.check || {};
  if (setting === SECTION_ORDER) {
    if (type === 'section_present') return !value.includes(target);
    if (type === 'section_absent') return value.includes(target);
    return false;
  }
  if (target !== setting) return false;
  const list = [].concat(rule.check.value);
  if (type === 'setting_equals') return !same(value, rule.check.value);
  if (type === 'setting_in') return !list.some((x) => same(value, x));
  if (type === 'setting_not') return list.some((x) => same(value, x));
  return false;
}

// The lines of a round, for the version `base`.
//   def      the round's definition: versions (settings, section order, pages), locked, rules, people
//   marks    every mark of the round: { by, version, page, part, verdict, aspect, way, comment, late }
//   borrows  { by, into, from, set, late }
export function linesFor(def, marks, borrows, base) {
  const version = def.versions.find((v) => v.id === base);
  if (!version) return [];
  const roleOf = (id) => def.people.find((p) => p.id === id)?.role ?? id;
  const locked = new Set(def.locked || []);
  const rules = def.rules || [];
  const order = version.section_order || [];
  // What earlier rounds accepted and built for this version, oldest first (build.js).
  const history = version.history || [];
  const lines = new Map();
  const line = (key, make) => { if (!lines.has(key)) lines.set(key, { key, asked_by: [], comments: [], parts: [], kept_by: [], on: [], late: false, ...make() }); return lines.get(key); };
  const add = (l, m) => {
    if (!l.asked_by.includes(m.by)) l.asked_by.push(m.by);
    if (m.comment) l.comments.push({ by: m.by, text: m.comment });
    if (m.page != null && !l.parts.some((p) => p.page === m.page && p.part === m.part)) l.parts.push({ page: m.page, part: m.part });
    if (m.late) l.late = true;
  };

  // Marks are taken in the order they were made, so a line's first asker is the first who asked.
  const versionOf = (id) => def.versions.find((v) => v.id === id);
  const homeOf = (v) => v.pages.find((p) => p.kind === 'home')?.path ?? '/';
  const own = marks.filter((m) => m.version === base).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const asked = marks.filter((m) => versionOf(m.version)).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  // The first screen and lists as this version draws them, and as a change would leave them.
  const looks = { ...(version.looks || {}) };
  const points = (lk, ord) => structurePoints(version.origin, lk, ord);
  const pointsNow = points(looks, order);
  // A structural change that would take the version past its limit: what it says instead.
  const tooFar = (after) => {
    const p = after.length > STRUCTURE_POINTS ? after : null;
    return p && `This would change ${p.length > pointsNow.length + 1 ? 'more' : 'a third'} part of how its pages are put together, after ${pointsNow.map((x) => STRUCTURE_WORDS[x]).join(' and ') || 'nothing'}, and make it another direction, so a person decides`;
  };
  const note = (m, on) => (on ? ` (asked on ${on.name})` : '');
  for (const m of asked) {
    if (m.verdict === 'keep') continue;
    const on = m.version === base ? null : versionOf(m.version);
    const where = (x) => `${partLabel(x.part)}${x.page === homeOf(on || version) ? ' on the home page' : ` on ${(on || version).pages.find((p) => p.path === x.page)?.title ?? x.page}`}${note(x, on)}`;
    const track = (l) => { add(l, m); if (on && !l.on.includes(on.id)) l.on.push(on.id); return l; };
    const way = m.verdict === 'change' ? ASPECTS[m.aspect]?.ways?.[m.way] : null;
    if (way?.step && way.arrange) {
      // Another first screen, or another way of setting out lists: asked by the look, made as
      // the version's own arrangement, drawn by the core's fixed blocks.
      const key = way.arrange;
      const look = way.step.to;
      const lookNow = looks[key] ?? version.settings[way.step.setting];
      const setting = ARRANGEMENT[key].setting;
      if (same(look, lookNow)) {
        if (!on) track(line(`note:${m.page}:${m.part}:${m.aspect}:${m.way}`, () => ({ kind: 'record', what: `${where(m)}: ${ASPECTS[m.aspect].label}, ${way.label.toLowerCase()}. The ${settingLabel(setting)} looks so already, so a person decides what to do`, changes: [] })));
        continue;
      }
      const over = tooFar(points({ ...looks, [key]: look }, order));
      if (over) {
        track(line(`note:struct:${setting}:${canon(look)}`, () => ({ kind: 'record', what: `${way.label}: ${settingLabel(setting)} from ${sayValue(setting, lookNow)} to ${sayValue(setting, look)}. ${over}`, changes: [] })));
        continue;
      }
      track(line(`set:${setting}:${canon(look)}`, () => ({ kind: 'setting', what: `${way.label}: ${settingLabel(setting)} from ${sayValue(setting, lookNow)} to ${sayValue(setting, look)}, on every page`, changes: [{ setting, from: version.arrangement?.[key] ?? null, to: look, looks: way.step.setting, look_from: lookNow }] })));
      continue;
    }
    if (way?.step) {
      const setting = way.step.setting;
      const from = version.settings[setting];
      // A page colour the brief's own colours already fix (it names the page's background) is
      // not stepped by the build: the colours would pull against it. A person decides.
      const fixed = setting === '/taste/colour/scheme' && version.settings['/taste/colour/palette']?.background != null;
      if (fixed) {
        track(line(`note:${m.page}:${m.part}:${m.aspect}:${m.way}`, () => ({ kind: 'record', what: `${where(m)}: ${ASPECTS[m.aspect].label}, ${way.label.toLowerCase()}. The page colour comes with the brief's own colours, so a person decides what to do`, changes: [] })));
        continue;
      }
      // Asked on the base: one step on from what it has. Asked on another version: the value they
      // asked for there, where the base has not already got it or gone further that way. A chosen
      // value (a typeface by name) is that value, also where the other version has it already.
      let to;
      if (!on) to = stepFrom(way.step, from);
      else {
        const wanted = 'to' in way.step ? way.step.to : stepFrom(way.step, on.settings[setting]);
        if (wanted === undefined || same(wanted, from) || !toward(way.step, from, wanted)) continue;
        to = wanted;
      }
      if (to !== undefined) {
        track(line(`set:${setting}:${canon(to)}`, () => ({ kind: 'setting', what: `${way.label}: ${settingLabel(setting)} from ${sayValue(setting, from)} to ${sayValue(setting, to)}, on every page`, changes: [{ setting, from, to }] })));
        continue;
      }
      track(line(`note:${m.page}:${m.part}:${m.aspect}:${m.way}`, () => ({ kind: 'record', what: `${where(m)}: ${ASPECTS[m.aspect].label}, ${way.label.toLowerCase()}. The ${settingLabel(setting)} is already ${'to' in way.step ? 'so' : `at its end (${sayValue(setting, from)})`}, so a person decides what to do`, changes: [] })));
      continue;
    }
    // A part of the home page that this version can show, added to it.
    if (way?.add && m.page === homeOf(on || version)) {
      if (order.includes(m.part)) { if (on) continue; }
      else if ((version.addable || []).includes(m.part)) {
        const over = tooFar(points(looks, placeAdded(order, m.part, way.add)));
        if (over) track(line(`note:struct:add:${m.part}`, () => ({ kind: 'record', what: `Add ${partLabel(m.part)} to the home page. ${over}`, changes: [] })));
        else track(line(`order:add:${m.part}`, () => ({ kind: 'order', op: { add: m.part, where: way.add }, what: `Add ${partLabel(m.part)} to the home page, ${way.add === 'high' ? 'under the first screen' : 'lower down'}`, changes: [] })));
        continue;
      }
    }
    // The first screen stays first and stays: leaving it out or moving it is a person's to decide.
    const onHome = m.page === homeOf(on || version) && order.includes(m.part) && m.part !== 'hero';
    if (m.verdict === 'drop' && onHome) {
      track(line(`order:drop:${m.part}`, () => ({ kind: 'order', op: { drop: m.part }, what: `Leave ${partLabel(m.part)} out of the home page`, changes: [] })));
      continue;
    }
    if (way?.order && onHome) {
      track(line(`order:${m.way}:${m.part}`, () => ({ kind: 'order', op: { move: m.part, by: way.order }, what: `Move ${partLabel(m.part)} ${way.order < 0 ? 'up' : 'down'} the home page`, changes: [] })));
      continue;
    }
    // Everything else is for a person to make: words, a picture, a part of a template.
    const says = m.verdict === 'drop' ? 'leave it out' : `${ASPECTS[m.aspect]?.label ?? 'Something else'}${way && m.way !== 'other' ? `, ${way.label.toLowerCase()}` : ''}`;
    track(line(`note:${on ? `${on.id}:` : ''}${m.page}:${m.part}:${m.verdict}:${m.aspect ?? ''}:${m.way ?? ''}`, () => ({ kind: 'record', what: `${where(m)}: ${says}`, changes: [] })));
  }

  // A whole set from another version.
  // Taken into another version, it is asked of the base too, unless it comes from the base.
  for (const b of [...borrows].sort((a, c) => (a.at ?? 0) - (c.at ?? 0))) {
    const other = def.versions.find((v) => v.id === b.from);
    const set = SETS[b.set];
    const into = def.versions.find((v) => v.id === b.into);
    if (!other || !set || !into || other.id === base) continue;
    const elsewhere = into.id === base ? null : into;
    const differ = set.settings.filter((s) => other.settings[s] !== undefined && !same(version.settings[s], other.settings[s]))
      .map((s) => ({ setting: s, from: version.settings[s], to: other.settings[s] }));
    // What the brief locked is never taken in passing, nor dropped in silence: it is a line of
    // its own, which reopens those points and is accepted only as a reopening. The rest of the
    // set is a line the build makes.
    // A setting the set would put back to what an earlier round changed it from is a settled
    // point too: a line of its own, as the locked ones are.
    const back = differ.filter((c) => !locked.has(c.setting) && settingUndone(c, history, version));
    const changes = differ.filter((c) => !locked.has(c.setting) && !back.includes(c));
    const shut = differ.filter((c) => locked.has(c.setting));
    const label = set.label.toLowerCase();
    if (elsewhere && !differ.length) continue;
    const track = (l) => { add(l, { by: b.by, late: b.late }); if (elsewhere && !l.on.includes(elsewhere.id)) l.on.push(elsewhere.id); };
    if (changes.length || (!shut.length && !back.length)) track(line(`borrow:${b.from}:${b.set}`, () => ({ kind: 'borrow', what: changes.length ? `Take the ${label} of ${other.name}: ${changes.map((c) => settingLabel(c.setting)).join(', ')}` : `Take the ${label} of ${other.name}: they are the same already`, changes })));
    if (back.length) track(line(`borrow:${b.from}:${b.set}:settled`, () => ({ kind: 'borrow', what: `Take the ${label} of ${other.name} where an earlier round settled it: ${back.map((c) => `${settingLabel(c.setting)} from ${sayValue(c.setting, c.from)} to ${sayValue(c.setting, c.to)}`).join(', ')}`, changes: back })));
    if (shut.length) track(line(`borrow:${b.from}:${b.set}:locked`, () => ({ kind: 'borrow', what: `Take the ${label} of ${other.name} where the brief locked it: ${shut.map((c) => `${settingLabel(c.setting)} from ${sayValue(c.setting, c.from)} to ${sayValue(c.setting, c.to)}`).join(', ')}`, changes: shut })));
  }

  // The order lines each change the order the line before them left, so their changes are
  // worked out when the decision is made (outcome.js). Here each says what it alone would do.
  for (const l of lines.values()) if (l.kind === 'order') {
    const to = l.op.drop ? order.filter((s) => s !== l.op.drop) : l.op.add ? placeAdded(order, l.op.add, l.op.where) : moved(order, l.op.move, l.op.by);
    l.changes = [{ setting: SECTION_ORDER, from: order, to }];
    if (same(to, order)) { l.kind = 'record'; l.what = `${l.what}: it is already at the end`; l.changes = []; continue; }
    // An order change accepted in an earlier round of this version, which this line would put
    // back: held for the decision-maker as a settled point, never built again on a plain accept.
    const undone = undoneBy(l.op, order, history.filter((h) => h.setting === SECTION_ORDER));
    if (undone) l.undoes = [{ round: undone.round, setting: SECTION_ORDER, what: undone.what, settled: undone.settled === true, keep: `Keep the order round ${undone.round} settled`, change: 'Change the order back' }];
  }
  // The same for every other setting: a line whose change would put one back.
  for (const l of lines.values()) if (l.kind !== 'order' && l.changes.length) {
    const undoes = l.changes.map((c) => [c, settingUndone(c, history, version)]).filter(([, h]) => h)
      .map(([c, h]) => ({ round: h.round, setting: c.setting, what: h.what, settled: h.settled === true, keep: `Keep the ${settingLabel(c.setting)} ${sayValue(c.setting, c.looks ? c.look_from : c.from)}`, change: `Change it to ${sayValue(c.setting, c.to)}` }));
    if (undoes.length) l.undoes = undoes;
  }

  // What a line would reopen or break, who marked its part "keep", and which lines pull the same way.
  const keeps = own.filter((m) => m.verdict === 'keep');
  const all = [...lines.values()];
  // An arrangement changes how a setting looks: it is held to that setting's lock and rules.
  // A look that is the locked value's own (a sentence alone, for a first screen agreed as one
  // strong sentence) keeps what was agreed, and reopens nothing. Worked out for every line
  // before any line's alternatives, which read the other line's (together, below).
  for (const l of all) l.reopens = l.changes.filter((c) => locked.has(c.looks ?? c.setting) && !(c.looks && same(c.to, version.settings[c.looks]))).map((c) => `The ${settingLabel(c.looks ?? c.setting)} was agreed and locked in the brief`);
  // A line that undoes a change accepted before is a settled point too: two people can
  // otherwise pull one setting, or the same two parts of the home page, back and forth round
  // after round, each ask accepted in turn. It is kept for the decision-maker to settle once,
  // as a choice between the two (each undo says what keeping and changing would mean), and
  // accepted only as a reopening: a real change of mind stays possible, and goes to the team
  // with both asks in view.
  for (const l of all) for (const u of l.undoes || []) l.reopens.push(`The ${settingLabel(u.setting)} was settled in round ${u.round}${u.settled ? ', by the decision-maker choosing between the two,' : ''} ("${u.what}"), and this puts it back`);
  for (const l of all) {
    l.breaks = rules.filter((r) => l.changes.some((c) => ruleBroken(r, c.looks ?? c.setting, c.to))).map((r) => ({ rule: r.id, list: r.list, text: r.text }));
    l.kept_by = [...new Set(keeps.filter((k) => l.parts.some((p) => p.page === k.page && p.part === k.part) && !l.asked_by.includes(k.by)).map((k) => k.by))];
    const touches = new Set(l.changes.map((c) => c.setting));
    l.alternatives = all.filter((o) => o !== l && (o.changes.some((c) => touches.has(c.setting) && c.setting !== SECTION_ORDER) || together(l, o))).map((o) => o.key);
    l.askers = l.asked_by.map(roleOf);
    // The first time a point comes back, the decision-maker settles it: what they choose is
    // built (outcome.js), and is then a settlement, which only a reopening with the team undoes.
    // A line that also reopens a lock or breaks a rule, or that undoes a settlement, is a
    // reopening alone.
    if (l.undoes && !l.breaks.length && l.reopens.length === l.undoes.length && l.undoes.every((u) => !u.settled)) l.settles = true;
  }
  // A line that changes how the version is laid out is shown as it would be drawn: the round's
  // build drew the version with that one change, from the same core templates the next build
  // uses, and the line names that page (`preview`). Any other version on screen that already
  // has the look asked for is named too (`seen_on`), so the decision-maker can look at it there.
  for (const l of all) {
    const drawn = drawnOf(def, version, l);
    if (drawn.preview) l.preview = drawn.preview;
    if (drawn.keep) l.keep_preview = drawn.keep;
    if (drawn.cannot) l.cannot_draw = drawn.cannot;
    if (drawn.seen_on.length) l.seen_on = drawn.seen_on;
  }
  return all;

  // Two structural lines that, made together, would take the version past its limit.
  function together(a, b) {
    if (!isStructural(a) || !isStructural(b) || a.reopens?.length || b.reopens?.length) return false;
    const lk = { ...looks };
    let ord = order;
    for (const l of [a, b]) {
      for (const c of l.changes) { const key = KEY_OF[c.setting]; if (key) lk[key] = c.to; }
      if (l.kind === 'order' && l.op.add) ord = placeAdded(ord, l.op.add, l.op.where);
    }
    return points(lk, ord).length > STRUCTURE_POINTS;
  }
}

const KEY_OF = Object.fromEntries(Object.entries(ARRANGEMENT).map(([k, a]) => [a.setting, k]));
const STRUCTURE_WORDS = { first_screen: 'its first screen', lists: 'its lists', home_parts: 'the parts of its home page' };
const isStructural = (l) => (l.kind === 'order' && Boolean(l.op?.add)) || l.changes.some((c) => KEY_OF[c.setting]);

// Whether a step's value moves the base the way the step goes: for a chosen value, any change.
function toward(step, from, wanted) {
  if ('to' in step) return !same(from, wanted);
  if (step.range) return Number.isFinite(Number(from)) && Math.sign(Number(wanted) - Number(from)) === Math.sign(step.by);
  let i = step.values.findIndex((x) => same(x, from));
  if (i < 0 && typeof from === 'number') { let best = Infinity; step.values.forEach((x, j) => { const d = Math.abs(x - from); if (d < best) { best = d; i = j; } }); }
  const j = step.values.findIndex((x) => same(x, wanted));
  return i >= 0 && j >= 0 && Math.sign(j - i) === Math.sign(step.by);
}

// The accepted change of a version's earlier rounds that a change to one setting would undo, if
// any: the latest change to that setting, where the version still has what it gave, and the
// new value goes back the way it came: to what it was, or, for a setting with steps (strength
// of colour, weight of headings), toward it. A third value of a setting without steps (another
// typeface) is a new choice, and undoes nothing. An arrangement that came from the version's
// own look (none of its own before) goes back to that look.
export function settingUndone(change, history, version = {}) {
  const last = history.findLast((h) => h.setting === change.setting);
  if (!last || !same(last.to, change.from)) return null;
  const key = KEY_OF[change.setting];
  const was = last.from ?? (key ? version.origin?.looks?.[key] : null);
  if (same(change.to, was)) return last;
  const at = placeOf(change.setting);
  if (!at) return null;
  const [now, back, next] = [change.from, was, change.to].map(at);
  if ([now, back, next].some((x) => x == null)) return null;
  return Math.sign(back - now) !== 0 && Math.sign(back - now) === Math.sign(next - now) ? last : null;
}

// Where a value stands along a setting that goes in steps, as a number, or null.
function placeOf(setting) {
  const step = Object.values(ASPECTS).flatMap((a) => Object.values(a.ways)).map((w) => w.step).find((st) => st?.setting === setting && !('to' in st));
  if (!step) return null;
  if (step.range) return (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
  return (v) => {
    const i = step.values.findIndex((x) => same(x, v));
    if (i >= 0) return i;
    if (typeof v !== 'number') return null;
    let best = null; let d = Infinity;
    step.values.forEach((x, j) => { if (Math.abs(x - v) < d) { d = Math.abs(x - v); best = j; } });
    return best;
  };
}

// The order change of a version's earlier rounds that an order line would undo, if any: the
// latest change that flipped the two parts a move swaps, where it flipped them the other way;
// the latest change that added the part a line leaves out; the latest that left out the part a
// line adds. Each entry of the history is { round, from, to, what }, oldest first.
export function undoneBy(op, order, history) {
  const before = (o, a, b) => o.indexOf(a) < o.indexOf(b);
  const has = (o, x) => o.includes(x);
  if (op.move) {
    const a = op.move;
    const b = order[order.indexOf(a) + op.by];
    if (b === undefined) return null;
    const flip = history.findLast((h) => [h.from, h.to].every((o) => has(o, a) && has(o, b)) && before(h.from, a, b) !== before(h.to, a, b));
    return flip && before(flip.to, a, b) === before(order, a, b) ? flip : null;
  }
  const part = op.drop ?? op.add;
  const shift = history.findLast((h) => has(h.from, part) !== has(h.to, part));
  if (!shift) return null;
  return (op.drop ? !has(shift.from, part) && has(shift.to, part) : has(shift.from, part) && !has(shift.to, part)) ? shift : null;
}

export function moved(order, part, by) {
  const i = order.indexOf(part);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const out = [...order];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// --- what a layout line looks like, drawn ----------------------------------------------------
// The changes that alter how a version is laid out: another first screen, other lists, another
// heading typeface, and a part of the home page moved, left out or added. The round's build
// draws the version with each such change the screen could ask of it (review/build.js), and
// names each drawing by the change it makes: its setting and the value it goes to.
export const LAYOUT = ['/arrangement/first_screen', '/arrangement/lists', '/taste/type/heading_class', SECTION_ORDER];
export const changeKey = (setting, to) => `${setting}=${canon(to)}`;

// The drawing of a line on the version worked from, and the other versions on screen that
// already have its look. A line has a drawing where it is one change the build makes, on its
// own, that reopens nothing and breaks no rule: exactly what accepting it alone gives.
//   -> { preview: { path, focus, otherwise? } | null, keep?: { path, focus }, cannot?: why, seen_on: [version ids] }
export function drawnOf(def, version, line) {
  const out = { preview: null, seen_on: [] };
  const c = line.changes.length === 1 && LAYOUT.includes(line.changes[0].setting) ? line.changes[0] : null;
  if (!c) return out;
  // A line that puts back what an earlier round accepted, the first time, is built whichever way
  // the decision-maker chooses (`settles`): it is drawn both ways, as the version is now (keep)
  // and with the change. Any other reopening is the team's, and is not built by a round.
  if (line.kind !== 'record' && (!line.reopens?.length || line.settles) && !line.breaks?.length) {
    const p = (version.previews || []).find((x) => changeKey(x.setting, x.to) === changeKey(c.setting, c.to));
    // Where the build could not draw it as asked (content that cannot fill that first screen, a
    // proof section the family places again), the drawing shows what it does, and says so.
    // Where the build would not make the change at all, the line says why: accepted alone, it
    // would stop the next build.
    if (p?.cannot) out.cannot = p.cannot;
    else if (p) out.preview = { path: p.path, focus: p.focus, ...(otherwise(c, p.drew, line.op) ? { otherwise: true } : {}) };
    if (p?.path && line.settles) out.keep = { path: `/v/${version.id}/preview-as-is.html#focus=${encodeURIComponent(p.focus)}`, focus: p.focus };
  }
  const others = def.versions.filter((v) => v.id !== version.id);
  const has = (v) => {
    if (c.setting === '/arrangement/first_screen') return v.looks?.first_screen === c.to;
    if (c.setting === '/arrangement/lists') return v.looks?.lists === c.to;
    if (c.setting === '/taste/type/heading_class') return v.settings?.[c.setting] === c.to;
    const o = v.section_order || [];
    const op = line.op || {};
    if (op.add) return o.includes(op.add);
    if (op.drop) return !o.includes(op.drop);
    if (op.move) {
      // The two parts the move swaps, standing in the order asked for.
      const from = c.from || [];
      const a = op.move;
      const b = from[from.indexOf(a) + op.by];
      return b !== undefined && o.includes(a) && o.includes(b) && (o.indexOf(a) < o.indexOf(b)) === (c.to.indexOf(a) < c.to.indexOf(b));
    }
    return false;
  };
  out.seen_on = others.filter(has).map((v) => v.id);
  return out;
}

// Whether a drawing shows something else than the change asked: the build's own answer. For the
// home page's parts, whether the part moved, left or came as asked, among the parts as drawn
// (which hold any the version's family places by itself).
function otherwise(c, drew, op = {}) {
  if (!drew) return false;
  if (c.setting === '/arrangement/first_screen') return drew.first_screen != null && drew.first_screen !== c.to;
  if (c.setting === '/arrangement/lists') return drew.lists != null && drew.lists !== c.to;
  if (c.setting === '/taste/type/heading_class') return drew.typeface != null && drew.typeface !== c.to;
  const parts = Array.isArray(drew.parts) ? drew.parts : null;
  if (!parts) return false;
  if (op.drop) return parts.includes(op.drop);
  if (op.add) return !parts.includes(op.add);
  if (op.move) {
    const b = c.from[c.from.indexOf(op.move) + op.by];
    return !parts.includes(op.move) || !parts.includes(b) || (parts.indexOf(op.move) < parts.indexOf(b)) !== (c.to.indexOf(op.move) < c.to.indexOf(b));
  }
  return false;
}
