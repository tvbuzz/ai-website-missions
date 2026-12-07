// The facts part of a brief, drafted from an old site: who the business is, what it sells, its
// people, how to reach it, what it costs and what happens first. Every fact is drawn from the
// site's own words and carries them, with the page they stand on, and the mark "From your old
// site, please confirm": a brief holds only what the client's people say, so nothing here is
// the brief until one of them confirms it (src/confirm.js). Taste, likes and dislikes, is not
// drawn at all: it stays with the client.
//
// Each finder is a rule about where a kind of fact stands on a small business's site, in the
// order a person would look. None invents: a value is the words of the page, or a part of them
// (a name, a year, an address). What no rule finds is listed as missing, never guessed.
import crypto from 'node:crypto';
import { nodesOf, typesOf, squash } from './html.js';
import { oldKind } from './map.js';

export const MARK = 'From your old site, please confirm';

const ORG_TYPES = /^(Organization|Corporation|LocalBusiness|ProfessionalService|Store|Restaurant|LegalService|MedicalBusiness|HomeAndConstructionBusiness|FinancialService|EducationalOrganization|NGO|OnlineBusiness|[A-Za-z]*Business|[A-Za-z]*Service|[A-Za-z]*Store|Dentist|Physician|Attorney|AccountingService|RealEstateAgent|AutoRepair|Electrician|Plumber|GeneralContractor|RoofingContractor|HVACBusiness)$/;
const LEGAL_SUFFIX = '(?:Ltd|Limited|LLC|L\\.L\\.C\\.|Inc|Incorporated|LLP|plc|PLC|GmbH|Corp|Corporation|Pty\\.? Ltd|S\\.A\\.|B\\.V\\.|BV|AG|Co\\.)';
const PROFILE_HOSTS = /^(?:[a-z]+\.)?(linkedin\.com|facebook\.com|x\.com|twitter\.com|instagram\.com|youtube\.com|github\.com|crunchbase\.com|find-and-update\.company-information\.service\.gov\.uk|opencorporates\.com|bsky\.app|threads\.net|tiktok\.com|pinterest\.com|medium\.com|substack\.com)$/i;
const SHARE = /sharer|share\.php|shareArticle|intent\/tweet|\/share\?|\/sharing\/|addthis|pin\/create/i;
const JOB = /\b(founder|co-?founder|owner|director|managing director|partner|principal|chief|ceo|cto|cfo|coo|president|head of|lead|manager|surveyor|consultant|engineer|architect|designer|accountant|solicitor|lawyer|attorney|dentist|doctor|physiotherapist|therapist|advisor|adviser|analyst|scientist|specialist|officer|associate|editor|coach|trainer|chef|baker)\b/i;
const PERSON_NAME = /^(?:(?:Dr|Mr|Mrs|Ms|Mx|Prof)\.?\s+)?[A-Z][a-zà-ÿ'’-]+(?:\s+(?:[A-Z]\.|[A-Z][a-zà-ÿ'’-]+|van|von|de|da|del|di|le|la|du|bin|al)){1,3}$/;
const MONEY = /(?:[£$€¥₹]\s?\d[\d,]*(?:\.\d{1,2})?(?:\s?(?:k|m|bn))?|\b\d[\d,]*(?:\.\d{1,2})?\s?(?:GBP|USD|EUR|CAD|AUD|dollars|pounds|euros)\b)/i;
const DURATION = /\b(?:within|in|takes?|about|around|up to|under|for)?\s*(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty-?five|sixty|ninety|a few|several|\d+(?:\s?(?:-|–|to)\s?\d+)?|(?:one|two|three|four|five|six) to (?:two|three|four|five|six|seven|eight|ten))\s+(?:working |business |calendar )?(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\b(?:\s+of\s+the\s+\w+)?/i;
const UTILITY = /(^|\/)(wp-admin|wp-login|login|log-in|signin|sign-in|logout|register|cart|basket|checkout|account|my-account|search|feed|rss|xmlrpc|cgi-bin|print|tag|author|attachment|trackback|comments?)(\/|\.|$|\?)/i;

const host = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };

// A sentence of a block that holds the match, so that a fact's words are the page's own and short.
function sentenceOf(text, re) {
  const parts = String(text).split(/(?<=[.!?])\s+(?=[A-Z“"'(])/);
  return parts.find((p) => re.test(p)) || text;
}
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const words = (s) => squash(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const stripSite = (title, name) => {
  if (!title) return '';
  if (!name) return title;
  const re = new RegExp(`\\s*[|–—:·-]\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$|^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[|–—:·-]\\s*`, 'i');
  return squash(title.replace(re, '')) || title;
};

export function draftFacts(crawl) {
  const origin = crawl.site.origin;
  const url = (path) => `${origin}${path}`;
  const all = crawl.addresses.filter((a) => a.status === 200 && Array.isArray(a.blocks));
  // Pages a search engine would show: not marked noindex, not a copy that names another page as its own.
  const pages = all.filter((a) => !a.noindex && (!a.canonical || a.canonical === a.path || !all.some((b) => b.path === a.canonical)) && !UTILITY.test(a.path));
  const homePath = (() => { try { return new URL(crawl.site.home).pathname; } catch { return '/'; } })();
  const home = all.find((a) => a.path === homePath) || all.find((a) => a.path === '/') || all[0];
  if (!home) return { site: crawl.site.home, mark: MARK, facts: [], missing: ['the whole brief: no page of the site could be read'], draft: {}, people: [] };
  const facts = [];
  const missing = [];
  // A fact's id is drawn from what it says and where it was read, never from its place in the
  // list: answers given to one reading still name the same facts when the site is read again,
  // and a fact that changed is a new one, left unanswered.
  const ids = new Set();
  const add = (pointer, value, page, quote, how, extra = {}) => {
    const stem = `f-${crypto.createHash('sha1').update(JSON.stringify([pointer, value, url(page.path)])).digest('hex').slice(0, 10)}`;
    let id = stem;
    for (let k = 2; ids.has(id); k++) id = `${stem}-${k}`;
    ids.add(id);
    const f = { id, pointer, value, from: { url: url(page.path), words: clip(squash(quote), 400) }, how, mark: MARK, ...extra };
    facts.push(f);
    return f;
  };
  const nodes = (p) => (p.jsonld || []).flatMap((j) => nodesOf(j));
  const orgNode = (() => {
    for (const p of [home, ...pages]) for (const x of nodes(p)) if (typesOf(x).some((t) => ORG_TYPES.test(t)) && x.name) return { node: x, page: p };
    return null;
  })();
  const byPath = new Map(all.map((a) => [a.path, a]));
  const linkedFrom = new Map();
  for (const p of pages) for (const k of p.linksTo || []) linkedFrom.set(k, (linkedFrom.get(k) || 0) + 1);
  const blocksOf = (p, own = true) => (p.blocks || []).filter((b) => !own || !['nav', 'header', 'aside'].includes(b.zone));
  const footerBlocks = () => {
    const seen = new Map();
    for (const p of pages) for (const b of p.blocks || []) if (b.zone === 'footer') { const k = b.text; if (!seen.has(k)) seen.set(k, { b, p, count: 0 }); seen.get(k).count += 1; }
    return [...seen.values()];
  };
  const findPage = (re) => pages.filter((p) => !['article', 'listing', 'topic'].includes(oldKind(p)) && (re.test(p.path) || re.test(p.title || '') || re.test(p.headings?.[0]?.text || ''))).sort((a, b) => (linkedFrom.get(b.path) || 0) - (linkedFrom.get(a.path) || 0))[0] || null;

  // ---- who they are --------------------------------------------------------------------------
  // The name: the structured data's, else the site name in the share tags, else the part of the
  // page titles that most pages repeat, else the copyright line's.
  let name = null;
  if (orgNode) { name = squash(orgNode.node.name); add('/company/name', name, orgNode.page, `"name": "${orgNode.node.name}"`, 'the name in the site\'s structured data'); }
  if (!name && home.meta?.['og:site_name']) { name = home.meta['og:site_name']; add('/company/name', name, home, `og:site_name ${name}`, 'the site name in the share tags'); }
  if (!name) {
    const count = new Map();
    for (const p of pages) for (const part of String(p.title || '').split(/\s+[|–—·:-]\s+/).map(squash).filter(Boolean)) count.set(part, (count.get(part) || 0) + 1);
    const best = [...count.entries()].filter(([w]) => w.length <= 60).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= Math.max(2, Math.ceil(pages.length * 0.5))) { name = best[0]; add('/company/name', name, home, home.title, `the name that ${best[1]} of ${pages.length} page titles repeat`); }
  }
  const copyright = footerBlocks().map(({ b, p }) => ({ b, p, m: new RegExp(`(?:©|\\(c\\)|copyright)\\s*(?:\\d{4}\\s*(?:[-–]\\s*\\d{2,4})?\\s*)?([A-Z][\\w&'’ .,-]{1,80}?\\s${LEGAL_SUFFIX})\\.?(?=\\W|$)`, 'i').exec(b.text) })).find((x) => x.m);
  if (!name && copyright) { name = squash(copyright.m[1].replace(new RegExp(`[,\\s]+${LEGAL_SUFFIX}\\.?$`, 'i'), '')); add('/company/name', name, copyright.p, copyright.b.text, 'the name in the copyright line'); }
  if (!name) missing.push('/company/name');

  // The legal name: the structured data's, else a name with a company ending in the footer.
  if (orgNode?.node.legalName) add('/company/legal_name', squash(orgNode.node.legalName), orgNode.page, `"legalName": "${orgNode.node.legalName}"`, 'the legal name in the site\'s structured data');
  else if (copyright) add('/company/legal_name', squash(copyright.m[1]).replace(/\.$/, ''), copyright.p, copyright.b.text, 'the company name with its legal ending, in the copyright line');
  else {
    const reg = footerBlocks().map(({ b, p }) => ({ b, p, m: new RegExp(`\\b([A-Z][\\w&'’ .-]{1,60}\\s${LEGAL_SUFFIX})\\.?(?=[\\s,.;]|$)`).exec(b.text) })).find((x) => x.m && (!name || words(x.m[1]).includes(words(name).split(' ')[0])));
    if (reg) add('/company/legal_name', squash(reg.m[1]), reg.p, reg.b.text, 'the company name with its legal ending, in the footer');
    else missing.push('/company/legal_name');
  }

  // The same name with another legal ending elsewhere on the site (an address, the terms) is worth a question.
  const legal = facts.find((f) => f.pointer === '/company/legal_name');
  if (legal && name) {
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},?\\s${LEGAL_SUFFIX}\\.?(?=[\\s,.;]|$)`, 'g');
    const other = new Map();
    for (const p of all) for (const b of p.blocks || []) for (const m of b.text.matchAll(re)) { const v = squash(m[0]).replace(/\.$/, ''); if (words(v) !== words(legal.value) && !other.has(v)) other.set(v, p.path); }
    if (other.size) legal.note = `Elsewhere the site says ${[...other.entries()].map(([v, p2]) => `"${v}" (${url(p2)})`).join(', ')}.`;
  }

  add('/company/current_site', crawl.site.home, home, crawl.site.home, 'the address given for the old site');

  // What the business does, in one sentence: the home page's description, else the data's.
  const oneLiner = home.description || orgNode?.node.description || home.meta?.['og:description'];
  if (oneLiner) add('/company/one_liner', squash(oneLiner), home, oneLiner, home.description ? 'the home page\'s description, as search engines show it' : 'the description in the site\'s structured data');
  else missing.push('/company/one_liner');

  // A fuller description: the about page's description, else its first paragraph of two sentences or more.
  const about = findPage(/(^|\/|=)(about|about-us|who-we-are|our-story|company)(\/|\.|$|&)|\babout\b/i);
  if (about && about !== home) {
    const para = blocksOf(about).find((b) => b.tag === 'p' && b.text.split(/[.!?](\s|$)/).filter((x) => x && x.trim().length > 3).length >= 2 && b.text.length > 80);
    if (about.description && about.description !== home.description) add('/company/description', squash(about.description), about, about.description, 'the about page\'s description');
    else if (para) add('/company/description', para.text, about, para.text, 'the first paragraph of the about page');
    else missing.push('/company/description');
  } else missing.push('/company/description');

  // Where: the data's address, else an address block with a postcode or a zip code.
  const addr = orgNode && [].concat(orgNode.node.address || []).find((x) => x && typeof x === 'object');
  if (addr && (addr.addressLocality || addr.addressRegion || addr.addressCountry)) {
    const place = [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ') || String(addr.addressCountry?.name || addr.addressCountry);
    add('/company/based_in', place, orgNode.page, JSON.stringify(addr), 'the address in the site\'s structured data');
  } else {
    const UK = /,\s*([A-Z][A-Za-z' -]{2,40}),?\s+([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/;
    // The town is the capitalised words right before ", ST 12345", with or without a comma before them.
    const US = /([A-Z][a-z]+(?:[ -](?:[A-Z][a-z]+|of|on|upon))*),\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/;
    const cands = [...footerBlocks().map(({ b, p }) => ({ b, p })), ...pages.flatMap((p) => blocksOf(p).filter((b) => b.tag === 'address').map((b) => ({ b, p })))];
    const found = cands.map(({ b, p }) => ({ b, p, uk: UK.exec(b.text), us: US.exec(b.text) })).filter((x) => x.uk || x.us);
    const placeOf = (x) => (x.uk ? x.uk[1].trim() : `${x.us[1].trim()}, ${x.us[2]}`);
    const hit = found[0];
    if (hit) {
      const f = add('/company/based_in', placeOf(hit), hit.p, hit.b.text, `the town in the address the site gives${hit.b.zone === 'footer' ? ' in its footer' : ` on its ${hit.p.path} page`}`);
      const others = [...new Set(found.map(placeOf))].filter((x) => x !== f.value);
      if (others.length) f.note = `The site also gives: ${others.join('; ')}.`;
    }
    else missing.push('/company/based_in');
  }

  // Since when: the data's founding date, else "since 1998", "established 1998", "founded in 1998".
  if (orgNode?.node.foundingDate) add('/company/since', String(orgNode.node.foundingDate).slice(0, 4), orgNode.page, `"foundingDate": "${orgNode.node.foundingDate}"`, 'the founding date in the site\'s structured data');
  else {
    // Every year the home and about pages (and the frame of every page) give for the business's
    // start; "founded" and "established" before "since", the frame and the about page before the home page.
    const SINCE = /\b(since|established(?: in)?|est\.|founded(?: in)?|trading since|in business since)\s+((?:18|19|20)\d{2})\b/gi;
    const seen = new Map();
    for (const [p, weight] of [[about, 2], [home, 1]]) {
      if (!p) continue;
      for (const b of blocksOf(p, false)) for (const m of b.text.matchAll(SINCE)) {
        const score = (/found|establish|est\./i.test(m[1]) ? 10 : 0) + (b.zone === 'footer' ? 3 : weight);
        const k = m[2];
        if (!seen.has(k) || seen.get(k).score < score) seen.set(k, { year: k, score, p, words: sentenceOf(b.text, new RegExp(m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) });
      }
    }
    const years = [...seen.values()].sort((a, b) => b.score - a.score);
    if (years.length) {
      const f = add('/company/since', years[0].year, years[0].p, years[0].words, 'the year the site gives for the business\'s start');
      if (years.length > 1) {
        const said = [...new Set(years.map((y) => y.words))];
        f.note = `The site gives ${years.length} different years (${years.map((y) => y.year).join(', ')}), in ${said.map((w) => `"${w}"`).join(' and ')}. Which is the business's own start is yours to say.`;
      }
    } else missing.push('/company/since');
  }

  if (home.lang) {
    const [l, r] = home.lang.split(/[-_]/);
    add('/company/language', r ? `${l.toLowerCase()}-${r.toUpperCase()}` : l.toLowerCase(), home, `<html lang="${home.lang}">`, 'the language the home page declares');
  }

  // Pages elsewhere that say who the business is: the data's sameAs, else profile links that the
  // footer or header of most pages carry. Share buttons are not profiles.
  const profiles = new Map();
  for (const s of [].concat(orgNode?.node.sameAs || [])) if (/^https:\/\//.test(s)) profiles.set(s, { page: orgNode.page, quote: `"sameAs": "${s}"`, how: 'the profiles named in the site\'s structured data' });
  if (!profiles.size) {
    const count = new Map();
    for (const p of pages) for (const l of p.links || []) if (l.href && /^https:\/\//.test(l.href) && PROFILE_HOSTS.test(host(l.href)) && !SHARE.test(l.href) && ['footer', 'header', 'nav'].includes(l.zone)) {
      const k = l.href.replace(/\/$/, '');
      if (!count.has(k)) count.set(k, { n: 0, page: p, text: l.text });
      count.get(k).n += 1;
    }
    for (const [href, c] of [...count.entries()].sort((a, b) => b[1].n - a[1].n)) {
      // A person's profile is not the company's: a company page, or one the site's frame links on most pages.
      if (/linkedin\.com\/in\//i.test(href)) continue;
      profiles.set(href, { page: c.page, quote: `<a href="${href}">${c.text}</a>`, how: `a link in the site's frame, on ${c.n} page${c.n === 1 ? '' : 's'}` });
    }
  }
  const profileList = [...profiles.entries()].slice(0, 5);
  if (profileList.length) { profileList.forEach(([href, x]) => add('/company/profiles/-', href, x.page, x.quote, x.how)); }
  else missing.push('/company/profiles');

  // ---- people ----------------------------------------------------------------------------------
  // A person with a job: in the data (Person, with a job title), else a heading that is a name
  // with the job in the next block, or a block "Name, Job" / "Name — Job" on a team or about page.
  const people = [];
  const seenPeople = new Set();
  const addPerson = (person, page, quote, how) => {
    const k = words(person.name);
    if (!k || seenPeople.has(k)) return;
    seenPeople.add(k);
    people.push({ ...person, from: { url: url(page.path), words: clip(squash(quote), 300) }, how, mark: MARK });
  };
  for (const p of pages) for (const x of nodes(p)) if (typesOf(x).includes('Person') && x.name && (x.jobTitle || x.roleName)) addPerson({ name: squash(x.name), job_title: squash([].concat(x.jobTitle || x.roleName)[0]), ...(x.sameAs ? { profiles: [].concat(x.sameAs).filter((s) => /^https:\/\//.test(s)).slice(0, 5) } : {}) }, p, JSON.stringify({ name: x.name, jobTitle: x.jobTitle }), 'a person in the site\'s structured data');
  for (const p of pages.filter((q) => /team|people|about|staff|who|leadership|founder|our-/i.test(`${q.path} ${q.title}`))) {
    const bs = blocksOf(p);
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (/^h[2-5]$/.test(b.tag) && PERSON_NAME.test(b.text) && bs[i + 1] && bs[i + 1].text.length < 120 && JOB.test(bs[i + 1].text)) addPerson({ name: b.text, job_title: bs[i + 1].text.replace(/[.]$/, '') }, p, `${b.text}: ${bs[i + 1].text}`, 'a name as a heading, with the job under it');
      const m = /^((?:(?:Dr|Mr|Mrs|Ms|Prof)\.?\s+)?[A-Z][a-zà-ÿ'’-]+(?:\s+[A-Z][a-zà-ÿ'’-]+){1,2})\s*(?:,|–|—|-|\|)\s*([^.]{3,80})$/.exec(b.text);
      if (m && JOB.test(m[2]) && b.text.length < 120) addPerson({ name: m[1], job_title: m[2].trim() }, p, b.text, 'a name with its job, in one line');
    }
  }
  // The brief names one person: the founder or owner, else the first person the site names.
  const lead = people.find((x) => /founder|owner|principal|managing director|ceo/i.test(x.job_title)) || people[0];
  if (lead) {
    const f = add('/company/person', { name: lead.name, job_title: lead.job_title, ...(lead.profiles?.length ? { profiles: lead.profiles } : {}) }, byPath.get(new URL(lead.from.url).pathname + new URL(lead.from.url).search) || home, lead.from.words, `${lead.how}; the one person the brief names, chosen as ${/founder|owner|principal|managing director|ceo/i.test(lead.job_title) ? 'the founder or owner' : 'the first person the site names'}`);
    f.note = 'Whether this person signs the articles is the client\'s to say; the site cannot tell.';
  } else missing.push('/company/person');

  // ---- what they sell --------------------------------------------------------------------------
  // The data's services and products, else pages in a services folder (or linked from a page
  // called services) that other pages link to. A page that only the sitemap knows is not
  // counted: an old service nobody links to has often been dropped.
  const offers = [];
  const offerSeen = new Set();
  const addOffer = (name, oneLiner, page, quote, how) => {
    const k = words(name);
    if (!k || offerSeen.has(k) || offers.length >= 20) return;
    offerSeen.add(k);
    offers.push({ name, one_liner: oneLiner, page, quote, how });
  };
  for (const p of pages) for (const x of nodes(p)) if (typesOf(x).some((t) => /^(Service|Product|Offer)$/.test(t)) && x.name && typeof x.name === 'string' && words(x.name) !== words(name || '')) addOffer(squash(x.name), squash(x.description || p.description || ''), p, JSON.stringify({ '@type': x['@type'], name: x.name }), 'a service or product in the site\'s structured data');
  if (!offers.length) {
    const FOLDER = /(^|\/)(services?|solutions?|products?|what-we-do|treatments?|practice-areas?|offerings?|our-work|capabilities|platform)(\/|$|\.)/i;
    const index = findPage(/(^|\/|=)(services?|solutions?|products?|what-we-do|treatments)(\/|\.|$|&)/i);
    const fromIndex = new Set(index ? (index.links || []).filter((l) => l.path && !['nav', 'header', 'footer'].includes(l.zone)).map((l) => l.path) : []);
    const cands = pages.filter((p) => p !== home && p !== index && (FOLDER.test(p.path.split('?')[0].replace(/[^/]+$/, '')) || fromIndex.has(p.path)) && (linkedFrom.get(p.path) || 0) > 0);
    // One page under two spellings of its address is one offer.
    const seenHash = new Set();
    const rank = (p) => (p.found?.includes('sitemap') ? 1000 : 0) + (p.path === p.path.toLowerCase() ? 500 : 0) + (linkedFrom.get(p.path) || 0);
    for (const p of cands.sort((a, b) => rank(b) - rank(a) || a.path.localeCompare(b.path))) {
      if (p.hash && seenHash.has(p.hash)) continue;
      if (p.hash) seenHash.add(p.hash);
      const h1 = p.headings?.find((h) => h.level === 1)?.text;
      const title = squash(h1 || stripSite(p.title, name));
      const one = p.description || blocksOf(p).find((b) => b.tag === 'p' && b.text.length > 40)?.text || '';
      addOffer(title, squash(one), p, `${h1 ? `<h1>${h1}</h1>` : p.title}${one ? ` · ${one}` : ''}`, `a page ${index && fromIndex.has(p.path) ? 'linked from the services page' : 'in the site\'s services folder'}, linked from ${linkedFrom.get(p.path)} page${linkedFrom.get(p.path) === 1 ? '' : 's'}`);
    }
  }
  const slug = (s) => words(s).replace(/\s+/g, '-').slice(0, 48) || 'offer';
  if (offers.length) offers.forEach((o, i) => add('/offers/-', { id: slug(o.name), name: o.name, one_liner: o.one_liner || o.name, priority: i + 1 }, o.page, o.quote, o.how));
  else missing.push('/offers');

  // ---- what it costs, what happens first, how to reach them -------------------------------------
  const pricePage = findPage(/(^|\/|=)(prices?|pricing|fees?|costs?|rates|plans)(\/|\.|$|&)|\b(prices|pricing|our fees|plans)\b/i);
  // A sum of money is a price only on a prices page, or beside words that say so: elsewhere it is
  // as likely a client's result ("£40,000 saved on the build").
  const PRICE_WORDS = /\b(price|prices|priced|pricing|costs? (?:from|just|only)|fee|fees|starts? at|plans? (?:start|from)|plus vat|inc(?:luding)? vat)\b|\bfrom\s?[£$€¥₹]\s?\d/i;
  const priceBlocks = (pricePage ? [pricePage] : []).concat(pages.filter((p) => p !== pricePage && !['article', 'listing', 'topic'].includes(oldKind(p)))).flatMap((p) => blocksOf(p).filter((b) => b.tag !== 'h1' && MONEY.test(b.text) && b.text.length < 400 && (p === pricePage ? true : PRICE_WORDS.test(b.text) || PRICE_WORDS.test(b.under || ''))).map((b) => ({ b, p })));
  if (priceBlocks.length) {
    // The page that states prices, its rows joined as the page gives them.
    const on = priceBlocks.filter((x) => x.p === priceBlocks[0].p);
    const line = on.slice(0, 6).map((x) => x.b.text.replace(/\s*·\s*/g, ': ').replace(/[.;]$/, '')).join('; ');
    add('/buying/pricing/published', true, on[0].p, on.map((x) => x.b.text).join(' / '), `prices stated on ${on.length > 1 ? 'the' : 'one'} ${on[0].p === pricePage ? 'prices page' : 'page'}`);
    add('/buying/pricing/line', `${line}.`, on[0].p, on.map((x) => x.b.text).join(' / '), 'the prices, row by row, in the page\'s own words');
    const vat = on[0].p.blocks.find((b) => /\b(vat|tax|gst)\b/i.test(b.text) && b.text.length < 200);
    if (vat) facts.at(-1).note = `The page also says: "${vat.text}"`;
  } else {
    const ON_REQUEST = /\b(price|prices|pricing|quote|fees?)\b[^.]{0,60}\b(on request|on application|to suit|tailored|bespoke|depend)|\b(contact|ask|call) us for (a )?(quote|pricing|price)/i;
    const hit = pages.flatMap((p) => blocksOf(p).map((b) => ({ b, p }))).find(({ b }) => ON_REQUEST.test(b.text));
    // A question about prices, answered under it ("How do you charge?" "By the hour, agreed up front."):
    // how a price is reached, with no figure.
    const asked = !hit && pages.filter((p) => !['article', 'listing', 'topic'].includes(oldKind(p))).flatMap((p) => blocksOf(p).map((b, i, bs) => ({ b, p, next: bs[i + 1] })))
      .find(({ b, next }) => b.text.length < 160 && /\?\s*$/.test(b.text) && /\b(price|prices|pricing|priced|cost|costs|fee|fees|charge|charged)\b/i.test(b.text) && next && /^(p|text|dd|div)$/.test(next.tag) && next.text.length > 20 && next.text.length < 600);
    if (hit) { add('/buying/pricing/published', false, hit.p, hit.b.text, 'the site says prices are given on request'); add('/buying/pricing/line', sentenceOf(hit.b.text, ON_REQUEST), hit.p, hit.b.text, 'how a price is reached, in the site\'s words'); }
    else if (asked) {
      add('/buying/pricing/published', false, asked.p, `${asked.b.text} ${asked.next.text}`, 'the site says how a price is reached, and gives no figure');
      add('/buying/pricing/line', asked.next.text.split(/(?<=[.!?])\s+/)[0], asked.p, `${asked.b.text} ${asked.next.text}`, 'the answer to a question about prices, in the site\'s words');
      facts.at(-1).note = `The site answers "${squash(asked.b.text)}" on ${url(asked.p.path)} only: check that it holds for every buyer, not only the ones that page is for.`;
    } else missing.push('/buying/pricing');
  }
  const FREE = /\b(free|no[- ]charge|complimentary|without charge)\b[^.]{0,60}\b(call|consultation|chat|quote|assessment|trial|demo|visit|review|audit|estimate)\b|\b(call|consultation|chat|quote|assessment|trial|demo|visit|estimate)\b[^.]{0,40}\b(is|are) (free|free of charge)\b/i;
  const free = [pricePage, home, ...pages].filter(Boolean).flatMap((p) => blocksOf(p).map((b) => ({ b, p }))).find(({ b }) => FREE.test(b.text) && b.text.length < 400);
  if (free) add('/buying/pricing/free_first', sentenceOf(free.b.text, FREE), free.p, free.b.text, 'what the site says a buyer gets free first');

  // First steps: the items of a list under a heading such as "How it works" or "What happens next".
  const STEPS = /how it works|how we work|our process|the process|what happens|what to expect|next steps|getting started|how to (get started|book|start)|step by step|your journey|how does it work/i;
  let steps = null;
  for (const p of [home, ...pages.filter((x) => x !== home && !['article', 'listing', 'topic'].includes(oldKind(x)))]) {
    const bs = blocksOf(p);
    for (let i = 0; i < bs.length && !steps; i++) {
      if (!/^h[1-4]$/.test(bs[i].tag) || !STEPS.test(bs[i].text)) continue;
      const items = [];
      for (let j = i + 1; j < bs.length && items.length < 6; j++) {
        if (/^h[1-6]$/.test(bs[j].tag)) {
          // A second heading of the same kind right under the first ("How it works", then "What happens when you book") only names the list again.
          if (!items.length && STEPS.test(bs[j].text)) continue;
          // Steps may stand as small headings, each with a paragraph under it.
          if (Number(bs[j].tag[1]) > Number(bs[i].tag[1]) && !STEPS.test(bs[j].text) && (!items.length || items.at(-1).heading)) { items.push({ heading: bs[j].text }); continue; }
          break;
        }
        if (bs[j].tag === 'li' && bs[j].text.length < 300) items.push({ text: bs[j].text });
        else if (items.at(-1)?.heading && bs[j].tag === 'p') items.at(-1).text = bs[j].text;
        else if (items.length) break;
      }
      const real = items.map((x) => (x.heading && x.text ? `${x.heading}: ${x.text}` : x.text || x.heading)).filter(Boolean);
      if (real.length >= 2) steps = { p, heading: bs[i].text, items: real };
    }
    if (steps) break;
  }
  if (steps) {
    const list = steps.items.map((t) => { const d = DURATION.exec(t); return { step: t.replace(/[.;]$/, ''), ...(d ? { takes: squash(d[0]).replace(/^(takes?|for)\s+/i, '') } : {}) }; });
    add('/buying/first_steps', list, steps.p, `${steps.heading}: ${steps.items.join(' / ')}`, `the list under "${steps.heading}"`);
  } else missing.push('/buying/first_steps');

  // Contact: the email address most pages link to, the telephone number of a call link (with its
  // country code as the link gives it), and how soon the business says it replies.
  const mails = new Map();
  const tels = new Map();
  for (const p of pages) for (const l of p.links || []) {
    if (/^mailto:/i.test(l.href || '')) { const m = decodeURIComponent(l.href.slice(7).split('?')[0]).trim().toLowerCase(); if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(m)) { if (!mails.has(m)) mails.set(m, { n: 0, p, l }); mails.get(m).n += 1; } }
    if (/^tel:/i.test(l.href || '')) { const t = decodeURIComponent(l.href.slice(4)).replace(/[^\d+]/g, ''); if (t.length >= 7) { if (!tels.has(t)) tels.set(t, { n: 0, p, l }); tels.get(t).n += 1; } }
  }
  const orgMail = orgNode && [orgNode.node.email, ...[].concat(orgNode.node.contactPoint || []).map((c) => c?.email)].find((m) => typeof m === 'string' && /@/.test(m));
  const orgTel = orgNode && [orgNode.node.telephone, ...[].concat(orgNode.node.contactPoint || []).map((c) => c?.telephone)].find((t) => typeof t === 'string' && t.replace(/\D/g, '').length >= 7);
  const topMail = orgMail ? null : [...mails.entries()].sort((a, b) => b[1].n - a[1].n || (/^(hello|info|contact|enquiries|office|sales|team)@/.test(b[0]) ? 1 : 0) - (/^(hello|info|contact|enquiries|office|sales|team)@/.test(a[0]) ? 1 : 0))[0];
  if (orgMail) {
    const f = add('/buying/contact/email', orgMail.replace(/^mailto:/i, '').toLowerCase(), orgNode.page, `"email": "${orgMail}"`, 'the email address in the site\'s structured data');
    const others = [...mails.keys()].filter((m) => m !== f.value);
    if (others.length) f.note = `The site's pages also give: ${others.slice(0, 4).join(', ')}.`;
  } else if (topMail) add('/buying/contact/email', topMail[0], topMail[1].p, `<a href="${topMail[1].l.href}">${topMail[1].l.text}</a>`, `the email address the site links to, on ${topMail[1].n} page${topMail[1].n === 1 ? '' : 's'}`);
  else {
    const m = pages.flatMap((p) => blocksOf(p, false).map((b) => ({ b, p, m: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.exec(b.text) }))).find((x) => x.m);
    if (m) add('/buying/contact/email', m.m[0].toLowerCase(), m.p, m.b.text, 'an email address written on the site');
    else missing.push('/buying/contact/email');
  }
  const topTel = orgTel ? null : [...tels.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  if (orgTel) add('/buying/contact/phone', orgTel, orgNode.page, `"telephone": "${orgTel}"`, 'the telephone number in the site\'s structured data', orgTel.trim().startsWith('+') ? {} : { note: 'No country code given: add it when confirming.' });
  else if (topTel && topTel[1].n === 1 && topTel[1].p !== home && !/contact/i.test(topTel[1].p.path)) {
    // A number linked on one page only, and not the home or contact page, is often a person's, for one purpose.
    const b = (topTel[1].p.blocks || []).find((x) => x.text.includes(topTel[1].l.text));
    add('/buying/contact/phone', topTel[0], topTel[1].p, b ? b.text : `<a href="${topTel[1].l.href}">${topTel[1].l.text}</a>`, 'the only call link on the site, on one page', { note: `Linked on one page only${b ? `, as: "${clip(b.text, 160)}"` : ''}. Check that it is the number buyers should call.` });
  } else if (topTel) add('/buying/contact/phone', topTel[0], topTel[1].p, `<a href="${topTel[1].l.href}">${topTel[1].l.text}</a>`, `the number of the site's call link, on ${topTel[1].n} page${topTel[1].n === 1 ? '' : 's'}`, topTel[0].startsWith('+') ? {} : { note: 'The link gives no country code: add it when confirming.' });
  else {
    const PHONE = /(?:tel(?:ephone)?|phone|call(?: us)?(?: on)?)[:.]?\s*((?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){2,4}\d{2,4})/i;
    const m = pages.flatMap((p) => blocksOf(p, false).map((b) => ({ b, p, m: PHONE.exec(b.text) }))).find((x) => x.m && x.m[1].replace(/\D/g, '').length >= 7);
    if (m) add('/buying/contact/phone', m.m[1].trim(), m.p, m.b.text, 'a telephone number written on the site', { note: 'Written without a link: check the country code.' });
    else missing.push('/buying/contact/phone');
  }
  const REPLY = /\b(reply|respond|get back to you|answer|be in touch|hear from us)\b[^.]{0,40}?\b(within\s+(?:the\s+)?(?:a|an|one|two|three|four|five|24|48|72|\d+)\s+(?:working |business )?(?:hours?|days?)|the same day|the next working day|the next day)/i;
  const reply = pages.flatMap((p) => blocksOf(p, false).map((b) => ({ b, p }))).find(({ b }) => REPLY.test(b.text));
  if (reply) add('/buying/contact/reply_time', REPLY.exec(reply.b.text)[2], reply.p, sentenceOf(reply.b.text, REPLY), 'how soon the site says the business replies');

  // ---- proof -------------------------------------------------------------------------------------
  // Words a reader takes as evidence: customers' words, figures about the business, memberships
  // and awards. Every line waits for the client: confirm_first, never shown unconfirmed.
  const proof = [];
  const proofSeen = new Set();
  const addProof = (type, text, p, how) => {
    const k = words(text).slice(0, 120);
    if (!k || proofSeen.has(k) || proof.length >= 12) return;
    proofSeen.add(k);
    proof.push({ type, text, p, how });
  };
  for (const p of [home, ...pages.filter((x) => /testimonial|review|what.*clients.*say|case-stud|customers/i.test(`${x.path} ${x.title}`))]) {
    const bs = blocksOf(p);
    bs.forEach((b, i) => {
      if (b.tag !== 'blockquote' || b.text.length <= 20 || b.text.length >= 600) return;
      // Who says it: the quotation's own last line ("— A. Name"), or a cite or caption under it.
      const inside = b.text.split(/\s[—–-]\s+/).slice(1).join(' ');
      const next = bs[i + 1];
      const after = next && (/^(cite|figcaption)$/.test(next.tag) || /^[—–-]\s/.test(next.text)) && next.text.length < 120 ? next.text.replace(/^[—–-]\s*/, '') : '';
      const by = `${inside} ${after}`;
      const ours = people.some((x) => words(by).includes(words(x.name))) || (name && words(by).includes(words(name))) || /\b(founder|co-?founder|ceo|owner|our team)\b/i.test(by);
      if (ours) return; // the business's own words, not a customer's
      addProof('testimonial', after && !inside ? `${b.text} — ${after}` : b.text, p, 'a quotation on the site');
    });
  }
  const STAT = /\b(?:over|more than|nearly|almost|around|some|\d)[\d,.]*\+?%?\s*(?:[a-z-]+\s){0,3}(clients|customers|surveys|projects|homes|buildings|businesses|companies|brands|patients|students|people|users|reviews|years|countries|cities|members|installations|jobs|orders|sites|audits)\b/i;
  for (const p of [home, about].filter(Boolean)) for (const b of blocksOf(p)) if (b.tag !== 'li' && b.text.length < 220 && STAT.test(b.text) && /\d/.test(b.text)) addProof('statistic', sentenceOf(b.text, STAT), p, 'a figure the site states about the business');
  // A short line that opens with a figure ("4× faster quotes", "98% on time", "500+ kitchens fitted"),
  // as a home page's row of figures shows them.
  // A line of several claims ("4X faster quotes · No call-out fee") gives its first; a figure the
  // page shows twice, written two ways ("3–4×", "3-4X"), is drafted once.
  const FIGURE = /^(?:up to\s+)?\d[\d.,]*(?:\s*[–-]\s*\d[\d.,]*)?\s*(?:×|x\b|%|\+|[km]\+|[km]\b)\s*[A-Za-z]/i;
  const figureSeen = new Set();
  for (const p of [home, about].filter(Boolean)) for (const b of blocksOf(p)) {
    const t = squash(b.text).split(/\s+[·•|]\s+/)[0];
    const k = t.toLowerCase().replace(/×/g, 'x').replace(/[^a-z0-9]+/g, '');
    if (/^(nav|header|footer)$/.test(b.zone) || /^h[1-6]$/.test(b.tag) || t.length > 90 || !FIGURE.test(t) || figureSeen.has(k)) continue;
    figureSeen.add(k);
    addProof('statistic', t, p, 'a figure the site shows about the business, in a short line of its own');
  }
  const CERT = /\b(accredited (?:by|with|member)|certified (?:by|as)|regulated by|(?:we are |proud )?members? of the|member firm of|registered with|approved by|award(?:-winning)?|awarded the|winner of|iso \d{4,5})\b/i;
  for (const { b, p } of footerBlocks()) if (CERT.test(b.text) && b.text.length < 300) addProof(/award|winner/i.test(b.text) ? 'award' : 'certification', sentenceOf(b.text, CERT), p, 'a membership or award the site names');
  for (const b of [home, about].filter(Boolean).flatMap((p) => blocksOf(p).map((x) => ({ b: x, p })))) if (CERT.test(b.b.text) && b.b.text.length < 220 && /^(p|li|h[2-4])$/.test(b.b.tag) && !/\bwe (are|were) not\b/i.test(b.b.text)) addProof(/award|winner/i.test(b.b.text) ? 'award' : 'certification', sentenceOf(b.b.text, CERT), b.p, 'a membership or award the site names');
  // Customers named in a line under words that say so ("Trusted by ... at", "Clients include").
  for (const p of [home, about].filter(Boolean)) {
    const bs = blocksOf(p);
    bs.forEach((b, i) => {
      const next = bs[i + 1];
      if (!next || /^h[1-6]$/.test(next.tag) || next.text.length > 300) return;
      if (b.text.length < 160 && /\b(trusted|leaders at|clients include|customers include|worked with|used by|brands like)\b/i.test(b.text) && /\b(at|by|include|includes|with|like)\s*:?\s*$/i.test(b.text) && !/^(nav|header|footer)$/.test(next.zone)) addProof('client_name', `${b.text.replace(/:\s*$/, '')}: ${next.text}`, p, 'names in the line under words that say who the clients are (each name needs splitting out and confirming)');
    });
  }
  // Logos of customers, by their pictures' descriptions, in a section that says so.
  for (const p of [home]) {
    const section = (p.headings || []).find((h) => /\b(our clients|clients include|our customers|customers include|trusted by|(we'?ve |we have )?worked with|who we work with|used by|loved by|brands we)\b/i.test(h.text));
    if (section) for (const im of (p.images || []).filter((x) => x.zone !== 'header' && x.zone !== 'footer' && x.alt && x.alt.split(' ').length <= 6 && !/logo of|our logo|^logo$/i.test(x.alt) && words(x.alt) !== words(name || '')).slice(0, 8)) addProof('client_name', im.alt.replace(/\s+logo$/i, ''), p, `a picture's description near "${section.text}" (the site may show it as a logo)`);
  }
  if (proof.length) proof.forEach((x, i) => add('/proof/-', { id: `old-${i + 1}`, type: x.type, text: x.text, source_url: url(x.p.path), may_show: 'confirm_first', note: `${MARK}: the words and that they may be shown. Read from ${url(x.p.path)}.` }, x.p, x.text, x.how));
  else missing.push('/proof');

  return {
    site: crawl.site.home,
    read_at: crawl.endedAt,
    mark: MARK,
    pages_read: all.length,
    facts,
    people,
    missing,
    not_drawn: ['taste: what the client likes and dislikes stays theirs to say', 'audience, goals, must-haves and must-nots: what the business wants next, not what its old site did'],
    draft: assemble(facts),
  };
}

// The facts, set out in the brief's own shape. Not a brief: none of it is the client's word yet.
export function assemble(facts) {
  const d = {};
  for (const f of facts) {
    const parts = f.pointer.split('/').slice(1);
    let o = d;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      const nextIsList = parts[i + 1] === '-';
      if (o[k] == null) o[k] = nextIsList ? [] : {};
      o = o[k];
    }
    const last = parts.at(-1);
    if (last === '-') o.push(f.value); else o[last] = f.value;
  }
  // A one-step plan keeps the list form the format asks for; pricing without a line stays as it came.
  return d;
}

export function factsMarkdown(out) {
  const L = [];
  L.push(`# What your old site says: please confirm`);
  L.push('');
  L.push(`Read from ${out.site} on ${String(out.read_at || '').slice(0, 10)}, ${out.pages_read} pages. Each line below is drawn from the site's own words, and is marked "${out.mark}". Nothing here goes into your brief until someone at your company confirms it, corrects it or drops it. What you like and dislike in a design is not here: that is yours to say.`);
  L.push('');
  const label = { '/company/name': 'Name', '/company/legal_name': 'Legal name', '/company/current_site': 'Current site', '/company/one_liner': 'What you do, in one sentence', '/company/description': 'A fuller description', '/company/based_in': 'Where you are', '/company/since': 'Since', '/company/language': 'Language of the site', '/company/profiles/-': 'A page elsewhere that says who you are', '/company/person': 'The person the site names', '/offers/-': 'What you sell', '/buying/pricing/published': 'Prices published', '/buying/pricing/line': 'Prices', '/buying/pricing/free_first': 'Free first', '/buying/first_steps': 'First steps', '/buying/contact/email': 'Email', '/buying/contact/phone': 'Telephone', '/buying/contact/reply_time': 'How soon you reply', '/proof/-': 'Evidence' };
  const show = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (x.step ? `${x.step}${x.takes ? ` (${x.takes})` : ''}` : JSON.stringify(x))).join('; ') : v && typeof v === 'object' ? (v.name && v.job_title ? `${v.name}, ${v.job_title}` : v.name ? `${v.name}: ${v.one_liner}` : v.text ? `${v.text} (${v.type})` : JSON.stringify(v)) : String(v));
  L.push('| | From your old site, please confirm | Where it says so |');
  L.push('|---|---|---|');
  for (const f of out.facts) L.push(`| ${label[f.pointer] || f.pointer} | ${show(f.value).replace(/\|/g, '\\|').replace(/\n/g, ' ')}${f.note ? ` *(${f.note})*` : ''} | ${f.from.url} |`);
  L.push('');
  if (out.people.length) {
    L.push('## People the site names');
    L.push('');
    for (const p of out.people) L.push(`- ${p.name}, ${p.job_title} (${p.from.url})`);
    L.push('');
  }
  if (out.missing.length) {
    L.push('## Not found on the old site');
    L.push('');
    L.push(out.missing.map((m) => `\`${m}\``).join(', '));
    L.push('');
  }
  return `${L.join('\n')}\n`;
}
