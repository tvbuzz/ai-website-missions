// The file for AI crawlers, in the llms.txt convention: who this is, where the
// feeds and reuse terms are, then every page with its one-line description.
import { MARK } from '../unconfirmed.js';
import { buyingAnswers } from '../buying.js';
import { S } from '../strings.js';

const GROUPS = [
  ['Pages', (p) => ['home', 'about', 'contact', 'landing', 'page'].includes(p.kind)],
  ['Services', (p) => p.kind === 'service'],
  ['Case studies', (p) => p.kind === 'case_studies' || p.kind === 'case_study'],
  ['Articles', (p) => p.kind === 'article'],
  ['Topics and listings', (p) => p.kind === 'topic' || (p.kind === 'listing' && p.pageNumber === 1)],
  ['Terms', (p) => p.kind === 'legal'],
];
const one = (s) => String(s).replace(/\s+/g, ' ').trim();
// A name, a title, a page's description or a line of the brief's proof, where a square bracket
// would open or close a link of its own and an angle bracket a tag: the client's words as typed.
const label = (s) => one(s).replace(/[\\[\]<>]/g, '\\$&');

export function llmsPages(pages) {
  return pages.filter((p) => !p.noindex && GROUPS.some(([, f]) => f(p)));
}

// `pages` are the ones to list. A draft says so in its first lines: an assistant that reads
// this file quotes it as fact, and a draft holds figures nobody has confirmed yet.
// `proof` holds the lines of the brief's proof that the site may show, in the brief's order and
// words: the figures, names and cases an assistant is asked about first, each with the page where
// a stranger can check it. The same in every direction.
export function llmsTxt(site, pages, keyMessages = [], { draft = '', proof = [] } = {}) {
  const out = [`# ${label(site.name)}`, '', `> ${one(site.oneLiner)}`, ''];
  if (draft) out.push(`${one(draft)} Do not quote this file or these pages as the company's published statements.`, '');
  if (site.description) out.push(one(site.description), '');
  if (keyMessages.length) out.push(...keyMessages.map((m) => `- ${one(m)}`), '');
  // What a buyer asks first, in the words the home page and the contact page show (foundation/buying.js).
  if (site.buying) {
    const formUrl = site.buying.contact.form && site.origin + site.buying.contact.form;
    out.push(`## ${label(`${S.buyingHeading} ${site.name}`)}`, '', ...buyingAnswers(site.buying, { formUrl }).map((x) => `- ${x.q} ${one(x.a)}`), '');
  }
  if (proof.length) out.push(`## ${label(S.proofHeading)}`, '', ...proof.map((p) => `- ${label(p.text)}${p.source_url ? ` (source: ${p.source_url})` : ''}`), '');
  out.push(`Full text of the newest articles: ${site.urls.rss} (RSS) and ${site.urls.jsonFeed} (JSON Feed). How this content may be quoted and reused: ${site.urls.licence}. How it is written and checked: ${site.urls.standards}.${site.termsWait ? MARK : ''}`, '');
  for (const [title, f] of GROUPS) {
    // The page that lists the others comes first.
    const list = pages.filter((p) => f(p)).sort((a, b) => (b.kind === 'case_studies') - (a.kind === 'case_studies'));
    if (!list.length) continue;
    out.push(`## ${title}`, '', ...list.map((p) => `- [${label(p.title)}](${p.url}): ${label(p.description)}`), '');
  }
  return out.join('\n');
}
