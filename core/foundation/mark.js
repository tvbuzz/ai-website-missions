// The mark a site wears when its client gave no logo: the company's initials, drawn in one
// even line with round ends, on a rounded square in the site's button colours. It is drawn here,
// as an SVG and as PNGs, with no browser and no font: every letter is a few strokes and arcs of
// this file's own alphabet, so it looks the same on every machine and never borrows a typeface
// that the site has no licence to ship. The same alphabet sets the name, in capitals, on the
// site's default social card.
import zlib from 'node:zlib';

// ---- the alphabet ------------------------------------------------------------------------------
// Capitals ten units high, y downwards. A stroke is a list of steps: ['M', x, y], ['L', x, y], or
// ['A', cx, cy, rx, ry, from, to], an arc of an ellipse between two angles in degrees (0 is to the
// right, 90 straight down), drawn from the pen's place, which is its start.
const M = (x, y) => ['M', x, y];
const L = (x, y) => ['L', x, y];
const A = (cx, cy, rx, ry, a0, a1) => ['A', cx, cy, rx, ry, a0, a1];
const O = (cx, cy, rx, ry) => [A(cx, cy, rx, ry, 0, 360)];
const line = (...pts) => pts.reduce((s, p, i) => [...s, i ? L(...p) : M(...p)], []);

const GLYPHS = {
  A: [line([0, 10], [3.7, 0], [7.4, 10]), line([1.3, 6.5], [6.1, 6.5])],
  B: [[M(0, 10), L(0, 0), L(3.2, 0), A(3.2, 2.5, 2.6, 2.5, -90, 90), L(0, 5)], [M(0, 5), L(3.6, 5), A(3.6, 7.5, 2.9, 2.5, -90, 90), L(0, 10)]],
  C: [[A(5, 5, 4.8, 5, -45, -315)]],
  D: [[M(0, 0), L(2.4, 0), A(2.4, 5, 4.6, 5, -90, 90), L(0, 10), L(0, 0)]],
  E: [line([5.8, 0], [0, 0], [0, 10], [5.8, 10]), line([0, 5], [5, 5])],
  F: [line([5.8, 0], [0, 0], [0, 10]), line([0, 5], [5, 5])],
  G: [[A(5, 5, 4.8, 5, -40, -360), L(5.6, 5)]],
  H: [line([0, 0], [0, 10]), line([7, 0], [7, 10]), line([0, 5], [7, 5])],
  I: [line([0, 0], [0, 10])],
  J: [[M(5, 0), L(5, 7), A(2.6, 7, 2.4, 3, 0, 180)]],
  K: [line([0, 0], [0, 10]), line([6.4, 0], [0, 6.3]), line([2.3, 4.04], [6.6, 10])],
  L: [line([0, 0], [0, 10], [5.6, 10])],
  M: [line([0, 10], [0, 0], [4.6, 7.6], [9.2, 0], [9.2, 10])],
  N: [line([0, 10], [0, 0], [7.2, 10], [7.2, 0])],
  O: [O(5, 5, 5, 5)],
  P: [[M(0, 10), L(0, 0), L(3.3, 0), A(3.3, 2.8, 3.1, 2.8, -90, 90), L(0, 5.6)]],
  Q: [O(5, 5, 5, 5), line([6.3, 6.3], [10, 10])],
  R: [[M(0, 10), L(0, 0), L(3.3, 0), A(3.3, 2.8, 3.1, 2.8, -90, 90), L(0, 5.6)], line([3.4, 5.6], [6.6, 10])],
  S: [[M(3.3 + 3.1 * Math.cos(-15 * Math.PI / 180), 2.5 + 2.5 * Math.sin(-15 * Math.PI / 180)), A(3.3, 2.5, 3.1, 2.5, -15, -270), A(3.3, 7.5, 3.4, 2.5, -90, 165)]],
  T: [line([0, 0], [7.2, 0]), line([3.6, 0], [3.6, 10])],
  U: [[M(0, 0), L(0, 6.3), A(3.5, 6.3, 3.5, 3.7, 180, 0), L(7, 0)]],
  V: [line([0, 0], [3.7, 10], [7.4, 0])],
  W: [line([0, 0], [2.6, 10], [5.2, 1.6], [7.8, 10], [10.4, 0])],
  X: [line([0, 0], [7, 10]), line([7, 0], [0, 10])],
  Y: [line([0, 0], [3.6, 5.2], [7.2, 0]), line([3.6, 5.2], [3.6, 10])],
  Z: [line([0.2, 0], [7, 0], [0, 10], [7, 10])],
  0: [O(3.6, 5, 3.6, 5)],
  1: [line([0.4, 2.2], [3, 0], [3, 10])],
  2: [[A(3.2, 3.1, 3.1, 3.1, -165, 25), L(0, 10), L(6.6, 10)]],
  3: [[M(0.6, 0), L(6, 0), L(2.88, 4.11), A(3.1, 7.05, 3.2, 2.95, -94, 150)]],
  4: [line([5, 10], [5, 0], [0, 6.8], [7, 6.8])],
  5: [[M(6, 0), L(1.5, 0), L(1.24, 4.7), A(3.3, 7, 3.2, 3, -130, 150)]],
  6: [O(3.3, 6.7, 3.3, 3.3), line([5.2, 0], [0.44, 5.05])],
  7: [line([0, 0], [6.6, 0], [2, 10])],
  8: [O(3.2, 2.45, 2.6, 2.45), O(3.2, 7.3, 3.1, 2.7)],
  9: [O(3.3, 3.3, 3.3, 3.3), line([6.16, 4.95], [1.4, 10])],
  '-': [line([0, 5.6], [3.6, 5.6])],
  '.': [line([0, 10], [0, 10])],
  ',': [line([0.4, 10], [-0.4, 11.6])],
  "'": [line([0, 0], [0, 2.6])],
  '/': [line([0, 10], [4.6, 0])],
};
const SPACE = 3.6;  // the width of a space, between the strokes' middles
const rad = (d) => (d * Math.PI) / 180;

// The arc's start, for a stroke that begins with one.
const arcPoint = ([, cx, cy, rx, ry], a) => [cx + rx * Math.cos(rad(a)), cy + ry * Math.sin(rad(a))];

// A stroke as a list of points, its arcs cut in short pieces: for the picture and for its size.
function points(stroke) {
  const out = [];
  for (const s of stroke) {
    if (s[0] === 'M' || s[0] === 'L') { out.push([s[1], s[2]]); continue; }
    const [, , , rx, ry, a0, a1] = s;
    const n = Math.max(8, Math.ceil((Math.abs(a1 - a0) / 360) * 96 * Math.max(rx, ry) / 5));
    if (!out.length) out.push(arcPoint(s, a0));
    for (let i = 1; i <= n; i++) out.push(arcPoint(s, a0 + ((a1 - a0) * i) / n));
  }
  return out;
}

// What can be drawn: capitals, figures, and a few marks. Anything else (an accent, a symbol,
// another script) is not drawn in place of the real thing.
export const drawable = (text) => [...String(text)].every((ch) => ch === ' ' || GLYPHS[ch.toUpperCase()]);

// Lays a line of text out in units: each glyph's strokes moved to its place, and the width.
function setLine(text, { tracking = 2.4 } = {}) {
  const strokes = [];
  let x = 0;
  let first = true;
  for (const ch of String(text).toUpperCase()) {
    if (ch === ' ') { x += SPACE; continue; }
    const g = GLYPHS[ch];
    if (!g) continue;
    const xs = g.flatMap((s) => points(s).map((p) => p[0]));
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    if (!first) x += tracking;
    first = false;
    const dx = x - min;
    strokes.push(...g.map((s) => s.map((st) => (st[0] === 'A' ? ['A', st[1] + dx, st[2], st[3], st[4], st[5], st[6]] : [st[0], st[1] + dx, st[2]]))));
    x += max - min;
  }
  return { strokes, width: x };
}

// ---- the initials ------------------------------------------------------------------------------
const NOT_A_WORD = new Set(['the', 'and', 'of', 'for', 'a', 'an', 'ltd', 'limited', 'llc', 'llp', 'inc', 'co', 'plc', 'gmbh', 'sa', 'bv']);

// One or two capitals from the name: the first letters of its first two words, leaving out
// "The", "and", "Ltd" and the like; one word gives one letter. A name with no letter this
// alphabet draws gives none, and the mark is a ring.
export function initials(name) {
  const words = String(name || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const kept = words.filter((w) => !NOT_A_WORD.has(w.toLowerCase()));
  const pick = (kept.length ? kept : words).slice(0, 2).map((w) => w[0].toUpperCase());
  const drawn = pick.filter((c) => GLYPHS[c] && /[A-Z0-9]/.test(c));
  return drawn.length === pick.length ? drawn.join('') : '';
}

// ---- the mark as an SVG ------------------------------------------------------------------------
const n2 = (v) => String(Math.round(v * 100) / 100);
function pathOf(stroke, k, ox, oy) {
  const X = (x) => n2(ox + x * k);
  const Y = (y) => n2(oy + y * k);
  let d = '';
  for (const s of stroke) {
    if (s[0] === 'M') d += `M${X(s[1])} ${Y(s[2])}`;
    else if (s[0] === 'L') d += `L${X(s[1])} ${Y(s[2])}`;
    else {
      const [, cx, cy, rx, ry, a0, a1] = s;
      if (!d) { const [x, y] = arcPoint(s, a0); d += `M${X(x)} ${Y(y)}`; }
      // An arc of more than half a turn is drawn in pieces, each less than half.
      const parts = Math.ceil(Math.abs(a1 - a0) / 170);
      for (let i = 1; i <= parts; i++) {
        const [x, y] = arcPoint(s, a0 + ((a1 - a0) * i) / parts);
        d += `A${n2(rx * k)} ${n2(ry * k)} 0 0 ${a1 > a0 ? 1 : 0} ${X(x)} ${Y(y)}`;
      }
    }
  }
  return d;
}

// The initials' place on the 64-unit square: a cap height of 26 for one letter, 22 for two,
// smaller if two wide letters would not fit 40 across; the weight is a sixth of the cap height.
function layout(letters) {
  const set = setLine(letters, { tracking: 2.6 });
  let cap = letters.length > 1 ? 22 : 26;
  const k0 = cap / 10;
  if (set.width * k0 > 40) cap = (40 / set.width) * 10;
  const k = cap / 10;
  return { set, k, weight: cap / 6, ox: 32 - (set.width * k) / 2, oy: 32 - cap / 2 };
}

const hex = (c) => (/^#[0-9a-fA-F]{6}$/.test(String(c)) ? String(c).toUpperCase() : null);

// The mark: { tile, ink } are the square's colour and the letters'. Returns the SVG's text.
export function markSvg(name, { tile, ink }) {
  const t = hex(tile);
  const i = hex(ink);
  if (!t || !i) throw new Error('The mark needs two colours, each as # and six hex digits');
  const letters = initials(name);
  const label = String(name || '').replace(/[<>&"]/g, '');
  let body;
  if (letters) {
    const { set, k, weight, ox, oy } = layout(letters);
    body = `<path d="${set.strokes.map((s) => pathOf(s, k, ox, oy)).join('')}" fill="none" stroke="${i}" stroke-width="${n2(weight)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  } else {
    body = `<circle cx="32" cy="32" r="12" fill="none" stroke="${i}" stroke-width="4.6"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="${label}"><rect width="64" height="64" rx="15" fill="${t}"/>${body}</svg>\n`;
}

// ---- pictures without a browser ----------------------------------------------------------------
// A canvas of RGBA pixels with three things to draw: a rounded square, and strokes of an even
// width with round ends. The edges are smoothed by each pixel's distance to the shape.
const rgb = (c) => [1, 3, 5].map((i) => parseInt(hex(c).slice(i, i + 2), 16));

function canvas(w, h, background) {
  const px = new Uint8ClampedArray(w * h * 4);
  if (background) { const [r, g, b] = rgb(background); for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4); }
  // Lays a colour over one pixel, by how much of the pixel the shape covers.
  const over = (i, [r, g, b], a) => {
    if (a <= 0) return;
    const o = i * 4;
    const ba = px[o + 3] / 255;
    const oa = a + ba * (1 - a);
    px[o] = (r * a + px[o] * ba * (1 - a)) / oa;
    px[o + 1] = (g * a + px[o + 1] * ba * (1 - a)) / oa;
    px[o + 2] = (b * a + px[o + 2] * ba * (1 - a)) / oa;
    px[o + 3] = oa * 255;
  };
  return {
    w, h, px,
    roundRect(x0, y0, rw, rh, r, colour) {
      const c = rgb(colour);
      const cx = x0 + rw / 2; const cy = y0 + rh / 2;
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, Math.ceil(y0 + rh)); y++) {
        for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, Math.ceil(x0 + rw)); x++) {
          const qx = Math.abs(x + 0.5 - cx) - (rw / 2 - r);
          const qy = Math.abs(y + 0.5 - cy) - (rh / 2 - r);
          const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
          over(y * w + x, c, Math.min(1, Math.max(0, 0.5 - d)));
        }
      }
    },
    // Strokes, each a list of points in pixels, all of one width. Each pixel keeps its nearest
    // distance to any segment, so where strokes cross, nothing is laid on twice.
    strokes(lines, width, colour) {
      const c = rgb(colour);
      const half = width / 2;
      const dist = new Float32Array(w * h).fill(Infinity);
      for (const pts of lines) {
        for (let s = 0; s < pts.length; s++) {
          const [ax, ay] = pts[Math.max(0, s - 1)];
          const [bx, by] = pts[s];
          const minX = Math.max(0, Math.floor(Math.min(ax, bx) - half - 1));
          const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + half + 1));
          const minY = Math.max(0, Math.floor(Math.min(ay, by) - half - 1));
          const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by) + half + 1));
          const dx = bx - ax; const dy = by - ay;
          const len2 = dx * dx + dy * dy;
          for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
              const px0 = x + 0.5 - ax; const py0 = y + 0.5 - ay;
              const t = len2 ? Math.min(1, Math.max(0, (px0 * dx + py0 * dy) / len2)) : 0;
              const d = Math.hypot(px0 - t * dx, py0 - t * dy);
              const i = y * w + x;
              if (d < dist[i]) dist[i] = d;
            }
          }
        }
      }
      for (let i = 0; i < w * h; i++) if (dist[i] < half + 1) over(i, c, Math.min(1, Math.max(0, half + 0.5 - dist[i])));
    },
  };
}

// The PNG file of a canvas: eight-bit RGBA, no interlace, every row unfiltered.
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}
function png({ w, h, px }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// The mark as a PNG, size pixels square. A touch icon (opaque: phones fill a clear corner with
// black) is the square without its rounded corners.
export function markPng(name, { tile, ink }, size, { opaque = false } = {}) {
  const c = canvas(size, size, opaque ? tile : null);
  const s = size / 64;
  if (!opaque) c.roundRect(0, 0, size, size, 15 * s, tile);
  const letters = initials(name);
  if (letters) {
    const { set, k, weight, ox, oy } = layout(letters);
    c.strokes(set.strokes.map((st) => points(st).map(([x, y]) => [(ox + x * k) * s, (oy + y * k) * s])), weight * s, ink);
  } else {
    const ring = Array.from({ length: 97 }, (_, i) => [(32 + 12 * Math.cos((i / 96) * 2 * Math.PI)) * s, (32 + 12 * Math.sin((i / 96) * 2 * Math.PI)) * s]);
    c.strokes([ring], 4.6 * s, ink);
  }
  return png(c);
}

// The site's default social card, 1200 by 630: the mark, the name in this alphabet's capitals,
// and a short bar in the main colour, on the site's dark band. A name the alphabet cannot draw
// whole (an accent, an ampersand) is left off, never drawn half: the card then shows the mark
// alone, larger.
export function socialCardPng(name, { background, ink, tile, tileInk, bar }) {
  const W = 1200; const H = 630;
  const c = canvas(W, H, background);
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  const showName = words.length && drawable(name);
  const markAt = (x, y, size) => {
    c.roundRect(x, y, size, size, (15 * size) / 64, tile);
    const letters = initials(name);
    const s = size / 64;
    if (letters) {
      const { set, k, weight, ox, oy } = layout(letters);
      c.strokes(set.strokes.map((st) => points(st).map(([px, py]) => [x + (ox + px * k) * s, y + (oy + py * k) * s])), weight * s, tileInk);
    } else {
      c.strokes([Array.from({ length: 97 }, (_, i) => [x + (32 + 12 * Math.cos((i / 96) * 2 * Math.PI)) * s, y + (32 + 12 * Math.sin((i / 96) * 2 * Math.PI)) * s])], 4.6 * s, tileInk);
    }
  };
  // The name on up to three lines of at most 1040 pixels, as large as fits, 32 to 64 high.
  let lines = null;
  if (showName) {
    for (let cap = 64; cap >= 32 && !lines; cap -= 4) {
      const k = cap / 10;
      const fits = (t) => setLine(t, { tracking: 3 }).width * k <= 1040;
      const out = [];
      let cur = '';
      for (const w of words) {
        const trial = cur ? `${cur} ${w}` : w;
        if (fits(trial)) cur = trial;
        else { if (cur) out.push(cur); cur = w; }
      }
      if (cur) out.push(cur);
      // Between the mark (to 184) and the bar (from 542), with room on either side.
      if (out.length <= 3 && out.every(fits) && (out.length - 1) * cap * 1.7 + cap <= 260) lines = { out, k, cap };
    }
  }
  if (!lines) {
    markAt(W / 2 - 120, 150, 240);
  } else {
    markAt(80, 72, 112);
    const lead = lines.cap * 1.7;
    const top = 500 - ((lines.out.length - 1) * lead + lines.cap);
    const strokes = lines.out.flatMap((l, i) => setLine(l, { tracking: 3 }).strokes.map((st) => points(st).map(([x, y]) => [80 + x * lines.k, top + i * lead + y * lines.k])));
    c.strokes(strokes, Math.max(4, lines.cap / 9), ink);
  }
  c.roundRect(80, 542, 160, 8, 0, bar);
  return png(c);
}
