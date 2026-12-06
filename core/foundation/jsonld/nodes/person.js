// Named people: everyone on the about page, and the writer and reviewer of an article or a case study.
// A person of site.json works for the business, and their page is the about page. A person
// written out in an article's own lines is stated as written: their own page and profiles, and
// nothing the build was not told (no employer, no page of ours).
const node = (p, { site, id, ref }) => ({
  '@type': 'Person',
  '@id': id.person(p.id),
  name: p.name,
  jobTitle: p.jobTitle,
  description: p.bio,
  worksFor: p.written ? undefined : ref(id.org),
  image: p.image?.url,
  sameAs: p.sameAs,
  url: p.written ? p.url : site.urls.about,
});

export default {
  name: 'person',
  when: (page) => page.kind === 'about' || page.kind === 'article' || (page.kind === 'case_study' && Boolean(page.caseStudy?.author)),
  build: (ctx) => {
    const { page, site } = ctx;
    const who = page.kind === 'about' ? site.people
      : page.kind === 'article' ? [page.article.author, page.article.reviewer].filter(Boolean)
        : [page.caseStudy.author];
    return [...new Map(who.map((p) => [p.id, p])).values()].map((p) => node(p, ctx));
  },
};
