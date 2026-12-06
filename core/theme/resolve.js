// The theme: what a client approved. It is read from the brief's taste settings
// (and one direction's overrides) and turned into CSS custom properties plus the
// few template choices the building blocks offer. Nothing in core/foundation
// reads a theme, so a foundation update cannot change a client's look.
//
// This is the JavaScript twin of reports/intake/compile_tokens.py and reads the
// same table, core/schema/taste-tokens.json.
import { completePalette, bandPalette, contrast, luminance } from './colour.js';
import { structureOf } from './structure.js';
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

// Two directions shown together must look like different sites. A direction the round of
// sample first screens set aside is not shown (samples.js).
export function directionsDistinct(brief, table) {
  const problems = [];
  const dials = table.primary_dials;
  const ds = directionsBuilt(brief).map((d) => [d.id, effectiveSettings(brief, d).settings]);
  for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
    const diff = dials.dials.filter((p) => differs(p, ds[i][1][p], ds[j][1][p]));
    if (diff.length < dials.min_different || dials.must_differ.some((p) => !diff.includes(p))) {
      problems.push(`Directions "${ds[i][0]}" and "${ds[j][0]}" are too alike: they differ only on ${diff.join(', ') || 'nothing'}`);
    }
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
  const palette = completePalette(settings['/taste/colour/palette'], scheme, settings['/taste/colour/brand_colours'], { warmth: settings['/taste/tone/warmth'], formality: settings['/taste/tone/formality'], saturation: settings['/taste/colour/saturation'] });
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
  const structure = structureOf(settings, limits);
  Object.assign(vars, structure.vars);

  const order = direction?.section_order ?? brief.content.home_sections.map((s) => s.type);
  return {
    direction: direction ? { id: direction.id, name: direction.name, ...(direction.version ? { version: direction.version } : {}) } : null,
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
