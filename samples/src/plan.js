// Which sample first screens to show, before any version is built.
//
// A merged brief proposes its directions. Before one is built in full, each of the client's
// people sees a small set of first screens and marks each one liked or disliked. The set is:
//
//   - each direction as it stands, one sample each;
//   - a few deliberate contrasts: one direction with one thing changed, one for each of type,
//     colour, spacing and pictures, the things people most often turn a site down over.
//
// A contrast changes a setting the brief left free, never one it locked, and takes, where it
// can, the value another direction already has (someone's look asked for it); else the far end
// of that setting. Contrasts go round the directions, so that each direction is tried against
// at least one change where the brief has enough of them. A contrast has to be one the theme can
// draw (contrast of text, a palette that fits a dark or a light page); the build then also drops
// one that would look no different in a first screen.
//
// Nothing here invents a word or a picture: a sample is the generator's own draft of the site's
// home page, cut to its first screen (build.js).
import { effectiveSettings, resolveTheme, tasteLeaves } from '../../core/theme/resolve.js';
import { structureOf } from '../../core/theme/structure.js';
import { luminance } from '../../core/theme/colour.js';
import { BuildError } from '../../core/foundation/util.js';

export const SCHEME = '/taste/colour/scheme';
export const PALETTE = '/taste/colour/palette';
export const HEADING = '/taste/type/heading_class';
export const DENSITY = '/taste/density';
export const AMOUNT = '/taste/imagery/amount';
export const HERO = '/taste/layout/hero';

// The four contrasts, in the order they are made, and the settings each may change: the first
// is the one the contrast is about (locked, there is no contrast); the others come with it
// where they must (a dark page needs dark colours; a picture in the first screen needs a first
// screen that has room for one).
export const ASPECTS = {
  type: { settings: [HEADING], words: 'headings' },
  colour: { settings: [SCHEME, PALETTE], words: 'colours' },
  density: { settings: [DENSITY], words: 'spacing' },
  imagery: { settings: [AMOUNT, HERO], words: 'pictures' },
};
export const MAX_PEOPLE = 4;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const family = (v) => (/^serif|^slab/.test(String(v)) ? 'serif' : v === 'mono' ? 'mono' : 'sans');
const lightPalette = (p) => p && /^#[0-9a-f]{6}$/i.test(p.background ?? '') && /^#[0-9a-f]{6}$/i.test(p.ink ?? '') && luminance(p.background) > luminance(p.ink);

// The look of a sample in plain words: for a screen reader, and for the record.
const FIRST = { statement: 'one sentence first', showcase: 'a picture beside the words', figures: 'figures first', journal: 'the newest article first', evidence: "a customer's result first" };
const SCHEMES = { light: 'a light page', dark: 'a dark page', mixed: 'a dark first screen on a light page' };
const HEADINGS = { serif_classic: 'classic serif headings', serif_modern: 'modern serif headings', slab: 'slab serif headings', sans_humanist: 'soft sans-serif headings', sans_grotesque: 'plain sans-serif headings', sans_geometric: 'round sans-serif headings', mono: 'typewriter headings' };
const SPACING = { airy: 'lots of space', balanced: 'even spacing', dense: 'close-set' };
const PICTURES = { none: 'no pictures', sparse: 'few pictures', moderate: 'some pictures', rich: 'many pictures' };
export function describe(settings) {
  const family = structureOf(settings).family;
  const first = family === 'statement' && settings[AMOUNT] !== 'none' ? 'one sentence first, a picture beside it' : FIRST[family];
  return [first, SCHEMES[settings[SCHEME]], HEADINGS[settings[HEADING]], SPACING[settings[DENSITY]], PICTURES[settings[AMOUNT]]].filter(Boolean).join(', ');
}
// What a contrast changed, in words: "plain sans-serif headings", "a dark page".
export function changeWords(contrast, changes) {
  if (contrast === 'type') return HEADINGS[changes[HEADING]] ?? 'other headings';
  if (contrast === 'colour') return SCHEMES[changes[SCHEME]] ?? 'other colours';
  if (contrast === 'density') return SPACING[changes[DENSITY]] ?? 'other spacing';
  if (contrast === 'imagery') {
    if (changes[AMOUNT] === 'none') return 'no pictures, the words alone';
    if (changes[HERO]) return 'a large picture beside the words';
    return PICTURES[changes[AMOUNT]] ?? 'other pictures';
  }
  return '';
}

// The people who react: the brief's stakeholders, bar anyone the merge passed over. One to four.
export function peopleOf(brief) {
  const people = (brief.stakeholders || []).filter((s) => s.status !== 'passed_over').map((s) => ({ id: s.id, role: s.role, decider: s.is_decider === true }));
  if (!people.length) throw new BuildError('The brief names nobody to react to the samples');
  if (people.length > MAX_PEOPLE) throw new BuildError(`The sample round takes one to ${MAX_PEOPLE} people, and the brief names ${people.length} who were not passed over (${people.map((p) => p.id).join(', ')}). Each person reacts to every sample alone, so a round of more is long for everyone and hard to read; hold a second round for the rest`);
  return people;
}

// Can the theme draw this direction with these changes? Its problems, or none.
export function themeProblems(brief, table, direction, changes) {
  const d = { ...direction, settings: { ...direction.settings, ...changes } };
  try {
    return resolveTheme({ ...brief, directions: [d], approval: undefined }, table, d.id).problems;
  } catch (e) {
    return [String(e.message)];
  }
}

// The options for one contrast on one direction, best first. Each is a set of changes.
function optionsFor(aspect, brief, d, eff, others) {
  const out = [];
  const add = (changes) => { if (!out.some((o) => same(o, changes))) out.push(changes); };
  if (aspect === 'type') {
    const now = eff[HEADING];
    // Only the other family is a contrast a person can see at a glance: serif against sans.
    for (const o of others) if (family(o.eff[HEADING]) !== family(now)) add({ [HEADING]: o.eff[HEADING] });
    add({ [HEADING]: family(now) === 'serif' ? 'sans_grotesque' : 'serif_modern' });
  } else if (aspect === 'colour') {
    const now = eff[SCHEME];
    const briefPalette = tasteLeaves(brief.taste || {})[PALETTE]?.value;
    const ownPalette = Object.hasOwn(d.settings, PALETTE);
    for (const o of others) {
      if (o.eff[SCHEME] === now) continue;
      const changes = { [SCHEME]: o.eff[SCHEME] };
      // The other direction's palette comes with its scheme: a dark page needs dark colours.
      if (Object.hasOwn(o.d.settings, PALETTE)) changes[PALETTE] = o.d.settings[PALETTE];
      else if (ownPalette && briefPalette) changes[PALETTE] = briefPalette;
      add(changes);
    }
    // The far end, on the brief's own colours: a light page shows a dark first screen (mixed),
    // a dark one the brief's light palette.
    if (now === 'light') add({ [SCHEME]: 'mixed' });
    if (now === 'mixed') add({ [SCHEME]: 'light' });
    if (now === 'dark' && lightPalette(briefPalette)) { add({ [SCHEME]: 'light', [PALETTE]: briefPalette }); add({ [SCHEME]: 'mixed', [PALETTE]: briefPalette }); }
  } else if (aspect === 'density') {
    const now = eff[DENSITY];
    for (const o of others) if (o.eff[DENSITY] !== now) add({ [DENSITY]: o.eff[DENSITY] });
    if (now === 'dense') add({ [DENSITY]: 'airy' });
    else if (now === 'airy') add({ [DENSITY]: 'dense' });
    else { add({ [DENSITY]: 'airy' }); add({ [DENSITY]: 'dense' }); }
  } else if (aspect === 'imagery') {
    // Only the first screen's own picture shows in a sample: the one a picture-led first screen
    // (split_media) always has, or the drawing beside a statement while the imagery setting
    // leaves room for one. So the contrast is a first screen without a picture, or one with, and
    // the first screen's setting comes with it where it must. A first-screen setting another
    // direction has is never taken: directions differ always on the first screen.
    const now = eff[AMOUNT];
    const taken = new Set(others.map((o) => o.eff[HERO]));
    const free = (h) => h !== eff[HERO] && !taken.has(h);
    const PLAIN = ['statement', 'data_led', 'editorial_lead', 'proof_led'];
    // Without: no pictures at all, and, where the first screen is a picture, one without.
    if (now !== 'none' && eff[HERO] === 'statement') add({ [AMOUNT]: 'none' });
    if (now !== 'none' && eff[HERO] === 'split_media') for (const h of PLAIN) if (free(h)) add({ [AMOUNT]: 'none', [HERO]: h });
    // With: a picture beside the words, in a first screen that has room for it.
    const more = now === 'none' ? 'sparse' : now;
    if (eff[HERO] === 'statement' && now === 'none') add({ [AMOUNT]: 'sparse' });
    for (const h of ['split_media', 'statement']) if (free(h)) add({ [HERO]: h, [AMOUNT]: more });
  }
  // Only what differs from the direction as it stands is a change.
  return out.map((c) => Object.fromEntries(Object.entries(c).filter(([k, v]) => !same(eff[k], v)))).filter((c) => Object.keys(c).length);
}

// The plan: each direction's own sample, and for each contrast its options in the order to try
// them, every one already checked against the brief's locks and the theme's rules.
//   returns { people, own: [{ direction, changes: {} }], contrasts: [{ aspect, options: [{ direction, changes }] }], notes }
export function planSamples(brief, table) {
  const directions = brief.directions || [];
  if (!directions.length) throw new BuildError('The brief has no directions yet. The samples are drawn from its directions, so they come after the merge has proposed them');
  const people = peopleOf(brief);
  const leaves = tasteLeaves(brief.taste || {});
  const effs = directions.map((d) => ({ d, eff: effectiveSettings(brief, d).settings }));
  const notes = [];
  for (const { d } of effs) {
    const p = themeProblems(brief, table, d, {});
    if (p.length) throw new BuildError(p.map((x) => `direction "${d.id}": ${x}`));
  }
  const contrasts = [];
  Object.keys(ASPECTS).forEach((aspect, i) => {
    const locked = ASPECTS[aspect].settings.slice(0, 1).filter((s) => leaves[s]?.locked);
    if (locked.length) { notes.push(`no contrast of ${ASPECTS[aspect].words}: the brief has locked ${locked.join(', ')}, so every direction keeps it`); return; }
    const options = [];
    // Round the directions, starting one further on for each contrast.
    for (let k = 0; k < effs.length; k++) {
      const { d, eff } = effs[(i + k) % effs.length];
      const others = effs.filter((x) => x.d !== d);
      for (const changes of optionsFor(aspect, brief, d, eff, others)) {
        const lockedHere = Object.keys(changes).filter((s) => leaves[s]?.locked);
        if (lockedHere.length) continue;
        if (themeProblems(brief, table, d, changes).length) continue;
        options.push({ direction: d.id, changes });
      }
    }
    if (options.length) contrasts.push({ aspect, options });
    else notes.push(`no contrast of ${ASPECTS[aspect].words}: no direction can take one that the theme can draw`);
  });
  return { people, own: directions.map((d) => ({ direction: d.id, changes: {} })), contrasts, notes };
}
