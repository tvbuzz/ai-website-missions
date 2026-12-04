// The editorial team, as the author of articles no one person signs.
export default {
  name: 'team',
  when: (page, site) => page.kind === 'article' && !page.article.author && Boolean(site.team),
  build: ({ site, id, ref }) => ({
    '@type': 'Organization',
    '@id': id.team,
    name: site.team.name,
    description: site.team.description,
    url: site.urls.standards,
    parentOrganization: ref(id.org),
    publishingPrinciples: site.urls.standards,
  }),
};
