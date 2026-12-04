#!/usr/bin/env node
// One command: build a site, serve it on this machine, open every page in
// Chromium and score it against the targets. Prints tables; exits 1 on a miss.
//
//   node bin/check.js <site folder> [--reference <url>] [--direction <id>] [--out <folder>] [--lighthouse]
//
// --reference scores one live page with the same scorer, for a side-by-side
// table. If the network refuses it, the check says so and goes on.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { buildSite, BuildError } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scorePage, pageMisses, TARGETS } from '../check/score.js';
import { runLighthouse } from '../check/lighthouse.js';

const require = createRequire(import.meta.url);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { reference: { type: 'string' }, direction: { type: 'string' }, out: { type: 'string' }, lighthouse: { type: 'boolean', default: false } },
});
const siteDir = positionals[0];
if (!siteDir) { console.error('Usage: node bin/check.js <site folder> [--reference <url>] [--direction <id>] [--out <folder>] [--lighthouse]'); process.exit(2); }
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
try { build = await buildSite({ siteDir, outDir, direction: values.direction, quiet: true }); } catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message); process.exit(1);
}
const { site, manifest } = build;
say(`# Check: ${site.name}`);
say();
say(`Built ${manifest.pages.length} pages with core ${manifest.core.version}${manifest.theme.direction ? `, direction "${manifest.theme.direction.id}" (${manifest.theme.direction.name})` : ''}. Served from this machine; scored in headless Chromium at 1366 pixels wide, and at 390 for the phone check.`);

// 2. Serve.
const server = await startServer({ dir: outDir });
const local = (u) => u.replace(site.origin, server.url);
const browser = await chromium.launch();
const misses = [];
const miss = (where, what) => misses.push(`${where}: ${what}`);
const results = [];
const ok = (name, pass, detail = '') => { results.push([name, pass ? 'pass' : 'MISS', detail]); if (!pass) miss(name, detail); };

try {
  // 3. Every page, at desktop width. The time zone is European, so the consent gate holds every tag back.
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
  const scores = [];
  for (const p of manifest.pages) {
    const url = p.kind === 'notfound' ? `${server.url}/no-such-page/` : server.url + p.path;
    const s = await scorePage(desktop, url);
    s.page = p;
    s.misses = pageMisses(s, { expectCanonical: p.kind === 'notfound' ? null : site.origin + p.path });
    if (p.kind === 'notfound') s.misses = s.misses.filter((m) => !/^console: Failed to load resource: the server responded with a status of 404/.test(m));
    if (p.kind === 'notfound') { if (s.status !== 404) s.misses.push(`an unknown address answers ${s.status}`); if (s.robots !== 'noindex') s.misses.push('the not-found page may be indexed'); } else if (s.status !== 200) s.misses.push(`status ${s.status}`);
    if (!p.indexed && s.robots !== 'noindex') s.misses.push('should be marked noindex');
    if (s.thirdPartyHosts.length) s.misses.push(`asked for an outside host before any consent: ${s.thirdPartyHosts.join(', ')}`);
    scores.push(s);
  }
  await desktop.close();

  // Phone width: nothing may scroll sideways.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', isMobile: true, hasTouch: true });
  const ph = await phone.newPage();
  for (const s of scores) {
    await ph.goto(s.url.replace(/^https?:\/\/[^/]+/, server.url), { waitUntil: 'load' });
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

  // The brief's rules that need a browser.
  const elementRules = manifest.rules.filter((r) => r.result === 'browser');
  for (const r of elementRules) {
    let on = 0;
    for (const s of scores.filter((x) => x.page.kind !== 'notfound')) {
      await ph.goto(server.url + s.page.path, { waitUntil: 'domcontentloaded' });
      if (await ph.locator(r.target).count()) on += 1;
    }
    const total = scores.length - 1;
    r.result = (r.check === 'element_present' ? on > 0 : on === 0) ? 'pass' : 'fail';
    r.detail = `"${r.target}" is on ${on} of ${total} pages`;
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
  const xmlPage = await (await browser.newContext()).newPage();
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
  ok('Every RSS item has title, link, permalink, date and full text', (items.length > 0 || articleUrls.length === 0) && items.every((i) => i.title && i.guid === i.link && articleUrls.includes(i.link) && !Number.isNaN(Date.parse(i.pubDate)) && i.content > 200), items.length ? `${items.length} items; shortest text ${Math.min(...items.map((i) => i.content))} characters` : 'the site has no articles yet');
  let jf = null;
  try { jf = JSON.parse((await get('/feed.json')).text); } catch { /* reported below */ }
  ok('JSON feed parses and is version 1.1', jf?.version === 'https://jsonfeed.org/version/1.1' && jf.feed_url === site.urls.jsonFeed, jf ? `${jf.items.length} items` : 'not valid JSON');
  ok('Every JSON feed item has id, address, title, dates and full text', Boolean(jf) && jf.items.length === items.length && jf.items.every((i) => i.id && articleUrls.includes(i.url) && i.title && i.content_html?.length > 200 && !Number.isNaN(Date.parse(i.date_published)) && !Number.isNaN(Date.parse(i.date_modified))));
  ok('Feed text uses full addresses only', Boolean(jf) && jf.items.every((i) => !/(href|src)="\//.test(i.content_html)));

  const robotsTxt = (await get('/robots.txt')).text;
  ok('Robots file names the sitemap and shuts no crawler out of the pages', robotsTxt.includes(`Sitemap: ${site.urls.sitemap}`) && !/^Disallow: \/$/m.test(robotsTxt));
  const llms = (await get('/llms.txt')).text;
  const wantLlms = manifest.pages.filter((p) => p.indexed && !(p.kind === 'listing' && /\/page\/\d+\/$/.test(p.path)));
  const missingLlms = wantLlms.filter((p) => !llms.includes(`](${site.origin + p.path}): `));
  ok('AI-crawler file lists every page with a one-line description', llms.startsWith(`# ${site.name}`) && missingLlms.length === 0, `${wantLlms.length - missingLlms.length} of ${wantLlms.length} pages`);

  ok('No broken internal link', broken.length === 0, broken.length ? broken.slice(0, 5).join('; ') : `${targets.size} distinct addresses and anchors checked; ${Math.min(...linkCounts)} to ${Math.max(...linkCounts)} links a page`);
  const slashless = manifest.pages.find((p) => p.kind === 'article') || manifest.pages.find((p) => p.path !== '/' && p.kind !== 'notfound');
  const red = slashless && await get(slashless.path.replace(/\/$/, ''));
  ok('An address without its trailing slash redirects to the one with it', red?.status === 308);
  const csp = scores[0].headers['content-security-policy'] || '';
  ok('Pages are served with a content-security policy that allows no inline script', csp.includes("script-src 'self'") && !csp.includes('unsafe-inline'), csp ? 'enforced by the browser during this check' : 'no header');
  let ogBad = 0;
  for (const img of new Set(scores.map((s) => s.ogImage))) if (!img || !img.startsWith(site.origin) || (await get(new URL(img).pathname)).status !== 200) ogBad += 1;
  const ownImages = new Set(scores.filter((s) => s.page.kind === 'article').map((s) => s.ogImage)).size;
  ok('Every page names a social image, and each one loads', ogBad === 0, `${ownImages} of ${articleUrls.length} articles have one of their own`);

  // 6. The lead form, through the built Worker file and a stand-in lead store on this machine.
  const formPage = manifest.pages.find((p) => p.kind === 'contact' && p.forms) || manifest.pages.find((p) => p.forms);
  if (formPage) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    const fp = await ctx.newPage();
    await fp.goto(`${server.url}${formPage.path}?utm_source=check&utm_campaign=local`);
    const form = fp.locator('form[data-lead-form]').first();
    await form.locator('input[name="name"]').fill('Check Runner');
    await form.locator('input[name="email"]').fill('check.runner@example.org');
    if (await form.locator('textarea[name="message"]').count()) await form.locator('textarea[name="message"]').fill('A test message from the check command.');
    await fp.waitForTimeout(1600);
    await form.locator('button[type="submit"]').click();
    const status = form.locator('[data-form-status]');
    await status.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const shown = (await status.textContent().catch(() => '')) || '';
    const lead = server.leads.at(-1);
    ok('Lead form: a visitor sends it and sees the thank-you; the lead arrives with page, offers and campaign tags',
      server.leads.length === 1 && lead?.email === 'check.runner@example.org' && lead.page === formPage.path && lead.campaign?.utm_source === 'check' && Array.isArray(lead.offers) && shown.length > 10,
      `on ${formPage.path}; status line: "${shown.slice(0, 60)}"`);
    await ctx.close();

    const action = site.forms.action;
    const post = (body, headers = {}) => fetch(server.url + action, { method: 'POST', redirect: 'manual', headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });
    const before = server.leads.length;
    const plain = await post({ name: 'No Script', email: 'no.script@example.org', page: formPage.path, thanks: site.forms.thanks, website: '' });
    ok('Lead form: works with scripts off (plain post, then the thank-you page)', plain.status === 303 && plain.headers.get('location') === site.forms.thanks && server.leads.length === before + 1, `status ${plain.status}`);
    const trap = await post({ name: 'Bot', email: 'bot@example.org', website: 'http://spam.example' }, { accept: 'application/json' });
    ok('Lead form: a filled trap field is answered politely and nothing is kept', trap.status === 200 && server.leads.length === before + 1);
    const foreign = await post({ name: 'X', email: 'x@example.org' }, { origin: 'https://elsewhere.example', accept: 'application/json' });
    ok('Lead form: a post from another site is refused', foreign.status === 403 && server.leads.length === before + 1, `status ${foreign.status}`);
    const bad = await post({ name: 'X', email: 'not-an-address' }, { accept: 'application/json' });
    ok('Lead form: a bad email address is refused with a reason', bad.status === 422 && Boolean((await bad.json()).fields?.email));
    const pub = path.join(outDir, 'public');
    const leak = fs.readdirSync(pub, { recursive: true }).filter((f) => /\.(html|js|json|txt|xml)$/.test(f)).filter((f) => /LEAD_STORE|authorization|Bearer /i.test(fs.readFileSync(path.join(pub, f), 'utf8')));
    ok('Lead form: no key, token or store address in any served file', leak.length === 0, leak.join(', '));
  }

  // 7. The consent gate.
  if (build.site.tags.length) {
    const tagHost = new URL(build.site.tags[0].src).host;
    const visit = async ({ timezoneId, gpc = false }) => {
      const ctx = await browser.newContext({ timezoneId });
      if (gpc) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true }));
      const p = await ctx.newPage();
      const asked = [];
      await p.route('**/*', (r) => { const h = new URL(r.request().url()).host; if (h === new URL(server.url).host) return r.continue(); asked.push(h); return r.abort(); });
      await p.goto(server.url + '/', { waitUntil: 'load' });
      await p.waitForTimeout(300);
      return { ctx, p, asked };
    };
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
    await eu.ctx.close();
    const gpc = await visit({ timezoneId: 'America/New_York', gpc: true });
    ok('Consent gate: a Global Privacy Control signal blocks the tag without asking', gpc.asked.length === 0 && await gpc.p.locator('.consent').count() === 0);
    await gpc.p.locator('[data-privacy-choices]').click();
    ok('Consent gate: the footer control reopens the choice', await gpc.p.locator('.consent').count() === 1);
    await gpc.ctx.close();
    const us = await visit({ timezoneId: 'America/New_York' });
    ok(`Consent gate: outside Europe the tag loads unless declined (the setting is "${build.site.consentMode}")`, build.site.consentMode === 'ask_everyone' ? us.asked.length === 0 : us.asked.includes(tagHost));
    await us.ctx.close();
  }

  // 8. The brief's own rules.
  for (const r of manifest.rules) {
    if (r.result === 'person') results.push([`Brief rule ${r.id}: ${r.text}`, 'person', 'only a person can check this']);
    else ok(`Brief rule ${r.id}: ${r.text}`, r.result === 'pass', r.detail);
  }

  say();
  say('## The whole site');
  say();
  say(table(['Check', 'Result', 'Detail'], results));

  // 9. Targets, and the reference beside them.
  const worst = (f) => scores.reduce((m, s) => (f(s) > f(m) ? s : m), scores[0]);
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
