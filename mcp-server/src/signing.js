// Who signs a post. The site's brief may name one person who signs the company's articles
// (company.person, with signs_articles); the site builder signs every article that names no
// author with them. Site control asks the builder's own rule (core/foundation/authors.js), so
// what it says and writes and what the built pages show cannot differ. It runs in the work
// process only: the server's own process loads nothing of the generator (test/work.test.js).
import { briefPersonOf, authorOf } from '../../core/foundation/authors.js';

// The people a post can name: the settings' people, and the one person the brief names where
// the settings do not list them (the studio set the brief; no tool here changes it). signer is
// that person where the client said they sign the articles, else null. The rule is the site
// builder's own (core/foundation/authors.js), so site control and the built pages agree.
export function postPeople(site) {
  const listed = site.settings.people || [];
  const b = briefPersonOf(site.brief, site.settings);
  if (!b || b.clash) return { people: listed, signer: null, briefPerson: null };
  return { people: b.listed ? listed : [...listed, b.person], signer: b.signs ? b.person : null, briefPerson: b.person };
}

// Who signs a post on the built page: its own author line, or, where it names none, the
// brief's person who signs the articles; "team" for the business.
export function postAuthor(site, post, signer = postPeople(site).signer) {
  return authorOf(post.meta, signer?.id) || 'team';
}

// What get_site shows of it, for a brief that names a person: the people a post can name, who
// signs a post that names no author, and who signs each post.
export function signing(site) {
  const { people, signer } = postPeople(site);
  return {
    people: people.map((p) => ({ id: p.id, name: p.name, job_title: p.job_title, ...(p.from_brief ? { from_brief: true } : {}) })),
    signer: signer ? { id: signer.id, name: signer.name, job_title: signer.job_title } : null,
    authors: Object.fromEntries(site.posts.map((p) => [p.slug, postAuthor(site, p, signer)])),
  };
}
