// The build: one site's brief, settings and content go in; a folder of static
// files comes out, with the core's version recorded in it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSite, tokenTable } from './foundation/load.js';
import { createAssets } from './foundation/assets.js';
import { createImageHelper } from './foundation/image.js';
import { renderMarkdown } from './foundation/markdown.js';
import { buildHead, fullTitle } from './foundation/head.js';
import { shell } from './foundation/shell.js';
import { checkPage } from './foundation/invariants.js';
import { defaultRegistry } from './foundation/jsonld/nodes/index.js';
import { rss } from './foundation/outputs/rss.js';
import { jsonFeed } from './foundation/outputs/jsonfeed.js';
import { sitemap } from './foundation/outputs/sitemap.js';
import { robots } from './foundation/outputs/robots.js';
import { llmsTxt } from './foundation/outputs/llms.js';
import { buyingFacts } from './foundation/buying.js';
import { keepAddressesReadable } from './foundation/email-off.js';
import { headersFile, redirectsFile } from './foundation/outputs/headers.js';
import { gateScript } from './foundation/consent/gate.js';
import { campaignMode, pageScript, formScript, KEY as CAMPAIGN_KEY, CUT_KEY, MARK_KEY, KNOWN_KEY } from './foundation/forms/campaign.js';
import { greets, greetingCss, returningScript } from './foundation/forms/returning.js';
import { tells, waitsForYes } from './foundation/forms/lead-form.js';
import { keptSection } from './foundation/forms/kept.js';
import { VISITOR_COOKIE } from './foundation/forms/names.js';
import { evaluateRules, avoidedWords } from './foundation/rules.js';
import { saidIn, findLeaks, strings, proseOf, markdownLeft } from './foundation/leaks.js';
import { waitingFacts, watcher, watchList, exitGate, sayFinds, waysOut } from './foundation/unconfirmed.js';
import { DESCRIPTION } from './foundation/head-rules.js';
import { authorsOf } from './foundation/authors.js';
import { nextStepsPlan, thanksPaths, mappingKind, KINDS as NEXT_KINDS } from './foundation/next-steps.js';
import { S } from './foundation/strings.js';
import { isPlace } from './foundation/jsonld/business-types.js';
import { pagePath, fileFor } from './foundation/urls.js';
import { BuildError, esc, raw, hash, sha256b64, isoFull, longDate, wordCount, readingMinutes, toDate, xmlSafe } from './foundation/util.js';
import { resolveTheme, themeCss, directionsDistinct } from './theme/resolve.js';
import { directionsBuilt } from './theme/samples.js';
import { header, footer } from './blocks/frame.js';
import { socialLinks, chosenWithoutAddress } from './foundation/social.js';
import { schemaFactsOf } from './foundation/schema-facts.js';
import { home, copyFor, wordsFor, heldBack } from './blocks/pages/home.js';

// The kinds of the brief's proof the file for AI assistants states: what a buyer asks about
// results, clients and credentials.
const LLMS_PROOF = ['statistic', 'years_in_business', 'case_study', 'testimonial', 'client_name', 'partner', 'certification', 'award'];
import * as simple from './blocks/pages/simple.js';
import * as articlePages from './blocks/pages/articles.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf8');
export const core = JSON.parse(read('package.json'));

// The version is typed by hand, so it can stay the same through a change. The digest cannot:
// it is a hash of every file of the core, and a build records both.
function digestOf(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !f.parentPath.split(path.sep).includes('node_modules'))
    .map((f) => path.join(f.parentPath, f.name)).sort((a, b) => (path.relative(dir, a) < path.relative(dir, b) ? -1 : 1));
  const all = files.map((f) => `${path.relative(dir, f).split(path.sep).join('/')}\0${hash(fs.readFileSync(f), 64)}`).join('\n');
  return hash(all, 12);
}
export const coreDigest = digestOf(here);

// A build empties its output folder before it writes. So it only ever empties a folder
// that is new, empty, or was written by a build (it leaves a marker there), and never
// one that holds the site, the generator, the folder the command runs in or a home folder.
export const MARKER = '.ai-website-build';
export function claimOutput(outDir, siteDir) {
  const out = path.resolve(outDir);
  const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
  const real = (p) => { // the true place of a path whose last parts may not exist yet
    let at = path.resolve(p); const rest = [];
    while (!fs.existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
    return path.join(fs.realpathSync(at), ...rest);
  };
  const st = lstat(out);
  if (st?.isSymbolicLink()) throw new BuildError(`The output folder ${out} is a shortcut (a symbolic link). Name the folder itself`);
  if (st && !st.isDirectory()) throw new BuildError(`The output "${out}" is a file, not a folder`);
  const place = real(out);
  const holds = (p) => p === place || p.startsWith(place.endsWith(path.sep) ? place : place + path.sep);
  const kept = [['the site folder', real(siteDir)], ['the generator', real(path.join(here, '..'))], ['the folder this command runs in', real(process.cwd())], ['your home folder', real(os.homedir())]];
  // By path, and by the folder itself: on a disk that ignores case, two spellings name one folder.
  const same = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return x.dev === y.dev && x.ino === y.ino && x.ino !== 0; } catch { return false; } };
  const isOrHolds = (p) => { if (holds(p)) return true; if (!st) return false; for (let at = p; ; at = path.dirname(at)) { if (same(at, out)) return true; if (path.dirname(at) === at) return false; } };
  for (const [what, p] of kept) if (isOrHolds(p)) throw new BuildError(`The output folder ${out} is, or holds, ${what}. A build empties its output folder, so it will not write there`);
  if (place.startsWith(real(siteDir) + path.sep)) throw new BuildError(`The output folder ${out} is inside the site folder. Name a folder outside it`);
  if (st) {
    const there = fs.readdirSync(out);
    if (there.length && !there.includes(MARKER)) throw new BuildError(`The output folder ${out} holds files that no build wrote (${there.slice(0, 3).join(', ')}${there.length > 3 ? ', ...' : ''}). A build empties its output folder, so it will not start. Name an empty or a new folder`);
  }
  return out;
}
const TEMPLATES = { home, ...simple, ...articlePages };

// The page that site.json's site_index names: one of the site's own pages of the template
// "page", whose words open the list the build adds below them. None without the setting.
function siteIndexPage(settings, pages) {
  if (settings.site_index == null) return null;
  let at;
  try { at = pagePath(settings.site_index); } catch { throw new BuildError(`site.json: site_index is "${settings.site_index}", which is not a page address of this site (like /site-index/)`); }
  const page = pages.find((p) => p.path === at);
  if (!page) throw new BuildError(`site.json: site_index names ${at}, and no page of the site has that address. Add a page there (content/pages, template: page), or leave site_index out`);
  if (page.kind !== 'page') throw new BuildError(`site.json: site_index names ${at}, which is a page of the template "${page.kind}". The site index is a page of the template "page"`);
  return page;
}

// What the site index lists: every page of the site that is no article, list of articles,
// topic, thank-you or missing page, and none a search engine is told to pass over; and with
// them any page at all that no link reaches from the home page when the index's own links are
// not counted, so that nothing is left that only the sitemap finds. Grouped by the first folder
// of the address, under the title of that folder's own page; pages with no such page stand
// first, as the site's pages. Each group in the order of its titles.
const NOT_INDEXED = new Set(['article', 'listing', 'topic', 'notfound', 'thanks']);
function siteIndexList(indexPage, pages, origin) {
  const atPath = new Map(pages.map((p) => [p.path, p]));
  const reached = new Set(['/']);
  for (const queue = ['/']; queue.length;) {
    for (const [, href] of (atPath.get(queue.shift())?.html || '').matchAll(/<a\b[^>]*\shref="([^"#?]*)/g)) {
      const to = href.startsWith(origin) ? href.slice(origin.length) || '/' : href;
      if (to !== indexPage.path && atPath.has(to) && !reached.has(to)) { reached.add(to); queue.push(to); }
    }
  }
  const shown = (p) => p !== indexPage && p.kind !== 'notfound' && p.kind !== 'thanks' && p.source?.noindex !== true;
  const listed = pages.filter((p) => shown(p) && (!NOT_INDEXED.has(p.kind) || !reached.has(p.path)));
  const titleOf = (p) => p.source?.nav_title || p.title;
  const groups = new Map(); // folder ('' for the site's own pages) -> pages
  for (const p of listed) {
    const parts = p.path.split('/').filter(Boolean);
    const folder = parts.length > 1 && atPath.has(`/${parts[0]}/`) ? parts[0] : '';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(p);
  }
  const heading = (folder) => (folder ? titleOf(atPath.get(`/${folder}/`)) : S.sitePages);
  const order = [...groups.keys()].sort((x, y) => (x === '' ? -1 : y === '' ? 1 : heading(x).localeCompare(heading(y))));
  const headings = [];
  const parts = order.map((folder) => {
    const id = `index-${folder || 'pages'}`;
    headings.push({ id, text: heading(folder) });
    const items = groups.get(folder).sort((x, y) => titleOf(x).localeCompare(titleOf(y)) || x.path.localeCompare(y.path));
    return `<h2 id="${esc(id)}">${esc(heading(folder))}</h2>\n<ul class="site-index">${items.map((p) => `<li><a href="${esc(p.path)}">${esc(titleOf(p))}</a></li>`).join('')}</ul>`;
  });
  return { html: parts.join('\n'), headings, count: listed.length };
}
// The gate's finds for the build's record: one entry for each file and fact.
const tally = (finds) => [...finds.reduce((m, f) => {
  const key = `${f.file}\n${f.fact.id}`;
  const g = m.get(key) || { file: f.file, fact: f.fact.id, places: 0, words: [] };
  g.places += 1;
  if (!g.words.includes(f.words) && g.words.length < 3) g.words.push(f.words);
  return m.set(key, g);
}, new Map()).values()];
const minify = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '').replace(/\s*([{};,])\s*/g, '$1').replace(/;}/g, '}').trim();
const newest = (list, floor) => list.reduce((m, p) => (p.modified > m ? p.modified : m), floor);

// The brief's company lines are what the interviewer heard, and can hold a remark in place
// of a fact ("Example Ltd (ask: is this the registered name?)", "Trading since about 1990").
// A remark is not printed after the copyright sign, nor written into schema data as a
// legal name or a founding date. The settings file holds the confirmed values, and wins.
const plainName = (t) => typeof t === 'string' && t.length <= 80 && !/[():;?]|\b(to confirm|tbc|unknown|unsure|not sure)\b/i.test(t);
const plainDate = (t) => /^\d{4}(-\d{2}(-\d{2})?)?$/.test(String(t ?? ''));

// Every link to a page that has a name says so (data-link), so a rule's test can ask for
// "a link to the pricing page" without knowing its address. The name comes from a content
// file. The loader takes only a plain name, and it is escaped here all the same: this
// function writes into finished markup, where no template escapes for it.
export const markLinks = (markup, marks) => raw(String(markup).replace(/<a\b[^>]*>/g, (tag) => {
  const m = /\shref="([^"#?]*)/.exec(tag);
  const mark = m && marks.get(m[1]);
  return mark && !/\sdata-link=/.test(tag) ? `${tag.slice(0, -1)} data-link="${esc(mark)}">` : tag;
}));

// `look` reads a text for what still waits to be confirmed (foundation/unconfirmed.js).
function siteModel({ brief, settings: s }, assets, pages, notes, { look, draft }) {
  const c = brief.company;
  const org = s.organization;
  const legalName = org.legal_name ?? (plainName(c.legal_name) ? c.legal_name : undefined);
  if (!org.legal_name && c.legal_name && !legalName) notes.push('the brief\'s legal name reads as a remark, not a name, so it is shown nowhere: the footer and the schema data use the company\'s name. Put the confirmed legal name in site.json (organization.legal_name)');
  // The brief's "since" line is what the interviewer heard. While a line of the brief's proof
  // holds the same year and waits, the year is no founding date yet: schema data takes no mark.
  const heard = plainDate(c.since) ? c.since : undefined;
  const waits = !org.founding_date && heard ? look(heard) : [];
  const since = org.founding_date ?? (waits.length ? undefined : heard);
  if (!org.founding_date && c.since && !heard) notes.push('the brief\'s "since" line is a sentence, not a year, so no founding date is written into the schema data. Put the confirmed year in site.json (organization.founding_date)');
  if (waits.length) notes.push(`the brief's "since" line (${heard}) is what ${waits[0].fact.what} holds, which ${waits[0].fact.state === 'no' ? 'may not be shown' : 'waits to be confirmed'}: no founding date is written into the schema data until it is confirmed`);
  // A person the settings mark to_confirm is shown in a draft, marked, and is in no build to publish.
  const everyone = s.people || [];
  const waiting = everyone.filter((p) => p.to_confirm === true);
  if (!draft && waiting.length) notes.push(`${waiting.length === 1 ? 'a person is' : `${waiting.length} people are`} left out of this build: site.json marks ${waiting.map((p) => `"${p.id}"`).join(', ')} to_confirm (a draft build shows them, marked). An article they signed is signed by the team`);
  // The kind of business, for the schema data. Opening hours belong to a business that people
  // come to: on any other kind they would be schema data that no reader takes, so the build
  // stops and says what to set.
  const kind = org.type || 'Organization';
  if (org.opening_hours && !isPlace(kind)) throw new BuildError([`site.json: organization.opening_hours is given, but organization.type is ${org.type ? `"${org.type}", which is not a business that people come to` : 'not set'}. Set organization.type to LocalBusiness or to the kind of it that fits (Restaurant, LegalService, Dentist and the others the settings list), or leave the hours out`]);
  if (isPlace(kind) && !org.address) notes.push(`site.json names the business a ${kind}, and gives no address: Google reads a local business only with its address. Put it in site.json (organization.address)`);
  const origin = s.origin;
  // A full form address has to be one that a browser can read: the settings' pattern lets a
  // port of five digits through, and no port lies above 65535. On the site's own host it also
  // has to name a path, or nothing would stand at the form's address to take a form.
  if (!s.forms.action.startsWith('/')) {
    let at = null;
    try { at = new URL(s.forms.action); } catch { /* said in the next line */ }
    if (!at) throw new BuildError([`site.json: forms.action is not an address a browser can read: ${s.forms.action}. Where it names a port, the port is a number up to 65535`]);
    if (at.origin === origin && at.pathname === '/') throw new BuildError([`site.json: forms.action is the site's own address with no path after it: ${s.forms.action}. Name the path that takes the form, such as /api/lead`]);
  }
  const file = (rel) => { const f = assets.file(rel); return { ...f, abs: origin + f.url }; };
  const image = (rel) => { const f = file(rel); return { url: f.abs, width: f.width, height: f.height }; };
  const articlesPath = pagePath(s.articles.path);
  const aboutPath = pages.find((p) => p.template === 'about')?.path;
  const contactPath = pages.find((p) => p.template === 'contact')?.path;
  const primaryHref = s.actions?.primary || contactPath || '/';
  const u = (p) => origin + p;
  const sameAs = [...new Set([...(s.organization.same_as || []), ...(c.profiles || [])])].filter(Boolean);
  const social = socialLinks(sameAs);
  notes.push(...chosenWithoutAddress(brief, social));
  const site = {
    origin,
    name: s.site_name || c.name,
    legalName,
    // The settings can give the company's line other words: for a brief whose own line states what still waits.
    oneLiner: org.one_liner || c.one_liner,
    description: org.description || c.description,
    since,
    language: s.language,
    notice: s.notice,
    logoFile: org.logo,
    // Without a logo the header shows the site's icon beside its name, so the icon is the mark
    // the site wears: the schema data names its 192-pixel picture (Google asks a logo for at
    // least 112 pixels a side), and never a file of another business.
    logo: org.logo ? image(org.logo) : image(s.icons.png192),
    // The settings' confirmed address and number win; else the ones the brief heard (buying.contact).
    email: s.organization.email || brief.buying?.contact?.email,
    telephone: s.organization.telephone || brief.buying?.contact?.phone,
    address: s.organization.address,
    kind,
    openingHours: org.opening_hours || [],
    areaServed: s.organization.area_served,
    // The company's own pages elsewhere: the settings' list, then the brief's (what the client's people gave), once each.
    sameAs,
    // Those of them on a social network, linked from the footer of every page: read from the same list, so the two never differ.
    social,
    contactType: org.contact_type,
    // Awards and certifications from the brief's proof, for the schema data: only a line the client
    // let be shown (may_show "yes", never one that waits) and that names a public page where a
    // stranger can check it. Figures, clients and customers' words have no honest place there:
    // no review, rating or client list is ever written into it.
    awards: brief.proof.filter((p) => p.type === 'award' && p.may_show === 'yes' && p.source_url).map((p) => p.text),
    credentials: brief.proof.filter((p) => p.type === 'certification' && p.may_show === 'yes' && p.source_url).map((p) => ({ name: p.text, url: p.source_url })),
    people: everyone.filter((p) => draft || p.to_confirm !== true).map((p) => ({ id: p.id, name: p.name, jobTitle: p.job_title, bio: p.bio, sameAs: p.same_as, imageFile: p.image, image: p.image && image(p.image) })),
    // The licence and the editorial standards are placeholders until the settings say otherwise.
    termsWait: s.legal.to_confirm === true,
    team: s.editorial_team || null,
    navigation: s.navigation,
    footerColumns: s.footer?.columns || s.navigation.filter((n) => n.children?.length).map((n) => ({ title: n.label, links: n.children })),
    articles: { path: articlesPath, url: u(articlesPath), title: s.articles.title, description: s.articles.description, perPage: s.articles.per_page ?? 20, feedItems: s.articles.feed_items ?? 50, updated: s.articles.updated },
    topics: s.topics.map((t) => ({ ...t, path: `${articlesPath}topics/${t.slug}/`, url: u(`${articlesPath}topics/${t.slug}/`), count: 0 })),
    leadOffers: s.lead_offers || [],
    forms: { action: s.forms.action, thanks: s.forms.thanks, privacyNote: s.forms.privacy_note, visitorCookie: s.forms.visitor_cookie === true },
    tags: s.analytics?.tags || [],
    // What the site does with a visitor's campaign tags: nothing, after a yes in the consent
    // gate, or unasked where its settings say that it serves only places with no consent rule.
    campaignTags: campaignMode({ unasked: s.serves?.only_places_without_consent_rule === true, gate: (s.analytics?.tags || []).length > 0 }),
    consentMode: s.analytics?.consent || 'ask_in_europe',
    socialImage: { ...image(s.social_image.src), alt: s.social_image.alt },
    icons: Object.fromEntries(Object.entries(s.icons).map(([k, rel]) => [k, file(rel)])),
    urls: {
      rss: u('/feed.xml'), rssPath: '/feed.xml',
      jsonFeed: u('/feed.json'), jsonFeedPath: '/feed.json',
      llms: u('/llms.txt'), llmsPath: '/llms.txt',
      sitemap: u('/sitemap.xml'),
      licence: u(s.legal.licence), licencePath: s.legal.licence,
      standards: u(s.legal.editorial_standards), standardsPath: s.legal.editorial_standards,
      privacy: u(s.legal.privacy), privacyPath: s.legal.privacy,
      complaintsPath: s.legal.complaints,
      about: aboutPath && u(aboutPath), aboutPath,
      contact: primaryHref.startsWith('/') ? u(primaryHref) : undefined,
    },
  };
  const g = brief.goals;
  const actions = {
    primary: { label: g.primary_action.label, href: primaryHref, action: 'primary' },
    secondary: (g.secondary_actions || []).map((a, i) => ({ label: a.label, href: s.actions?.secondary?.[i], action: 'secondary' })).filter((a) => a.href),
  };
  // What it costs, how it starts, how to reach the business: what the brief says, and where it is silent, a warning.
  const { warnings: gaps, ...buying } = buyingFacts({ brief, site, actions, contactPath });
  site.buying = buying;
  notes.push(...gaps);
  return { site, actions };
}

// Pages a search engine may list that share a title or a description: it shows them alike, and
// a reader cannot tell which to open. A note, not a stop: the words are the site's to choose.
// Only pages open to indexing count; a thank-you page or the 404 page is never listed.
export function sharedWords(pages, site) {
  const listed = pages.filter((p) => !p.noindex && p.source?.noindex !== true && p.kind !== 'notfound' && p.kind !== 'thanks');
  const notes = [];
  for (const [what, of, where] of [['title', (p) => fullTitle(p, site), 'its title, or full_title in its content file'], ['description', (p) => p.description, 'its description']]) {
    const by = new Map();
    for (const p of listed) {
      const v = String(of(p) ?? '').trim();
      if (v) by.set(v, [...(by.get(v) || []), p.path]);
    }
    for (const [v, paths] of by) {
      if (paths.length < 2) continue;
      const shown = v.length > 80 ? `${v.slice(0, 77)}...` : v;
      notes.push(`${paths.length} pages share the ${what} "${shown}" (${paths.join(', ')}): a search engine shows them alike. Give each page ${where} of its own`);
    }
  }
  return notes;
}

export async function buildSite({ siteDir, outDir, direction, draft: asked = false, registry = defaultRegistry(), quiet = false } = {}) {
  const input = loadSite(siteDir, { allowDraft: asked });
  const { settings } = input;
  // One setting marks a build as a draft: the --draft switch, or "draft": true in site.json.
  const draft = asked === true || settings.draft === true;
  const warnings = [...input.notes];
  const out = claimOutput(outDir, input.dir); // before any work: a folder that may not be emptied is said at once
  // What still waits to be confirmed, and what gives each such fact away in a text.
  const waiting = waitingFacts(input.brief, settings);
  // An offer's line can be given other words in the settings, like the company's own line.
  const offerWords = settings.offers || {};
  for (const id of Object.keys(offerWords)) if (!input.brief.offers.some((o) => o.id === id)) waiting.problems.push(`site.json: offers names "${id}", and the brief has no offer of that name (it has: ${input.brief.offers.map((o) => o.id).join(', ') || 'none'})`);
  if (waiting.problems.length) throw new BuildError(waiting.problems);
  warnings.push(...waiting.notes);
  // A download whose file the settings do not name goes out only if somebody gives the lead store
  // its address by hand; the go-live module stops a version while the store's list differs.
  for (const o of settings.lead_offers || []) if (o.kind === 'download' && !o.download) warnings.push(`site.json: lead offer "${o.key}" is a download and names no "download" address, so the lead store mails nothing to whoever asks for it. Name the file's https address there; it is never shown on a page`);
  const look = watcher(waiting.facts);
  const brief = { ...input.brief, offers: input.brief.offers.map((o) => (offerWords[o.id]?.one_liner ? { ...o, one_liner: offerWords[o.id].one_liner } : o)) };
  // An error that names no page gets the page it happened on.
  const placed = (where, fn) => {
    try { return fn(); } catch (e) {
      if (e instanceof BuildError && e.unplaced) throw new BuildError(e.problems.map((m) => `${where}: ${m}`));
      throw e;
    }
  };
  // The words a page may quote: the brief, the settings, and every page's title and description.
  const quoted = [...strings(brief), ...strings(settings), ...[input.home, ...input.pages, ...input.articles].flatMap((x) => [x.title, x.description, x.nav_title])].filter(Boolean).join('\n');
  // Such a word in those texts cannot be told from a leaked one, on any page: the writer is told, and reads for it.
  const loose = saidIn(quoted);
  if (loose.length) warnings.push(`the brief, the settings or a title use ${loose.map((w) => `"${w}"`).join(', ')}, which is also what a fault in a template prints; the build cannot tell the two apart for ${loose.length > 1 ? 'these words' : 'this word'}, so read the pages for ${loose.length > 1 ? 'them' : 'it'}`);

  // Theme: the client's look.
  const table = tokenTable();
  const theme = resolveTheme(brief, table, direction);
  theme.vars['--cols'] = String(theme.limits.columns_max ?? 3);
  const themeProblems = [...theme.problems, ...directionsDistinct(brief, table)];
  if (themeProblems.length) throw new BuildError(themeProblems);

  const assets = createAssets(input.dir);
  const { site, actions } = siteModel(input, assets, input.pages, warnings, { look, draft });
  if (theme.scheme === 'dark' && input.settings.organization.logo_on_dark) site.logoFile = input.settings.organization.logo_on_dark;
  const origin = site.origin;
  // Proof is shown only if the brief says it may be. "Confirm first" appears in a draft build, marked.
  const proof = brief.proof.filter((p) => p.may_show === 'yes' || (draft && p.may_show === 'confirm_first'));
  const withheld = brief.proof.filter((p) => !proof.includes(p)).map((p) => ({ id: p.id, may_show: p.may_show }));
  // A case study that stands on a line of proof this build may not show is left out of it (below).
  const caseShown = (src) => { const item = src.proof == null ? null : brief.proof.find((x) => x.id === src.proof); return !item || proof.includes(item); };

  // Who wrote each article and case study: a person of site.json, one written out in the page's own lines, or the business.
  // Only the sources this build shows speak for a person: a case study left out gives no page, title or profile to any page.
  const authorOf = authorsOf([...input.articles, ...input.pages.filter((p) => p.template === 'case_study' && caseShown(wordsFor(p, theme.direction)))], input.settings.people || [], site.people, warnings);

  // Page models.
  const make = (kind, pagePathname, src, extra = {}) => {
    const p = {
      kind, path: pagePathname, url: origin + pagePathname, file: fileFor(pagePathname),
      title: src.title, description: src.description, fullTitle: src.full_title,
      ogTitle: src.og_title, ogDescription: src.og_description,
      modified: isoFull(src.updated), modifiedLong: longDate(src.updated, site.language),
      source: src, breadcrumbs: [], noindex: false, ...extra,
    };
    p.says = saidIn(quoted, src.raw);
    p.img = createImageHelper(assets, p);
    p.held = new Set(); // proof lines the copy names and the brief does not let this build show
    p.unsourced = []; // figures shown with no source
    p.pictures = 0; // pictures shown beside words, held to the imagery setting's limit
    p.picturesLeftOut = []; // pictures the copy names that the limit left out
    return p;
  };
  const crumb = (name, p) => ({ name, path: p, url: origin + p });
  const homeCrumb = crumb(S.home, '/');
  const pages = [];
  const byPath = new Map();

  const homePage = make('home', '/', input.home, { breadcrumbs: [homeCrumb] });
  // A direction may give the home page a title of its own, like its headline.
  const ownTitle = input.home.directions?.[theme.direction?.id]?.full_title;
  if (ownTitle) homePage.fullTitle = ownTitle;
  pages.push(homePage);

  const pageProblems = [];
  const leftOut = new Map(); // the address of a page this build leaves out -> why
  for (const typed of input.pages) {
    // A page may say some of its words another way in one direction (directions: d2: headline, ...).
    const src = wordsFor(typed, theme.direction);
    const p = make(src.template, src.path, src);
    if (src.template === 'case_study') {
      // A case study that stands on a line of the brief's proof is shown only when that line may be.
      const item = src.proof == null ? null : brief.proof.find((x) => x.id === src.proof);
      if (src.proof != null && !item) { pageProblems.push(`${src.source}: the brief has no proof item "${src.proof}"`); continue; }
      if (item && !proof.includes(item)) {
        const why = `it stands on the brief's proof line ${item.id}, which ${item.may_show === 'no' ? 'may not be shown' : 'waits to be confirmed (a draft build shows it, marked)'}`;
        warnings.push(`${src.source} is left out of this build: ${why}. A link to ${src.path} would lead nowhere`);
        leftOut.set(src.path, `${src.source}: ${why}`);
        continue;
      }
      const first = (src.results || []).find((r) => r.proof == null || proof.some((x) => x.id === r.proof));
      // The figure a list shows for this page is marked by its own line of the proof, where it names one.
      const own = first?.proof == null ? null : brief.proof.find((x) => x.id === first.proof);
      p.caseStudy = { item, headline: first ? `${first.value} ${first.label}` : null, headlineItem: own || item, headlineSource: first?.source || null };
      // The day it was first published comes from the page's own "date" line, and from nowhere else:
      // its "updated" day is when it last changed, which may be long after. Without one, the data
      // states no publication date, and the build says so.
      p.caseStudy.published = src.date ? isoFull(src.date) : null;
      p.caseStudy.author = authorOf(src);
      if (!src.date) warnings.push(`${src.source} gives no "date", the day the case study was first published, so its article data states no datePublished; search engines and AI readers then cannot tell how fresh it is. Add the day from the company's own records (date: YYYY-MM-DD${src.proof != null ? `, or "published" on the brief's proof line ${src.proof}, which the review asks the client for` : ''}), never a guess`);
    }
    if (src.template === 'case_studies') p.items = [];
    p.noindex = src.template === 'thanks' || src.noindex === true;
    const text = placed(src.source, () => renderMarkdown(src.body, { img: p.img }));
    p.bodyHtml = text.html;
    p.headings = text.headings; // the body's own sections, for a layout that lists them
    // A site whose forms carry "Not you?": its privacy page names what that keeps in the browser,
    // after the page's own words (foundation/forms/kept.js). Any other site's page is as written.
    const kept = src.path === site.urls.privacyPath ? keptSection(site, text.headings.map((h) => h.id)) : null;
    if (kept) { p.bodyHtml += `\n${kept.html}`; p.headings = [...text.headings, kept.heading]; p.keptListed = true; }
    if (src.template === 'service') {
      const offer = brief.offers.find((o) => o.id === src.offer);
      p.service = { name: offer?.name || src.title, type: src.service_type, description: offer?.one_liner };
    }
    pages.push(p);
    byPath.set(p.path, p);
  }
  // Each download and each newsletter gets a thank-you page of its own beside the site's, made
  // from it, so that what it offers next fits what its form asked for (foundation/next-steps.js).
  // The site's own thank-you page follows an enquiry, and a form with no offer. The words a
  // made page takes are the site's thank-you page's, or those its "after" lines give for the
  // offer's key or kind.
  const thanksPage = pages.find((p) => p.kind === 'thanks' && p.path === pagePath(site.forms.thanks)) || null;
  site.thanksFor = thanksPaths(site, thanksPage);
  if (thanksPage) thanksPage.after = 'enquiry';
  for (const o of site.leadOffers) {
    const to = site.thanksFor.get(o.key);
    if (!to) continue;
    if (o.thanks) { const own = byPath.get(pagePath(o.thanks)); if (own?.kind === 'thanks') own.after ||= o.kind; continue; }
    const base = thanksPage.source;
    const words = base.after?.[o.key] || base.after?.[o.kind] || {};
    const src = { ...base, path: to, title: words.title || `${thanksPage.title}: ${o.title}`, description: words.description || base.description, headline: words.headline || base.headline, lead: words.lead || base.lead, next: words.next || base.next, full_title: words.full_title, og_title: undefined, og_description: undefined, after: undefined };
    const p = make('thanks', to, src, { noindex: true, after: o.kind, made: true });
    p.bodyHtml = thanksPage.bodyHtml;
    p.headings = thanksPage.headings;
    pages.push(p);
    byPath.set(p.path, p);
  }
  for (const p of pages.slice(1)) {
    const parts = p.path.split('/').filter(Boolean);
    // A made thank-you page does not lead back to the site's own, which thanks for something else.
    const trail = parts.slice(0, -1).map((_, i) => byPath.get(`/${parts.slice(0, i + 1).join('/')}/`)).filter((t) => t && !(p.made && t.kind === 'thanks'));
    p.breadcrumbs = [homeCrumb, ...trail.map((t) => crumb(t.source.nav_title || t.title, t.path)), crumb(p.source.nav_title || p.title, p.path)];
  }
  if (pageProblems.length) throw new BuildError(pageProblems);
  // Case studies stand in the order their pages give (order: 1, 2, ...), then as their files are named.
  const place = (p) => { const n = Number(p.source.order); return Number.isFinite(n) && String(p.source.order ?? '').trim() !== '' ? n : Infinity; };
  const caseStudies = pages.filter((p) => p.kind === 'case_study').map((p, i) => [p, i]).sort((x, y) => (place(x[0]) - place(y[0])) || (x[1] - y[1])).map(([p]) => p);
  const caseStudiesIndex = pages.find((p) => p.kind === 'case_studies') || null;
  if (caseStudiesIndex) caseStudiesIndex.items = caseStudies;
  const servicePages = new Map(input.pages.filter((p) => p.template === 'service' && p.offer).map((p) => [p.offer, p.path]));

  const A = site.articles;
  const listCrumb = crumb(A.title, A.path);
  const person = (id) => site.people.find((x) => x.id === id) || null;
  const articles = input.articles.map((src) => placed(src.source, () => {
    // An article is listed in the feeds, the sitemap and the crawler files; one that hides from search engines would be in all of them still.
    if (src.noindex !== undefined) throw new BuildError(`${src.source}: "noindex" is not read on an article: every article is listed in the feeds and the sitemap. Leave it out, or keep the file as a draft`);
    const p = make('article', `${A.path}${src.slug}/`, src);
    const topics = src.topics.map((slug) => site.topics.find((t) => t.slug === slug));
    topics.forEach((t) => { t.count += 1; });
    const body = renderMarkdown(src.body, { img: p.img });
    const author = authorOf(src);
    const inShort = src.in_short || null;
    const words = wordCount(body.html) + wordCount(inShort ? `${inShort.text} ${(inShort.points || []).join(' ')}` : '');
    const feedHtml = [
      inShort ? `<p><strong>${esc(S.inShort)}:</strong> ${esc(inShort.text)}</p>${inShort.points?.length ? `<ul>${inShort.points.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}` : '',
      body.html,
      src.faq?.length ? `<h2>${esc(S.faq)}</h2>${src.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}` : '',
    ].join('\n');
    p.article = {
      published: isoFull(src.date), publishedLong: longDate(src.date, site.language),
      topics, author, reviewer: src.reviewer ? person(src.reviewer) : null,
      byline: author?.name || site.team?.name || site.name,
      inShort, faq: src.faq || [], leadOffer: src.lead_offer,
      bodyHtml: body.html, feedHtml, words, minutes: readingMinutes(words), related: [],
    };
    if (toDate(src.updated) < toDate(src.date)) throw new BuildError(`${src.source}: "updated" is earlier than "date"`);
    const own = `social/${src.slug}.jpg`;
    if (src.image || assets.exists(own)) { const f = assets.file(src.image || own); p.image = { url: origin + f.url, width: f.width, height: f.height, alt: src.image_alt || src.title }; }
    else warnings.push(`${src.source} has no social image of its own (assets/${own}); it shares the site's. Draw it with the image script`);
    p.breadcrumbs = [homeCrumb, listCrumb, crumb(topics[0].name, topics[0].path), crumb(src.title, p.path)];
    return p;
  })).sort((x, y) => (y.article.published.localeCompare(x.article.published)) || x.path.localeCompare(y.path));
  for (const a of articles) {
    const shares = (b) => b.article.topics.filter((t) => a.article.topics.includes(t)).length;
    a.article.related = articles.filter((b) => b !== a)
      .map((b) => ({ b, score: (b.article.topics[0] === a.article.topics[0] ? 10 : 0) + shares(b) }))
      .sort((x, y) => y.score - x.score).slice(0, 3).map((x) => x.b);
  }
  pages.push(...articles);

  A.updated ||= input.home.updated; // the feeds need a date even before the first article
  const listFloor = isoFull(A.updated);
  const pageCount = Math.max(1, Math.ceil(articles.length / A.perPage));
  const listPath = (n) => (n === 1 ? A.path : `${A.path}page/${n}/`);
  for (let n = 1; n <= pageCount; n++) {
    // A later page of the list says which page it is in its description too, so that search shows
    // no two alike; where that would make the description too long, it keeps the list's own.
    const paged = `${S.page[0].toUpperCase()}${S.page.slice(1)} ${n} ${S.of} ${pageCount}. ${A.description}`;
    const description = n > 1 && A.description && paged.length <= DESCRIPTION.max ? paged : A.description;
    const p = make('listing', listPath(n), { title: n === 1 ? A.title : `${A.title}, ${S.page} ${n}`, description, updated: listFloor });
    Object.assign(p, {
      h1: A.title, pageNumber: n, pageCount,
      items: articles.slice((n - 1) * A.perPage, n * A.perPage),
      prevPath: n > 1 ? listPath(n - 1) : null, nextPath: n < pageCount ? listPath(n + 1) : null,
      breadcrumbs: n === 1 ? [homeCrumb, listCrumb] : [homeCrumb, listCrumb, crumb(`${S.page} ${n}`, listPath(n))],
    });
    p.modified = newest(articles, p.modified);
    p.modifiedLong = longDate(p.modified, site.language);
    pages.push(p);
  }
  for (const t of site.topics.filter((x) => x.count)) {
    // The tab and search title says it is a list of articles: a topic is often named as a page of
    // the site is ("Pricing", "Insulation"), and two pages with one title are told apart by no one.
    // The heading on the page stays the topic's name.
    const p = make('topic', t.path, { title: t.name, description: t.description, updated: listFloor });
    p.fullTitle = `${S.allIn} ${t.name} | ${site.name}`;
    const items = articles.filter((a) => a.article.topics.includes(t));
    Object.assign(p, { items, pageNumber: 1, pageCount: 1, breadcrumbs: [homeCrumb, listCrumb, crumb(t.name, t.path)] });
    p.modified = newest(items, p.modified);
    pages.push(p);
  }
  if (theme.sectionOrder.includes('insights')) homePage.modified = newest(articles, homePage.modified);
  const notFound = make('notfound', '/404/', { title: S.notFoundTitle, description: `${S.notFoundTitle}. ${S.notFoundText}`, updated: input.home.updated }, { noindex: true, file: '404.html' });
  pages.push(notFound);
  // What each page and each form's thank-you page offers next: the same for every visitor.
  const next = nextStepsPlan({ settings, brief, site, actions, pages, servicePages, caseStudiesIndex });
  if (next.problems.length) throw new BuildError(next.problems);
  warnings.push(...next.notes);

  // Styles and scripts. Small sites carry their styles in the page; large ones share one cached file.
  const css = minify(read('foundation/styles/foundation.css') + read('blocks/styles/blocks.css') + (greets(site) ? greetingCss : ''));
  const tokens = themeCss(theme);
  const wanted = settings.styles?.delivery || 'auto';
  // A thank-you page the build made for a form (above) is not counted: it is seldom opened.
  const asFile = wanted === 'file' || (wanted === 'auto' && pages.filter((p) => !p.made).length > 40);
  const inlineCss = asFile ? tokens : tokens + css;
  const cssHref = asFile ? assets.generated('site.css', css) : null;
  // Campaign tags are a setting of the site (foundation/forms/campaign.js). A site as it comes
  // keeps none before the visitor's yes: with no consent gate its form's script holds no line
  // about them, and a page with no form loads no script at all. Otherwise a page with no form
  // gets the few lines that keep them for the form the visitor may send from another page.
  // Where the form function goes by the visitor's choice, the form's script tells it
  // (foundation/forms/choice.js); where the forms carry "Not you?", the scripts go by its note.
  const formsScript = assets.generated('forms.js', formScript(read('foundation/forms/client.js'), site.campaignTags, { tells: tells(site), forgets: greets(site) }));
  // Where the forms carry "Not you?", a click on Decline on a page with no form also asks the
  // form function to forget the browser, so that the visitor cookie goes at once.
  const campaignScript = site.campaignTags === 'none' ? null : assets.generated('campaign.js', pageScript(site.campaignTags, { forgets: greets(site), forgetAt: greets(site) ? site.forms.action : '' }));
  // Only a site that asked for the cookie that recognises a returning visitor: the greeting
  // and "Not you?" of its forms (foundation/forms/returning.js). No other site gets the file.
  const returningFile = greets(site) ? assets.generated('returning.js', returningScript({ waits: waitsForYes(site), tags: site.campaignTags !== 'none' })) : null;
  // The gate comes first in every page: the other two ask it for the visitor's choice.
  const consentScript = site.tags.length ? assets.generated('consent.js', gateScript()) : null;
  const alsoAsks = site.campaignTags === 'after_yes' ? ` ${S.consentCampaign}` : '';
  const consentData = site.tags.length ? {
    // Where a yes is also the yes for campaign tags, both texts of the panel say so.
    'consent-config': { mode: site.consentMode, tags: site.tags, privacy: site.urls.privacyPath, words: { title: S.privacyChoices, text: S.consentText + alsoAsks, textOn: S.consentTextOn + alsoAsks, more: 'Privacy', accept: S.accept, decline: S.decline } },
  } : {};

  // One page at each address: a page, an article, a listing and a topic can all claim one.
  const claimed = new Map();
  const clashes = [];
  for (const p of pages) {
    const what = p.source?.source || `the ${p.kind} page`;
    if (claimed.has(p.path)) clashes.push(`Two pages want the address ${p.path}: ${claimed.get(p.path)} and ${what}`);
    claimed.set(p.path, what);
  }
  if (clashes.length) throw new BuildError(clashes);
  warnings.push(...sharedWords(pages, site));

  // The pages that have a name, for the links that lead to them. A page names itself with
  // "mark" in its content file; home, about, contact and the articles are named by the build.
  const marks = new Map();
  const named = new Map();
  for (const p of pages) {
    const mark = p.source?.mark;
    if (!mark) continue;
    if (named.has(mark)) clashes.push(`Two pages take the name "${mark}" (mark): ${named.get(mark).source.source} and ${p.source.source}`);
    named.set(mark, p); marks.set(p.path, mark);
  }
  for (const [mark, at] of [['home', '/'], ['articles', A.path], ['about', site.urls.aboutPath], ['contact', pages.find((p) => p.kind === 'contact')?.path]]) {
    if (at && !named.has(mark) && !marks.has(at)) marks.set(at, mark);
  }
  if (clashes.length) throw new BuildError(clashes);
  const draftNotice = draft ? settings.draft_notice || S.draftNotice : '';
  // Which draft this is: a client who has three open sees on every screen which one they are in.
  // They are numbered among the directions that are built (a round of sample first screens can
  // set one aside), unless this build is of one set aside, which is then numbered among them all.
  const built = directionsBuilt(brief);
  const all = theme.direction && !built.some((d) => d.id === theme.direction.id) ? (brief.directions || []) : built;
  const nth = theme.direction ? all.findIndex((d) => d.id === theme.direction.id) + 1 : 0;
  // A version made by a round of the approval says which, so that two drafts of one direction are told apart.
  const version = theme.direction?.version ? ` · ${S.version} ${theme.direction.version}` : '';
  const draftMark = !draft ? '' : nth && all.length > 1 ? `${S.draftMark} · ${S.direction} ${nth} ${S.of} ${all.length}: ${theme.direction.name}${version}` : `${S.draftMark}${version}`;
  // The words the home page uses in this direction: an inside page falls back on some of them.
  const homeCopy = copyFor(input.home, theme.direction);

  // Render.
  const problems = [];
  const render = (page) => {
    if (draft) page.noindex = true; // a draft is shown to the client, never to a search engine
    page.faq = undefined; // the questions a page shows are gathered as it is drawn
    const ctx = { site, brief, theme, page, img: page.img, actions, proof, articles, servicePages, caseStudies, caseStudiesIndex, draft, home: homeCopy, shown: new Set(), next };
    placed(page.source?.source || page.path, () => {
      const main = TEMPLATES[page.kind](ctx);
      const minimal = page.source.chrome === 'minimal' ? true : undefined;
      const head = buildHead(page, site, {
        css: inlineCss, cssHref, graph: registry.graph(page, site), coreVersion: core.version, data: consentData, draft,
        scripts: [consentScript, page.forms ? formsScript : campaignScript, page.forms ? returningFile : null].filter(Boolean),
      });
      // Every address a page shows stays readable where Cloudflare would hide it (foundation/email-off.js).
      page.html = keepAddressesReadable(shell({
        lang: site.language, head, main: markLinks(main, marks), draft: draftNotice, draftMark,
        header: markLinks(header(ctx, minimal ? { minimal } : undefined), marks), footer: markLinks(footer(ctx), marks),
        bodyClass: `page--${page.kind} scheme-${theme.scheme} density-${theme.density} motion-${theme.motion} struct-${theme.structure.family}${draft ? ' is-draft' : ''}`,
      }));
    });
  };
  // The site index (site.json's site_index) is drawn last: it lists the pages, so that a page
  // that no menu, list or text leads to is still one link from every page that links the index.
  const indexPage = siteIndexPage(settings, pages);
  for (const page of pages) if (page !== indexPage) render(page);
  if (indexPage) {
    const list = siteIndexList(indexPage, pages, origin);
    indexPage.bodyHtml = `${indexPage.bodyHtml || ''}\n${list.html}`;
    indexPage.headings = [...(indexPage.headings || []), ...list.headings];
    indexPage.siteIndex = list.count;
    render(indexPage);
  }

  // A link to a page this build leaves out leads nowhere on the finished site. Said with what
  // the gate below finds, so that one build names all that waits.
  const nowhere = new Set();
  for (const page of leftOut.size ? pages : []) {
    for (const [, to] of page.html.matchAll(/<a\b[^>]*\shref="([^"#?]+)/g)) {
      if (leftOut.has(to)) nowhere.add(`${page.source?.source || page.path} links to ${to}, which this build leaves out (${leftOut.get(to)}). Take the link out, or build once the line is confirmed`);
    }
  }

  // A page that no link reaches from the home page is found only through the sitemap: a visitor
  // never comes to it, and a crawler weighs it as one the site itself does not lead to. Building
  // three other kinds of business left each one's articles, listing and all, reached by nothing,
  // so the build says which pages they are. Followed as a crawler follows them: from the home
  // page, through every link to a page of this site.
  const atPath = new Map(pages.map((p) => [p.path, p]));
  const reached = new Set(['/']);
  for (const queue = ['/']; queue.length;) {
    for (const [, href] of (atPath.get(queue.shift())?.html || '').matchAll(/<a\b[^>]*\shref="([^"#?]*)/g)) {
      const to = href.startsWith(origin) ? href.slice(origin.length) || '/' : href;
      if (atPath.has(to) && !reached.has(to)) { reached.add(to); queue.push(to); }
    }
  }
  const unreached = pages.filter((p) => !reached.has(p.path) && p.kind !== 'notfound' && p.kind !== 'thanks' && p.source?.noindex !== true);
  if (atPath.has('/') && unreached.length) warnings.push(`no link leads to ${unreached.length === 1 ? 'a page' : `${unreached.length} pages`} from the home page: ${unreached.map((p) => p.path).join(', ')}. A visitor never comes to ${unreached.length === 1 ? 'it' : 'them'}, and a crawler finds ${unreached.length === 1 ? 'it' : 'them'} only in the sitemap. Put ${unreached.length === 1 ? 'it' : 'the first'} in site.json's navigation, or link ${unreached.length === 1 ? 'it' : 'them'} from a page's words`);

  // The files beside the pages.
  const indexable = pages.filter((p) => !p.noindex);
  // A key message can state what the company has not confirmed ("2,400 visits in 35 towns").
  // The file for AI assistants is quoted as fact: in a build to publish such a line is left
  // out until the brief's proof says yes, and in a draft the gate below marks it.
  const keyMessages = (brief.content.key_messages || []).map((m) => ({ m, hits: look(m) }));
  const never = keyMessages.filter((k) => k.hits.some((h) => h.fact.state === 'no'));
  const dropped = keyMessages.filter((k) => !draft && k.hits.length && !never.includes(k));
  const messages = keyMessages.filter((k) => !never.includes(k) && !dropped.includes(k)).map((k) => k.m);
  const quotedList = (list) => list.map((k) => `"${k.m.slice(0, 50)}"`).join(', ');
  if (dropped.length) {
    const figure = dropped.every((k) => k.hits.some((h) => /^\D?\d/.test(h.words)));
    warnings.push(`llms.txt leaves out ${dropped.length === 1 ? 'a key message' : `${dropped.length} key messages`} of the brief that ${figure ? `hold${dropped.length === 1 ? 's' : ''} a figure` : `state${dropped.length === 1 ? 's' : ''} what`} the brief's proof has not confirmed (${quotedList(dropped)})`);
  }
  if (never.length) warnings.push(`llms.txt leaves out ${never.length === 1 ? 'a key message' : `${never.length} key messages`} of the brief that state${never.length === 1 ? 's' : ''} what the brief says may not be shown (${quotedList(never)})`);
  // The brief's proof, as the file for AI assistants says it: one text in every direction, so the
  // lines this build may show, bar what the copy of any direction held back on purpose.
  const heldByCopy = heldBack(brief, [input.home.sections, ...Object.values(input.home.directions || {}).map((x) => x?.sections)]);
  const llmsProof = proof.filter((p) => LLMS_PROOF.includes(p.type) && !heldByCopy.includes(p.id));
  // In a draft every page is marked noindex, so the list of pages is taken from all of them.
  const listed = draft ? pages.filter((p) => p.kind !== 'notfound' && p.kind !== 'thanks' && p.source?.noindex !== true) : indexable;
  const files = {
    'feed.xml': xmlSafe(rss(site, articles, { draft })),
    'feed.json': jsonFeed(site, articles, { draft }),
    'sitemap.xml': xmlSafe(sitemap(indexable)),
    'robots.txt': robots(site, site.forms.action, { draft }),
    'llms.txt': llmsTxt(site, listed, messages, { draft: draftNotice, proof: llmsProof }),
    '_headers': headersFile(site, { formAction: site.forms.action, tags: site.tags, styleHashes: [sha256b64(inlineCss)], hstsSubdomains: settings.security?.hsts_include_subdomains === true }),
    '_redirects': redirectsFile(settings.redirects),
  };

  // A proof line named where no block reads the name ([38%](proof:p8) in a title, a description or
  // another field of plain words) would stand on the page as it was typed. It stops every build.
  const typedNames = [...pages.map((p) => [p.path, p.html]), ...Object.entries(files)]
    .map(([where, t]) => {
      const text = typeof t === 'string' ? t : '';
      // Also as a field escapes it: "](<proof:p8>)" as "](&lt;proof:p8&gt;)" or "\u003c" in schema
      // data, "\](proof:p8)" in llms.txt, "proof\:p8", which Markdown reads as the same name.
      // The spaces before the escape sit inside its group, so that a long run of spaces after "]("
      // (outside text: an article's code box) is read once, not split between two runs of spaces.
      const m = /\]\\?\(\s*(?:(?:<|&lt;|\\u003c)\s*)?proof\s*(?:\\{1,2})?:[^)\s]*\s*[^)\s]{0,20}\)?/i.exec(text);
      return m && [where, `…${text.slice(Math.max(0, m.index - 300), m.index).replace(/<[^>]*>/g, '').slice(-30)}${m[0]}`];
    })
    .filter(Boolean);
  if (typedNames.length) throw new BuildError(typedNames.map(([where, words]) => `${where} shows the name of a proof line as it was typed ("${words}"): only a headline, a lead, a section's heading or lead, a card's, a step's or an offer's line and the closing band's line can name the line a number states, written [38%](proof:p8) with no space. Write the number alone in that field`));

  // The gate. Everything this build is about to write is read for what still waits to be
  // confirmed: every page, every feed, every other file, the site's own drawn pictures. It
  // reads what was written, so a block, a field or a file that is added later is read too.
  const gate = exitGate({ pages, files, pictures: assets.out, facts: waiting.facts, draft });
  const held = [...nowhere, ...sayFinds(gate.stops)];
  // The licence and the editorial standards are the company's to agree: a build to publish does not state them before.
  if (!draft && site.termsWait) held.push('site.json says that the content licence and the editorial standards wait to be confirmed (legal.to_confirm), and every article and the feed name them as the company\'s own. A build to publish states them only once the company has agreed to both pages: then take that line out of site.json');
  if (held.length) throw new BuildError([...held, ...waysOut(gate.stops)]);
  for (const line of sayFinds(gate.unmarked.filter((f) => !f.machine))) warnings.push(`${line}. A draft cannot mark it there (words inside a picture or a comment, a field's value, or a name the build itself wrote into the page): read it yourself`);
  for (const line of sayFinds(gate.unmarked.filter((f) => f.machine))) warnings.push(`${line}. A date takes no mark where a program reads it (schema data, the head, a feed): this draft marks the date where a page shows it to a reader, and a build to publish stops on it`);

  for (const page of pages) {
    problems.push(...checkPage(page, page.html, site));
    const typed = markdownLeft(proseOf(page.html));
    if (typed) warnings.push(`${page.path} shows Markdown as it was typed (${typed.slice(0, 60)}): that field takes plain text`);
    if (page.unsourced.length) warnings.push(`${page.path} shows ${page.unsourced.length === 1 ? 'a figure' : `${page.unsourced.length} figures`} with no source (${page.unsourced.slice(0, 3).map((x) => `"${String(x).slice(0, 50)}"`).join(', ')}): name a line of the brief's proof (proof: p1) or give a source (source: label and href)`);
    if (page.picturesLeftOut.length) warnings.push(`${page.path} leaves out ${page.picturesLeftOut.length === 1 ? 'a picture' : `${page.picturesLeftOut.length} pictures`} (${page.picturesLeftOut.join(', ')}): this direction's imagery setting allows ${theme.structure.pictures} beside the words of a page`);
    if (page.held.size) warnings.push(`${page.path} leaves out what stands on the brief's proof ${[...page.held].join(', ')}: ${draft ? 'the brief says it may not be shown' : 'it may not be shown, or waits to be confirmed (a draft build shows what waits, marked)'}`);
    // The check holds a description to these lengths; said here, so that it is no surprise there.
    const long = page.kind === 'notfound' ? 0 : String(page.description || '').length;
    if (long && (long < DESCRIPTION.min || long > DESCRIPTION.max)) warnings.push(`${page.source?.source || page.path}: the description is ${long} characters, and the check asks for ${DESCRIPTION.min} to ${DESCRIPTION.max}`);
  }

  // The brief's own rules.
  const rules = evaluateRules(brief, { theme, homeSections: homePage.sections, pages });
  for (const r of rules.filter((x) => x.result === 'fail')) problems.push(`The brief's rule "${r.text}" (${r.id}) does not hold: ${r.detail}`);
  warnings.push(...avoidedWords(brief, pages));
  // Where the form goes: a path on the site itself, also when it is written as a full address
  // on the site's own origin, or null when it goes to another host.
  const formUrl = site.forms.action.startsWith('/') ? null : new URL(site.forms.action);
  const leadPath = !formUrl ? site.forms.action : (formUrl.origin === origin && formUrl.pathname !== '/' ? formUrl.pathname : null);
  const formAway = Boolean(formUrl) && formUrl.origin !== origin;
  if (site.campaignTags === 'unasked') warnings.push(`this site's settings say that it serves only places with no consent rule (serves.only_places_without_consent_rule), so a visitor's campaign tags are kept in the browser tab and sent with a form without asking. A visitor's no still holds: for one ${site.tags.length ? 'who declined in the consent gate, or ' : ''}whose browser sends Global Privacy Control, none is kept or sent, and what was kept is taken away. Whether that fits the places the site serves, and what its privacy page says of it, is its owner's to settle${formAway ? '. Its form is sent to another host (forms.action), so with scripts off no tag arrives: only the site\'s own host is told the address of the page a form was sent from' : '. Published with the go-live module, the site does the same: the module reads its way with campaign tags from this build (build.json, "form")'}`);
  if (site.forms.visitorCookie && formAway) warnings.push('this site asks for the cookie that recognises a returning visitor (forms.visitor_cookie), but its form is sent to another host (forms.action), where that cookie is never set: the setting does nothing here');
  else if (site.forms.visitorCookie) warnings.push(`this site asks for the cookie that recognises a returning visitor (forms.visitor_cookie): ${waitsForYes(site) ? 'it is set, and a returning visitor greeted, only for a visitor who accepted in the consent gate; one who has made no choice gets neither' : `it is set without asking, and a visitor's no still holds: one ${site.tags.length ? 'who declined in the consent gate, or ' : ''}whose browser sends Global Privacy Control gets none`}. Whether that fits the places the site serves, and what its privacy page says of the cookie, is its owner's to settle. Published with the go-live module the site gets the same: the module reads the cookie's setting from this build (build.json, "form")`);
  // Where the forms carry "Not you?", the privacy page names what they keep in the browser. One
  // that is not among the site's own pages cannot.
  if (greets(site)) {
    const listedOn = pages.find((p) => p.keptListed);
    warnings.push(listedOn
      ? `the privacy page (${listedOn.path}) ends with a list the build adds: what this site's forms keep in a visitor's browser, by name, for the cookie that recognises a returning visitor and "Not you?". It says what is kept, for what and for how long; the rest of the page is the owner's own words, to be read with it`
      : `this site's forms carry "Not you?", but its privacy page (legal.privacy: ${site.urls.privacyPath || 'none'}) is not one of its own pages, so nothing names what they keep in a visitor's browser. Add the page, or name there the cookie ${VISITOR_COOKIE} and the keys ${[KNOWN_KEY, MARK_KEY, ...(site.campaignTags !== 'none' ? [CAMPAIGN_KEY, CUT_KEY] : [])].join(', ')}`);
  }
  // The complaints procedure is linked from every footer: it has to be one of the site's pages.
  if (site.urls.complaintsPath && !pages.some((p) => p.path === site.urls.complaintsPath)) throw new BuildError([`site.json: legal.complaints is ${site.urls.complaintsPath}, and no page of the site has that address, so every footer would link to nothing. Add the complaints procedure as a page with that path, or correct legal.complaints`]);
  // The form function answers at /api/lead unless it is given another path as a plain setting.
  // The go-live module reads the path from this build (build.json, "form"); its script should
  // run first there, so that no file or rule answers before it.
  if (leadPath && leadPath !== '/api/lead') warnings.push(`this site's form is sent to ${leadPath} (forms.action). The go-live module reads that path from this build and gives it to the form function; published with it, put the path among its settings' "handlerPaths", so that the form function answers there before any file or rule of the build: where one would answer first, the module refuses the build`);
  if (homePage.emptySections.length) warnings.push(`Home sections with nothing to show were left out: ${homePage.emptySections.join(', ')}`);
  if (problems.length) throw new BuildError(problems);

  // The files beside the pages are read for program-words too: a feed reader shows them as a page does.
  const feedSays = saidIn(quoted, ...input.articles.map((a) => a.raw));
  const plain = (markup) => String(markup).replace(/<!\[CDATA\[|\]\]>/g, ' ').replace(/<[^>]*>/g, ' ');
  const words = {
    'feed.xml': [plain(files['feed.xml']), feedSays],
    'feed.json': [plain(strings(JSON.parse(files['feed.json'])).join('\n')), feedSays],
    'llms.txt': [files['llms.txt'], saidIn(quoted)],
    'sitemap.xml': [plain(files['sitemap.xml']), saidIn(quoted)],
  };
  for (const [name, [text, said]] of Object.entries(words)) {
    for (const leak of findLeaks(text, said)) problems.push(`${name} shows "${leak.word}", which no text of the site holds: a field that is not text was printed (near "${leak.around}")`);
  }
  if (problems.length) throw new BuildError(problems);

  // Write.
  const pub = path.join(out, 'public');
  fs.rmSync(out, { recursive: true, force: true });
  const write = (rel, data, base = pub) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
  write(MARKER, 'Written by a build of the ai-website core, which empties this folder each time it builds.\n', out);
  for (const p of pages) write(p.file, p.html);
  for (const [url, buf] of assets.out) write(url.slice(1), buf);
  for (const [name, data] of Object.entries(files)) if (data) write(name, data);

  // The one part that is not static, in the Workers-with-static-assets layout. Written, never deployed.
  write('worker/index.js', read('foundation/forms/worker.js'), out);
  write('worker/lead-handler.js', read('foundation/forms/lead-handler.js'), out);
  write('wrangler.example.jsonc', `// A sketch of the deploy settings for Cloudflare Workers with static assets.\n// Not used by anything in this repository, and never tried against Cloudflare.\n${JSON.stringify({
    name: `site-${brief.brief_id}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60),
    main: 'worker/index.js',
    compatibility_date: '2026-11-01',
    assets: { directory: './public', binding: 'ASSETS', html_handling: 'force-trailing-slash', not_found_handling: '404-page', run_worker_first: leadPath ? [leadPath] : [] },
    // The cookie that recognises a returning visitor is off unless the site's settings ask for
    // it, and is not asked for where the form goes to another host, which never sets it.
    // The same for reading campaign tags from the address of the page a plain form was sent from:
    // off unless the site's settings say that it serves only places with no consent rule.
    // The site's way with campaign tags is always named: where it is "none", the function
    // drops any that a post carries (foundation/forms/lead-handler.js).
    vars: { LEAD_PATH: leadPath || '', THANKS_PATH: site.forms.thanks, CAMPAIGN_TAGS: site.campaignTags, ...(site.forms.visitorCookie && !formAway ? { VISITOR_COOKIE: 'on' } : {}), ...(site.campaignTags === 'unasked' && !formAway ? { CAMPAIGN_FROM_ADDRESS: 'on' } : {}) },
  }, null, 2)}\n`, out);

  // What the schema data lacks that only the company can give, and what each costs on the score.
  const schemaFacts = schemaFactsOf(site, pages);
  const manifest = {
    core: { name: core.name, version: core.version, digest: coreDigest },
    brief: { id: brief.brief_id, status: brief.status, schema_version: brief.schema_version },
    draft, ...(draft ? { draft_notice: draftNotice, draft_mark: draftMark } : {}),
    campaign_tags: site.campaignTags,
    // The form's options, as the site's settings give them: the one statement of them that the
    // go-live module reads (publisher/src/form-options.js), from the same values as the sketch of
    // the deploy settings above. path is the form's address on the site's own host, or null where the
    // form goes to another host; the cookie is asked for only where the form stays on this host.
    form: { path: leadPath || null, thanks: site.forms.thanks, visitor_cookie: Boolean(site.forms.visitorCookie && !formAway), campaign_tags: site.campaignTags },
    // The site's offers, as its settings name them: the one list that the go-live module adds to
    // the lead store with the site, and holds the store's list to before a version goes live.
    lead_offers: site.leadOffers.map((o) => ({ key: o.key, kind: o.kind, title: o.title, ...(o.download ? { download: o.download } : {}) })),
    // The next step each kind of page offers (its list, in order), the thank-you page each
    // offer's form leads to, and what each page offers (foundation/next-steps.js). The same for
    // every visitor: nothing about a visitor is kept for it.
    next_steps: {
      lists: Object.fromEntries(NEXT_KINDS.map((k) => [k, next.listFor(k)])),
      // Which service an article on each topic leads to: as the settings name it, or matched by the words of its address (matched).
      services: next.services,
      ...(next.matched.length ? { services_matched: next.matched } : {}),
      thanks: Object.fromEntries(site.thanksFor),
      // Each page's steps, in the order shown; "asks" is what a step's form asks for (download, newsletter, enquiry).
      pages: Object.fromEntries(pages.filter((p) => p.next?.length).map((p) => [p.path, p.next.map((x) => ({ step: x.step, href: x.href, ...(x.kind ? { asks: x.kind } : {}) }))])),
      // The kind of page each step list belongs to (foundation/next-steps.js).
      kinds: Object.fromEntries(pages.filter((p) => p.next?.length).map((p) => [p.path, mappingKind(p)])),
    },
    marks: Object.fromEntries([...marks].map(([at, mark]) => [mark, at])),
    theme: { direction: theme.direction, ...(theme.arrangement ? { arrangement: theme.arrangement } : {}), templates: theme.templates, structure: { ...theme.structure, vars: undefined, first_screen: homePage.firstScreen }, section_order: theme.sectionOrder, settings: theme.settings, contrasts: theme.contrasts },
    schema_builders: registry.names(),
    home_sections: homePage.sections,
    // The places for proof the core added to the home page, where the section order gave none (blocks/pages/home.js).
    ...(homePage.proofPlaced?.length ? { home_proof_placed: homePage.proofPlaced } : {}),
    pages: pages.map((p) => ({
      path: p.path, file: p.file, kind: p.kind, title: p.title, modified: p.modified, indexed: !p.noindex, ...(draft ? { listed: listed.includes(p) } : {}), forms: p.forms || 0, sha: hash(p.html, 12),
      ...(p.kind === 'article' ? { social_image: p.image ? 'own' : 'shared' } : {}),
      ...(p.says.length ? { says: p.says } : {}),
    })),
    rules, proof_withheld: withheld,
    // The facts for the schema data that only the company can give, missing from this build: the
    // review asks the client for each, with its cost in points of the schema score's 100.
    schema_facts: schemaFacts,
    // What this build looked for in everything it wrote, and where a draft carries it marked.
    unconfirmed: {
      watched: watchList(waiting.facts),
      // not_marked is a person's to read; a date where a program reads it takes no mark, and is listed apart.
      ...(draft ? { marked: tally(gate.marked), not_marked: tally(gate.unmarked.filter((f) => !f.machine)), dates_not_marked: tally(gate.unmarked.filter((f) => f.machine)) } : {}),
    },
    warnings,
  };
  write('build.json', `${JSON.stringify(manifest, null, 2)}\n`, out);
  if (!quiet) {
    console.log(`Built ${pages.length} pages for ${site.name} with core ${core.version}${theme.direction ? `, direction "${theme.direction.id}"${theme.direction.version ? ` as version "${theme.direction.version}"` : ''}` : ''} -> ${path.relative(process.cwd(), out) || out}`);
    for (const w of warnings) console.log(`  note: ${w}`);
  }
  return { out, pub, site, theme, pages, articles, manifest, rules, warnings, draft, draftNotice, waiting: waiting.facts, schemaFacts };
}
