// A folder as one run of bytes, and back: how a site goes to the check
// service and its build comes back (checker.js). No library: each file is
//
//   4 bytes: the length of its path (big-endian), the path in UTF-8,
//   4 bytes: the length of its contents, the contents.
//
// The path is a relative path of plain names joined by "/". Unpacking takes
// nothing else: no "..", no empty or hidden-dot-only name, no link, and no
// more files or bytes than it is told it may.
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[A-Za-z0-9_@+,=-][A-Za-z0-9._@+,=-]{0,199}$/;

export class PackError extends Error {}

export function pack(dir, { extra = [] } = {}) {
  const root = dir == null ? null : path.resolve(dir);
  const parts = [];
  const add = (rel, bytes) => {
    const name = Buffer.from(rel, 'utf8');
    const head = Buffer.alloc(4); head.writeUInt32BE(name.length);
    const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
    parts.push(head, name, size, bytes);
  };
  for (const [rel, bytes] of extra) add(rel, Buffer.from(bytes));
  if (root && fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      if (entry.isSymbolicLink()) throw new PackError(`"${path.relative(root, file)}" is a link`);
      if (!entry.isFile()) continue;
      add(path.relative(root, file).split(path.sep).join('/'), fs.readFileSync(file));
    }
  }
  return Buffer.concat(parts);
}

// Writes the files into dir, which must not exist yet. Returns their paths.
export function unpack(bytes, dir, { maxFiles = 10000, maxBytes = 256 * 1024 * 1024 } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length > maxBytes) throw new PackError('too large');
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: false });
  const names = [];
  let at = 0;
  const take = (n) => { if (at + n > buf.length) throw new PackError('cut short'); const out = buf.subarray(at, at + n); at += n; return out; };
  while (at < buf.length) {
    if (names.length >= maxFiles) throw new PackError('too many files');
    const rel = take(take(4).readUInt32BE(0)).toString('utf8');
    const parts = rel.split('/');
    if (!parts.length || parts.length > 20 || parts.some((p) => !NAME.test(p))) throw new PackError(`"${rel.slice(0, 120)}" is not a name this takes`);
    const contents = take(take(4).readUInt32BE(0));
    const file = path.join(root, ...parts);
    if (!file.startsWith(root + path.sep)) throw new PackError('outside');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents, { flag: 'wx' });
    } catch (e) {
      // A name given twice, or as a file and as a folder: the pack's fault, not the server's.
      if (['EEXIST', 'ENOTDIR', 'EISDIR'].includes(e.code)) throw new PackError(`"${rel.slice(0, 120)}" is given twice, or as a file and a folder`);
      throw e;
    }
    names.push(rel);
  }
  return names;
}
