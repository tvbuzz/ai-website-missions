// The theme: what a client approved. It is read from the brief's taste settings
// (and one direction's overrides) and turned into CSS custom properties plus the
// few template choices the building blocks offer. Nothing in core/foundation
// reads a theme, so a foundation update cannot change a client's look.
//
// This is the JavaScript twin of reports/intake/compile_tokens.py and reads the
// same table, core/schema/taste-tokens.json.
import { completePalette, bandPalette, contrast, luminance } from './colour.js';
import { structureOf, arrange, ARRANGED } from './structure.js';
import { BuildError } from '../foundation/util.js';
import { versionOf, defaultVersion } from './versions.js';
import { directionsBuilt } from './samples.js';

// Six digits, as the brief's format asks: the contrast sum reads six.
const HEX = /^#[0-9a-f]{6}$/i;
// What a design token's value may hold. Nothing that could close the style block or start a new rule.
const TOKEN_VALUE = /^[\w\s#.,%()'"/+*-]*$/;

export function tasteLeaves(taste, base = '/taste', out = {}) {
  for (const [key, node] of Object.entries(taste)) {
    const p = `${base}/${key}`;
    if (node && typeof node === 'object' && 'value' in node) out[p] = node;
    else if (node && typeof node === 'object') tasteLeaves(node, p, out);
  }
  return out;
}

export function effectiveSettings(brief, direction) {
  const settings = {}, problems = [];
  for (const [p, node] of Object.entries(tasteLeaves(brief.taste))) {
    settings[p] = node.value;
    if (direction && p in direction.settings && node.locked && JSON.stringify(direction.settings[p]) !== JSON.stringify(node.value)) {
      problems.push(`Direction "${direction.id}" overrides the locked setting ${p}`);
    }
  }
  if (direction) Object.assign(settings, direction.settings);
  return { settings, problems };
}

const differs = (p, a, b) => {
  if (p === '/taste/imagery/kind') return a[0] !== b[0];
  if (p === '/taste/tone/assertiveness') return Math.abs(a - b) >= 2;
  return JSON.stringify(a) !== JSON.stringify(b);
};

// Whether the brief's people agreed on so much that no two directions can keep the dials rule
// without changing a locked setting: the hero is locked, or too few of the dials are free. Two
// directions are then held to the token table's rule for an agreed brief (when_agreed) instead.
export function agreedTooMuch(brief, table) {
  const dials = table.primary_dials;
  if (!dials.when_agreed) return false;
  const leaves = tasteLeaves(brief?.taste || {});
  const free = dials.dials.filter((p) => leaves[p] && !leaves[p].locked);
  return dials.must_differ.some((p) => leaves[p]?.locked) || free.length < dials.min_different;
}

// The limits a direction's settings give (the token table's 'limits'), as resolveTheme reads
// them: the structure needs one, how many pictures a page may carry.
function limitsOf(settings, table) {
  const limits = {};
  for (const [p, v] of Object.entries(settings)) {
    if (v === null || typeof v === 'object') continue;
    const hit = table.settings[p]?.values;
    if (hit && Object.hasOwn(hit, String(v))) Object.assign(limits, hit[String(v)].limits || {});
  }
  return limits;
}

// How a direction's pages are put together, by the names of the token table's rule for an
// agreed brief: each arrangement the theme draws from its settings, and the order of the home
// page's sections.
export function arrangementsOf(brief, table, d) {
  const { settings } = effectiveSettings(brief, d);
  const s = structureOf(settings, limitsOf(settings, table));
  return { ...Object.fromEntries(Object.entries(ARRANGED).map(([k, f]) => [k, f(s)])), section_order: d.section_order ?? (brief.content?.home_sections || []).map((x) => x.type) };
}

// Where two directions' pages are put together differently, by those names, and how far apart
// that puts them, as the rule for an agreed brief weighs it: one for each arrangement they differ
// in, and two for the first screen where the two can never show the same one. Where one may fall
// back to the other's (a sentence set to the left shows no drawing when the words name none, and
// is then a sentence alone, as a centred one is), the first screen counts once. A list's
// arrangement counts only where the home page shows that list: a site with no case studies on
// its home page is not put together differently by how it would set them out.
const LISTED = { offers: 'offers', case_studies: 'case_studies', method: 'method', insights: 'insights', proof_bar: 'proof_bar' };
export function structureApart(brief, table, a, b) {
  const rule = table.primary_dials.when_agreed || {};
  const [x, y] = [arrangementsOf(brief, table, a), arrangementsOf(brief, table, b)];
  const shown = (k) => !LISTED[k] || x.section_order.includes(LISTED[k]) || y.section_order.includes(LISTED[k]);
  const on = (rule.arrangements || []).filter((k) => k in x && shown(k) && JSON.stringify(x[k]) !== JSON.stringify(y[k]));
  const never = (k) => [].concat(x[k]).every((v) => ![].concat(y[k]).includes(v));
  return { on, distance: on.length + on.filter((k) => (rule.counts_twice || []).includes(k) && never(k)).length };
}

// Two directions shown together must look like different sites. A direction the round of
// sample first screens set aside is not shown (samples.js). Where the brief's people agreed on
// too much for the dials rule, two directions may share what they agreed, the first screen
// among it, and must be put together differently instead.
//
// A brief's only direction may say it is the only one (only_one), and be shown and approved
// alone: only where the brief's people did agree on too much for the dials rule.
export function directionsDistinct(brief, table) {
  const problems = [];
  const dials = table.primary_dials;
  const agreed = agreedTooMuch(brief, table);
  for (const d of brief.directions || []) {
    if (d.only_one && !agreed) problems.push(`Direction "${d.id}" says it is the only one, and the brief's people left free enough of the main settings for directions that differ on ${dials.min_different} of them: a brief that is not agreed on its look shows two or more`);
  }
  const built = directionsBuilt(brief);
  const ds = built.map((d) => [d.id, effectiveSettings(brief, d).settings]);
  for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
    const diff = dials.dials.filter((p) => differs(p, ds[i][1][p], ds[j][1][p]));
    if (diff.length >= dials.min_different && dials.must_differ.every((p) => diff.includes(p))) continue;
    if (agreed) {
      const apart = structureApart(brief, table, built[i], built[j]);
      if (apart.distance >= dials.when_agreed.min_different) continue;
      problems.push(`Directions "${ds[i][0]}" and "${ds[j][0]}" are too alike: the brief's people agreed on too much for them to differ on ${dials.min_different} of the ${dials.dials.length} main settings, and ${apart.on.length ? `they are put together differently only in ${apart.on.join(', ')}` : 'they are put together alike'} (${apart.distance} of the ${dials.when_agreed.min_different} needed, a wholly different first screen counting twice)`);
      continue;
    }
    problems.push(`Directions "${ds[i][0]}" and "${ds[j][0]}" are too alike: they differ only on ${diff.join(', ') || 'nothing'}`);
  }
  return problems;
}

// The direction to build, with the changes of the approval's rounds that worked on it: the one
// asked for, by a direction's id ("d1") or a version's ("d1-r2"); else the approved version;
// else the newest version of the chosen direction; else none (versions.js).
export function pickDirection(brief, wanted) {
  const name = wanted ?? defaultVersion(brief);
  if (name == null) return null;
  return versionOf(brief, name).direction;
}

export function resolveTheme(brief, table, directionId) {
  const direction = pickDirection(brief, directionId);
  const { settings, problems } = effectiveSettings(brief, direction);
  const vars = { ...table.always.css };
  const templates = {}, limits = {}, copy = {};

  for (const [p, v] of Object.entries(settings)) {
    const entry = table.settings[p];
    if (!entry) { problems.push(`The token table has no entry for ${p}`); continue; }
    if (p === '/taste/colour/palette' || p === '/taste/type/scale_ratio' || p === '/taste/type/heading_weight') continue;
    if (!entry.values || p === '/taste/colour/brand_colours') continue; // rule-only settings: brand colours, imagery kind, imagery avoid
    // One value from a list. A list or a group here would become a class name and a template choice.
    if (v === null || typeof v === 'object') { problems.push(`${p} must be one of ${Object.keys(entry.values).join(', ')}, and is ${Array.isArray(v) ? 'a list' : 'a group of fields'}: ${JSON.stringify(v).slice(0, 80)}`); continue; }
    const hit = Object.hasOwn(entry.values, String(v)) ? entry.values[String(v)] : null;
    if (!hit) { problems.push(`${p} has the value ${JSON.stringify(v)}, which the token table does not know`); continue; }
    Object.assign(vars, hit.css || {});
    if (hit.template) templates[p.split('/').pop()] = hit.template;
    Object.assign(limits, hit.limits || {});
    Object.assign(copy, hit.copy || {});
  }

  // Values that go into the stylesheet as they are must be what they claim to be.
  const unsafe = [];
  const ratio = Number(settings['/taste/type/scale_ratio']);
  if (!(ratio >= 1.05 && ratio <= 1.7)) unsafe.push(`/taste/type/scale_ratio must be a number from 1.05 to 1.7, not ${JSON.stringify(settings['/taste/type/scale_ratio'])}`);
  const weight = settings['/taste/type/heading_weight'] ?? 600;
  if (!(Number.isInteger(weight) && weight >= 100 && weight <= 900)) unsafe.push(`/taste/type/heading_weight must be a whole number from 100 to 900, not ${JSON.stringify(weight)}`);
  const given = settings['/taste/colour/palette'] || {};
  const brand = settings['/taste/colour/brand_colours'];
  const colours = [...Object.entries(given).map(([k, v]) => [`palette colour "${k}"`, v]), ...(brand?.colours || []).map((v, i) => [`brand colour ${i + 1}`, v])];
  for (const [what, v] of colours) if (!HEX.test(String(v))) unsafe.push(`The ${what} must be a hex colour such as #1F6B4F, not ${JSON.stringify(v)}`);
  if (unsafe.length) throw new BuildError(unsafe);
  vars['--ratio'] = String(ratio);
  for (let n = -1; n <= 6; n++) vars[`--step-${n}`] = `${(ratio ** n).toFixed(3)}rem`;
  const heroStep = Number(vars['--hero-step'] ?? 4);
  delete vars['--hero-step'];
  vars['--step-hero'] = `${(ratio ** heroStep).toFixed(3)}rem`;
  vars['--head-weight'] = String(weight);
  vars['--head-case'] ??= 'none';
  vars['--head-tracking'] ??= '-0.01em';
  vars['--img-filter'] ??= 'none';

  const scheme = settings['/taste/colour/scheme'];
  // With no colours given, the default takes its hue from the tone settings, so that directions with no palette are not all one blue.
  // A vivid default lies between the token table's own moderate and vivid limits; a muted or
  // moderate one is no stronger than its own limit.
  const strength = table.settings['/taste/colour/saturation']?.values || {};
  const chroma = { muted: strength.muted?.limits?.primary_chroma_max, floor: strength.moderate?.limits?.primary_chroma_max, cap: strength.vivid?.limits?.primary_chroma_max };
  const palette = completePalette(settings['/taste/colour/palette'], scheme, settings['/taste/colour/brand_colours'], { warmth: settings['/taste/tone/warmth'], formality: settings['/taste/tone/formality'], saturation: settings['/taste/colour/saturation'], chroma });
  const roles = table.settings['/taste/colour/palette'].roles;
  for (const [role, name] of Object.entries(roles)) vars[name] = palette[role];
  // The button's own shade, only where it is not the main colour (colour.js): a site whose
  // main colour carries its words is built exactly as before.
  const shades = [];
  if (palette.button !== palette.primary) {
    vars['--btn-bg'] = palette.button;
    vars['--btn-ink'] = palette.on_button;
    shades.push({ what: 'button', colour: palette.primary, shade: palette.button, words: palette.on_button, why: `Neither white nor near-black words reach 4.5 to 1 on ${palette.primary}; buttons take the nearest shade on which they do. Everywhere else the colour is ${palette.primary}, as given.` });
  }

  // Colours the core derives so that text is readable wherever it lands.
  const floor = limits.body_contrast_min ?? 4.5;
  vars['--link'] = contrast(palette.primary, palette.background) >= 4.5 ? palette.primary : palette.ink;
  const band = scheme === 'mixed' ? bandPalette(palette) : null;
  if (band) for (const [k, v] of Object.entries(band)) vars[`--band-${k.replace('_', '-')}`] = v;

  const bgLight = luminance(palette.background) > luminance(palette.ink);
  if (scheme === 'dark' && bgLight) problems.push('The scheme is dark but the palette background is lighter than its ink');
  if (scheme !== 'dark' && !bgLight) problems.push(`The scheme is ${scheme} but the palette background is darker than its ink`);
  const pairs = [
    ['ink on background', palette.ink, palette.background, floor],
    ['ink on surface', palette.ink, palette.surface, floor],
    ['muted on background', palette.muted, palette.background, 4.5],
    palette.button === palette.primary ? ['button text on primary', palette.on_primary, palette.primary, 4.5] : ['button text on its shade of primary', palette.on_button, palette.button, 4.5],
  ];
  if (band) pairs.push(['band ink on band background', band.ink, band.background, floor], ['band button', band.btn_ink, band.btn_bg, 4.5]);
  const contrasts = pairs.map(([label, fg, bg, want]) => {
    const got = contrast(fg, bg);
    if (got < want) problems.push(`Contrast of ${label} is ${got.toFixed(1)} to 1; it must reach ${want}`);
    return { label, ratio: Number(got.toFixed(2)), needs: want };
  });

  // What the same settings mean for structure: the first screen, the lists, the inside pages.
  // A version a review round changed may have its own first screen or lists (versions.js).
  const arrangement = direction?.arrangement || {};
  const structure = arrange(structureOf(settings, limits), arrangement, settings, limits);
  Object.assign(vars, structure.vars);
  if (arrangement.lists) templates.grid = table.settings['/taste/layout/grid']?.values?.[arrangement.lists]?.template ?? templates.grid;

  const order = direction?.section_order ?? brief.content.home_sections.map((s) => s.type);
  return {
    direction: direction ? { id: direction.id, name: direction.name, ...(direction.version ? { version: direction.version } : {}) } : null,
    ...(Object.keys(arrangement).length ? { arrangement } : {}),
    settings, vars, palette, scheme, band: Boolean(band),
    templates: { hero: templates.hero, grid: templates.grid, header: templates.nav },
    structure,
    limits, copy, contrasts, shades, problems,
    sectionOrder: order,
    motion: settings['/taste/motion'],
    density: settings['/taste/density'],
  };
}

export function themeCss(theme) {
  const bad = Object.entries(theme.vars).filter(([k, v]) => !/^--[a-z0-9-]+$/.test(k) || !TOKEN_VALUE.test(String(v)));
  if (bad.length) throw new BuildError(bad.map(([k, v]) => `The design token ${k} has a value a stylesheet must not hold: ${JSON.stringify(v)}`));
  const lines = Object.keys(theme.vars).sort().map((k) => `${k}:${theme.vars[k]}`);
  return `:root{${lines.join(';')}}`;
}
