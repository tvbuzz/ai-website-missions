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

// OKLCH, the colour model in which the token table states how strong a colour may be
// (/taste/colour/saturation: primary_chroma_max). L is lightness from 0 to 1, C is chroma
// (how strong: 0 is grey), h is the hue in degrees.
const toLinear = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const fromLinear = (v) => { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); };
export function oklch(hex) {
  const [R, G, B] = rgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}
// Linear sRGB of an OKLCH colour; a channel outside 0 to 1 means no screen colour has it.
function linearOf(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const onScreen = (L, C, h) => linearOf(L, C, h).every((v) => v >= -1e-7 && v <= 1 + 1e-7);
export const fromOklch = (L, C, h) => toHex(linearOf(L, C, h).map(fromLinear));
// The strongest chroma a screen can show at this lightness and hue.
function chromaRoom(L, h) {
  let lo = 0, hi = 0.4;
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (onScreen(L, mid, h)) lo = mid; else hi = mid; }
  return lo;
}

// The limits a strength of colour sets, when the caller does not pass the token table's own.
const STRENGTH = { muted_max: 0.09, moderate_max: 0.15, vivid_max: 0.3 };

// A muted or moderate main colour no stronger than its strength's limit. Mixing toward grey
// and the ink does not always bring a colour down far enough: a cool blue drawn for muted
// colour could be as strong as a moderate one, and the blue and red drawn for moderate colour
// as strong as a vivid one. A colour within its limit is returned as it is. One above it is
// rebuilt in OKLCH at the same hue, 0.01 under the limit (clearly within it, as the vivid
// default is clearly above the moderate limit, and so rounding to a hex colour cannot take it
// over), at the lightness nearest its own on which a link reads on the background and white
// or near-black words read on a button. `max` is the limit.
function quietPrimary(colour, max, background) {
  const { L: near, C, h } = oklch(colour);
  if (C <= max) return colour;
  const reads = (c) => contrast(c, background) >= 4.5 && Math.max(contrast('#ffffff', c), contrast('#111111', c)) >= 4.5;
  let best = null;
  for (let L = 0.2; L <= 0.95; L += 0.0025) {
    for (let want = Math.min(max - 0.01, chromaRoom(L, h)); want > 0; want -= 0.002) {
      const c = fromOklch(L, want, h);
      if (oklch(c).C > max) continue;
      if (reads(c)) { const off = Math.abs(oklch(c).L - near); if (!best || off < best.off) best = { c, off }; }
      break;
    }
  }
  return best ? best.c : colour;
}

// A vivid main colour: stronger than the moderate limit, no stronger than the vivid one, and
// still a link on the background and a button with readable words. Mixing toward the ink, as
// the quieter strengths do, greys a colour as it deepens it; so here the colour is built in
// OKLCH. At each lightness that reads, it takes the middle of the vivid range, or a little
// short of the strongest a screen can show at that hue (the very edge looks harsh), but never
// less than clearly above the moderate limit, where the screen can show that. Of those, it takes the lightness
// nearest the tone's own colour (deepened for a formal tone, as the quieter strengths are),
// so a vivid site is the same colour as its moderate twin, only stronger. Where no colour of
// the tone's hue can be vivid and still read (a teal on white), the nearest hue that can is
// taken. `reference` is the tone's colour as the quieter strengths would draw it.
function vividPrimary(reference, tone, background) {
  const floor = Number(tone.chroma?.floor ?? STRENGTH.moderate_max);
  const cap = Number(tone.chroma?.cap ?? STRENGTH.vivid_max);
  const want = (floor + cap) / 2;
  const { L: near, h: family } = oklch(reference);
  const reads = (c) => contrast(c, background) >= 4.5 && Math.max(contrast('#ffffff', c), contrast('#111111', c)) >= 4.5;
  const shadesAt = (h, least) => {
    const out = [];
    for (let L = 0.3; L <= 0.92; L += 0.005) {
      const room = chromaRoom(L, h);
      const c = fromOklch(L, Math.min(room, Math.max(least, Math.min(want, room * 0.92))), h);
      const C = oklch(c).C;
      if (C >= least && C <= cap && reads(c)) out.push({ c, off: Math.abs(oklch(c).L - near) });
    }
    return out;
  };
  // Clearly above the moderate limit near the tone's hue; else only just above it, a hue nearby;
  // else clearly above it at the nearest hue anywhere on the wheel.
  for (const [margin, reach] of [[0.03, 60], [0.01, 60], [0.03, 180]]) {
    const least = Math.min(cap, floor + margin);
    for (let d = 0; d <= reach; d += 2) {
      for (const h of d ? [family - d, family + d] : [family]) {
        const shades = shadesAt((h + 360) % 360, least);
        if (shades.length) return shades.sort((x, y) => x.off - y.off)[0].c;
      }
    }
  }
  return null;
}

// A brief that gives no colour at all still says how warm, how formal and how saturated it
// wants to be. The default main colour is taken from that: from blue (cool) to red (warm),
// greyer when the brief asks for muted colour, deeper when it asks for a formal tone, and as
// strong as the vivid limits allow when it asks for vivid colour. Three directions with
// different tone settings and no palette are then not all the same blue.
const HUES = {
  light: { 1: '#1d4ed8', 2: '#0f6b7a', 3: '#1f7a4d', 4: '#9a4a0c', 5: '#a3233b' },
  dark: { 1: '#8ab4ff', 2: '#7fd3e0', 3: '#7bd3a8', 4: '#f0b36a', 5: '#ff9aa8' },
};
export function defaultPrimary(scheme, tone = {}, background, ink) {
  const side = scheme === 'dark' ? 'dark' : 'light';
  background ??= DEFAULTS[side].background;
  ink ??= DEFAULTS[side].ink;
  // The limit of a muted or moderate colour (any strength but vivid is held to moderate's).
  const max = tone.saturation === 'muted'
    ? Number(tone.chroma?.muted ?? STRENGTH.muted_max)
    : Number(tone.chroma?.floor ?? STRENGTH.moderate_max);
  let c = HUES[side][tone.warmth];
  if (!c && tone.saturation !== 'vivid') return quietPrimary(DEFAULTS[side].primary, max, background);
  c ??= DEFAULTS[side].primary;
  if (tone.saturation === 'muted') c = mix(c, '#6b7280', 0.4);
  if (Number(tone.formality) >= 4) c = mix(c, ink, side === 'dark' ? 0.12 : 0.25);
  if (tone.saturation === 'vivid') { const v = vividPrimary(c, tone, background); if (v) return v; }
  // Whatever the mixing did, a link in this colour can be read on the background, and the
  // colour is no stronger than the brief's strength allows.
  return quietPrimary(reach(c, background, 4.5, ink), max, background);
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
