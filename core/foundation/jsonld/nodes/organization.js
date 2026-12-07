// The organisation behind the site. On every page. Its type is the kind of business the
// settings name (a Restaurant, a LegalService), or Organization; a business that people come
// to carries its opening hours.
export default {
  name: 'organization',
  build: ({ site, id }) => ({
    '@type': site.kind || 'Organization',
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
    openingHoursSpecification: site.openingHours?.length ? site.openingHours.map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: h.days, opens: h.opens, closes: h.closes })) : undefined,
    areaServed: site.areaServed,
    sameAs: site.sameAs,
    award: site.awards?.length ? site.awards : undefined,
    hasCredential: site.credentials?.length ? site.credentials.map((c) => ({ '@type': 'EducationalOccupationalCredential', name: c.name, credentialCategory: 'certification', url: c.url })) : undefined,
    contactPoint: site.urls.contact && { '@type': 'ContactPoint', contactType: site.contactType, url: site.urls.contact, email: site.email, telephone: site.telephone },
  }),
};
