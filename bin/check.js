#!/usr/bin/env node
// One command: build a site, serve it on this machine, open every page in
// Chromium and score it against the targets. Prints tables; exits 1 on a miss.
//
//   node bin/check.js <site folder> [--reference <url>] [--direction <id>] [--out <folder>] [--draft] [--lighthouse]
//
// Without --reference the check asks no host but this machine. --reference is the
// one option that reaches outside: it loads one live page, once, and scores it with
// the same scorer for a side-by-side table. No script in package.json passes it, so
// a test run never touches a live site. If the network refuses it, the check says
// so and goes on.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { buildSite, BuildError } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scorePage, pageMisses, textLeaks, TARGETS, SECRET_MARKS } from '../check/score.js';
import { runLighthouse } from '../check/lighthouse.js';
import { countVerdict } from '../core/foundation/rules.js';
import { HEAD_PARTS, headMissing } from '../core/foundation/head-rules.js';
import { findLeaks } from '../core/foundation/leaks.js';
import { TRAP_FIELD, VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import { FORGOTTEN_KEY, KNOWN_KEY, greets } from '../core/foundation/forms/returning.js';
import { S } from '../core/foundation/strings.js';
import { readAgain, sayFinds } from '../core/foundation/unconfirmed.js';

const require = createRequire(import.meta.url);
const USAGE = 'Usage: node bin/check.js <site folder> [--direction <id>] [--out <folder>] [--draft] [--lighthouse] [--reference <url of a live page to load once and score beside it>]';
let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: { reference: { type: 'string' }, direction: { type: 'string' }, out: { type: 'string' }, draft: { type: 'boolean', default: false }, lighthouse: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false } },
  }));
} catch (e) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
if (values.help) { console.log(`${USAGE}\n\nBuilds the site, serves it on this machine, opens every page in a browser and scores it. --draft checks a draft build: a visible draft mark on every page, and search engines kept out.`); process.exit(0); }
const siteDir = positionals[0];
if (!siteDir) { console.error(USAGE); process.exit(2); }
if (values.reference !== undefined && !/^https:\/\/[^\s/]+(\/\S*)?$/.test(values.reference)) { console.error('--reference takes one full https address.'); process.exit(2); }
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.error('The check needs Playwright with its Chromium. It is not installed here.'); process.exit(2); }

const kb = (n) => (n == null ? '?' : (n / 1024).toFixed(1));
function table(head, rows) {
  const w = head.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (r) => `| ${r.map((c, i) => String(c ?? '').padEnd(w[i])).join(' | ')} |`;
  return [line(head), `|${w.map((n) => '-'.repeat(n + 2)).join('|')}|`, ...rows.map(line)].join('\n');
}
const report = [];
const say = (s = '') => { console.log(s); report.push(s); };

// 1. Build.
let build;
const outDir = values.out || path.join('dist', path.basename(path.resolve(siteDir)));
try { build = await buildSite({ siteDir, outDir, direction: values.direction, draft: values.draft, quiet: true }); } catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message); process.exit(1);
}
const { site, manifest } = build;
const draft = manifest.draft === true;
say(`# Check: ${site.name}${draft ? ' (a draft build)' : ''}`);
say();
say(`Built ${manifest.pages.length} pages with core ${manifest.core.version} (${manifest.core.digest})${manifest.theme.direction ? `, direction "${manifest.theme.direction.id}" (${manifest.theme.direction.name})` : ''}. Served from this machine; scored in headless Chromium at 1366 pixels wide, and at 390 for the phone check.`);

// 2. Serve.
const server = await startServer({ dir: outDir });
const local = (u) => u.replace(site.origin, server.url);
const browser = await chromium.launch();
// Every browser context of this check is fenced: a request to any host but the check's own
// server is never sent (a data: address is no host). A page's own route, where it has one,
// counts or lists it first.
const fenced = async (options) => {
  const ctx = await browser.newContext(options);
  await ctx.route((u) => u.protocol !== 'data:' && u.origin !== server.url, (r) => r.abort());
  return ctx;
};
// A full form address is a real host's, not this machine's (see section 6). Where it is on the
// site's own host, a page with the form may ask it as it loads (the greeting of a returning
// visitor): that request is held back, and is named as not tried, not as an outside host.
const formUrl = site.forms.action.startsWith('/') ? null : new URL(site.forms.action);
const formAway = Boolean(formUrl) && formUrl.origin !== site.origin;
const formHere = formUrl && !formAway ? (u) => u.origin === formUrl.origin && u.pathname === formUrl.pathname : null;
const misses = [];
const miss = (where, what) => misses.push(`${where}: ${what}`);
const results = [];
const ok = (name, pass, detail = '') => { results.push([name, pass ? 'pass' : 'MISS', detail]); if (!pass) miss(name, detail); };

try {
  // 3. Every page, at desktop width. The time zone is European, so the consent gate holds every tag back.
  const desktop = await fenced({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
  const scores = [];
  for (const p of manifest.pages) {
    const url = p.kind === 'notfound' ? `${server.url}/no-such-page/` : server.url + p.path;
    const s = await scorePage(desktop, url, { holdBack: formHere });
    s.page = p;
    // The head is tested on every page, against what this page should point at.
    const head = {
      url: p.kind === 'notfound' ? null : site.origin + p.path, origin: site.origin, rss: site.urls.rss, jsonFeed: site.urls.jsonFeed,
      licence: site.urls.licence, siteName: site.name, article: p.kind === 'article', ownFiles: true,
    };
    s.misses = pageMisses(s, { expectCanonical: head.url, head, says: p.says });
    if (p.kind === 'notfound') s.misses = s.misses.filter((m) => !/^console: Failed to load resource: the server responded with a status of 404/.test(m));
    if (p.kind === 'notfound') { if (s.status !== 404) s.misses.push(`an unknown address answers ${s.status}`); if (s.robots !== 'noindex') s.misses.push('the not-found page may be indexed'); } else if (s.status !== 200) s.misses.push(`status ${s.status}`);
    if (!p.indexed && s.robots !== 'noindex') s.misses.push('should be marked noindex');
    if (p.indexed && /\b(noindex|none)\b/i.test(s.robots || '')) s.misses.push('asks search engines to leave it out (robots noindex), though the build lists it as a page to be found');
    if (s.thirdPartyHosts.length) s.misses.push(`asked for an outside host before any consent: ${s.thirdPartyHosts.join(', ')}`);
    scores.push(s);
  }
  await desktop.close();

  // Phone width: nothing may scroll sideways.
  const phone = await fenced({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', isMobile: true, hasTouch: true });
  const ph = await phone.newPage();
  // The brief's rules that need a browser are counted on the same visit: on how many pages, and on the home page or not.
  const elementRules = manifest.rules.filter((r) => r.result === 'browser');
  const seen = new Map(elementRules.map((r) => [r, { on: 0, home: false, bad: null }]));
  let draftMarks = 0;
  for (const s of scores) {
    await ph.goto(s.url.replace(/^https?:\/\/[^/]+/, server.url), { waitUntil: 'load' });
    if (await ph.locator('[data-draft]:visible').count()) draftMarks += 1;
    if (s.page.kind !== 'notfound') for (const [r, c] of seen) {
      const n = await ph.locator(r.target).count().catch((e) => { c.bad = String(e.message).split('\n')[0]; return 0; });
      if (n) { c.on += 1; if (s.page.kind === 'home') c.home = true; }
    }
    const fit = await ph.evaluate(() => {
      const wide = document.documentElement.clientWidth;
      // Anything a visitor is meant to see or press that ends beyond the right edge is cut off, even if the page does not scroll.
      const cut = [...document.querySelectorAll('header a, header summary, header img, main h1, main h2, main a.btn, main button, main img, main input, main textarea, main table, main pre, footer a')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= 0 && r.right > wide + 1 && getComputedStyle(el).visibility !== 'hidden'; })
        .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('alt') || '').trim().slice(0, 30)}"`);
      return { over: document.documentElement.scrollWidth - wide, cut };
    });
    if (fit.over > 0) s.misses.push(`scrolls sideways by ${fit.over} px at 390 wide`);
    if (fit.cut.length) s.misses.push(`cut off at the right edge at 390 wide: ${fit.cut.slice(0, 3).join(', ')}`);
  }

  for (const [r, c] of seen) {
    const total = scores.length - 1;
    // A test the browser cannot read tests nothing: a person takes the rule.
    if (c.bad) { r.result = 'person'; r.detail = `the browser could not read the rule's test "${r.target}" (${c.bad.slice(0, 80)}), so a person checks this rule`; continue; }
    // "On every page" in the client's words means every page; one page is not enough.
    const v = countVerdict(r, c.on, total, c.home);
    r.result = v.result;
    r.detail = `"${r.target}" is on ${c.on} of ${total} pages; ${v.need}${r.by_construction ? `. ${r.by_construction.join(', ')}: no building block writes this mark, so its absence holds by construction` : ''}`;
  }
  await phone.close();

  say();
  say('## Every page');
  say();
  say(table(['Page', 'HTML sent KB', 'HTML raw KB', 'Requests', 'All bytes KB', 'Blocking scripts', 'Largest paint ms', 'Shift', 'Schema nodes', 'Result'],
    scores.map((s) => [s.page.kind === 'notfound' ? '(unknown address)' : s.page.path, kb(s.htmlCompressed), kb(s.htmlRaw), s.firstPartyRequests, kb(s.firstPartyBytes), s.syncScripts.length + s.blockingScripts, `${s.lcp} (${s.lcpTag || '?'})`, s.cls, s.schemaNodes, s.misses.length ? 'MISS' : 'pass'])));
  for (const s of scores) for (const m of s.misses) miss(s.page.path, m);

  // 4. Links: every address a page points at, on this site, must answer 200 at exactly that address.
  const targets = new Map();
  for (const s of scores) {
    const base = site.origin + (s.page.kind === 'notfound' ? '/' : s.page.path);
    for (const href of [...s.links, ...s.resources]) {
      if (!href || /^(mailto:|tel:|data:)/.test(href)) continue;
      let u; try { u = new URL(href, base); } catch { miss(s.page.path, `unreadable link ${href}`); continue; }
      if (u.origin !== site.origin) continue;
      const key = u.pathname + u.search + u.hash;
      if (!targets.has(key)) targets.set(key, { u, from: s.page.path });
    }
  }
  const bodies = new Map();
  const get = async (p) => {
    if (!bodies.has(p)) { const r = await fetch(server.url + p, { redirect: 'manual' }); bodies.set(p, { status: r.status, text: /text|json|xml/.test(r.headers.get('content-type') || '') ? await r.text() : '' }); await r.body?.cancel().catch(() => {}); }
    return bodies.get(p);
  };
  const broken = [];
  for (const [key, { u, from }] of targets) {
    const r = await get(u.pathname + u.search);
    if (r.status !== 200) broken.push(`${key} (answers ${r.status}; linked from ${from})`);
    else if (u.hash.length > 1 && !new RegExp(`\\sid="${u.hash.slice(1).replace(/[^\w-]/g, '')}"`).test(r.text)) broken.push(`${key} (no such anchor; linked from ${from})`);
  }
  const linkCounts = scores.map((s) => s.links.length);

  // 5. Feeds, sitemap, crawler files. XML is parsed by the browser's own parser.
  const xmlPage = await (await fenced()).newPage();
  const parseXml = (text) => xmlPage.evaluate((t) => {
    const d = new DOMParser().parseFromString(t, 'application/xml');
    const err = d.querySelector('parsererror');
    if (err) return { error: err.textContent.slice(0, 200) };
    const all = (name) => [...d.getElementsByTagName(name)];
    const txt = (el, name) => el.getElementsByTagName(name)[0]?.textContent ?? '';
    return {
      root: d.documentElement.nodeName,
      urls: all('url').map((u) => ({ loc: txt(u, 'loc'), lastmod: txt(u, 'lastmod') })),
      channel: all('channel').map((c) => ({ title: txt(c, 'title'), link: txt(c, 'link'), description: txt(c, 'description'), self: [...c.children].filter((x) => x.nodeName === 'atom:link' && x.getAttribute('rel') === 'self').map((x) => x.getAttribute('href'))[0] }))[0],
      items: all('item').map((i) => ({ title: txt(i, 'title'), link: txt(i, 'link'), guid: txt(i, 'guid'), pubDate: txt(i, 'pubDate'), content: txt(i, 'content:encoded').length })),
    };
  }, text);

  const sm = await parseXml((await get('/sitemap.xml')).text);
  const smUrls = sm.urls || [];
  const indexed = manifest.pages.filter((p) => p.indexed).map((p) => site.origin + p.path);
  ok('Sitemap is well-formed XML', !sm.error && sm.root === 'urlset', sm.error || `${smUrls.length} addresses`);
  ok('Sitemap lists every indexed page, and only those', smUrls.length === indexed.length && indexed.every((u) => smUrls.some((x) => x.loc === u)), `${smUrls.length} listed, ${indexed.length} indexed pages built`);
  ok('Every sitemap entry has a modified date', smUrls.every((u) => /^\d{4}-\d{2}-\d{2}$/.test(u.lastmod)), `${smUrls.filter((u) => u.lastmod).length} of ${smUrls.length}`);
  let smBad = 0;
  for (const u of smUrls) if ((await get(new URL(u.loc).pathname)).status !== 200) smBad += 1;
  ok('Every sitemap address answers 200', smBad === 0, `${smUrls.length - smBad} of ${smUrls.length}`);

  const feed = await parseXml((await get('/feed.xml')).text);
  const items = feed.items || [];
  const articleUrls = manifest.pages.filter((p) => p.kind === 'article').map((p) => site.origin + p.path);
  ok('RSS feed is well-formed XML', !feed.error && feed.root === 'rss', feed.error || `${items.length} items`);
  ok('RSS channel has title, link, description and a self link', Boolean(feed.channel?.title && feed.channel?.link && feed.channel?.description && feed.channel?.self === site.urls.rss));
  const wantItems = Math.min(articleUrls.length, site.articles.feedItems);
  ok('The RSS feed lists every article, up to its limit', items.length === wantItems && new Set(items.map((i) => i.link)).size === items.length, `${items.length} of ${wantItems}`);
  ok('Every RSS item has title, link, permalink, date and full text', (items.length > 0 || articleUrls.length === 0) && items.every((i) => i.title && i.guid === i.link && articleUrls.includes(i.link) && !Number.isNaN(Date.parse(i.pubDate)) && i.content > 200), items.length ? `${items.length} items; shortest text ${Math.min(...items.map((i) => i.content))} characters` : 'the site has no articles yet');
  const stamps = items.map((i) => Date.parse(i.pubDate));
  ok('The RSS feed lists the newest article first', stamps.every((t, i) => i === 0 || t <= stamps[i - 1]), items.length ? `${items.length} items, newest ${items[0].pubDate}` : 'the site has no articles yet');
  let jf = null;
  try { jf = JSON.parse((await get('/feed.json')).text); } catch { /* reported below */ }
  ok('JSON feed parses and is version 1.1', jf?.version === 'https://jsonfeed.org/version/1.1' && jf.feed_url === site.urls.jsonFeed, jf ? `${jf.items.length} items` : 'not valid JSON');
  ok('Every JSON feed item has id, address, title, dates and full text', Boolean(jf) && jf.items.length === items.length && jf.items.every((i) => i.id && articleUrls.includes(i.url) && i.title && i.content_html?.length > 200 && !Number.isNaN(Date.parse(i.date_published)) && !Number.isNaN(Date.parse(i.date_modified))));
  ok('Feed text uses full addresses only', Boolean(jf) && jf.items.every((i) => !/(href|src)="\//.test(i.content_html)));
  ok('The JSON feed\'s own addresses are full ones', Boolean(jf) && [jf.home_page_url, jf.feed_url, jf.icon, jf.favicon, ...jf.items.map((i) => i.image)].every((u) => typeof u === 'string' && u.startsWith(`${site.origin}/`)), jf ? `icon ${jf.icon}` : '');
  // Words only a program writes, in what a feed reader or a crawler is given.
  const allSaid = [...new Set(manifest.pages.flatMap((p) => p.says || []))];
  const fileLeaks = textLeaks({
    'feed.xml': (await get('/feed.xml')).text, 'feed.json': (await get('/feed.json')).text,
    'llms.txt': (await get('/llms.txt')).text, 'sitemap.xml': (await get('/sitemap.xml')).text,
  }, allSaid);
  ok('Feeds, sitemap and AI-crawler file hold no word that only a program writes ("[object Object]", "undefined", "null", "NaN")', fileLeaks.length === 0, fileLeaks.slice(0, 3).join('; '));

  // What nobody has confirmed, read again in what the server hands out: the build stops on it,
  // and a file changed after the build would not have been seen by the build.
  const served = {};
  for (const p of manifest.pages) served[p.file] = (await get(p.kind === 'notfound' ? '/no-such-page/' : p.path)).text;
  for (const name of ['feed.xml', 'feed.json', 'llms.txt']) served[name] = (await get(`/${name}`)).text;
  // What a draft could not mark is in the build's notes already, and is a person's to read.
  const known = new Set((manifest.unconfirmed.not_marked || []).map((f) => `${f.file}\n${f.fact}`));
  // A date takes no mark where a program reads it (schema data, the head, a feed). The reading
  // lets it through in a file whose title says "Draft", and hands it back to be said here.
  const report = {};
  const unconfirmed = readAgain(served, build.waiting, report).filter((f) => f.fact.state === 'no' || !known.has(`${f.file}\n${f.fact.id}`));
  const datesSaid = report.dates.length ? `; ${report.dates.length} date${report.dates.length === 1 ? '' : 's'} that wait${report.dates.length === 1 ? 's' : ''} in ${new Set(report.dates.map((f) => f.file)).size} of them, where a program reads a date and no mark can stand` : '';
  ok(draft ? 'Draft: every unconfirmed fact a served page or file states carries its mark' : 'No served page or file states a fact that is not confirmed', unconfirmed.length === 0, unconfirmed.length ? sayFinds(unconfirmed, { limit: 3 }).join('; ') : `${Object.keys(served).length} pages and files read for ${build.waiting.length} waiting fact${build.waiting.length === 1 ? '' : 's'}${datesSaid}`);

  const robotsTxt = (await get('/robots.txt')).text;
  if (draft) {
    // A draft is for the client's eyes: every page says so, and no search engine is let in.
    ok('Draft: every page shows the draft mark', draftMarks === scores.length, `${draftMarks} of ${scores.length} pages`);
    ok('Draft: the robots file shuts every crawler out', /^User-agent: \*\nDisallow: \/$/m.test(robotsTxt));
    ok('Draft: every page asks search engines to leave it out', scores.every((s) => s.robots === 'noindex'), `${scores.filter((s) => s.robots === 'noindex').length} of ${scores.length} pages`);
  } else {
    ok('No page shows a draft mark', draftMarks === 0, `${draftMarks} of ${scores.length} pages`);
    ok('Robots file names the sitemap and shuts no crawler out of the pages', robotsTxt.includes(`Sitemap: ${site.urls.sitemap}`) && !/^Disallow: \/$/m.test(robotsTxt));
  }
  const llms = (await get('/llms.txt')).text;
  const wantLlms = manifest.pages.filter((p) => (draft ? p.listed : p.indexed) && !(p.kind === 'listing' && /\/page\/\d+\/$/.test(p.path)));
  if (draft) ok('Draft: the file for AI assistants says that it is a draft', llms.includes(build.draftNotice), `"${build.draftNotice.slice(0, 50)}"`);
  const missingLlms = wantLlms.filter((p) => !llms.includes(`](${site.origin + p.path}): `));
  ok('AI-crawler file lists every page with a one-line description', llms.startsWith(`# ${site.name}`) && missingLlms.length === 0, `${wantLlms.length - missingLlms.length} of ${wantLlms.length} pages`);

  ok('No broken internal link', broken.length === 0, broken.length ? broken.slice(0, 5).join('; ') : `${targets.size} distinct addresses and anchors checked; ${Math.min(...linkCounts)} to ${Math.max(...linkCounts)} links a page`);
  const slashless = manifest.pages.find((p) => p.kind === 'article') || manifest.pages.find((p) => p.path !== '/' && p.kind !== 'notfound');
  const red = slashless && await get(slashless.path.replace(/\/$/, ''));
  ok('Stand-in server: an address without its trailing slash redirects to the one with it', red?.status === 308, 'answered by this check\'s own server; the real host is not tried');
  const csp = scores[0].headers['content-security-policy'] || '';
  ok('Pages are served with a content-security policy that allows no inline script', csp.includes("script-src 'self'") && !csp.includes('unsafe-inline'), csp ? 'enforced by the browser during this check' : 'no header');
  const cspRules = csp.split(';').map((r) => r.trim().split(/\s+/)[0]).filter(Boolean);
  ok('The security header states each rule once, and no page may be framed', new Set(cspRules).size === cspRules.length && /(^|;)\s*frame-ancestors 'none'\s*(;|$)/.test(csp) && !/[*]/.test(csp), cspRules.length ? `${cspRules.length} rules` : 'no header');
  let ogBad = 0;
  for (const img of new Set(scores.map((s) => s.ogImage))) if (!img || !img.startsWith(site.origin) || (await get(new URL(img).pathname)).status !== 200) ogBad += 1;
  // Counted from what the build recorded for each article, not from how many different pictures there are:
  // the shared picture is one picture too.
  const ownImages = manifest.pages.filter((p) => p.kind === 'article' && p.social_image === 'own').length;
  ok('Every page names a social image, and each one loads', ogBad === 0, `${ownImages} of ${articleUrls.length} articles have one of their own`);
  const shared = manifest.pages.filter((p) => p.kind === 'article' && p.social_image !== 'own').map((p) => p.path);
  ok('Every article has a social image of its own (the image script draws them; the build does not)', shared.length === 0, shared.length ? `missing for ${shared.slice(0, 3).join(', ')}${shared.length > 3 ? ', ...' : ''}; run: node bin/render-assets.js <site folder>` : `${articleUrls.length} of ${articleUrls.length}`);

  // 6. The lead form, through the built Worker file and a stand-in lead store on this machine.
  const formPage = manifest.pages.find((p) => p.kind === 'contact' && p.forms) || manifest.pages.find((p) => p.forms);
  ok('Lead form: at least one page carries it', Boolean(formPage), formPage ? `${manifest.pages.filter((p) => p.forms).length} pages have a form` : 'no page of this site has a lead form');
  // A full form address is a real host's, not this machine's. The browser would send the test
  // form there, so it is not sent: on the site's own host the plain posts below still go to
  // this check's server, at the address's path; on another host nothing of the form is tried.
  // On the site's own host, what the greeting of a returning visitor asks as a page loads was held back above: named here.
  if (formPage && formHere && greets(site)) {
    const held = scores.filter((s) => s.heldBack.length).map((s) => `${s.page.path}: ${[...new Set(s.heldBack)].join(', ')}`);
    ok('Returning visitor: what a page with a form asks of the form\'s address as it loads is not tried, since the address is a full one on the site\'s own host', true, held.length ? `held back on ${held.join('; ')}` : 'no page asked it');
  }
  if (formPage && formUrl) ok(`Lead form: ${formAway ? 'not tried, since it is sent to another host' : 'the send from a browser is not tried, since the form\'s address is a full one'}; this check asks no host but its own server`, true, site.forms.action);
  // What the site does with campaign tags is a setting of the site, read here from its
  // settings file and not from the build, so that a build that got it wrong is named:
  // "unasked" where the settings say that it serves only places with no consent rule,
  // "after_yes" on a site with a consent gate, and "none" otherwise.
  const own = JSON.parse(fs.readFileSync(path.join(siteDir, 'site.json'), 'utf8'));
  const way = own.serves?.only_places_without_consent_rule === true ? 'unasked' : (own.analytics?.tags || []).length ? 'after_yes' : 'none';
  // This row holds only the build's own record. What the pages do is held by the rows below,
  // which need a form sent from a browser: with a full form address they are not tried, and a
  // row says so.
  if (formPage && formUrl) ok('Campaign tags: what the pages keep in a browser, read from it and send with a form is not tried, since the form\'s address is a full one', true, formAway ? 'only the build\'s record is held' : 'the build\'s record and the plain post with scripts off are still held');
  if (formPage) ok(`Campaign tags: the build's record names the way that the site's settings ask for ("${way}")`, manifest.campaign_tags === way, `the build recorded "${manifest.campaign_tags}"`);
  const none = (lead) => Boolean(lead) && Object.keys(lead.campaign || {}).length === 0;
  const hasGate = (own.analytics?.tags || []).length > 0;
  if (formPage && !formAway) {
    // A visitor's browser, watched: every time a page's script reaches for the tab's storage,
    // the browser's lasting storage, the tab's list of addresses or the page that led here, it
    // is written down, with the name it asked for. No tracking tag is let through. The time
    // zone is European, so a consent gate asks.
    const WATCH = (noList) => {
      const seen = [];
      let quiet = false;
      const say = (what) => { if (!quiet) seen.push(what); };
      const watched = (store, name) => new Proxy(store, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (typeof value !== 'function') { say(`${name}.${String(prop)}`); return value; }
          return (...args) => { say(`${name}.${String(prop)}(${args[0] ?? ''})`); return value.apply(target, args); };
        },
        set(target, prop, value) { say(`${name}.${String(prop)} set`); return Reflect.set(target, prop, value); },
        has(target, prop) { say(`${name} asked for ${String(prop)}`); return Reflect.has(target, prop); },
        ownKeys(target) { say(`${name} listed`); return Reflect.ownKeys(target); },
        deleteProperty(target, prop) { say(`${name}.${String(prop)} deleted`); return Reflect.deleteProperty(target, prop); },
      });
      const real = { session: window.sessionStorage, local: window.localStorage, list: window.navigation, referrer: Object.getOwnPropertyDescriptor(Document.prototype, 'referrer').get };
      Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { return watched(real.session, 'storage'); } });
      Object.defineProperty(window, 'localStorage', { configurable: true, get() { return watched(real.local, 'local'); } });
      Object.defineProperty(window, 'navigation', { configurable: true, get() { say('list'); return noList ? undefined : real.list; } });
      Object.defineProperty(Document.prototype, 'referrer', { configurable: true, get() { say('referrer'); return real.referrer.call(this); } });
      // What the browser holds for this site: the tab's storage, and the lasting storage bar the
      // gate's own note of the choice and the forms' note that the function knew this browser
      // (returning.js, KNOWN_KEY: the word "1", no campaign tag; its reach is named below).
      window.__watch = { seen, kept: () => { quiet = true; try { const { consent, 'lead-known': known, ...rest } = { ...real.local }; return { ...real.session, ...rest }; } finally { quiet = false; } } };
    };
    // The gate keeps the visitor's choice under "consent": that reach is its own business.
    const GATE_OWN = /^local\.(getItem|setItem)\(consent\)$/;
    // Whether this site's forms greet a returning visitor: read from its settings, like the way
    // above. Its settings ask for the cookie, and its form goes to the site's own host.
    const formHost = (() => { try { return new URL(own.forms.action, own.origin).origin; } catch { return ''; } })();
    const greetsVisitors = own.forms?.visitor_cookie === true && formHost === new URL(own.origin).origin;
    // On such a site a page with a form looks up how often "Not you?" was pressed in this
    // browser, so that a page of an earlier visitor empties itself. That look holds no campaign
    // tag and is not the rows' matter. On any other site it is named like every other reach.
    const FORGET_OWN = new RegExp(`^local\\.getItem\\(${FORGOTTEN_KEY}\\)$`);
    // The same for the note that the function knew this browser, by which a no takes the cookie
    // away at once: the page with a form reads, writes and takes it away; the small campaign
    // script takes it away when it asks for the browser to be forgotten.
    const KNOWN_OWN = new RegExp(`^local\\.(getItem|setItem|removeItem)\\(${KNOWN_KEY}\\)$`);
    const ownBusiness = (t) => GATE_OWN.test(t) || (greetsVisitors && (FORGET_OWN.test(t) || KNOWN_OWN.test(t)));
    // A cookie that names a campaign tag, or holds one of the values this check comes with. Any
    // other cookie, like the one that recognises a returning visitor, is not this row's matter.
    const tagCookies = (cookies) => cookies.filter((c) => /utm_|check|local|landing|second/.test(decodeURIComponent(`${c.name}=${c.value}`)));
    // `gpc`: the browser sends Global Privacy Control, to a page's scripts and, in a header, to
    // every host. `choice`: what the visitor chose in the consent gate on an earlier visit.
    const SIGNAL = () => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true });
    const visitor = async ({ noList = false, gpc = false, choice = null } = {}) => {
      const ctx = await fenced({
        viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London',
        ...(gpc ? { extraHTTPHeaders: { 'Sec-GPC': '1' } } : {}),
        ...(choice ? { storageState: { cookies: [], origins: [{ origin: server.url, localStorage: [{ name: 'consent', value: choice }] }] } } : {}),
      });
      await ctx.addInitScript(WATCH, noList);
      if (gpc) await ctx.addInitScript(SIGNAL);
      const page = await ctx.newPage();
      const touched = [];
      const note = async () => { touched.push(...(await page.evaluate(() => window.__watch.seen.splice(0))).filter((t) => !ownBusiness(t))); };
      return {
        ctx, page, touched, note,
        go: async (to) => { if (page.url() !== 'about:blank') await note(); await page.goto(server.url + to); },
        kept: () => page.evaluate(() => window.__watch.kept()),
        answer: async (word) => { await page.locator(`.consent [data-consent="${word}"]`).click(); await page.waitForTimeout(100); },
        // Fills the form of this page and sends it. Gives back the lead as the store received it.
        send: async (email, message) => {
          const form = page.locator('form[data-lead-form]').first();
          await form.locator('input[name="name"]').fill('Check Runner');
          await form.locator('input[name="email"]').fill(email);
          if (message && await form.locator('textarea[name="message"]').count()) await form.locator('textarea[name="message"]').fill(message);
          await page.waitForTimeout(1600);
          await form.locator('button[type="submit"]').click();
          const status = form.locator('[data-form-status]');
          await status.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
          await note();
          return { lead: server.leads.find((l) => l.email === email), shown: (await status.textContent().catch(() => '')) || '' };
        },
      };
    };
    const action = formUrl ? formUrl.pathname : site.forms.action;
    const post = (body, headers = {}) => fetch(server.url + action, { method: 'POST', redirect: 'manual', headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });
    // The hidden fields that the form page's own form carries with scripts off, as a browser
    // sends them: among them the word for the visitor's choice that it comes with.
    const formHtml = formPage ? fs.readFileSync(path.join(outDir, 'public', formPage.file), 'utf8') : '';
    const asBuilt = Object.fromEntries([...(/<form[^>]*data-lead-form[\s\S]*?<\/form>/.exec(formHtml)?.[0] || '').matchAll(/<input type="hidden" name="(consent)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));

    // What a browser does is tried only where the form's address is this site's own path: a
    // full address is a real host's, and the browser would send the test form there.
    if (!formUrl) {
      const first = await visitor();
      await first.go(`${formPage.path}?utm_source=check&utm_campaign=local`);
      const { lead, shown } = await first.send('check.runner@example.org', 'A test message from the check command.');
      const sent = server.leads.length === 1 && lead?.page === formPage.path && Array.isArray(lead.offers) && shown.length > 10 && findLeaks(shown).length === 0;
      if (way === 'unasked') ok('Lead form: a visitor sends it and sees the thank-you; the lead arrives with page, offers and campaign tags', sent && lead.campaign?.utm_source === 'check', `on ${formPage.path}; status line: "${shown.slice(0, 60)}"`);
      else ok('Lead form: a visitor sends it and sees the thank-you; the lead arrives with page and offers', sent, `on ${formPage.path}; status line: "${shown.slice(0, 60)}"`);
      const firstKept = await first.kept();
      const firstCookies = await first.ctx.cookies();
      await first.ctx.close();

      // A campaign can point at a page with no form: a case study, the about page.
      const landing = ['case_study', 'about', 'page'].map((kind) => manifest.pages.find((p) => p.kind === kind && !p.forms)).find(Boolean)
        || manifest.pages.find((p) => !p.forms && !['notfound', 'thanks'].includes(p.kind));
      const tagged = '?utm_source=check&utm_campaign=landing';
      const arrived = (l) => l?.page === formPage.path && l.campaign?.utm_source === 'check' && l.campaign?.utm_campaign === 'landing';
      const told = (l, at) => `landed on ${at}, sent from ${formPage.path}${l ? `; tags ${JSON.stringify(l.campaign)}` : '; no lead arrived'}`;
      const at = landing?.path || formPage.path;

      if (way === 'unasked') {
        // Its tags must reach the form the visitor sends later from another page. Tried as an
        // older Safari or Firefox would do it, which gives a page no list of the tab's earlier
        // addresses: there, only the small script on the page they landed on can have kept them.
        if (landing) {
          const old = await visitor({ noList: true });
          await old.go(landing.path + tagged);
          await old.go(formPage.path);
          const later = await old.send('check.landing@example.org');
          ok('Lead form: the campaign tags of a page with no form reach the form sent later from another page', arrived(later.lead), told(later.lead, landing.path));
          await old.ctx.close();
        } else ok('Lead form: the campaign tags of a page with no form reach the form sent later from another page', true, 'not tried: this site has no page without a form for a campaign to point at');
        // A visitor's no holds on such a site too. One who declines in the gate after the tags
        // were kept: what was kept is taken away at the click, and the form sent later carries
        // none, though this browser's list of the tab's addresses still names the tags. A site
        // with no gate has nobody to decline to: there only the browser's signal is a no (below).
        if (hasGate) {
          const no = await visitor();
          await no.go(at + tagged);
          const keptFirst = await no.kept();
          await no.answer('no');
          const afterNo = await no.kept();
          if (landing) await no.go(formPage.path);
          const last = await no.send('check.declined@example.org');
          ok('Campaign tags: after a no, what was kept is taken away and a form carries none',
            none(last.lead) && Object.keys(keptFirst).join() === 'lead-campaign' && Object.keys(afterNo).length === 0 && Object.keys(await no.kept()).length === 0,
            `tags ${JSON.stringify(last.lead?.campaign)}; kept before the no ${JSON.stringify(Object.keys(keptFirst))}, after it ${JSON.stringify(afterNo)}`);
          await no.ctx.close();
        }
      } else {
        // A site as it comes. A visitor who accepted nothing: lands on a page with tags, goes on to
        // the form by a link with tags of its own, and sends it. Nothing may be kept in the
        // browser, nothing read from it, and no tag may go with the form, by any way: the tab's
        // storage, the tab's list of addresses, the page that led to the form, the form page's own
        // address, or the function reading the address of the page the form was sent from.
        const quiet = await visitor();
        await quiet.go(at + tagged);
        await quiet.go(`${formPage.path}?utm_content=second`);
        const unasked = await quiet.send('check.unasked@example.org');
        const keptThen = { ...firstKept, ...await quiet.kept() };
        const cookies = tagCookies([...firstCookies, ...await quiet.ctx.cookies()]);
        const reached = [...new Set([...first.touched, ...quiet.touched])];
        ok('Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form',
          none(lead) && none(unasked.lead) && Object.keys(keptThen).length === 0 && cookies.length === 0 && reached.length === 0,
          `${told(unasked.lead, at)}; kept in the browser ${JSON.stringify(keptThen)}; cookies with a tag ${cookies.length}; a script reached for: ${reached.join(', ') || 'nothing'}`);
        await quiet.ctx.close();

        if (way === 'after_yes') {
          // The visitor says yes in the gate on the page they landed on: the tags of that page's
          // own address are kept from that moment, and go with the form sent later. Tried with no
          // list of the tab's addresses, so on a page with no form only the small script can have
          // kept them. A site whose every page has a form is tried on the form page itself.
          const yes = await visitor({ noList: true });
          await yes.go(at + tagged);
          const beforeYes = await yes.kept();
          await yes.answer('yes');
          const afterYes = await yes.kept();
          if (landing) await yes.go(formPage.path);
          const later = await yes.send('check.accepted@example.org');
          ok('Campaign tags: after a yes in the consent gate, the tags of the page the visitor landed on go with the form sent later',
            arrived(later.lead) && Object.keys(beforeYes).length === 0 && Object.keys(afterYes).join() === 'lead-campaign',
            `${told(later.lead, at)}; kept before the yes ${JSON.stringify(beforeYes)}, after it ${JSON.stringify(Object.keys(afterYes))}`);
          await yes.ctx.close();
          // Another visitor says yes, and then no on the form page. What was kept is taken away,
          // and the form carries none, though this browser's list of the tab's addresses still
          // names the tags: a form's script that did not go by the no would find them there.
          const no = await visitor();
          await no.go(at + tagged);
          await no.answer('yes');
          if (landing) await no.go(formPage.path);
          const keptYes = await no.kept();
          const again = no.page.locator('[data-privacy-choices]').first();
          if (await again.count()) {
            await again.click();
            await no.answer('no');
            const afterNo = await no.kept();
            const last = await no.send('check.declined@example.org');
            ok('Campaign tags: after a no, what was kept is taken away and a form carries none',
              none(last.lead) && Object.keys(keptYes).join() === 'lead-campaign' && Object.keys(afterNo).length === 0,
              `tags ${JSON.stringify(last.lead?.campaign)}; kept while the yes stood ${JSON.stringify(Object.keys(keptYes))}, after the no ${JSON.stringify(afterNo)}`);
          } else ok('Campaign tags: after a no, what was kept is taken away and a form carries none', false, 'the page has no privacy-choices control to say no with');
          await no.ctx.close();
        }
      }

      if (way !== 'none') {
        // Global Privacy Control is a no for campaign tags on every site that keeps any, also for
        // a visitor who accepted in the gate: none is kept, and none goes with a form. With
        // scripts off the function goes by the header that such a browser sends, and reads none
        // from the address of the page the form was sent from.
        const signal = await visitor({ gpc: true, choice: hasGate ? 'yes' : null });
        await signal.go(at + tagged);
        const keptLanding = await signal.kept();
        if (landing) await signal.go(`${formPage.path}?utm_content=second`);
        const signalled = await signal.send('check.signal@example.org');
        const keptSignal = { ...keptLanding, ...await signal.kept() };
        await signal.ctx.close();
        await post({ name: 'No Script', email: 'no.script.signal@example.org', page: formPage.path, thanks: site.forms.thanks, [TRAP_FIELD]: '', ...asBuilt }, { referer: `${server.url}${formPage.path}?utm_source=check&utm_campaign=plain`, 'sec-gpc': '1' });
        const plainSignal = server.leads.find((l) => l.email === 'no.script.signal@example.org');
        ok('Campaign tags: for a browser that sends Global Privacy Control none is kept or sent, with scripts off too',
          none(signalled.lead) && none(plainSignal) && Object.keys(keptSignal).length === 0,
          `${told(signalled.lead, at)}; kept in the browser ${JSON.stringify(keptSignal)}; with scripts off: tags ${JSON.stringify(plainSignal?.campaign)}`);
      }

    }

    const before = server.leads.length;
    // The browser names the page a form was sent from. Here that page's address carries tags:
    // only a site set as serving no place with a consent rule may take them from there.
    const plain = await post({ name: 'No Script', email: 'no.script@example.org', page: formPage.path, thanks: site.forms.thanks, [TRAP_FIELD]: '', ...asBuilt }, { referer: `${server.url}${formPage.path}?utm_source=check&utm_campaign=plain` });
    const plainLead = server.leads.find((l) => l.email === 'no.script@example.org');
    ok('Lead form: works with scripts off (plain post, then the thank-you page)', plain.status === 303 && plain.headers.get('location') === site.forms.thanks && server.leads.length === before + 1, `status ${plain.status}`);
    if (way === 'unasked') ok('Campaign tags: with scripts off they are read from the address of the page the form was sent from', plainLead?.campaign?.utm_campaign === 'plain', `tags ${JSON.stringify(plainLead?.campaign)}`);
    else ok('Campaign tags: with scripts off none is read from the address of the page the form was sent from', none(plainLead), `tags ${JSON.stringify(plainLead?.campaign)}`);
    const trap = await post({ name: 'Bot', email: 'bot@example.org', [TRAP_FIELD]: 'http://spam.example' }, { accept: 'application/json' });
    ok('Lead form: a filled trap field is answered politely and nothing is kept', trap.status === 200 && server.leads.length === before + 1);
    const foreign = await post({ name: 'X', email: 'x@example.org' }, { origin: 'https://elsewhere.example', accept: 'application/json' });
    ok('Lead form: a post from another site is refused', foreign.status === 403 && server.leads.length === before + 1, `status ${foreign.status}`);
    const bad = await post({ name: 'X', email: 'not-an-address' }, { accept: 'application/json' });
    ok('Lead form: a bad email address is refused with a reason', bad.status === 422 && Boolean((await bad.json()).fields?.email));

    if (!formUrl) {
      // The greeting of a returning visitor and "Not you?": only on a site whose settings ask for
      // the cookie that recognises one. Tried as a visitor outside Europe, where a consent gate
      // does not ask by itself. A site with a gate waits for the visitor's yes (unless its
      // settings say that it serves only places with no consent rule): there the visitor first
      // sends a form with no choice made, then accepts by the page's link to the privacy choices.
      const waits = greetsVisitors && way === 'after_yes';
      const formAsked = [];
      const back = await fenced({ viewport: { width: 1366, height: 900 }, timezoneId: 'America/New_York' });
      back.on('request', (r) => { if (new URL(r.url()).pathname === new URL(action, server.url).pathname) formAsked.push(r.method()); });
      const tab = await back.newPage();
      const theForm = tab.locator('form[data-lead-form]').first();
      const theGreeting = theForm.locator('.lead-form__known');
      const cookieNow = async () => (await back.cookies()).some((c) => c.name === VISITOR_COOKIE);
      // On a site that greets, a page with a form asks the function once it has loaded, where the
      // visitor may be greeted at all: the answer is waited for.
      const formPath = new URL(action, server.url).pathname;
      const arrive = async ({ asks = greetsVisitors, tags = '' } = {}) => {
        const answer = asks ? tab.waitForResponse((r) => new URL(r.url()).pathname === formPath && r.request().method() === 'GET', { timeout: 8000 }).catch(() => null) : null;
        await tab.goto(server.url + formPage.path + tags, { waitUntil: 'load' });
        await answer;
        await tab.waitForTimeout(asks ? 200 : 400);
      };
      const sendByHand = async (email = 'check.returning@example.org') => {
        await theForm.locator('input[name="name"]').fill('Check Runner');
        await theForm.locator('input[name="email"]').fill(email);
        await tab.waitForTimeout(1600);
        await theForm.locator('button[type="submit"]').click();
        await theForm.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
        return server.leads.find((l) => l.email === email);
      };
      // Says yes or no in the gate, by the page's own control.
      const choose = async (word) => {
        const again = tab.locator('[data-privacy-choices]').first();
        if (!await again.count()) return false;
        await again.click();
        await tab.locator(`.consent [data-consent="${word}"]`).click();
        await tab.waitForTimeout(300);
        return true;
      };
      // The visitor comes by a link with campaign tags, where the site keeps any: "Not you?" has them to drop.
      const earlier = '?utm_source=check&utm_campaign=earlier';
      const withTags = greetsVisitors && way !== 'none' ? earlier : '';
      if (waits) {
        await arrive({ asks: false, tags: withTags });
        const unanswered = await sendByHand('check.unanswered@example.org');
        await arrive({ asks: false });
        const greetedUnasked = await theGreeting.isVisible().catch(() => false);
        const heldUnasked = await cookieNow();
        ok('Returning visitor: before a visitor accepts in the consent gate, a form sets no cookie, nobody is greeted, and the function is not asked about them',
          Boolean(unanswered) && !unanswered.visitor && !heldUnasked && !greetedUnasked && formAsked.join(' ') === 'POST',
          `asked of the function over two visits and a form: ${formAsked.join(' ') || 'nothing'}; cookie ${heldUnasked ? 'set' : 'not set'}; greeted on the return: ${greetedUnasked ? 'yes' : 'no'}`);
        await choose('yes');
        await arrive({ tags: withTags });
      } else await arrive({ tags: withTags });
      const greetedFirst = await theGreeting.isVisible().catch(() => false);
      const firstLead = await sendByHand();
      await arrive();
      if (greetsVisitors) {
        const greeted = await theGreeting.isVisible().catch(() => false);
        const words = greeted ? (await theGreeting.textContent()).trim() : '';
        ok('Returning visitor: after a form was kept, the form greets this browser on its return, with "Not you?"',
          !greetedFirst && greeted && words === `${S.knownVisitor} ${S.notYou}` && await cookieNow(),
          greeted ? `on ${formPage.path}: "${words}"` : `no greeting on ${formPage.path}; the browser ${await cookieNow() ? 'holds' : 'does not hold'} the cookie`);
        formAsked.length = 0;
        if (greeted) {
          await theGreeting.locator('button').click();
          await theForm.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
        }
        const said = greeted ? ((await theForm.locator('[data-form-status]').textContent().catch(() => '')) || '') : '';
        const heldAfter = await cookieNow();
        const askedThen = formAsked.join(' ');
        await arrive();
        const greetedAgain = await theGreeting.isVisible().catch(() => false);
        ok('Returning visitor: "Not you?" makes the function forget this browser, and the next return is not greeted',
          greeted && askedThen === 'DELETE' && said === S.forgotten && !heldAfter && !greetedAgain,
          `asked of the function: ${askedThen || 'nothing'}; the page said "${said.slice(0, 60)}"; cookie ${heldAfter ? 'still held' : 'gone'}; greeted on the next return: ${greetedAgain ? 'yes' : 'no'}`);
        // The next person writes from the same tab. Its storage, its list of addresses and this
        // page's entry in it are the earlier visitor's: no campaign tag may go with the form.
        const nextLead = await sendByHand('check.next@example.org');
        if (way !== 'none') {
          ok('Returning visitor: after "Not you?" the next form from that tab carries none of the earlier visitor\'s campaign tags',
            greeted && firstLead?.campaign?.utm_campaign === 'earlier' && none(nextLead),
            `the earlier visitor's form carried ${JSON.stringify(firstLead?.campaign)}; the next form from the tab ${nextLead ? JSON.stringify(nextLead.campaign) : 'did not arrive'}`);
        }
        // A visitor's no holds for the cookie. The browser holds it again, from the form just
        // sent. On a site with a gate the visitor now declines there: the page asks the function
        // to forget the browser at the click, so the cookie goes before any form is sent; then
        // the visitor sends another form, and the function sets none. And a browser that sends
        // Global Privacy Control gets none with a form, on every site.
        const heldBefore = await cookieNow();
        let declined = 'no gate to decline in';
        let afterDecline = null;
        let heldAtClick = false;
        if (hasGate) {
          await arrive();
          const forgotten = tab.waitForResponse((r) => new URL(r.url()).pathname === formPath && r.request().method() === 'DELETE', { timeout: 5000 }).catch(() => null);
          declined = await choose('no') ? 'declined in the gate' : 'the page has no privacy-choices control to say no with';
          await forgotten;
          heldAtClick = await cookieNow();
          afterDecline = await sendByHand('check.declined.cookie@example.org');
        }
        const heldDeclined = await cookieNow();
        const gpcCtx = await fenced({ viewport: { width: 1366, height: 900 }, timezoneId: 'America/New_York', extraHTTPHeaders: { 'Sec-GPC': '1' }, ...(hasGate ? { storageState: { cookies: [], origins: [{ origin: server.url, localStorage: [{ name: 'consent', value: 'yes' }] }] } } : {}) });
        await gpcCtx.addInitScript(SIGNAL);
        const gpcTab = await gpcCtx.newPage();
        await gpcTab.goto(server.url + formPage.path, { waitUntil: 'load' });
        const gpcForm = gpcTab.locator('form[data-lead-form]').first();
        await gpcForm.locator('input[name="name"]').fill('Check Runner');
        await gpcForm.locator('input[name="email"]').fill('check.signal.cookie@example.org');
        await gpcTab.waitForTimeout(1600);
        await gpcForm.locator('button[type="submit"]').click();
        await gpcForm.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
        const gpcLead = server.leads.find((l) => l.email === 'check.signal.cookie@example.org');
        const heldSignal = (await gpcCtx.cookies()).some((c) => c.name === VISITOR_COOKIE);
        await gpcCtx.close();
        ok('Returning visitor: after a no (a decline in the consent gate, or Global Privacy Control) the cookie goes at the click, before any form, and a form sets none',
          heldBefore && Boolean(gpcLead) && !gpcLead.visitor && !heldSignal && (!hasGate || (!heldAtClick && Boolean(afterDecline) && !afterDecline.visitor && !heldDeclined)),
          `${declined}${hasGate ? `: cookie ${heldAtClick ? 'still held' : 'gone'} at the click, ${heldDeclined ? 'held' : 'none'} after the next form, which ${afterDecline?.visitor ? 'carries' : 'carries no'} visitor number` : ''}; with Global Privacy Control: cookie ${heldSignal ? 'set' : 'not set'}`);
      } else {
        const lines = manifest.pages.filter((p) => /lead-form__known|name="forget"|\/assets\/returning\./.test(fs.readFileSync(path.join(outDir, 'public', p.file), 'utf8'))).map((p) => p.path);
        ok('Returning visitor: this site does not ask for the cookie, so no page greets one, and the function is asked nothing but to take a form',
          lines.length === 0 && formAsked.join(' ') === 'POST' && !(await cookieNow()),
          `pages with a line of the greeting: ${lines.length ? lines.slice(0, 3).join(', ') : 'none'}; asked of the function over two visits and a form: ${formAsked.join(' ') || 'nothing'}; cookie ${await cookieNow() ? 'set' : 'not set'}`);
      }
      await back.close();
    }
  }
  if (formPage) {
    const pub = path.join(outDir, 'public');
    const leak = fs.readdirSync(pub, { recursive: true }).filter((f) => /\.(html|js|json|txt|xml)$/.test(f)).filter((f) => SECRET_MARKS.test(fs.readFileSync(path.join(pub, f), 'utf8')));
    ok('Lead form: no key, token or store address in any served file', leak.length === 0, leak.join(', '));
  }

  // 7. The consent gate.
  if (build.site.tags.length) {
    const tagHost = new URL(build.site.tags[0].src).host;
    const visit = async ({ timezoneId, gpc = false }) => {
      const ctx = await fenced({ timezoneId });
      if (gpc) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true }));
      const p = await ctx.newPage();
      // As on the page passes above, what a page asks of the form's own full address on the
      // site's own host (the greeting of a returning visitor) is held back and listed apart,
      // not counted as an outside request. Anything else asked of the live host still counts.
      const asked = [], held = [];
      await p.route('**/*', (r) => {
        const u = new URL(r.request().url());
        if (u.host === new URL(server.url).host) return r.continue();
        if (formHere?.(u)) held.push(`${r.request().method()} ${u.href}`); else asked.push(u.host);
        return r.abort();
      });
      await p.goto(server.url + '/', { waitUntil: 'load' });
      await p.waitForTimeout(300);
      return { ctx, p, asked, held };
    };
    const heldAll = [];
    const noteHeld = (where, v) => { for (const h of new Set(v.held)) heldAll.push(`${where}: ${h}`); };
    const eu = await visit({ timezoneId: 'Europe/Berlin' });
    const panel = await eu.p.locator('.consent').count();
    const beforeYes = eu.asked.length;
    await eu.p.locator('.consent [data-consent="yes"]').click().catch(() => {});
    await eu.p.waitForTimeout(300);
    const afterYes = eu.asked.filter((h) => h === tagHost).length;
    await eu.p.reload({ waitUntil: 'load' });
    await eu.p.waitForTimeout(300);
    ok('Consent gate: in Europe nothing loads until the visitor accepts, then the tag loads and the choice is remembered',
      panel === 1 && beforeYes === 0 && afterYes === 1 && eu.asked.filter((h) => h === tagHost).length === 2 && await eu.p.locator('.consent').count() === 0,
      `${beforeYes} outside requests before the choice`);
    noteHeld('in Europe', eu);
    await eu.ctx.close();
    const gpc = await visit({ timezoneId: 'America/New_York', gpc: true });
    ok('Consent gate: a Global Privacy Control signal blocks the tag without asking', gpc.asked.length === 0 && await gpc.p.locator('.consent').count() === 0);
    // A page without the control is a named miss, not a wait that runs out.
    const control = await gpc.p.locator('[data-privacy-choices]').count();
    if (control) await gpc.p.locator('[data-privacy-choices]').first().click();
    ok('Consent gate: the footer control reopens the choice', control > 0 && await gpc.p.locator('.consent').count() === 1, control ? '' : 'the page has no privacy-choices control');
    noteHeld('with the privacy signal', gpc);
    await gpc.ctx.close();
    const us = await visit({ timezoneId: 'America/New_York' });
    ok(`Consent gate: outside Europe the tag loads unless declined (the setting is "${build.site.consentMode}")`, build.site.consentMode === 'ask_everyone' ? us.asked.length === 0 : us.asked.includes(tagHost));
    // Reopened after the tag has loaded, the panel must not say that nothing is loaded.
    if (build.site.consentMode !== 'ask_everyone' && await us.p.locator('[data-privacy-choices]').count()) {
      await us.p.locator('[data-privacy-choices]').first().click();
      const told = (await us.p.locator('.consent p').first().textContent().catch(() => '')) || '';
      ok('Consent gate: reopened where the tag already runs, the panel says that counting is on', told.includes(S.consentTextOn) && !told.includes('Nothing is loaded'), `"${told.slice(0, 70)}"`);
    }
    noteHeld('outside Europe', us);
    await us.ctx.close();
    if (heldAll.length) ok('Consent gate: what the home page asks of the form\'s address as it loads is not tried, since the address is a full one on the site\'s own host; it is not counted as an outside request', true, `held back ${heldAll.join('; ')}`);
  }

  // 8. The brief's own rules.
  for (const r of manifest.rules) {
    if (r.result === 'person') results.push([`Brief rule ${r.id}: ${r.text}`, 'person', r.detail || 'only a person can check this']);
    else ok(`Brief rule ${r.id}: ${r.text}`, r.result === 'pass', r.detail);
  }

  say();
  say('## The whole site');
  say();
  say(table(['Check', 'Result', 'Detail'], results));
  say();
  say('Two answers above come from this check\'s own stand-in server, not from a real host: the redirect to a trailing slash, and the 404 for an unknown address. They show that the built files allow it, not that the host does it.');

  // 9. Targets, and the reference beside them.
  const worst = (f) => scores.reduce((m, s) => (f(s) > f(m) ? s : m), scores[0]);
  const headHas = (s) => HEAD_PARTS.length - headMissing(s.head).filter((x) => HEAD_PARTS.includes(x)).length;
  const homeScore = scores[0];
  let ref = null, refNote = '';
  if (values.reference) {
    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
    const rb = await chromium.launch(proxy ? { proxy: { server: proxy } } : {});
    try {
      const rc = await rb.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
      ref = await scorePage(rc, values.reference, { settle: 1500 });
      if (ref.status >= 400) { refNote = `The reference address answered ${ref.status}.`; ref = null; }
    } catch (e) {
      refNote = `The reference, ${values.reference}, could not be reached from this machine: ${String(e.message).split('\n')[0]}. No other way was tried.`;
    } finally { await rb.close(); }
  }

  say();
  say('## Against the targets');
  say();
  const head = ['Measure', 'Target', 'This site, home page', 'This site, worst page'];
  if (ref) head.push(`Reference home page (${new URL(values.reference).host})`);
  const rows = [
    ['Compressed HTML', 'under 25 KB', `${kb(homeScore.htmlCompressed)} KB (${homeScore.encoding})`, `${kb(worst((s) => s.htmlCompressed).htmlCompressed)} KB (${worst((s) => s.htmlCompressed).page.path})`, ref && `${kb(ref.htmlCompressed)} KB (${ref.encoding})`],
    ['HTML before compression', '', `${kb(homeScore.htmlRaw)} KB`, `${kb(worst((s) => s.htmlRaw).htmlRaw)} KB`, ref && `${kb(ref.htmlRaw)} KB`],
    ['First-party requests', 'at most 7', homeScore.firstPartyRequests, `${worst((s) => s.firstPartyRequests).firstPartyRequests} (${worst((s) => s.firstPartyRequests).page.path})`, ref && ref.firstPartyRequests],
    ['First-party bytes, decoded', '', `${kb(homeScore.firstPartyBytes)} KB`, `${kb(worst((s) => s.firstPartyBytes).firstPartyBytes)} KB (${worst((s) => s.firstPartyBytes).page.path})`, ref && `${kb(ref.firstPartyBytes)} KB`],
    ['Render-blocking scripts', '0', homeScore.syncScripts.length + homeScore.blockingScripts, Math.max(...scores.map((s) => s.syncScripts.length + s.blockingScripts)), ref && Math.max(ref.syncScripts.length, ref.blockingScripts)],
    ['Render-blocking stylesheets', '', homeScore.blockingStyles, Math.max(...scores.map((s) => s.blockingStyles)), ref && ref.blockingStyles],
    ['Outside hosts the page asks for', '0 before consent', homeScore.thirdPartyHosts.length, Math.max(...scores.map((s) => s.thirdPartyHosts.length)), ref && `${ref.thirdPartyHosts.length} (${ref.thirdPartyHosts.slice(0, 4).join(', ')}${ref.thirdPartyHosts.length > 4 ? ', ...' : ''})`],
    ['Largest paint', 'within 1 s', `${homeScore.lcp} ms, ${homeScore.lcpTag}`, `${worst((s) => s.lcp).lcp} ms (${worst((s) => s.lcp).page.path})`, ref && `${ref.lcp} ms, ${ref.lcpTag}`],
    ['Layout shift', 'at most 0.01', homeScore.cls, worst((s) => s.cls).cls, ref && ref.cls],
    ['Schema: one valid graph', 'every page', `${homeScore.schemaNodes} nodes, ${homeScore.schemaProblems.length} faults`, `${scores.filter((s) => !s.schemaProblems.length && s.schemaBlocks === 1).length} of ${scores.length} pages`, ref && `${ref.schemaBlocks} block(s), ${ref.schemaNodes} nodes, ${ref.schemaProblems.length} faults by this checker`],
    ['One h1, main landmark, skip link', 'every page', `${homeScore.h1} h1, ${homeScore.main ? 'main' : 'no main'}, ${homeScore.skip ? 'skip link' : 'no skip link'}`, `${scores.filter((s) => s.h1 === 1 && s.main === 1 && s.skip).length} of ${scores.length} pages`, ref && `${ref.h1} h1, ${ref.main ? 'main' : 'no main'}, ${ref.skip ? 'skip link' : 'no skip link'}`],
    ['Feed links in the head', '2', homeScore.feeds, Math.min(...scores.map((s) => s.feeds)), ref && ref.feeds],
    ['Head tags: icons, licence, social preview and the rest', `all ${HEAD_PARTS.length}, every page`, `${headHas(homeScore)} of ${HEAD_PARTS.length}`, `${Math.min(...scores.filter((s) => s.page.kind !== 'notfound').map(headHas))} of ${HEAD_PARTS.length}`, ref && `${headHas(ref)} of ${HEAD_PARTS.length}${headMissing(ref.head).length ? ` (lacks: ${headMissing(ref.head).filter((x) => HEAD_PARTS.includes(x)).slice(0, 6).join(', ')}${headMissing(ref.head).filter((x) => HEAD_PARTS.includes(x)).length > 6 ? ', ...' : ''})` : ''}`],
    ['Images without a stated size', '0', `${homeScore.imagesNoSize} of ${homeScore.images}`, Math.max(...scores.map((s) => s.imagesNoSize)), ref && `${ref.imagesNoSize} of ${ref.images}`],
    ['Elements on the page', '', homeScore.elements, worst((s) => s.elements).elements, ref && ref.elements],
  ];
  say(table(head, rows.map((r) => (ref ? r : r.slice(0, 4)))));
  say();
  say('How to read this: the local pages come from this machine over a loopback connection, compressed with Brotli at level 5, so their paint times are a floor, not a public score. Outside hosts are not fetched for either side.');
  if (ref) {
    say(`The reference page was fetched through this machine's network guard, so its paint time includes that path and is not comparable to the local one. Its weight, request and markup figures are.${ref.schemaProblems.length ? ` Schema faults this checker saw on the reference: ${ref.schemaProblems.slice(0, 3).join('; ')}.` : ''}`);
  } else if (refNote) say(refNote);

  // 10. Lighthouse, if asked for.
  if (values.lighthouse) {
    say();
    say('## Lighthouse');
    say();
    say(await runLighthouse(server.url + '/', chromium.executablePath()));
    if (draft) say('This is a draft build: it keeps search engines out on purpose, so the search score is lower than the published site\'s will be.');
  }

  say();
  const people = results.filter((r) => r[1] === 'person').length;
  if (misses.length) {
    say(`## Result: ${misses.length} miss${misses.length === 1 ? '' : 'es'}`);
    say();
    for (const m of misses) say(`- ${m}`);
  } else {
    say(`## Result: pass. ${scores.length} pages and ${results.filter((r) => r[1] === 'pass').length} site checks met every target.${people ? ` ${people} of the brief's rules can only be checked by a person.` : ''}`);
  }
  await xmlPage.context().close();
} finally {
  await browser.close();
  await server.close();
}
fs.writeFileSync(path.join(outDir, 'check-report.md'), `${report.join('\n')}\n`);
console.log(`\nReport saved: ${path.join(outDir, 'check-report.md')}`);
process.exit(misses.length ? 1 : 0);
