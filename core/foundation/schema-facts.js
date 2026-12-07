// The facts the schema data needs that only the company can give, and what each one that is
// missing costs on the site's score.
//
// A site built here states everything it can about the business in its schema data. Four things
// it cannot make up, and no build should: the company's own pages elsewhere (the organisation's
// sameAs), the day each case study was first published (its datePublished), who wrote each case
// study (its author, a person), and who writes the company's articles. Without them the data
// leaves the field out, or names the business as the author, and the scorecard's schema score
// (check/scorecard.js, scoreSchema) gives fewer points:
//
//   profiles            "The business named" part: sameAs is 3 of its 20 points, which are 20
//                       of the score's 100
//   a case study's day  "Articles carry an article with ... ISO 8601 dates": 10 points shared
//                       by every page that carries an article (articles and case studies alike),
//                       so one page without its day costs 10 / that number
//   an author           "Article authors are people, named with a profile": 10 points shared the
//                       same way; a page signed by the business earns none of its share, a
//                       person with a name and no profile half
//
// The costs are the scorecard's own weights, worked out from the pages this build makes; they are
// what the score would gain with the fact given and nothing else changed. The review lists each
// missing fact with its cost (review/build.js), and the brief by chat asks for each.

export const SCHEMA_FACT_KINDS = ['profiles', 'case_study_date', 'case_study_author', 'articles_writer'];
const PROFILES_POINTS = 3;
const ARTICLE_PART_POINTS = 10;
const tenth = (n) => Math.round(n * 10) / 10;
// A person of the site's settings is stated with the about page as their own page (jsonld/nodes/person.js);
// one written out in a page's own lines, with what was written.
const hasProfile = (person, site) => Boolean(person && (person.sameAs?.length || (person.written ? person.url : site.urls?.about)));

// site: the build's site model (its sameAs); pages: the page models the build made.
// Returns { article_pages, missing: [...], cost }, each missing fact as
//   { id, fact, cost, says, pages, proof?, has? }
// where cost is in points of the schema score's 100.
export function schemaFactsOf(site, pages) {
  const articles = pages.filter((p) => p.kind === 'article' || p.kind === 'case_study');
  const share = articles.length ? ARTICLE_PART_POINTS / articles.length : 0;
  const missing = [];
  if (!site.sameAs?.length) {
    missing.push({ id: 'profiles', fact: 'profiles', cost: PROFILES_POINTS, says: site.name, pages: ['/'] });
  }
  for (const p of pages.filter((x) => x.kind === 'case_study' && x.caseStudy)) {
    const src = p.source;
    const key = src.proof != null ? src.proof : p.path;
    const about = { says: p.title, pages: [p.path], ...(src.proof != null ? { proof: src.proof } : {}) };
    if (!p.caseStudy.published) missing.push({ id: `case_study_date:${key}`, fact: 'case_study_date', cost: tenth(share), ...about });
    const a = p.caseStudy.author;
    if (!a) missing.push({ id: `case_study_author:${key}`, fact: 'case_study_author', cost: tenth(share), ...about });
    else if (!hasProfile(a, site)) missing.push({ id: `case_study_author:${key}`, fact: 'case_study_author', has: 'name', cost: tenth(share / 2), ...about, says: `${p.title} (by ${a.name})` });
  }
  const unsigned = pages.filter((p) => p.kind === 'article' && !p.article?.author);
  if (unsigned.length) missing.push({ id: 'articles_writer', fact: 'articles_writer', cost: tenth(share * unsigned.length), says: `${unsigned.length} article${unsigned.length === 1 ? '' : 's'} signed by the business`, pages: unsigned.map((p) => p.path).slice(0, 40) });
  return { article_pages: articles.length, missing, cost: tenth(missing.reduce((s, f) => s + f.cost, 0)) };
}
