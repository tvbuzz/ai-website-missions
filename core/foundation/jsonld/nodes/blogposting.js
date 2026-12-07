// An article.
export default {
  name: 'blogposting',
  when: (page) => page.kind === 'article',
  build: ({ page, site, id, ref }) => {
    const a = page.article;
    const image = page.image || site.socialImage; // an article with no image of its own takes the site's
    return {
      '@type': 'BlogPosting',
      '@id': id.of(page, 'article'),
      headline: page.title,
      description: page.description,
      url: page.url,
      mainEntityOfPage: ref(id.of(page, 'webpage')),
      inLanguage: site.language,
      datePublished: a.published,
      dateModified: page.modified,
      author: a.author ? ref(id.person(a.author.id)) : ref(site.team ? id.team : id.org),
      publisher: ref(id.org),
      isPartOf: ref(id.blog),
      articleSection: a.topics.map((t) => t.name),
      image: image && { '@type': 'ImageObject', url: image.url, width: image.width, height: image.height },
      wordCount: a.words,
      // Not named as the licence while the settings say that the company has not agreed to it.
      license: site.termsWait ? undefined : site.urls.licence,
      isAccessibleForFree: true,
      copyrightHolder: ref(id.org),
      copyrightYear: Number(a.published.slice(0, 4)),
    };
  },
};
