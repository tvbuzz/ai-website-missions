// The tool against an invented old site with right answers written down: what it reads, the
// facts it drafts, what the confirm step lets into a brief, and where each old address goes on a
// new site built from that brief by the generator, checked by serving the new site here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveLegacySite } from './fixtures/legacy-site.js';
import { crawlSite } from '../src/crawl.js';
import { readPage, cfDecode } from '../src/html.js';
import { draftFacts, MARK } from '../src/facts.js';
import { confirmFacts, checkParts } from '../src/confirm.js';
import { readNewSite, mapAddresses, checkRedirects } from '../src/map.js';
import { carryArticles } from '../src/carry.js';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import { buildSite } from '../../core/build.js';

const BASE = fileURLToPath(new URL('../../test/fixtures/minimal-site/brief.json', import.meta.url));
let old, crawl, facts, confirmed, site, map;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-site-test-'));

before(async () => {
  old = await serveLegacySite();
  crawl = await crawlSite({ start: `${old.url}/`, delayMs: 0 });
  facts = draftFacts(crawl);
});
after(async () => { await old?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the crawl finds every address of the old site, as the site gives it, and asks for each once', () => {
  const known = new Set(crawl.addresses.map((a) => a.path));
  for (const p of ['/', '/index.php', '/index.php?page=about', '/about-us/', '/about-us.html', '/print.php?page=about', '/team.php', '/Services/Homebuyer-Survey.html', '/services/asbestos.html', '/services/surveys-for-landlords.html', '/old-prices.php', '/news/?p=2', '/news/feed/', '/downloads/survey-sample-report.pdf', '/search.php?q=damp', '/cgi-bin/calendar.pl?month=2019-03']) assert.ok(known.has(p), `${p} was not found`);
  assert.equal(crawl.addresses.find((a) => a.path === '/cgi-bin/calendar.pl?month=2019-03').skipped, 'robots');
  assert.ok(!old.hits.some((h) => h.startsWith('/cgi-bin/')), 'an address robots.txt keeps out was asked for');
  const pages = old.hits.filter((h) => !['/robots.txt', '/sitemap.xml'].includes(h));
  assert.equal(new Set(pages).size, pages.length, 'an address was asked for twice');
  assert.equal(crawl.addresses.find((a) => a.path === '/about-us.html').redirect.to, '/about-us/');
  assert.equal(crawl.addresses.find((a) => a.path === '/services/asbestos.html').status, 404);
  const twins = crawl.addresses.filter((a) => a.hash && a.hash === crawl.addresses.find((b) => b.path === '/services/homebuyer-survey.html').hash);
  assert.deepEqual(twins.map((a) => a.path).sort(), ['/Services/Homebuyer-Survey.html', '/services/homebuyer-survey.html']);
});

test('addresses hidden by the host\'s email protection are read back', () => {
  // The host's code: a key byte, then each byte of the address XOR'd with it.
  const hide = (s, key = 0x5c) => [key, ...Buffer.from(s)].map((b, i) => (i ? b ^ key : b).toString(16).padStart(2, '0')).join('');
  const code = hide('info@pellowbrook-surveyors.example');
  assert.equal(cfDecode(code), 'info@pellowbrook-surveyors.example');
  const p = readPage(`<p>Write to <a href="/cdn-cgi/l/email-protection#${hide('info@pellowbrook-surveyors.example', 0x21)}"><span class="__cf_email__" data-cfemail="${code}">[email&#160;protected]</span></a>.</p>`, 'https://x.example/');
  assert.equal(p.blocks[0].text, 'Write to info@pellowbrook-surveyors.example.');
  assert.equal(p.links[0].href, 'mailto:info@pellowbrook-surveyors.example');
});

test('the facts are drawn from the old site\'s own words, each marked to confirm, and fit the brief\'s format', () => {
  const v = (ptr) => facts.facts.filter((f) => f.pointer === ptr).map((f) => f.value);
  assert.deepEqual(v('/company/name'), ['Pellow Brook Surveyors']);
  assert.deepEqual(v('/company/legal_name'), ['Pellow Brook Surveyors Ltd']);
  assert.deepEqual(v('/company/one_liner'), ['Chartered building surveyors in Marlwick: homebuyer surveys, building surveys and party wall advice for homes across the Vale.']);
  assert.deepEqual(v('/company/description'), ['Who we are: a three-person surveying practice in Marlwick, founded in 1998.']);
  assert.deepEqual(v('/company/based_in'), ['Marlwick']);
  assert.deepEqual(v('/company/since'), ['1998']);
  assert.deepEqual(v('/company/language'), ['en-GB']);
  assert.deepEqual(v('/company/profiles/-'), ['https://www.linkedin.com/company/pellow-brook-surveyors-invented'], 'a share button is not a profile');
  assert.deepEqual(v('/company/person'), [{ name: 'Ruth Calloway', job_title: 'Founder and chartered surveyor' }]);
  assert.deepEqual(v('/offers/-').map((o) => o.name).sort(), ['Building survey', 'Homebuyer survey', 'Party wall advice'], 'the landlords\' page that nothing links to is not an offer');
  assert.deepEqual(v('/buying/pricing/published'), [true]);
  assert.match(v('/buying/pricing/line')[0], /Homebuyer survey: from £450; Building survey: from £750; Party wall advice: £120 an hour/);
  assert.deepEqual(v('/buying/pricing/free_first'), ['The first phone call is free.']);
  const steps = v('/buying/first_steps')[0];
  assert.equal(steps.length, 4);
  assert.deepEqual(steps.map((s) => s.takes ?? null), [null, 'within one working day', 'two to four hours', 'within five working days of the visit']);
  assert.deepEqual(v('/buying/contact/email'), ['info@pellowbrook-surveyors.example']);
  assert.deepEqual(v('/buying/contact/phone'), ['+441632960418']);
  assert.deepEqual(v('/buying/contact/reply_time'), ['within two working days']);
  const proof = v('/proof/-');
  assert.deepEqual(proof.map((p) => p.type).sort(), ['certification', 'statistic', 'statistic', 'testimonial', 'testimonial']);
  assert.ok(proof.every((p) => p.may_show === 'confirm_first'), 'proof drawn from a site waits for the client');
  assert.ok(proof.some((p) => /4,000 surveys/.test(p.text)));
  // A figure in a short line of its own, as a row of figures shows it; a line with no figure is not one.
  assert.ok(proof.some((p) => p.text === '98% of reports sent within 5 working days'));
  assert.ok(!proof.some((p) => /hidden extras/.test(p.text)));
  assert.deepEqual(facts.people.map((p) => p.name), ['Ruth Calloway', 'Dev Lindqvist', 'Ana Moreno']);
  assert.deepEqual(facts.missing, []);
  for (const f of facts.facts) {
    assert.equal(f.mark, MARK);
    assert.ok(f.from.url.startsWith(old.url) && f.from.words, `${f.pointer} names no page and words`);
  }
  assert.ok(!('taste' in facts.draft), 'taste is not drawn');
  assert.deepEqual(checkParts(facts.draft), []);
});

test('a site with no prices, but a question about them answered, gives how a price is reached', () => {
  // An invented site with no prices page: one page answers how its price is set, for one kind of buyer.
  const page = (p, title, blocks) => ({ path: p, status: 200, type: 'text/html', title, description: '', blocks, headings: blocks.filter((b) => /^h\d$/.test(b.tag)).map((b) => ({ level: Number(b.tag[1]), text: b.text })), links: [], images: [], jsonld: [], meta: {}, lang: 'en', found: ['link'] });
  const crawl = { site: { home: 'https://tidewater-analytics.example/', origin: 'https://tidewater-analytics.example', hosts: ['tidewater-analytics.example'] }, endedAt: '2026-12-07T00:00:00Z', sitemap: { entries: 0 }, addresses: [
    page('/', 'Tidewater Analytics', [{ tag: 'h1', text: 'Measure what works', zone: 'main' }, { tag: 'p', text: 'Tidewater Analytics measures marketing for mid-sized retailers across every channel they buy.', zone: 'main' }]),
    page('/agencies/', 'For agencies - Tidewater Analytics', [{ tag: 'h1', text: 'For agencies', zone: 'main' }, { tag: 'summary', text: 'How is agency pricing structured?', zone: 'main' }, { tag: 'p', text: 'Per brand, by the month. The rate falls as you add brands.', zone: 'main' }]),
  ] };
  const facts = draftFacts(crawl);
  const at = (ptr) => facts.facts.find((f) => f.pointer === ptr);
  assert.equal(at('/buying/pricing/published').value, false, 'no figure is given, so nothing is published');
  assert.equal(at('/buying/pricing/line').value, 'Per brand, by the month.');
  assert.match(at('/buying/pricing/line').note, /agencies\/ only/, 'the note says which buyers the page speaks to');
  assert.ok(!facts.missing.includes('/buying/pricing'));
});

test('only what someone confirms or corrects goes into the brief, as their word', () => {
  const id = (ptr) => facts.facts.find((f) => f.pointer === ptr).id;
  const partial = confirmFacts(facts, { [id('/company/name')]: 'confirm', [id('/company/one_liner')]: { correct: 'Building surveys in Marlwick.' }, [id('/buying/contact/phone')]: 'drop' }, { by: 's1', at: '2026-12-07' });
  assert.deepEqual(partial.parts.company, { name: 'Pellow Brook Surveyors', one_liner: 'Building surveys in Marlwick.' });
  assert.equal(partial.dropped.length, 1);
  assert.equal(partial.open.length, facts.facts.length - 3, 'an unanswered fact is left out, never taken as a yes');
  assert.ok(!partial.parts.buying);
  // Everything confirmed, as the test's invented owner would: proof may then be shown, signed.
  confirmed = confirmFacts(facts, Object.fromEntries(facts.facts.map((f) => [f.id, 'confirm'])), { by: 's1', at: '2026-12-07' });
  assert.deepEqual(confirmed.problems, []);
  assert.ok(confirmed.parts.proof.every((p) => p.may_show === 'yes' && p.confirmed_by === 's1' && p.confirmed_at === '2026-12-07'));
});

// The new site: the confirmed facts in an invented test brief, the old site's words, and new
// addresses that differ from the old ones, as a move usually makes them.
async function newSite() {
  const brief = JSON.parse(fs.readFileSync(BASE, 'utf8'));
  Object.assign(brief, { brief_id: 'pellow-brook-test', company: confirmed.parts.company, offers: confirmed.parts.offers, buying: confirmed.parts.buying, proof: confirmed.parts.proof });
  brief.provenance = { ...brief.provenance, note: 'Invented: the old site and the person who confirmed its facts are made up for this test.', sources: confirmed.sources.map((s) => ({ ...s, url: s.url.replace(old.url, 'https://pellowbrook-surveyors.example') })) };
  brief.content = { ...brief.content, home_sections: [{ type: 'hero', required: true }, { type: 'offers', required: true }, { type: 'cta_band', required: true }] };
  const offer = (id) => brief.offers.find((o) => o.id === id);
  const SITE = {
    origin: 'https://pellowbrook-surveyors.example', email: 'info@pellowbrook-surveyors.example', updated: '2026-12-07',
    pages: ['homebuyer-survey', 'building-survey', 'party-wall-advice'].map((id) => ({ path: `/${id}/`, nav: offer(id).name, template: 'service', title: offer(id).name, description: offer(id).one_liner, body: offer(id).one_liner })),
    article: { section: '/articles/', sectionTitle: 'Articles', sectionDescription: 'Advice from Pellow Brook Surveyors.', topic: { slug: 'advice', name: 'Advice', description: 'Advice for buyers and owners of older houses.' }, slug: 'placeholder', title: 'Placeholder', description: 'Replaced by the old articles.', body: 'Replaced.' },
    about: { description: 'Who we are: a three-person surveying practice in Marlwick.', body: 'A small practice of three: two surveyors and an office manager.' },
    contact: { description: 'Call or email Pellow Brook Surveyors.', body: 'Call us, or write.' },
    home: '---\ntitle: Pellow Brook Surveyors\ndescription: Building surveys in Marlwick.\nupdated: 2026-12-07\nsections:\n  hero:\n    eyebrow: Pellow Brook Surveyors\n    headline: Know the house before you buy it\n    lead: Homebuyer surveys, building surveys and party wall advice in Marlwick.\n  offers:\n    heading: What we do\n  cta_band:\n    heading: Book a survey call\n    text: Tell us the address and we will reply.\n---\n',
  };
  const dir = path.join(tmp, 'site');
  writeSite(dir, brief, SITE);
  fs.rmSync(path.join(dir, 'content', 'articles'), { recursive: true, force: true });
  const carried = carryArticles(crawl, dir, { topic: 'advice' });
  assert.equal(carried.carried.length, 3, JSON.stringify(carried.skipped));
  await buildSite({ siteDir: dir, outDir: path.join(tmp, 'built'), quiet: true });
  return readNewSite(path.join(tmp, 'built'));
}

// Where each old address goes: [old address, what it gets, where it lands].
const RIGHT = [
  ['/', 'same', '/'],
  ['/index.php', 'page', '/'],
  ['/index.php?page=about', 'collapsed', '/'],
  ['/index.php?page=contact', 'collapsed', '/'],
  ['/index.php?page=services', 'home', '/'],
  ['/about-us/', 'page', '/about/'],
  ['/about-us.html', 'page', '/about/'],
  ['/print.php?page=about', 'page', '/about/'],
  ['/team.php', 'page', '/about/'],
  ['/services/homebuyer-survey.html', 'page', '/homebuyer-survey/'],
  ['/Services/Homebuyer-Survey.html', 'page', '/homebuyer-survey/'],
  ['/services/building-survey.html', 'page', '/building-survey/'],
  ['/services/party-wall.html', 'page', '/party-wall-advice/'],
  ['/services/asbestos.html', 'gone', null],
  ['/services/surveys-for-landlords.html', 'home', '/'],
  ['/prices.html', 'page', '/contact/'],
  ['/old-prices.php', 'page', '/contact/'],
  ['/how-it-works.html', 'page', '/contact/'],
  ['/news/', 'page', '/articles/'],
  ['/news/?p=2', 'page', '/articles/'],
  ['/news/2019/03/damp-myths.html', 'page', '/articles/damp-myths/'],
  ['/news/2019/07/japanese-knotweed.html', 'page', '/articles/japanese-knotweed/'],
  ['/news/2021/01/survey-levels-explained.html', 'page', '/articles/survey-levels-explained/'],
  ['/news/category/advice/', 'page', '/articles/topics/advice/'],
  ['/news/feed/', 'page', '/feed.xml'],
  ['/downloads/survey-sample-report.pdf', 'home', '/'],
  ['/testimonials.html', 'home', '/'],
  ['/gallery/', 'home', '/'],
  ['/links.html', 'home', '/'],
  ['/privacy.html', 'page', '/privacy/'],
  ['/login.php', 'gone', null],
  ['/search.php', 'gone', null],
  ['/search.php?q=damp', 'gone', null],
  ['/cgi-bin/calendar.pl?month=2019-03', 'gone', null],
];

test('every old address goes where the right answers say, and the new site, served here, answers so', async () => {
  site = await newSite();
  map = mapAddresses(crawl, site);
  const got = new Map(map.addresses.map((r) => [r.old, r]));
  const wrong = [];
  for (const [o, cat, to] of RIGHT) {
    const r = got.get(o);
    if (!r) { wrong.push(`${o}: not in the map`); continue; }
    if (r.category !== cat || (r.served ?? null) !== to) wrong.push(`${o}: got ${r.category} ${r.served}, want ${cat} ${to}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(map.addresses.length, RIGHT.length, 'an address the answers do not list');
  assert.equal(got.get('/index.php?page=about').wanted, '/about/', 'the map says where a collapsed address would rather go');
  // The rules: one per path, permanent, none in front of a page of the new site, none chained.
  const pages = new Set([...site.files]);
  for (const r of map.redirects) {
    assert.equal(r.status, 301);
    assert.ok(!pages.has(r.from), `${r.from} hides a page of the new site`);
    assert.ok(!map.redirects.some((x) => x.from === r.to), `${r.from} leads to another rule`);
    assert.match(r.from, /^\/[A-Za-z0-9/_.~*:%-]*$/);
  }
  assert.equal(new Set(map.redirects.map((r) => r.from)).size, map.redirects.length);
  const checks = await checkRedirects(map, site);
  assert.deepEqual(checks.wrong, []);
  assert.equal(checks.ok, checks.asked);
});

test('a rule is never written for the form\'s path, nor for an address the redirect file cannot hold', () => {
  const fake = { site: { home: 'https://x.example/', origin: 'https://x.example' }, addresses: [
    { path: '/', status: 200, type: 'text/html', hash: 'h', title: 'Home', found: ['start'] },
    { path: '/api/lead', status: 200, type: 'text/html', hash: 'a', title: 'Old form', found: ['link'] },
    { path: '/a(b)', status: 200, type: 'text/html', hash: 'b', title: 'Odd', found: ['link'] },
  ] };
  const m = mapAddresses(fake, { pages: [{ path: '/', kind: 'home', title: 'Home' }], files: new Set(['/', '/index.html']), redirects: [], formPath: '/api/lead', feed: null });
  assert.deepEqual(m.redirects, []);
  assert.deepEqual(m.addresses.filter((r) => r.category === 'unruled').map((r) => r.old).sort(), ['/a(b)', '/api/lead']);
});
