// A version of a design direction: the direction as the brief gives it, with the changes of
// each round of the approval that worked on it.
//
// The client's people look at the directions, mark them and choose one. The decision-maker
// accepts some of the changes asked for, and those go into the brief's approval as a round:
//
//   approval.rounds: [{ n: 1, version: "d1-r1", changes: [{ setting, from, to, what, asked_by }] }]
//
// Round n that worked on direction d1 makes version "d1-rn". Version "d1-r2" is direction d1
// with the changes of its rounds 1 and 2, in order; "d1" alone is the direction as the brief
// gives it, as the first look showed it. So every version that was ever shown can be built
// again from one brief, and the brief says what changed between any two, who asked, and why.
//
// A change that names a setting is made: a taste setting (`/taste/...`, one the brief has),
// the order of the home page's sections (`/section_order`), or the version's own arrangement
// (`/arrangement/first_screen`, `/arrangement/lists`: another first screen, or another way of
// setting out lists, named by the first-screen or grid value whose look it is, drawn by the
// core's fixed blocks; theme/structure.js). An arrangement starts as none (null), and it is
// refused where the brief locked the setting whose look it would change. It must say what it changes from,
// and that must be what the version has at that point, or the build stops: a change made on
// top of something else than what the person saw is not the change they asked for. A change
// to a setting the brief has locked stops the build too: that reopens a settled point, which
// is the merge's to do, in the brief itself, and not a round's. A change that names no setting
// (new words, a picture) is a record for whoever writes the content; the build lists it.
//
// Nothing here is a setting of its own and the brief's format is not touched: the approval's
// rounds and their changes are in the format already.
import { BuildError } from '../foundation/util.js';
import { tasteLeaves } from './resolve.js';
import { ARRANGEMENT_VALUES } from './structure.js';

// "d1-r2": the direction's id, then the round. A direction's own id may end like that too;
// an id the brief has as a direction is always that direction.
const VERSION = /^(.+)-r([1-9][0-9]{0,3})$/;
const SECTION_ORDER = '/section_order';
const ARRANGEMENT = /^\/arrangement\/(first_screen|lists)$/;
const LOOK_SETTING = { first_screen: '/taste/layout/hero', lists: '/taste/layout/grid' };

// Key order does not make two values differ.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export const sameValue = (a, b) => canon(a) === canon(b);

// The rounds that worked on a direction, by number, up to round `upTo`.
export function roundsOf(brief, directionId, upTo = Infinity) {
  return (brief.approval?.rounds || [])
    .filter((r) => r.version === `${directionId}-r${r.n}` && r.n <= upTo)
    .sort((a, b) => a.n - b.n);
}

// The version a build makes when none is named: the approved one; else the newest round of the
// chosen direction; else the chosen direction as the brief gives it; else none.
export function defaultVersion(brief) {
  const a = brief.approval;
  if (!a) return null;
  if (a.state === 'approved' && a.approved_version) return a.approved_version;
  if (!a.chosen_direction) return null;
  const rounds = roundsOf(brief, a.chosen_direction);
  return rounds.length ? rounds.at(-1).version : a.chosen_direction;
}

// What a name stands for: a direction of the brief, or one of its versions.
export function parseVersion(brief, name) {
  const all = brief.directions || [];
  if (all.some((d) => d.id === name)) return { direction: name, round: 0 };
  const m = VERSION.exec(String(name));
  if (m && all.some((d) => d.id === m[1])) return { direction: m[1], round: Number(m[2]) };
  return null;
}

// The direction of a version, with its rounds' changes made.
//   returns { direction, applied, records }: the direction to build (its id stays the
//   direction's, so that words given for a direction still find it; `version` names the
//   version), each change that was made, and each change that is a record only.
export function versionOf(brief, name) {
  const all = brief.directions || [];
  const parsed = parseVersion(brief, name);
  if (!parsed) throw new Error(`The brief has no direction "${name}" (it has: ${all.map((x) => x.id).join(', ') || 'none'}), nor a version of one by that name (a direction's id and a round of the approval, like "${all[0]?.id ?? 'd1'}-r1")`);
  const base = all.find((d) => d.id === parsed.direction);
  if (parsed.round === 0) return { direction: base, applied: [], records: [] };

  const rounds = roundsOf(brief, base.id, parsed.round);
  if (!rounds.some((r) => r.n === parsed.round)) throw new BuildError(`The brief's approval has no round ${parsed.round} that worked on direction "${base.id}", so there is no version "${name}" to build`);
  const leaves = tasteLeaves(brief.taste || {});
  const settings = { ...base.settings };
  let order = base.section_order;
  const arrangement = { ...(base.arrangement || {}) };
  const known = new Set(brief.content?.home_sections?.map((s) => s.type) || []);
  for (const t of base.section_order || []) known.add(t);
  const applied = [], records = [], problems = [];
  for (const round of rounds) {
    for (const [i, c] of (round.changes || []).entries()) {
      const where = `the approval's round ${round.n}, change ${i + 1} ("${String(c.what ?? '').slice(0, 60)}")`;
      if (c.setting == null) { records.push({ round: round.n, what: c.what, asked_by: c.asked_by, ...(c.problem ? { problem: c.problem } : {}) }); continue; }
      if (!('from' in c) || !('to' in c)) { problems.push(`${where} names the setting ${c.setting} and must say what it changes from and to`); continue; }
      if (c.setting === SECTION_ORDER) {
        const now = order ?? brief.content?.home_sections?.map((s) => s.type) ?? [];
        if (!sameValue(now, c.from)) { problems.push(`${where} changes the order of the home page's sections from ${JSON.stringify(c.from)}, but at that point this version has ${JSON.stringify(now)}`); continue; }
        const to = c.to;
        if (!Array.isArray(to) || to.length < 2 || new Set(to).size !== to.length || to.some((t) => typeof t !== 'string' || !known.has(t))) { problems.push(`${where} gives an order of the home page's sections that is not a list of two or more of its own sections, each once: ${JSON.stringify(to).slice(0, 200)}`); continue; }
        order = to;
      } else if (/^\/taste\//.test(c.setting)) {
        const leaf = leaves[c.setting];
        if (!leaf) { problems.push(`${where} names ${c.setting}, which is not a setting of the brief`); continue; }
        if (leaf.locked) { problems.push(`${where} changes ${c.setting}, which the brief has locked: that reopens a settled point, which is done in the brief itself, as the merge rules say, and not in a round`); continue; }
        const now = Object.hasOwn(settings, c.setting) ? settings[c.setting] : leaf.value;
        if (!sameValue(now, c.from)) { problems.push(`${where} changes ${c.setting} from ${JSON.stringify(c.from)}, but at that point this version has ${JSON.stringify(now)}`); continue; }
        settings[c.setting] = c.to;
      } else if (ARRANGEMENT.test(c.setting)) {
        const key = ARRANGEMENT.exec(c.setting)[1];
        const lock = leaves[LOOK_SETTING[key]];
        if (lock?.locked && c.to !== null && !sameValue(c.to, lock.value)) { problems.push(`${where} changes ${c.setting}, which would change how ${LOOK_SETTING[key]} looks, and the brief has locked it: that reopens a settled point, which is done in the brief itself, as the merge rules say, and not in a round`); continue; }
        if (c.to !== null && !ARRANGEMENT_VALUES[key].includes(c.to)) { problems.push(`${where} asks ${c.setting} for ${JSON.stringify(c.to)}, which the core does not draw (it draws ${ARRANGEMENT_VALUES[key].join(', ')})`); continue; }
        const now = arrangement[key] ?? null;
        if (!sameValue(now, c.from ?? null)) { problems.push(`${where} changes ${c.setting} from ${JSON.stringify(c.from)}, but at that point this version has ${JSON.stringify(now)}`); continue; }
        if (c.to === null) delete arrangement[key]; else arrangement[key] = c.to;
      } else { problems.push(`${where} names ${JSON.stringify(c.setting)}: a round changes a taste setting (/taste/...), the order of the home page's sections (${SECTION_ORDER}) or the version's arrangement (/arrangement/first_screen, /arrangement/lists)`); continue; }
      applied.push({ round: round.n, setting: c.setting, from: c.from, to: c.to, asked_by: c.asked_by });
    }
  }
  if (problems.length) throw new BuildError(problems);
  const last = rounds.at(-1).version;
  return { direction: { ...base, settings, ...(order ? { section_order: order } : {}), ...(Object.keys(arrangement).length ? { arrangement } : {}), version: last }, applied, records };
}
