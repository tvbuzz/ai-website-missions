// What a person can say about a version, and what each thing they say does to the next build.
//
// The marks are few and fixed, so that the next build can act on them and a busy person can
// give them fast. A comment is always allowed beside a mark, but a mark never needs one.
//
//   on a part of a page    keep, change or drop it. A change names what (its aspect) and,
//                          where the build can do it, which way. Only "something else" and
//                          the words need a person to make them.
//   on a whole version     a score from 1 to 5 for "if this were our site", one thing that
//                          works, one thing that would make them turn it down.
//   between two versions   take a whole set (colour, type, shape, voice) from another
//                          version into one. Never a piece of one: a page is built again from
//                          settings, never pasted together, and its structure stays its own.
//
// This file has no imports: the store (a Worker) and the next build both read it.

export const VERDICTS = ['keep', 'change', 'drop'];

// What a change is about, and the ways it can go. A way with a `step` is one the build makes
// by itself: one step along a setting's values. A way with none is for a person to make (the
// team's writer, or the team on a picture), and the change is kept as a record of what was asked.
export const ASPECTS = {
  words: { label: 'Words', ways: { shorter: { label: 'Shorter' }, plainer: { label: 'Plainer' }, other: { label: 'Something else' } } },
  layout: { label: 'Layout', ways: { move_up: { label: 'Higher on the page', order: -1 }, move_down: { label: 'Lower on the page', order: +1 }, other: { label: 'Something else' } } },
  pictures: { label: 'Pictures', ways: { fewer: { label: 'Fewer pictures', step: { setting: '/taste/imagery/amount', values: ['none', 'sparse', 'moderate', 'rich'], by: -1 } }, more: { label: 'More pictures', step: { setting: '/taste/imagery/amount', values: ['none', 'sparse', 'moderate', 'rich'], by: +1 } }, other: { label: 'Something else' } } },
  colour: { label: 'Colour', ways: { calmer: { label: 'Calmer colours', step: { setting: '/taste/colour/saturation', values: ['muted', 'moderate', 'vivid'], by: -1 } }, stronger: { label: 'Stronger colours', step: { setting: '/taste/colour/saturation', values: ['muted', 'moderate', 'vivid'], by: +1 } }, lighter: { label: 'A lighter page', step: { setting: '/taste/colour/scheme', values: ['light', 'mixed', 'dark'], by: -1 } }, darker: { label: 'A darker page', step: { setting: '/taste/colour/scheme', values: ['light', 'mixed', 'dark'], by: +1 } }, other: { label: 'Something else' } } },
  type: { label: 'Type', ways: { quieter: { label: 'Quieter headings', step: { setting: '/taste/type/heading_weight', range: [300, 900], by: -200 } }, bolder: { label: 'Bolder headings', step: { setting: '/taste/type/heading_weight', range: [300, 900], by: +200 } }, larger: { label: 'Larger text', step: { setting: '/taste/type/scale_ratio', values: [1.125, 1.2, 1.25, 1.333, 1.5], by: +1 } }, smaller: { label: 'Smaller text', step: { setting: '/taste/type/scale_ratio', values: [1.125, 1.2, 1.25, 1.333, 1.5], by: -1 } }, other: { label: 'Something else' } } },
  space: { label: 'Space', ways: { more_room: { label: 'More room', step: { setting: '/taste/density', values: ['dense', 'balanced', 'airy'], by: +1 } }, tighter: { label: 'Tighter', step: { setting: '/taste/density', values: ['dense', 'balanced', 'airy'], by: -1 } }, other: { label: 'Something else' } } },
  shape: { label: 'Shape', ways: { rounder: { label: 'Rounder corners', step: { setting: '/taste/shape/radius', values: ['none', 'small', 'medium', 'pill'], by: +1 } }, squarer: { label: 'Squarer corners', step: { setting: '/taste/shape/radius', values: ['none', 'small', 'medium', 'pill'], by: -1 } }, other: { label: 'Something else' } } },
  other: { label: 'Something else', ways: { other: { label: 'Something else' } } },
};

// The sets that can be taken from another version whole. Structure (first screen, lists,
// order of sections, density, pictures) is not among them: it stays with the version.
export const SETS = {
  colour: { label: 'Colours', settings: ['/taste/colour/scheme', '/taste/colour/palette', '/taste/colour/saturation', '/taste/colour/contrast'] },
  type: { label: 'Type', settings: ['/taste/type/heading_class', '/taste/type/body_class', '/taste/type/scale_ratio', '/taste/type/heading_weight', '/taste/type/heading_case'] },
  shape: { label: 'Shapes', settings: ['/taste/shape/radius', '/taste/shape/border', '/taste/shape/shadow'] },
  voice: { label: 'Voice', settings: ['/taste/tone/formality', '/taste/tone/technicality', '/taste/tone/assertiveness', '/taste/tone/warmth', '/taste/tone/person'] },
};

// The parts of a page that can be marked, in plain words. A built page names each of its
// sections (data-section); the header and the footer are the site's own.
export const PART_LABELS = {
  header: 'Header and menu', footer: 'Footer',
  hero: 'First screen', proof_bar: 'Proof bar', problem: 'The problem', offers: 'What we offer', method: 'How it works',
  results: 'Results', case_studies: 'Case studies', insights: 'Articles', about: 'About us', team: 'The team', faq: 'Questions',
  pricing: 'Prices', lead_magnet: 'Free download', cta_band: 'Closing call', contact_form: 'Contact form', newsletter: 'Newsletter',
  buying: 'Working with us',
  body: 'Main text', posts: 'List of articles', figures: 'Figures', cases: 'Case studies', more: 'More to read',
};
export const partLabel = (part) => PART_LABELS[part] ?? String(part).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

// Sizes. A comment is a person's words, and outside text: it is bounded, cleaned and never
// read as markup by anything here.
export const LIMITS = {
  comment: 600,
  line: 200,
  marksPerPerson: 600,
  actsPerRound: 6000,
  body: 8 * 1024,
};

// Every control character but the line feed (carriage returns become line feeds), and the
// characters that turn the direction of text around.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
// What shows as nothing, or turns text around, so that a reader cannot see what was written:
// format characters (zero-width, joiners, turning marks, the soft hyphen, tags), the fillers
// and selectors that take no room, the braille blank, and characters of private use or none.
// A comment that holds one is refused, not mended: the person is told, and types it again.
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\p{Co}\p{Cn}\p{Cs}\u2028\u2029]/u;
// Blanks of every width become one plain space; runs of blank lines become one.
const BLANKS = /[\p{Zs}\t]+/gu;

// A person's text: { ok, value } or { ok: false, reason }.
export function personText(v, max, { lines = true } = {}) {
  if (v == null || v === '') return { ok: true, value: '' };
  if (typeof v !== 'string') return { ok: false, reason: 'is not text' };
  if (v.length > max * 4) return { ok: false, reason: `is longer than ${max} letters` };
  if (UNSEEN.test(v)) return { ok: false, reason: 'holds a character that shows as nothing or turns the text around: type it again without pasting' };
  let s = v.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(BLANKS, ' ');
  s = lines ? s.replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s*\n\s*/g, ' ');
  s = s.trim();
  if ([...s].length > max) return { ok: false, reason: `is longer than ${max} letters` };
  return { ok: true, value: s };
}

// A name the store and the build use: a version, a page's part, a person's id.
export const NAME = /^[A-Za-z0-9_-]{1,64}$/;
// A page of a version, as the round lists it: a path of the site.
export const PAGE = /^\/(?:[a-z0-9._~%-]+\/)*$/;

// One step along a setting. Returns the value one step on, or undefined where there is none
// (already at the end, or a value the step does not know).
export function stepFrom(step, value) {
  if (step.range) {
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    const to = Math.min(step.range[1], Math.max(step.range[0], n + step.by));
    return to === n ? undefined : to;
  }
  // A number that is not one of the values steps from the nearest of them.
  let i = step.values.findIndex((x) => x === value);
  if (i < 0 && typeof value === 'number') {
    let best = Infinity;
    step.values.forEach((x, j) => { const d = Math.abs(x - value); if (d < best) { best = d; i = j; } });
  }
  if (i < 0) return undefined;
  const j = i + step.by;
  return j < 0 || j >= step.values.length ? undefined : step.values[j];
}

// The words a change line is shown with, for a setting's value.
export function sayValue(setting, value) {
  if (value == null) return 'none';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return setting.endsWith('/palette') ? 'its own colours' : 'its own value';
  return String(value).replace(/_/g, ' ');
}
export const settingLabel = (setting) => ({
  '/taste/density': 'space between things', '/taste/colour/saturation': 'strength of colour', '/taste/colour/scheme': 'page colour',
  '/taste/colour/palette': 'colours', '/taste/colour/contrast': 'contrast', '/taste/imagery/amount': 'number of pictures',
  '/taste/type/heading_weight': 'weight of headings', '/taste/type/scale_ratio': 'size of text', '/taste/type/heading_class': 'heading typeface',
  '/taste/type/body_class': 'text typeface', '/taste/type/heading_case': 'capitals in headings', '/taste/shape/radius': 'corners',
  '/taste/shape/border': 'lines', '/taste/shape/shadow': 'shadows', '/taste/tone/formality': 'formality', '/taste/tone/technicality': 'trade terms',
  '/taste/tone/assertiveness': 'how boldly it claims', '/taste/tone/warmth': 'warmth', '/taste/tone/person': 'who speaks',
  '/section_order': 'order of the home page',
}[setting] ?? setting);
