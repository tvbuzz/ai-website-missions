// A logo is a file a client hands in, so it is a stranger's file. Before it is kept or built
// into a site it must be what it says it is, small enough to keep every page fast, and, if it
// is an SVG, a drawing and nothing more: no script, no handler that runs on a click or a load,
// nothing fetched from anywhere else, no entity tricks. An SVG is not cleaned by deleting what
// looks bad from its text: it is read element by element, against lists of the elements and
// attributes a drawing uses, and written out again from what was read. What would run or reach
// out is refused, with the reason in words; what an editor leaves behind (Inkscape's and
// Illustrator's notes, comments, metadata) is dropped.
//
// The same check stands at the intake, where the file arrives, and in the build, which refuses
// an unsafe SVG under any name in a site's assets and serves only the copy this reading writes.

export const LOGO_LIMITS = {
  svgBytes: 100 * 1024,      // a logo drawn as an SVG is rarely past 30 KB
  rasterBytes: 200 * 1024,   // the header loads it on every page
  minSide: 64,               // the shorter side of a PNG, JPEG or WebP, in pixels: sharp at header height on a fine screen
  maxSide: 4000,
};

export class LogoError extends Error {}

// ---- what a file is, by its first bytes ----------------------------------------------------------
const TYPES = {
  png: { media: 'image/png', test: (b) => b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a },
  jpg: { media: 'image/jpeg', test: (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  webp: { media: 'image/webp', test: (b) => b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
};

function rasterSize(type, b) {
  if (type === 'png') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (type === 'jpg') {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if ((m >= 0xc0 && m <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return null;
  }
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L') { const v = b.readUInt32LE(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
  if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  return null;
}

// ---- an SVG, read by lists -------------------------------------------------------------------------
const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'style',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker', 'image',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feFlood', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feOffset', 'feMorphology', 'feFuncA', 'feFuncR', 'feFuncG', 'feFuncB', 'feDropShadow',
]);
// Elements that run, reach out, or bring in another document. A file that has one is refused.
const REFUSED = new Set(['script', 'foreignobject', 'iframe', 'embed', 'object', 'a', 'animate', 'animatemotion', 'animatetransform', 'set', 'discard', 'handler', 'listener', 'feimage', 'audio', 'video', 'link', 'meta', 'base', 'cursor', 'font', 'font-face', 'font-face-uri']);
// What drawing programs leave in a file, which draws nothing: dropped, with all inside it.
const DROPPED = new Set(['metadata', 'sodipodi:namedview', 'inkscape:perspective', 'inkscape:grid', 'rdf:rdf', 'i:pgf', 'i:pgfref', 'x:xmpmeta']);
const DROPPED_PREFIX = /^(sodipodi|inkscape|i|x|rdf|dc|cc|sketch|serif|figma|adobe|ns\d*):/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
// An address may only point inside the file, or be a picture written into it.
const SAFE_HREF = /^(#[A-Za-z0-9_.:-]+|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+)$/;
// CSS as a browser reads it: an escape (\72 or \r for "r") is the letter it stands for, and a
// comment is nothing, so "u\72l(" is read here as "url(", the way a check must see it. A comment
// starts only where a browser starts one: never inside a quoted string or an unquoted url(...),
// where "/*" is just two characters, so a quoted "/*" cannot hide what follows it from the check.
// What an escape writes is never read again as a quote, a comment or a url, as in a browser.
// (Reading a comment as nothing joins words a browser would keep apart, "ur/**/l(" to "url(":
// that can only refuse more.)
const IDENT = /[A-Za-z0-9_\u0080-\uFFFF-]/;
function cssEscape(css, i) {
  // css[i] is a backslash. Returns [what it stands for, the index after it].
  const hex = /^[0-9a-f]{1,6}/i.exec(css.slice(i + 1, i + 7));
  if (hex) {
    const n = parseInt(hex[0], 16);
    let j = i + 1 + hex[0].length;
    if (css[j] === '\r' && css[j + 1] === '\n') j += 2; else if (/[ \t\n\r\f]/.test(css[j] ?? '')) j += 1;
    return [n > 0 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\uFFFD', j];
  }
  if (css[i + 1] === '\r' && css[i + 2] === '\n') return ['', i + 3];
  if (i + 1 >= css.length || /[\n\r\f]/.test(css[i + 1])) return ['', i + 2];
  const ch = String.fromCodePoint(css.codePointAt(i + 1));
  return [ch, i + 1 + ch.length];
}
export function cssText(input) {
  const css = String(input);
  let out = '';
  let word = ''; // the name being written just before this point, as a browser reads it
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '\\') { const [ch, j] = cssEscape(css, i); out += ch; word = ch ? (word === null ? null : word + ch) : ''; i = j; continue; }
    if (c === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); i = end < 0 ? css.length : end + 2; word = ''; continue; }
    if (c === '"' || c === "'") {
      // A string runs to its own quote, or stops (unclosed) at a line's end.
      let j = i + 1;
      let text = '';
      while (j < css.length && css[j] !== c && !/[\n\r\f]/.test(css[j])) {
        if (css[j] === '\\') { const [ch, k] = cssEscape(css, j); text += ch; j = k; } else { text += css[j]; j += 1; }
      }
      out += c + text + (css[j] === c ? c : '');
      i = css[j] === c ? j + 1 : j;
      word = '';
      continue;
    }
    if (c === '(' && word?.toLowerCase() === 'url') {
      // url( with no quote after its spaces holds the address itself, up to ")": no comment in it.
      let j = i + 1;
      while (/[ \t\n\r\f]/.test(css[j] ?? '')) j += 1;
      if (css[j] !== '"' && css[j] !== "'") {
        let body = '';
        while (j < css.length && css[j] !== ')') {
          if (css[j] === '\\') { const [ch, k] = cssEscape(css, j); body += ch; j = k; } else { body += css[j]; j += 1; }
        }
        out += `(${body}${css[j] === ')' ? ')' : ''}`;
        i = css[j] === ')' ? j + 1 : j;
        word = '';
        continue;
      }
    }
    out += c;
    // After "#" or "@" a browser reads one name (#url, @url), never the start of a url().
    word = c === '#' || c === '@' ? null : IDENT.test(c) ? (word === null ? null : word + c) : '';
    i += 1;
  }
  return out;
}
// In CSS, a url() may only point inside the file; nothing is imported, no old browser's script,
// and none of the other ways CSS fetches a picture (image-set, image, cross-fade, element, src).
const FETCHES = /(^|[^A-Za-z0-9_-])(-[a-z]+-)?(image-set|image|cross-fade|element|src)\s*\(/i;
// The same text with escapes decoded and every comment kept: where the check's reading of
// strings, url()s and comments could differ from a browser's, nothing is hidden from this one.
// After a hex escape, CR LF is one character of white space, as in cssEscape.
const cssKept = (css) => String(css).replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|\\\r\n|\\([\s\S])/gi, (m, hex, ch) => {
  if (hex) { const n = parseInt(hex, 16); return n > 0 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\uFFFD'; }
  return ch == null || ch === '\n' || ch === '\r' || ch === '\f' ? '' : ch;
});
const fetches = (css) => /url\(\s*(?=[^\s#'"]|['"](?!#))/i.test(css) || FETCHES.test(css);
const readings = (raw) => [cssText(raw), cssKept(raw)];
const unsafeCss = (raw) => readings(raw).some((css) => /@import|@font-face|expression\s*\(|javascript:|behavior\s*:|-moz-binding|<\//i.test(css) || fetches(css));
// The name of an element or attribute without its prefix: x:script is a script, whatever x stands for.
const local = (name) => name.slice(name.lastIndexOf(':') + 1).toLowerCase();
const SVG_NS = 'http://www.w3.org/2000/svg';

const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[k];
});
// A tab or line break in a value is written as a reference, so a browser reads it back as itself
// and not as a space (XML's attribute rule): what is served is what was checked.
const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
// XML's reading of an attribute's value: each tab or line break typed in it is a space (a line
// break given as a reference, &#10;, stays one). The check reads the value as the browser does.
const attrValue = (raw) => decode(raw.replace(/[\t\n\r]/g, ' '));
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Reads the SVG's text into its elements, and writes back what may stay. Throws a LogoError
// that says why, in words for the client, when the file may not be used.
export function cleanSvg(text) {
  // XML ends every line with LF before anything is read (CR LF and a lone CR alike): so does the check.
  let src = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const refuse = (why) => { throw new LogoError(`This SVG can't be used as a logo: ${why}. Export it again as a plain drawing (in most programs: "SVG", with scripts, links and fonts left out), or send a PNG.`); };
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) refuse('it declares a document type or entities, which a drawing does not need');
  let i = 0;
  const out = [];
  const stack = [];   // open elements: { name, keep }
  let dropping = 0;   // depth inside an element that is dropped whole
  let sawRoot = false;
  let styleText = null;
  const keepNow = () => !dropping;
  while (i < src.length) {
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i);
      if (end < 0) refuse('it is cut short');
      if (sawRoot || !/^<\?xml[\s?]/i.test(src.slice(i, i + 6))) refuse('it holds an instruction to a program');
      i = end + 2; continue;
    }
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) refuse('it is cut short');
      i = end + 3; continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end < 0) refuse('it is cut short');
      const raw = src.slice(i + 9, end);
      if (styleText != null) styleText += raw;
      else if (keepNow() && stack.length && raw.trim()) out.push(escText(raw));
      i = end + 3; continue;
    }
    if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i);
      if (end < 0) refuse('it is cut short');
      const name = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name) refuse('its elements are not closed in order');
      if (top.dropped) dropping -= 1;
      else if (!dropping) {
        if (name === 'style') { if (unsafeCss(styleText)) refuse('its style sheet imports or links something'); out.push(escText(styleText), '</style>'); styleText = null; }
        else out.push(`</${name}>`);
      }
      i = end + 1; continue;
    }
    if (src[i] === '<') {
      // A start tag: its name, then its attributes, each name="value" or name='value'.
      const m = /^<([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(src.slice(i, i + 200));
      if (!m) refuse('it holds a tag that is not one');
      const name = m[1];
      let j = i + m[0].length;
      const attrs = [];
      for (;;) {
        while (/\s/.test(src[j] || '')) j++;
        if (src[j] === '>' || src.startsWith('/>', j)) break;
        const an = /^[^\s=/>]+/.exec(src.slice(j, j + 200))?.[0];
        if (!an) refuse('it holds a tag that is not one');
        j += an.length;
        while (/\s/.test(src[j] || '')) j++;
        if (src[j] !== '=') refuse(`its attribute ${an.slice(0, 40)} has no value`);
        j++;
        while (/\s/.test(src[j] || '')) j++;
        const q = src[j];
        if (q !== '"' && q !== "'") refuse(`its attribute ${an.slice(0, 40)} is not in quotes`);
        const close = src.indexOf(q, j + 1);
        if (close < 0) refuse('it is cut short');
        const raw = src.slice(j + 1, close);
        if (raw.includes('<')) refuse('an attribute holds a tag');
        attrs.push([an, attrValue(raw)]);
        j = close + 1;
      }
      const selfClose = src.startsWith('/>', j);
      i = j + (selfClose ? 2 : 1);
      const lower = name.toLowerCase();
      if (!sawRoot && lower !== 'svg') refuse('it does not start with an svg element');
      sawRoot = true;
      // Refused by its own name, whatever prefix or namespace it is written with, and also inside
      // what is dropped: a file that holds one is not a plain drawing, wherever it hides it.
      if (REFUSED.has(lower) || REFUSED.has(local(name))) refuse(`it holds a <${name.slice(0, 40)}> element, which can run or fetch something`);
      const dropThis = dropping || DROPPED.has(lower) || DROPPED_PREFIX.test(name);
      if (!dropThis && !ELEMENTS.has(name)) refuse(`it holds a <${name.slice(0, 40)}> element, which is not part of a drawing`);
      if (!dropThis) {
        const kept = [];
        for (const [an, v] of attrs) {
          const al = an.toLowerCase();
          if (!NAME.test(an)) refuse('an attribute has a name that is not one');
          if (al.startsWith('on') || local(an).startsWith('on')) refuse(`it has an ${an.slice(0, 40)} handler, which runs a script`);
          // A drawing's elements are SVG's: one that moves itself into another namespace (XHTML's,
          // where a style or a title means something else) is refused.
          if (al === 'xmlns' && v.trim() !== SVG_NS) refuse('it moves part of itself out of SVG');
          if (DROPPED_PREFIX.test(an) || /^xmlns:(sodipodi|inkscape|i|x|rdf|dc|cc|sketch|serif|figma|adobe|ns\d*)$/i.test(an)) continue;
          if (/javascript:|vbscript:|data:text|data:application/i.test(v)) refuse('an attribute holds a script address');
          if (al === 'href' || al === 'xlink:href') { if (!SAFE_HREF.test(v.trim())) refuse('it links to something outside itself'); if (lower !== 'image' && !v.trim().startsWith('#')) refuse('it links to something outside itself'); }
          if (lower === 'image' && !(al === 'href' || al === 'xlink:href') && /href$/i.test(al)) refuse('it links to something outside itself');
          if (al === 'style' && unsafeCss(v)) refuse('a style in it imports or links something');
          // Every attribute that a browser could read as CSS (fill, stroke, filter, mask and the rest)
          // is read the way the browser reads it, escapes and all.
          if (readings(v).some(fetches)) refuse('it links to something outside itself');
          kept.push(`${an}="${escAttr(v)}"`);
        }
        if (lower === 'image' && !attrs.some(([an]) => /^(xlink:)?href$/i.test(an))) refuse('it holds a picture with no source');
        out.push(`<${name}${kept.length ? ` ${kept.join(' ')}` : ''}${selfClose ? '/>' : '>'}`);
        if (lower === 'style' && !selfClose) styleText = '';
      }
      if (!selfClose) {
        stack.push({ name, dropped: Boolean(dropThis) });
        if (stack.at(-1).dropped) dropping += 1;
      }
      continue;
    }
    // Text between tags.
    const next = src.indexOf('<', i);
    const raw = src.slice(i, next < 0 ? src.length : next);
    if (styleText != null) styleText += decode(raw);
    else if (!stack.length) { if (raw.trim()) refuse('it holds text outside the drawing'); }
    else if (!dropping) out.push(escText(decode(raw)));
    i = next < 0 ? src.length : next;
  }
  if (!sawRoot) refuse('it holds no svg element');
  if (stack.length) refuse('it is cut short');
  return `${out.join('')}\n`;
}

// Whether an SVG may be used at all: null, or the reason in words. The build serves cleanSvg's
// copy, never the file as it was, so what the reading drops can't reach a browser either.
export function svgProblem(text) {
  try { cleanSvg(text); return null; } catch (e) { if (e instanceof LogoError) return e.message; throw e; }
}

// The size an SVG states: its width and height, or its viewBox's.
function svgSize(text) {
  const root = /<svg\b[^>]*>/i.exec(text)?.[0] || '';
  const num = (n) => { const v = new RegExp(`\\s${n}="\\s*([0-9.]+)(px)?\\s*"`).exec(root); return v ? Number(v[1]) : null; };
  const vb = /\sviewBox="\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*"/.exec(root);
  const width = num('width') ?? (vb ? Number(vb[1]) : null);
  const height = num('height') ?? (vb ? Number(vb[2]) : null);
  return width > 0 && height > 0 ? { width, height } : null;
}

// The whole check of a logo the client sent. Returns { ext, media, width, height, bytes },
// bytes being what may be kept (an SVG as it was read and written again); throws a LogoError
// with the reason in words.
export function checkLogo(buf, { declared } = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? '');
  if (!b.length) throw new LogoError('The file is empty.');
  const raster = Object.entries(TYPES).find(([, t]) => t.test(b))?.[0];
  // Anything that opens with a tag and has an svg element near its start is read as an SVG, and
  // its reading then says what in it may not stay (a document type, for one).
  const head = b.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
  const looksSvg = !raster && /^\s*</.test(head) && /<svg[\s>]/i.test(head);
  if (declared && raster && TYPES[raster].media !== declared && !(declared === 'image/jpg' && raster === 'jpg')) throw new LogoError(`The file was sent as ${declared}, but it is a ${TYPES[raster].media.slice(6).toUpperCase()}. Nothing was kept.`);
  if (raster) {
    if (b.length > LOGO_LIMITS.rasterBytes) throw new LogoError(`The file is ${Math.ceil(b.length / 1024)} KB; a logo may be at most ${LOGO_LIMITS.rasterBytes / 1024} KB, so that every page stays fast. Send it smaller, or as an SVG.`);
    const size = rasterSize(raster, b);
    if (!size || !size.width || !size.height) throw new LogoError('The picture does not say how large it is, so it may be damaged. Send it again, or as a PNG.');
    if (Math.min(size.width, size.height) < LOGO_LIMITS.minSide) throw new LogoError(`The picture is ${size.width} by ${size.height} pixels; its shorter side should be at least ${LOGO_LIMITS.minSide}, or it looks soft on a sharp screen. Send a larger one, or an SVG.`);
    if (Math.max(size.width, size.height) > LOGO_LIMITS.maxSide) throw new LogoError(`The picture is ${size.width} by ${size.height} pixels; at most ${LOGO_LIMITS.maxSide} on its longer side.`);
    return { ext: raster, media: TYPES[raster].media, width: size.width, height: size.height, bytes: b };
  }
  if (!looksSvg) throw new LogoError('The file is not a PNG, JPEG, WebP or SVG picture. Send the logo in one of those.');
  if (declared && declared !== 'image/svg+xml') throw new LogoError(`The file was sent as ${declared}, but it is an SVG. Nothing was kept.`);
  if (b.length > LOGO_LIMITS.svgBytes) throw new LogoError(`The SVG is ${Math.ceil(b.length / 1024)} KB; a logo may be at most ${LOGO_LIMITS.svgBytes / 1024} KB. Export it again with fewer points, or with pictures inside it left out.`);
  const text = b.toString('utf8');
  if (text.includes('�')) throw new LogoError('The SVG is not written as plain UTF-8 text.');
  const clean = cleanSvg(text);
  const size = svgSize(clean);
  if (!size) throw new LogoError('The SVG states no size: it needs a width and height, or a viewBox.');
  return { ext: 'svg', media: 'image/svg+xml', width: size.width, height: size.height, bytes: Buffer.from(clean) };
}
