// One sitemap, every page that may be indexed, each with the day it last changed.
import { esc, isoDay } from '../util.js';

export function sitemap(pages) {
  const rows = pages.filter((p) => !p.noindex).map((p) => `<url><loc>${esc(p.url)}</loc><lastmod>${isoDay(p.modified)}</lastmod></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`;
}
