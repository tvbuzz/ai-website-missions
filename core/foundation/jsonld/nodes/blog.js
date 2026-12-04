// The collection of articles. Full on the listing, slim on an article so the article's "part of" resolves.
export default {
  name: 'blog',
  when: (page) => page.kind === 'article' || (page.kind === 'listing'),
  build: ({ page, site, id, ref }) => ({
    '@type': 'Blog',
    '@id': id.blog,
    name: site.articles.title,
    url: site.articles.url,
    description: page.kind === 'listing' ? site.articles.description : undefined,
    inLanguage: page.kind === 'listing' ? site.language : undefined,
    publisher: ref(id.org),
  }),
};
