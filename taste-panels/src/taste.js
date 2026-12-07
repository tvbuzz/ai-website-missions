// A person's hidden taste, in the core's own design settings, and how close a site comes to it.
//
// Every invented person of a panel has a taste the product never sees: for each setting they
// care about, the values they like, the ones they could live with and the ones they would turn
// down, and how much it matters to them (care 1 to 3). Care 3 on a value they turn down is a
// deal-breaker: a site with it is one they would reject, however good the rest.
//
// The same reckoning serves two readers, and they must not be confused:
//   - a simulated person reckons on what they SEE (eyes.js reads the page in a browser);
//   - the judge reckons on what was BUILT (the build's own record of its settings and of the
//     first screen and lists it drew). The judge may read the generator's record; a person never.
// Nothing in this file reads a page, a brief or a build: it is handed features and gives numbers.

// The settings a taste can speak of, as the token table names them, with their values in order
// where the order means something (a step along it is a smaller miss than two).
export const DIALS = {
  '/taste/colour/scheme': { label: 'page colour', values: ['light', 'mixed', 'dark'], ordinal: true },
  '/taste/colour/saturation': { label: 'strength of colour', values: ['muted', 'moderate', 'vivid'], ordinal: true },
  '/taste/type/heading_class': { label: 'heading typeface', values: ['serif_classic', 'serif_modern', 'slab', 'sans_humanist', 'sans_grotesque', 'sans_geometric', 'mono'], ordinal: false },
  '/taste/type/heading_case': { label: 'capitals in headings', values: ['sentence', 'title', 'upper'], ordinal: false },
  '/taste/type/heading_weight': { label: 'weight of headings', values: [300, 400, 500, 600, 700, 800, 900], ordinal: true },
  '/taste/density': { label: 'room on a screen', values: ['dense', 'balanced', 'airy'], ordinal: true },
  '/taste/layout/hero': { label: 'first screen', values: ['statement', 'split_media', 'data_led', 'editorial_lead', 'proof_led'], ordinal: false },
  '/taste/layout/grid': { label: 'how lists are set out', values: ['cards', 'ruled_columns', 'single_column', 'asymmetric'], ordinal: false },
  '/taste/layout/align': { label: 'where the words stand', values: ['left', 'centre'], ordinal: false },
  '/taste/shape/radius': { label: 'corners', values: ['none', 'small', 'medium', 'pill'], ordinal: true },
};
// Not scored, though a person may still speak of them: the number of pictures, which depends on
// the photos a client hands over more than on any setting (the studio's words here carry two), and
// how boldly the site claims, which lives in the words the studio writes by hand. A person's taste
// may hold them, for the writer to put into words; the match leaves them out.
export const UNSCORED = ['/taste/imagery/amount', '/taste/tone/assertiveness'];
// The order of the home page is a taste too: parts a person never wants there, and parts they want near the top.
export const SECTIONS = '/section_order';

const eq = (a, b) => String(a) === String(b);
const has = (list, v) => (list || []).some((x) => eq(x, v));

// How well one value sits with one preference: 1 liked, 0.6 could live with it, 0 turned down;
// on an ordered setting, anything else loses 0.35 a step from the nearest liked value.
export function fit(pointer, pref, value) {
  if (value === undefined || value === null) return null;
  if (has(pref.like, value)) return 1;
  if (has(pref.hate, value)) return 0;
  if (has(pref.ok, value)) return 0.6;
  const dial = DIALS[pointer];
  if (dial?.ordinal && pref.like?.length) {
    const at = dial.values.findIndex((x) => eq(x, value));
    const steps = Math.min(...pref.like.map((l) => Math.abs(dial.values.findIndex((x) => eq(x, l)) - at)));
    if (at >= 0 && Number.isFinite(steps)) return Math.max(0.1, 1 - 0.35 * steps);
  }
  return 0.3;
}

// The order of the home page against a person's wishes for it: each part they never want there
// that is there, and each part they want high that is not among its first three, takes its share
// off. (Three, not half the page: the build adds parts of its own, like "working with us", that a
// person sees and the section order does not list, and the top of a page is the top either way.)
export const HIGH = 3;
export function fitSections(pref, order) {
  if (!order?.length) return null;
  const wishes = [...(pref.never || []).map((s) => ['never', s]), ...(pref.high || []).map((s) => ['high', s])];
  if (!wishes.length) return null;
  const ok = wishes.filter(([kind, s]) => (kind === 'never' ? !order.includes(s) : order.includes(s) && order.indexOf(s) < HIGH));
  return ok.length / wishes.length;
}

// How close features come to a taste: a share from 0 to 1, the deal-breakers it holds, and each
// setting's own fit. `features` maps each setting to the value seen (or built), and SECTIONS to the order.
export function matchOf(taste, features) {
  let sum = 0, weight = 0;
  const per = {};
  const breakers = [];
  for (const [pointer, pref] of Object.entries(taste)) {
    const care = pref.care ?? 1;
    if (!care || (!DIALS[pointer] && pointer !== SECTIONS)) continue;
    const f = pointer === SECTIONS ? fitSections(pref, features[SECTIONS]) : fit(pointer, pref, features[pointer]);
    if (f === null) continue;
    per[pointer] = f;
    sum += care * f;
    weight += care;
    if (care >= 3 && pointer !== SECTIONS && has(pref.hate, features[pointer])) breakers.push(pointer);
  }
  return { match: weight ? sum / weight : 1, breakers, per };
}

// A score of 1 to 5, as a person gives one on the review screen ("if this were our site").
// A deal-breaker holds it at 2 at most.
export function scoreOf({ match, breakers }) {
  const s = Math.max(1, Math.min(5, 1 + Math.round(match * 4)));
  return breakers.length ? Math.min(s, 2) : s;
}

// Would they turn this site down? A score of 2 or less, as they would give it.
export const rejects = (m) => scoreOf(m) <= 2;

// The blend of a panel: every person counts the same.
export function blendOf(people, features) {
  const ms = people.map((p) => matchOf(p.taste, features).match);
  return ms.reduce((a, b) => a + b, 0) / ms.length;
}

// ---------------------------------------------------------------------------------------------
// The judge's reading of a built version: its own record (build.json), never its pages.
// ---------------------------------------------------------------------------------------------

// The first screen the build drew, as the setting that leads to it. A first screen the content
// could not fill gives way to another; this is the one drawn, not the one asked for.
// A sentence with the client's picture drawn beside it looks like a picture beside words, and is
// counted as what it looks like: that is what the client gets.
const DRAWN_HERO = { statement: 'statement', 'statement-drawing': 'split_media', split: 'split_media', stacked: 'split_media', panel: 'data_led', band: 'data_led', front: 'editorial_lead', side: 'editorial_lead', row: 'editorial_lead', result: 'proof_led', quote: 'proof_led', names: 'proof_led', 'quote-wide': 'proof_led', 'names-wide': 'proof_led' };
// The offers as drawn, as the grid setting that would draw them so.
const DRAWN_LIST = { cards: 'cards', ruled: 'ruled_columns', rows: 'single_column', feature: 'asymmetric' };

export function builtFeatures(manifest) {
  const t = manifest.theme;
  const s = t.settings;
  const out = {};
  for (const p of Object.keys(DIALS)) if (s[p] !== undefined) out[p] = s[p];
  out['/taste/layout/hero'] = DRAWN_HERO[t.structure.first_screen] ?? s['/taste/layout/hero'];
  out['/taste/layout/grid'] = DRAWN_LIST[t.structure.offers] ?? s['/taste/layout/grid'];
  out[SECTIONS] = t.section_order;
  return out;
}

// The best a panel could have had: the settings, one by one, that suit the blend best, with no
// brief and no rule in the way. A ceiling to read the other numbers against, not a site that can
// always be built (two settings can pull against each other in a real page).
export function ceilingOf(people) {
  const best = {};
  for (const [pointer, dial] of Object.entries(DIALS)) {
    let top = -1;
    for (const v of dial.values) {
      const f = people.map((p) => { const pref = p.taste[pointer]; return pref?.care ? pref.care * fit(pointer, pref, v) : 0; }).reduce((a, b) => a + b, 0);
      if (f > top) { top = f; best[pointer] = v; }
    }
  }
  const wishes = people.flatMap((p) => [...(p.taste[SECTIONS]?.high || [])]);
  const nevers = new Set(people.flatMap((p) => p.taste[SECTIONS]?.never || []));
  best[SECTIONS] = ['hero', ...new Set(wishes.filter((s) => !nevers.has(s)))];
  return { features: best, blend: blendOf(people, best) };
}
