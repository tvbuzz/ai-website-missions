// The page. Its type follows the kind of page; its links to other nodes follow what the page holds.
const TYPE = { about: 'AboutPage', contact: 'ContactPage', listing: 'CollectionPage', topic: 'CollectionPage', case_studies: 'CollectionPage' };
const MAIN = { service: 'service', listing: 'itemlist', topic: 'itemlist', case_studies: 'itemlist', article: 'article', case_study: 'article' };

export default {
  name: 'webpage',
  when: (page) => page.kind !== 'notfound',
  build: ({ page, site, id, ref }) => ({
    '@type': TYPE[page.kind] || 'WebPage',
    '@id': id.of(page, 'webpage'),
    url: page.url,
    name: page.title,
    description: page.description,
    inLanguage: site.language,
    isPartOf: ref(id.site),
    publisher: ref(id.org),
    about: page.kind === 'home' || page.kind === 'about' ? ref(id.org) : undefined,
    dateModified: page.modified,
    primaryImageOfPage: page.image && { '@type': 'ImageObject', url: page.image.url, width: page.image.width, height: page.image.height },
    breadcrumb: page.breadcrumbs.length > 1 ? ref(id.of(page, 'breadcrumb')) : undefined,
    // A listing with nothing in it yet has no list to point at.
    mainEntity: MAIN[page.kind] && !(MAIN[page.kind] === 'itemlist' && !page.items.length) ? ref(id.of(page, MAIN[page.kind])) : undefined,
    reviewedBy: page.article?.reviewer ? ref(id.person(page.article.reviewer.id)) : undefined,
  }),
};
