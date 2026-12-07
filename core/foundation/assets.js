// Files a site ships beside its pages. Every file gets its content hash in its
// name, so it can be cached for a year and a new build can never serve a stale one.
import path from 'node:path';
import { imageSize } from 'image-size';
import { hash, BuildError } from './util.js';
import { siteRoot, readInside, existsInside, listInside } from './files.js';
import { cleanSvg, LogoError } from './logo.js';

const IMAGE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

// A name inside the assets folder: forward slashes, no climbing, nothing a shell or a pattern would read.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function createAssets(siteDir) {
  const site = siteRoot(siteDir);
  const out = new Map();   // served path -> Buffer
  const cache = new Map(); // source path -> record

  const named = (rel) => typeof rel === 'string' && NAME.test(rel) && !rel.split('/').includes('..');
  const exists = (rel) => named(rel) && existsInside(site, `assets/${rel}`);

  function file(rel) {
    if (cache.has(rel)) return cache.get(rel);
    if (!named(rel)) throw new BuildError(`The asset "${rel}" is not in the site's assets folder (a name there is letters, digits, dots, hyphens and underscores, in folders)`);
    // A link is refused by name inside existsInside and readInside; a missing file is said to be missing.
    if (!exists(rel)) throw new BuildError(`The asset "${rel}" is not in the site's assets folder`);
    let buf = readInside(site, `assets/${rel}`);
    const ext = path.extname(rel);
    if (!ext) { const e = new BuildError(`The asset "${rel}" has no ending (such as .svg or .pdf), so a browser could not tell what it is`); e.unplaced = true; throw e; }
    // An SVG is served from the site's own address, where a script in it would run as the site's
    // own if the file were opened by itself: one that is not a plain drawing stops the build, and
    // what is served is the copy the check wrote from what it read, never the file as it was, so
    // nothing the reading dropped (an editor's notes, a prefixed element) reaches a browser.
    if (ext.toLowerCase() === '.svg') {
      try { buf = Buffer.from(cleanSvg(buf.toString('utf8'))); } catch (e) {
        if (!(e instanceof LogoError)) throw e;
        throw new BuildError(`The image "${rel}" can't be served: ${e.message.replace(/^This SVG can't be used as a logo: /, '')}`);
      }
    }
    const url = `/assets/${rel.slice(0, -ext.length)}.${hash(buf, 8)}${ext.toLowerCase()}`;
    const rec = { url, bytes: buf.length };
    if (IMAGE.test(rel)) {
      let size;
      try { size = imageSize(buf); } catch { size = {}; }
      // A camera's photo may be stored on its side with a note to turn it (EXIF orientation 5 to 8);
      // a browser shows it turned, so its stated width and height are those of the turned picture.
      const turned = size.orientation >= 5 && size.orientation <= 8;
      const { width, height } = turned ? { width: size.height, height: size.width } : size;
      if (!width || !height) throw new BuildError(`The image "${rel}" does not state its size`);
      Object.assign(rec, { width: Math.round(width), height: Math.round(height) });
    }
    out.set(url, buf);
    cache.set(rel, rec);
    return rec;
  }

  // Smaller copies of an image, found by name: photo.jpg has photo-640w.jpg, photo-1280w.jpg beside it.
  // Names are compared as plain text. (A pattern built from the name could be made to run for hours.)
  function variants(rel) {
    if (!named(rel)) return [];
    const ext = path.posix.extname(rel);
    const base = path.posix.basename(rel, ext).replace(/-\d+w$/, '');
    const dir = path.posix.dirname(rel);
    const width = (n) => {
      if (!n.startsWith(`${base}-`) || !n.endsWith(`w${ext}`)) return null;
      const digits = n.slice(base.length + 1, n.length - ext.length - 1);
      return /^\d{1,6}$/.test(digits) ? Number(digits) : null;
    };
    return listInside(site, path.posix.join('assets', dir))
      .filter((e) => !e.dir && width(e.name) !== null)
      .map((e) => ({ ...file(path.posix.join(dir, e.name)), w: width(e.name) }))
      .sort((a, b) => a.w - b.w);
  }

  function generated(name, content) {
    const ext = path.extname(name);
    const url = `/assets/${name.slice(0, -ext.length)}.${hash(content, 8)}${ext}`;
    out.set(url, Buffer.from(content));
    return url;
  }

  return { file, variants, generated, exists, out };
}
