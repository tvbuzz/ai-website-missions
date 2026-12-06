// The next step each page offers, chosen from where the page stands in a buyer's path, and the
// one each form offers once sent (core/foundation/next-steps.js). Tried on the sample as it
// comes, as a draft, and on copies whose settings or brief change the mapping; then in a real
// browser, for what a visitor sees and that nothing about them is kept. The checker that reads
// a built site (check/next-steps.js) is the one a person runs on any other site. Every name
// and address below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, BuildError } from '../core/index.js';
import { checkNextSteps, nextStepElements } from '../check/next-steps.js';
import { KINDS, STAGES, STEPS, DEFAULT_STEPS } from '../core/foundation/next-steps.js';
import { startServer } from '../check/server.js';
import { browserTests, built, copyOf, read, sample, tmp } from './helpers.js';
import { NEXT_KINDS, NEXT_WORDS } from '../mcp-server/src/next-steps.js';
import siteSchema from '../core/schema/site.schema.json' with { type: 'json' };

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('next'), quiet: true, ...options });
const stepsOf = (b, at) => (b.manifest.next_steps.pages[at] || []).map((s) => s.href);
const pageOf = (b, at) => read(b, b.manifest.pages.find((p) => p.path === at).file);
const browser = browserTests();

test('on the sample, every kind of page and every form offers a fitting next step', async () => {
  const b = await built(sample);
  const r = checkNextSteps(b.out);
  assert.deepEqual(r.problems, []);
  // Every kind of page the sample has is in the path, each stage is there, and so is each kind of form.
  const kinds = new Set(Object.values(b.manifest.next_steps.kinds));
  for (const k of KINDS.filter((x) => x !== 'pricing')) assert.ok(kinds.has(k), `the sample has no page of the kind ${k}`);
  assert.deepEqual([...new Set(r.forms.map((f) => f.asks))].sort(), ['download', 'enquiry', 'newsletter']);
  for (const p of r.pages.filter((x) => x.stage !== 'outside')) assert.ok(p.fits && (p.steps.length || p.stage === 'decide' || p.path === '/'), p.path);

  // Learn: an article leads to the service its topic names, and to the main action when it already shows the guide.
  assert.deepEqual(stepsOf(b, '/insights/heat-pumps-for-small-offices/'), ['/retrofit-plan/', '/contact/']);
  assert.deepEqual(stepsOf(b, '/insights/reading-an-energy-performance-certificate/'), ['/certificates/', '/contact/']);
  assert.deepEqual(stepsOf(b, '/insights/half-hourly-meter-data/'), ['/energy-audit/', '/audit-checklist/'], 'an article that offers the briefing leads to the guide as well');
  assert.deepEqual(stepsOf(b, '/insights/'), ['/audit-checklist/', '/energy-audit/']);
  // Compare: a service, a case study, the company: the main action first.
  for (const at of ['/energy-audit/', '/about/', '/how-we-survey/', '/case-studies/', '/case-studies/business-park-heating/']) assert.equal(stepsOf(b, at)[0], '/contact/', at);
  assert.deepEqual(stepsOf(b, '/case-studies/business-park-heating/'), ['/contact/', '/energy-audit/'], 'a case study leads to the service it names');
  // After: never what the form just asked for.
  assert.deepEqual(stepsOf(b, '/thanks/audit-checklist/'), ['/contact/', '/case-studies/'], 'after the guide, the call, not the guide again');
  assert.deepEqual(stepsOf(b, '/thanks/briefing/'), ['/audit-checklist/', '/contact/'], 'after the briefing, the guide');
  assert.deepEqual(stepsOf(b, '/thanks/'), ['/how-we-survey/', '/case-studies/'], 'after an enquiry, no call again');

  // The words a thank-you page takes for its offer, and that it is no page for search engines.
  const after = pageOf(b, '/thanks/audit-checklist/');
  assert.match(after, /<h1>Thank you\. The checklist is on its way\.<\/h1>/);
  assert.match(after, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(after, /aria-label="Breadcrumb">[\s\S]*?href="\/thanks\/"[\s\S]*?<\/nav>/, 'its trail does not lead to the thank-you page of another form');
  const sitemap = fs.readFileSync(path.join(b.pub, 'sitemap.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /\/thanks\//);
  // A form leads to its own thank-you page, and shows that page's steps in place, hidden until it is sent.
  const article = pageOf(b, '/insights/heat-pumps-for-small-offices/');
  assert.match(article, /name="thanks" value="\/thanks\/audit-checklist\/"/);
  assert.match(article, /<p class="lead-form__next next-step" hidden><a class="btn btn--sm" href="\/contact\/" data-action="primary"[^>]*>Book a survey call<\/a><a class="btn btn--ghost btn--sm" href="\/case-studies\/">/);
  assert.match(article, /<aside class="next-step" aria-label="Next step"><p class="eyebrow">Next step<\/p><p>A costed, phased plan/);
});

test('a draft shows a case study that waits, and it leads to the service it names', async () => {
  const b = await built(sample, { draft: true });
  assert.deepEqual(checkNextSteps(b.out).problems, []);
  assert.deepEqual(stepsOf(b, '/case-studies/print-works-roof/'), ['/contact/', '/retrofit-plan/']);
});

test('a page marked pricing: a service offers it, and it offers the main action', async () => {
  const dir = copyOf(sample, (edit, d) => {
    fs.writeFileSync(path.join(d, 'content', 'pages', 'pricing.md'), '---\ntemplate: page\npath: /pricing/\nmark: pricing\ntitle: What a survey costs\ndescription: A fixed fee for each size of building, agreed before the survey, with nothing added for travel in Yorkshire.\nheadline: What a survey costs\nupdated: 2026-11-05\n---\nA fixed fee for each size of building, agreed before we come.\n');
  });
  const b = await build(dir);
  assert.deepEqual(checkNextSteps(b.out).problems, []);
  assert.equal(b.manifest.next_steps.kinds['/pricing/'], 'pricing');
  assert.deepEqual(stepsOf(b, '/energy-audit/'), ['/contact/', '/pricing/'], 'a service: the call, or the price');
  assert.deepEqual(stepsOf(b, '/pricing/'), ['/contact/'], 'pricing: the call');
});

test('the site\'s settings change the mapping, and a wrong one stops the build by name', async () => {
  const own = await build(copyOf(sample, (edit) => edit('site.json', (s) => { s.next_steps = { article: ['case_studies', 'primary'], after_download: ['/how-we-survey/', 'primary'] }; })));
  assert.deepEqual(checkNextSteps(own.out).problems, []);
  assert.deepEqual(stepsOf(own, '/insights/heat-pumps-for-small-offices/'), ['/case-studies/', '/contact/']);
  assert.deepEqual(stepsOf(own, '/thanks/audit-checklist/'), ['/how-we-survey/', '/contact/']);
  assert.deepEqual(own.manifest.next_steps.lists.article, ['case_studies', 'primary']);
  assert.deepEqual(own.manifest.next_steps.lists.service, DEFAULT_STEPS.service, 'a kind it does not name keeps its own');
  // Without the settings, a topic leads to the one service whose address shares its words, and
  // a topic that shares none with any leads to the brief's first service.
  const bare = await build(copyOf(sample, (edit) => edit('site.json', (s) => { delete s.next_steps; s.topics.push({ slug: 'boilers', name: 'Boilers', description: 'What an old boiler costs a small commercial building, and when it is worth replacing one.' }); })));
  assert.deepEqual(bare.manifest.next_steps.services, { 'energy-audits': '/energy-audit/', retrofit: '/retrofit-plan/', 'rules-and-certificates': '/certificates/' });
  assert.deepEqual(bare.manifest.next_steps.services_matched, ['energy-audits', 'retrofit', 'rules-and-certificates']);
  assert.equal(stepsOf(bare, '/insights/heat-pumps-for-small-offices/')[0], '/retrofit-plan/');

  const refused = async (change, said) => {
    await assert.rejects(build(copyOf(sample, (edit) => edit('site.json', change))), (e) => e instanceof BuildError && said.test(e.message), said.source);
  };
  await refused((s) => { s.next_steps.service = ['/thanks/']; }, /next_steps\.service names \/thanks\/, a page that follows a form/);
  await refused((s) => { s.next_steps.services.boilers = '/energy-audit/'; }, /next_steps\.services names the topic "boilers", which the site does not have/);
  await refused((s) => { s.next_steps.services.retrofit = '/about/'; }, /next_steps\.services\.retrofit is \/about\/, which is not a service page/);
  await refused((s) => { s.next_steps.article = ['somewhere']; }, /next_steps/);
  await refused((s) => { s.next_steps.listing = []; }, /next_steps/);
  // A page this build leaves out (a case study that waits) is passed over with a note, as a link to it is.
  const waits = await build(copyOf(sample, (edit) => edit('site.json', (s) => { s.next_steps.case_studies = ['/case-studies/print-works-roof/', 'primary']; })));
  assert.ok(waits.warnings.some((w) => /next_steps\.case_studies names \/case-studies\/print-works-roof\/, which this build does not have/.test(w)));
  assert.deepEqual(stepsOf(waits, '/case-studies/'), ['/contact/']);
});

test('the brief changes it: its actions\' words, and what a thank-you page will not offer again', async () => {
  // A brief whose main action is the guide: after the guide, the main action is not offered.
  const guideFirst = await build(copyOf(sample, (edit) => {
    edit('brief.json', (b) => { b.goals.primary_action = { type: 'download', label: 'Get the checklist' }; b.goals.secondary_actions = [{ type: 'book_call', label: 'Talk to an assessor' }]; });
    edit('site.json', (s) => { s.actions = { primary: '/audit-checklist/', secondary: ['/contact/'] }; });
  }));
  assert.deepEqual(checkNextSteps(guideFirst.out).problems, []);
  assert.deepEqual(stepsOf(guideFirst, '/energy-audit/')[0], '/audit-checklist/');
  assert.match(pageOf(guideFirst, '/energy-audit/'), /<p class="actions next-step"><a class="btn " href="\/audit-checklist\/" data-action="primary"[^>]*>Get the checklist<\/a>/);
  assert.ok(!stepsOf(guideFirst, '/thanks/audit-checklist/').includes('/audit-checklist/'), 'after the guide, not the guide again, though it is the main action');
});

test('nothing about the visitor: every step is written into the page, with no query, script or handler', async () => {
  const b = await built(sample);
  for (const p of b.manifest.pages) {
    const html = read(b, p.file);
    for (const e of nextStepElements(html)) {
      assert.doesNotMatch(e.html, /<script\b|\son[a-z]+=/i, `${p.path}: a next-step element runs something`);
      for (const l of e.links) assert.ok(!l.href.includes('?') && !/^https?:/.test(l.href), `${p.path}: ${l.href}`);
    }
  }
  // The one line of script the steps add only shows what the page already holds.
  const client = fs.readFileSync(new URL('../core/foundation/forms/client.js', import.meta.url), 'utf8');
  assert.match(client, /const next = form\.querySelector\('\.lead-form__next'\);\n\s+if \(next\) next\.hidden = false;/);
  for (const f of ['../core/foundation/next-steps.js', '../core/blocks/next.js']) assert.doesNotMatch(fs.readFileSync(new URL(f, import.meta.url), 'utf8'), /localStorage|sessionStorage|document\.cookie|location\.search|URLSearchParams/, f);
});

test('site control sets the same kinds and the same steps as the generator reads', () => {
  assert.deepEqual(NEXT_KINDS, KINDS);
  assert.deepEqual(NEXT_WORDS, Object.keys(STEPS));
  assert.deepEqual(Object.values(STAGES).flat().sort(), [...KINDS].sort());
  const props = Object.keys(siteSchema.properties.next_steps.properties);
  assert.deepEqual(props.filter((k) => k !== 'services').sort(), [...KINDS].sort());
  const pattern = new RegExp(siteSchema.$defs.steps.items.pattern);
  for (const w of NEXT_WORDS) assert.match(w, pattern);
  for (const ok of ['/about/', '/case-studies/business-park-heating/']) assert.match(ok, pattern);
  for (const no of ['about', '/about', '//evil.example/', '/about/?from=x', 'https://evil.example/']) assert.doesNotMatch(no, pattern);
});

test('in a browser: a visitor sees the step, a sent form shows what comes next, and nothing is kept', { skip: browser.skip }, async (t) => {
  browser.need();
  const b = await built(sample);
  const server = await startServer({ dir: b.out });
  const chrome = await browser.chromium.launch();
  t.after(async () => { await chrome.close(); await server.close(); });
  const kept = async (context, page) => ({ cookies: (await context.cookies()).map((c) => c.name), local: await page.evaluate(() => Object.keys(localStorage)), session: await page.evaluate(() => Object.keys(sessionStorage)) });
  const nothing = { cookies: [], local: [], session: [] };
  for (const javaScriptEnabled of [true, false]) {
    const context = await chrome.newContext({ javaScriptEnabled });
    // The sample's counting tag lives on another host: answered here with an empty script.
    await context.route((u) => u.origin !== server.url, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}/insights/heat-pumps-for-small-offices/`);
    const box = page.locator('aside.next-step');
    assert.equal(await box.isVisible(), true);
    assert.deepEqual(await box.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href'))), ['/retrofit-plan/', '/contact/']);
    assert.equal(await page.locator('.lead-form__next').first().isVisible(), false, 'the form\'s next step waits until it is sent');

    await page.goto(`${server.url}/audit-checklist/`);
    const form = page.locator('form[data-lead-form]').first();
    await form.locator('input[name="name"]').fill('Ada Example');
    await form.locator('input[name="email"]').fill('ada@visitor.example');
    await page.waitForTimeout(1600); // a form filled faster than a person types is refused
    await form.locator('button[type="submit"]').click();
    if (javaScriptEnabled) {
      await form.locator('.lead-form__next').waitFor({ state: 'visible' });
      assert.deepEqual(await form.locator('.lead-form__next a').evaluateAll((as) => as.map((a) => a.getAttribute('href'))), ['/contact/', '/case-studies/'], 'after the guide, the call');
      assert.equal(new URL(page.url()).pathname, '/audit-checklist/');
    } else {
      await page.waitForURL((u) => u.pathname === '/thanks/audit-checklist/');
      assert.equal(new URL(page.url()).search, '', 'the thank-you page\'s address carries nothing of the visitor');
      assert.deepEqual(await page.locator('ul.next-step a').evaluateAll((as) => as.map((a) => a.getAttribute('href'))), ['/contact/', '/case-studies/', '/insights/', '/']);
    }
    assert.deepEqual(await kept(context, page), nothing, `${javaScriptEnabled ? 'with' : 'without'} scripts, nothing is kept in the browser`);
    assert.deepEqual(errors, []);
    await context.close();
  }
  // Every visitor is given the same page.
  const twice = await Promise.all([1, 2].map(() => fetch(`${server.url}/thanks/audit-checklist/`).then((r) => r.text())));
  assert.equal(twice[0], twice[1]);
});
