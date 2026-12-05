// The organisation behind the site. On every page.
export default {
  name: 'organization',
  build: ({ site, id }) => ({
    '@type': 'Organization',
    '@id': id.org,
    name: site.name,
    legalName: site.legalName,
    url: `${site.origin}/`,
    description: site.oneLiner,
    foundingDate: site.since,
    logo: site.logo && { '@type': 'ImageObject', url: site.logo.url, width: site.logo.width, height: site.logo.height },
    email: site.email,
    telephone: site.telephone,
    address: site.address && {
      '@type': 'PostalAddress',
      streetAddress: site.address.street,
      addressLocality: site.address.locality,
      addressRegion: site.address.region,
      postalCode: site.address.postal_code,
      addressCountry: site.address.country,
    },
    areaServed: site.areaServed,
    sameAs: site.sameAs,
    contactPoint: site.urls.contact && { '@type': 'ContactPoint', contactType: site.contactType, url: site.urls.contact, email: site.email, telephone: site.telephone },
  }),
};
