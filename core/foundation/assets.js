// Files a site ships beside its pages. Every file gets its content hash in its
// name, so it can be cached for a year and a new build can never serve a stale one.
import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from 'image-size';
import { hash, BuildError } from './util.js';

const IMAGE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

export function createAssets(siteDir) {
  const root = path.join(siteDir, 'assets');
  const out = new Map();   // served path -> Buffer
  const cache = new Map(); // source path -> record

  const inside = (p) => p === root || p.startsWith(root + path.sep);

  function file(rel) {
    if (cache.has(rel)) return cache.get(rel);
    const src = path.join(root, rel);
    if (!src.startsWith(root + path.sep) || !fs.existsSync(src)) throw new BuildError(`The asset "${rel}" is not in the site's assets folder`);
    const buf = fs.readFileSync(src);
    const ext = path.extname(rel);
    const url = `/assets/${rel.slice(0, -ext.length)}.${hash(buf, 8)}${ext.toLowerCase()}`;
    const rec = { url, bytes: buf.length };
    if (IMAGE.test(rel)) {
      const { width, height } = imageSize(buf);
      if (!width || !height) throw new BuildError(`The image "${rel}" does not state its size`);
      Object.assign(rec, { width: Math.round(width), height: Math.round(height) });
    }
    out.set(url, buf);
    cache.set(rel, rec);
    return rec;
  }

  // Smaller copies of an image, found by name: photo.jpg has photo-640w.jpg, photo-1280w.jpg beside it.
  function variants(rel) {
    const ext = path.extname(rel);
    const base = path.basename(rel, ext).replace(/-\d+w$/, '');
    const dir = path.dirname(rel);
    const folder = path.join(root, dir);
    if (!inside(folder) || !fs.existsSync(folder)) return [];
    return fs.readdirSync(folder)
      .map((n) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)w${ext}$`).exec(n))
      .filter(Boolean)
      .map((m) => ({ ...file(path.posix.join(dir, m[0])), w: Number(m[1]) }))
      .sort((a, b) => a.w - b.w);
  }

  function generated(name, content) {
    const ext = path.extname(name);
    const url = `/assets/${name.slice(0, -ext.length)}.${hash(content, 8)}${ext}`;
    out.set(url, Buffer.from(content));
    return url;
  }

  const exists = (rel) => inside(path.join(root, rel)) && fs.existsSync(path.join(root, rel));
  return { file, variants, generated, exists, out };
}
