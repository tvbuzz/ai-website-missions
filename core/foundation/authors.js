// Who wrote an article or a case study.
//
// An author line names a person of site.json by id, or "team", or writes the person out:
//
//   author:
//     name: Dana Whitfield
//     job_title: Head of research        (optional)
//     url: https://...                   (optional: their own page)
//     same_as: [https://..., https://...] (optional: their profiles elsewhere)
//
// Written out is how an article from outside the site arrives: an expert's article, signed by
// that expert. The same name on several articles is one person, with one id in the schema
// data, so that every page states the same node. A name that is a person of site.json is
// that person, as site.json gives them. With no author line, or "team", the article stays the
// business's (or its editorial team's), as before. Nothing here ever makes up a name.
import crypto from 'node:crypto';
import { BuildError, toDate } from './util.js';

// A name compared as a reader would: without capitals, accents or extra spaces.
const fold = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// The letters, marks and digits of a name, in every script, as a reader compares them.
const letters = (s) => fold(s).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

// The id a written-out person takes: their name in small letters and hyphens. Where that drops
// a letter of the name (one outside a to z, as in "Dr. 李明"), a short digest of all its letters
// follows, so that two names that differ only in such letters take two ids; a name with no
// Latin letter or digit at all takes the digest alone. The same every build.
export function personId(name) {
  const slug = fold(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const all = letters(name);
  if (slug && slug.replace(/-/g, '') === all.replace(/ /g, '')) return slug;
  const digest = crypto.createHash('sha256').update(all).digest('hex').slice(0, 10);
  return slug ? `${slug}-${digest}` : `p-${digest}`;
}

// The one person the brief names (company.person), as a person of the site, and whether they
// sign the company's articles. Where the settings list them already (the same name, as a reader
// compares names), the settings' entry stands, as it does for every fact the settings confirm;
// else they are the brief's own words, marked from_brief. Returns null for a brief that names
// nobody, and { clash } where their id is another person's of the settings. Nothing is changed.
// The site builder (load.js) and site control (mcp-server) both ask this, so the two cannot
// differ on who the person is or whether they sign.
export function briefPersonOf(brief, settings) {
  const p = brief?.company?.person;
  if (!p) return null;
  const signs = p.signs_articles === true;
  const people = settings?.people || [];
  const listed = people.find((x) => fold(x.name) === fold(p.name));
  if (listed) return { person: listed, listed: true, signs };
  const id = personId(p.name);
  const clash = people.find((x) => x.id === id);
  if (clash) return { clash, name: p.name, id };
  return { person: { id, name: p.name.trim(), job_title: p.job_title.trim(), ...(p.profiles?.length ? { same_as: [...p.profiles] } : {}), from_brief: true }, listed: false, signs };
}

// Who an article names as its author: its own author line, or, where it has none and is no
// article from Yomli, the id of the brief's person who signs the articles (signer). undefined
// and "team" are the business. An author line of "team" or of a person is always kept.
export const authorOf = (article, signer) => (article.author === undefined && !article.yomli && signer ? signer : article.author);

const when = (src) => { try { return toDate(src.date || src.updated).getTime(); } catch { return 0; } };

// sources: every article and case study, as read. everyone: every person of site.json, shown
// in this build or not. shown: the people this build shows. Returns a function from a page's
// source to the person who wrote it, or null for the business.
export function authorsOf(sources, everyone, shown, warnings) {
  const settingsPerson = (a) => everyone.find((p) => p.id === personId(a.name) || fold(p.name) === fold(a.name)) || null;
  const written = new Map(); // id -> the person, merged from every source that names them
  const problems = [];
  // Oldest first, so that where two articles say a person's title differently, the newest wins.
  const ordered = sources.filter((s) => s.author && typeof s.author === 'object').sort((x, y) => when(x) - when(y) || x.source.localeCompare(y.source));
  for (const src of ordered) {
    const a = src.author;
    const known = settingsPerson(a);
    if (known) {
      if (fold(known.name) !== fold(a.name)) {
        problems.push(`${src.source}: the author "${a.name}" would take the id "${known.id}", which is site.json's person ${known.name}. Write author: ${known.id} if it is them, or give the name as the person writes it`);
        continue;
      }
      const extra = [a.job_title && a.job_title !== known.job_title && 'a job title', a.url && 'a url', (a.same_as || []).some((x) => !(known.same_as || []).includes(x)) && 'profiles'].filter(Boolean);
      if (extra.length) warnings.push(`${src.source}: the author ${a.name} is site.json's person "${known.id}", and every page states them as site.json gives them; this article's ${extra.join(' and ')} for them ${extra.length > 1 ? 'are' : 'is'} not used. Put ${extra.length > 1 ? 'them' : 'it'} in site.json to state ${extra.length > 1 ? 'them' : 'it'}`);
      continue;
    }
    const id = personId(a.name);
    const had = written.get(id);
    if (!had) { written.set(id, { id, name: a.name.trim(), jobTitle: a.job_title, url: a.url, sameAs: [...new Set(a.same_as || [])], written: true, from: src.source }); continue; }
    for (const [key, field] of [['jobTitle', 'job_title'], ['url', 'url']]) {
      if (a[field] && had[key] && a[field] !== had[key]) warnings.push(`${src.source} gives ${a.name}'s ${field} as "${a[field]}", and ${had.from} as "${had[key]}": every page states the newer one, "${a[field]}"`);
      if (a[field]) had[key] = a[field];
    }
    // Two names that differ by more than capitals and accents ("Anne-Marie" and "Anne Marie") are taken as one person, and said.
    if (fold(had.name) !== fold(a.name)) warnings.push(`${src.source} names "${a.name.trim()}" and ${had.from} "${had.name}": they take one id (${id}), so they are one person, named as the newer one writes it. If they are two people, write one name so that it differs`);
    had.name = a.name.trim();
    had.sameAs = [...new Set([...had.sameAs, ...(a.same_as || [])])];
    had.from = src.source;
  }
  if (problems.length) throw new BuildError(problems);
  return (src) => {
    const a = src.author;
    if (!a || a === 'team') return null;
    // A person of site.json whom this build leaves out (to_confirm) is no author here: the business is.
    if (typeof a === 'string') return shown.find((p) => p.id === a) || null;
    const known = settingsPerson(a);
    if (known) return shown.find((p) => p.id === known.id) || null;
    return written.get(personId(a.name)) || null;
  };
}
