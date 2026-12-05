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
const TEXT_ONLY = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
const isLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

function textOf(bytes) {
  if (typeof bytes === 'string') return bytes;
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Read one byte to one character: tags and attribute names are plain ASCII
  // in every encoding a page is served in. A page in UTF-16 or UTF-32 has
  // empty bytes between them, which are taken out.
  const text = buffer.toString('latin1');
  return text.includes('\0') ? text.replaceAll('\0', '') : text;
}

// Whether a page holds an element that carries the attribute data-draft: the
// draft strip. The page is read tag by tag, as a browser reads it, in one
// pass: the words "data-draft" in a text, in a comment, in a script or a
// style sheet, or inside another attribute's value are not the attribute.
// HTML reads tag and attribute names without regard to case.
export function carriesDraftStrip(bytes) {
  const text = textOf(bytes);
  const end = text.length;
  let at = 0;
  while (at < end) {
    const open = text.indexOf('<', at);
    if (open === -1) return false;
    if (text.startsWith('<!--', open)) {
      const close = text.indexOf('-->', open + 4);
      if (close === -1) return false;
      at = close + 3;
      continue;
    }
    if (!isLetter(text.charCodeAt(open + 1))) {
      at = open + 1;
      continue;
    }
    // The tag's name, then its attributes up to the ">" that ends the tag.
    let here = open + 1;
    while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '/' && text[here] !== '>') here += 1;
    const tag = text.slice(open + 1, here).toLowerCase();
    while (here < end && text[here] !== '>') {
      if (isSpace(text.charCodeAt(here)) || text[here] === '/') {
        here += 1;
        continue;
      }
      let nameEnd = here + 1;
      while (nameEnd < end && !isSpace(text.charCodeAt(nameEnd)) && text[nameEnd] !== '=' && text[nameEnd] !== '/' && text[nameEnd] !== '>') nameEnd += 1;
      if (text.slice(here, nameEnd).toLowerCase() === DRAFT_ATTRIBUTE) return true;
      here = nameEnd;
      while (here < end && isSpace(text.charCodeAt(here))) here += 1;
      if (text[here] !== '=') continue;
      here += 1;
      while (here < end && isSpace(text.charCodeAt(here))) here += 1;
      if (text[here] === '"' || text[here] === "'") {
        const close = text.indexOf(text[here], here + 1);
        if (close === -1) return false;
        here = close + 1;
      } else {
        while (here < end && !isSpace(text.charCodeAt(here)) && text[here] !== '>') here += 1;
      }
    }
    at = here + 1;
    if (TEXT_ONLY.has(tag)) {
      // Up to the tag that closes it; with none, the rest of the page is its text.
      const closing = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
      closing.lastIndex = at;
      const found = closing.exec(text);
      if (!found) return false;
      at = found.index;
    }
  }
  return false;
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
// lead store, for a site that has one.
const ifLive = (leadStore) =>
  'Live, a draft would show its draft strip to every visitor, keep search engines out and show proof that nobody has confirmed' +
  (leadStore ? `, and its form would reach the real lead store "${leadStore}".` : '.');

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
export function refuseDraftSwitch({ site, number, action, how, leadStore = null }) {
  const asked = action === 'take-back' ? 'the live site was not taken back to it' : 'it was not made live';
  throw new DraftRefused(
    `Version ${number} of site "${site}" is a draft, and a draft is never made live: ${asked}, and no copy was sent and no switch was asked for. ${how} ${ifLive(leadStore)} ` +
      `To go live, build the site again without the draft setting, publish that build, and make that version live.`,
  );
}
