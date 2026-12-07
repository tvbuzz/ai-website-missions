// The head builder. One function writes the head of every page on every site.
// It emits the union of what the reference site's two kinds of page carry, in
// the reference's order: character set, viewport, icons, title, description,
// canonical, both feeds, licence, Open Graph with site name and image size,
// Twitter card, styles, schema, article times.
import { html, raw, attrs } from './util.js';
import { S } from './strings.js';

export const fullTitle = (page, site) => page.fullTitle || (page.kind === 'home' ? page.title : `${page.title} | ${site.name}`);

// A draft says so in its tab and in the title a shared link shows: a tab or a preview is
// seen without the page, and so without the strip that tells a draft from the site.
export function buildHead(page, site, { css, cssHref, graph, scripts = [], data = {}, coreVersion, draft = false }) {
  const mark = draft ? S.draftTitle : '';
  const title = mark + fullTitle(page, site);
  const img = page.image || site.socialImage;
  const ogTitle = mark + (page.ogTitle || page.title);
  const ogDesc = page.ogDescription || page.description;
  const meta = (name, content) => (content == null ? '' : html`<meta name="${name}" content="${content}">`);
  const prop = (property, content) => (content == null ? '' : html`<meta property="${property}" content="${content}">`);
  // "<" is written as an escape so no text in a brief can close the script element.
  const json = (o) => raw(JSON.stringify(o).replace(/</g, '\\u003c'));

  return html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="${site.icons.svg.url}" type="image/svg+xml">
<link rel="icon" href="${site.icons.png48.url}" sizes="48x48" type="image/png">
<link rel="icon" href="${site.icons.png192.url}" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="${site.icons.apple.url}">
<title>${title}</title>
${meta('description', page.description)}
${page.kind === 'notfound' ? '' : html`<link rel="canonical" href="${page.url}">`}
<link rel="alternate" type="application/rss+xml" title="${site.articles.title} (RSS)" href="${site.urls.rss}">
<link rel="alternate" type="application/feed+json" title="${site.articles.title} (JSON Feed)" href="${site.urls.jsonFeed}">
<link rel="license" href="${site.urls.licence}">
${page.noindex ? meta('robots', 'noindex') : ''}
${meta('generator', `ai-website-core ${coreVersion}`)}
${prop('og:type', page.kind === 'article' ? 'article' : 'website')}
${prop('og:site_name', site.name)}
${prop('og:locale', site.language.replace('-', '_'))}
${prop('og:title', ogTitle)}
${prop('og:description', ogDesc)}
${page.kind === 'notfound' ? '' : prop('og:url', page.url)}
${prop('og:image', img.url)}
${prop('og:image:width', img.width)}
${prop('og:image:height', img.height)}
${prop('og:image:alt', img.alt)}
${meta('twitter:card', 'summary_large_image')}
${meta('twitter:title', ogTitle)}
${meta('twitter:description', ogDesc)}
${meta('twitter:image', img.url)}
${meta('twitter:image:alt', img.alt)}
${page.kind === 'article' ? [prop('article:published_time', page.article.published), prop('article:modified_time', page.modified)] : ''}
${css ? html`<style>${raw(css)}</style>` : ''}
${cssHref ? html`<link rel="stylesheet" href="${cssHref}">` : ''}
<script type="application/ld+json">${json(graph)}</script>
${Object.entries(data).map(([id, o]) => html`<script type="application/json" id="${id}">${json(o)}</script>`)}
${scripts.map((src) => html`<script${attrs({ src, defer: true })}></script>`)}`;
}
