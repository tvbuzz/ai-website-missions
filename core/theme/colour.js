// Colour arithmetic for the theme: mixing, contrast, and filling the palette roles a brief left out.
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

export const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };

export function luminance(hex) {
  const ch = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = rgb(hex);
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
export const pickOn = (bg, light = '#ffffff', dark = '#111111') => (contrast(light, bg) >= contrast(dark, bg) ? light : dark);

// Move a colour toward `toward` until it reaches the contrast wanted against bg.
export function reach(colour, bg, want, toward) {
  let c = colour;
  for (let i = 0; i < 20 && contrast(c, bg) < want; i++) c = mix(c, toward, 0.12);
  return c;
}

const DEFAULTS = {
  light: { background: '#ffffff', ink: '#16181d', primary: '#1d4ed8' },
  dark: { background: '#0f1115', ink: '#f2f3f5', primary: '#8ab4ff' },
};

// A brief that gives no colour at all still says how warm, how formal and how saturated it
// wants to be. The default main colour is taken from that: from blue (cool) to red (warm),
// greyer when the brief asks for muted colour, deeper when it asks for a formal tone. Three
// directions with different tone settings and no palette are then not all the same blue.
const HUES = {
  light: { 1: '#1d4ed8', 2: '#0f6b7a', 3: '#1f7a4d', 4: '#9a4a0c', 5: '#a3233b' },
  dark: { 1: '#8ab4ff', 2: '#7fd3e0', 3: '#7bd3a8', 4: '#f0b36a', 5: '#ff9aa8' },
};
export function defaultPrimary(scheme, tone = {}, background, ink) {
  const side = scheme === 'dark' ? 'dark' : 'light';
  let c = HUES[side][tone.warmth];
  if (!c) return DEFAULTS[side].primary;
  if (tone.saturation === 'muted') c = mix(c, '#6b7280', 0.4);
  if (Number(tone.formality) >= 4) c = mix(c, ink, side === 'dark' ? 0.12 : 0.25);
  // Whatever the mixing did, a link in this colour can be read on the background.
  return reach(c, background, 4.5, ink);
}

// Every role a stylesheet needs, from whatever the brief gave. Given roles are never changed.
// `tone` (warmth, formality, saturation) is read only when neither the palette nor the
// brand colours give a main colour.
export function completePalette(given, scheme, brand, tone) {
  const base = DEFAULTS[scheme === 'dark' ? 'dark' : 'light'];
  const p = { ...base, ...(given || {}) };
  if (!given?.primary && brand?.colours?.length && ['keep_exact', 'evolve'].includes(brand.policy)) p.primary = brand.colours[0];
  else if (!given?.primary && tone) p.primary = defaultPrimary(scheme, tone, p.background, p.ink);
  p.surface ??= mix(p.background, p.ink, 0.04);
  p.line ??= mix(p.background, p.ink, 0.14);
  p.muted ??= reach(mix(p.ink, p.background, 0.35), p.background, 4.5, p.ink);
  p.on_primary ??= pickOn(p.primary);
  p.accent ??= p.primary;
  return p;
}

// The dark "band" used for a hero and closing call when the scheme is mixed:
// the same palette, turned over.
export function bandPalette(p) {
  const bg = luminance(p.ink) < luminance(p.background) ? p.ink : p.background;
  const ink = bg === p.ink ? p.background : p.ink;
  const btnOk = contrast(p.primary, bg) >= 3;
  return {
    background: bg,
    ink,
    surface: mix(bg, ink, 0.07),
    line: mix(bg, ink, 0.2),
    muted: reach(mix(ink, bg, 0.3), bg, 4.5, ink),
    link: contrast(p.accent, bg) >= 4.5 ? p.accent : ink,
    btn_bg: btnOk ? p.primary : ink,
    btn_ink: btnOk ? p.on_primary : bg,
  };
}
