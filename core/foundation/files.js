// Reading and writing inside one site's folder, and nowhere else.
//
// A site's files are the files in its folder. A shortcut there (a symbolic
// link) points somewhere else on the machine: at a system file, or at another
// client's folder. Following one would publish that file on this client's
// site, so a link anywhere under the folder stops the build, by name. So does
// anything that is not a plain file (a pipe would hang the build).
//
// The site folder itself may be reached through a link: that is the
// operator's own choice of where sites live. Everything below it must be real.
import fs from 'node:fs';
import path from 'node:path';
import { BuildError } from './util.js';

const NOFOLLOW = fs.constants.O_NOFOLLOW || 0; // not on Windows; the walk below still refuses a link there
const NONBLOCK = fs.constants.O_NONBLOCK || 0; // a pipe put in a file's place between the look and the open must not hold the build

// A second name for a file that lives somewhere else (a hard link) cannot be told from the
// file itself, except by counting its names. A site's files have one name each.
const oneName = (st, rel) => { if (st.nlink > 1) throw new BuildError(`${rel} has another name somewhere else on this machine (a hard link). A site is built only from files of its own; copy the file in`); };

export const siteRoot = (dir) => {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) throw new BuildError(`There is no site folder at ${abs}`);
  return fs.realpathSync(abs);
};

const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };

// Every folder on the way from the site folder down to `rel`, and `rel` itself:
// none may be a link. Returns the full path. `rel` uses forward slashes or the
// machine's own separator; it may not climb out.
export function pathInside(root, rel, { what = 'file' } = {}) {
  const parts = String(rel).split(/[\\/]+/).filter((s) => s && s !== '.');
  if ((!parts.length && what !== 'folder') || parts.includes('..') || path.isAbsolute(String(rel))) throw new BuildError(`The ${what} "${rel}" is not inside the site's folder`);
  let at = root;
  for (const part of parts) {
    at = path.join(at, part);
    const st = lstat(at);
    if (!st) break; // not there yet: nothing to follow
    if (st.isSymbolicLink()) throw new BuildError(`${path.relative(root, at)} is a shortcut (a symbolic link). A site is built only from files that are in its own folder; copy the file in, or remove the link`);
  }
  return path.join(root, ...parts);
}

export function existsInside(root, rel) {
  const st = lstat(pathInside(root, rel));
  return Boolean(st && st.isFile());
}

// The bytes of one plain file of the site. A link, a folder, a pipe or a device is refused.
export function readInside(root, rel, encoding) {
  const file = pathInside(root, rel);
  const st = lstat(file);
  if (!st) throw new BuildError(`${rel} is missing in ${root}`);
  if (!st.isFile()) throw new BuildError(`${rel} is not a plain file`);
  oneName(st, rel);
  const real = fs.realpathSync(file);
  if (real !== file && !real.startsWith(root + path.sep)) throw new BuildError(`${rel} leads outside the site's folder`);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (e) {
    throw new BuildError(`${rel} could not be opened as a plain file (${e.code || e.message})`);
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new BuildError(`${rel} is not a plain file`); // what was opened, not what was looked at
    const buf = fs.readFileSync(fd);
    return encoding ? buf.toString(encoding) : buf;
  } finally { fs.closeSync(fd); }
}

// The names in one folder of the site, sorted. A missing folder is an empty one.
// Each entry is { name, rel, dir } and none is a link.
export function listInside(root, relDir) {
  const dir = pathInside(root, relDir, { what: 'folder' });
  const st = lstat(dir);
  if (!st) return [];
  if (!st.isDirectory()) throw new BuildError(`${relDir} is not a folder`);
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map((e) => {
    const rel = path.posix.join(String(relDir).split(path.sep).join('/'), e.name).replace(/^\.\//, '');
    if (e.isSymbolicLink()) throw new BuildError(`${rel} is a shortcut (a symbolic link). A site is built only from files that are in its own folder; copy the file in, or remove the link`);
    if (!e.isDirectory() && !e.isFile()) throw new BuildError(`${rel} is not a plain file`);
    if (e.isFile()) { const one = lstat(path.join(dir, e.name)); if (one) oneName(one, rel); }
    return { name: e.name, rel, dir: e.isDirectory() };
  });
}

// Writes one file of the site (the image script does). Never through a link:
// a link named like a picture would otherwise overwrite the file it points at.
export function writeInside(root, rel, data) {
  const file = pathInside(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  pathInside(root, rel); // again, now that the folders exist
  const before = lstat(file);
  if (before) { if (!before.isFile()) throw new BuildError(`${rel} is not a plain file`); oneName(before, rel); }
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | NOFOLLOW, 0o644);
  } catch (e) {
    throw new BuildError(`${rel} could not be written as a plain file (${e.code || e.message})`);
  }
  try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
  return file;
}
