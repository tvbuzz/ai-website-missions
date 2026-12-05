// RSS 2.0, newest first, with the full text of every item.
import { esc, rfc822, absolutize } from '../util.js';
import { MARK } from '../unconfirmed.js';
import { S } from '../strings.js';

const cdata = (s) => `<![CDATA[${String(s).replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;

// A draft says so in the feed's title, as every page does in its tab title: a feed is read
// far from the page and its draft strip.
export function rss(site, articles, { draft = false } = {}) {
  const items = articles.slice(0, site.articles.feedItems);
  const newest = items.reduce((m, a) => (a.modified > m ? a.modified : m), items[0]?.modified || site.articles.updated);
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>${esc(`${draft ? S.draftTitle : ''}${site.name}: ${site.articles.title}`)}</title>
<link>${esc(site.articles.url)}</link>
<description>${esc(site.articles.description)}</description>
<language>${esc(site.language)}</language>
<copyright>${esc(`Copyright ${site.name}. Terms of reuse: ${site.urls.licence}${site.termsWait ? MARK : ''}`)}</copyright>
<lastBuildDate>${rfc822(newest)}</lastBuildDate>
<atom:link href="${esc(site.urls.rss)}" rel="self" type="application/rss+xml"/>
<atom:link href="${esc(site.urls.licence)}" rel="license"/>
${items.map((a) => `<item>
<title>${esc(a.title)}</title>
<link>${esc(a.url)}</link>
<guid isPermaLink="true">${esc(a.url)}</guid>
<pubDate>${rfc822(a.article.published)}</pubDate>
<dc:creator>${esc(a.article.byline)}</dc:creator>
${a.article.topics.map((t) => `<category>${esc(t.name)}</category>`).join('\n')}
<description>${esc(a.description)}</description>
<content:encoded>${cdata(absolutize(a.article.feedHtml, site.origin))}</content:encoded>
</item>`).join('\n')}
</channel>
</rss>
`;
}
