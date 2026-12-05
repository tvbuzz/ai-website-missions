// Named people: everyone on the about page, and an article's writer and reviewer.
const node = (p, { site, id, ref }) => ({
  '@type': 'Person',
  '@id': id.person(p.id),
  name: p.name,
  jobTitle: p.jobTitle,
  description: p.bio,
  worksFor: ref(id.org),
  image: p.image?.url,
  sameAs: p.sameAs,
  url: site.urls.about,
});

export default {
  name: 'person',
  when: (page) => page.kind === 'about' || page.kind === 'article',
  build: (ctx) => {
    const { page, site } = ctx;
    const who = page.kind === 'about' ? site.people : [page.article.author, page.article.reviewer].filter(Boolean);
    return [...new Map(who.map((p) => [p.id, p])).values()].map((p) => node(p, ctx));
  },
};
