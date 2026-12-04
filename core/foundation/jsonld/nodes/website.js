// The site itself. On every page.
export default {
  name: 'website',
  build: ({ site, id, ref }) => ({
    '@type': 'WebSite',
    '@id': id.site,
    name: site.name,
    url: `${site.origin}/`,
    description: site.oneLiner,
    inLanguage: site.language,
    publisher: ref(id.org),
  }),
};
