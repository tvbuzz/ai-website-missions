// The old site's articles, carried into a site folder as the generator's article files, so that
// each keeps a page of its own on the new site (and its old address a page to go to). Each is
// written from the words the crawl kept, in order: headings, paragraphs, lists, quotations and
// code. Links and pictures inside an article are not carried: the article's own words are.
import fs from 'node:fs';
import path from 'node:path';
import { oldKind } from './map.js';
import { squash } from './html.js';

const yaml = (v) => JSON.stringify(v);
export const slugOf = (p) => (p.split('?')[0].replace(/\/$/, '').split('/').pop() || 'article').replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'article';
const day = (s) => { const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || '')); return m && !Number.isNaN(Date.parse(m[1])) ? m[1] : null; };

// The day an old article was first published, and last changed, as the page or the sitemap says.
export function datesOf(a, lastmod) {
  const nodes = (a.jsonld || []).flatMap((j) => [j, ...(j['@graph'] || [])]);
  const art = nodes.find((n) => /Article|BlogPosting|NewsArticle/.test([].concat(n['@type'] || []).join(' ')));
  const fromPath = /\/((?:19|20)\d{2})\/(\d{1,2})\/(?:(\d{1,2})\/)?/.exec(a.path);
  const published = day(art?.datePublished) || day(a.meta?.['article:published_time']) || (fromPath ? `${fromPath[1]}-${fromPath[2].padStart(2, '0')}-${(fromPath[3] || '1').padStart(2, '0')}` : null) || day(lastmod);
  const updated = day(art?.dateModified) || day(a.meta?.['article:modified_time']) || day(lastmod) || published;
  return { published, updated: updated && published && updated < published ? published : updated };
}

// An old page's own words as Markdown: no menu, header, footer or sidebar, and nothing above its title.
export function markdownOf(a) {
  const blocks = (a.blocks || []).filter((b) => !['nav', 'header', 'footer', 'aside'].includes(b.zone));
  const start = blocks.findIndex((b) => b.tag === 'h1');
  const out = [];
  let lastList = false;
  for (const b of blocks.slice(start + 1)) {
    const t = squash(b.text).replace(/([*_`#[\]])/g, '\\$1');
    if (!t) continue;
    const list = b.tag === 'li';
    if (lastList && !list) out.push('');
    if (/^h[2-6]$/.test(b.tag)) out.push(`${'#'.repeat(Math.max(2, Number(b.tag[1])))} ${t}`, '');
    else if (list) out.push(`- ${t}`);
    else if (b.tag === 'blockquote') out.push(`> ${t}`, '');
    else if (b.tag === 'pre') out.push('```', b.text, '```', '');
    else if (['p', 'text', 'dd', 'dt', 'address', 'figcaption', 'cite', 'tr', 'caption'].includes(b.tag)) out.push(t, '');
    lastList = list;
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// folder: carry only the articles under this folder of the old site (such as /blog/).
export function carryArticles(crawl, siteDir, { topic, author = 'team', limit = 1000, folder = null } = {}) {
  const dir = path.join(siteDir, 'content', 'articles');
  fs.mkdirSync(dir, { recursive: true });
  const settingsFile = path.join(siteDir, 'site.json');
  const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
  const topicSlug = topic || settings.topics?.[0]?.slug;
  const carried = [];
  const skipped = [];
  const slugs = new Set(fs.readdirSync(dir).map((f) => f.replace(/\.md$/, '')));
  const seenWords = new Set();
  for (const a of crawl.addresses) {
    if (a.status !== 200 || !a.blocks || oldKind(a) !== 'article') continue;
    if (folder && !a.path.startsWith(folder)) continue;
    if (a.noindex || (a.canonical && a.canonical !== a.path)) { skipped.push({ old: a.path, why: 'a copy of another address' }); continue; }
    if (a.hash && seenWords.has(a.hash)) { skipped.push({ old: a.path, why: 'the same words as an article already carried' }); continue; }
    if (carried.length >= limit) { skipped.push({ old: a.path, why: 'over the limit asked for' }); continue; }
    const title = squash((a.headings || []).find((h) => h.level === 1)?.text || String(a.title || '').split(/\s+[|–—·-]\s+/)[0]);
    const body = markdownOf(a);
    const { published, updated } = datesOf(a, a.lastmod);
    if (!title || body.split(/\s+/).length < 15) { skipped.push({ old: a.path, why: "too few words of its own to carry" }); continue; }
    if (!published) { skipped.push({ old: a.path, why: 'no date on the page or in the sitemap' }); continue; }
    let slug = slugOf(a.path);
    for (let n = 2; slugs.has(slug); n++) slug = `${slugOf(a.path)}-${n}`;
    slugs.add(slug);
    if (a.hash) seenWords.add(a.hash);
    const description = squash(a.description || body.split('\n').find((l) => l.length > 60) || title).slice(0, 300);
    const front = [`title: ${yaml(title)}`, `description: ${yaml(description)}`, `date: ${published}`, `updated: ${updated}`, ...(topicSlug ? [`topics: [${topicSlug}]`] : []), `author: ${yaml(author)}`];
    fs.writeFileSync(path.join(dir, `${slug}.md`), `---\n${front.join('\n')}\n---\n\n${body}\n`);
    carried.push({ old: a.path, slug, title, published });
  }
  return { carried, skipped };
}

// Every other page of words (documentation, landing pages, policies), carried as a plain page at
// its old address, as a move that keeps the old site's content would. Not the pages in usedOld
// (the home, about and contact pages, an offer's page, a carried article), not a copy of another
// address, not an address the new site already takes (taken), nor one under the articles' folder
// (section). Answers [{ old, path, title }].
const firstPara = (a) => (a?.blocks || []).find((b) => !['nav', 'header', 'footer', 'aside'].includes(b.zone) && b.tag === 'p' && b.text.length > 60)?.text || '';
export function carryPages(crawl, siteDir, { taken = new Set(), usedOld = new Set(), section = '/articles/', updated = new Date().toISOString().slice(0, 10) } = {}) {
  const pages = crawl.addresses.filter((a) => a.status === 200 && a.blocks && !a.noindex);
  const kept = [];
  for (const a of pages) {
    if (usedOld.has(a.path) || a.path.includes('?') || (a.canonical && a.canonical !== a.path)) continue;
    // Pages of words, and articles outside the main article folder (documentation, say), which keep their own address.
    const k = oldKind(a);
    if (!['page', 'service', 'buying', 'legal', 'about', 'contact', 'article'].includes(k) || (k === 'article' && a.path.startsWith(section))) continue;
    const p = a.path.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\/?$/, '/').toLowerCase();
    if (taken.has(p) || /[^a-z0-9/_-]/.test(p) || p.startsWith(section)) continue;
    const body = markdownOf(a);
    if (body.split(/\s+/).length < 40) continue;
    const title = squash((a.headings || []).find((h) => h.level === 1)?.text || String(a.title || '').split(/\s+[|–—·-]\s+/)[0]);
    if (!title) continue;
    taken.add(p);
    const file = path.join(siteDir, 'content', 'pages', `${p.replace(/^\/|\/$/g, '')}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const description = squash(a.description || firstPara(a) || title).slice(0, 300);
    fs.writeFileSync(file, `---\ntemplate: ${k === 'legal' ? 'legal' : 'page'}\npath: ${p}\ntitle: ${yaml(title)}\ndescription: ${yaml(description)}\nupdated: ${updated}\n---\n\n${body}\n`);
    kept.push({ old: a.path, path: p, title });
  }
  return kept;
}
