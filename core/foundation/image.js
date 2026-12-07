// The image helper. Every image states its size, so nothing shifts while the
// page loads; at most one image per page is fetched with high priority; the rest
// wait until the reader scrolls near them.
import { html, attrs, BuildError } from './util.js';

export function createImageHelper(assets, page) {
  page.images = { count: 0, priority: 0 };
  return function img(src, { alt, priority = false, eager = false, sizes = '100vw', cls } = {}) {
    if (alt == null) throw new BuildError(`${page.source?.source || page.path}: the image "${src}" has no alt text (use an empty alt for decoration)`);
    if (/^[a-z]+:|^\/\//i.test(src)) throw new BuildError(`${page.source?.source || page.path}: the image "${src}" is on another host; images are served from the site itself`);
    const rel = src.replace(/^\/?(assets\/)?/, '');
    const set = assets.variants(rel);
    const main = assets.exists(rel) ? assets.file(rel) : set.at(-1);
    if (!main) throw new BuildError(`${page.source?.source || page.path}: the image "${src}" is not in the site's assets folder`);
    const high = priority && page.images.priority === 0;
    if (high) page.images.priority += 1;
    page.images.count += 1;
    return html`<img${attrs({
      src: main.url,
      srcset: set.length > 1 ? set.map((v) => `${v.url} ${v.w}w`).join(', ') : null,
      sizes: set.length > 1 ? sizes : null,
      width: main.width, height: main.height, alt,
      class: cls,
      loading: high || eager ? null : 'lazy',
      decoding: 'async',
      fetchpriority: high ? 'high' : null,
    })}>`;
  };
}
