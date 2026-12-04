// Reads a folder of static files (a generator's output) into a file list.
//
// The list is sorted, and each entry carries the full SHA-256 of the file (our
// own identity for it, used for the copy we keep and for every byte-for-byte
// check) beside the shorter hash that Cloudflare's upload calls name files by.

import { readdir, readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { contentTypeOf } from './mime.js';
import { assetHash, MAX_FILE_BYTES, SPECIAL_FILES } from './cloudflare-rules.js';
import { sha256Hex } from './record.js';

// A path segment the publisher accepts. Cloudflare's page on the upload calls
// does not say how other characters must be written in the file list, so the
// publisher refuses them rather than guess: a generator controls its own names.
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

export async function readBuild(dir) {
  const top = await lstat(dir).catch(() => null);
  if (!top || !top.isDirectory()) throw new Error(`"${dir}" is not a folder`);

  const files = [];
  const special = {};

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
        await walk(diskPath);
        continue;
      }
      if (!entry.isFile()) throw new Error(`"${diskPath}" is not a regular file`);
      const bytes = await readFile(join(dir, diskPath));
      if (!relative && SPECIAL_FILES.includes(entry.name)) {
        // Read as rules, sent with the settings, not served as a file.
        special[entry.name] = bytes.toString('utf8');
        continue;
      }
      if (!SEGMENT.test(entry.name)) throw new Error(`File name "${diskPath}" has a character the publisher does not accept`);
      if (entry.name.startsWith('.')) {
        throw new Error(`"${diskPath}" is a hidden file. Remove it from the build, or it would be public.`);
      }
      if (bytes.length > MAX_FILE_BYTES) {
        throw new Error(`"${diskPath}" is ${bytes.length} bytes; Cloudflare takes at most ${MAX_FILE_BYTES} a file`);
      }
      const path = `/${diskPath}`;
      files.push({
        path,
        diskPath,
        size: bytes.length,
        sha256: sha256Hex(bytes),
        assetHash: assetHash(bytes, path),
        contentType: contentTypeOf(path),
      });
    }
  }

  await walk('');
  if (files.length === 0) throw new Error(`"${dir}" holds no files`);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, special };
}

// One hash for a whole build: the same files, script and settings give the
// same digest, and nothing else does. "Byte for byte the earlier one" is this
// digest being equal.
export function buildDigest({ files, special = {}, workerSource, shape }) {
  const hash = createHash('sha256');
  hash.update('build-digest-v1\n');
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${file.size}\n`);
  for (const name of Object.keys(special).sort()) hash.update(`special\0${name}\0${sha256Hex(special[name])}\n`);
  hash.update(`worker\0${sha256Hex(workerSource)}\n`);
  hash.update(`shape\0${JSON.stringify([shape.compatibilityDate, shape.htmlHandling, shape.notFoundHandling, shape.handlerPaths])}\n`);
  return hash.digest('hex');
}
