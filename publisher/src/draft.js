// Whether a build is a draft, and the refusals that follow from it.
//
// The generator can build a site as a draft: every page shows a draft strip,
// search engines are kept out, and proof that nobody has confirmed is shown,
// marked. Such a build is for the client's eyes. Live, it would show the
// strip to every visitor, stay out of every search engine, state as proof
// what the company never confirmed, and its form would reach the real lead
// store. So a draft is not published, and never made live. The one thing a
// draft may do is go up as a version to look at, when that is asked for in so
// many words; that version can be previewed and can never be switched to.
//
// Two things say that a build is a draft, and either one is enough:
//
//   build.json   beside the build folder, written by the generator with every
//                build: "draft": true or false. The publisher is given the
//                folder of pages, public/, so the file is its neighbour.
//   the pages    a page (a file named .html or .htm) that holds an element
//                with the attribute data-draft: the draft strip, as the
//                generator writes it into every page of a draft
//                (core/foundation/shell.js). A test at the top of the
//                repository builds a draft and holds this file to it.
//                A file that a browser reads as XML, like a drawing or a
//                feed, counts as a page when it holds one (readXmlFile).
//
// A page or a drawing that holds a frame with a page of its own in it, written
// into the frame or built from its address, is one the check cannot vouch
// for, and nothing goes up (framedWhy, below).
//
// Why both: build.json is one small file outside the folder that is sent. It
// can be lost when the folder is copied, be left over from another build, or
// be changed by hand. The pages are what a visitor would get, and they cannot
// say "no draft" while they show the strip. So a "false" in build.json, or no
// build.json, never outweighs a page that carries the strip; and a "true" in
// build.json holds also when no page shows one.
//
// What a missing build.json means: nothing. The publisher takes any folder of
// static files, also one that no generator built, so the file's absence is no
// sign of a draft and no proof against one. The pages are read, and they
// decide. What a build.json means that is there and cannot be read, or says
// neither true nor false: that the one written word on the matter is lost or
// was changed. Then the publisher does not guess: nothing goes up until the
// site is built again, or, where the file is not the generator's at all,
// until it is moved away.

import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The file the generator writes beside public/.
export const BUILD_JSON = 'build.json';
// A site of 100,000 pages has a build.json of some 30 MiB.
const MAX_BUILD_JSON_BYTES = 64 * 1024 * 1024;

// The word that puts a draft up for a look, on the command line and in code.
export const DRAFT_PREVIEW_FLAG = '--draft-for-preview';

// A refusal that names a draft as its reason. `unknown` is true when the
// reason is that nobody can tell: build.json is there and cannot be read.
export class DraftRefused extends Error {
  constructor(message, { unknown = false } = {}) {
    super(message);
    this.name = 'DraftRefused';
    this.unknown = unknown;
  }
}

export const isPage = (path) => /\.html?$/i.test(path);

const DRAFT_ATTRIBUTE = 'data-draft';
// Elements whose content is text and holds no tags, as a browser reads them.
const TEXT_ONLY = new Set(['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);
const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
const isLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

// One byte to one character: tags and attribute names are plain ASCII in
// every encoding a page is served in.
export function textOf(bytes) {
  if (typeof bytes === 'string') return bytes;
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return buffer.toString('latin1');
}

// Where a script's text ends: at the first "</script" that a browser takes
// for its end. A script may hold "<!--", and a "<script" after that opens a
// stretch in which "</script" does not end it; "-->" closes both. Answers a
// function of the place where a script's text starts, which answers the place
// of the end tag, or -1 when the script runs to the end of the page.
//
// What follows a mark depends on the mark and on the stretch it is read in
// alone, so each answer is kept for each mark and stretch it passed through.
// A page of many scripts with no end among them, read where the rules are not
// sure and every <script> is followed, is so read in one pass and not once for
// each script: "<math>" and then "<script>a" 40,000 times took 35 seconds
// before.
const MARK_OPEN = 0;
const MARK_CLOSE = 1;
const MARK_START = 2;
const MARK_END = 3;
function scriptEnds(text) {
  const mark = /<!--|-->|<(\/?)script(?=[\t\n\f\r />])/gi;
  // The first mark at or after a place: { index, kind, then }, then being
  // where the search for the next one starts, or null for none.
  const firstFrom = new Map();
  const markFrom = (from) => {
    if (firstFrom.has(from)) return firstFrom.get(from);
    mark.lastIndex = from;
    const found = mark.exec(text);
    let answer = null;
    if (found) {
      const kind = found[0] === '<!--' ? MARK_OPEN : found[0] === '-->' ? MARK_CLOSE : found[1] === '' ? MARK_START : MARK_END;
      // The two dashes of "<!--" can be the start of the "-->" that closes it.
      answer = { index: found.index, kind, then: kind === MARK_OPEN ? found.index + 2 : found.index + found[0].length };
    }
    firstFrom.set(from, answer);
    return answer;
  };
  // Stretch 0: plain script text; 1: after "<!--"; 2: after "<!--" and "<script".
  const ends = new Map();
  return (from) => {
    const passed = [];
    let found = markFrom(from);
    let state = 0;
    let end;
    for (;;) {
      if (!found) {
        end = -1;
        break;
      }
      const key = found.index * 3 + state;
      if (ends.has(key)) {
        end = ends.get(key);
        break;
      }
      passed.push(key);
      if (found.kind === MARK_OPEN) {
        if (state === 0) state = 1;
      } else if (found.kind === MARK_CLOSE) {
        state = 0;
      } else if (found.kind === MARK_START) {
        if (state === 1) state = 2;
      } else if (state === 2) {
        state = 1;
      } else {
        end = found.index;
        break;
      }
      found = markFrom(found.then);
    }
    for (const key of passed) ends.set(key, end);
    return end;
  };
}

// How sure the reading is of the rules a browser reads the next tag by.
//
//   HTML     Plain HTML: nothing has been read yet that could make a browser
//            read a tag by other rules.
//   SVG      Inside an <svg> that holds nothing but plain drawing elements,
//            and a <title>, <desc> or <style> with text alone in it. A
//            browser reads <![CDATA[ ... ]]> as text there. At the </svg>
//            that closes it the reading is plain HTML again.
//   SELECT   Inside a <select> that holds nothing but its options. An older
//            browser passes over most tags in there; with options alone,
//            old and new read the same. </select> ends it.
//   UNSURE   Anything else that such a place can hold, and everything after
//            it: <math>, <frameset>, an <svg> or <select> with other things
//            inside, and a part of a table after a <template> (see
//            TABLE_PART). Whether a browser is then reading HTML or not
//            depends on which elements it holds open, and that takes a whole browser
//            to know: an end tag can be passed over, a <p> can close an
//            <svg>. So from there on both readings are followed wherever
//            they part, and a strip that either of them finds counts.
const HTML = 0;
const SVG = 1;
const SELECT = 2;
const UNSURE = 3;
// Drawing elements that a browser reads inside <svg> as elements of the
// drawing and nothing else. Not here, each for a reason: <script>, whose
// content is text in HTML; <foreignObject>, inside which a browser reads HTML
// again; and every name that HTML has too and that ends an <svg> where it
// stands, like <p>, <div> or <img>.
const DRAWING = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'rect', 'use', 'defs', 'symbol', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern',
  'text', 'tspan', 'textpath', 'marker', 'filter', 'feblend', 'fecolormatrix', 'fecomposite', 'feflood', 'fegaussianblur', 'femerge', 'femergenode', 'feoffset', 'animate', 'animatetransform',
]);
// Read as drawing elements too, while they hold text and no tag: a drawing's
// name, its description and its style sheet. Inside <title> and <desc> a
// browser reads tags as HTML, and <style> is text only when the reading is
// HTML, so a tag inside any of them makes the reading UNSURE.
const TEXT_IN_DRAWING = new Set(['title', 'desc', 'style']);
// No drawing is nested deeper than this; a page that is, is read as UNSURE.
const MAX_DRAWING_DEPTH = 64;
const OPTIONS = new Set(['option', 'optgroup', 'hr']);
// Parts of a table. Inside a <template>, a <col> that comes before any other
// element puts a browser in the mode of a column group, and there it passes
// over every other tag until the </template>: a <style>, <script>, <title>,
// <textarea>, <svg> or <select> opens nothing, so what follows it is read as
// tags. "<template><col><style></template><aside data-draft>" shows the strip
// in Chromium 158. Which mode a template is in turns on what came first in
// it, so after a <template> any part of a table makes the reading UNSURE. The
// other parts do not do this in Chromium 158; they are here to err on the
// careful side, at no cost to a page with no <template>.
const TABLE_PART = new Set(['col', 'colgroup', 'caption', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th']);

// Reads a page tag by tag, by the rules described above, and hands each tag
// to onTag: { at, tag, closing, attributes, cutOff }. attributes is a list of
// [name, value] in the order written, names in lower case, values as written
// (no character reference decoded), "" for an attribute with no value. A tag
// that the page's end cuts off is handed on with what it held up to there
// (cutOff: true). A tag is closed by itself (as "<svg/>" is) only where the
// slash stands right before the ">": "<svg / >" is an <svg> left open. Where
// two readings are followed, a tag can be handed on once for each. onTag answers true to stop: readTags then answers true.
export function readTags(text, onTag) {
  const end = text.length;
  // The next place of something, from a place on. A search that was made
  // once answers every later one that it covers, so that a page which
  // repeats a tag without end is not read over for each of them.
  const found = new Map();
  const next = (what, pattern, from) => {
    const known = found.get(what);
    if (known && known.from <= from && (known.index === -1 || from <= known.index)) return known;
    let index;
    let length;
    if (typeof pattern === 'string') {
      index = text.indexOf(pattern, from);
      length = pattern.length;
    } else {
      pattern.lastIndex = from;
      const match = pattern.exec(text);
      index = match ? match.index : -1;
      length = match ? match[0].length : 0;
    }
    const answer = { from, index, length };
    found.set(what, answer);
    return answer;
  };
  const endOfScript = scriptEnds(text);
  const closeOf = (tag, from) => next(`</${tag}`, new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'gi'), from).index;

  // The readings still to follow: a place, and how sure the reading is
  // there. Plain HTML has one, and two where <noscript> is text to one
  // browser and elements to another. UNSURE adds one wherever HTML and
  // non-HTML rules part. Two readings that arrive at the same tag, both as
  // HTML or both unsure, are one from there on (seen), so their number stays
  // small; an HTML reading that has passed a <template> meets only another
  // such (no page is known where this matters; it keeps a reading that
  // passed one from being stopped by one that did not). A reading inside a drawing or a <select> is not merged: it carries
  // more than its place.
  const readings = [{ at: 0, state: HTML, drawing: null, template: false }];
  let seen = null;
  const first = (place, bit) => {
    if (!seen) return true;
    if (seen[place] & bit) return false;
    seen[place] |= bit;
    return true;
  };
  const alsoFrom = (at, state, template = false) => {
    if (!seen) seen = new Uint8Array(end + 1);
    readings.push({ at, state, drawing: null, template });
  };

  while (readings.length > 0) {
    let { at, state, drawing, template } = readings.pop();
    while (at < end) {
      const open = text.indexOf('<', at);
      if (open === -1) break;
      if ((state === HTML || state === UNSURE) && !first(open, state === UNSURE ? 2 : template ? 4 : 1)) break;
      const after = text[open + 1];
      if (after === '!' && text.startsWith('--', open + 2)) {
        // A comment. "<!-->" and "<!--->" are whole, empty comments; any other
        // ends at "-->" or "--!>", or runs to the end of the page.
        if (text[open + 4] === '>') at = open + 5;
        else if (text.startsWith('->', open + 4)) at = open + 6;
        else {
          const close = next('-->', /--!?>/g, open + 4);
          if (close.index === -1) break;
          at = close.index + close.length;
        }
        continue;
      }
      if (state !== HTML && state !== SELECT && text.startsWith('<![CDATA[', open)) {
        // Text up to "]]>" inside a drawing. In HTML it is what a browser
        // drops as a comment, up to the next ">": that reading is the one
        // below, and where the rules are not sure both are followed.
        const close = next(']]>', ']]>', open + 9).index;
        if (state === SVG) {
          if (close === -1) break;
          at = close + 3;
          continue;
        }
        if (close !== -1) alsoFrom(close + 3, UNSURE);
      }
      const closing = after === '/';
      if (after === '!' || after === '?' || (closing && !isLetter(text.charCodeAt(open + 2)))) {
        // A doctype, or what a browser drops as a comment: up to the next ">".
        const close = next('>', '>', open + 2).index;
        if (close === -1) break;
        at = close + 1;
        continue;
      }
      const nameStart = open + (closing ? 2 : 1);
      if (!isLetter(text.charCodeAt(nameStart))) {
        at = open + 1;
        continue;
      }
      // The tag's name, then its attributes up to the ">" that ends the tag.
      // An end tag is read the same way, and what it holds counts for nothing.
      let here = nameStart;
      while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '/' && text[here] !== '>') here += 1;
      const tag = text.slice(nameStart, here).toLowerCase();
      let slash = false;
      let cutOff = false;
      const attributes = [];
      while (here < end && text[here] !== '>') {
        if (isSpace(text.charCodeAt(here))) {
          here += 1;
          continue;
        }
        if (text[here] === '/') {
          // Only "/>" closes a tag by itself; a slash before anything else,
          // a blank too, parts attributes like a space.
          slash = text[here + 1] === '>';
          here += 1;
          continue;
        }
        slash = false;
        let nameEnd = here + 1;
        while (nameEnd < end && !isSpace(text.charCodeAt(nameEnd)) && text[nameEnd] !== '=' && text[nameEnd] !== '/' && text[nameEnd] !== '>') nameEnd += 1;
        const name = text.slice(here, nameEnd).toLowerCase();
        here = nameEnd;
        while (here < end && isSpace(text.charCodeAt(here))) here += 1;
        if (text[here] !== '=') {
          attributes.push([name, '']);
          continue;
        }
        here += 1;
        while (here < end && isSpace(text.charCodeAt(here))) here += 1;
        if (text[here] === '"' || text[here] === "'") {
          const close = next(text[here], text[here], here + 1).index;
          if (close === -1) {
            attributes.push([name, text.slice(here + 1)]);
            cutOff = true;
            break;
          }
          attributes.push([name, text.slice(here + 1, close)]);
          here = close + 1;
        } else {
          const start = here;
          while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '>') here += 1;
          attributes.push([name, text.slice(start, here)]);
        }
      }
      if (onTag({ at: open, tag, closing, attributes, cutOff: cutOff || here >= end })) return true;
      // A quoted value that never ends takes the rest of the page with it.
      if (cutOff) break;
      at = here + 1;

      // How sure the reading is after this tag.
      if (state === SVG) {
        // An end tag closes the nearest drawing element of its name, and
        // every one inside that. One that names none of them is the
        // browser's to make sense of.
        const closes = closing ? drawing.lastIndexOf(tag) : -1;
        if (closes !== -1) {
          drawing.length = closes;
          if (closes === 0) state = HTML;
          continue;
        }
        if (!closing && (DRAWING.has(tag) || TEXT_IN_DRAWING.has(tag)) && !TEXT_IN_DRAWING.has(drawing.at(-1)) && drawing.length < MAX_DRAWING_DEPTH) {
          if (!slash) drawing.push(tag);
          continue;
        }
        state = UNSURE;
      } else if (state === SELECT) {
        if (closing ? tag === 'option' || tag === 'optgroup' : OPTIONS.has(tag)) continue;
        if (closing && tag === 'select') {
          state = HTML;
          continue;
        }
        state = UNSURE;
      } else if (state === HTML && !closing) {
        if (tag === 'svg') {
          // "<svg/>" is a whole, empty drawing.
          if (!slash) {
            state = SVG;
            drawing = ['svg'];
          }
          continue;
        }
        if (tag === 'select') {
          state = SELECT;
          continue;
        }
        if (tag === 'math' || tag === 'frameset') state = UNSURE;
        else if (tag === 'template') template = true;
        else if (template && TABLE_PART.has(tag)) state = UNSURE;
      }
      if (closing) continue;

      // Elements whose content is text in HTML. Read as HTML, the reading
      // goes on at the tag that closes them; where the rules are not sure,
      // the content is read as tags too.
      if (tag === 'plaintext') {
        // The rest of the page is its text.
        if (state === HTML) break;
      } else if (tag === 'script') {
        if (state === HTML) {
          at = endOfScript(at);
          if (at === -1) break;
        } else if (closeOf('script', at) !== -1) {
          const close = endOfScript(at);
          if (close !== -1) alsoFrom(close, UNSURE);
        }
      } else if (tag === 'noscript') {
        // Text to a browser that runs scripts, and elements to one that does
        // not: a strip in there is shown to somebody, so it counts. Both are
        // followed: on from the tag that closes it, and on from here, tag by
        // tag. One that is never closed is read on as elements.
        const close = closeOf('noscript', at);
        if (close !== -1) alsoFrom(close, state, template);
      } else if (TEXT_ONLY.has(tag)) {
        // Up to the tag that closes it; with none, the rest of the page is its text.
        const close = closeOf(tag, at);
        if (state === HTML) {
          if (close === -1) break;
          at = close;
        } else if (close !== -1) {
          alsoFrom(close, UNSURE);
        }
      }
    }
  }
  return false;
}

// Whether a page holds an element that carries the attribute data-draft: the
// draft strip. The page is read tag by tag, by the rules a browser reads tags
// by, and once more from each place where two sets of rules part: the words "data-draft" in a text, in a comment, in a
// script or a style sheet, in an end tag or inside another attribute's value
// are not the attribute. HTML reads tag and attribute names without regard to
// case. Where two readings are possible, the careful one is taken: a tag that
// the page's end cuts off counts, and so does a strip inside <noscript>.
//
// A page with empty bytes in it is read a second time without them: a page
// saved two bytes to a character has one between any two letters. A page
// that starts with the byte-order mark of UTF-16 is read once more, as UTF-16:
// a browser reads it so whatever the server says, and two bytes of one
// character there can spell "<!" or "--" with no empty byte between them, so
// that the reading without empty bytes takes the start of a comment where a
// browser sees two characters of text.
//
// What else a page is read for: a frame that holds a page the check does not
// read (framedWhy). Answers { strip, why }, as readXmlText does for XML.
function readHtmlText(text) {
  let why = null;
  const strip = readTags(text, (found) => {
    if (found.closing) return false;
    if (found.attributes.some(([name]) => name === DRAFT_ATTRIBUTE)) return true;
    why ??= framedWhy(found.tag, found.attributes);
    return false;
  });
  return { strip, why };
}

// The text of a page that starts with a UTF-16 byte-order mark, or null.
function utf16Of(bytes) {
  if (typeof bytes === 'string') return null;
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < 2) return null;
  const little = buffer[0] === 0xff && buffer[1] === 0xfe;
  const big = buffer[0] === 0xfe && buffer[1] === 0xff;
  if (!little && !big) return null;
  const body = Buffer.from(buffer.subarray(2, buffer.length - (buffer.length % 2)));
  if (big) body.swap16();
  return body.toString('utf16le');
}

// The text of a page in ISO-2022-JP, or null for a page with no escape byte.
// It is the one encoding a browser knows in which bytes that read as "<", "!"
// or "-" can be part of a character: after the escape that starts two bytes a
// character, "<!--" is two characters of text. A page names it in a
// <meta charset> or an XML declaration, which a browser follows when the
// server names no charset. Every other encoding a browser knows leaves those
// bytes as they are, or shows the page as one replacement character.
// undefined: this Node cannot decode it.
function iso2022jpOf(bytes) {
  if (typeof bytes === 'string' || !bytes.includes(0x1b)) return null;
  try {
    return new TextDecoder('iso-2022-jp').decode(bytes);
  } catch {
    return undefined;
  }
}

// A page: { strip, why }. strip: it carries the draft strip, in any text a
// browser could read its bytes as. why: what makes it a page the check cannot
// vouch for, in any of them, or null.
export function readPage(bytes) {
  const text = textOf(bytes);
  const texts = [() => text, () => utf16Of(bytes), () => (text.includes('\0') ? text.replaceAll('\0', '') : null)];
  // A page with escape bytes that this Node cannot decode counts as one that
  // carries the strip: what a browser shows of it is not known.
  const jis = iso2022jpOf(bytes);
  if (jis === undefined) return { strip: true, why: null };
  texts.push(() => jis);
  let why = null;
  for (const each of texts) {
    const one = each();
    if (one === null) continue;
    const read = readHtmlText(one);
    why ??= read.why;
    if (read.strip) return { strip: true, why };
  }
  return { strip: false, why };
}

export const carriesDraftStrip = (bytes) => readPage(bytes).strip;

// --- A page inside a page.
//
// A frame can hold a page of its own that is no file of the build: one
// written into the frame (<iframe srcdoc>), or one that a browser builds from
// the frame's address itself: a data: address (in plain text, percent-encoded
// or base64; of HTML, XHTML or a drawing) or a javascript: address, whose
// page is what running it answers. Chromium 158 shows a strip from each, in
// <iframe>, <frame>, <object> and <embed>, in pages and in drawings
// (publisher/test/draft-frames.test.js, and the test at the top of the
// repository that opens each case in Chromium).
//
// The check refuses such a frame, and does not read the page inside it. To
// read it, it would have to decode a value as a browser does (every named
// character reference of HTML, with and without its semicolon; percent and
// base64 encodings; the charset the address names), tell from the address's
// type which rules to read it by, and follow frames inside frames; and the
// page of a javascript: address is known only by running it. Each of those is
// a place where the check and a browser could part, and the generator writes
// no frame at all, so refusing costs no real build anything. A frame whose
// address is a web address (http: or https:) or one of the site's own, with
// no scheme, is let through: a page of the site is read as a file of the
// build, and another site's page is no draft of this one.
//
// The address is taken as a browser's URL reader takes it: tabs and line
// breaks anywhere are dropped, and blanks and control characters at either
// end. A character reference before the first ":", "/", "?", "#" or "\" can
// spell a scheme ("&#100;ata:", "data&colon;"), so a value with "&" there is
// refused too, also in XML, where an entity can. Names count without regard
// to case or namespace prefix: "SRCDOC" and "h:iframe" are taken as written in
// lower case, though XML reads them otherwise.
const FRAME_ADDRESS = new Map([
  ['iframe', ['src']],
  ['frame', ['src']],
  ['object', ['data']],
  ['embed', ['src']],
  // Chromium 158 builds a frame from an <object>'s <param name="src">, though
  // with a data: address in it, no page; refused all the same.
  ['param', ['value']],
]);
const localName = (name) => name.slice(name.lastIndexOf(':') + 1).toLowerCase();

// What makes a frame's address one that a browser could build a page from:
// words that end a sentence after "holds a frame (<iframe>) whose address ",
// or null.
function addressWhy(value) {
  const plain = value.replace(/[\t\n\r]/g, '').replace(/^[\0- ]+|[\0- ]+$/g, '');
  const stop = plain.search(/[:/?#\\]/);
  const head = stop === -1 ? plain : plain.slice(0, stop);
  if (head.includes('&')) return 'is spelled with a character reference or an entity before its first ":" or "/", which can spell a data: or javascript: address';
  if (stop === -1 || plain[stop] !== ':' || /^https?$/i.test(head)) return null;
  const scheme = head.slice(0, 20).replace(/[^\w.+-]/g, '?');
  return `is a "${scheme}:" address and not a web address or one of the site's own: a browser can build a page from the address itself (as from data: and javascript:), and the check does not read it`;
}

// One element, as { tag, attributes } like readTags hands it: why it holds a
// page the check does not read, as words that end a sentence after a file's
// path, or null.
function framedWhy(tag, attributes) {
  const element = localName(tag);
  const named = FRAME_ADDRESS.get(element) ?? [];
  for (const [name, value] of attributes) {
    const attribute = localName(name);
    if (attribute === 'srcdoc') return `holds a frame with a page written into it (<${element} srcdoc>), which a browser shows inside this one and the check does not read`;
    if (named.includes(attribute)) {
      const why = addressWhy(value);
      if (why) return `holds a frame (<${element} ${attribute}>) whose address ${why}`;
    }
  }
  return null;
}

// Which rules a browser reads a file by, from the content type it is served
// with: 'html', 'xml', or null for a file that a browser shows as no page of
// elements at all (a picture, a font, a style sheet, plain text) or does not
// show and saves (application/octet-stream).
//
// Cloudflare serves each file with the type the upload gave it ("The provided
// Content-Type header of each file part will be attached when eventually
// serving the file", the page on the upload calls; mime.js gives it), unless
// a _headers file sets another, and the publisher refuses a _headers file
// that sets one a browser could read as a page (headersUnread below). So a
// file's type is known, and its name says nothing more.
//
// XML is every type that Chromium 158 builds a document of elements from: an
// SVG drawing, an RSS or Atom feed, an XHTML page, plain XML. In such a
// document every element is built, an element with data-draft in it shows
// where HTML would read a style sheet's text, and an entity that the doctype
// declares can hold elements.
export function readingOf(contentType) {
  const type = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'text/html') return 'html';
  if (type === 'text/xml' || type === 'application/xml' || type === 'text/xsl' || type.endsWith('+xml')) return 'xml';
  return null;
}

// --- A file a browser reads as XML.
//
// XML has no text-only elements, no <noscript> and no mending: everything
// between "<" and ">" that is no comment, CDATA stretch, processing
// instruction or doctype is a tag, and a browser stops building at the first
// fault and shows what came before. So a reading that goes on past a fault
// sees more than a browser, never less.
//
// What can put a strip in the document that no tag of the file writes, and so
// makes the file one the check cannot vouch for (Chromium 158 on each, in
// publisher/test/draft-xml.test.js):
//
//   an entity whose text holds markup, once character references in it are
//   read ('<!ENTITY s "&#60;aside data-draft=\'1\'/>">' and "&s;" builds it);
//   an attribute that the doctype gives elements by default (<!ATTLIST>
//   builds an element with data-draft from "<a/>");
//   a parameter entity, which can declare either of the two; an entity loaded
//   from another file; and a doctype the reading cannot follow.
//   an xml-stylesheet instruction, also in the doctype, which can ask a
//   browser to rebuild the document with an XSLT style sheet. Chromium 158
//   no longer does; other browsers do. Which kind it asks for turns on how
//   each browser reads the instruction's pseudo-attributes, so none is let
//   through: the generator writes none.
//
//   a frame with a page of its own in it, written into it or built from its
//   address, as in a page (framedWhy): an <iframe> inside a foreignObject.
//
// An entity of plain text, as drawing programs write them for namespaces, and
// a doctype that names an outside DTD (no browser loads it) are read through.
// An attribute counts by its local name, without regard to case or
// namespace prefix: "DATA-DRAFT" and "x:data-draft" are taken for the strip.
const XML_REFUSAL = {
  markupEntity: 'declares an entity whose text holds markup, which a browser builds into elements where the entity is used',
  outsideEntity: 'declares an entity that is read from another file',
  parameterEntity: 'uses a parameter entity in its doctype, which can declare entities and attributes the check cannot see',
  attlist: 'gives elements attributes in its doctype (<!ATTLIST>), which a browser adds to elements that do not write them',
  doctype: 'has a doctype the check cannot read',
  stylesheet: 'asks a browser to apply a style sheet of its choosing (an xml-stylesheet instruction), which can be one that rebuilds it',
  encoding: 'holds escape bytes of an encoding (ISO-2022-JP) that this copy of Node cannot decode',
};
const isDraftName = (name) => name.slice(name.lastIndexOf(':') + 1).toLowerCase() === DRAFT_ATTRIBUTE;
const decodeCharacterReferences = (value) =>
  value.replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (whole, hex, decimal) => {
    const code = hex !== undefined ? parseInt(hex, 16) : parseInt(decimal, 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

// The place after the ">" that ends a declaration, quoted text passed over;
// -1 when the text ends first.
function endOfDeclaration(text, from) {
  for (let here = from; here < text.length; here += 1) {
    const c = text[here];
    if (c === '>') return here + 1;
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, here + 1);
      if (close === -1) return -1;
      here = close;
    }
  }
  return -1;
}

// A doctype from just after "<!DOCTYPE". Answers { end, why }: end is the
// place after its ">", or -1 when the reading stops there.
function readDoctype(text, from) {
  const end = text.length;
  let why = null;
  let here = from;
  for (;;) {
    if (here >= end) return { end: -1, why };
    const c = text[here];
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, here + 1);
      if (close === -1) return { end: -1, why };
      here = close + 1;
      continue;
    }
    if (c === '>') return { end: here + 1, why };
    if (c === '[') break;
    here += 1;
  }
  here += 1;
  while (here < end) {
    if (isSpace(text.charCodeAt(here))) {
      here += 1;
      continue;
    }
    if (text[here] === ']') {
      const close = text.indexOf('>', here + 1);
      return { end: close === -1 ? -1 : close + 1, why };
    }
    if (text.startsWith('<!--', here)) {
      const close = text.indexOf('-->', here + 4);
      if (close === -1) return { end: -1, why };
      here = close + 3;
      continue;
    }
    if (text.startsWith('<?', here)) {
      const close = text.indexOf('?>', here + 2);
      if (/^xml-stylesheet/i.test(text.slice(here + 2, here + 16))) why ??= XML_REFUSAL.stylesheet;
      if (close === -1) return { end: -1, why };
      here = close + 2;
      continue;
    }
    if (text.startsWith('<!ENTITY', here)) {
      let at = here + 8;
      while (at < end && isSpace(text.charCodeAt(at))) at += 1;
      if (text[at] === '%') {
        why ??= XML_REFUSAL.parameterEntity;
      } else {
        while (at < end && !isSpace(text.charCodeAt(at)) && text[at] !== '>') at += 1;
        while (at < end && isSpace(text.charCodeAt(at))) at += 1;
        const quote = text[at];
        if (quote === '"' || quote === "'") {
          const close = text.indexOf(quote, at + 1);
          if (close === -1) return { end: -1, why };
          const value = text.slice(at + 1, close);
          if (/%[^\s;%]*;/.test(value)) why ??= XML_REFUSAL.parameterEntity;
          else if (decodeCharacterReferences(value).includes('<')) why ??= XML_REFUSAL.markupEntity;
        } else {
          why ??= XML_REFUSAL.outsideEntity;
        }
      }
      here = endOfDeclaration(text, here + 8);
      if (here === -1) return { end: -1, why };
      continue;
    }
    if (text.startsWith('<!ATTLIST', here)) why ??= XML_REFUSAL.attlist;
    else if (text[here] === '%') why ??= XML_REFUSAL.parameterEntity;
    else if (!text.startsWith('<!ELEMENT', here) && !text.startsWith('<!NOTATION', here)) return { end: -1, why: why ?? XML_REFUSAL.doctype };
    here = endOfDeclaration(text, here + 1);
    if (here === -1) return { end: -1, why };
  }
  return { end: -1, why };
}

// One text of an XML file: { strip, why }. strip: an element with data-draft
// is built from it. why: what makes it a file the check cannot vouch for, or
// null.
function readXmlText(text) {
  const end = text.length;
  let why = null;
  let at = 0;
  while (at < end) {
    const open = text.indexOf('<', at);
    if (open === -1) break;
    if (text.startsWith('<!--', open)) {
      const close = text.indexOf('-->', open + 4);
      if (close === -1) break;
      at = close + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', open)) {
      const close = text.indexOf(']]>', open + 9);
      if (close === -1) break;
      at = close + 3;
      continue;
    }
    if (text.startsWith('<?', open)) {
      const close = text.indexOf('?>', open + 2);
      const body = text.slice(open + 2, close === -1 ? end : close);
      if (/^xml-stylesheet/i.test(body)) why ??= XML_REFUSAL.stylesheet;
      if (close === -1) break;
      at = close + 2;
      continue;
    }
    if (text.slice(open, open + 9).toUpperCase() === '<!DOCTYPE') {
      const doctype = readDoctype(text, open + 9);
      why ??= doctype.why;
      if (doctype.end === -1) break;
      at = doctype.end;
      continue;
    }
    if (text[open + 1] === '!' || text[open + 1] === '/') {
      // An end tag, or what is a fault in XML: up to the next ">".
      const close = text.indexOf('>', open + 2);
      if (close === -1) break;
      at = close + 1;
      continue;
    }
    // A start tag: its name, then its attributes.
    let here = open + 1;
    if (here >= end || isSpace(text.charCodeAt(here)) || text[here] === '<' || text[here] === '>') {
      at = here;
      continue;
    }
    while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '/' && text[here] !== '>') here += 1;
    const tag = text.slice(open + 1, here);
    const attributes = [];
    while (here < end && text[here] !== '>') {
      if (isSpace(text.charCodeAt(here)) || text[here] === '/') {
        here += 1;
        continue;
      }
      let nameEnd = here + 1;
      while (nameEnd < end && !isSpace(text.charCodeAt(nameEnd)) && text[nameEnd] !== '=' && text[nameEnd] !== '/' && text[nameEnd] !== '>') nameEnd += 1;
      const name = text.slice(here, nameEnd);
      if (isDraftName(name)) return { strip: true, why };
      here = nameEnd;
      while (here < end && isSpace(text.charCodeAt(here))) here += 1;
      if (text[here] !== '=') {
        attributes.push([name, '']);
        continue;
      }
      here += 1;
      while (here < end && isSpace(text.charCodeAt(here))) here += 1;
      if (text[here] === '"' || text[here] === "'") {
        const close = text.indexOf(text[here], here + 1);
        if (close === -1) return { strip: false, why };
        attributes.push([name, text.slice(here + 1, close)]);
        here = close + 1;
      } else {
        const start = here;
        while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '>') here += 1;
        attributes.push([name, text.slice(start, here)]);
      }
    }
    // A frame inside a drawing or an XHTML page (framedWhy).
    why ??= framedWhy(tag, attributes);
    at = here + 1;
  }
  return { strip: false, why };
}

// A file a browser reads as XML: { strip, why }, as readXmlText answers, over
// every text a browser could decode its bytes to. A browser takes UTF-16 from
// a byte-order mark, from "<?" written two bytes to a character with no mark,
// or from an XML declaration; ISO-2022-JP from the declaration alone. So a
// file with empty bytes in it is read as it stands, without them, and as
// UTF-16 of both byte orders; one with escape bytes, as ISO-2022-JP too. A
// strip in any of them counts, and so does a reason in any of them.
export function readXmlFile(bytes) {
  const text = textOf(bytes);
  const texts = [text];
  if (text.includes('\0') && typeof bytes !== 'string') {
    texts.push(text.replaceAll('\0', ''));
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const even = Buffer.from(buffer.subarray(0, buffer.length - (buffer.length % 2)));
    texts.push(even.toString('utf16le'));
    texts.push(even.swap16().toString('utf16le'));
  }
  let why = null;
  const jis = iso2022jpOf(bytes);
  if (jis === undefined) why = XML_REFUSAL.encoding;
  else if (jis !== null) texts.push(jis);
  for (const each of texts) {
    // A byte-order mark is no part of the text.
    const read = readXmlText(each.charCodeAt(0) === 0xfeff ? each.slice(1) : each);
    why ??= read.why;
    if (read.strip) return { strip: true, why };
  }
  return { strip: false, why };
}

// --- The _headers file.
//
// It can set a response header for any address of the site. Three of them
// change how a browser reads a file, and the publisher refuses a build whose
// _headers file has them where they could hide a strip:
//
//   Content-Type       a type that a browser reads as a page (HTML or XML, or
//                      one whose parts are pages), or a charset with it,
//                      would make the check read the file by the wrong rules,
//                      or skip a file that it takes for a picture or a feed;
//                      taking the header away ("! Content-Type") leaves a
//                      browser to guess, and Chromium 158 builds a strip in a
//                      file served with no type. A type that no browser
//                      shows as a page of elements is let through: plain
//                      text, JSON, a picture that is not a drawing, a font.
//   Content-Encoding   would have a browser unpack bytes that the check
//   Transfer-Encoding  reads as they stand.
//
// Whether Cloudflare's static files take these from _headers at all could not
// be tried here; the guides read before say that _headers sets the headers of
// a response, and name no header that it cannot set. Refusing them holds
// either way, and the generator writes none of them.
const READ_HEADERS = new Set(['content-type', 'content-encoding', 'transfer-encoding']);
const NO_PAGE_TYPE = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|(?:audio|video|font)\/[a-z0-9.+-]+|text\/(?:plain|css|javascript|csv|markdown)|application\/(?:(?:[a-z0-9.-]+\+)?json|javascript|octet-stream|pdf|wasm|zip|gzip))$/;

// The lines of a _headers file that the publisher refuses, each as words that
// end a sentence beginning with the file's name.
export function headersUnread(text) {
  const found = [];
  // Each line is taken as a parser that trims it would take it: every kind
  // of blank around the name, the "!" and the colon is passed over (a
  // byte-order mark too), and so is a line or paragraph separator between lines.
  String(text).split(/\r\n|[\r\n\u2028\u2029]/).forEach((line, index) => {
    let rest = line.trim();
    const detached = rest.startsWith('!');
    if (detached) rest = rest.slice(1).trim();
    const colon = rest.indexOf(':');
    const name = (colon === -1 ? rest : rest.slice(0, colon)).trim();
    if (!READ_HEADERS.has(name.toLowerCase())) return;
    const where = `line ${index + 1}`;
    if (detached) {
      found.push(`takes the ${name} header away from the files it names (${where}), which leaves a browser to guess how to read them`);
      return;
    }
    if (name.toLowerCase() !== 'content-type') {
      found.push(`sets the ${name} header (${where}), which has a browser unpack bytes that the check reads as they stand`);
      return;
    }
    const value = colon === -1 ? '' : rest.slice(colon + 1).trim();
    const type = value.split(';')[0].trim().toLowerCase();
    if (readingOf(type) === null && NO_PAGE_TYPE.test(type)) return;
    found.push(`sets the Content-Type "${value.slice(0, 80)}" (${where}), which a browser could read as a page by other rules than the file's own type`);
  });
  return found;
}

// Reads build.json beside a build folder. Answers what it says:
//
//   { word: 'none' }                       no such file
//   { word: 'draft' | 'final', path }      "draft": true | false
//   { word: 'unreadable', path, why }      there, and not to be read as the
//                                          generator writes it
//
// "Beside" is beside the folder itself: a folder that is named through a link
// is followed to where it lies. The file is looked at before it is opened, so
// that a link is not followed and nothing but a plain file is read.
export async function readBuildJson(buildDir) {
  const folder = await realpath(buildDir).catch(() => resolve(buildDir));
  const path = join(dirname(folder), BUILD_JSON);
  const unreadable = (why) => ({ word: 'unreadable', path, why });
  let found;
  try {
    found = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { word: 'none' };
    return unreadable(`could not be looked at (${error.code ?? error.message})`);
  }
  if (found.isSymbolicLink()) return unreadable('is a link, and the generator writes a plain file');
  if (!found.isFile()) return unreadable('is not a plain file');
  if (found.size > MAX_BUILD_JSON_BYTES) return unreadable(`is ${found.size} bytes, far more than the generator writes`);
  let text;
  try {
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) return unreadable('is not a plain file');
      if (opened.size > MAX_BUILD_JSON_BYTES) return unreadable(`is ${opened.size} bytes, far more than the generator writes`);
      text = (await handle.readFile()).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === 'ELOOP' || error.code === 'EMLINK') return unreadable('is a link, and the generator writes a plain file');
    return unreadable(`could not be read (${error.code ?? error.message})`);
  }
  let said;
  try {
    // Some editors put a byte-order mark before the first character.
    said = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return unreadable('is not JSON');
  }
  if (said === null || typeof said !== 'object' || Array.isArray(said)) return unreadable('does not hold what the generator writes');
  // The site's offers too, as the generator lists them (offers.js reads them): the
  // list as it stands, or undefined where the file names none.
  const offers = said.lead_offers === undefined ? {} : { offers: said.lead_offers };
  // And the form's options, as the generator writes them (form-options.js reads them).
  if (said.form !== undefined) offers.form = said.form;
  if (said.draft === true) return { word: 'draft', path, ...offers };
  if (said.draft === false) return { word: 'final', path, ...offers };
  return unreadable(said.draft === undefined ? 'does not say "draft": true or false' : 'says something other than true or false for "draft"');
}

// Puts the two together. draftPages: the pages of the build that carry the
// draft strip (readBuild finds them while it reads the files). pageCount: how
// many pages the build has. draftDocuments: the other files that a browser
// reads as a page (as XML: drawings, feeds) that carry it. unread: the files
// the check cannot vouch for, as [{ path, why }]: such a file, or a _headers
// file that could change how a browser reads one, means nobody can tell.
//
//   draft      true, false, or null when nobody can tell (build.json is there
//              and unreadable, or a file is unread, and nothing carries the
//              strip)
//   buildJson  what build.json said: 'none', 'draft', 'final' or 'unreadable'
//   reasons    what marks it, in words, for the refusal and the notes
export async function draftWordOf({ buildDir, draftPages, pageCount, draftDocuments = [], unread = [] }) {
  const said = await readBuildJson(buildDir);
  const reasons = [];
  if (said.word === 'draft') reasons.push(`${BUILD_JSON} beside the folder says "draft": true`);
  if (draftPages.length > 0) {
    const named = draftPages.slice(0, 3).join(', ');
    const more = draftPages.length > 3 ? ` and ${draftPages.length - 3} more` : '';
    const all = draftPages.length === pageCount ? (pageCount === 1 ? 'its one page carries' : `all ${pageCount} of its pages carry`) : `${draftPages.length} of its ${pageCount} pages carry`;
    reasons.push(`${all} the draft strip (${named}${more})`);
  }
  if (draftDocuments.length > 0) {
    const named = draftDocuments.slice(0, 3).join(', ');
    const more = draftDocuments.length > 3 ? ` and ${draftDocuments.length - 3} more` : '';
    const which = draftDocuments.length === 1 ? 'a file that a browser shows as a page of XML carries' : `${draftDocuments.length} files that a browser shows as pages of XML carry`;
    reasons.push(`${which} the draft strip (${named}${more})`);
  }
  if ((draftPages.length > 0 || draftDocuments.length > 0) && said.word === 'final') {
    reasons.push(`${BUILD_JSON} beside the folder says "draft": false all the same, so that file was changed by hand or belongs to another build`);
  }
  if (said.word === 'unreadable') reasons.push(`${BUILD_JSON} beside the folder ${said.why}`);
  const marked = said.word === 'draft' || draftPages.length > 0 || draftDocuments.length > 0;
  return {
    draft: marked ? true : said.word === 'unreadable' || unread.length > 0 ? null : false,
    buildJson: said.word,
    // build.json's list of the site's offers, unread (offers.js reads it).
    buildOffers: said.offers,
    // build.json's form options, unread (form-options.js reads them).
    buildForm: said.form,
    buildJsonPath: said.path ?? null,
    buildJsonWhy: said.why ?? null,
    draftPages,
    draftDocuments,
    unread,
    pageCount,
    reasons,
  };
}

// The files that are named as unread, in words: "/_headers sets ...; /a.svg
// declares ...".
export function unreadWords(unread) {
  const named = unread.slice(0, 3).map(({ path, why }) => `${path} ${why}`);
  if (unread.length > 3) named.push(`and ${unread.length - 3} more`);
  return named.join('; ');
}

// "None of the 26 pages carries the draft strip", for a build of any size.
export function noStripWords(pageCount) {
  if (pageCount === 0) return 'the build has no page that could carry the draft strip';
  if (pageCount === 1) return 'its one page carries no draft strip';
  return `none of the ${pageCount} pages carries the draft strip`;
}

// What a draft would do if it were live. leadStore: the name of the site's
// lead store, for a site that has one. linked: only for a copy that an
// earlier publisher sent up with the link to the store; a draft goes up
// without it (lead-store-link.js).
const ifLive = (leadStore, linked = false) =>
  'Live, a draft would show its draft strip to every visitor, keep search engines out and show proof that nobody has confirmed' +
  (leadStore
    ? linked
      ? `, and its form would reach the real lead store "${leadStore}": a copy of it went up before drafts were kept off the store.`
      : `, and its form would keep no enquiry: a draft goes up without the link to the lead store "${leadStore}".`
    : '.');

// The stop before a build is saved, sent or planned. asked: whether the word
// for a preview was said. happened: what to say was not done ("nothing was
// saved and nothing was sent"). Answers true for a draft that goes on as a
// preview, false for a build that is no draft.
export function draftGate(word, { site, asked, happened, leadStore = null }) {
  if (word.draft === null && word.unread?.length > 0) {
    throw new DraftRefused(
      `Whether this build of site "${site}" is a draft cannot be told, so ${happened}: ${unreadWords(word.unread)}. ` +
        'A browser could build a draft strip from what is named there that the check cannot see. ' +
        'The generator writes no such file, no such header and no frame of that kind. Take what is named out of the build, or build the site again with the generator.' +
        (word.buildJson === 'unreadable' ? ` And ${BUILD_JSON} beside the folder ${word.buildJsonWhy} (${word.buildJsonPath}): build the site again, or move that file away if it is not the generator's.` : ''),
      { unknown: true },
    );
  }
  if (word.draft === null) {
    throw new DraftRefused(
      `Whether this build of site "${site}" is a draft cannot be told, so ${happened}: ${BUILD_JSON} beside the folder ${word.buildJsonWhy} (${word.buildJsonPath}). ` +
        `The generator writes that file with every build, and says "draft": true or false in it. Build the site again. ` +
        `If that file is not the generator's, and this folder was built by something else, move the file away: with no ${BUILD_JSON} beside the folder, the pages alone are read.`,
      { unknown: true },
    );
  }
  if (word.draft === true && !asked) {
    throw new DraftRefused(
      `This build of site "${site}" is a draft, and a draft is not published: ${happened}. What marks it: ${word.reasons.join('; ')}. ${ifLive(leadStore)} ` +
        `To publish the site, build it again without the draft setting. ` +
        `To put this draft up for a look and nothing more, say so in so many words ("${DRAFT_PREVIEW_FLAG}"): it then goes up as a version that can be looked at and can never be made live.`,
    );
  }
  if (word.draft === false && asked) {
    throw new DraftRefused(
      `"${DRAFT_PREVIEW_FLAG}" was said, and this build of site "${site}" is no draft: ` +
        (word.buildJson === 'final' ? `${BUILD_JSON} beside the folder says "draft": false` : `there is no ${BUILD_JSON} beside the folder`) +
        `, and ${noStripWords(word.pageCount)}. So ${happened}. Leave the word out to publish this build; it is meant for a build that is a draft, and for nothing else.`,
    );
  }
  return word.draft === true;
}

// The stop before a switch: a version that is a draft is never made live, by
// "live" or by "back", and no word changes that.
export function refuseDraftSwitch({ site, number, action, how, leadStore = null, linked = false }) {
  const asked = action === 'take-back' ? 'the live site was not taken back to it' : 'it was not made live';
  throw new DraftRefused(
    `Version ${number} of site "${site}" is a draft, and a draft is never made live: ${asked}, and no copy was sent and no switch was asked for. ${how} ${ifLive(leadStore, linked)} ` +
      `To go live, build the site again without the draft setting, publish that build, and make that version live.`,
  );
}
