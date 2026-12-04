// The file for AI crawlers, in the llms.txt convention: who this is, where the
// feeds and reuse terms are, then every page with its one-line description.
const GROUPS = [
  ['Pages', (p) => ['home', 'about', 'contact', 'landing'].includes(p.kind)],
  ['Services', (p) => p.kind === 'service'],
  ['Articles', (p) => p.kind === 'article'],
  ['Topics and listings', (p) => p.kind === 'topic' || (p.kind === 'listing' && p.pageNumber === 1)],
  ['Terms', (p) => p.kind === 'legal'],
];
const one = (s) => String(s).replace(/\s+/g, ' ').trim();

export function llmsPages(pages) {
  return pages.filter((p) => !p.noindex && GROUPS.some(([, f]) => f(p)));
}

export function llmsTxt(site, pages, keyMessages = []) {
  const out = [`# ${site.name}`, '', `> ${one(site.oneLiner)}`, ''];
  if (site.description) out.push(one(site.description), '');
  if (keyMessages.length) out.push(...keyMessages.map((m) => `- ${one(m)}`), '');
  out.push(`Full text of the newest articles: ${site.urls.rss} (RSS) and ${site.urls.jsonFeed} (JSON Feed). How this content may be quoted and reused: ${site.urls.licence}. How it is written and checked: ${site.urls.standards}.`, '');
  for (const [title, f] of GROUPS) {
    const list = pages.filter((p) => !p.noindex && f(p));
    if (!list.length) continue;
    out.push(`## ${title}`, '', ...list.map((p) => `- [${one(p.title)}](${p.url}): ${one(p.description)}`), '');
  }
  return out.join('\n');
}
