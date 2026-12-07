// The design range: what a direction's settings mean for structure, beyond colour and type.
// One brief, three directions: they have to differ in their first screen, their inside pages
// and the arrangement of their lists, and still be one site's words, one set of building
// blocks, and one rule for what nobody has confirmed. Every company and figure here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildSite } from '../core/index.js';
import { structureOf, FIRST_SCREENS, ARRANGEMENTS, LOOK_OF_SCREEN } from '../core/theme/structure.js';
import { defaultPrimary, completePalette, contrast } from '../core/theme/colour.js';
import { numeral } from '../core/blocks/sections.js';
import { firstScreenFor } from '../core/blocks/hero.js';
import { root, sample, tmp, built, copyOf, read, browserTests } from './helpers.js';

const { chromium, skip, need } = browserTests();

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('range'), quiet: true, ...options });
const stopped = async (dir, options = {}) => {
  try { await build(dir, options); } catch (e) { return e.problems ? e.problems.join('\n') : String(e.stack); }
  return null;
};
const three = () => Promise.all(['d1', 'd2', 'd3'].map((direction) => built(sample, { direction })));
const section = (pageHtml, type) => (pageHtml.match(new RegExp(`<section[^>]*data-section="${type}"[\\s\\S]*?</section>`)) || [''])[0];
const headerOf = (pageHtml) => pageHtml.match(/<header class="site-header[\s\S]*?<\/header>/)[0];
const mainOf = (pageHtml) => pageHtml.match(/<main[\s\S]*<\/main>/)[0];
const bodyOf = (pageHtml) => pageHtml.slice(pageHtml.indexOf('<body'));
const graphOf = (pageHtml) => pageHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];
const SPAN = '<span class="to-confirm">to confirm</span>';
// A copy of the sample in which one direction has other settings (and, with `more`, other content).
const withSettings = (id, settings, more) => copyOf(sample, (edit, dir) => {
  edit('brief.json', (b) => { Object.assign(b.directions.find((d) => d.id === id).settings, settings); });
  more?.(edit, dir);
});
const after = (line, more) => (t) => { assert.ok(t.includes(line), `the sample still has the line "${line}"`); return t.replace(line, `${line}\n${more}`); };
// The sample with no case study at all: its pages, its menu entry, and the first screen's figures.
const noCases = (edit, dir) => {
  fs.rmSync(path.join(dir, 'content/pages/case-studies'), { recursive: true });
  fs.rmSync(path.join(dir, 'content/pages/case-studies.md'));
  edit('site.json', (s) => { s.navigation = s.navigation.filter((n) => n.href !== '/case-studies/'); });
  edit('content/home.md', (t) => { const out = t.replace(/    stats:\n(      .*\n)+?  proof_bar:/, '  proof_bar:'); assert.notEqual(out, t); return out; });
};

// ---------------------------------------------------------------------------
// What the settings mean: the structure of a direction.
// ---------------------------------------------------------------------------

const HEROES = ['statement', 'split_media', 'data_led', 'editorial_lead', 'proof_led'];
const GRIDS = ['cards', 'ruled_columns', 'single_column', 'asymmetric'];

test('each first-screen setting is a family of its own: its first screen, its inside pages', () => {
  const of = (hero, more = {}) => structureOf({ '/taste/layout/hero': hero, ...more }, {});
  const families = HEROES.map((h) => of(h).family);
  assert.deepEqual(families, ['statement', 'showcase', 'figures', 'journal', 'evidence']);
  assert.equal(new Set(HEROES.map((h) => of(h).inside)).size, 5, 'five layouts of an inside page');
  for (const h of HEROES) for (const first of of(h).firstScreen) assert.ok(FIRST_SCREENS[h].includes(first), `${h} leads to ${first}`);
  // Any two directions that differ in their first-screen setting (the token table makes every
  // pair shown together differ in it) differ in first screen and in inside pages, whatever else they set.
  for (const a of HEROES) for (const b of HEROES) {
    if (a === b) continue;
    for (const grid of GRIDS) {
      const x = of(a, { '/taste/layout/grid': grid }), y = of(b, { '/taste/layout/grid': grid });
      assert.notEqual(x.inside, y.inside);
      assert.ok(!x.firstScreen.some((v) => y.firstScreen.includes(v)), `${a} and ${b} share no first screen`);
    }
  }
  // An unknown or missing setting is the plainest structure, never a fault.
  assert.equal(structureOf().family, 'statement');
  assert.deepEqual(structureOf().firstScreen, ['statement']);
  assert.equal(structureOf().inside, 'centred');
  assert.equal(structureOf({ '/taste/layout/hero': 'a first screen of a later table' }).header, 'full');
});

test('every first screen and every arrangement the blocks can draw is reached by some settings', () => {
  const seen = { firstScreen: new Set(), header: new Set(), offers: new Set(), cases: new Set(), method: new Set(), insights: new Set(), proofBar: new Set(), inside: new Set() };
  for (const hero of HEROES) for (const grid of GRIDS) for (const density of ['compact', 'airy']) for (const align of ['left', 'centre']) for (const nav of ['full', 'minimal']) {
    for (const pictures of [0, 2]) {
      const s = structureOf({ '/taste/layout/hero': hero, '/taste/layout/grid': grid, '/taste/density': density, '/taste/layout/align': align, '/taste/layout/nav': nav }, { media_slots_per_page: pictures });
      for (const v of s.firstScreen) seen.firstScreen.add(v);
      for (const k of Object.keys(ARRANGEMENTS)) seen[k].add(s[k]);
    }
  }
  assert.deepEqual([...seen.firstScreen].sort(), Object.values(FIRST_SCREENS).flat().sort(), 'fourteen first screens');
  assert.equal(seen.firstScreen.size, 14);
  for (const [k, all] of Object.entries(ARRANGEMENTS)) assert.deepEqual([...seen[k]].sort(), [...all].sort(), k);
  // Small labels are in capitals only where the brief sets its headings in capitals.
  assert.equal(structureOf({ '/taste/type/heading_case': 'upper' }).vars['--label-case'], 'uppercase');
  assert.equal(structureOf({ '/taste/type/heading_case': 'sentence' }).vars['--label-case'], 'none');
});

test('the same sample brief builds three directions that differ in first screen, inside pages and arrangement', async () => {
  const [d1, d2, d3] = await three();
  const s = [d1, d2, d3].map((b) => b.manifest.theme.structure);
  assert.deepEqual(s.map((x) => x.first_screen), ['panel', 'split', 'front']);
  assert.deepEqual(s.map((x) => x.inside), ['figures', 'split', 'journal']);
  assert.deepEqual(s.map((x) => x.header), ['full', 'full', 'masthead']);
  for (const k of ['offers', 'cases', 'method', 'insights']) assert.equal(new Set(s.map((x) => x[k])).size, 3, `three arrangements of ${k}: ${s.map((x) => x[k])}`);
  // On the page: the first screen, and the body's class, say which.
  const first = (b) => read(b, 'index.html').match(/class="hero hero--[a-z-]+ fs-([a-z-]+)/)[1];
  assert.deepEqual([d1, d2, d3].map(first), ['panel', 'split', 'front']);
  const family = (b) => read(b, 'energy-audit/index.html').match(/<body class="[^"]*struct-([a-z]+)/)[1];
  assert.deepEqual([d1, d2, d3].map(family), ['figures', 'showcase', 'journal']);
  // And they are still one site: the same pages at the same addresses, the same feeds.
  assert.deepEqual(d2.manifest.pages.map((p) => p.path), d1.manifest.pages.map((p) => p.path));
  assert.deepEqual(d3.manifest.pages.map((p) => p.path), d1.manifest.pages.map((p) => p.path));
  for (const f of ['feed.xml', 'feed.json', 'sitemap.xml']) assert.equal(read(d2, f), read(d1, f), f);
});

// ---------------------------------------------------------------------------
// The first screens.
// ---------------------------------------------------------------------------

const FIRSTS = [
  // name, direction, settings, content change, what the first screen holds
  ['statement-drawing', 'd1', { '/taste/layout/hero': 'statement' }, null, /<section class="hero hero--statement fs-statement-drawing hero--has-side[^>]*>[\s\S]*<figure class="hero__media hero__media--drawing"><img[^>]* alt="An assessor/],
  ['statement', 'd1', { '/taste/layout/hero': 'statement' }, (edit) => edit('content/home.md', (t) => t.replace(/    image:\n      src: img\/site-survey\.jpg\n      alt: .*\n/, '')), /<section class="hero hero--statement fs-statement  [^>]*>(?![\s\S]*hero__media)/],
  ['split', 'd2', {}, null, /fs-split hero--has-side[\s\S]*<figure class="hero__media "><img/],
  ['stacked', 'd2', { '/taste/layout/align': 'centre' }, null, /fs-stacked hero--has-under[\s\S]*<\/div>\s*<figure class="hero__media hero__media--wide"><img/],
  ['panel', 'd1', {}, null, /fs-panel hero--has-side[\s\S]*<div class="hero__panel"><dl class="figures ">/],
  ['band', 'd1', { '/taste/layout/grid': 'ruled_columns' }, null, /fs-band hero--has-under[\s\S]*<div class="hero__band"><dl class="figures figures--row">/],
  ['front', 'd3', {}, null, /fs-front hero--has-under[\s\S]*<article class="lead-story">[\s\S]*<h2 class="lead-story__title"><a href="\/insights\/planning-a-retrofit-in-phases\/">[\s\S]*<div class="more-reading"><h2 class="more-reading__title">More reading<\/h2>/],
  ['side', 'd3', { '/taste/density': 'airy' }, null, /fs-side hero--has-side[\s\S]*<div class="hero__panel hero__lead">[\s\S]*<a href="\/insights\/planning-a-retrofit-in-phases\/">/],
  ['result', 'd1', { '/taste/layout/hero': 'proof_led' }, null, /fs-result hero--has-side[\s\S]*<div class="hero__panel hero__result"><p class="eyebrow">Case study<\/p><p class="hero__lead-title"><a href="\/case-studies\/business-park-heating\/">A business park that heated empty units<\/a><\/p><dl class="figures "><div data-stat><dt>fewer heating hours a week<\/dt><dd>38%<\/dd><dd class="figure__source"><a class="source" data-source href="\/case-studies\/business-park-heating\/">The case study/],
  ['quote', 'd1', { '/taste/layout/hero': 'proof_led' }, noCases, /fs-quote hero--has-side[\s\S]*<figure class="quote hero__panel" data-part="quote"><blockquote><p>The audit paid for itself/],
  ['names', 'd1', { '/taste/layout/hero': 'proof_led' }, (edit, dir) => { noCases(edit, dir); edit('brief.json', (b) => { b.proof = b.proof.filter((p) => p.type !== 'testimonial'); }); edit('content/home.md', (t) => t.replace('    quote: p4\n', '')); }, /fs-names hero--has-side[\s\S]*<ul class="hero__panel proof-list" role="list"><li>Accredited non-domestic energy assessors<\/li><li>Independent: we sell no equipment<\/li><\/ul>/],
  ['row', 'd3', { '/taste/layout/align': 'centre' }, null, /fs-row hero--has-under[\s\S]*<ul class="hero__row" role="list"><li class="row-story"><p class="eyebrow">[^<]+<\/p><h2 class="row-story__title"><a href="\/insights\/planning-a-retrofit-in-phases\/">[\s\S]*<\/li><li class="row-story">[\s\S]*<\/li><li class="row-story">/],
  ['quote-wide', 'd1', { '/taste/layout/hero': 'proof_led', '/taste/layout/align': 'centre' }, null, /fs-quote-wide hero--has-under[\s\S]*<\/div>\s*<figure class="quote hero__quote" data-part="quote"><blockquote><p>The audit paid for itself/],
  ['names-wide', 'd1', { '/taste/layout/hero': 'proof_led', '/taste/layout/align': 'centre' }, (edit) => { edit('brief.json', (b) => { b.proof = b.proof.filter((p) => p.type !== 'testimonial'); }); edit('content/home.md', (t) => t.replace('    quote: p4\n', '')); }, /fs-names-wide hero--has-under[\s\S]*<ul class="hero__band proof-list proof-list--row" role="list"><li>Accredited non-domestic energy assessors<\/li><li>Independent: we sell no equipment<\/li><\/ul>/],
];

test('there are fourteen first screens, and each is built from one setting of the brief', () => {
  assert.deepEqual(FIRSTS.map((f) => f[0]).sort(), Object.values(FIRST_SCREENS).flat().sort());
});

for (const [name, direction, settings, change, holds] of FIRSTS) {
  test(`the first screen "${name}": one h1, the two actions, and what stands with them`, async () => {
    const b = await build(withSettings(direction, settings, change), { direction });
    assert.equal(b.manifest.theme.structure.first_screen, name);
    const home = read(b, 'index.html');
    const hero = section(home, 'hero');
    assert.match(hero, holds);
    // The same words in every one of them: the eyebrow, one h1, the lead, the two actions, in that order.
    assert.match(hero, /<div class="hero__text">\s*<p class="eyebrow">[^<]+<\/p>\s*<h1>[\s\S]+?<\/h1>\s*<p class="lead">[\s\S]+?<\/p>\s*<p class="actions"><a class="btn " href="\/contact\/" data-action="primary"[^>]*>Book a survey call<\/a><a class="btn btn--ghost" href="\/audit-checklist\/" data-action="secondary">Get the audit checklist<\/a><\/p>\s*<\/div>/);
    assert.equal(home.split('<h1').length, 2, 'one h1');
    // The first screen's picture is the page's first, and the only one fetched ahead of the rest.
    assert.ok(home.split('fetchpriority="high"').length <= 2);
    // Its name is one of the token table's five, so a rule's test and the stylesheet find it.
    assert.match(hero, /^<section class="hero hero--(statement|split-media|data-led|editorial-lead|proof-led) fs-/);
    assert.ok(!/ style="/.test(home), 'no inline style: the page\'s policy forbids it');
  });
}

test('a first screen is never drawn with a hole: one the content cannot fill gives way to the next', () => {
  const ctx = (firstScreen, more = {}) => ({ theme: { structure: { firstScreen } }, articles: [], caseStudies: [], proof: [], shown: new Set(), brief: { proof: [] }, page: { held: new Set() }, ...more });
  const picture = { image: { src: 'x.jpg', alt: '' } };
  assert.equal(firstScreenFor(ctx(['statement-drawing', 'statement']), picture), 'statement-drawing');
  assert.equal(firstScreenFor(ctx(['statement-drawing', 'statement']), {}), 'statement');
  assert.equal(firstScreenFor(ctx(['front', 'side']), {}), 'statement', 'no article: no front page, and no lead article beside the words');
  assert.equal(firstScreenFor(ctx(['front', 'side'], { articles: [{}] }), {}), 'front');
  assert.equal(firstScreenFor(ctx(['panel']), {}), 'statement', 'no figures: no panel of figures');
  const aCase = { path: '/case-studies/a/', source: { results: [{ value: '5', label: 'x' }] } };
  const stats = { stats: [{ value: '5', label: 'x' }] };
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names'], { caseStudies: [aCase] }), {}), 'result');
  const quote = { id: 'q', type: 'testimonial', text: '"Good." A client' };
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names'], { proof: [quote], brief: { proof: [quote] } }), {}), 'quote');
  const name = { id: 'n', type: 'client_name', text: 'Clients include North Mill and Bay Press' };
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names'], { proof: [name], brief: { proof: [name] } }), stats), 'names', 'the names behind the company before the copy\'s figures');
  // No proof to show: the copy's own figures, drawn and recorded as figures (beside the words, or
  // under centred ones), never as proof. Nothing at all: the sentence.
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names']), stats), 'panel');
  assert.equal(firstScreenFor({ ...ctx(['quote-wide', 'names-wide']), theme: { structure: { firstScreen: ['quote-wide', 'names-wide'], centred: true } } }, stats), 'band');
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names']), {}), 'statement');
  // A case whose results this build may not show, or a figure waiting to be confirmed, is no proof.
  const waits = { id: 'w', type: 'statistic', text: 'x', may_show: 'confirm_first' };
  const held = { path: '/case-studies/b/', source: { results: [{ value: '5', label: 'x', proof: 'w' }] } };
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names'], { caseStudies: [held], brief: { proof: [waits] } }), {}), 'statement');
  // The copy may name the case a proof-led first screen opens with.
  assert.equal(firstScreenFor(ctx(['result', 'quote', 'names'], { caseStudies: [aCase] }), { case: '/case-studies/other/' }), 'statement');
  // Only a direction that asked for proof gets figures in its place: a journal with no articles opens with its sentence.
  assert.equal(firstScreenFor(ctx(['front', 'side']), stats), 'statement');
});

// A proof-led direction whose site has no proof to show draws the copy's figures, and its build
// record says so: what the page shows and what the record says are the same first screen.
test('a proof-led first screen with no proof to show is drawn and recorded as a figures screen', async () => {
  // The sample with no case study, its customers' words and names not to be shown, its figures kept.
  const bare = (edit, dir) => {
    fs.rmSync(path.join(dir, 'content/pages/case-studies'), { recursive: true });
    fs.rmSync(path.join(dir, 'content/pages/case-studies.md'));
    edit('site.json', (s) => { s.navigation = s.navigation.filter((n) => n.href !== '/case-studies/'); });
    edit('brief.json', (b) => { for (const p of b.proof) if (['testimonial', 'client_name', 'certification', 'award'].includes(p.type)) p.may_show = 'no'; });
  };
  for (const [align, variant, look] of [['left', 'panel', 'data_led'], ['centre', 'band', 'data_led']]) {
    const b = await build(withSettings('d1', { '/taste/layout/hero': 'proof_led', '/taste/layout/align': align }, bare), { direction: 'd1' });
    const hero = section(read(b, 'index.html'), 'hero');
    assert.match(hero, new RegExp(`fs-${variant} `), `${align}: figures`);
    assert.doesNotMatch(hero, /hero__result|proof-list|blockquote/, `${align}: nothing drawn as proof`);
    assert.match(hero, /data-stat/, `${align}: the copy's figures`);
    const record = JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8'));
    assert.equal(record.theme.structure.first_screen, variant, `${align}: recorded as drawn`);
    assert.equal(LOOK_OF_SCREEN[record.theme.structure.first_screen], look);
  }
});

test('the copy names the case a proof-led first screen opens with, and a wrong address is refused', async () => {
  const named = withSettings('d1', { '/taste/layout/hero': 'proof_led' }, (edit) => edit('content/home.md', after('    eyebrow: Independent energy audits', '    case: /case-studies/business-park-heating/')));
  assert.match(section(read(await build(named, { direction: 'd1' }), 'index.html'), 'hero'), /hero__result[\s\S]*A business park that heated empty units/);
  const wrong = withSettings('d1', { '/taste/layout/hero': 'proof_led' }, (edit) => edit('content/home.md', after('    eyebrow: Independent energy audits', '    case: business-park-heating')));
  assert.match(await stopped(wrong, { direction: 'd1' }), /content\/home\.md[^\n]*case/);
});

test('a front page does not show its articles twice: the section below takes the next ones', async () => {
  const [d1, , d3] = await three();
  const home = read(d3, 'index.html');
  const opened = [...section(home, 'hero').matchAll(/href="(\/insights\/[a-z0-9-]+\/)"/g)].map((m) => m[1]);
  const below = [...section(home, 'insights').matchAll(/href="(\/insights\/[a-z0-9-]+\/)"/g)].map((m) => m[1]);
  assert.equal(opened.length, 4, 'the newest article, and three more');
  assert.ok(below.length >= 2);
  assert.deepEqual(below.filter((p) => opened.includes(p)), [], 'none of them again');
  // A direction whose first screen holds no article shows the newest three, as before.
  assert.match(section(read(d1, 'index.html'), 'insights'), /planning-a-retrofit-in-phases/);
  // With too few articles to leave some for the section, the front page lists none beside its lead.
  const few = copyOf(sample, (edit, dir) => { for (const f of ['half-hourly-meter-data', 'heat-pumps-for-small-offices', 'reading-an-energy-performance-certificate']) fs.rmSync(path.join(dir, 'content/articles', `${f}.md`)); });
  const short = read(await build(few, { direction: 'd3' }), 'index.html');
  assert.match(section(short, 'hero'), /fs-front[\s\S]*<article class="lead-story">/);
  assert.doesNotMatch(section(short, 'hero'), /more-reading/);
  const left = [...section(short, 'insights').matchAll(/href="(\/insights\/[a-z0-9-]+\/)"/g)].map((m) => m[1]);
  assert.deepEqual(left, ['/insights/heat-loss-in-older-commercial-buildings/', '/insights/what-an-energy-audit-covers/'], 'the two the first screen does not open with');
});

// ---------------------------------------------------------------------------
// The header.
// ---------------------------------------------------------------------------

test('a journal carries a masthead: the name, the standing line and the place, with the menu on a line of its own', async () => {
  const [d1, d2, d3] = await three();
  for (const file of ['index.html', 'energy-audit/index.html', 'insights/index.html']) {
    const h = headerOf(read(d3, file));
    assert.match(h, /^<header class="site-header site-header--masthead">\s*<div class="wrap masthead">\s*<a class="brand" href="\/"[^>]*>[\s\S]*?<\/a>\s*<p class="masthead__line">Independent energy audits and retrofit plans for small commercial buildings\. We sell no equipment\. <span class="masthead__place">Leeds, West Yorkshire<\/span><\/p>\s*<\/div>\s*<div class="wrap site-header__in masthead__bar">\s*<nav class="nav" aria-label="Main">/);
    // The same menu, the same button, the same folded menu for a small screen as every other header.
    for (const b of [d1, d2]) {
      const other = headerOf(read(b, file));
      assert.doesNotMatch(other, /masthead/);
      assert.equal(h.match(/<nav class="nav"[\s\S]*?<\/nav>/)[0].replace(/ aria-current="page"/g, ''), other.match(/<nav class="nav"[\s\S]*?<\/nav>/)[0].replace(/ aria-current="page"/g, ''));
      assert.equal(h.split('data-action="primary"').length, other.split('data-action="primary"').length);
    }
    assert.match(h, /<details class="nav-m"><summary>Menu<\/summary>/);
  }
  assert.equal(read(d3, 'index.html').split('<header').length, 2, 'one header on the page');
});

test('a direction whose words are centred carries its name, its line and its menu centred, as a masthead; the smallest header stays', async () => {
  const centred = await build(withSettings('d2', { '/taste/layout/align': 'centre' }), { direction: 'd2' });
  const [d1] = await three();
  for (const file of ['index.html', 'energy-audit/index.html']) {
    const h = headerOf(read(centred, file));
    assert.match(h, /^<header class="site-header site-header--masthead site-header--centred">\s*<div class="wrap masthead">\s*<a class="brand" href="\/"[^>]*>[\s\S]*?<\/a>\s*<p class="masthead__line">Independent energy audits/);
    assert.equal(h.match(/<nav class="nav"[\s\S]*?<\/nav>/)[0].replace(/ aria-current="page"/g, ''), headerOf(read(d1, file)).match(/<nav class="nav"[\s\S]*?<\/nav>/)[0].replace(/ aria-current="page"/g, ''), 'the same menu');
  }
  assert.equal(centred.manifest.theme.structure.header, 'masthead');
  const small = await build(withSettings('d2', { '/taste/layout/align': 'centre', '/taste/layout/nav': 'minimal' }), { direction: 'd2' });
  assert.doesNotMatch(headerOf(read(small, 'index.html')), /masthead|<nav class="nav"/);
});

test('the header does not offer one thing twice: a menu entry that says the main button\'s words is left out', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.navigation.push({ label: 'Book a survey call', href: '/contact/' }); }));
  for (const direction of ['d1', 'd3']) {
    const h = headerOf(read(await build(dir, { direction }), 'index.html'));
    assert.equal(h.split('Book a survey call').length, 2, `${direction}: once, as the button`);
    assert.match(h, /<a class="btn btn--sm site-header__cta" href="\/contact\/" data-action="primary"[^>]*>Book a survey call<\/a>/);
    assert.match(h, />Contact<\/a>/, 'the entry called Contact stays');
  }
  // A direction with the smallest header shows the logo and the button, in every family.
  const small = await build(withSettings('d3', { '/taste/layout/nav': 'minimal' }), { direction: 'd3' });
  const h = headerOf(read(small, 'index.html'));
  assert.doesNotMatch(h, /<nav|masthead/);
  assert.match(h, /data-action="primary"/);
});

// ---------------------------------------------------------------------------
// The lists, each arranged by the direction.
// ---------------------------------------------------------------------------

test('offers: cards, ruled columns with numbers, or numbered rows; one direction may give them an order and words of its own', async () => {
  const [d1, d2, d3] = await three();
  const of = (b) => section(read(b, 'index.html'), 'offers');
  assert.match(of(d1), /<ul class="grid grid--cards offers" role="list"><li class="item"><h3><a href="\/energy-audit\/">Energy audit<\/a><\/h3>/);
  assert.match(of(d2), /<ul class="grid grid--ruled offers" role="list"><li class="item"><p class="item__n" aria-hidden="true">01<\/p><h3><a href="\/energy-audit\/">First, an audit<\/a><\/h3><p>A day on site and a year of meter data, turned into a ranked list of what to fix\.<\/p><\/li><li class="item"><p class="item__n" aria-hidden="true">02<\/p><h3><a href="\/retrofit-plan\/">Then, if you want one, a plan<\/a><\/h3>/);
  assert.match(of(d3), /<ul class="grid grid--rows offers" role="list"><li class="item"><p class="item__n" aria-hidden="true">01<\/p><h3><a href="\/energy-audit\/">Energy audit<\/a><\/h3>/);
  // Each offer still leads to its own page, under whatever words.
  for (const b of [d1, d2, d3]) assert.deepEqual([...of(b).matchAll(/<h3><a href="([^"]+)"/g)].map((m) => m[1]), ['/energy-audit/', '/retrofit-plan/', '/certificates/']);
  // The copy's list is also the order.
  const turned = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('    show: [energy-audit, retrofit-plan, certificates]', '    show: [energy-audit, retrofit-plan, certificates]\n    items:\n      - offer: certificates\n        title: Start with the certificate')));
  assert.match(section(read(await build(turned, { direction: 'd1' }), 'index.html'), 'offers'), /<li class="item"><h3><a href="\/certificates\/">Start with the certificate<\/a><\/h3><p>Energy performance certificates[^<]*<\/p><\/li><li class="item"><h3><a href="\/energy-audit\/">Energy audit<\/a>/);
  const unknown = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('    show: [energy-audit, retrofit-plan, certificates]', '    show: [energy-audit, retrofit-plan, certificates]\n    items:\n      - offer: boiler-sales\n        title: Boilers')));
  assert.match(await stopped(unknown, { direction: 'd1' }), /the copy gives words to the offer "boiler-sales", which the brief does not have \(it has: energy-audit, retrofit-plan, certificates, staff-briefings\)/);
  // A statement site sets its offers out as numbered rows, whatever its grid.
  const statement = await build(withSettings('d1', { '/taste/layout/hero': 'statement' }), { direction: 'd1' });
  assert.match(section(read(statement, 'index.html'), 'offers'), /<ul class="grid grid--rows offers"/);
});

test('case studies: the figure first, the first case large with its figures, or a table; on the home page and on the list', async () => {
  const [d1, d2, d3] = await three();
  for (const [file, type, h] of [['index.html', 'case_studies', 'h3'], ['case-studies/index.html', 'posts', 'h2 class="h3"']]) {
    const of = (b) => section(read(b, file), type);
    assert.match(of(d1), new RegExp(`<ul class="grid grid--cards grid--results cases" role="list"><li class="item"><${h}><a href="/case-studies/business-park-heating/">`));
    assert.match(of(d1), /<p class="item__result" data-stat>38% fewer heating hours a week <a class="source" data-source href="\/case-studies\/business-park-heating\/">The case study/);
    assert.match(of(d2), new RegExp(`<ul class="grid grid--asym cases" role="list"><li class="item"><${h}><a href="/case-studies/business-park-heating/">[\\s\\S]*?</p><dl class="figures figures--row"><div data-stat><dt>fewer heating hours a week</dt><dd>38%</dd><dd class="figure__source"><a class="source" data-source href="/case-studies/business-park-heating/">The case study`));
    assert.match(of(d2), /<dt>less metered gas in the first winter<\/dt><dd>21%<\/dd><dd class="figure__source"><span class="source" data-source>The client&#39;s gas meter, winter 2025 to 2026<\/span>/, 'a result keeps the source it names');
    assert.match(of(d3), new RegExp(`<ul class="grid grid--table cases" role="list"><li class="item"><${h}><a href="/case-studies/business-park-heating/">`));
    // Every figure in every arrangement has its source.
    for (const b of [d1, d2, d3]) for (const fig of of(b).match(/<(?:p|div)[^>]*data-stat>[\s\S]*?<\/(?:p|div)>/g)) assert.match(fig, /data-source/);
  }
  // In a draft the case that waits is on the list, marked, in each arrangement.
  for (const direction of ['d1', 'd2', 'd3']) {
    const draft = await built(sample, { direction, draft: true });
    const list = section(read(draft, 'case-studies/index.html'), 'posts');
    assert.match(list, /print-works-roof[\s\S]*17% less gas over the first year <span class="to-confirm">to confirm<\/span>/);
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
  }
});

test('case studies stand in the order their pages give, then as their files are named', async () => {
  const order = (b) => [...section(read(b, 'case-studies/index.html'), 'posts').matchAll(/<a href="(\/case-studies\/[a-z-]+\/)">/g)].map((m) => m[1]).filter((p, i, all) => all.indexOf(p) === i);
  assert.deepEqual(order(await built(sample, { direction: 'd1', draft: true })), ['/case-studies/business-park-heating/', '/case-studies/print-works-roof/']);
  const turned = copyOf(sample, (edit) => { edit('content/pages/case-studies/business-park-heating.md', (t) => t.replace('order: 1', 'order: 5')); });
  assert.deepEqual(order(await build(turned, { direction: 'd1', draft: true })), ['/case-studies/print-works-roof/', '/case-studies/business-park-heating/']);
  const none = copyOf(sample, (edit) => { for (const f of ['business-park-heating', 'print-works-roof']) edit(`content/pages/case-studies/${f}.md`, (t) => t.replace(/^order: \d\n/m, '')); });
  assert.deepEqual(order(await build(none, { direction: 'd1', draft: true })), ['/case-studies/business-park-heating/', '/case-studies/print-works-roof/'], 'with no order given: by file name');
});

test('the method: side by side, down a line, or beside its own words; a picture stands with it', async () => {
  const [d1, d2, d3] = await three();
  const of = (b) => section(read(b, 'index.html'), 'method');
  assert.match(of(d1), /<div class="section__head"><h2>How a survey works<\/h2>[\s\S]*<div class="with-media"><div><ol class="steps steps--steps" role="list"><li><h3>A call<\/h3>/);
  assert.match(of(d2), /<div class="with-media"><div><ol class="steps steps--timeline" role="list">/);
  assert.match(of(d3), /<div class="split split--head"><div><div class="section__head"><h2>How a survey works<\/h2>[\s\S]*?<\/div><figure class="media"><img[^>]*><\/figure><\/div><ol class="steps steps--split" role="list">/);
  for (const b of [d1, d2, d3]) {
    assert.equal(of(b).split('<li>').length, 5, 'the same four steps');
    assert.match(of(b), /<figure class="media"><img src="\/assets\/img\/heat-loss\.[0-9a-f]+\.svg" width="880" height="520" alt="Where a typical older commercial building loses heat: roof, walls, glazing, floor and draughts" loading="lazy" decoding="async"><\/figure>/);
  }
});

test('articles: cards, ruled entries or a list, on the home page, on the listing and under an inside page', async () => {
  const [d1, d2, d3] = await three();
  assert.match(section(read(d1, 'index.html'), 'insights'), /<ul class="grid grid--cards posts" role="list">/);
  assert.match(section(read(d2, 'index.html'), 'insights'), /<ul class="grid grid--ruled posts" role="list">/);
  assert.match(section(read(d3, 'index.html'), 'insights'), /<ul class="grid grid--list posts" role="list">/);
  assert.match(section(read(d1, 'insights/index.html'), 'posts'), /<ul class="grid grid--posts" role="list">/);
  assert.match(section(read(d2, 'insights/index.html'), 'posts'), /<ul class="grid grid--ruled posts" role="list">/);
  assert.match(section(read(d3, 'insights/index.html'), 'posts'), /<ul class="grid grid--list posts" role="list">/);
  // The listing opens as every inside page of its direction does.
  assert.match(read(d1, 'insights/index.html'), /<section class="page-hero page-hero--figures band" data-section="hero"><div class="wrap page-hero__in"><div class="page-hero__text">/);
  assert.match(read(d3, 'insights/index.html'), /<section class="page-hero page-hero--journal tint" data-section="hero">/);
  for (const b of [d1, d2, d3]) assert.equal(section(read(b, 'insights/index.html'), 'posts').split('<article class="post-card">').length, section(read(d1, 'insights/index.html'), 'posts').split('<article class="post-card">').length);
});

// ---------------------------------------------------------------------------
// Inside pages.
// ---------------------------------------------------------------------------

const INSIDE = ['energy-audit/index.html', 'retrofit-plan/index.html', 'how-we-survey/index.html', 'about/index.html', 'contact/index.html', 'case-studies/index.html', 'case-studies/business-park-heating/index.html', 'privacy/index.html', 'thanks/index.html', 'audit-checklist/index.html', 'certificates/index.html'];

test('an inside page is one text in three arrangements: what a search engine reads of it does not change', async () => {
  const [d1, d2, d3] = await three();
  const opening = { d1: 'figures', d2: 'split', d3: 'journal' };
  const prose = (t) => (t.match(/<div class="prose">[\s\S]*?<\/div>/) || [''])[0];
  const asked = (t) => (t.match(/<div class="faq">[\s\S]*?<\/dl><\/div>/) || [''])[0];
  const headOf = (t) => t.match(/<head>[\s\S]*<\/head>/)[0].replace(/<style>[\s\S]*?<\/style>/, '').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo');
  for (const file of INSIDE) {
    const pages = { d1: read(d1, file), d2: read(d2, file), d3: read(d3, file) };
    for (const [id, t] of Object.entries(pages)) assert.match(t, new RegExp(`<section class="page-hero page-hero--${opening[id]} `), `${file} in ${id} opens as its family does`);
    // The words of the body, the questions and their answers: the same.
    assert.equal(prose(pages.d2), prose(pages.d1), `${file}: the body`);
    assert.equal(prose(pages.d3), prose(pages.d1), `${file}: the body`);
    assert.equal(asked(pages.d2), asked(pages.d1), `${file}: the questions`);
    assert.equal(asked(pages.d3), asked(pages.d1), `${file}: the questions`);
    // The schema data, word for word; title, description, canonical address and the rest of the head.
    if (file !== 'energy-audit/index.html') {
      assert.equal(graphOf(pages.d2).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'), graphOf(pages.d1).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'), `${file}: schema data`);
      assert.equal(headOf(pages.d2), headOf(pages.d1), `${file}: the head`);
    }
    assert.equal(graphOf(pages.d3).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'), graphOf(pages.d1).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'), `${file}: schema data`);
    for (const t of Object.values(pages)) {
      assert.equal(t.split('<h1').length, 2, `${file}: one h1`);
      assert.equal(t.split('<main').length, 2);
    }
  }
});

test('a service page: questions beside the words, the form beside the words, or a list of the page\'s parts before them', async () => {
  const [d1, d2, d3] = await three();
  const page = (b) => mainOf(read(b, 'energy-audit/index.html'));
  // Figures: the words, and beside them the questions they raise.
  assert.match(page(d1), /<section class="section section--body " data-section="body"><div class="wrap"><div class="with-rail with-rail--even"><div class="with-rail__main"><div class="prose">[\s\S]*<aside class="offer offer--form" id="offer">[\s\S]*<\/aside><\/div><section class="rail rail--faq" data-section="faq"><div class="faq"><h2>Questions and answers<\/h2>/);
  // Showcase: the words, and beside them the offer with its form; the questions below, wide.
  assert.match(page(d2), /<div class="with-rail with-rail--right"><div class="with-rail__main"><div class="prose">[\s\S]*?<\/div><\/div><div class="rail rail--sticky"><aside class="offer offer--form" id="offer">[\s\S]*<\/aside><\/div><\/div><\/div><\/section>\s*<section class="section section--faq section--faq-wide" data-section="faq">/);
  // Journal: the date under the opening, the page's parts listed before the words, more to read after them.
  assert.match(page(d3), /<p class="meta page-hero__date">Updated <time datetime="2026-11-12T00:00:00Z">12 November 2026<\/time><\/p>/);
  assert.match(page(d3), /<div class="with-rail with-rail--left"><nav class="rail toc" aria-label="On this page"><p class="eyebrow">On this page<\/p><ol role="list"><li><a href="#what-we-look-at">What we look at<\/a><\/li><li><a href="#what-you-get">What you get<\/a><\/li><li><a href="#what-it-is-not">What it is not<\/a><\/li><\/ol><\/nav><div class="with-rail__main"><div class="prose"><h2 id="what-we-look-at">/);
  assert.match(page(d3), /<section class="section section--faq section--inset" data-section="faq">[\s\S]*<section class="section section--related tint" data-section="related"><div class="wrap"><div class="section__head"><h2>More reading<\/h2><\/div><ul class="grid grid--list posts" role="list">/);
  for (const b of [d1, d2, d3]) {
    const t = page(b);
    // One form, one closing call, and the order a keyboard meets them in is the order on the screen.
    assert.equal(t.split('data-lead-form').length, 2);
    assert.ok(t.indexOf('class="prose"') < t.indexOf('data-lead-form'));
    assert.ok(t.indexOf('data-section="faq"') < t.indexOf('data-section="cta_band"'));
    assert.match(t, /data-section="cta_band"[\s\S]*<h2>See whether an audit is worth it for your building<\/h2>/);
    for (const id of ['what-we-look-at', 'what-you-get', 'what-it-is-not']) assert.equal(t.split(`id="${id}"`).length, 2, 'every link of the list has its heading');
  }
});

test('the other kinds of inside page take their family\'s arrangement from the same one function', async () => {
  const [d1, d2, d3] = await three();
  // A plain page with a picture: beside the opening where pages are split, else above the words.
  const how = (b) => mainOf(read(b, 'how-we-survey/index.html'));
  const pic = '<img src="/assets/img/meter-week.[0-9a-f]+.svg" width="880" height="420" alt="A week of half-hourly electricity readings: five working days, a quieter weekend, and a base load that never drops" decoding="async" fetchpriority="high">';
  assert.match(how(d2), new RegExp(`<section class="page-hero page-hero--split page-hero--has-side tint" data-section="hero">[\\s\\S]*</div>\\s*<figure class="page-hero__media">${pic}</figure>\\s*</div>\\s*</section>`));
  assert.match(how(d1), new RegExp(`<div class="with-rail__main"><figure class="figure page-figure">${pic}</figure><div class="prose">`));
  assert.match(how(d3), new RegExp(`<div class="with-rail__main"><figure class="figure page-figure">${pic}</figure><div class="prose">`));
  // Where a split page has no offer of its own, the page's call stands beside the words.
  assert.match(how(d2), /<div class="rail rail--sticky"><aside class="offer offer--next"><p class="offer__title">Ask us about your building<\/p><p><a class="btn btn--sm" href="\/contact\/" data-action="primary"[^>]*>Book a survey call<\/a><\/p><\/aside><\/div>/);
  // A page with no words of its own beside its list gets no empty column.
  assert.doesNotMatch(mainOf(read(d2, 'case-studies/index.html')), /with-rail|offer--next/);
  // A legal page and the thank-you page carry no date line twice and nothing beside the words.
  for (const b of [d1, d2, d3]) {
    assert.equal(mainOf(read(b, 'privacy/index.html')).split('<time').length, 2);
    assert.doesNotMatch(mainOf(read(b, 'thanks/index.html')), /<time|related|cta_band/);
  }
  // A case study in a journal: its parts listed, and more to read.
  assert.match(mainOf(read(d3, 'case-studies/business-park-heating/index.html')), /<nav class="rail toc" aria-label="On this page">[\s\S]*data-section="related"/);
  // A page whose body has fewer than two parts gets no list of them, and so no column for one.
  for (const file of ['thanks/index.html', 'audit-checklist/index.html']) assert.doesNotMatch(mainOf(read(d3, file)), /class="rail toc"|with-rail/, file);
  assert.match(mainOf(read(d3, 'privacy/index.html')), /<nav class="rail toc" aria-label="On this page">/, 'a legal page of four parts lists them');
});

test('a direction of the proof family: a customer\'s words under the opening, other cases before the close', async () => {
  const b = await build(withSettings('d1', { '/taste/layout/hero': 'proof_led' }), { direction: 'd1' });
  const service = mainOf(read(b, 'energy-audit/index.html'));
  assert.match(service, /<section class="page-hero page-hero--evidence [\s\S]*?<\/section>\s*<div class="section section--quote section--tight"><div class="wrap"><figure class="quote " data-part="quote"><blockquote><p>The audit paid for itself/);
  assert.match(service, /<section class="section section--related tint" data-section="related"><div class="wrap"><div class="section__head"><h2>More case studies<\/h2><\/div><ul class="grid grid--cards grid--results cases" role="list"><li class="item"><h3><a href="\/case-studies\/business-park-heating\/">/);
  // On a case's own page the other cases are listed, never the page itself.
  assert.doesNotMatch(section(mainOf(read(b, 'case-studies/business-park-heating/index.html')), 'related'), /business-park-heating/);
  // And a statement site centres its inside pages.
  const s = await build(withSettings('d1', { '/taste/layout/hero': 'statement' }), { direction: 'd1' });
  assert.match(mainOf(read(s, 'how-we-survey/index.html')), /<section class="page-hero page-hero--centred [\s\S]*<section class="section section--body section--narrow section--centred" data-section="body">/);
});

test('an inside page may open in a direction\'s own words; its title, description and schema data stay one text', async () => {
  const [d1, d2, d3] = await three();
  const page = (b) => read(b, 'energy-audit/index.html');
  const h1 = (b) => page(b).match(/<h1>([\s\S]*?)<\/h1>/)[1];
  assert.equal(h1(d1), 'An energy audit that ends in a <em>list</em>, not a sales pitch');
  assert.equal(h1(d2), 'We look at <em>every room</em> before we write a line');
  assert.equal(h1(d3), h1(d1));
  assert.match(page(d3), /<p class="eyebrow">The audit, explained<\/p>\s*<h1>An energy audit/);
  assert.match(page(d1), /<p class="eyebrow">Service<\/p>\s*<h1>An energy audit/);
  const title = (b) => page(b).match(/<title>([^<]*)<\/title>/)[1];
  const description = (b) => page(b).match(/<meta name="description" content="([^"]*)"/)[1];
  for (const b of [d2, d3]) {
    assert.equal(title(b), title(d1));
    assert.equal(description(b), description(d1));
    assert.equal(graphOf(page(b)).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'), graphOf(page(d1)).replace(/logo(-dark)?\.[0-9a-f]+\.svg/g, 'logo'));
  }
  assert.equal(read(d2, 'llms.txt'), read(d1, 'llms.txt'), 'what an AI assistant is told about the site does not change with the direction');
  // A direction the brief does not have is named, with the ones it has.
  const wrong = copyOf(sample, (edit) => edit('content/pages/energy-audit.md', (t) => t.replace('\n  d3:\n    eyebrow: The audit, explained', '\n  d9:\n    eyebrow: The audit, explained')));
  assert.match(await stopped(wrong), /content\/pages\/energy-audit\.md: "directions" names "d9", and the brief has no such direction \(it has: d1, d2, d3\)/);
  // A direction may not give a page another title, description or body: those are one text.
  const other = copyOf(sample, (edit) => edit('content/pages/energy-audit.md', (t) => t.replace('\n  d3:\n    eyebrow: The audit, explained', '\n  d3:\n    description: Another description, for one direction only, which no search engine should ever be shown.')));
  assert.match(await stopped(other), /content\/pages\/energy-audit\.md/);
});

// ---------------------------------------------------------------------------
// The proof bar, figures, and numbers in sentences.
// ---------------------------------------------------------------------------

test('a proof line that opens with its number is a numeral with a label; one that holds it in a sentence stays a sentence', () => {
  assert.deepEqual(numeral('Over 400 buildings surveyed'), { value: '400+', label: 'Buildings surveyed' });
  assert.deepEqual(numeral('More than 1,200 roofs insulated.'), { value: '1,200+', label: 'Roofs insulated' });
  assert.deepEqual(numeral('38% fewer heating hours a week'), { value: '38%', label: 'Fewer heating hours a week' });
  assert.equal(numeral('Surveying commercial buildings since 2012'), null);
  assert.equal(numeral('Across our plans, the first phase alone has cut use by 20%.'), null);
  assert.equal(numeral('About 30 staff'), null, 'a hedge is not dropped');
  assert.equal(numeral('400'), null, 'a number with nothing said of it');
  assert.equal(numeral('Heating hours cut 38%; gas use down 21% in the first winter'), null, 'two statements');
  assert.equal(numeral('Independent: we sell no equipment'), null);
});

test('the proof bar draws figures as numerals, each with its own note and source, and stands on an inside page too', async () => {
  const [d1, d2, d3] = await three();
  for (const b of [d1, d2, d3]) {
    const bar = section(read(b, 'energy-audit/index.html'), 'proof_bar');
    assert.match(bar, /<p class="proof-bar__label">Behind every audit<\/p>\s*<dl class="figures figures--row figures--bar"><div data-stat><dt>From survey to written report<\/dt><dd>3 weeks<\/dd><dd class="figure__note">Longer for a site of more than ten buildings<\/dd><dd class="figure__source"><a class="source" data-source href="\/how-we-survey\/"[^>]*>How we survey<span class="sr-only">: 3 weeks From survey to written report<\/span><\/a><\/dd><\/div><\/dl>/);
    assert.match(bar, /<ul class="proof-bar" role="list"><li>Accredited non-domestic energy assessors <a class="source" data-source href="https:\/\/larkfield\.example\/about\/"[^>]*>Source<span class="sr-only">: Accredited non-domestic energy assessors<\/span><\/a><\/li><li>Independent: we sell no equipment<\/li><\/ul>/);
    // It stands right under the page's opening.
    assert.match(mainOf(read(b, 'energy-audit/index.html')), /<\/section>\s*<section class="section section--proof_bar section--tight proof--(band|ruled)" data-section="proof_bar">/);
  }
  assert.match(section(read(d1, 'energy-audit/index.html'), 'proof_bar'), /proof--band/);
  assert.match(section(read(d2, 'energy-audit/index.html'), 'proof_bar'), /proof--ruled/);
  // A line of the proof that opens with its number becomes a numeral. In a draft the one that waits is marked.
  const dir = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('      - value: "400+"\n        label: Buildings surveyed\n        proof: p7\n', '')));
  const draft = await build(dir, { direction: 'd1', draft: true });
  assert.match(section(read(draft, 'index.html'), 'proof_bar'), /<dl class="figures figures--row figures--bar"><div data-stat><dt>Buildings surveyed <span class="to-confirm">to confirm<\/span><\/dt><dd>400\+<\/dd><dd class="figure__source"><a class="source" data-source href="https:\/\/larkfield\.example\/about\/"/);
  assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
  // A build to publish leaves that numeral out, and says nothing of it.
  const live = await build(dir, { direction: 'd1' });
  assert.doesNotMatch(bodyOf(read(live, 'index.html')), /\b400\b/);
  // A page that lists a proof line the brief does not have is told so.
  const wrong = copyOf(sample, (edit) => edit('content/pages/energy-audit.md', (t) => t.replace('  show: [p2, p6]', '  show: [p2, p66]')));
  assert.match(await stopped(wrong), /energy-audit[^\n]*"p66"[^\n]*no such proof item/);
});

test('press lines, a partner and a list of clients have a place on an inside page', async () => {
  const dir = copyOf(sample, (edit) => {
    edit('brief.json', (b) => {
      const like = b.proof.find((p) => p.id === 'p6');
      b.proof.push({ ...like, id: 'p10', type: 'press', text: 'Named in the Yorkshire Building Review, 2026', source_url: 'https://review.example/2026/larkfield/' });
      b.proof.push({ ...like, id: 'p11', type: 'partner', text: 'Survey partner of the Northern Trades Guild' });
      b.proof.push({ ...like, id: 'p12', type: 'client_name', text: 'Tanner Row Joinery', may_show: 'confirm_first' });
    });
    edit('content/pages/about.md', (t) => t.replace(/^---\n/, '---\nproof_bar:\n  heading: Who says so\n  show: [p10, p11, p12]\n'));
  });
  for (const direction of ['d1', 'd2', 'd3']) {
    const draft = await build(dir, { direction, draft: true });
    assert.match(section(read(draft, 'about/index.html'), 'proof_bar'), /<p class="proof-bar__label">Who says so<\/p>\s*<ul class="proof-bar" role="list"><li>Named in the Yorkshire Building Review, 2026 <a class="source" data-source href="https:\/\/review\.example\/2026\/larkfield\/" rel="noopener noreferrer">Source<span class="sr-only">: Named in the Yorkshire Building Review, 2026<\/span><\/a><\/li><li>Survey partner of the Northern Trades Guild<\/li><li>Tanner Row Joinery <span class="to-confirm">to confirm<\/span><\/li><\/ul>/);
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
    // A build to publish leaves the client out whose leave is not there yet, and shows the other two.
    const bar = section(read(await build(dir, { direction }), 'about/index.html'), 'proof_bar');
    assert.match(bar, /Yorkshire Building Review[\s\S]*Northern Trades Guild/);
    assert.doesNotMatch(bar, /Tanner Row/);
  }
});

test('figures stand in even rows and read from the top; a first-screen panel of more than two is two columns wide', () => {
  const css = fs.readFileSync(path.join(root, 'core/blocks/styles/blocks.css'), 'utf8');
  assert.match(css, /\.figures--row:has\(>:nth-child\(5\)\)\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}\.figures--row:has\(>:nth-child\(7\)\)\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/);
  assert.match(css, /\.figures div\{display:flex;flex-direction:column-reverse;justify-content:flex-end\}/);
  assert.match(css, /\.hero__panel \.figures:has\(>:nth-child\(3\)\)\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  // No label, heading or link is set in capitals by the stylesheet: only the brief's heading setting does that.
  for (const file of ['core/blocks/styles/blocks.css', 'core/foundation/styles/foundation.css']) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /text-transform:\s*uppercase/, file);
  assert.match(css, /\.eyebrow,\.more-reading__title\{[^}]*text-transform:var\(--label-case\)/);
});

test('a number in a sentence that the brief\'s proof holds is a figure with its source', async () => {
  const [d1, d2, d3] = await three();
  for (const b of [d1, d2, d3]) {
    const band = section(read(b, 'energy-audit/index.html'), 'cta_band');
    assert.match(band, /<p class="lead">One business park cut its heating hours <span class="fig" data-stat>38%<a class="source" data-source href="https:\/\/larkfield\.example\/case-studies\/business-park-heating\/"[^>]*>Source<span class="sr-only">: Business park, West Yorkshire \(heating controls\): heating hours cut 38%; metered gas use d…<\/span><\/a><\/span> by resetting its time clocks, with no new equipment\.<\/p>/);
  }
  const page = 'content/pages/how-we-survey.md';
  const dir = copyOf(sample, (edit) => {
    // In a headline, with emphasis; twice in one line; inside a link; a number the proof does not hold; a year.
    edit(page, (t) => t.replace(/^headline: .*$/m, 'headline: "Heating hours cut *38%*, gas down 21%"').replace('cta:\n  heading: Ask us about your building', 'cta:\n  heading: Ask us about your building\n  text: "It took 3 weeks and 2 visits. See [the 38% case](/case-studies/business-park-heating/). Surveying since 2012."'));
  });
  const b = await build(dir, { direction: 'd1' });
  const t = read(b, 'how-we-survey/index.html');
  // The source is given once for a line of the proof, at its first number; a later number of the same line is only set off.
  assert.match(t, /<h1>Heating hours cut <em><span class="fig" data-stat>38%<a class="source" data-source href="https:\/\/larkfield\.example\/case-studies\/business-park-heating\/"[^>]*>Source<span class="sr-only">[^<]*<\/span><\/a><\/span><\/em>, gas down <span class="fig">21%<\/span><\/h1>/);
  const band = section(t, 'cta_band');
  assert.match(band, /It took 3 weeks and 2 visits\./, 'a number no line of the proof holds is left as it is');
  assert.match(band, /<a href="\/case-studies\/business-park-heating\/">the 38% case<\/a>/, 'a number that is the text of a link keeps its link');
  // A year said with the line's own words ("surveying since"); "Since 2012." alone says no fact, and stays plain (figure-source-own-fact.test.js).
  assert.match(band, /Surveying since <span class="fig" data-stat>2012<a class="source" data-source href="https:\/\/larkfield\.example\/about\/"/);
  // The tab's title and the schema data hold the words without the markup.
  assert.doesNotMatch(t.match(/<head>[\s\S]*<\/head>/)[0].replace(/<style>[\s\S]*?<\/style>/, ''), /class="fig"/);
  // On the page that is itself the source, the number is left as it is: a link to oneself says nothing.
  const own = copyOf(sample, (edit) => edit('content/pages/case-studies/business-park-heating.md', (t2) => t2.replace('cta:\n  heading: See what your own meter says', 'cta:\n  heading: See what your own meter says\n  text: Heating hours fell 38% here.')));
  const o = await build(own, { direction: 'd1' });
  assert.match(section(read(o, 'case-studies/business-park-heating/index.html'), 'cta_band'), /<p class="lead">Heating hours fell 38% here\.<\/p>/);
  // Every figure, wherever it stands, still has its source: the rule the check holds every page to.
  for (const fig of t.match(/<span class="fig" data-stat>[\s\S]*?<\/a><\/span>/g)) assert.match(fig, /data-source/);
});

// ---------------------------------------------------------------------------
// The draft strip.
// ---------------------------------------------------------------------------

test('a draft says which direction it is, on a line that stays in view; a build to publish carries neither', async () => {
  for (const [direction, name, n] of [['d1', 'Measured', 1], ['d2', 'On site', 2], ['d3', 'Briefing', 3]]) {
    const draft = await built(sample, { direction, draft: true });
    assert.equal(draft.manifest.draft_mark, `Draft · Direction ${n} of 3: ${name}`);
    for (const p of draft.manifest.pages) {
      const t = read(draft, p.file);
      assert.match(t, new RegExp(`<body class="[^"]* is-draft">\\s*<a class="skip"[^>]*>[^<]*</a>\\s*<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication\\.[^<]*</p><p class="draft-strip__mark">Draft · Direction ${n} of 3: ${name}</p></aside>`), p.file);
      assert.equal(t.split('data-draft').length, 2, 'one strip');
    }
    const live = await built(sample, { direction });
    for (const file of ['index.html', 'energy-audit/index.html']) assert.doesNotMatch(bodyOf(read(live, file)), /draft-strip|is-draft|data-draft/, file);
    assert.equal(live.manifest.draft_mark, undefined);
  }
  // Another site says its own: the count is the brief's, the name the direction's.
  const other = await build(path.join(root, 'test/fixtures/minimal-site'), { draft: true, direction: 'd2' });
  assert.match(read(other, 'index.html'), /<p class="draft-strip__mark">Draft · Direction 2 of 3: On site<\/p>/);
  // The line is fixed to the window's lower edge, the page ends a line lower, and it is not printed.
  const css = fs.readFileSync(path.join(root, 'core/blocks/styles/blocks.css'), 'utf8');
  assert.match(css, /\.draft-strip__mark\{position:fixed;left:0;right:0;bottom:0;/);
  assert.match(css, /\.is-draft\{padding-bottom:1\.75rem\}/);
  assert.match(fs.readFileSync(path.join(root, 'core/foundation/styles/foundation.css'), 'utf8'), /@media print\{[^}]*\.draft-strip__mark[^}]*\{display:none\}\}/);
});

// ---------------------------------------------------------------------------
// The smaller findings.
// ---------------------------------------------------------------------------

test('the closing band never says the button\'s own words as its heading', async () => {
  const page = 'content/pages/how-we-survey.md';
  const same = copyOf(sample, (edit) => edit(page, (t) => t.replace('  heading: Ask us about your building', '  heading: Book a survey call')));
  const band = (b) => section(read(b, 'how-we-survey/index.html'), 'cta_band');
  assert.match(band(await build(same, { direction: 'd1' })), /<h2>Start with a twenty-minute call<\/h2>/, 'the home page\'s closing words instead');
  // With no heading anywhere, the core's own words.
  const none = copyOf(sample, (edit) => { edit(page, (t) => t.replace('cta:\n  heading: Ask us about your building\n', 'cta: {}\n')); edit('content/home.md', (t) => t.replace('    heading: Start with a twenty-minute call\n', '')); });
  const b = await build(none, { direction: 'd1' });
  assert.match(band(b), /<h2>Ready to take the next step\?<\/h2>/);
  assert.doesNotMatch(band(b), /<h2>Book a survey call<\/h2>/);
});

test('the problem section may be a statement: a heading and sentences, with no list', async () => {
  const dir = copyOf(sample, (edit) => edit('content/home.md', (t) => {
    const out = t.replace(/    items:\n      - title: Heating that runs to an empty building\n(        .*\n|      - .*\n)+?  offers:/, '    text: "Nobody is paid to look at the *old* kit.\\n\\nSo nobody does."\n  offers:');
    assert.notEqual(out, t);
    return out;
  }));
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await build(dir, { direction });
    if (!b.manifest.theme.section_order.includes('problem')) continue;
    const s = section(read(b, 'index.html'), 'problem');
    assert.match(s, /^<section class="section section--problem section--statement" data-section="problem"><div class="wrap"><div class="section__head"><p class="eyebrow">The usual story<\/p><h2>Most buildings waste energy in places <em>nobody has looked<\/em><\/h2><p class="lead">[^<]+<\/p><\/div><div class="prose"><p>Nobody is paid to look at the <em>old<\/em> kit\.<\/p>\s*<p>So nobody does\.<\/p><\/div><\/div><\/section>$/);
  }
});

test('a page shows no more pictures than the direction\'s imagery setting leaves room for, and the build says which it left out', async () => {
  const none = copyOf(sample, (edit) => edit('brief.json', (b) => { b.taste.imagery.amount.value = 'none'; }));
  const b = await build(none, { direction: 'd1' });
  assert.equal(b.manifest.theme.structure.pictures, 0);
  assert.doesNotMatch(section(read(b, 'index.html'), 'method'), /<figure|with-media/);
  assert.doesNotMatch(mainOf(read(b, 'how-we-survey/index.html')), /page-figure|page-hero__media/);
  assert.ok(b.warnings.some((w) => /^\/ leaves out a picture \(img\/heat-loss\.svg\): this direction's imagery setting/.test(w)), b.warnings.join('\n'));
  assert.ok(b.warnings.some((w) => /^\/how-we-survey\/ leaves out a picture \(img\/meter-week\.svg\)/.test(w)));
  // With room for them, the same pages show them, and no such note is made.
  const d1 = await built(sample, { direction: 'd1' });
  assert.ok(!d1.warnings.some((w) => /leaves out a picture/.test(w)));
});

test('with no colours given, the main colour follows the brief\'s tone, and always reads on its background', () => {
  const light = [1, 2, 3, 4, 5].map((warmth) => defaultPrimary('light', { warmth }, '#ffffff', '#16181d'));
  assert.equal(new Set(light).size, 5, 'five warmths, five colours');
  for (const scheme of ['light', 'dark']) for (const warmth of [1, 2, 3, 4, 5]) for (const saturation of ['muted', 'balanced', 'vivid']) for (const formality of [1, 3, 5]) {
    const p = completePalette(null, scheme, null, { warmth, saturation, formality });
    assert.ok(contrast(p.primary, p.background) >= 4.5, `${scheme} ${warmth} ${saturation} ${formality}: a link reads (${contrast(p.primary, p.background).toFixed(2)})`);
    assert.ok(contrast(p.on_primary, p.primary) >= 4.5, `${scheme} ${warmth} ${saturation} ${formality}: a button's words read (${contrast(p.on_primary, p.primary).toFixed(2)})`);
  }
  // What the brief gives is never changed: its palette, or its brand's first colour.
  assert.equal(completePalette({ primary: '#123456' }, 'light', null, { warmth: 5 }).primary, '#123456');
  assert.equal(completePalette(null, 'light', { colours: ['#0a7f5a'], policy: 'keep_exact' }, { warmth: 5 }).primary, '#0a7f5a');
  // With no tone either, the default is the one it always was.
  assert.equal(completePalette(null, 'light').primary, '#1d4ed8');
  assert.equal(defaultPrimary('dark', {}, '#0f1115', '#f2f3f5'), '#8ab4ff');
});

test('headings set in capitals by the brief put the small labels in capitals too, and nothing else does', async () => {
  const upper = copyOf(sample, (edit) => edit('brief.json', (b) => { b.taste.type.heading_case.value = 'upper'; }));
  const style = (b) => read(b, 'index.html').match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style(await build(upper, { direction: 'd1' })), /--label-case:uppercase/);
  for (const b of await three()) {
    assert.match(style(b), /--label-case:none/);
    assert.doesNotMatch(style(b), /text-transform:\s*uppercase/);
  }
});

// ---------------------------------------------------------------------------
// Every new part is read by the rule on unconfirmed facts, like the rest.
// The sample's brief: p7 "Over 400 buildings surveyed" and p9 (a case study, "17%") wait.
// ---------------------------------------------------------------------------

const home = 'content/home.md';
const audit = 'content/pages/energy-audit.md';
const how = 'content/pages/how-we-survey.md';
const newest = 'content/articles/planning-a-retrofit-in-phases.md';
const second = 'content/articles/half-hourly-meter-data.md';
const park = 'content/pages/case-studies/business-park-heating.md';
const proofLed = { '/taste/layout/hero': 'proof_led' };
// Each: the part, the direction to build, its settings, where the waiting fact is put, what the
// stopped build says, and what the draft of the same site must show (the mark, on that part).
const PARTS = [
  ['the first screen "panel": a figure the copy states without naming its proof line', 'd1', {}, (edit) => edit(home, (t) => t.replace('        label: Buildings surveyed\n        proof: p7\n', '        label: Buildings surveyed\n        source:\n          label: Our files\n')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<div class="hero__panel">[\s\S]*<div data-stat><dt>Buildings surveyed<\/dt><dd>400\+ <span class="to-confirm">to confirm<\/span><\/dd>/)],
  ['the first screen "band"', 'd1', { '/taste/layout/grid': 'ruled_columns' }, (edit) => edit(home, (t) => t.replace('        label: Buildings surveyed\n        proof: p7\n', '        label: Buildings surveyed\n        source:\n          label: Our files\n')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<div class="hero__band">[\s\S]*<div data-stat><dt>Buildings surveyed<\/dt><dd>400\+ <span class="to-confirm">to confirm<\/span><\/dd>/)],
  ['the first screen "statement-drawing": the drawing\'s description', 'd1', { '/taste/layout/hero': 'statement' }, (edit) => edit(home, (t) => t.replace('alt: An assessor with a thermal camera', 'alt: One of over 400 buildings surveyed, and an assessor with a thermal camera')), /^index\.html states what line p7[^\n]*"alt" of a <img>/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<figure class="hero__media hero__media--drawing"><img[^>]* alt="One of over 400 buildings surveyed, and an assessor with a thermal camera[^"]* \(to confirm\)"/)],
  ['the first screen "stacked": the headline', 'd2', { '/taste/layout/align': 'centre' }, (edit) => edit(home, (t) => t.replace('headline: "We walk the building *before* we say a word about it"', 'headline: "We walked 400 buildings *before* yours"')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /fs-stacked[\s\S]*<h1>We walked <span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span><a class="source" data-source/)],
  ['the first screen "front": the lead article\'s words', 'd3', {}, (edit) => edit(newest, (t) => t.replace(/^description: .*$/m, 'description: What 400 surveys taught us about the order in which to insulate, replace controls and change the heating of a building.')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<p class="lead-story__text">What 400 <span class="to-confirm">to confirm<\/span> surveys taught us/)],
  ['the first screen "front": the list of more reading', 'd3', {}, (edit) => edit(second, (t) => t.replace(/^title: .*$/m, 'title: What 400 buildings of meter data tell you')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<div class="more-reading">[\s\S]*<a href="\/insights\/half-hourly-meter-data\/">What 400 <span class="to-confirm">to confirm<\/span> buildings of meter data tell you<\/a>/)],
  ['the first screen "side": the lead article\'s title', 'd3', { '/taste/density': 'airy' }, (edit) => edit(newest, (t) => t.replace(/^title: .*$/m, 'title: Planning a retrofit, after 400 surveys')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<div class="hero__panel hero__lead">[\s\S]*Planning a retrofit, after 400 <span class="to-confirm">to confirm<\/span> surveys<\/a>/)],
  ['the first screen "result": a case\'s figures', 'd1', proofLed, (edit) => edit(park, (t) => t.replace('results:\n', 'results:\n  - value: "400"\n    label: buildings like it surveyed\n')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<div class="hero__panel hero__result">[\s\S]*<div data-stat><dt>buildings like it surveyed<\/dt><dd>400 <span class="to-confirm">to confirm<\/span><\/dd>/)],
  ['the first screen "result": the case\'s title', 'd1', proofLed, (edit) => edit(park, (t) => t.replace(/^title: .*$/m, 'title: One of 400 buildings that heated empty units')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<p class="hero__lead-title"><a[^>]*>One of 400 <span class="to-confirm">to confirm<\/span> buildings that heated empty units<\/a>/)],
  ['the first screen "quote": a customer\'s words that hold the figure', 'd1', proofLed, (edit, dir) => { noCases(edit, dir); edit('brief.json', (b) => { b.proof.find((p) => p.id === 'p4').text = '"The audit paid for itself, as it did in over 400 buildings surveyed before ours." Operations manager, a forty-unit business park'; }); }, /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<figure class="quote hero__panel" data-part="quote">[\s\S]*over 400 buildings surveyed[\s\S]*?<span class="to-confirm">to confirm<\/span>/)],
  ['the first screen "names": a name that holds the figure', 'd1', proofLed, (edit, dir) => { noCases(edit, dir); edit('brief.json', (b) => { b.proof = b.proof.filter((p) => p.type !== 'testimonial'); b.proof.find((p) => p.id === 'p6').text = 'Independent, with over 400 buildings surveyed'; }); edit(home, (t) => t.replace('    quote: p4\n', '')); }, /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'hero'), /<ul class="hero__panel proof-list" role="list">[\s\S]*over 400 buildings surveyed[\s\S]*?<span class="to-confirm">to confirm<\/span>/)],
  ['the masthead\'s standing line', 'd3', {}, (edit) => edit('brief.json', (b) => { b.company.one_liner = 'Independent energy audits. We sell no equipment. Over 400 buildings surveyed.'; }), /states what line p7/,
    (b) => assert.match(headerOf(read(b, 'about/index.html')), /<p class="masthead__line">Independent energy audits\. We sell no equipment\. Over 400 buildings surveyed <span class="to-confirm">to confirm<\/span>\. <span class="masthead__place">/)],
  ['the proof bar: a numeral the copy states', 'd1', {}, (edit) => edit(audit, (t) => t.replace('    - value: "3 weeks"\n      label: From survey to written report', '    - value: "400"\n      label: Buildings behind this report')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(section(read(b, 'energy-audit/index.html'), 'proof_bar'), /<div data-stat><dt>Buildings behind this report<\/dt><dd>400 <span class="to-confirm">to confirm<\/span><\/dd>/)],
  ['the proof bar: a figure\'s note', 'd2', {}, (edit) => edit(audit, (t) => t.replace('note: Longer for a site of more than ten buildings', 'note: Measured over 400 buildings surveyed')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(section(read(b, 'energy-audit/index.html'), 'proof_bar'), /<dd class="figure__note">Measured over 400 buildings surveyed <span class="to-confirm">to confirm<\/span><\/dd>/)],
  ['the proof bar: its label', 'd3', {}, (edit) => edit(audit, (t) => t.replace('  heading: Behind every audit', '  heading: Behind every audit, 400 buildings')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(section(read(b, 'energy-audit/index.html'), 'proof_bar'), /<p class="proof-bar__label">Behind every audit, 400 <span class="to-confirm">to confirm<\/span> buildings<\/p>/)],
  ['a number in a sentence: a closing band\'s line', 'd1', {}, (edit) => edit(audit, (t) => t.replace('  text: One business park cut its heating hours 38% by resetting its time clocks, with no new equipment.', '  text: A print works cut its gas use 17% with a roof alone.')), /energy-audit\/index\.html states what line p9[^\n]*"17%"/,
    (b) => { const band = section(read(b, 'energy-audit/index.html'), 'cta_band'); assert.match(band, /cut its gas use <span class="fig" data-stat>17% <span class="to-confirm">to confirm<\/span><a class="source" data-source href="https:\/\/larkfield\.example\/case-studies\/print-works-roof\/"/); assert.equal(band.split('to-confirm').length, 2, 'marked once, not twice'); }],
  ['a number in a sentence: an inside page\'s headline', 'd2', {}, (edit) => edit(how, (t) => t.replace(/^headline: .*$/m, 'headline: How we surveyed *400 buildings*')), /how-we-survey\/index\.html states what line p7/,
    (b) => { const t = read(b, 'how-we-survey/index.html'); assert.match(t, /<h1>How we surveyed <em><span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span><a class="source" data-source/); assert.equal(mainOf(t).match(/<h1>[\s\S]*?<\/h1>/)[0].split('to-confirm').length, 2); }],
  ['an inside page\'s words for one direction', 'd2', {}, (edit) => edit(audit, (t) => t.replace('    headline: We look at *every room* before we write a line', '    headline: We looked at *400 buildings* before yours')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(read(b, 'energy-audit/index.html'), /<h1>We looked at <em><span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span>/)],
  ['the list of a page\'s parts', 'd3', {}, (edit) => edit(how, (t) => t.replace('## On site', '## On site, 400 times')), /how-we-survey\/index\.html states what line p7/,
    (b) => { const t = mainOf(read(b, 'how-we-survey/index.html')); assert.match(t, /<nav class="rail toc"[\s\S]*?On site, 400 times[\s\S]*?<span class="to-confirm">to confirm<\/span>[\s\S]*?<\/nav>/); assert.match(t, /<h2 id="on-site-400-times">On site, 400 times[\s\S]*?<span class="to-confirm">to confirm<\/span>/); }],
  ['the page\'s call beside the words', 'd2', {}, (edit) => edit(how, (t) => t.replace('  heading: Ask us about your building', '  heading: Ask us, like 400 owners before you')), /how-we-survey\/index\.html states what line p7/,
    (b) => assert.match(mainOf(read(b, 'how-we-survey/index.html')), /<aside class="offer offer--next"><p class="offer__title">Ask us, like 400 <span class="to-confirm">to confirm<\/span> owners before you<\/p>/)],
  ['a page\'s picture', 'd2', {}, (edit) => edit(how, (t) => t.replace('  alt: "A week of half-hourly electricity readings', '  alt: "One of 400 buildings: a week of half-hourly electricity readings')), /how-we-survey\/index\.html states what line p7[^\n]*"alt" of a <img>/,
    (b) => assert.match(mainOf(read(b, 'how-we-survey/index.html')), /<figure class="page-hero__media"><img[^>]* alt="One of 400 buildings: a week of half-hourly electricity readings[^"]* \(to confirm\)"/)],
  ['a picture beside a section', 'd1', {}, (edit) => edit(home, (t) => t.replace('      alt: "Where a typical older commercial building loses heat', '      alt: "Where 400 buildings lose heat')), /^index\.html states what line p7[^\n]*"alt" of a <img>/m,
    (b) => assert.match(section(read(b, 'index.html'), 'method'), /<figure class="media"><img[^>]* alt="Where 400 buildings lose heat: roof, walls, glazing, floor and draughts \(to confirm\)"/)],
  ['more reading under an inside page', 'd3', {}, (edit) => edit(second, (t) => t.replace(/^description: .*$/m, 'description: A week of half-hourly electricity readings from 400 buildings shows what a building uses overnight and at weekends, and what to look for.')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(section(mainOf(read(b, 'energy-audit/index.html')), 'related'), /readings from 400 <span class="to-confirm">to confirm<\/span> buildings shows/)],
  ['more case studies under an inside page', 'd1', proofLed, (edit) => edit(park, (t) => t.replace(/^description: .*$/m, 'description: Forty units on one heating system, like many of the 400 buildings we have seen, and time clocks nobody had set since the units were let.')), /energy-audit\/index\.html states what line p7/,
    (b) => assert.match(section(mainOf(read(b, 'energy-audit/index.html')), 'related'), /like many of the 400 <span class="to-confirm">to confirm<\/span> buildings we have seen/)],
  ['an offer\'s words in one direction', 'd2', {}, (edit) => edit(home, (t) => t.replace('            text: A day on site and a year of meter data, turned into a ranked list of what to fix.', '            text: The same survey as for 400 buildings before yours.')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'offers'), /First, an audit<\/a><\/h3><p>The same survey as for <span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span>/)],
  ['a step of the method, down a line', 'd2', {}, (edit) => edit(home, (t) => t.replace('        text: Twenty minutes about the building, the bills and what worries you. No charge.', '        text: Twenty minutes, as for 400 buildings before. No charge.')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'method'), /<ol class="steps steps--timeline"[\s\S]*as for <span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span>/)],
  ['the problem as a statement', 'd1', {}, (edit) => edit(home, (t) => t.replace(/    items:\n      - title: Heating that runs to an empty building\n(        .*\n|      - .*\n)+?  offers:/, '    text: We have seen it in 400 buildings.\n  offers:')), /^index\.html states what line p7/m,
    (b) => assert.match(section(read(b, 'index.html'), 'problem'), /section--statement[\s\S]*<div class="prose"><p>We have seen it in 400 <span class="to-confirm">to confirm<\/span> buildings\.<\/p>/)],
  ['a case list as a table: a case\'s description', 'd3', {}, (edit) => edit(park, (t) => t.replace(/^description: .*$/m, 'description: Forty units on one heating system, one of 400 buildings whose time clocks nobody had set since the units were let, until we came.')), /states what line p7/,
    (b) => assert.match(section(read(b, 'case-studies/index.html'), 'posts'), /<ul class="grid grid--table cases"[\s\S]*one of 400 <span class="to-confirm">to confirm<\/span> buildings whose time clocks/)],
  ['a case list with the first case large: its figures', 'd2', {}, (edit) => edit(park, (t) => t.replace('results:\n', 'results:\n  - value: "400"\n    label: buildings like it surveyed\n')), /states what line p7/,
    (b) => assert.match(section(read(b, 'case-studies/index.html'), 'posts'), /<ul class="grid grid--asym cases"[\s\S]*<dl class="figures figures--row"><div data-stat><dt>buildings like it surveyed<\/dt><dd>400 <span class="to-confirm">to confirm<\/span><\/dd>/)],
];

for (const [part, direction, settings, change, said, shows] of PARTS) {
  test(`the rule on unconfirmed facts reads ${part}: a build to publish stops, a draft marks`, async () => {
    const dir = withSettings(direction, settings, change);
    const message = await stopped(dir, { direction });
    assert.ok(message, 'the build to publish stopped');
    assert.match(message, said);
    assert.match(message, /Each of these is settled in one of three ways/);
    const draft = await build(dir, { direction, draft: true });
    assert.ok(draft.manifest.unconfirmed.marked.length > 2, 'the draft marked it');
    // Nothing is left unmarked, and the mark is on the part itself: as an element in its text,
    // as words in a picture's description. No mark hides in words kept for a screen reader alone.
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
    shows(draft);
    for (const p of draft.manifest.pages) assert.doesNotMatch(read(draft, p.file), /<span class="sr-only">[^<]*<span class="to-confirm">/, `${p.file}: a mark out of sight`);
  });
}

test('the same waiting fact in one direction\'s words stops that direction only', async () => {
  const dir = copyOf(sample, (edit) => edit(audit, (t) => t.replace('    headline: We look at *every room* before we write a line', '    headline: We looked at *400 buildings* before yours')));
  assert.equal(await stopped(dir, { direction: 'd1' }), null, 'd1 does not hold the words');
  assert.match(await stopped(dir, { direction: 'd2' }), /energy-audit\/index\.html states what line p7/);
});

test('a draft\'s own line is read too: a direction whose name holds a waiting fact', async () => {
  const dir = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions.find((d) => d.id === 'd1').name = 'After 400 buildings'; }));
  const draft = await build(dir, { direction: 'd1', draft: true });
  const strip = read(draft, 'about/index.html').match(/<aside class="draft-strip"[\s\S]*?<\/aside>/)[0];
  assert.match(strip, /<p class="draft-strip__mark">Draft · Direction 1 of 3: After 400 <span class="to-confirm">to confirm<\/span> buildings<\/p>/);
  assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
  assert.ok(draft.manifest.unconfirmed.marked.length > 2);
  // A direction's name is on no page of a build to publish, so that build has nothing to stop on.
  assert.equal(await stopped(dir, { direction: 'd1' }), null);
});

// ---------------------------------------------------------------------------
// One core: the blocks are shared, the marks are the listed ones, the pages stay small.
// ---------------------------------------------------------------------------

test('no block is copied for a direction: one function draws each part, and its arrangements are data', () => {
  const dirOf = (p) => fs.readdirSync(path.join(root, p), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join(p, f));
  const blocks = dirOf('core/blocks');
  for (const file of blocks) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    // No block asks which direction it is building, or names a family to branch on a site.
    assert.doesNotMatch(src, /direction\.id\s*===|direction\.name\s*===|theme\.direction\.id\s*[!=]==/, `${file} does not ask for a direction by name`);
    assert.doesNotMatch(src, /['"]d[1-9]['"]/, `${file} names no direction`);
  }
  // Each part has one function, whatever the number of its arrangements.
  const sections = fs.readFileSync(path.join(root, 'core/blocks/sections.js'), 'utf8');
  for (const part of ['proof_bar', 'problem', 'offers', 'method', 'results', 'case_studies', 'insights']) assert.equal(sections.split(new RegExp(`\\n  ${part}\\(ctx, d\\) \\{`)).length, 2, part);
  assert.equal(sections.split('export function caseList(').length, 2);
  const simple = fs.readFileSync(path.join(root, 'core/blocks/pages/simple.js'), 'utf8');
  assert.equal(simple.split('function layout(').length, 2, 'one layout for every inside page');
  for (const kind of ['service', 'about', 'contact', 'landing', 'legal', 'thanks', 'page', 'case_study', 'case_studies']) assert.match(simple, new RegExp(`export function ${kind}\\(ctx\\) \\{[\\s\\S]*?return layout\\(ctx, \\{`), `${kind} is arranged by layout()`);
  const hero = fs.readFileSync(path.join(root, 'core/blocks/hero.js'), 'utf8');
  assert.equal(hero.split('export function hero(').length, 2);
  assert.equal(hero.split('<h1>').length, 3, 'one h1 in the first screen\'s block, one in the inside page\'s');
  // The structure is derived in one place, from settings the brief already has.
  const structure = fs.readFileSync(path.join(root, 'core/theme/structure.js'), 'utf8');
  assert.deepEqual([...new Set(structure.match(/\/taste\/[a-z_/]+/g))].sort(), ['/taste/density', '/taste/layout/align', '/taste/layout/grid', '/taste/layout/hero', '/taste/layout/nav', '/taste/type/heading_case']);
});

test('every page of every direction carries only the listed marks, no inline style, and stays small', async () => {
  const marks = JSON.parse(fs.readFileSync(path.join(root, 'core/schema/marks.json'), 'utf8'));
  const known = new Set(Object.keys(marks.marks));
  const all = [...await three(), ...await Promise.all(['d1', 'd2', 'd3'].map((direction) => built(sample, { direction, draft: true })))];
  const variants = await Promise.all([['d1', { '/taste/layout/hero': 'statement' }], ['d1', proofLed], ['d1', { '/taste/layout/grid': 'ruled_columns' }], ['d2', { '/taste/layout/align': 'centre' }], ['d3', { '/taste/density': 'airy' }]].map(([direction, settings]) => build(withSettings(direction, settings), { direction, draft: true })));
  for (const b of [...all, ...variants]) {
    for (const p of b.manifest.pages) {
      const t = read(b, p.file);
      for (const m of t.replace(/<script[\s\S]*?<\/script>/g, '').matchAll(/\s(data-[a-z-]+)(?==|\s|>)/g)) assert.ok(known.has(m[1]), `${p.file} carries ${m[1]}, which is not a listed mark`);
      assert.ok(!/<[a-z][^>]* style="/.test(t), `${p.file}: no inline style`);
      const size = zlib.brotliCompressSync(Buffer.from(t), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
      assert.ok(size < 25 * 1024, `${p.file} is ${(size / 1024).toFixed(1)} KB compressed`);
    }
  }
});

test('what a keyboard and a screen reader meet: headings in order, every list of links named, each name once', async () => {
  const all = [...await three(), await built(sample, { direction: 'd3', draft: true })];
  const more = await Promise.all([['d1', { '/taste/layout/hero': 'statement' }], ['d1', proofLed], ['d2', { '/taste/layout/align': 'centre' }], ['d3', { '/taste/density': 'airy' }]].map(([direction, settings]) => build(withSettings(direction, settings), { direction })));
  for (const b of [...all, ...more]) {
    for (const p of b.manifest.pages) {
      const t = read(b, p.file).match(/<body[\s\S]*<\/body>/)[0];
      // Headings never skip a level on the way down.
      let last = 0;
      for (const m of t.matchAll(/<h([1-6])\b/g)) {
        const level = Number(m[1]);
        assert.ok(level <= last + 1, `${p.file}: an h${level} follows an h${last}`);
        last = level;
      }
      // Every <nav> says what it is, and no two on a page say the same.
      const navs = [...t.matchAll(/<nav\b([^>]*)>/g)].map((m) => (m[1].match(/aria-label="([^"]*)"/) || [])[1]);
      assert.ok(navs.every(Boolean), `${p.file}: a list of links with no name`);
      assert.equal(new Set(navs).size, navs.length, `${p.file}: two lists of links called the same (${navs.join(', ')})`);
      // The skip link is the first thing a keyboard reaches, and leads to the page's one main part.
      assert.match(t, /^<body[^>]*>\s*<a class="skip" href="#main">/);
      assert.equal(t.split('id="main"').length, 2);
      // Every picture says what it shows (or that it is decoration), and how large it is.
      for (const img of t.match(/<img\b[^>]*>/g) || []) { assert.match(img, / alt="/); assert.match(img, / width="\d+" height="\d+"/); }
      // A number that only counts a row is not read out; every link has words.
      for (const n of t.match(/<p class="item__n"[^>]*>/g) || []) assert.match(n, /aria-hidden="true"/);
      assert.doesNotMatch(t, /<a\b[^>]*>\s*<\/a>/);
      // No id is given twice (the list of a page's parts links by id).
      const ids = [...t.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
      assert.equal(new Set(ids).size, ids.length, `${p.file}: an id twice (${ids.filter((x, i) => ids.indexOf(x) !== i)})`);
    }
  }
});

// ---------------------------------------------------------------------------
// Stressed words in a heading: by the direction's family, and always seen.
// ---------------------------------------------------------------------------

// A copy of the sample in which one direction is a statement site (two directions of a brief that leaves its first screen free never share a first-screen setting).
const asStatement = (id) => withSettings(id, { '/taste/layout/hero': 'statement' });

test('a statement site carries its family on every page, and the stylesheet sets its stressed words upright in the main colour', async () => {
  const b = await build(asStatement('d2'), { direction: 'd2' });
  for (const file of ['index.html', 'energy-audit/index.html', 'insights/index.html']) assert.match(read(b, file), /<body class="[^"]* struct-statement"/);
  const style = read(b, 'index.html').match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /\.struct-statement h1 em,\.struct-statement h2 em\{font-style:normal;font-weight:inherit;color:var\(--link\);opacity:1\}/);
  assert.match(style, /\.struct-statement \.band h1 em,\.struct-statement \.band h2 em\{font-style:italic\}/);
  for (const other of await three()) assert.doesNotMatch(read(other, 'index.html'), /<body class="[^"]*struct-statement/);
});

test('in a browser: a heading\'s stressed words differ from the words beside them in every family, on a band too', { skip, timeout: 120000 }, async () => {
  need();
  const browser = await chromium.launch();
  // What a reader sees of each stressed run: its slant, its colour, the heading's colour, and how it reads on what is behind it.
  const seen = async (b) => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    await page.setContent(read(b, 'index.html'));
    const out = await page.evaluate(() => {
      const lum = (c) => { const [r, g, bl] = c.match(/[\d.]+/g).map(Number).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
      const behind = (el) => { for (let at = el; at; at = at.parentElement) { const c = getComputedStyle(at).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
      const probe = (v) => { const p = document.createElement('span'); p.style.color = `var(${v})`; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
      return [...document.querySelectorAll('h1 em, h2 em')].map((em) => {
        const s = getComputedStyle(em); const a = lum(s.color); const c = lum(behind(em));
        return { words: em.textContent, slant: s.fontStyle, colour: s.color, heading: getComputedStyle(em.parentElement).color, reads: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05), band: Boolean(em.closest('.band')), main: probe('--link'), second: probe('--accent') };
      });
    });
    await page.close();
    return out;
  };
  try {
    // A statement site on a light page: upright, in the main colour.
    const plain = await seen(await build(asStatement('d2'), { direction: 'd2' }));
    assert.ok(plain.length >= 1);
    for (const e of plain.filter((x) => !x.band)) { assert.equal(e.slant, 'normal', e.words); assert.equal(e.colour, e.main, e.words); assert.notEqual(e.colour, e.heading, e.words); }
    // A statement site whose first screen is a band: there the stressed words keep their slant.
    const banded = await seen(await build(asStatement('d1'), { direction: 'd1' }));
    assert.ok(banded.some((e) => e.band), 'the first direction of the sample opens on a band');
    for (const e of banded.filter((x) => x.band)) assert.equal(e.slant, 'italic', e.words);
    // The other families: in italics; in the second colour where they stand on the page's own background.
    for (const b of await three()) {
      const all = await seen(b);
      assert.ok(all.length >= 1);
      for (const e of all) { assert.equal(e.slant, 'italic', e.words); if (!e.band) assert.equal(e.colour, e.second, e.words); }
    }
    // Whatever the family, a stressed run differs from its heading by slant or by colour, and reads.
    for (const e of [...plain, ...banded]) { assert.ok(e.slant === 'italic' || e.colour !== e.heading, `${e.words}: no stress left`); assert.ok(e.reads >= 3, `${e.words}: reads at ${e.reads.toFixed(2)}`); }
  } finally { await browser.close(); }
});

// ---------------------------------------------------------------------------
// In a browser: nothing scrolls sideways, the draft's line covers nothing, the order holds.
// ---------------------------------------------------------------------------

test('in a browser, at 1366 and at 390 pixels: no page of any direction scrolls sideways, and a draft\'s fixed line covers nothing', { skip, timeout: 240000 }, async () => {
  need();
  const http = await import('node:http');
  const types = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
  const serve = (pub) => new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p.endsWith('/')) p += 'index.html';
      const f = path.join(pub, p);
      if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const browser = await chromium.launch();
  try {
    for (const direction of ['d1', 'd2', 'd3']) {
      const b = await built(sample, { direction, draft: true });
      const server = await serve(b.pub);
      const base = `http://127.0.0.1:${server.address().port}`;
      for (const [width, height] of [[1366, 900], [390, 800]]) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
        const page = await context.newPage();
        for (const at of ['/', '/energy-audit/', '/how-we-survey/', '/case-studies/', '/insights/', '/contact/']) {
          await page.goto(base + at, { waitUntil: 'load' });
          const m = await page.evaluate(() => {
            const mark = document.querySelector('.draft-strip__mark').getBoundingClientRect();
            const body = getComputedStyle(document.body);
            const last = document.querySelector('.site-footer');
            window.scrollTo(0, document.documentElement.scrollHeight);
            const foot = last.getBoundingClientRect();
            const markEnd = document.querySelector('.draft-strip__mark').getBoundingClientRect();
            return {
              over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              markBottom: Math.round(window.innerHeight - mark.bottom), markHeight: mark.height, markWidth: mark.width, view: document.documentElement.clientWidth,
              pad: parseFloat(body.paddingBottom), footEnd: foot.bottom, markTop: markEnd.top,
              position: getComputedStyle(document.querySelector('.draft-strip__mark')).position,
            };
          });
          const where = `${direction} ${at} at ${width}`;
          assert.equal(m.over, 0, `${where}: scrolls sideways by ${m.over}px`);
          assert.equal(m.position, 'fixed', where);
          assert.equal(m.markBottom, 0, `${where}: the line is at the window's lower edge`);
          assert.ok(m.markHeight <= m.pad + 0.5, `${where}: the page ends a line lower (${m.pad}px) than the line is tall (${m.markHeight}px)`);
          assert.ok(m.footEnd <= m.markTop + 0.5, `${where}: at the end of the page the footer's last line is above the draft's line`);
        }
        // By keyboard: the first stop is the skip link, and on a journal's inside page the list
        // of the page's parts is met before the words it lists.
        await page.goto(`${base}/energy-audit/`, { waitUntil: 'load' });
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.className), 'skip', `${direction} at ${width}: the skip link first`);
        const order = await page.evaluate(() => {
          const y = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null; };
          const x = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().left) : null; };
          return { toc: y('.toc'), tocX: x('.toc'), prose: y('.prose'), proseX: x('.prose'), form: y('[data-lead-form]'), faq: y('.faq'), railX: x('.rail--sticky, .rail--faq') };
        });
        if (direction === 'd3') assert.ok(width > 900 ? order.tocX < order.proseX : order.toc < order.prose, `${direction} at ${width}: the list of parts comes first`);
        if (direction !== 'd3' && width > 900) assert.ok(order.railX > order.proseX, `${direction} at ${width}: what stands beside the words is to their right`);
        if (width < 900 && order.railX !== null) assert.ok(Math.abs(order.railX - order.proseX) < 40, `${direction} at ${width}: on a phone it stands under them`);
        await context.close();
      }
      server.close();
    }
  } finally { await browser.close(); }
});
