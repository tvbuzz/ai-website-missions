// Questions and answers, on any page that shows them. The text is the text on the page.
export default {
  name: 'faq',
  when: (page) => page.faq?.length > 0,
  build: ({ page, id, ref }) => ({
    '@type': 'FAQPage',
    '@id': id.of(page, 'faq'),
    isPartOf: ref(id.of(page, 'webpage')),
    mainEntity: page.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  }),
};
