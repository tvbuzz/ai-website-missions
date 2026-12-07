// Reads a folder of static files (a generator's output) into a file list.
//
// The list is sorted, and each entry carries the full SHA-256 of the file (our
// own identity for it, used for the copy we keep and for every byte-for-byte
// check) beside the shorter hash that Cloudflare's upload calls name files by.

import { readdir, lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { contentTypeOf } from './mime.js';
import { assetHash, MAX_FILE_BYTES, MAX_RULE_FILE_BYTES, SPECIAL_FILES } from './cloudflare-rules.js';
import { sha256Hex } from './record.js';
import { headersUnread, isPage, readingOf, readPage, readXmlFile } from './draft.js';
import { formDigestLine, postTargetsOf } from './form-options.js';

// A path segment the publisher accepts. Cloudflare's page on the upload calls
// does not say how other characters must be written in the file list, so the
// publisher refuses them rather than guess: a generator controls its own names.
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

// Names that are almost never meant to be public. Everything in the folder is
// published, and this short list cannot know what is private: it only stops
// the commonest slips (a project's own files, keys, dumps, editor leftovers).
// The dry run lists every file that would go up.
const PRIVATE_FOLDERS = new Set(['node_modules']);
const PRIVATE_FILES = new Set([
  'env',
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc',
  'package.json',
  'package-lock.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);
const PRIVATE_ENDINGS = ['.pem', '.key', '.p12', '.pfx', '.sql', '.sqlite', '.bak', '.swp', '.orig', '~'];

export function looksPrivate(name) {
  const lower = name.toLowerCase();
  return PRIVATE_FILES.has(lower) || PRIVATE_ENDINGS.some((ending) => lower.endsWith(ending));
}

// Reads one file of the build. The file is opened without following a link,
// and everything is then asked of the open file, so a file swapped for a link
// between the listing and the read is refused, not followed. Its size is
// looked at before a byte is read.
async function readRegularFile(path, diskPath, limit, limitWords) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (error.code === 'ELOOP' || error.code === 'EMLINK') throw new Error(`"${diskPath}" is a link. A build must hold real files only.`);
    throw error;
  }
  try {
    const found = await handle.stat();
    if (!found.isFile()) throw new Error(`"${diskPath}" is not a regular file`);
    // A second name for the same file may lie outside the folder.
    if (found.nlink > 1) {
      throw new Error(`"${diskPath}" is a hard link: the same file has another name somewhere. A build must hold files of its own; copy it.`);
    }
    if (found.size > limit) throw new Error(`"${diskPath}" is ${found.size} bytes; ${limitWords}`);
    const bytes = await handle.readFile();
    if (bytes.length > limit) throw new Error(`"${diskPath}" is ${bytes.length} bytes; ${limitWords}`);
    return bytes;
  } finally {
    await handle.close();
  }
}

// maxFiles: stop as soon as the folder holds more files than a version takes,
// before reading the rest. tooMany: the words that say whose limit it is.
//
// Beside the file list it answers which pages carry the generator's draft
// strip (draft.js), found in the same bytes that are hashed here. The copy
// that is kept and every upload are held to that hash, so what was looked at
// for the strip is what is saved and sent.
//
// And, from the same bytes, where the build's forms post to on the site's own
// host (form-options.js): posts maps each such address to the pages that hold
// a form for it, and origins each such page to the origin its canonical
// address names, or null. htmlHandling: the site's, which says each page's own address,
// that a form's relative address is read against.
export async function readBuild(dir, { maxFiles = Infinity, tooMany = 'that is more than a version takes', htmlHandling = 'auto-trailing-slash' } = {}) {
  const top = await lstat(dir).catch(() => null);
  if (!top || !top.isDirectory()) throw new Error(`"${dir}" is not a folder`);

  const files = [];
  const special = {};
  const draftPages = [];
  const draftDocuments = [];
  const unread = [];
  const posts = new Map();
  const origins = new Map();
  let pageCount = 0;

  async function walk(relative) {
    const entries = await readdir(join(dir, relative), { withFileTypes: true });
    for (const entry of entries) {
      const diskPath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        throw new Error(`"${diskPath}" is a link. A build must hold real files only.`);
      }
      if (entry.isDirectory()) {
        if (!SEGMENT.test(entry.name)) throw new Error(`Folder name "${diskPath}" has a character the publisher does not accept`);
        // A hidden folder (".git", ".cache") would be public. The one a site
        // needs is ".well-known" at the top.
        if (entry.name.startsWith('.') && diskPath !== '.well-known') {
          throw new Error(`"${diskPath}" is a hidden folder. Remove it from the build, or it would be public.`);
        }
        if (PRIVATE_FOLDERS.has(entry.name.toLowerCase())) {
          throw new Error(`"${diskPath}" is a folder that is not meant to be public. Remove it from the build, or it would be published.`);
        }
        await walk(diskPath);
        continue;
      }
      if (!entry.isFile()) throw new Error(`"${diskPath}" is not a regular file`);
      if (!relative && SPECIAL_FILES.includes(entry.name)) {
        // Read as rules, sent with the settings, not served as a file.
        const rules = await readRegularFile(join(dir, diskPath), diskPath, MAX_RULE_FILE_BYTES, `a rule file of more than ${MAX_RULE_FILE_BYTES} is not one Cloudflare would take`);
        special[entry.name] = rules.toString('utf8');
        continue;
      }
      if (!SEGMENT.test(entry.name)) throw new Error(`File name "${diskPath}" has a character the publisher does not accept`);
      if (entry.name.startsWith('.')) {
        throw new Error(`"${diskPath}" is a hidden file. Remove it from the build, or it would be public.`);
      }
      if (looksPrivate(entry.name)) {
        throw new Error(`"${diskPath}" has a name that is not meant to be public. Remove it from the build, or it would be published.`);
      }
      if (files.length >= maxFiles) throw new Error(`The build has more than ${maxFiles} files; ${tooMany}`);
      const bytes = await readRegularFile(join(dir, diskPath), diskPath, MAX_FILE_BYTES, `Cloudflare takes at most ${MAX_FILE_BYTES} a file`);
      const path = `/${diskPath}`;
      const contentType = contentTypeOf(path);
      if (!isPage(path) && readingOf(contentType) === 'xml') {
        // A drawing, a feed or any other file a browser builds a page of
        // elements from as XML (draft.js).
        const read = readXmlFile(bytes);
        if (read.strip) draftDocuments.push(path);
        else if (read.why) unread.push({ path, why: read.why });
      }
      if (isPage(path)) {
        pageCount += 1;
        // A page with the strip is a draft; one with a frame whose page the
        // check does not read cannot be vouched for (draft.js, framedWhy).
        const read = readPage(bytes);
        if (read.strip) draftPages.push(path);
        else if (read.why) unread.push({ path, why: read.why });
        const found = postTargetsOf(bytes, path, htmlHandling);
        for (const target of found.paths) {
          if (!posts.has(target)) posts.set(target, []);
          posts.get(target).push(path);
        }
        if (found.paths.length > 0) origins.set(path, found.canonical);
      }
      files.push({
        path,
        diskPath,
        size: bytes.length,
        sha256: sha256Hex(bytes),
        assetHash: assetHash(bytes, path),
        contentType,
      });
    }
  }

  await walk('');
  if (files.length === 0) throw new Error(`"${dir}" holds no files`);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  draftPages.sort();
  draftDocuments.sort();
  unread.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // A _headers file that could change how a browser reads a file is named
  // first: it may stand for every file of the build.
  if (special._headers !== undefined) unread.unshift(...headersUnread(special._headers).map((why) => ({ path: '/_headers', why })));
  for (const pages of posts.values()) pages.sort();
  return { files, special, draftPages, pageCount, draftDocuments, unread, posts, origins };
}

// One hash for a whole build: the same files, script and settings give the
// same digest, and nothing else does. "Byte for byte the earlier one" is this
// digest being equal.
export function buildDigest({ files, special = {}, workerSource, shape, draft = false, offers = null }) {
  const hash = createHash('sha256');
  hash.update('build-digest-v1\n');
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${file.size}\n`);
  for (const name of Object.keys(special).sort()) hash.update(`special\0${name}\0${sha256Hex(special[name])}\n`);
  hash.update(`worker\0${sha256Hex(workerSource)}\n`);
  hash.update(`shape\0${JSON.stringify([shape.compatibilityDate, shape.htmlHandling, shape.notFoundHandling, shape.handlerPaths])}\n`);
  // Which lead store a version is linked to is part of what it is. The line is
  // there only for a site that names one, so every digest made before the link
  // existed still holds. The store's token is no part of any digest: the
  // publisher never has it.
  if (shape.leadStore) hash.update(`lead-store\0${shape.leadStore.service}\n`);
  // The form's options too, for a site that names any: a change of option is
  // a new version. Without them the digest is what it was.
  if (shape.form) hash.update(`form\0${formDigestLine(shape.form)}\n`);
  // Whether a version went up as a draft, for a look only, is part of what it
  // is too: the same files sent once as a draft and once as a build to publish
  // are two versions. The line is there only for a draft, so every other
  // digest is what it was.
  if (draft === true) hash.update('draft\n');
  // The site's offers as its build lists them, for a site with a lead store
  // (offers.js): "live" holds the store's list to them, so they are part of
  // what the version is, and a change of offers is a new version. The line is
  // there only where a version keeps such a list, so every other digest is
  // what it was.
  if (Array.isArray(offers)) hash.update(`offers\0${JSON.stringify(offers)}\n`);
  return hash.digest('hex');
}
