// One list a round: what the people asked of the version the decision-maker chose to work
// from, as lines the decision-maker accepts, declines or keeps for after approval.
//
// Each line is either something the build makes by itself (a setting one step on, a section
// left out or moved, a whole set taken from another version), or a record of what a person
// asked that a person has to make (new words, a picture, "something else"). The same ask from
// several people is one line with all their names. Asks that pull one setting two ways are
// two lines, and only one of them can be accepted.
//
// A line is never refused in silence. Where it would change a setting the brief has locked,
// or break one of the brief's own rules, it says so; accepted, it goes on as a record that
// the decision-maker agreed to reopen that point, which the team then takes back to the
// brief, as the merge rules say. It is never made by the build on the quiet.
//
// No imports but the vocabulary: the store runs this, and so can the next build.
import { ASPECTS, SETS, partLabel, settingLabel, sayValue, stepFrom } from './vocab.js';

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
  const home = version.pages.find((p) => p.kind === 'home')?.path ?? '/';
  const lines = new Map();
  const line = (key, make) => { if (!lines.has(key)) lines.set(key, { key, asked_by: [], comments: [], parts: [], kept_by: [], late: false, ...make() }); return lines.get(key); };
  const add = (l, m) => {
    if (!l.asked_by.includes(m.by)) l.asked_by.push(m.by);
    if (m.comment) l.comments.push({ by: m.by, text: m.comment });
    if (m.page != null && !l.parts.some((p) => p.page === m.page && p.part === m.part)) l.parts.push({ page: m.page, part: m.part });
    if (m.late) l.late = true;
  };
  const where = (m) => `${partLabel(m.part)}${m.page === home ? ' on the home page' : ` on ${version.pages.find((p) => p.path === m.page)?.title ?? m.page}`}`;

  // Marks are taken in the order they were made, so a line's first asker is the first who asked.
  const own = marks.filter((m) => m.version === base).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  for (const m of own) {
    if (m.verdict === 'keep') continue;
    const way = m.verdict === 'change' ? ASPECTS[m.aspect]?.ways?.[m.way] : null;
    if (way?.step) {
      const from = version.settings[way.step.setting];
      // A page colour the brief's own colours already fix (it names the page's background) is
      // not stepped by the build: the colours would pull against it. A person decides.
      const fixed = way.step.setting === '/taste/colour/scheme' && version.settings['/taste/colour/palette']?.background != null;
      if (fixed) {
        add(line(`note:${m.page}:${m.part}:${m.aspect}:${m.way}`, () => ({ kind: 'record', what: `${where(m)}: ${ASPECTS[m.aspect].label}, ${way.label.toLowerCase()}. The page colour comes with the brief's own colours, so a person decides what to do`, changes: [] })), m);
        continue;
      }
      const to = stepFrom(way.step, from);
      if (to !== undefined) {
        add(line(`set:${way.step.setting}:${canon(to)}`, () => ({ kind: 'setting', what: `${way.label}: ${settingLabel(way.step.setting)} from ${sayValue(way.step.setting, from)} to ${sayValue(way.step.setting, to)}, on every page`, changes: [{ setting: way.step.setting, from, to }] })), m);
        continue;
      }
      add(line(`note:${m.page}:${m.part}:${m.aspect}:${m.way}`, () => ({ kind: 'record', what: `${where(m)}: ${ASPECTS[m.aspect].label}, ${way.label.toLowerCase()}. The ${settingLabel(way.step.setting)} is already at its end (${sayValue(way.step.setting, from)}), so a person decides what to do`, changes: [] })), m);
      continue;
    }
    // The first screen stays first and stays: leaving it out or moving it is a person's to decide.
    const onHome = m.page === home && order.includes(m.part) && m.part !== 'hero';
    if (m.verdict === 'drop' && onHome) {
      add(line(`order:drop:${m.part}`, () => ({ kind: 'order', op: { drop: m.part }, what: `Leave ${partLabel(m.part)} out of the home page`, changes: [] })), m);
      continue;
    }
    if (way?.order && onHome) {
      add(line(`order:${m.way}:${m.part}`, () => ({ kind: 'order', op: { move: m.part, by: way.order }, what: `Move ${partLabel(m.part)} ${way.order < 0 ? 'up' : 'down'} the home page`, changes: [] })), m);
      continue;
    }
    // Everything else is for a person to make: words, a picture, a part of a template.
    const asked = m.verdict === 'drop' ? 'leave it out' : `${ASPECTS[m.aspect]?.label ?? 'Something else'}${way && m.way !== 'other' ? `, ${way.label.toLowerCase()}` : ''}`;
    add(line(`note:${m.page}:${m.part}:${m.verdict}:${m.aspect ?? ''}:${m.way ?? ''}`, () => ({ kind: 'record', what: `${where(m)}: ${asked}`, changes: [] })), m);
  }

  // A whole set from another version.
  for (const b of borrows.filter((x) => x.into === base).sort((a, c) => (a.at ?? 0) - (c.at ?? 0))) {
    const other = def.versions.find((v) => v.id === b.from);
    const set = SETS[b.set];
    if (!other || !set || other.id === base) continue;
    const differ = set.settings.filter((s) => other.settings[s] !== undefined && !same(version.settings[s], other.settings[s]))
      .map((s) => ({ setting: s, from: version.settings[s], to: other.settings[s] }));
    // What the brief locked is never taken in passing, nor dropped in silence: it is a line of
    // its own, which reopens those points and is accepted only as a reopening. The rest of the
    // set is a line the build makes.
    const changes = differ.filter((c) => !locked.has(c.setting));
    const shut = differ.filter((c) => locked.has(c.setting));
    const label = set.label.toLowerCase();
    if (changes.length || !shut.length) add(line(`borrow:${b.from}:${b.set}`, () => ({ kind: 'borrow', what: changes.length ? `Take the ${label} of ${other.name}: ${changes.map((c) => settingLabel(c.setting)).join(', ')}` : `Take the ${label} of ${other.name}: they are the same already`, changes })), { by: b.by, late: b.late });
    if (shut.length) add(line(`borrow:${b.from}:${b.set}:locked`, () => ({ kind: 'borrow', what: `Take the ${label} of ${other.name} where the brief locked it: ${shut.map((c) => `${settingLabel(c.setting)} from ${sayValue(c.setting, c.from)} to ${sayValue(c.setting, c.to)}`).join(', ')}`, changes: shut })), { by: b.by, late: b.late });
  }

  // The order lines each change the order the line before them left, so their changes are
  // worked out when the decision is made (outcome.js). Here each says what it alone would do.
  for (const l of lines.values()) if (l.kind === 'order') {
    const to = l.op.drop ? order.filter((s) => s !== l.op.drop) : moved(order, l.op.move, l.op.by);
    l.changes = [{ setting: SECTION_ORDER, from: order, to }];
    if (same(to, order)) { l.kind = 'record'; l.what = `${l.what}: it is already at the end`; l.changes = []; }
  }

  // What a line would reopen or break, who marked its part "keep", and which lines pull the same way.
  const keeps = own.filter((m) => m.verdict === 'keep');
  const all = [...lines.values()];
  for (const l of all) {
    l.reopens = l.changes.filter((c) => locked.has(c.setting)).map((c) => `The ${settingLabel(c.setting)} was agreed and locked in the brief`);
    l.breaks = rules.filter((r) => l.changes.some((c) => ruleBroken(r, c.setting, c.to))).map((r) => ({ rule: r.id, list: r.list, text: r.text }));
    l.kept_by = [...new Set(keeps.filter((k) => l.parts.some((p) => p.page === k.page && p.part === k.part) && !l.asked_by.includes(k.by)).map((k) => k.by))];
    const touches = new Set(l.changes.map((c) => c.setting));
    l.alternatives = all.filter((o) => o !== l && o.changes.some((c) => touches.has(c.setting) && c.setting !== SECTION_ORDER)).map((o) => o.key);
    l.askers = l.asked_by.map(roleOf);
  }
  return all;
}

export function moved(order, part, by) {
  const i = order.indexOf(part);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const out = [...order];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
