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

// The nearest shade of `colour` on which text can be read at `want`: the colour itself
// when white or near-black text already reaches it; else the colour mixed toward black
// (white text) or toward white (near-black text) by the smallest amount that reaches it,
// in steps of one part in a hundred. The hue stays; only how deep it is moves.
export function readableShade(colour, want = 4.5, light = '#ffffff', dark = '#111111') {
  const on = pickOn(colour, light, dark);
  if (contrast(on, colour) >= want) return { shade: colour, on };
  let deeper = null, lighter = null;
  for (let i = 1; i <= 100 && !(deeper && lighter); i++) {
    const t = i / 100;
    if (!deeper) { const c = mix(colour, '#000000', t); if (contrast(light, c) >= want) deeper = { shade: c, on: light, t }; }
    if (!lighter) { const c = mix(colour, '#ffffff', t); if (contrast(dark, c) >= want) lighter = { shade: c, on: dark, t }; }
  }
  const best = [deeper, lighter].filter(Boolean).sort((a, b) => a.t - b.t)[0];
  return { shade: best.shade, on: best.on };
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
  // A button is the main colour with words on it. Where neither white nor near-black words
  // can be read on the main colour (a mid-tone such as #CC5500), the button alone takes the
  // nearest shade of it on which they can; the main colour itself stays as the brief gave it,
  // which "keep exactly" asks for, everywhere no words sit on it. A palette that names its own
  // on_primary keeps the button in the main colour, and the build's contrast check judges it.
  if (p.on_primary == null) {
    const { shade, on } = readableShade(p.primary);
    p.on_primary = on;
    if (shade !== p.primary) p.button = shade;
  }
  p.button ??= p.primary;
  p.on_button ??= p.on_primary;
  p.accent ??= p.primary;
  return p;
}

// The dark "band" used for a hero and closing call when the scheme is mixed:
// the same palette, turned over.
export function bandPalette(p) {
  const bg = luminance(p.ink) < luminance(p.background) ? p.ink : p.background;
  const ink = bg === p.ink ? p.background : p.ink;
  const btn = p.button ?? p.primary;
  const btnOk = contrast(btn, bg) >= 3;
  return {
    background: bg,
    ink,
    surface: mix(bg, ink, 0.07),
    line: mix(bg, ink, 0.2),
    muted: reach(mix(ink, bg, 0.3), bg, 4.5, ink),
    link: contrast(p.accent, bg) >= 4.5 ? p.accent : ink,
    btn_bg: btnOk ? btn : ink,
    btn_ink: btnOk ? (p.on_button ?? p.on_primary) : bg,
  };
}
