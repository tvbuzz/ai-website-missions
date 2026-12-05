// Where the page sits. The same trail is shown on the page.
export default {
  name: 'breadcrumb',
  when: (page) => page.breadcrumbs.length > 1,
  build: ({ page, id }) => ({
    '@type': 'BreadcrumbList',
    '@id': id.of(page, 'breadcrumb'),
    itemListElement: page.breadcrumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url })),
  }),
};
