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
    // From the page's own "date" line only; left out when the company has given none (the build warns).
    datePublished: page.caseStudy?.published || undefined,
    dateModified: page.modified,
    // The person the page's author line names; without one, the business, as before.
    author: page.caseStudy?.author ? ref(id.person(page.caseStudy.author.id)) : ref(id.org),
    publisher: ref(id.org),
    image: { '@type': 'ImageObject', url: site.socialImage.url, width: site.socialImage.width, height: site.socialImage.height },
    license: site.termsWait ? undefined : site.urls.licence,
    isAccessibleForFree: true,
    copyrightHolder: ref(id.org),
  }),
};
