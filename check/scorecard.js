// The scorecard: four numbers, each 0 to 100, for any site, built here or live, and a fifth beside them.
//
//   speed   - what a visitor on a phone waits for, measured in Chromium under a fixed slow network
//   schema  - the structured data a search engine or an AI reader can take from the served HTML
//   feeds   - whether a feed reader or a crawler can find, read and trust the site's feed
//   links   - whether the site's pages can be found and walked: no broken links, sitemap, robots,
//             canonical addresses, pages that link to each other
//   basics  - what each page says of itself in its head and headings: title, description, one main
//             heading, language, picture text and a share card. A fifth number, beside the four, so
//             that a site which loses them falls without the four measures of the goal being diluted.
//
// Every score is a sum of named parts with fixed points, so a number means the same thing on
// every run and every site, and a reader can see where each point was lost. The parts and their
// points are in PARTS below; how each is measured is next to the function that scores it.
//
// What is read: schema, feeds and links come from the HTML and files the server hands out,
// without running the page's scripts. That is what most AI crawlers and a feed reader see; a
// search engine that runs scripts may see more, and the report says when a page adds data by script.
// Speed comes from the page loaded in Chromium.
//
// The scoring functions are pure: they take what was measured and return the score with its parts.
// The functions at the end (crawl, measure) do the reading, through Playwright.

// ---------------------------------------------------------------------------------------------
import { createRequire } from 'node:module';

// Lighthouse's own curve: a value at p10 scores 0.9, at the median 0.5, on a log-normal curve.
// (The same formula as Lighthouse's lib/statistics.js getLogNormalScore.)
function erf(x) {
  const sign = Math.sign(x);
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - y * Math.exp(-x * x));
}
export function logNormalScore({ p10, median }, value) {
  if (!(value > 0)) return 1;
  const standardized = (Math.log(value / median) * 0.9061938024368232) / -Math.log(p10 / median);
  const s = (1 - erf(standardized)) / 2;
  if (value <= p10) return Math.max(0.9, Math.min(1, s));
  if (value <= median) return Math.max(0.5, Math.min(0.8999999999999999, s));
  return Math.max(0, Math.min(0.49999999999999994, s));
}

// The speed parts: Lighthouse 10-13's mobile metrics, curves and weights, with one change.
// Lighthouse gives 10 points to the Speed Index, a measure of a filmstrip that this script does
// not record; those 10 points go to the bytes the page sends, scored on Lighthouse's own
// curve for its "total byte weight" audit.
export const SPEED_CURVES = {
  fcp: { p10: 1800, median: 3000, weight: 10, label: 'First paint (FCP)', unit: 'ms' },
  lcp: { p10: 2500, median: 4000, weight: 25, label: 'Largest paint (LCP)', unit: 'ms' },
  tbt: { p10: 200, median: 600, weight: 30, label: 'Total blocking time (TBT)', unit: 'ms' },
  cls: { p10: 0.1, median: 0.25, weight: 25, label: 'Layout shift (CLS)', unit: '' },
  bytes: { p10: 2667 * 1024, median: 4000 * 1024, weight: 10, label: 'Bytes sent', unit: 'B' },
};

// The network and processor the speed is measured under: Lighthouse's mobile "slow 4G" setting
// as Lighthouse itself applies it through Chromium (its "devtools" throttling): 562.5 ms added to
// each request (150 ms round trip x 3.75), 1.6 Mbit/s x 0.9 down, 750 kbit/s x 0.9 up, and a
// processor four times slower. Applied by Chromium, it is the same for a page on this machine and
// a live page. (Lighthouse's default "simulated" mode uses 150 ms and 1.6 Mbit/s in a model instead.)
export const THROTTLE = { latency: 150 * 3.75, download: (1.6 * 1024 * 1024 * 0.9) / 8, upload: (750 * 1024 * 0.9) / 8, cpu: 4 };

const median = (xs) => {
  const s = [...xs].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const share = (n, d) => (d ? n / d : 0);
// Rounding never hides a miss: a part shows all its points, and a score shows 100, only when
// nothing was lost. One broken link among 2,000 targets leaves its part at 29.9 of 30 and the
// score at 99, where plain rounding would show 30 and 100. (A share within a billionth of whole
// is whole: that is floating point, not a miss.)
const WHOLE = 1 - 1e-9;
const part = (name, max, fraction, value, note = '') => {
  const f = Math.max(0, Math.min(1, fraction));
  return { name, max, points: f >= WHOLE ? max : Math.min(round(max * f, 1), round(max - 0.1, 1)), value, note };
};
// Speed keeps Lighthouse's own rounding, so that its 100 means what Lighthouse's 100 means.
const lighthousePart = (name, max, fraction, value) => ({ name, max, points: round(max * Math.max(0, Math.min(1, fraction)), 1), value, note: '' });
// A part that does not apply to a site (articles, on a site with none) is left out, and the score
// is the points won out of the points that apply, as a share of 100.
const na = (p) => ({ ...p, points: 0, na: true });
const total = (parts, { lighthouse = false } = {}) => {
  const max = parts.filter((p) => !p.na).reduce((s, p) => s + p.max, 0);
  if (!max) return 0;
  const won = parts.reduce((s, p) => s + (p.na ? 0 : p.points), 0);
  const score = round((100 * won) / max);
  return !lighthouse && won < max * WHOLE ? Math.min(score, 99) : score;
};

// One page's speed: `runs` is a list of measurements of that page ({ fcp, lcp, tbt, cls, bytes }).
// Each metric is the median of the runs; the page's score is the weighted sum of the curves.
export function scorePageSpeed(runs) {
  const m = Object.fromEntries(Object.keys(SPEED_CURVES).map((k) => [k, median(runs.map((r) => r[k]))]));
  // A paint or a byte count of 0 means nothing was measured: it wins nothing. (A blocking time or
  // a layout shift of 0 is a real, perfect result.)
  const measured = (k) => Number.isFinite(m[k]) && (!['fcp', 'lcp', 'bytes'].includes(k) || m[k] > 0);
  const parts = Object.entries(SPEED_CURVES).map(([k, c]) => lighthousePart(c.label, c.weight, measured(k) ? logNormalScore(c, m[k]) : 0, m[k]));
  return { metrics: m, parts, score: total(parts, { lighthouse: true }) };
}

// The site's speed is the mean of its pages' scores; each part is the mean of the pages' points.
export function scoreSpeed(pages) {
  if (!pages.length) return { score: 0, parts: [], pages: [], note: 'no page could be loaded' };
  const scored = pages.map((p) => ({ url: p.url, ...scorePageSpeed(p.runs), thirdParty: p.thirdParty || [] }));
  const parts = Object.values(SPEED_CURVES).map((c, i) => ({
    name: c.label, max: c.weight,
    points: round(scored.reduce((s, p) => s + p.parts[i].points, 0) / scored.length, 1),
    value: median(scored.map((p) => p.metrics[Object.keys(SPEED_CURVES)[i]])),
    note: 'median across pages',
  }));
  return { score: round(scored.reduce((s, p) => s + p.score, 0) / scored.length), parts, pages: scored };
}

// ---------------------------------------------------------------------------------------------
// Schema. `pages` are the site's crawled HTML pages: { url, path, isArticle, isHome, jsonld: [text], microdata, rdfa }.
// What it rewards is what Google documents as used (its structured-data guides: Organization,
// Article, BreadcrumbList, WebSite) and what lets a reader tie every page to one business:
// the graph's nodes pointing at each other by @id.

// Organization and its subtypes. Google asks for the most specific type, so the names of the
// common LocalBusiness subtypes are read too; a node that the WebSite names as its publisher is
// read as the business whatever its type.
const ORG_TYPES = /^(Organization|Corporation|NGO|GovernmentOrganization|Consortium|Cooperative|Project|ResearchOrganization|SportsOrganization|PerformingGroup|MedicalOrganization|NewsMediaOrganization|EducationalOrganization|OnlineBusiness|OnlineStore|LocalBusiness|ProfessionalService|AccountingService|LegalService|Attorney|Notary|FinancialService|InsuranceAgency|RealEstateAgent|TravelAgency|EmploymentAgency|Dentist|Physician|MedicalClinic|Optician|Pharmacy|Hospital|VeterinaryCare|Plumber|Electrician|Locksmith|RoofingContractor|HVACBusiness|GeneralContractor|HousePainter|MovingCompany|Restaurant|Bakery|CafeOrCoffeeShop|BarOrPub|Hotel|LodgingBusiness|Store|AutoRepair|AutoDealer|BeautySalon|HairSalon|DaySpa|HealthClub|ChildCare|Library|[A-Za-z]+(Business|Service|Store|Organization|Organisation|Contractor|Agency|Office|Clinic|Center|Centre))$/;
const PAGE_TYPES = /^(WebPage|AboutPage|ContactPage|CollectionPage|FAQPage|ItemPage|ProfilePage|QAPage|SearchResultsPage|CheckoutPage|MedicalWebPage|RealEstateListing)$/;
const ARTICLE_TYPES = /^(Article|BlogPosting|NewsArticle|TechArticle|Report|ScholarlyArticle|AnalysisNewsArticle|OpinionNewsArticle)$/;

// Types that make data richer than the parts ask, counted per page for the report.
export const RICH_TYPES = ['Person', 'FAQPage', 'QAPage', 'HowTo', 'VideoObject', 'Product', 'Service', 'Offer', 'Event', 'Review', 'AggregateRating', 'Course'];

const types = (n) => [].concat(n?.['@type'] ?? []).map(String);
const isType = (n, re) => types(n).some((t) => re.test(t.replace(/^https?:\/\/schema\.org\//, '')));

// Every object in a JSON-LD document that has a @type or an @id, nested ones included.
export function nodesOf(doc) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    if (v['@type'] || (v['@id'] && Object.keys(v).length > 1)) out.push(v);
    for (const [k, x] of Object.entries(v)) if (k !== '@context') walk(x);
  };
  walk(doc);
  return out;
}
// References: objects that are only { "@id": ... }.
function refsOf(doc) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    if (v['@id'] && Object.keys(v).length === 1) out.push(v['@id']);
    for (const [k, x] of Object.entries(v)) if (k !== '@context') walk(x);
  };
  walk(doc);
  return out;
}
const has = (n, k) => n && n[k] !== undefined && n[k] !== null && n[k] !== '' && !(Array.isArray(n[k]) && !n[k].length);
// A date in structured data must be ISO 8601, as schema.org's Date and DateTime ask: a calendar
// date (2026-01-31), optionally with a time and a zone (2026-01-31T09:30:00Z, ...+01:00), and a real
// day of a real month. ISO 8601's shorter forms, a year (2011) or a month (2011-05), are dates too,
// as for a founding date. "banana", "31/01/2026" and "2026-02-30" are not.
export function isIsoDate(v) {
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?)?)?$/.exec(v.trim());
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return false;
  return m[4] === undefined || (Number(m[4]) <= 23 && Number(m[5]) <= 59 && (m[6] === undefined || Number(m[6]) <= 60));
}
// The properties whose value schema.org types as a Date or DateTime, among those sites use.
export const DATE_PROPS = ['datePublished', 'dateModified', 'dateCreated', 'uploadDate', 'startDate', 'endDate', 'validFrom', 'validThrough', 'priceValidUntil', 'foundingDate', 'birthDate', 'expires'];
const nameOf = (v, byId) => {
  for (const x of [].concat(v ?? [])) {
    const n = typeof x === 'object' && x?.['@id'] && byId.has(x['@id']) ? byId.get(x['@id']) : x;
    if (typeof n === 'string' ? n.trim() : has(n, 'name')) return true;
  }
  return false;
};

// One page's data: parsed, its faults, its nodes by id.
export function readPageSchema(page) {
  const faults = [];
  const docs = [];
  for (const text of page.jsonld) {
    try { docs.push(JSON.parse(text)); } catch { faults.push('a JSON-LD block is not valid JSON'); }
  }
  const nodes = docs.flatMap(nodesOf);
  const byId = new Map(nodes.filter((n) => n['@id'] && Object.keys(n).length > 1).map((n) => [n['@id'], n]));
  for (const d of docs) {
    const ctx = JSON.stringify([].concat(d).map((x) => x?.['@context']));
    if (!/schema\.org/.test(ctx)) faults.push('a block does not name schema.org as its context');
  }
  // A reference to a node this page does not define is kept apart: scoreSchema counts it a fault
  // only when no page of the site defines that node (linked data may point at another page's node).
  const elsewhere = [...new Set(docs.flatMap(refsOf))].filter((id) => !byId.has(id));
  // The properties Google lists as required, or as what makes the type usable at all.
  for (const n of nodes) {
    // (An article's own properties are scored in their own part: Google lists none as required.)
    if (isType(n, /^BreadcrumbList$/)) {
      const items = [].concat(n.itemListElement ?? []);
      if (!items.length) faults.push('a breadcrumb list with no items');
      items.forEach((it, i) => {
        if (!has(it, 'position')) faults.push('a breadcrumb item with no position');
        if (!has(it, 'name') && !has(it?.item, 'name')) faults.push('a breadcrumb item with no name');
        if (i < items.length - 1 && !has(it, 'item')) faults.push('a breadcrumb item (not the last) with no address');
      });
    }
    if (isType(n, ORG_TYPES) && !has(n, 'name')) faults.push('an organisation with no name');
    for (const k of DATE_PROPS) {
      if (n[k] === undefined) continue;
      for (const v of [].concat(n[k])) if (!isIsoDate(v)) faults.push(`a ${k} that is not an ISO 8601 date`);
    }
    if (isType(n, /^FAQPage$/)) {
      for (const q of [].concat(n.mainEntity ?? [])) {
        const qn = q?.['@id'] && byId.get(q['@id']) || q;
        if (!has(qn, 'name') || !has(qn?.acceptedAnswer, 'text')) faults.push('a question without its name or answer text');
      }
    }
  }
  return { docs, nodes, byId, elsewhere, faults: [...new Set(faults)] };
}

// Does a chain of references from `from` reach a node with id `target`? (At most a few steps.)
function reaches(from, target, byId, depth = 4) {
  const seen = new Set();
  const walk = (v, d) => {
    if (d < 0 || !v || typeof v !== 'object') return false;
    if (Array.isArray(v)) return v.some((x) => walk(x, d));
    if (v['@id'] === target) return true;
    if (v['@id'] && Object.keys(v).length === 1) {
      if (seen.has(v['@id'])) return false;
      seen.add(v['@id']);
      return walk(byId.get(v['@id']), d - 1);
    }
    return Object.entries(v).some(([k, x]) => k !== '@id' && k !== '@context' && walk(x, d));
  };
  return walk(from, depth);
}

export function scoreSchema(pages) {
  const read = pages.map((p) => ({ ...p, s: readPageSchema(p) }));
  const siteIds = new Set(read.flatMap((p) => [...p.s.byId.keys()]));
  for (const p of read) {
    for (const id of p.s.elsewhere) if (!siteIds.has(id)) p.s.faults.push(`a reference to ${id}, which no node on any page defines`);
    p.s.crossPage = p.s.elsewhere.filter((id) => siteIds.has(id));
  }
  const n = read.length;
  const withData = read.filter((p) => p.s.docs.length);
  const home = read.find((p) => p.isHome) || read[0];
  const allNodes = read.flatMap((p) => p.s.nodes);

  // The business: the node the WebSite names as its publisher; else an organisation with an @id on
  // the home page; else the first organisation with an @id anywhere; else any organisation.
  const orgs = (p) => p.s.nodes.filter((x) => isType(x, ORG_TYPES));
  const site = (home && home.s.nodes.find((x) => isType(x, /^WebSite$/))) || allNodes.find((x) => isType(x, /^WebSite$/));
  const pubId = [].concat(site?.publisher ?? [])[0]?.['@id'];
  const byIdAll = new Map(read.flatMap((p) => [...p.s.byId.entries()]));
  const org = (pubId && byIdAll.get(pubId)) || (home && orgs(home).find((x) => x['@id'])) || allNodes.find((x) => isType(x, ORG_TYPES) && x['@id'])
    || (home && orgs(home)[0]) || allNodes.find((x) => isType(x, ORG_TYPES));
  const orgId = org?.['@id'];
  const hasContact = org && (has(org, 'contactPoint') || has(org, 'email') || has(org, 'telephone') || has(org, 'address'));

  const inner = read.filter((p) => !p.isHome);
  const articles = read.filter((p) => p.isArticle);
  const articleOf = (p) => p.s.nodes.find((x) => isType(x, ARTICLE_TYPES));
  // Complete: a headline, an image, an author with a name, and both dates, each a real ISO 8601 date.
  const articleOk = (p) => {
    const a = articleOf(p);
    return a && ['headline', 'image'].every((k) => has(a, k)) && ['datePublished', 'dateModified'].every((k) => [].concat(a[k] ?? []).length && [].concat(a[k]).every(isIsoDate))
      && nameOf(a.author, p.s.byId);
  };
  // Who wrote it: Google's article guide asks for the author's type to be Person when a person wrote
  // it, with a url or sameAs that identifies them. A person with a name and a profile earns the page
  // 1; a person with a name only, 0.5; an organisation or nothing, 0. An author given by @id is read
  // where any page defines it.
  const authorPoints = (p) => {
    const a = articleOf(p);
    let best = 0;
    for (const x of [].concat(a?.author ?? [])) {
      const n = x && typeof x === 'object' && x['@id'] && Object.keys(x).length === 1 ? (p.s.byId.get(x['@id']) || byIdAll.get(x['@id'])) : x;
      if (!n || typeof n !== 'object' || !isType(n, /^Person$/) || !has(n, 'name')) continue;
      best = Math.max(best, has(n, 'url') || has(n, 'sameAs') ? 1 : 0.5);
    }
    return best;
  };
  const pageNode = (p) => p.s.nodes.find((x) => isType(x, PAGE_TYPES)) || p.s.nodes.find((x) => isType(x, ARTICLE_TYPES));
  const linked = (p) => orgId && p.s.docs.length && (p.s.byId.has(orgId) || p.s.docs.some((d) => refsOf(d).includes(orgId))) && reaches(pageNode(p) || p.s.docs, orgId, p.s.byId);
  // The business is the organisation with the same name or address; a second organisation (an
  // author team, a client) is another entity and may have its own id.
  // Only nodes that carry an @id are compared: an unnamed inline copy is no second identity.
  const isBusiness = (o) => org && o['@id'] && ((has(o, 'name') && o.name === org.name) || (has(o, 'url') && o.url === org.url));
  const sameOrgId = read.every((p) => orgs(p).filter(isBusiness).every((o) => !orgId || o['@id'] === orgId));

  const parts = [
    part('Pages that carry JSON-LD', 10, share(withData.length, n), `${withData.length} of ${n}`),
    part('Pages whose data has no fault', 15, share(read.filter((p) => p.s.docs.length && !p.s.faults.length).length, n),
      `${read.filter((p) => p.s.docs.length && !p.s.faults.length).length} of ${n}`, 'faults: invalid JSON, no schema.org context, a reference to a node no page defines, a date that is not ISO 8601, a property Google requires of a breadcrumb, a question or an organisation missing'),
    part('The business named: an organisation with name, address, logo, profiles, contact and description', 20,
      org ? (['name', 'url', 'logo'].filter((k) => has(org, k)).length * 4 + (has(org, 'sameAs') ? 3 : 0) + (hasContact ? 3 : 0) + (has(org, 'description') ? 2 : 0)) / 20 : 0,
      org ? `${types(org).join(', ')}: ${['name', 'url', 'logo', 'sameAs', 'contact', 'description'].filter((k) => (k === 'contact' ? hasContact : has(org, k))).join(', ') || 'none'}` : 'no organisation node',
      'name, url and logo 4 points each; sameAs 3; a contact point, email, telephone or address 3; description 2'),
    part('A WebSite node with name and address', 5, site ? (['name', 'url'].filter((k) => has(site, k)).length) / 2 : 0, site ? 'present' : 'none'),
    part('Each page says what it is (a WebPage type or an article)', 5, share(read.filter(pageNode).length, n), `${read.filter(pageNode).length} of ${n}`),
    part('Inner pages carry a breadcrumb list', 5, share(inner.filter((p) => p.s.nodes.some((x) => isType(x, /^BreadcrumbList$/))).length, inner.length),
      `${inner.filter((p) => p.s.nodes.some((x) => isType(x, /^BreadcrumbList$/))).length} of ${inner.length}`),
    articles.length
      ? part('Articles carry an article with headline, ISO 8601 dates, author and image', 10, share(articles.filter(articleOk).length, articles.length), `${articles.filter(articleOk).length} of ${articles.length}`,
        'both dates must be real ISO 8601 dates, not only present')
      : na(part('Articles carry an article with headline, ISO 8601 dates, author and image', 10, 0, 'no article pages found', 'does not apply: left out of the score')),
    articles.length
      ? part('Article authors are people, named with a profile', 10, share(articles.reduce((s, p) => s + authorPoints(p), 0), articles.length),
        `${articles.filter((p) => authorPoints(p) === 1).length} of ${articles.length} with a profile, ${articles.filter((p) => authorPoints(p) === 0.5).length} named only`,
        'a Person with a name and a url or sameAs 1; a Person with a name only 0.5; an organisation or nothing 0')
      : na(part('Article authors are people, named with a profile', 10, 0, 'no article pages found', 'does not apply: left out of the score')),
    part('Each page\'s data leads back to the business by @id', 15, share(read.filter(linked).length, n), `${read.filter(linked).length} of ${n}`, 'the page\'s own node reaches the business through @id references, defined on the page or not'),
    part('The business has one @id on every page', 5, orgId && sameOrgId ? 1 : 0, orgId ? (sameOrgId ? orgId : 'differs between pages') : 'no @id'),
  ];
  // Richer data, counted and not scored: the pages that carry each of these types. Question-and-
  // answer data is not scored since Google has shown FAQ results only for well-known government and
  // health sites since August 2023: to score its presence would reward adding questions to pages for the score.
  const richness = Object.fromEntries(RICH_TYPES.map((t) => [t, read.filter((p) => p.s.nodes.some((x) => isType(x, new RegExp(`^${t}$`)))).length]));
  return {
    score: total(parts), parts, richness,
    pages: read.map((p) => ({ url: p.url, blocks: p.jsonld.length, types: [...new Set(p.s.nodes.flatMap(types))], faults: p.s.faults, crossPage: p.s.crossPage, microdata: p.microdata || 0, rdfa: p.rdfa || 0 })),
  };
}

// ---------------------------------------------------------------------------------------------
// Feeds. `feed` is what was read of the site's main feed (RSS or Atom), or null:
//   { url, linked: true|false, status, contentType, parsed: { kind, error, channel: {title, link, description, language, self, updated}, items: [{title, link, id, date, content, author, categories}] } }
// `pages` are the crawled pages ({ url, path, feedLinks, ogType, isArticle, published }); `itemStatus` maps an item's link to the status it answered.

// Which pages the feed should carry: its posts. A page is a post when it says it is one, or when it
// sits under the feed's own listing:
//   - its Open Graph type is "article";
//   - or it sits one level under the address the feed gives as its own listing (the channel link,
//     /insights/ or /blog/), unless that listing is the home page, and it is not a topic, tag or
//     paged listing;
//   - or, with no Open Graph type at all, it looks like an article (looksLikeArticle).
// A page whose Open Graph type names something else ("website" on a case study or a service page)
// is believed: a page may carry an Article node in its data and still not be a post. The reference
// site's feeds, and ours, carry articles only, so a dated case study is not a post missing from them.
// The rule is the same for every site: Open Graph is what a page says of itself to every reader.
const NOT_A_POST = /^(topics?|tags?|category|categories|page|authors?)$/i;
export function isFeedPost(page, listing = null) {
  const og = String(page.ogType ?? '').trim().toLowerCase();
  if (og === 'article') return true;
  if (listing && page.path) {
    const base = listing.endsWith('/') ? listing : `${listing}/`;
    if (base !== '/' && page.path.startsWith(base)) {
      const rest = page.path.slice(base.length);
      if (/^[^/]+\/?(index\.html)?$/.test(rest) && !NOT_A_POST.test(rest.split('/')[0])) return true;
    }
  }
  if (og) return false;
  return page.isArticle ?? looksLikeArticle(page);
}
// The path of the listing a feed names as its own (its channel link, or Atom's alternate link).
const listingOf = (link) => { try { return link ? new URL(link).pathname : null; } catch { return null; } };

export function scoreFeeds({ feed, pages, itemStatus = new Map(), homeLinked = false }) {
  const n = pages.length;
  const linkedPages = pages.filter((p) => p.feedLinks > 0).length;
  const p = feed?.parsed;
  const ok = feed && feed.status === 200 && p && !p.error && (p.kind === 'rss' || p.kind === 'atom');
  const items = ok ? p.items : [];
  const dated = (it) => Number.isFinite(Date.parse(it.date || ''));
  const itemComplete = items.filter((it) => it.title && it.link && it.id && dated(it)).length;
  const resolving = items.filter((it) => itemStatus.get(it.link) === 200).length;
  // The newest posts of the site: are they in the feed? (The feed may list only the newest N.)
  const listing = ok ? listingOf(p.channel.link) : null;
  const datedArticles = pages.filter((x) => isFeedPost(x, listing) && Number.isFinite(Date.parse(x.published || ''))).sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  // An item is matched to a page by the address it lands on, after any redirect.
  const inFeed = new Set(items.map((it) => it.final || it.link));
  const newestN = Math.min(datedArticles.length, Math.max(items.length, 1), 20);
  const newest = datedArticles.slice(0, newestN);
  const newestIn = newest.filter((x) => inFeed.has(x.url)).length;
  const c = ok ? p.channel : {};
  const parts = [
    part('The home page names the feed in its head', 20, homeLinked ? 1 : 0, homeLinked ? 'yes' : 'no'),
    part('Other pages name it in their head', 10, share(linkedPages, n), `${linkedPages} of ${n}`),
    part('The feed answers and parses as RSS or Atom', 10, ok ? 1 : 0, !feed ? 'no feed found' : feed.status !== 200 ? `answered ${feed.status}` : p?.error ? `does not parse: ${p.error}` : p.kind),
    part('The feed has its title, address and description', 5, ok ? ['title', 'link', 'description'].filter((k) => c[k]).length / 3 : 0, ok ? ['title', 'link', 'description'].filter((k) => c[k]).join(', ') || 'none' : '-'),
    part('Each item has title, address, id and a readable date', 10, items.length ? share(itemComplete, items.length) : 0, `${itemComplete} of ${items.length}`),
    part('Each item\'s address answers', 15, items.length ? share(resolving, items.length) : 0, `${resolving} of ${items.length}`),
    part('The site\'s newest articles are in the feed', 10, newest.length ? share(newestIn, newest.length) : 0, newest.length ? `${newestIn} of the newest ${newest.length}` : 'no dated article pages found',
      'the newest N dated posts of the crawl, N the feed\'s own length (at most 20); a post is a page whose Open Graph type is article, or one level under the feed\'s own listing; a page typed otherwise is not one'),
    part('Items carry the full text (in the content element, or a description of 500 characters or more)', 5, items.length ? share(items.filter((it) => it.content).length, items.length) : 0, `${items.filter((it) => it.content).length} of ${items.length}`),
    part('Items name an author', 5, items.length ? share(items.filter((it) => it.author).length, items.length) : 0, `${items.filter((it) => it.author).length} of ${items.length}`),
    part('Items carry categories', 5, items.length ? share(items.filter((it) => it.categories > 0).length, items.length) : 0, `${items.filter((it) => it.categories > 0).length} of ${items.length}`),
    part('The feed gives its own address, language and last update', 5, ok ? ([c.self, c.language, c.updated].filter(Boolean).length / 3) : 0, ok ? ['self', 'language', 'updated'].filter((k) => c[k]).join(', ') || 'none' : '-'),
  ];
  return { score: total(parts), parts };
}

// ---------------------------------------------------------------------------------------------
// Page basics. `pages` are the crawled HTML pages, each with `basics` as PARSE_HTML reads them:
//   { title, description, h1s: [text], lang, imgs, imgsWithAlt, shareTitle, shareImage }
// What it rewards is what a search engine shows and an AI reader takes first from a page, and what
// Lighthouse checks (its SEO audits document-title, meta-description and image-alt, and its
// accessibility audit html-has-lang): each
// part is the share of pages that have it. Points: title 20, description 15, one main heading 15,
// picture text 15, a share card 15, language 10, titles distinct 5, descriptions distinct 5.

// A language tag as BCP 47 writes it (en, en-GB, pt-BR, zh-Hant).
const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

export function scoreBasics(pages) {
  const html = pages.filter((p) => p.basics);
  const n = html.length;
  const b = (p) => p.basics;
  const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const count = (f) => html.filter(f).length;
  // A title or description is distinct when no other crawled page has the same one.
  const seen = (k) => {
    const m = new Map();
    for (const p of html) { const t = text(b(p)[k]).toLowerCase(); if (t) m.set(t, (m.get(t) || 0) + 1); }
    return (p) => { const t = text(b(p)[k]).toLowerCase(); return Boolean(t) && m.get(t) === 1; };
  };
  const distinctTitle = seen('title');
  const distinctDesc = seen('description');
  const titled = count((p) => text(b(p).title));
  const described = count((p) => text(b(p).description));
  const oneH1 = count((p) => b(p).h1s.filter((h) => text(h)).length === 1 && b(p).h1s.length === 1);
  const lang = count((p) => LANG_TAG.test(text(b(p).lang)));
  // Picture text: each page's share of <img> elements that carry an alt attribute (alt="" is the
  // right text for a picture that only decorates); a page with no pictures has nothing missing.
  const altShare = html.reduce((s, p) => s + (b(p).imgs ? b(p).imgsWithAlt / b(p).imgs : 1), 0);
  const imgs = html.reduce((s, p) => s + b(p).imgs, 0);
  const imgsAlt = html.reduce((s, p) => s + b(p).imgsWithAlt, 0);
  // A share card: the title (a third) and the picture (two thirds) that a link preview shows,
  // from Open Graph or, failing it, Twitter's tags.
  const shareT = count((p) => text(b(p).shareTitle));
  const shareI = count((p) => text(b(p).shareImage));
  const parts = [
    part('Each page has a title', 20, share(titled, n), `${titled} of ${n}`),
    part('Each page has a meta description', 15, share(described, n), `${described} of ${n}`),
    part('Each page has one main heading (one h1, with text)', 15, share(oneH1, n), `${oneH1} of ${n}`),
    part('Pictures carry alt text', 15, n ? altShare / n : 0, `${imgsAlt} of ${imgs} pictures`, 'an alt attribute on each <img>, empty for a picture that only decorates; each page\'s share, averaged'),
    part('Each page has a share card (title and picture)', 15, n ? (shareT / 3 + (2 * shareI) / 3) / n : 0, `title on ${shareT}, picture on ${shareI} of ${n}`, 'og: or twitter: title a third, picture two thirds'),
    part('Each page declares its language', 10, share(lang, n), `${lang} of ${n}`, 'a lang attribute on <html> that is a language tag'),
    part('Titles are distinct', 5, share(count(distinctTitle), n), `${count(distinctTitle)} of ${n}`),
    part('Descriptions are distinct', 5, share(count(distinctDesc), n), `${count(distinctDesc)} of ${n}`),
  ];
  return { score: n ? total(parts) : 0, parts };
}

// ---------------------------------------------------------------------------------------------
// Links. `crawl` is what the crawler found:
//   pages: [{ url, status, depth, noindex, robotsBlocked, canonical, canonicalStatus, outLinks: [url], contextualLinks }]
//   targets: Map(url -> final status) of every internal link target, pages and files
//   redirectedTargets: number of internal targets that answered with a redirect first
//   sitemap: { found, parsed, urls: [{ loc, lastmod, status, redirected }] } | null
//   robots: { status, text, blocksAll, namesSitemap }
//   capped: true if the crawl stopped at its limit
// A draft that closes itself to search engines on purpose loses the "draftGate" parts; the report says so.
// Those are the parts a closed site loses by being closed: the way in for crawlers and for indexing,
// and, when its sitemap lists nothing (a closed site has no page to list), the parts that only a
// listed address can earn: entries that answer, their dates, the robots file's pointer to the
// sitemap, and the orphan count that needs them. An open site with an empty sitemap loses the same
// points, but none of them is the gate's.

export function scoreLinks(crawl) {
  const html = crawl.pages.filter((p) => p.status === 200 && p.isHtml !== false);
  const n = html.length;
  const targets = [...crawl.targets.entries()];
  const broken = targets.filter(([, s]) => !(s >= 200 && s < 400));
  const sm = crawl.sitemap;
  const smUrls = sm?.urls || [];
  const byUrl = new Map(html.map((p) => [p.url, p]));
  // A sitemap entry is good when it answers 200 at that address, and, if it is a page read in the
  // crawl, that page is open to indexing and names itself canonical (Google: list preferred addresses).
  const smGood = (u) => u.status === 200 && !u.redirected && (!byUrl.has(u.loc) || (!byUrl.get(u.loc).noindex && (!byUrl.get(u.loc).canonical || byUrl.get(u.loc).canonical === u.loc)));
  const smOk = smUrls.filter(smGood).length;
  const indexable = html.filter((p) => !p.noindex && !p.robotsBlocked && (!p.canonical || p.canonical === p.url));
  const inSitemap = new Set(smUrls.map((u) => u.loc));
  const covered = indexable.filter((p) => inSitemap.has(p.url)).length;
  const canonOk = html.filter((p) => p.canonical === p.url && p.canonicalStatus === 200).length;
  // Pages a visitor cannot reach by links: in the sitemap, answering, and never reached by the crawl
  // (as a page or as a link target), compared by the address each lands on after redirects.
  const reached = new Set([...crawl.pages.map((p) => p.url), ...[...crawl.targets.entries()].filter(([, s]) => s === 200).map(([u]) => u), ...(crawl.finals ? [...crawl.finals.values()] : [])]);
  // A build of this generator, scored here, also says which pages it holds (its build.json:
  // `listed` in a draft, which lists nothing in its sitemap, else `indexed`), as crawl.listed. With
  // no sitemap entries to compare with, orphans are measured against that list.
  const fromBuild = !smUrls.length && crawl.listed?.length ? crawl.listed : null;
  const orphans = fromBuild
    ? fromBuild.filter((u) => !reached.has(u)).map((loc) => ({ loc }))
    : smUrls.filter((u) => u.status === 200 && !reached.has(u.loc) && !reached.has(u.final));
  const universe = n + orphans.length;
  const shallow = html.filter((p) => p.depth <= 3).length;
  const ctx = median(html.map((p) => p.contextualLinks));
  const r = crawl.robots || {};
  const home = html.find((p) => p.isHome) || html.find((p) => p.depth === 0);
  const closed = Boolean(r.blocksAll || home?.noindex || (n && html.filter((p) => p.noindex).length > n / 2));
  const unlisted = closed && !smUrls.length; // a closed site's sitemap lists nothing: what only entries earn is the gate's
  const gate = (x, when = true) => (when ? { ...x, draftGate: true } : x);
  const parts = [
    part('Internal links that answer', 30, targets.length ? 1 - 5 * share(broken.length, targets.length) : 0,
      `${targets.length - broken.length} of ${targets.length} distinct targets${crawl.targetsSkipped ? `; ${crawl.targetsSkipped} more not checked (the limit is ${crawl.maxTargets})` : ''}`,
      'every 1% of targets that are broken costs 5% of these points'),
    part('A sitemap that parses', 5, sm?.parsed ? 1 : 0, sm?.found ? (sm.parsed ? `${smUrls.length} addresses` : 'does not parse') : 'none found', ''),
    gate(part('Sitemap addresses answer 200 with no redirect, open to indexing and canonical', 5, smUrls.length ? share(smOk, smUrls.length) : 0, `${smOk} of ${smUrls.length}`), unlisted),
    gate(part('Indexable pages listed in the sitemap', 5, indexable.length ? share(covered, indexable.length) : 0, `${covered} of ${indexable.length}`), closed),
    gate(part('Sitemap entries carry a last-modified date', 5, smUrls.length ? share(smUrls.filter((u) => u.lastmod).length, smUrls.length) : 0, `${smUrls.filter((u) => u.lastmod).length} of ${smUrls.length}`), unlisted),
    part('A robots file answers', 3, r.status === 200 ? 1 : 0, r.status ?? 'none'),
    gate(part('The robots file lets search and AI crawlers in', 4, r.status === 200 && r.crawlers ? share(r.crawlers.filter((c) => c.allowed).length, r.crawlers.length) : 1,
      r.crawlers ? (r.crawlers.every((c) => c.allowed) ? 'all six' : `shut to ${r.crawlers.filter((c) => !c.allowed).map((c) => c.agent).join(', ')}`) : 'no robots file: open',
      `each of ${ROBOT_AGENTS.join(', ')}, by the group that names it, else "*"`), closed),
    gate(part('The robots file names the sitemap', 3, r.namesSitemap ? 1 : 0, r.namesSitemap ? 'yes' : 'no'), unlisted),
    part('Pages name themselves as canonical, and that address answers', 10, share(canonOk, n), `${canonOk} of ${n}`),
    gate(part('No orphan pages (sitemap pages that no link reaches)', 10, crawl.capped || (!smUrls.length && !fromBuild) ? 0.5 : 1 - share(orphans.length, universe),
      crawl.capped ? 'crawl stopped at its limit: unmeasured' : smUrls.length ? `${orphans.length} orphan(s)` : fromBuild ? `${orphans.length} orphan(s) of the build's ${fromBuild.length} pages` : 'no sitemap entries to compare with: unmeasured', 'unmeasured counts half'), unlisted && !crawl.capped && !fromBuild),
    part('Pages within three clicks of home', 5, share(shallow, n), `${shallow} of ${n}`),
    part('Links in the text of a page (not menu or footer): 3 or more per page', 5, Number.isFinite(ctx) ? ctx / 3 : 0, `median ${Number.isFinite(ctx) ? ctx : 0} per page`),
    gate(part('Pages open to indexing (no noindex, not blocked by robots)', 10, share(html.filter((p) => !p.noindex && !p.robotsBlocked).length, n), `${html.filter((p) => !p.noindex && !p.robotsBlocked).length} of ${n}`), closed),
  ];
  return {
    score: total(parts), parts,
    // The same parts with the gate's at full points: what the links would score with the lock
    // lifted and nothing else changed. An open site has no gate part, so this is its score.
    publishableScore: total(parts.map((x) => (x.draftGate ? { ...x, points: x.max } : x))),
    broken: broken.map(([u, s]) => ({ url: u, status: s })), orphans: orphans.map((u) => u.loc),
    redirectedTargets: crawl.redirectedTargets || 0,
    draftGatePoints: round(parts.filter((x) => x.draftGate).reduce((s, x) => s + (x.max - x.points), 0), 1),
  };
}

// The four scores summed, out of 400, two ways. `plain` is the site as it is served. `publishable`
// sets aside only the links points a draft loses by closing itself to search on purpose (its own
// robots file or noindex, as the crawl read them: `draft`), and nothing else. A site that is not a
// draft, or that loses nothing to the lock, gets the same number twice. Works on a result read
// back from an older --json file too: one with no publishable links score falls back to adding
// the gate's lost points to its links score.
export function siteTotals(r) {
  const s = r?.scores;
  if (!s) return null;
  const four = ['speed', 'schema', 'feeds', 'links'].map((k) => s[k]);
  if (!four.every(Number.isFinite)) return null;
  const plain = four.reduce((a, b) => a + b, 0);
  if (!r.draft) return { plain, publishable: plain, lockPoints: 0 };
  const lifted = Number.isFinite(r.links?.publishableScore) ? r.links.publishableScore : Math.min(100, round(s.links + (r.links?.draftGatePoints || 0)));
  const publishable = plain - s.links + Math.max(s.links, lifted);
  return { plain, publishable, lockPoints: publishable - plain };
}

// The crawlers whose way in is checked: two search engines, and the AI crawlers that fetch pages
// for answers and for search (OpenAI's two, Anthropic's, Perplexity's).
export const ROBOT_AGENTS = ['Googlebot', 'Bingbot', 'GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot'];

// ---------------------------------------------------------------------------------------------
// robots.txt: the group that applies to every crawler ("*"), read as Google reads it
// (the longest matching rule wins; Allow wins a tie; "*" and "$" in a path).
export function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  const sitemaps = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'sitemap') { sitemaps.push(val); continue; }
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val });
  }
  // A crawler obeys only the group(s) that name it; if none does, the "*" group (Google: groups are not combined).
  const rulesFor = (agent = '*') => {
    const own = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
    return (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  };
  const toRe = (p) => new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$')}`);
  const allowed = (path, agent = '*') => {
    let best = null;
    for (const r of rulesFor(agent)) {
      if (!r.path) continue;
      if (toRe(r.path).test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    }
    return !best || best.allow;
  };
  return { sitemaps, allowed, blocksAll: !allowed('/'), crawlers: ROBOT_AGENTS.map((agent) => ({ agent, allowed: allowed('/', agent) })) };
}

// Is this page an article? Its Open Graph type says so, its data holds an article, or its address
// sits one level under a blog-like folder (and is not a topic, tag or paged listing).
export function looksLikeArticle({ path, ogType, jsonld = [] }) {
  if (ogType === 'article') return true;
  if (jsonld.some((t) => /"@type"\s*:\s*(\[[^\]]*)?"(Article|BlogPosting|NewsArticle|TechArticle)"/.test(t))) return true;
  return /^\/(blog|articles?|insights|news|posts?|journal)\/(?!(topics?|tags?|category|categories|page|authors?)(\/|$))[^/]+\/?(index\.html)?$/.test(path);
}

// A page's publication date: its Open Graph article:published_time; else the datePublished of the
// first article in its data (not of whatever node comes first: a list of related articles may lead);
// else the first datePublished in its data; else none.
export function publishedOf({ published = null, jsonld = [] }) {
  if (published) return published;
  let first = null;
  for (const text of jsonld) {
    let doc;
    try { doc = JSON.parse(text); } catch { continue; }
    for (const n of nodesOf(doc)) {
      const d = [].concat(n.datePublished ?? []).find((x) => typeof x === 'string' && x.trim());
      if (!d) continue;
      if (isType(n, ARTICLE_TYPES)) return d;
      first ??= d;
    }
  }
  return first ?? ((jsonld.join('\n').match(/"datePublished"\s*:\s*"([^"]+)"/) || [])[1] || null);
}

// ---------------------------------------------------------------------------------------------
// Reading. Everything below talks to a server, through Playwright (its request context for files,
// its browser for parsing and for speed).

// Runs inside a blank page: parses an HTML string as a browser would, without running it.
const PARSE_HTML = (html) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const q = (s) => [...doc.querySelectorAll(s)];
  const meta = (s) => doc.querySelector(s)?.getAttribute('content') ?? null;
  const main = doc.querySelector('main') || doc.body;
  const contextual = main ? [...main.querySelectorAll('a[href]')].filter((a) => !a.closest('nav,header,footer,[role="navigation"]')).map((a) => a.getAttribute('href')) : [];
  return {
    base: doc.querySelector('base[href]')?.getAttribute('href') || null,
    canonical: doc.querySelector('link[rel~="canonical"]')?.getAttribute('href') || null,
    robots: (meta('meta[name="robots" i]') || '') + ' ' + (meta('meta[name="googlebot" i]') || ''),
    ogType: meta('meta[property="og:type"]'),
    published: meta('meta[property="article:published_time"]'),
    feeds: q('link[rel~="alternate"][href]').filter((l) => /rss|atom/i.test(l.getAttribute('type') || '')).map((l) => ({ href: l.getAttribute('href'), type: l.getAttribute('type') })),
    jsonFeeds: q('link[rel~="alternate"][href]').filter((l) => /feed\+json/i.test(l.getAttribute('type') || '')).map((l) => l.getAttribute('href')),
    jsonld: q('script[type="application/ld+json" i]').map((s) => s.textContent),
    microdata: q('[itemscope]').length,
    rdfa: q('[typeof]').length,
    links: q('a[href]').map((a) => a.getAttribute('href')),
    contextual,
    basics: {
      title: doc.querySelector('head title')?.textContent ?? doc.querySelector('title')?.textContent ?? '',
      description: meta('meta[name="description" i]') || '',
      h1s: q('h1').map((h) => h.textContent),
      lang: doc.documentElement.getAttribute('lang') || '',
      imgs: q('img').length,
      imgsWithAlt: q('img').filter((i) => i.hasAttribute('alt')).length,
      shareTitle: meta('meta[property="og:title"]') || meta('meta[name="twitter:title" i]') || '',
      shareImage: meta('meta[property="og:image"]') || meta('meta[name="twitter:image" i]') || '',
    },
  };
};

// Runs inside a blank page: parses a feed or a sitemap as XML.
const PARSE_XML = (xml) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) return { error: err.textContent.split('\n')[0].slice(0, 120) };
  const root = doc.documentElement;
  const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
  const text = (el, name) => kids(el, name)[0]?.textContent.trim() || '';
  if (root.localName === 'urlset') return { kind: 'urlset', urls: kids(root, 'url').map((u) => ({ loc: text(u, 'loc'), lastmod: text(u, 'lastmod') })) };
  if (root.localName === 'sitemapindex') return { kind: 'sitemapindex', sitemaps: kids(root, 'sitemap').map((s) => text(s, 'loc')) };
  if (root.localName === 'rss') {
    const ch = kids(root, 'channel')[0];
    if (!ch) return { error: 'an rss file with no channel' };
    const self = [...ch.children].find((c) => c.localName === 'link' && c.namespaceURI === 'http://www.w3.org/2005/Atom' && c.getAttribute('rel') === 'self');
    const plain = [...ch.children].find((c) => c.localName === 'link' && !c.namespaceURI);
    return {
      kind: 'rss',
      channel: { title: text(ch, 'title'), link: plain?.textContent.trim() || '', description: text(ch, 'description'), language: text(ch, 'language'), self: self?.getAttribute('href') || '', updated: text(ch, 'lastBuildDate') || text(ch, 'pubDate') },
      items: kids(ch, 'item').map((it) => ({
        title: text(it, 'title'), link: [...it.children].find((c) => c.localName === 'link' && !c.namespaceURI)?.textContent.trim() || '',
        id: text(it, 'guid'), date: text(it, 'pubDate'),
        content: [...it.children].some((c) => c.localName === 'encoded' && c.textContent.trim().length > 200) || text(it, 'description').length >= 500,
        author: Boolean(text(it, 'creator') || text(it, 'author')), categories: kids(it, 'category').length,
      })),
    };
  }
  if (root.localName === 'feed') {
    const link = (el, rel) => [...el.children].find((c) => c.localName === 'link' && (c.getAttribute('rel') || 'alternate') === rel)?.getAttribute('href') || '';
    return {
      kind: 'atom',
      channel: { title: text(root, 'title'), link: link(root, 'alternate'), description: text(root, 'subtitle'), language: root.getAttribute('xml:lang') || '', self: link(root, 'self'), updated: text(root, 'updated') },
      items: kids(root, 'entry').map((e) => ({
        title: text(e, 'title'), link: link(e, 'alternate'), id: text(e, 'id'), date: text(e, 'updated') || text(e, 'published'),
        content: (kids(e, 'content')[0]?.textContent.trim().length || 0) > 200, author: Boolean(kids(e, 'author')[0] || kids(root, 'author')[0]), categories: kids(e, 'category').length,
      })),
    };
  }
  return { error: `the root element is <${root.localName}>, not a feed or sitemap` };
};

// Small pool: runs `fn` over `items`, `n` at a time.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// One address read as a crawler reads it: redirects followed one by one (at most 5). A host that
// answers "too many requests" (429) or "unavailable" (503) is asked again, up to three times, after
// the wait it names (at most 10 s) or 2 s, so a busy live host does not read as broken links.
// `allow`, if given, says which addresses may be asked: any other, a redirect's included, is not
// asked, and comes back with status 0 and `offHost`.
async function fetchFollow(api, url, { body = true, allow = null } = {}) {
  const chain = [];
  let u = url;
  let retries = 0;
  for (let hop = 0; hop < 6; hop++) {
    if (allow && !allow(u)) return { url, finalUrl: u, status: 0, error: 'on another host: not asked', offHost: true, chain };
    let res;
    try { res = await api.get(u, { maxRedirects: 0, timeout: 30000, failOnStatusCode: false }); } catch (e) { return { url, finalUrl: u, status: 0, error: String(e.message).split('\n')[0], chain }; }
    const status = res.status();
    if ((status === 429 || status === 503) && retries < 3) {
      retries += 1;
      const wait = Math.min(10, Number(res.headers()['retry-after']) || 2) * 1000;
      await res.dispose();
      await new Promise((ok) => setTimeout(ok, wait));
      hop -= 1;
      continue;
    }
    if (status >= 300 && status < 400 && res.headers().location) {
      chain.push(status);
      try { u = new URL(res.headers().location, u).href; } catch { await res.dispose(); return { url, finalUrl: u, status: 0, error: 'a redirect to an address that is not one', chain }; }
      await res.dispose();
      continue;
    }
    const headers = res.headers();
    const text = body ? await res.text().catch(() => '') : '';
    await res.dispose();
    return { url, finalUrl: u, status, headers, text, chain };
  }
  return { url, finalUrl: u, status: 0, error: 'more than 5 redirects', chain };
}

// Addresses are compared without their fragment or their tracking tags (utm_ and the like, which
// make no new page), and "x/index.html" is the same page as "x/". Any other query is kept, sorted:
// "?page=2" is a page of its own, as a search engine reads it.
const TRACKING = /^(utm_[a-z0-9_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|ref)$/i;
export function normalise(href, base, aliases = []) {
  let u;
  if (typeof href !== 'string' || !href.trim()) return null;
  try { u = new URL(href, base); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.hash = '';
  for (const k of [...new Set(u.searchParams.keys())]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  if (!u.searchParams.size) u.search = '';
  for (const a of aliases) if (u.origin === a.from) { const v = new URL(u.pathname + u.search, a.to); u = v; }
  u.pathname = u.pathname.replace(/\/index\.html$/, '/');
  return u.href;
}

// Is this address on this machine? (A site served here for scoring.)
export function isLocalAddress(u) {
  try { const h = new URL(u).hostname; return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '[::1]'; } catch { return false; }
}

// Crawls a site from its home page. `origin` is where it is served; the home page's canonical
// origin, if another, is read as the same site (a site built here names its future address).
// A site served on this machine is scored without leaving it: every request (robots, sitemaps and
// their entries, pages, canonical addresses, the feed and its items, and each redirect) goes to
// the address it is served at, or is not made; what was not asked is listed in `notAsked`. Only a
// live address reaches outside.
export async function crawlSite({ api, parser, home, maxPages = 600, maxTargets = 1500, concurrency = 4, log = () => {} }) {
  const homeOrigin = new URL(home).origin;
  const allow = isLocalAddress(home) ? (u) => { try { return new URL(u).origin === homeOrigin; } catch { return false; } } : null;
  const notAsked = new Set();
  const get = async (u, opts = {}) => {
    const r = await fetchFollow(api, u, { ...opts, allow });
    if (r.offHost) notAsked.add(r.finalUrl);
    return r;
  };
  const first = await get(home);
  if (first.status !== 200) throw new Error(`the home page answered ${first.status || first.error}`);
  // A home address that redirects to another host (a "www" form to the bare one) is read as the
  // site it lands on, and the redirect is recorded.
  const origin = new URL(first.finalUrl).origin;
  const homeRedirect = first.chain.length ? { from: home, to: first.finalUrl, statuses: first.chain } : null;
  const firstParsed = await parser.evaluate(PARSE_HTML, first.text);
  const aliases = [];
  let c = null;
  try { c = firstParsed.canonical ? new URL(firstParsed.canonical, first.finalUrl) : null; } catch { /* not an address: no alias */ }
  if (c && c.origin !== origin) aliases.push({ from: c.origin, to: origin });
  const norm = (h, b) => normalise(h, b, aliases);
  const internal = (u) => u && new URL(u).origin === origin;

  // robots and sitemap
  const robotsRes = await get(`${origin}/robots.txt`);
  const robotsText = robotsRes.status === 200 ? robotsRes.text : '';
  const robots = parseRobots(robotsText);
  const sitemapUrls = (robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`]).map((s) => norm(s, origin)).filter(Boolean);
  let sitemap = null;
  const seenMaps = new Set();
  const readMap = async (u) => {
    if (seenMaps.has(u) || seenMaps.size > 25) return;
    seenMaps.add(u);
    const r = await get(u);
    if (!sitemap) sitemap = { found: false, parsed: false, urls: [] };
    if (r.status !== 200) return;
    sitemap.found = true;
    const x = await parser.evaluate(PARSE_XML, r.text);
    if (x.kind === 'urlset') { sitemap.parsed = true; sitemap.urls.push(...x.urls.map((e) => ({ loc: norm(e.loc, u), lastmod: e.lastmod })).filter((e) => e.loc)); }
    if (x.kind === 'sitemapindex') { sitemap.parsed = true; for (const s of x.sitemaps) await readMap(norm(s, u)); }
  };
  for (const s of sitemapUrls) await readMap(s);

  // the crawl, breadth first
  const pages = new Map();
  const queue = [{ url: norm(first.finalUrl, origin), depth: 0, prefetched: first }];
  const queued = new Set([queue[0].url]);
  const redirectedTargets = new Set();
  const targetStatus = new Map();
  const finals = new Map(); // address asked -> address it landed on, after redirects
  let capped = false;
  while (queue.length) {
    const batch = queue.splice(0, concurrency * 4);
    await pool(batch, concurrency, async ({ url, depth, prefetched }) => {
      if (pages.size >= maxPages) { capped = true; return; }
      const r = prefetched || await get(url);
      const type = r.headers?.['content-type'] || '';
      const finalUrl = norm(r.finalUrl, origin);
      targetStatus.set(url, r.status);
      if (finalUrl) finals.set(url, finalUrl);
      if (r.chain.length) redirectedTargets.add(url);
      if (r.status !== 200 || !/html/.test(type) || !internal(finalUrl)) return;
      if (pages.has(finalUrl)) return;
      const d = await parser.evaluate(PARSE_HTML, r.text);
      let base = r.finalUrl;
      try { if (d.base) base = new URL(d.base, r.finalUrl).href; } catch { /* a base that is not an address is ignored */ }
      const out = [...new Set(d.links.map((h) => norm(h, base)).filter(internal))].filter((u) => u !== finalUrl);
      const contextual = new Set(d.contextual.map((h) => norm(h, base)).filter(internal).filter((u) => u !== finalUrl));
      const path = new URL(finalUrl).pathname;
      const xRobots = r.headers?.['x-robots-tag'] || '';
      pages.set(finalUrl, {
        url: finalUrl, status: 200, depth, isHtml: true, isHome: depth === 0, path,
        noindex: /noindex/i.test(d.robots + ' ' + xRobots), robotsBlocked: !robots.allowed(path, 'Googlebot'),
        canonical: d.canonical ? norm(d.canonical, base) : null,
        ogType: d.ogType, published: publishedOf(d), jsonld: d.jsonld, microdata: d.microdata, rdfa: d.rdfa,
        feeds: d.feeds.map((f) => ({ ...f, href: norm(f.href, base) })), jsonFeeds: d.jsonFeeds.map((h) => norm(h, base)),
        feedLinks: d.feeds.length, outLinks: out, contextualLinks: contextual.size, basics: d.basics,
      });
      for (const u of out) {
        if (queued.has(u)) continue;
        queued.add(u);
        // Only what looks like a page is crawled; files are only checked to answer.
        if (/\.(xml|json|txt|pdf|png|jpe?g|gif|svg|webp|avif|ico|css|js|zip|mp4|mp3|woff2?)$/i.test(new URL(u).pathname)) continue;
        queue.push({ url: u, depth: depth + 1 });
      }
    });
    log(`  crawled ${pages.size} pages`);
  }

  // every internal link target answers? (pages already read count as read)
  const allTargets = [...new Set([...pages.values()].flatMap((p) => p.outLinks))];
  const unchecked = allTargets.filter((u) => !targetStatus.has(u));
  const toCheck = unchecked.slice(0, maxTargets);
  const targetsSkipped = unchecked.length - toCheck.length;
  if (targetsSkipped) log(`  ${targetsSkipped} link targets beyond the limit of ${maxTargets} not checked`);
  await pool(toCheck, concurrency, async (u) => {
    const r = await get(u, { body: false });
    targetStatus.set(u, r.status);
    const f = norm(r.finalUrl, origin);
    if (f) finals.set(u, f);
    if (r.chain.length) redirectedTargets.add(u);
  });
  const targets = new Map(allTargets.filter((u) => targetStatus.has(u)).map((u) => [u, targetStatus.get(u)]));

  // the sitemap's own addresses
  if (sitemap?.urls.length) {
    await pool(sitemap.urls, concurrency, async (e) => {
      if (pages.has(e.loc) && targetStatus.get(e.loc) === 200 && !redirectedTargets.has(e.loc)) { e.status = 200; e.redirected = false; return; }
      const r = await get(e.loc, { body: false });
      e.status = r.status;
      e.redirected = r.chain.length > 0;
      e.final = norm(r.finalUrl, origin);
    });
  }

  // canonical addresses answer?
  for (const p of pages.values()) {
    if (!p.canonical) continue;
    if (!targetStatus.has(p.canonical)) { const r = await get(p.canonical, { body: false }); targetStatus.set(p.canonical, r.chain.length ? 300 : r.status); }
    p.canonicalStatus = targetStatus.get(p.canonical);
  }

  return {
    origin, aliases, homeRedirect, pages: [...pages.values()], targets, finals, redirectedTargets: redirectedTargets.size,
    sitemap, robots: { status: robotsRes.status, text: robotsText, blocksAll: robotsRes.status === 200 && robots.blocksAll, namesSitemap: robots.sitemaps.length > 0, crawlers: robotsRes.status === 200 ? robots.crawlers : null },
    capped, maxPages, targetsSkipped, maxTargets, get, notAsked,
  };
}

// The site's main feed: the first RSS or Atom feed the home page names, else the first that any
// page names, else one at a usual address (found that way it earns no points for being named).
export async function readFeed({ api, parser, crawl, concurrency = 4 }) {
  const get = crawl.get || ((u, o) => fetchFollow(api, u, o));
  const home = crawl.pages.find((p) => p.isHome);
  const named = home?.feeds[0]?.href || crawl.pages.find((p) => p.feeds.length)?.feeds[0].href;
  let url = named;
  let r = null;
  if (!url) {
    for (const guess of ['/feed.xml', '/rss.xml', '/feed', '/atom.xml', '/index.xml', '/feed/', '/rss/']) {
      const x = await get(crawl.origin + guess);
      if (x.status === 200 && /<(rss|feed)[\s>]/.test(x.text.slice(0, 2000))) { url = crawl.origin + guess; r = x; break; }
    }
  }
  if (!url) return { feed: null, itemStatus: new Map(), homeLinked: false };
  r = r || await get(url);
  const parsed = r.status === 200 ? await parser.evaluate(PARSE_XML, r.text) : null;
  const norm = (h) => normalise(h, url, crawl.aliases);
  // An item with no link has none: it is not given the feed's own address.
  if (parsed?.items) for (const it of parsed.items) it.link = it.link ? (norm(it.link) || '') : '';
  const itemStatus = new Map();
  const known = new Map(crawl.pages.map((p) => [p.url, 200]));
  await pool((parsed?.items || []).filter((it) => it.link), concurrency, async (it) => {
    if (known.has(it.link)) { itemStatus.set(it.link, 200); it.final = it.link; return; }
    const x = await get(it.link, { body: false });
    // An item whose address redirects is not counted as answering: a feed should give the page's own address.
    itemStatus.set(it.link, x.chain.length ? 300 + (x.status === 200 ? 0 : 1) : x.status);
    it.final = normalise(x.finalUrl, url, crawl.aliases) || it.link;
  });
  return {
    feed: { url, linked: Boolean(named), status: r.status, contentType: r.headers?.['content-type'] || '', parsed, bytes: r.text?.length || 0 },
    itemStatus, homeLinked: Boolean(home?.feeds.length),
    jsonFeed: home?.jsonFeeds[0] || null,
  };
}

// Pick the pages whose speed is measured: home, then the first page of each other top-level
// folder in the order the crawl met them, up to `n`. Articles count as one folder.
export function pickSpeedPages(pages, n = 6) {
  const out = [];
  const folders = new Set();
  const home = pages.find((p) => p.isHome);
  if (home) { out.push(home.url); folders.add(''); }
  for (const p of [...pages].sort((a, b) => a.depth - b.depth)) {
    if (out.length >= n) break;
    const folder = p.path.split('/').filter(Boolean)[0] || '';
    if (folders.has(folder)) continue;
    folders.add(folder);
    out.push(p.url);
  }
  // One article, if the site has one and none is in yet.
  const art = pages.find((p) => looksLikeArticle(p) && !p.isHome);
  if (art && !out.includes(art.url)) { if (out.length >= n) out.pop(); out.push(art.url); }
  return out;
}

// Runs before the page: records paints, shifts and long tasks.
const OBSERVE = () => {
  window.__sc = { fcp: 0, lcp: 0, shifts: [], long: [] };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__sc.fcp = e.startTime; }).observe({ type: 'paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__sc.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__sc.shifts.push([e.startTime, e.value]); }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__sc.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  } catch { /* the numbers stay 0 */ }
};

// Layout shift as Chrome defines it: shifts grouped in session windows (a gap under 1 s, a window
// at most 5 s long), and the largest window's sum.
export function clsOf(shifts) {
  let best = 0;
  let sum = 0;
  let start = -Infinity;
  let last = -Infinity;
  for (const [t, v] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (t - last >= 1000 || t - start >= 5000) { sum = 0; start = t; }
    sum += v;
    last = t;
    best = Math.max(best, sum);
  }
  return best;
}

// One load of one page on a phone, under THROTTLE, with an empty cache. Requests to other hosts
// are stopped and listed: this network does not let them through, so their cost cannot be timed.
export async function measureOnce(browser, url, { settle = 2500 } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true, timezoneId: 'Europe/London' });
  const page = await context.newPage();
  const origin = new URL(url).origin;
  const third = new Set();
  await page.addInitScript(OBSERVE);
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('data:') || u.startsWith('blob:') || new URL(u).origin === origin) return route.continue();
    third.add(new URL(u).host);
    return route.abort();
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: THROTTLE.latency, downloadThroughput: THROTTLE.download, uploadThroughput: THROTTLE.upload });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE.cpu });
  let bytes = 0;
  let requests = 0;
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; requests += 1; });
  try {
    const res = await page.goto(url, { waitUntil: 'load', timeout: 90000 });
    await page.waitForTimeout(settle);
    const m = await page.evaluate(() => window.__sc);
    // Total blocking time: each long task's time over 50 ms, from first paint on (Lighthouse stops
    // at "time to interactive"; here every long task until the page has settled is counted).
    const tbt = m.long.filter(([s, d]) => s + d > m.fcp).reduce((sum, [s, d]) => sum + Math.max(0, d - 50 - Math.max(0, m.fcp - s)), 0);
    return { status: res?.status() ?? 0, fcp: m.fcp, lcp: m.lcp || m.fcp, cls: clsOf(m.shifts), tbt, bytes, requests, thirdParty: [...third] };
  } finally {
    await context.close();
  }
}

export async function measureSpeed(browser, urls, { runs = 3, log = () => {} } = {}) {
  const out = [];
  for (const url of urls) {
    const rs = [];
    for (let i = 0; i < runs; i++) {
      try { rs.push(await measureOnce(browser, url)); } catch (e) { log(`  ${url}: ${String(e.message).split('\n')[0]}`); }
    }
    // A run in which nothing was painted measured nothing, and is dropped.
    const ok = rs.filter((r) => r.status === 200 && r.fcp > 0);
    if (ok.length) out.push({ url, runs: ok, thirdParty: [...new Set(ok.flatMap((r) => r.thirdParty))], requests: median(ok.map((r) => r.requests)) });
    log(`  speed: ${url} (${ok.length} run(s))`);
  }
  return out;
}

// The whole scorecard for one site, served at `home`.
// listed: for a build of this generator, the addresses of the pages it holds (from its build.json),
// against which orphans are measured when its sitemap lists nothing, as a draft's does.
export async function scoreSite({ chromium, home, label, maxPages, speedPages = 6, runs = 3, proxy, listed = null, log = () => {} }) {
  const { request } = createRequire(import.meta.url)('playwright');
  // A proxy is used only for a live site; a site served on this machine is reached directly.
  const viaProxy = proxy && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(home) ? { proxy: { server: proxy } } : {};
  const api = await request.newContext({ ...viaProxy, userAgent: 'Mozilla/5.0 (compatible; site-scorecard/1.0)' });
  const browser = await chromium.launch(viaProxy);
  // The page that parses HTML and XML strings. If it is closed or crashes, a fresh one takes over
  // and the same string is parsed again, once.
  let blank = await browser.newPage();
  const parserPage = {
    async evaluate(fn, arg) {
      try { return await blank.evaluate(fn, arg); } catch (e) {
        if (!/closed|crash/i.test(String(e.message))) throw e;
        await blank.close().catch(() => {});
        blank = await browser.newPage();
        return blank.evaluate(fn, arg);
      }
    },
    close: () => blank.close(),
  };
  try {
    log(`${label}: crawling ${home}`);
    const crawl = await crawlSite({ api, parser: parserPage, home, ...(maxPages ? { maxPages } : {}), log });
    if (listed?.length) crawl.listed = listed.map((p) => new URL(p, home).href);
    for (const p of crawl.pages) p.isArticle = looksLikeArticle(p);
    const feedRead = await readFeed({ api, parser: parserPage, crawl });
    const speedUrls = pickSpeedPages(crawl.pages, speedPages);
    log(`${label}: measuring speed on ${speedUrls.length} pages, ${runs} runs each`);
    const speedPagesMeasured = await measureSpeed(browser, speedUrls, { runs, log });
    const speed = scoreSpeed(speedPagesMeasured);
    speed.requests = speedPagesMeasured.map((p) => ({ url: p.url, requests: p.requests, thirdParty: p.thirdParty }));
    const schema = scoreSchema(crawl.pages);
    const feeds = scoreFeeds({ feed: feedRead.feed, pages: crawl.pages, itemStatus: feedRead.itemStatus, homeLinked: feedRead.homeLinked });
    const links = scoreLinks(crawl);
    const basics = scoreBasics(crawl.pages);
    const dates = crawl.pages.filter((p) => p.isArticle).length;
    const result = {
      label, home, readAt: new Date().toISOString(),
      pages: crawl.pages.length, articles: dates, capped: crawl.capped, maxPages: crawl.maxPages, targetsSkipped: crawl.targetsSkipped, maxTargets: crawl.maxTargets,
      notAsked: [...crawl.notAsked].sort(), aliases: crawl.aliases, homeRedirect: crawl.homeRedirect,
      // A site that shuts itself: robots closes it, or its home page or most pages say noindex.
      draft: crawl.robots.blocksAll || Boolean(crawl.pages.find((p) => p.isHome)?.noindex) || crawl.pages.filter((p) => p.noindex).length > crawl.pages.length / 2,
      feed: feedRead.feed ? { url: feedRead.feed.url, kind: feedRead.feed.parsed?.kind, items: feedRead.feed.parsed?.items?.length ?? 0, bytes: feedRead.feed.bytes } : null,
      jsonFeed: feedRead.jsonFeed,
      speed, schema, feeds, links, basics,
      scores: { speed: speed.score, schema: schema.score, feeds: feeds.score, links: links.score, basics: basics.score },
    };
    const t = siteTotals(result);
    result.scores.total = t.plain;
    result.scores.publishable = t.publishable;
    return result;
  } finally {
    await parserPage.close().catch(() => {});
    await browser.close();
    await api.dispose();
  }
}
