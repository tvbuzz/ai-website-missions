// A client's old site, carried into their own site folder: the step between the brief and the
// first round of the review, when the client named their old site in the brief.
//
// What the old site says goes in as what it is: words nobody at the client has said yet.
//   - A line of proof drawn from it joins the brief's proof as confirm_first, with the address
//     it was drawn from (source_url) and a note that says so. A draft marks it; a build to
//     publish stops on it; the review lists it, to confirm, correct or drop.
//   - A fact of another kind (the year they started, the town, the phone number, the price
//     line, the person the site names) fills a place in the brief that the client left empty,
//     and waits in site.json's list of what is unconfirmed, with that place (field) and the
//     address it was drawn from (source). The review lists it the same way, and writes the
//     answer into the brief. What the client said themselves always wins: a drafted fact never
//     replaces it, and the report says which ones were kept so. Where a line of the client's own
//     proof, cleared to show, states a drafted fact whole ("Trading since 1998" beside a drafted
//     1998), the report names that line (stated_by), by the build's own rule: the review then
//     shows that fact as confirmed by their own words and asks nothing.
//   - The old site's articles become articles of the new site, and, if the client keeps them
//     (keep: "all"), its other pages of words become plain pages at their old addresses. Every
//     page carried that no menu reaches is listed on a page of its own (the site index), which
//     the footer links on every page, so that none is an orphan.
//
// mapIntoSite then writes the old addresses' permanent redirects into site.json, where the build
// puts them in its _redirects file, after checking them against the site served here.
import fs from 'node:fs';
import path from 'node:path';
import { MARK } from './facts.js';
import { carryArticles, carryPages } from './carry.js';
import { readNewSite, mapAddresses, checkRedirects, joinRedirects, oldKind } from './map.js';
import { squash } from './html.js';
import { waitingFacts, statedByProof } from '../../core/foundation/unconfirmed.js';

export const SITE_INDEX = '/site-index/';
const ARTICLE_TOPIC = 'from-the-old-site';
const folded = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const pathOf = (u) => { try { return new URL(u).pathname; } catch { return null; } };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => fs.writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
const empty = (v) => v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

// Each kind of drafted fact: the place it fills, the name of its entry, the words a build looks
// for, and whether it may go in. Facts of kinds not listed here (the site's language, its own
// address, a profile elsewhere, the price line's flag alone) are not carried: a language and an
// address are no statement a page makes, and the profiles are addresses a build cannot hold back.
const SIMPLE = {
  '/company/legal_name': 'legal-name',
  '/company/one_liner': 'one-liner',
  '/company/description': 'description',
  '/company/based_in': 'based-in',
  '/company/since': 'since',
  '/buying/pricing/free_first': 'free-first',
  '/buying/contact/email': 'email',
  '/buying/contact/phone': 'phone',
  '/buying/contact/reply_time': 'reply-time',
};

// The words a build looks for, for a value: each has letters or digits a reading can find.
const wordsFor = (v) => {
  const out = [];
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) out.push(...wordsFor(x));
  else if (v && typeof v === 'object') out.push(...[v.name, v.step, v.line].filter(Boolean));
  return [...new Set(out.map((w) => clip(squash(w), 300)).filter((w) => folded(w).length >= 2))].slice(0, 12);
};

// keep: "articles" (the default) carries the old articles only; "all" also the other pages of
// words, at their old addresses; "none" carries no page. Answers what went in, what was kept
// as the client said it, and the pages carried.
export function foldIntoSite(siteDir, { crawl, facts, keep = 'articles', today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!['articles', 'all', 'none'].includes(keep)) throw new Error('keep is "articles", "all" or "none"');
  const briefFile = path.join(siteDir, 'brief.json');
  const settingsFile = path.join(siteDir, 'site.json');
  const brief = readJson(briefFile);
  const settings = readJson(settingsFile);
  // Folded a second time (a tick that stopped half-way), nothing goes in twice: a place that
  // already waits for the client's word is passed over.
  const entries = [...(settings.unconfirmed || [])];
  const waits = new Set(entries.filter((e) => e.field).map((e) => e.field));
  const taken = new Set(entries.map((e) => e.id));
  const added = [], kept = [], left = [];
  const entry = (id, field, f, value) => {
    const words = wordsFor(value);
    if (!words.length) { left.push({ field, why: 'no words a build could look for' }); return; }
    let name = `old-site-${id}`;
    for (let n = 2; taken.has(name); n++) name = `old-site-${id}-${n}`;
    taken.add(name);
    const e = { id: name, field, source: f.from.url, words, note: `${MARK}. Drawn from ${f.from.url} (${f.how}): "${clip(f.from.words, 200)}".` };
    entries.push(e);
    // Where the client's own lines, cleared to show, state it whole ("Trading since 1998" beside
    // a drafted 1998), it is their word: the build's rule says so (statedByProof), and so does the
    // report. The entry stays, with the place it fills and where it came from, so that it waits
    // again the day that line does: the review then asks, and the build looks for it.
    const stated = statedByProof(waitingFacts(brief, { unconfirmed: [e] }).facts.find((x) => x.id === name));
    added.push({ id: name, field, source: f.from.url, ...(stated ? { stated_by: stated } : {}) });
  };
  const setAt = (field, value) => {
    const steps = field.split('/').slice(1);
    let o = brief;
    for (const s of steps.slice(0, -1)) { if (o[s] == null) o[s] = {}; o = o[s]; }
    o[steps.at(-1)] = value;
  };
  const getAt = (field) => field.split('/').slice(1).reduce((o, s) => o?.[s], brief);
  const byPointer = (p) => facts.facts.filter((f) => f.pointer === p);

  // ---- the company, the buying facts --------------------------------------------------------------
  // The price line, with whether prices are published, as one fact.
  const line = byPointer('/buying/pricing/line')[0];
  if (line && !waits.has('/buying/pricing/line')) {
    if (brief.buying?.pricing) kept.push({ field: '/buying/pricing', theirs: brief.buying.pricing, old: line.value });
    else {
      const published = byPointer('/buying/pricing/published')[0]?.value === true;
      brief.buying = { ...(brief.buying || {}), pricing: { published, line: line.value } };
      entry('pricing', '/buying/pricing/line', line, line.value);
    }
  }
  for (const [field, id] of Object.entries(SIMPLE)) {
    const f = byPointer(field)[0];
    if (!f) continue;
    if (waits.has(field)) continue;
    if (!empty(getAt(field))) { kept.push({ field, theirs: getAt(field), old: f.value }); continue; }
    if (field === '/buying/pricing/free_first' && !brief.buying?.pricing) { left.push({ field, why: 'the brief gives no prices for it to stand with' }); continue; }
    setAt(field, f.value);
    entry(id, field, f, f.value);
  }
  const steps = byPointer('/buying/first_steps')[0];
  if (steps && !waits.has('/buying/first_steps')) {
    if (!empty(brief.buying?.first_steps)) kept.push({ field: '/buying/first_steps', theirs: brief.buying.first_steps, old: steps.value });
    else { brief.buying = { ...(brief.buying || {}), first_steps: steps.value }; entry('first-steps', '/buying/first_steps', steps, steps.value); }
  }
  const person = byPointer('/company/person')[0];
  if (person && !waits.has('/company/person')) {
    if (brief.company.person) kept.push({ field: '/company/person', theirs: brief.company.person, old: person.value });
    else {
      const { profiles: _p, ...who } = person.value;
      brief.company.person = who;
      entry('person', '/company/person', person, who.name);
    }
  }
  // Offers only where the client named none: what they sell is theirs to say first.
  const offers = byPointer('/offers/-');
  if ([...waits].some((w) => w.startsWith('/offers/'))) { /* already in */ } else if (offers.length && (brief.offers || []).length) kept.push({ field: '/offers', theirs: brief.offers.map((o) => o.name), old: offers.map((f) => f.value.name) });
  else for (const f of offers) {
    brief.offers = [...(brief.offers || []), f.value];
    entry(`offer-${f.value.id}`.slice(0, 60), `/offers/${f.value.id}`, f, f.value.name);
  }

  // ---- proof ----------------------------------------------------------------------------------------
  const ids = new Set(brief.proof.map((p) => p.id));
  const said = new Set(brief.proof.map((p) => folded(p.text)));
  let n = 0;
  for (const f of byPointer('/proof/-')) {
    if (said.has(folded(f.value.text))) { if (!brief.proof.some((p) => p.source_url === f.from.url && folded(p.text) === folded(f.value.text))) kept.push({ field: '/proof', theirs: f.value.text, old: f.value.text }); continue; }
    let id;
    do id = `os-p${++n}`; while (ids.has(id));
    ids.add(id);
    said.add(folded(f.value.text));
    brief.proof.push({ id, type: f.value.type, text: f.value.text, source_url: f.from.url, may_show: 'confirm_first', note: `From the old site, ${f.from.url}. ${MARK}: the words, and that they may be shown.` });
    added.push({ id, field: '/proof', source: f.from.url });
  }

  // ---- where it came from -----------------------------------------------------------------------------
  const sources = brief.provenance.sources || [];
  const byUrl = new Map();
  for (const a of added) byUrl.set(a.source, [...(byUrl.get(a.source) || []), { field: a.field.replace(/^\/offers\/.*/, '/offers'), stated: Boolean(a.stated_by) }]);
  const listOf = (xs) => [...new Set(xs.map((x) => x.field))].join(', ');
  for (const [url, fields] of byUrl) {
    if (sources.some((s) => s.url === url)) continue;
    const waiting = fields.filter((x) => !x.stated), stated = fields.filter((x) => x.stated);
    const what = [waiting.length ? `waiting for the client to confirm: ${listOf(waiting)}` : null, stated.length ? `stated already in the client's own proof, cleared to show: ${listOf(stated)}` : null].filter(Boolean).join('; ');
    sources.push({ url, what: `drawn from the old site, ${what}` });
  }
  brief.provenance.sources = sources;
  if (entries.length) settings.unconfirmed = entries; else delete settings.unconfirmed;
  writeJson(briefFile, brief);

  // ---- the old pages ----------------------------------------------------------------------------------
  const carried = { articles: [], pages: [] };
  if (keep !== 'none') {
    const section = settings.articles?.path || '/articles/';
    if (!(settings.topics || []).some((t) => t.slug === ARTICLE_TOPIC)) settings.topics = [...(settings.topics || []), { slug: ARTICLE_TOPIC, name: 'From the old site', description: `Articles from ${brief.company.name}'s old site, carried over.` }];
    writeJson(settingsFile, settings);
    carried.articles = carryArticles(crawl, siteDir, { topic: ARTICLE_TOPIC }).carried;
    if (keep === 'all') {
      const pagesDir = path.join(siteDir, 'content', 'pages');
      const taken = new Set([SITE_INDEX, section, ...fs.readdirSync(pagesDir).map((f) => (f === 'index.md' ? '/' : `/${f.replace(/\.md$/, '')}/`))]);
      for (const nav of settings.navigation || []) taken.add(nav.href);
      // The old home, about and contact pages, and an offer's page, map onto the new site's own.
      const usedOld = new Set([pathOf(crawl.site.home), '/']);
      for (const a of crawl.addresses) if (['about', 'contact'].includes(oldKind(a))) usedOld.add(a.path);
      for (const f of facts.facts) if (f.pointer === '/offers/-') usedOld.add(pathOf(f.from.url));
      for (const c of carried.articles) usedOld.add(c.old);
      carried.pages = carryPages(crawl, siteDir, { taken, usedOld, section, updated: today });
    }
  }
  const listed = siteIndex(siteDir, settings, brief, carried, today);
  writeJson(settingsFile, settings);
  return { added, kept, left, carried, siteIndex: listed };
}

// The site index: a page that lists every page of the site, linked from the footer of every page,
// so that no page carried from the old site, nor any other page the menu misses, is reached by
// nothing. The list is the core's (site.json's site_index, core 0.20.0): it lists, at each build,
// every page that is no article, list or topic, by section, and any page that nothing else
// reaches; this writes only the page's opening words. The articles have their own listing. Made
// when anything was carried; taken away again when nothing was. Answers how many carried pages
// it lists.
function siteIndex(siteDir, settings, brief, carried, today) {
  const file = path.join(siteDir, 'content', 'pages', `${SITE_INDEX.slice(1, -1)}.md`);
  const columns = (settings.footer?.columns || []).map((c) => ({ ...c, links: c.links.filter((l) => l.href !== SITE_INDEX) })).filter((c) => c.links.length);
  if (!carried.pages.length && !carried.articles.length) {
    fs.rmSync(file, { force: true });
    if (settings.site_index === SITE_INDEX) delete settings.site_index;
    if (settings.footer) settings.footer.columns = columns;
    return 0;
  }
  const name = brief.company.name;
  const articles = settings.articles?.path || '/articles/';
  fs.writeFileSync(file, `---\ntemplate: page\npath: ${SITE_INDEX}\ntitle: ${JSON.stringify('Every page')}\ndescription: ${JSON.stringify(`Every page of ${name}'s site, by section, with the pages kept from the old site at the addresses they had.`)}\nupdated: ${today}\n---\n\nEvery page of ${name}'s site, by section. The articles are listed on [their own page](${articles}).\n`);
  settings.site_index = SITE_INDEX;
  settings.footer = { ...(settings.footer || {}), columns: [...columns, { title: 'More', links: [{ label: 'Every page', href: SITE_INDEX }] }] };
  return carried.pages.length;
}

// The old addresses' redirects, into site.json: the rules this module wrote before (previous: their
// sources) are taken out first, the site is built as a draft and read, every old address is mapped
// onto it, the rules are checked against the site served here, and joined in. Answers the counts,
// the check and the sources of the rules written, for the next call's previous.
export async function mapIntoSite(siteDir, crawl, { previous = [] } = {}) {
  const settingsFile = path.join(siteDir, 'site.json');
  const settings = readJson(settingsFile);
  const was = new Set(previous);
  const own = (settings.redirects || []).filter((r) => !was.has(r.from));
  if (own.length) settings.redirects = own; else delete settings.redirects;
  writeJson(settingsFile, settings);
  const site = await readNewSite(siteDir);
  try {
    const map = mapAddresses(crawl, site);
    const checks = await checkRedirects(map, site);
    const joined = joinRedirects(siteDir, map.redirects);
    const sources = map.redirects.filter((r) => !own.some((o) => o.from === r.from)).map((r) => r.from);
    return { counts: map.counts, checks, joined, rules: sources, addresses: map.addresses };
  } finally {
    if (site.madeHere) fs.rmSync(site.dir, { recursive: true, force: true });
  }
}
