// JSON Feed 1.1, the same items as the RSS feed.
import { absolutize } from '../util.js';
import { S } from '../strings.js';

// A draft says so in the feed's title, like the RSS feed.
export function jsonFeed(site, articles, { draft = false } = {}) {
  const items = articles.slice(0, site.articles.feedItems);
  return `${JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: `${draft ? S.draftTitle : ''}${site.name}: ${site.articles.title}`,
    home_page_url: site.articles.url,
    feed_url: site.urls.jsonFeed,
    description: site.articles.description,
    language: site.language,
    icon: site.origin + site.icons.png192.url, // full addresses: a feed is read far from the site
    favicon: site.origin + site.icons.png48.url,
    authors: [{ name: site.team?.name || site.name, url: site.urls.standards }],
    items: items.map((a) => ({
      id: a.url,
      url: a.url,
      title: a.title,
      summary: a.description,
      content_html: absolutize(a.article.feedHtml, site.origin),
      image: (a.image || site.socialImage).url,
      date_published: a.article.published,
      date_modified: a.modified,
      authors: [{ name: a.article.byline, url: a.article.author ? (a.article.author.written ? a.article.author.url : site.urls.about) : undefined }],
      tags: a.article.topics.map((t) => t.name),
    })),
  }, null, 1)}\n`;
}
