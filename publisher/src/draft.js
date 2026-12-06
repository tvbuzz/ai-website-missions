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
const holdsDraftElement = (text) => readTags(text, (found) => !found.closing && found.attributes.some(([name]) => name === DRAFT_ATTRIBUTE));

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

export function carriesDraftStrip(bytes) {
  const text = textOf(bytes);
  if (holdsDraftElement(text)) return true;
  const wide = utf16Of(bytes);
  if (wide !== null && holdsDraftElement(wide)) return true;
  return text.includes('\0') && holdsDraftElement(text.replaceAll('\0', ''));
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
  if (said.draft === true) return { word: 'draft', path };
  if (said.draft === false) return { word: 'final', path };
  return unreadable(said.draft === undefined ? 'does not say "draft": true or false' : 'says something other than true or false for "draft"');
}

// Puts the two together. draftPages: the pages of the build that carry the
// draft strip (readBuild finds them while it reads the files). pageCount: how
// many pages the build has.
//
//   draft      true, false, or null when nobody can tell (build.json is there
//              and unreadable, and no page carries the strip)
//   buildJson  what build.json said: 'none', 'draft', 'final' or 'unreadable'
//   reasons    what marks it, in words, for the refusal and the notes
export async function draftWordOf({ buildDir, draftPages, pageCount }) {
  const said = await readBuildJson(buildDir);
  const reasons = [];
  if (said.word === 'draft') reasons.push(`${BUILD_JSON} beside the folder says "draft": true`);
  if (draftPages.length > 0) {
    const named = draftPages.slice(0, 3).join(', ');
    const more = draftPages.length > 3 ? ` and ${draftPages.length - 3} more` : '';
    const all = draftPages.length === pageCount ? (pageCount === 1 ? 'its one page carries' : `all ${pageCount} of its pages carry`) : `${draftPages.length} of its ${pageCount} pages carry`;
    reasons.push(`${all} the draft strip (${named}${more})`);
    if (said.word === 'final') {
      reasons.push(`${BUILD_JSON} beside the folder says "draft": false all the same, so that file was changed by hand or belongs to another build`);
    }
  }
  if (said.word === 'unreadable') reasons.push(`${BUILD_JSON} beside the folder ${said.why}`);
  const marked = said.word === 'draft' || draftPages.length > 0;
  return {
    draft: marked ? true : said.word === 'unreadable' ? null : false,
    buildJson: said.word,
    buildJsonPath: said.path ?? null,
    buildJsonWhy: said.why ?? null,
    draftPages,
    pageCount,
    reasons,
  };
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
