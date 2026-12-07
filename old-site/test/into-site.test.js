// The old site carried into a client's own site folder: its facts go in as words nobody has
// said yet, the client's own words win, its pages keep their addresses with links to them, and
// every old address gets its permanent redirect. Against the invented old site of the other
// tests; the client and their brief are invented too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveLegacySite } from './fixtures/legacy-site.js';
import { crawlSite } from '../src/crawl.js';
import { draftFacts, MARK } from '../src/facts.js';
import { foldIntoSite, mapIntoSite, SITE_INDEX } from '../src/into-site.js';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import { buildSite } from '../../core/build.js';
import { validate } from '../../core/foundation/load.js';

const BASE = fileURLToPath(new URL('../../test/fixtures/minimal-site/brief.json', import.meta.url));
let old, crawl, facts;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-site-into-'));
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

before(async () => {
  old = await serveLegacySite();
  crawl = await crawlSite({ start: `${old.url}/`, delayMs: 0 });
  facts = draftFacts(crawl);
});
after(async () => { await old?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// A client's brief as the chat leaves it: their name and line, what they sell, one line of proof
// they gave themselves, their old site's address, and nothing about prices or the founder.
export function clientBrief(currentSite) {
  const brief = JSON.parse(fs.readFileSync(BASE, 'utf8'));
  brief.brief_id = 'pellow-brook-chat';
  brief.company = { name: 'Pellow Brook Surveyors', one_liner: 'Building surveys for homes in Marlwick and the Vale.', current_site: currentSite };
  brief.offers = [
    { id: 'homebuyer-survey', name: 'Homebuyer survey', one_liner: 'A survey for a conventional house in reasonable condition.', priority: 1 },
    { id: 'building-survey', name: 'Building survey', one_liner: 'A full survey for an older or altered house.', priority: 2 },
    { id: 'party-wall-advice', name: 'Party wall advice', one_liner: 'Notices and awards when a neighbour builds.', priority: 3 },
  ];
  brief.proof = [{ id: 'p1', type: 'statistic', text: 'Over 4,000 surveys carried out for buyers, owners and housing associations.', may_show: 'yes' }];
  delete brief.buying;
  brief.content = { ...brief.content, home_sections: [{ type: 'hero', required: true }, { type: 'offers', required: true }, { type: 'cta_band', required: true }] };
  brief.provenance = { method: 'in_app_interview', created_at: '2026-12-07', test_data: true, note: 'Invented for a test: no client gave this brief.' };
  return brief;
}

export const SITE = (origin) => ({
  origin, email: 'info@pellowbrook-surveyors.example', updated: '2026-12-07',
  pages: [['homebuyer-survey', 'Homebuyer survey'], ['building-survey', 'Building survey'], ['party-wall-advice', 'Party wall advice']].map(([id, name]) => ({ path: `/${id}/`, nav: name, template: 'service', title: name, description: `${name} from Pellow Brook Surveyors.`, body: `${name}: what it covers, and what it costs to book.` })),
  article: { section: '/articles/', sectionTitle: 'Articles', sectionDescription: 'Advice from Pellow Brook Surveyors.', topic: { slug: 'advice', name: 'Advice', description: 'Advice for buyers of older houses.' }, slug: 'what-a-survey-tells-you', title: 'What a survey tells you', description: 'What a survey tells you about a house, and what it does not.', body: 'A survey tells you the condition of the house as the surveyor saw it on the day.' },
  about: { description: 'Who we are: a small surveying practice in Marlwick.', body: 'A small practice of surveyors who know the houses of the Vale.' },
  contact: { description: 'Call or email Pellow Brook Surveyors.', body: 'Call us, or write.' },
  home: '---\ntitle: Pellow Brook Surveyors\ndescription: Building surveys for homes in Marlwick and the Vale.\nupdated: 2026-12-07\nsections:\n  hero:\n    eyebrow: Pellow Brook Surveyors\n    headline: Know the house before you buy it\n    lead: Homebuyer surveys, building surveys and party wall advice.\n  offers:\n    heading: What we do\n  cta_band:\n    heading: Book a survey call\n    text: Tell us the address and we will reply.\n---\n',
});

test('the old site\'s facts go in as unconfirmed, with where each came from; the client\'s own words win', () => {
  const dir = path.join(tmp, 'folded');
  writeSite(dir, clientBrief(`${old.url}/`), SITE('https://www.pellowbrook-surveyors.example'));
  const out = foldIntoSite(dir, { crawl, facts, keep: 'all', today: '2026-12-07' });
  const brief = read(dir, 'brief.json');
  const settings = read(dir, 'site.json');
  assert.deepEqual(validate('brief.schema.json', brief, 'brief.json'), []);
  assert.deepEqual(validate('site.schema.json', settings, 'site.json'), []);
  // What the client said stays: their line, their offers, their proof line said once.
  assert.equal(brief.company.one_liner, 'Building surveys for homes in Marlwick and the Vale.');
  assert.deepEqual(brief.offers.map((o) => o.id), ['homebuyer-survey', 'building-survey', 'party-wall-advice']);
  assert.ok(out.kept.some((k) => k.field === '/company/one_liner') && out.kept.some((k) => k.field === '/offers'));
  assert.equal(brief.proof.filter((p) => /4,000 surveys/.test(p.text)).length, 1, 'a line the client gave is not added again');
  // What the client left empty is filled from the old site, and waits.
  assert.equal(brief.company.since, '1998');
  assert.equal(brief.company.based_in, 'Marlwick');
  assert.deepEqual(brief.company.person, { name: 'Ruth Calloway', job_title: 'Founder and chartered surveyor' });
  assert.equal(brief.buying.pricing.published, true);
  assert.equal(brief.buying.pricing.free_first, 'The first phone call is free.');
  assert.equal(brief.buying.contact.phone, '+441632960418');
  const waiting = settings.unconfirmed.filter((e) => e.id.startsWith('old-site-'));
  const field = (f) => waiting.find((e) => e.field === f);
  for (const f of ['/company/since', '/company/based_in', '/company/legal_name', '/company/person', '/buying/pricing/line', '/buying/pricing/free_first', '/buying/first_steps', '/buying/contact/email', '/buying/contact/phone', '/buying/contact/reply_time']) {
    const e = field(f);
    assert.ok(e, `${f} waits`);
    assert.ok(e.source.startsWith(old.url), `${f} names the page it came from`);
    assert.ok(e.note.startsWith(MARK));
  }
  assert.deepEqual(field('/company/person').words, ['Ruth Calloway']);
  // Proof from the old site: confirm_first, with its page.
  const drawn = brief.proof.filter((p) => p.id.startsWith('os-p'));
  assert.ok(drawn.length >= 3);
  for (const p of drawn) {
    assert.equal(p.may_show, 'confirm_first');
    assert.ok(p.source_url.startsWith(old.url) && p.note.startsWith('From the old site'));
  }
  assert.ok(brief.provenance.sources.some((s) => /waiting for the client to confirm/.test(s.what)));
  // The old pages: the articles, and the other pages at their old addresses, listed and linked.
  assert.equal(out.carried.articles.length, 3);
  const kept = out.carried.pages.map((p) => p.path).sort();
  for (const p of ['/how-it-works/', '/testimonials/']) assert.ok(kept.includes(p), `${p} is carried (${kept.join(', ')})`);
  assert.ok(!kept.includes('/about-us/') && !kept.includes('/team/'), 'the about pages map onto the new about page');
  assert.equal(out.siteIndex, kept.length);
  // The site index: its opening words here, its list the core's, at each build (core 0.20.0).
  const index = fs.readFileSync(path.join(dir, 'content/pages/site-index.md'), 'utf8');
  assert.match(index, /^template: page$/m);
  assert.equal(settings.site_index, SITE_INDEX);
  assert.deepEqual(settings.footer.columns.at(-1), { title: 'More', links: [{ label: 'Every page', href: SITE_INDEX }] });
  // Folded twice, the same: nothing is added again.
  const again = foldIntoSite(dir, { crawl, facts, keep: 'all', today: '2026-12-07' });
  assert.equal(again.added.length, 0, JSON.stringify(again.added));
  assert.deepEqual(read(dir, 'site.json').unconfirmed.map((e) => e.id).sort(), settings.unconfirmed.map((e) => e.id).sort());
});

test('every old address gets its permanent redirect, checked against the site served here; no kept page is an orphan', async () => {
  const dir = path.join(tmp, 'mapped');
  writeSite(dir, clientBrief(`${old.url}/`), SITE('https://www.pellowbrook-surveyors.example'));
  const folded = foldIntoSite(dir, { crawl, facts, keep: 'all', today: '2026-12-07' });
  const mapped = await mapIntoSite(dir, crawl);
  assert.deepEqual(mapped.checks.wrong, []);
  assert.equal(mapped.checks.ok, mapped.checks.asked);
  const settings = read(dir, 'site.json');
  assert.ok(settings.redirects.length >= 15, `${settings.redirects.length} rules`);
  assert.ok(settings.redirects.every((r) => r.status === 301));
  const to = (from) => settings.redirects.find((r) => r.from === from)?.to;
  assert.equal(to('/how-it-works.html'), '/how-it-works/', 'a kept page keeps its address, without the old ending');
  assert.equal(to('/prices.html'), '/contact/', 'a page of prices too short to carry goes where the prices are now');
  assert.equal(to('/news/2019/03/damp-myths.html'), '/articles/damp-myths/');
  assert.equal(to('/team.php'), '/about/');
  // Mapped again with the rules it wrote: the same rules, none twice.
  const again = await mapIntoSite(dir, crawl, { previous: mapped.rules });
  assert.deepEqual(again.checks.wrong, []);
  assert.equal(read(dir, 'site.json').redirects.length, settings.redirects.length);
  // A draft: every carried page is built, and reached from the site index, which every page's footer links.
  const out = path.join(tmp, 'mapped-built');
  const draft = await buildSite({ siteDir: dir, outDir: out, draft: true, quiet: true });
  const html = (p) => fs.readFileSync(path.join(out, 'public', p, 'index.html'), 'utf8');
  for (const p of folded.carried.pages) assert.match(html(SITE_INDEX), new RegExp(`href="${p.path}"`), `${p.path} is linked`);
  assert.match(html('/'), new RegExp(`href="${SITE_INDEX}"`));
  // Every page of the site, carried or not, is reached by a link from the home page.
  assert.deepEqual(draft.warnings.filter((w) => /^no link leads to/.test(w)), [], draft.warnings.join(' | '));
  const linkedTo = new Set(draft.pages.flatMap((p) => [...p.html.matchAll(/<a\b[^>]*\shref="([^"#?]*)/g)].filter(() => p.path !== '/404/').map(([, h]) => h)));
  const section = settings.articles?.path || '/articles/';
  const carriedPaths = [...folded.carried.pages.map((p) => p.path), ...folded.carried.articles.map((a) => `${section}${a.slug}/`)];
  assert.equal(carriedPaths.length, folded.carried.pages.length + folded.carried.articles.length);
  for (const p of carriedPaths) assert.ok(linkedTo.has(p), `${p} has an internal link`);
  assert.match(fs.readFileSync(path.join(out, 'public', '_redirects'), 'utf8'), /^\/how-it-works\.html \/how-it-works\/ 301$/m);
  // A build to publish stops while the old site's facts wait.
  await assert.rejects(buildSite({ siteDir: dir, outDir: path.join(tmp, 'mapped-publish'), quiet: true }), (e) => /waits to be confirmed|unconfirmed/.test((e.problems || [e.message]).join('\n')));
});

// The client's own line of proof, cleared to show, gives the year the old site gives. The year
// drafted into the brief waits, but the client's line that says it is no unconfirmed fact: once
// the client has answered the rest, the build to publish goes through and shows their line.
test('a year the client\'s cleared line also gives stops no build to publish; a year no line gives still does', async () => {
  const dir = path.join(tmp, 'cleared-year');
  const brief = clientBrief(`${old.url}/`);
  brief.proof.push({ id: 'p2', type: 'years_in_business', text: 'Trading since 1998', may_show: 'yes' });
  brief.content.home_sections.splice(1, 0, { type: 'proof_bar', required: true });
  for (const d of brief.directions) d.section_order = ['hero', 'proof_bar', ...d.section_order.slice(1)];
  writeSite(dir, brief, SITE('https://www.pellowbrook-surveyors.example'));
  fs.writeFileSync(path.join(dir, 'content', 'home.md'), fs.readFileSync(path.join(dir, 'content', 'home.md'), 'utf8').replace('  cta_band:', '  proof_bar:\n    heading: Why buyers ask us first\n  cta_band:'));
  foldIntoSite(dir, { crawl, facts, keep: 'none', today: '2026-12-07' });
  const since = read(dir, 'site.json').unconfirmed.find((e) => e.field === '/company/since');
  assert.deepEqual(since.words, ['1998'], 'the year waits, as drafted');
  // The client answers every other drafted fact: those entries and the old site's lines go.
  const answered = (keep) => {
    const s = read(dir, 'site.json');
    s.unconfirmed = s.unconfirmed.filter((e) => e.id === keep);
    fs.writeFileSync(path.join(dir, 'site.json'), `${JSON.stringify(s, null, 2)}\n`);
    const b = read(dir, 'brief.json');
    b.proof = b.proof.filter((p) => !p.id.startsWith('os-p'));
    fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(b, null, 2)}\n`);
  };
  answered(since.id);
  const out = path.join(tmp, 'cleared-year-publish');
  const b = await buildSite({ siteDir: dir, outDir: out, quiet: true });
  assert.match(fs.readFileSync(path.join(out, 'public', 'index.html'), 'utf8'), /Trading since 1998/);
  assert.deepEqual(b.manifest.unconfirmed.watched.find((w) => w.id === since.id).figures_cleared_by_proof, ['p2']);
  // Without the client's line, the drafted year is theirs to confirm, and the build to publish
  // stops where a page states it.
  const b2 = read(dir, 'brief.json');
  b2.proof = b2.proof.filter((p) => p.id !== 'p2');
  b2.content.home_sections = b2.content.home_sections.filter((s) => s.type !== 'proof_bar');
  for (const d of b2.directions) d.section_order = d.section_order.filter((t) => t !== 'proof_bar');
  fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(b2, null, 2)}\n`);
  fs.appendFileSync(path.join(dir, 'content', 'pages', 'about.md'), '\nWe have surveyed homes in the Vale since 1998.\n');
  await assert.rejects(buildSite({ siteDir: dir, outDir: path.join(tmp, 'cleared-year-stop'), quiet: true }), (e) => new RegExp(`"${since.id}" in site\\.json's list of what is unconfirmed holds, which waits to be confirmed: "1998"`).test((e.problems || [e.message]).join('\n')));
});

// The year the old site gives is the year the client's own line of proof gives, cleared to show.
// The fact still fills the place in the brief, and the entry stays (so that it waits again the
// day that line does), but the report names the line that states it: the review then shows it as
// confirmed by the client's own words instead of asking them to confirm what they told us.
test('a drafted fact the client\'s cleared line states: the report names that line; one no line states still waits', () => {
  const dir = path.join(tmp, 'stated-by-proof');
  const brief = clientBrief(`${old.url}/`);
  brief.proof.push({ id: 'p2', type: 'years_in_business', text: 'Trading since 1998', may_show: 'yes' });
  writeSite(dir, brief, SITE('https://www.pellowbrook-surveyors.example'));
  const out = foldIntoSite(dir, { crawl, facts, keep: 'none', today: '2026-12-07' });
  const at = (field) => out.added.find((a) => a.field === field);
  // The drafted year: in the brief, in the list, and the client's own line states it.
  assert.equal(read(dir, 'brief.json').company.since, '1998');
  assert.deepEqual(at('/company/since').stated_by, ['p2']);
  assert.ok(read(dir, 'site.json').unconfirmed.some((e) => e.field === '/company/since'), 'the entry stays, for the day their line waits again');
  // Everything else the old site gave is still theirs to answer.
  const asked = out.added.filter((a) => !a.stated_by).map((a) => a.field);
  assert.ok(asked.includes('/company/based_in') && asked.includes('/buying/contact/phone'), asked.join(', '));
  assert.equal(out.added.filter((a) => a.stated_by).length, 1);
  // Where it came from says which of the two it is, by page.
  const sources = read(dir, 'brief.json').provenance.sources.filter((s) => s.url.startsWith(old.url));
  assert.ok(sources.some((s) => /stated already in the client's own proof, cleared to show: \/company\/since/.test(s.what)), JSON.stringify(sources));
  assert.ok(sources.some((s) => /waiting for the client to confirm/.test(s.what)));
  // Without their line, the same year is theirs to confirm: nothing is stated for them.
  const plain = path.join(tmp, 'stated-by-nothing');
  writeSite(plain, clientBrief(`${old.url}/`), SITE('https://www.pellowbrook-surveyors.example'));
  const bare = foldIntoSite(plain, { crawl, facts, keep: 'none', today: '2026-12-07' });
  assert.equal(bare.added.find((a) => a.field === '/company/since').stated_by, undefined);
  assert.deepEqual(bare.added.filter((a) => a.stated_by), []);
});
