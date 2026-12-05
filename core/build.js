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
import { buildHead } from './foundation/head.js';
import { shell } from './foundation/shell.js';
import { checkPage } from './foundation/invariants.js';
import { defaultRegistry } from './foundation/jsonld/nodes/index.js';
import { rss } from './foundation/outputs/rss.js';
import { jsonFeed } from './foundation/outputs/jsonfeed.js';
import { sitemap } from './foundation/outputs/sitemap.js';
import { robots } from './foundation/outputs/robots.js';
import { llmsTxt } from './foundation/outputs/llms.js';
import { headersFile, redirectsFile } from './foundation/outputs/headers.js';
import { gateScript } from './foundation/consent/gate.js';
import { campaignMode, pageScript, formScript } from './foundation/forms/campaign.js';
import { greets, greetingCss, returningScript } from './foundation/forms/returning.js';
import { tells, waitsForYes } from './foundation/forms/lead-form.js';
import { evaluateRules, avoidedWords } from './foundation/rules.js';
import { saidIn, findLeaks, strings, proseOf, markdownLeft } from './foundation/leaks.js';
import { S } from './foundation/strings.js';
import { pagePath, fileFor } from './foundation/urls.js';
import { BuildError, esc, raw, hash, sha256b64, isoFull, longDate, wordCount, readingMinutes, toDate, xmlSafe } from './foundation/util.js';
import { resolveTheme, themeCss, directionsDistinct } from './theme/resolve.js';
import { header, footer } from './blocks/frame.js';
import { home } from './blocks/pages/home.js';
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
function claimOutput(outDir, siteDir) {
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

// A number in a sentence, as a reader would say it: "2,400", "35", "1990", "7.5".
const numbersIn = (t) => (String(t).match(/\d[\d.,]*\d|\d/g) || []).filter((n) => n.replace(/\D/g, '').length >= 2);

function siteModel({ brief, settings: s }, assets, pages, notes) {
  const c = brief.company;
  const org = s.organization;
  const legalName = org.legal_name ?? (plainName(c.legal_name) ? c.legal_name : undefined);
  if (!org.legal_name && c.legal_name && !legalName) notes.push('the brief\'s legal name reads as a remark, not a name, so it is shown nowhere: the footer and the schema data use the company\'s name. Put the confirmed legal name in site.json (organization.legal_name)');
  const since = org.founding_date ?? (plainDate(c.since) ? c.since : undefined);
  if (!org.founding_date && c.since && !since) notes.push('the brief\'s "since" line is a sentence, not a year, so no founding date is written into the schema data. Put the confirmed year in site.json (organization.founding_date)');
  const origin = s.origin;
  const file = (rel) => { const f = assets.file(rel); return { ...f, abs: origin + f.url }; };
  const image = (rel) => { const f = file(rel); return { url: f.abs, width: f.width, height: f.height }; };
  const articlesPath = pagePath(s.articles.path);
  const aboutPath = pages.find((p) => p.template === 'about')?.path;
  const contactPath = pages.find((p) => p.template === 'contact')?.path;
  const primaryHref = s.actions?.primary || contactPath || '/';
  const u = (p) => origin + p;
  const site = {
    origin,
    name: s.site_name || c.name,
    legalName,
    oneLiner: c.one_liner,
    description: c.description,
    since,
    language: s.language,
    notice: s.notice,
    logoFile: org.logo,
    logo: org.logo && image(org.logo),
    email: s.organization.email,
    telephone: s.organization.telephone,
    address: s.organization.address,
    areaServed: s.organization.area_served,
    sameAs: s.organization.same_as,
    people: (s.people || []).map((p) => ({ id: p.id, name: p.name, jobTitle: p.job_title, bio: p.bio, sameAs: p.same_as, imageFile: p.image, image: p.image && image(p.image) })),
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
      about: aboutPath && u(aboutPath), aboutPath,
      contact: primaryHref.startsWith('/') ? u(primaryHref) : undefined,
    },
  };
  const g = brief.goals;
  const actions = {
    primary: { label: g.primary_action.label, href: primaryHref, action: 'primary' },
    secondary: (g.secondary_actions || []).map((a, i) => ({ label: a.label, href: s.actions?.secondary?.[i], action: 'secondary' })).filter((a) => a.href),
  };
  return { site, actions };
}

export async function buildSite({ siteDir, outDir, direction, draft: asked = false, registry = defaultRegistry(), quiet = false } = {}) {
  const input = loadSite(siteDir, { allowDraft: asked });
  const { brief, settings } = input;
  // One setting marks a build as a draft: the --draft switch, or "draft": true in site.json.
  const draft = asked === true || settings.draft === true;
  const warnings = [...input.notes];
  const out = claimOutput(outDir, input.dir); // before any work: a folder that may not be emptied is said at once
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
  const { site, actions } = siteModel(input, assets, input.pages, warnings);
  if (theme.scheme === 'dark' && input.settings.organization.logo_on_dark) site.logoFile = input.settings.organization.logo_on_dark;
  const origin = site.origin;

  // Proof is shown only if the brief says it may be. "Confirm first" appears in a draft build, marked.
  const proof = brief.proof.filter((p) => p.may_show === 'yes' || (draft && p.may_show === 'confirm_first'));
  const withheld = brief.proof.filter((p) => !proof.includes(p)).map((p) => ({ id: p.id, may_show: p.may_show }));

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
  for (const src of input.pages) {
    const p = make(src.template, src.path, src);
    if (src.template === 'case_study') {
      // A case study that stands on a line of the brief's proof is shown only when that line may be.
      const item = src.proof == null ? null : brief.proof.find((x) => x.id === src.proof);
      if (src.proof != null && !item) { pageProblems.push(`${src.source}: the brief has no proof item "${src.proof}"`); continue; }
      if (item && !proof.includes(item)) {
        warnings.push(`${src.source} is left out of this build: it stands on the brief's proof line ${item.id}, which ${item.may_show === 'no' ? 'may not be shown' : 'waits to be confirmed (a draft build shows it, marked)'}. A link to ${src.path} would lead nowhere`);
        continue;
      }
      const first = (src.results || []).find((r) => r.proof == null || proof.some((x) => x.id === r.proof));
      p.caseStudy = { item, headline: first ? `${first.value} ${first.label}` : null };
    }
    if (src.template === 'case_studies') p.items = [];
    p.noindex = src.template === 'thanks' || src.noindex === true;
    p.bodyHtml = placed(src.source, () => renderMarkdown(src.body, { img: p.img }).html);
    if (src.template === 'service') {
      const offer = brief.offers.find((o) => o.id === src.offer);
      p.service = { name: offer?.name || src.title, type: src.service_type, description: offer?.one_liner };
    }
    pages.push(p);
    byPath.set(p.path, p);
  }
  for (const p of pages.slice(1)) {
    const parts = p.path.split('/').filter(Boolean);
    const trail = parts.slice(0, -1).map((_, i) => byPath.get(`/${parts.slice(0, i + 1).join('/')}/`)).filter(Boolean);
    p.breadcrumbs = [homeCrumb, ...trail.map((t) => crumb(t.source.nav_title || t.title, t.path)), crumb(p.source.nav_title || p.title, p.path)];
  }
  if (pageProblems.length) throw new BuildError(pageProblems);
  const caseStudies = pages.filter((p) => p.kind === 'case_study');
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
    const author = src.author && src.author !== 'team' ? person(src.author) : null;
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
    const p = make('listing', listPath(n), { title: n === 1 ? A.title : `${A.title}, ${S.page} ${n}`, description: A.description, updated: listFloor });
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
    const p = make('topic', t.path, { title: t.name, description: t.description, updated: listFloor });
    const items = articles.filter((a) => a.article.topics.includes(t));
    Object.assign(p, { items, pageNumber: 1, pageCount: 1, breadcrumbs: [homeCrumb, listCrumb, crumb(t.name, t.path)] });
    p.modified = newest(items, p.modified);
    pages.push(p);
  }
  if (theme.sectionOrder.includes('insights')) homePage.modified = newest(articles, homePage.modified);
  const notFound = make('notfound', '/404/', { title: S.notFoundTitle, description: `${S.notFoundTitle}. ${S.notFoundText}`, updated: input.home.updated }, { noindex: true, file: '404.html' });
  pages.push(notFound);

  // Styles and scripts. Small sites carry their styles in the page; large ones share one cached file.
  const css = minify(read('foundation/styles/foundation.css') + read('blocks/styles/blocks.css') + (greets(site) ? greetingCss : ''));
  const tokens = themeCss(theme);
  const wanted = settings.styles?.delivery || 'auto';
  const asFile = wanted === 'file' || (wanted === 'auto' && pages.length > 40);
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

  // Render.
  const problems = [];
  for (const page of pages) {
    if (draft) page.noindex = true; // a draft is shown to the client, never to a search engine
    const ctx = { site, brief, theme, page, img: page.img, actions, proof, articles, servicePages, caseStudies, caseStudiesIndex, draft, shown: new Set() };
    placed(page.source?.source || page.path, () => {
      const main = TEMPLATES[page.kind](ctx);
      const minimal = page.source.chrome === 'minimal' ? true : undefined;
      const head = buildHead(page, site, {
        css: inlineCss, cssHref, graph: registry.graph(page, site), coreVersion: core.version, data: consentData,
        scripts: [consentScript, page.forms ? formsScript : campaignScript, page.forms ? returningFile : null].filter(Boolean),
      });
      page.html = shell({
        lang: site.language, head, main: markLinks(main, marks), draft: draftNotice,
        header: markLinks(header(ctx, minimal ? { minimal } : undefined), marks), footer: markLinks(footer(ctx), marks),
        bodyClass: `page--${page.kind} scheme-${theme.scheme} density-${theme.density} motion-${theme.motion}`,
      });
    });
    problems.push(...checkPage(page, page.html, site));
    const typed = markdownLeft(proseOf(page.html));
    if (typed) warnings.push(`${page.path} shows Markdown as it was typed (${typed.slice(0, 60)}): that field takes plain text`);
    if (page.unsourced.length) warnings.push(`${page.path} shows ${page.unsourced.length === 1 ? 'a figure' : `${page.unsourced.length} figures`} with no source (${page.unsourced.slice(0, 3).map((x) => `"${String(x).slice(0, 50)}"`).join(', ')}): name a line of the brief's proof (proof: p1) or give a source (source: label and href)`);
    if (page.held.size) warnings.push(`${page.path} leaves out what stands on the brief's proof ${[...page.held].join(', ')}: ${draft ? 'the brief says it may not be shown' : 'it may not be shown, or waits to be confirmed (a draft build shows what waits, marked)'}`);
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
  if (site.campaignTags === 'unasked') warnings.push(`this site's settings say that it serves only places with no consent rule (serves.only_places_without_consent_rule), so a visitor's campaign tags are kept in the browser tab and sent with a form without asking. A visitor's no still holds: for one ${site.tags.length ? 'who declined in the consent gate, or ' : ''}whose browser sends Global Privacy Control, none is kept or sent, and what was kept is taken away. Whether that fits the places the site serves, and what its privacy page says of it, is its owner's to settle${formAway ? '. Its form is sent to another host (forms.action), so with scripts off no tag arrives: only the site\'s own host is told the address of the page a form was sent from' : '. Published with the go-live module, the site gets no tag with scripts off yet: that module sends no plain settings to a site\'s script'}`);
  if (site.forms.visitorCookie && formAway) warnings.push('this site asks for the cookie that recognises a returning visitor (forms.visitor_cookie), but its form is sent to another host (forms.action), where that cookie is never set: the setting does nothing here');
  else if (site.forms.visitorCookie) warnings.push(`this site asks for the cookie that recognises a returning visitor (forms.visitor_cookie): ${waitsForYes(site) ? 'it is set, and a returning visitor greeted, only for a visitor who accepted in the consent gate; one who has made no choice gets neither' : `it is set without asking, and a visitor's no still holds: one ${site.tags.length ? 'who declined in the consent gate, or ' : ''}whose browser sends Global Privacy Control gets none`}. Whether that fits the places the site serves, and what its privacy page says of the cookie, is its owner's to settle. Published with the go-live module the site does not get the cookie yet: that module sends no plain settings to a site's script`);
  if (homePage.emptySections.length) warnings.push(`Home sections with nothing to show were left out: ${homePage.emptySections.join(', ')}`);
  if (problems.length) throw new BuildError(problems);

  // The files beside the pages. They are read for program-words too: a feed reader shows them as a page does.
  const indexable = pages.filter((p) => !p.noindex);
  // A key message can carry a figure the company has not confirmed ("2,400 visits in 35
  // towns"). The file for AI assistants is quoted as fact, so in a draft such a line is
  // marked, and in a build to publish it is left out until the brief's proof says yes.
  const sure = new Set(brief.proof.filter((x) => x.may_show === 'yes').flatMap((x) => numbersIn(x.text)));
  const unsure = new Set(brief.proof.filter((x) => x.may_show !== 'yes').flatMap((x) => numbersIn(x.text)).filter((n) => !sure.has(n)));
  const waits = (m) => numbersIn(m).some((n) => unsure.has(n));
  const messages = (brief.content.key_messages || []).filter((m) => draft || !waits(m)).map((m) => (waits(m) ? `${m} (${S.toConfirm})` : m));
  const dropped = (brief.content.key_messages || []).filter((m) => !draft && waits(m));
  if (dropped.length) warnings.push(`llms.txt leaves out ${dropped.length === 1 ? 'a key message' : `${dropped.length} key messages`} of the brief that hold${dropped.length === 1 ? 's' : ''} a figure the brief's proof has not confirmed (${dropped.map((m) => `"${m.slice(0, 50)}"`).join(', ')})`);
  // In a draft every page is marked noindex, so the list of pages is taken from all of them.
  const listed = draft ? pages.filter((p) => p.kind !== 'notfound' && p.kind !== 'thanks' && p.source?.noindex !== true) : indexable;
  const files = {
    'feed.xml': xmlSafe(rss(site, articles)),
    'feed.json': jsonFeed(site, articles),
    'sitemap.xml': xmlSafe(sitemap(indexable)),
    'robots.txt': robots(site, site.forms.action, { draft }),
    'llms.txt': llmsTxt(site, listed, messages, { draft: draftNotice }),
    '_headers': headersFile(site, { formAction: site.forms.action, tags: site.tags, styleHashes: [sha256b64(inlineCss)], hstsSubdomains: settings.security?.hsts_include_subdomains === true }),
    '_redirects': redirectsFile(settings.redirects),
  };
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

  const manifest = {
    core: { name: core.name, version: core.version, digest: coreDigest },
    brief: { id: brief.brief_id, status: brief.status, schema_version: brief.schema_version },
    draft, ...(draft ? { draft_notice: draftNotice } : {}),
    campaign_tags: site.campaignTags,
    marks: Object.fromEntries([...marks].map(([at, mark]) => [mark, at])),
    theme: { direction: theme.direction, templates: theme.templates, section_order: theme.sectionOrder, settings: theme.settings, contrasts: theme.contrasts },
    schema_builders: registry.names(),
    home_sections: homePage.sections,
    pages: pages.map((p) => ({
      path: p.path, file: p.file, kind: p.kind, title: p.title, modified: p.modified, indexed: !p.noindex, ...(draft ? { listed: listed.includes(p) } : {}), forms: p.forms || 0, sha: hash(p.html, 12),
      ...(p.kind === 'article' ? { social_image: p.image ? 'own' : 'shared' } : {}),
      ...(p.says.length ? { says: p.says } : {}),
    })),
    rules, proof_withheld: withheld, warnings,
  };
  write('build.json', `${JSON.stringify(manifest, null, 2)}\n`, out);
  if (!quiet) {
    console.log(`Built ${pages.length} pages for ${site.name} with core ${core.version}${theme.direction ? `, direction "${theme.direction.id}"` : ''} -> ${path.relative(process.cwd(), out) || out}`);
    for (const w of warnings) console.log(`  note: ${w}`);
  }
  return { out, pub, site, theme, pages, articles, manifest, rules, warnings, draft, draftNotice };
}
