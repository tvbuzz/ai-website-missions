// A case study: an article by the company about one piece of its work.
export default {
  name: 'casestudy',
  when: (page) => page.kind === 'case_study',
  build: ({ page, site, id, ref }) => ({
    '@type': 'Article',
    '@id': id.of(page, 'article'),
    headline: page.title,
    description: page.description,
    url: page.url,
    mainEntityOfPage: ref(id.of(page, 'webpage')),
    inLanguage: site.language,
    dateModified: page.modified,
    author: ref(id.org),
    publisher: ref(id.org),
    about: page.source.facts?.map((f) => f.value),
    image: { '@type': 'ImageObject', url: site.socialImage.url, width: site.socialImage.width, height: site.socialImage.height },
    license: site.urls.licence,
    isAccessibleForFree: true,
    copyrightHolder: ref(id.org),
  }),
};
