// What the business sells, on a service or product page.
export default {
  name: 'service',
  when: (page) => page.kind === 'service',
  build: ({ page, site, id, ref }) => ({
    '@type': 'Service',
    '@id': id.of(page, 'service'),
    name: page.service.name,
    serviceType: page.service.type || page.service.name,
    description: page.service.description || page.description,
    url: page.url,
    provider: ref(id.org),
    areaServed: site.areaServed,
  }),
};
