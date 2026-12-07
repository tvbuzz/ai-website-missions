// The articles a listing or topic page shows, or the case studies their list shows, in order.
export default {
  name: 'itemlist',
  when: (page) => ['listing', 'topic', 'case_studies'].includes(page.kind) && page.items.length > 0,
  build: ({ page, id }) => ({
    '@type': 'ItemList',
    '@id': id.of(page, 'itemlist'),
    numberOfItems: page.items.length,
    itemListElement: page.items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, url: it.url, name: it.title })),
  }),
};
