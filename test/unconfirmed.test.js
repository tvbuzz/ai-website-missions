// What nobody has confirmed is in no build to publish, wherever it stands. These tests hold
// the build to that as a rule and not as a list of places: the gate reads what was written,
// so most of them put a waiting fact somewhere new and ask only that the build finds it.
// Every company, person and figure here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { waitingFacts, watcher, exitGate, readAgain, MARK, unmarked, NOT_READ } from '../core/foundation/unconfirmed.js';
import { DESCRIPTION } from '../core/foundation/head-rules.js';
import { validateGraph } from '../core/foundation/jsonld/validate.js';
import { pageMisses } from '../check/score.js';
import { root, sample, minimal, tmp, built, copyOf, read, generatorCopy, browserTests } from './helpers.js';

const { skip, need } = browserTests();

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('u'), quiet: true, ...options });
const graphOf = (pageHtml) => JSON.parse(pageHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
const node = (pageHtml, type) => graphOf(pageHtml).find((n) => [].concat(n['@type']).includes(type));
const stopped = async (dir, options = {}) => {
  try { await build(dir, options); } catch (e) { return e.problems ? e.problems.join('\n') : String(e.stack); }
  return null;
};
const SPAN = '<span class="to-confirm">to confirm</span>';
// The sample's brief: p7 "Over 400 buildings surveyed" and p9 (a case study, "17%") wait to be
// confirmed; p5, a client's name, may not be shown at all; p1 ("since 2012") is confirmed.
const about = 'content/pages/about.md';
const anArticle = 'content/articles/what-an-energy-audit-covers.md';
const after = (line, more) => (t) => { assert.ok(t.includes(line), `the sample still has the line "${line}"`); return t.replace(line, `${line}\n${more}`); };

// ---------------------------------------------------------------------------
// The rule: a build to publish stops, wherever the fact stands.
// ---------------------------------------------------------------------------

const PLACES = [
  ['a page\'s text', (edit) => edit(about, (t) => `${t}\n\nSo far we have surveyed over 400 buildings.\n`), /about\/index\.html states what line p7 of the brief's proof holds, which waits to be confirmed: "400" in a <p>/],
  ['a page\'s title', (edit) => edit(about, (t) => t.replace('title: About Larkfield', 'title: 400 buildings and counting')), /about\/index\.html states what line p7[^\n]*"400"/],
  ['a page\'s description', (edit) => edit(about, (t) => t.replace(/^description: .*$/m, 'description: Larkfield is a small firm of energy assessors in Leeds, with over 400 buildings surveyed and a rule to sell nothing.')), /about\/index\.html states what line p7[^\n]*the description tag|about\/index\.html states what line p7/],
  ['a page\'s headline', (edit) => edit(about, (t) => t.replace(/^headline: .*$/m, 'headline: Over 400 buildings surveyed')), /about\/index\.html states what line p7[^\n]*"Over 400 buildings surveyed"|about\/index\.html states what line p7/],
  ['a question and its answer', (edit) => edit('content/pages/energy-audit.md', after('faq:', '  - q: How many buildings have you seen?\n    a: Over 400 buildings surveyed, most of them small.')), /energy-audit\/index\.html states what line p7/],
  ['a picture\'s description', (edit) => edit(about, (t) => t.replace('![An assessor with a thermal camera', '![One of over 400 buildings surveyed: an assessor with a thermal camera')), /about\/index\.html states what line p7[^\n]*"alt" of a <img>/],
  ['an offer\'s one line in the brief', (edit) => edit('brief.json', (b) => { b.offers[0].one_liner = 'The survey behind over 400 buildings surveyed, for yours.'; }), /index\.html states what line p7/],
  ['the company\'s one line in the brief', (edit) => edit('brief.json', (b) => { b.company.one_liner = 'Independent energy audits. We sell no equipment. Over 400 buildings surveyed.'; }), /privacy\/index\.html states what line p7/],
  ['the company\'s description in the brief', (edit) => edit('brief.json', (b) => { b.company.description += ' It has surveyed 400 buildings.'; }), /llms\.txt states what line p7/],
  ['an article\'s text, and so both feeds', (edit) => edit(anArticle, (t) => `${t}\n\nWe say this after 400 surveys.\n`), /feed\.xml states what line p7[\s\S]*feed\.json states what line p7/],
  ['a section of the home page', (edit) => edit('content/home.md', (t) => t.replace('heading: What clients get back', 'heading: What 400 clients get back')), /^index\.html states what line p7/m],
  ['a line of the settings', (edit) => edit('site.json', (s) => { s.notice = 'A sample site. Over 400 buildings surveyed.'; }), /thanks\/index\.html states what line p7/],
  ['a lead offer in the settings', (edit) => edit('site.json', (s) => { s.lead_offers[0].text = 'Written after 400 surveys.'; }), /states what line p7/],
  ['a case study\'s name, with no figure in it', (edit) => edit(about, (t) => `${t}\n\nOne of them was the print works, Bradford (roof insulation).\n`), /about\/index\.html states what line p9 of the brief's proof holds[^\n]*"print works, Bradford \(roof insulation"/],
  ['a headline with part of the words in italics', (edit) => edit(about, (t) => t.replace(/^headline: .*$/m, 'headline: Over *400 buildings* surveyed')), /about\/index\.html states what line p7[^\n]*"Over 400 buildings surveyed"/],
  ['a sentence with a link in the middle of the words', (edit) => edit(about, (t) => `${t}\n\nRead about the print works, [Bradford](/contact/) (roof insulation).\n`), /about\/index\.html states what line p9[^\n]*"print works, Bradford \(roof insulation"/],
  ['a case study\'s figure', (edit) => edit(about, (t) => `${t}\n\nA roof alone can cut gas use by 17%.\n`), /about\/index\.html states what line p9[^\n]*"17%"/],
];

for (const [where, change, said] of PLACES) {
  test(`a build to publish stops on an unconfirmed fact in ${where}`, async () => {
    const dir = copyOf(sample, change);
    const message = await stopped(dir);
    assert.ok(message, 'the build stopped');
    assert.match(message, said);
    assert.match(message, /Each of these is settled in one of three ways/);
    // The same site as a draft builds, and carries the mark.
    const draft = await build(dir, { draft: true });
    assert.ok(draft.manifest.unconfirmed.marked.length > 2, 'the draft marked it');
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, []);
  });
}

test('the sample sites build to publish in every direction: what waits is in none of them', async () => {
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await built(sample, { direction });
    const everything = [...b.manifest.pages.map((p) => read(b, p.file)), read(b, 'feed.xml'), read(b, 'feed.json'), read(b, 'llms.txt')].join('\n');
    assert.ok(!/\b400\b/.test(everything.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/https?:\/\/[^\s"<]+/g, '')), 'the figure that waits is nowhere');
    assert.ok(!everything.includes('Calder Mills'));
    assert.ok(!everything.includes('to confirm'));
    assert.deepEqual(b.manifest.unconfirmed.watched.map((w) => [w.id, w.state]), [['p5', 'no'], ['p7', 'confirm_first'], ['p9', 'confirm_first']]);
    assert.equal(b.manifest.unconfirmed.marked, undefined);
  }
  assert.ok(await built(minimal), 'a brief with nothing waiting builds as before');
});

test('what the brief says may not be shown stops a draft too', async () => {
  const dir = copyOf(sample, (edit) => edit(about, (t) => `${t}\n\nWe began at Calder Mills Business Park.\n`));
  for (const draft of [false, true]) {
    assert.match(await stopped(dir, { draft }), /about\/index\.html states what line p5 of the brief's proof holds, which may not be shown: "Calder Mills Business Park"/);
  }
});

// ---------------------------------------------------------------------------
// A rule of the build, not a list of places.
// ---------------------------------------------------------------------------

const facts = (proof, settings = {}) => {
  const w = waitingFacts({ proof }, settings);
  assert.deepEqual(w.problems, []);
  return w.facts;
};
const waits = [{ id: 'p1', type: 'statistic', text: 'Over 900 kitchens fitted', may_show: 'confirm_first' }];

test('the gate reads a kind of element, attribute, data key and file that nothing has registered', () => {
  const html = (body, head = '') => `<!doctype html><html><head><title>A page</title>${head}</head><body>${body}</body></html>`;
  const cases = {
    'an element nobody has seen': html('<kitchen-card><slot-text>Over 900 kitchens fitted</slot-text></kitchen-card>'),
    'an attribute nobody has seen': html('<div caption-line="900 kitchens so far">Words</div>'),
    'an aria label': html('<nav aria-label="Over 900 kitchens fitted">x</nav>'),
    'a new head tag': html('<p>x</p>', '<meta name="invented:claim" content="900 kitchens">'),
    'a new key in the schema data': html('<p>x</p>', '<script type="application/ld+json">{"@graph":[{"@type":"Thing","slogan":["x",{"deep":"Over 900 kitchens fitted"}]}]}</script>'),
    'a number in the schema data': html('<p>x</p>', '<script type="application/ld+json">{"@graph":[{"@type":"Thing","numberOfKitchens":900}]}</script>'),
    'data for a script': html('<p>x</p>', '<script type="application/json" id="x">{"words":{"claim":"900 kitchens"}}</script>'),
    'a field\'s value': html('<form><input type="hidden" name="note" value="900 kitchens"></form>'),
    'a mark of the build\'s own': html('<p data-invented="900 kitchens">x</p>'),
    'text outside any block': html('900 kitchens'),
    'a comment in the markup': html('<p>x</p><!-- 900 kitchens, says the owner -->'),
    'words split by markup': html('<p>Over <strong>900</strong> <a href="/k/">kitchens</a> <em>fitted</em></p>'),
    'a word split by a soft hyphen': html('<p>Over 900 kit\u00ADchens fitted</p>'),
    'a figure split by markup': html('<p>We fitted <span class="big">9</span>00 of them, or 9<wbr>00.</p>'),
    'words in no block, split by markup': html('<div>Over <b>900</b> <i>kitchens</i> fitted</div>'),
    'an attribute in single quotes': html("<div title='Over 900 kitchens fitted'>x</div>"),
    'an attribute with no quotes': html('<div title=900>x</div>'),
    'schema data whose type is written in single quotes': html('<p>x</p>', "<script type='application/ld+json'>{\"slogan\":\"900 kitchens\"}</script>"),
    'digits written as their numbers': html('<p>We fitted &#57;00 of them, or &#x39;00.</p>'),
    'digits of full width': html('<p>We fitted \uff19\uff10\uff10 of them.</p>'),
    'an ordinal': html('<p>This was our 900th kitchen.</p>'),
  };
  for (const [what, page] of Object.entries(cases)) {
    const r = exitGate({ pages: [{ path: '/', file: 'index.html', html: page }], files: {}, facts: facts(waits), draft: false });
    assert.equal(r.stops.length >= 1, true, `found in ${what}`);
    assert.equal(r.stops[0].fact.id, 'p1');
  }
  // A draft marks what it can, once, and says what it cannot.
  const split = { path: '/', file: 'index.html', html: cases['words split by markup'] };
  assert.deepEqual(exitGate({ pages: [split], files: {}, facts: facts(waits), draft: true }).unmarked, []);
  assert.equal(split.html.split('to-confirm').length, 2);
  assert.match(split.html, /<em>fitted <span class="to-confirm">to confirm<\/span><\/em>/);
  for (const what of ['a comment in the markup', 'a field\'s value', 'a mark of the build\'s own']) {
    const r = exitGate({ pages: [{ path: '/', file: 'index.html', html: cases[what] }], files: {}, facts: facts(waits), draft: true });
    assert.deepEqual([r.stops.length, r.marked.length, r.unmarked.length], [0, 0, 1], what);
  }
  const files = {
    'humans.txt': 'Made by people.\nOver 900 kitchens fitted.\n',
    'facts.json': JSON.stringify({ any: { key: ['900 kitchens'] } }),
    'not-json.json': '{ this is not JSON, and says 900 kitchens',
    'extra.xml': '<?xml version="1.0"?><list><entry><note>900 kitchens</note><body><![CDATA[<p>Over 900 kitchens fitted</p>]]></body></entry></list>',
    'page.md': '# 900 kitchens',
  };
  const r = exitGate({ pages: [], files: { ...files }, facts: facts(waits), draft: false });
  assert.deepEqual([...new Set(r.stops.map((s) => s.file))].sort(), Object.keys(files).sort());
  // A feed's attributes hold words too; a draft marks them there, in the quotes they came in.
  const atom = "<feed><entry><category term='trade' label='900 kitchens'/><link href=\"https://x.example/900/\" title=\"Over 900 kitchens fitted\" length=\"900\"/></entry></feed>";
  assert.deepEqual(exitGate({ pages: [], files: { 'atom.xml': atom }, facts: facts(waits), draft: false }).stops.map((s) => s.place), ['atom.xml, "label" of a <category>', 'atom.xml, "title" of a <link>', 'atom.xml, "title" of a <link>']);
  const marked = { 'atom.xml': atom };
  assert.deepEqual(exitGate({ pages: [], files: marked, facts: facts(waits), draft: true }).unmarked, []);
  assert.equal(marked['atom.xml'], atom.replace("label='900 kitchens'", "label='900 kitchens (to confirm)'").replace('title="Over 900 kitchens fitted"', 'title="Over 900 kitchens fitted (to confirm)"'));
  // An attribute in single quotes keeps them when it is marked, and a figure split by markup is marked once.
  const quoted = { path: '/', file: 'index.html', html: cases['an attribute in single quotes'] };
  exitGate({ pages: [quoted], files: {}, facts: facts(waits), draft: true });
  assert.match(quoted.html, /<div title='Over 900 kitchens fitted \(to confirm\)'>/);
  const cut = { path: '/', file: 'index.html', html: html('<p>We fitted <b>9</b>00 of them.</p>') };
  exitGate({ pages: [cut], files: {}, facts: facts(waits), draft: true });
  assert.equal(cut.html.includes('<p>We fitted <b>9</b>00 <span class="to-confirm">to confirm</span> of them.</p>'), true, cut.html);
  // Thousands are the same number however they are grouped.
  const many = watcher(facts([{ id: 't', type: 'statistic', text: 'Some 2,400 visits a year', may_show: 'confirm_first' }]));
  for (const written of ['2400', '2,400', '2.400', '2\u00a0400', '2\u202f400', '2,400th']) assert.equal(many(`We made ${written} visits.`).length, 1, written);
  for (const written of ['24,00', '12,400', '2 400 000', '2.4']) assert.equal(many(`We made ${written} visits.`).length, 0, written);
  // A picture drawn in SVG holds words too. A draft cannot mark them, and says so.
  const pictures = new Map([['/assets/chart.abc12345.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text x="1" y="2">900 kitchens</text></svg>')], ['/assets/photo.abc12345.jpg', Buffer.from('900 kitchens')]]);
  assert.deepEqual(exitGate({ pages: [], files: {}, pictures, facts: facts(waits), draft: false }).stops.map((s) => s.file), ['/assets/chart.abc12345.svg']);
  const inDraft = exitGate({ pages: [], files: {}, pictures, facts: facts(waits), draft: true });
  assert.deepEqual([inDraft.stops.length, inDraft.marked.length, inDraft.unmarked.length], [0, 0, 1]);
  // In a picture the measures are no figures, and the words for a reader are words.
  const drawn = (svg) => exitGate({ pages: [], files: {}, pictures: new Map([['/assets/a.abc12345.svg', Buffer.from(svg)]]), facts: facts(waits), draft: false }).stops.length;
  assert.equal(drawn('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 900" width="900"><rect x="900" y="0" width="900" height="900"/><path d="M900 0 L0 900"/></svg>'), 0);
  assert.equal(drawn('<svg xmlns="http://www.w3.org/2000/svg" aria-label="900 kitchens"><rect width="9"/></svg>'), 1);
  // A file of words the site ships beside its pages is read as it stands; a photograph is not.
  const shipped = new Map([['/assets/list.abc12345.txt', Buffer.from('Our list.\nOver 900 kitchens fitted.\n')], ['/assets/talk.abc12345.vtt', Buffer.from('00:01.000 --> 00:04.000\nWe have fitted 900 of them.\n')], ['/assets/site.abc12345.css', Buffer.from('.a{width:900px;content:"900 kitchens"}')]]);
  assert.deepEqual([...new Set(exitGate({ pages: [], files: {}, pictures: shipped, facts: facts(waits), draft: false }).stops.map((s) => s.file))], ['/assets/list.abc12345.txt', '/assets/talk.abc12345.vtt']);
  const shippedDraft = exitGate({ pages: [], files: {}, pictures: shipped, facts: facts(waits), draft: true });
  assert.deepEqual([shippedDraft.stops.length, shippedDraft.marked.length, shippedDraft.unmarked.length > 0], [0, 0, true]);
  // The files that are not read are named, each with its reason, and hold addresses or settings only.
  assert.deepEqual(Object.keys(NOT_READ).sort(), ['_headers', '_redirects', 'robots.txt', 'sitemap.xml']);
  assert.equal(exitGate({ pages: [], files: { 'sitemap.xml': '<urlset><url><loc>https://x.example/900/</loc></url></urlset>' }, facts: facts(waits), draft: false }).stops.length, 0);
  const settings = { _headers: '/*\n  Cache-Control: max-age=900\n', _redirects: '/900 /kitchens/ 301\n', 'robots.txt': 'Crawl-delay: 900\n', 'sitemap.xml': '<urlset><url><priority>900</priority></url></urlset>' };
  assert.equal(exitGate({ pages: [], files: { ...settings }, facts: facts(waits), draft: false }).stops.length, 0);
  // The same lines in a file of any other name are read.
  assert.equal(exitGate({ pages: [], files: { 'notes.txt': settings._headers }, facts: facts(waits), draft: false }).stops.length, 1);
});

test('what the build writes as a count, a size or a moment of its own is no statement', () => {
  // A line that waits with a bare figure: "11" is then looked for everywhere.
  const eleven = facts([{ id: 'y', type: 'statistic', text: 'Eleven fitters, 11 vans and 39 apprentices', may_show: 'confirm_first' }]);
  const stops = (given) => exitGate({ pages: given.html ? [{ path: '/', file: 'index.html', html: given.html }] : [], files: given.files || {}, facts: eleven, draft: false }).stops.map((s) => s.words);
  const page = (body, head = '') => `<!doctype html><html><head><title>A page</title>${head}</head><body>${body}</body></html>`;
  // A date the build wrote from a page's own "updated" line stands in a time element.
  assert.deepEqual(stops({ html: page('<p>Updated <time datetime="2026-05-11">11 May 2026</time></p>') }), []);
  assert.deepEqual(stops({ html: page('<p>We now run 11 vans.</p>') }), ['11']);
  // In schema data: the names under which the build writes its own counts and moments.
  const data = (o) => page('<p>x</p>', `<script type="application/ld+json">${JSON.stringify({ '@graph': [{ '@type': 'Thing', ...o }] })}</script>`);
  assert.deepEqual(stops({ html: data({ wordCount: 11, position: 11, copyrightYear: 11, dateModified: '2026-05-11', width: 11, numberOfItems: 11 }) }), []);
  assert.deepEqual(stops({ html: data({ numberOfEmployees: 11 }) }), ['11']);
  assert.deepEqual(stops({ html: data({ foundingDate: '2026-05-11' }) }), ['11']);
  // In a feed: the elements that hold a moment.
  const feed = (inner) => ({ files: { 'extra.xml': `<?xml version="1.0"?><feed><entry>${inner}</entry></feed>` } });
  assert.deepEqual(stops(feed('<updated>2026-05-11</updated><published>2026-05-11</published><lastmod>2026-05-11</lastmod>')), []);
  assert.deepEqual(stops(feed('<summary>We now run 11 vans.</summary>')), ['11']);
  // A character written as its number ("&#39;" is an apostrophe) is no figure.
  assert.deepEqual(stops({ html: page('<p>The firm&#39;s vans, and Smith &amp; Sons&#39; too.</p>') }), []);
  assert.deepEqual(stops(feed('<summary>The firm&#39;s vans</summary>')), []);
  assert.deepEqual(stops({ html: page('<p>The firm&#39;s 39 apprentices</p>') }), ['39']);
});

test('a block or a file that is added to the generator later cannot carry an unconfirmed fact past the gate', async () => {
  // A copy of the generator gets a footer line no test knew, an attribute no list names, and a
  // file the build never wrote before. Nothing is registered anywhere for any of them.
  const company = (edit) => edit('brief.json', (b) => { b.company.based_in = 'Leeds, where over 400 buildings surveyed began'; });
  const changes = {
    'a new line in the footer': (edit) => edit('core/blocks/frame.js', (t) => t.replace('<p>${site.oneLiner}</p>', '<p>${site.oneLiner}</p><p class="new-line">${ctx.brief.company.based_in}</p>')),
    'a new attribute on the footer': (edit) => edit('core/blocks/frame.js', (t) => t.replace('<p>${site.oneLiner}</p>', '<p new-words="${ctx.brief.company.based_in}">${site.oneLiner}</p>')),
    'a new key in the schema data': (edit) => edit('core/foundation/jsonld/nodes/organization.js', (t) => t.replace('name: site.name,', 'name: site.name, slogan: site.basedIn,')) || undefined,
    'a new file beside the pages': (edit) => edit('core/build.js', (t) => t.replace("'robots.txt': robots(", "'humans.txt': `Made in ${brief.company.based_in}.\\n`,\n    'robots.txt': robots(")),
  };
  for (const [what, change] of Object.entries(changes)) {
    const gen = generatorCopy((edit) => {
      change(edit);
      if (what.includes('schema')) edit('core/build.js', (t) => t.replace('since,\n    language:', 'since, basedIn: c.based_in,\n    language:'));
    });
    const { buildSite: changed } = await import(pathToFileURL(path.join(gen, 'core/index.js')).href);
    const dir = copyOf(sample, company);
    await assert.rejects(changed({ siteDir: dir, outDir: tmp('g'), quiet: true }), (e) => /states what line p7 of the brief's proof holds/.test(e.problems.join('\n')), what);
    const draft = await changed({ siteDir: dir, outDir: tmp('g'), quiet: true, draft: true });
    assert.ok(draft.manifest.unconfirmed.marked.some((m) => m.fact === 'p7'), `${what}: marked in a draft`);
  }
});

test('what the gate takes from a line of the proof, and what it leaves alone', () => {
  const proof = [
    { id: 'a', type: 'statistic', text: 'Over 900 kitchens fitted since 2011, 6% of them twice', may_show: 'confirm_first' },
    { id: 'b', type: 'years_in_business', text: 'Fitting kitchens since 2011', may_show: 'yes' },
    { id: 'c', type: 'client_name', text: 'Harvest (the cafe on Mill Lane, not the farm shop)', may_show: 'confirm_first' },
    { id: 'd', type: 'testimonial', text: '"They came when they said they would." Head of estates at a housing trust', may_show: 'confirm_first' },
    { id: 'e', type: 'partner', text: 'Östlund & Sörén Joinery', may_show: 'no' },
    { id: 'f', type: 'case_study', text: 'School kitchen, Hull: 3 days from strip-out to service.', may_show: 'confirm_first' },
  ];
  const look = watcher(facts(proof));
  const found = (t) => look(t).map((h) => `${h.fact.id}:${h.words}`);
  // Its figures, written as a reader writes them.
  assert.deepEqual(found('We have fitted 900 of them.'), ['a:900']);
  assert.deepEqual(found('We have fitted 900+ of them, or 9,00.'), ['a:900']);
  assert.deepEqual(found('Callbacks: 6%. Or 6 percent.'), ['a:6%', 'a:6 percent']);
  // A figure a confirmed line also holds is confirmed. A single digit without its unit says nothing.
  assert.deepEqual(found('Since 2011 we have had 6 vans and 3 fitters.'), []);
  // A part of a word or a code is no figure; an address and a moment are no statement.
  assert.deepEqual(found('Model 900W, room B900, see https://example.com/900/ or mail 900@example.com, 2026-11-05T09:00:00Z, call tel:+44900'), []);
  // The line's own words, whatever the capitals, accents and punctuation.
  assert.deepEqual(found('OVER 900 KITCHENS — fitted, since 2011; 6% of them twice!').includes('a:OVER 900 KITCHENS — fitted, since 2011; 6% of them twice'), true);
  // A name of one word that is also a common word is found only as a name.
  assert.deepEqual(found('Our harvest of orders was good this year. We fitted Harvest last spring.'), ['c:Harvest']);
  // A quotation: its words, and a signature long enough to be one.
  assert.deepEqual(found('As one client put it, they came when they said they would.'), ['d:they came when they said they would']);
  assert.deepEqual(found('Thanks to the head of estates at a housing trust.'), ['d:head of estates at a housing trust']);
  // A partner's name, and a case study's name without its result.
  assert.deepEqual(found('Made with Ostlund & Soren Joinery.').map((x) => x.slice(0, 2)), ['e:']);
  assert.deepEqual(found('The school kitchen, Hull, was the quickest.'), ['f:school kitchen, Hull']);
  assert.equal(facts(proof).find((f) => f.id === 'e').state, 'no');
  // A figure the line gives with its unit is looked for with a unit; one it gives bare, anywhere.
  const rate = [{ id: 'r', type: 'case_study', text: 'Bakery, Hull: 47% of callers book, a 16x return and £3M raised over a 30-month run, open 24/7 since Q4 \'25.', may_show: 'confirm_first' }];
  const plain = watcher(facts(rate));
  const figures = (t) => plain(t).map((h) => h.words);
  assert.deepEqual(figures('We have 47 vans and 16 months of data. Call +44 113 496 0123 or +44 (0)20 7946 0000.'), []);
  assert.deepEqual(figures('That is 47% of them, or 47 percent, or 47 per cent.'), ['47%', '47 percent', '47 per cent']);
  assert.deepEqual(figures('A return of 16x, 16X, 16×, 16 times or 16-fold.'), ['16x', '16X', '16×', '16 times', '16-fold']);
  assert.deepEqual(figures('They raised £3m, or $3M.'), ['£3m', '$3M']);
  assert.deepEqual(figures('After 30 months, or a 30-month run.'), ['30', '30']);
  assert.deepEqual(figures('We answer 24/7, as in Q4 \'25 and in 2025.'), []);
  // A telephone number is no count, also where a waiting line holds the same digits bare.
  assert.deepEqual(figures('Call +33 1 99 00 30 30.'), []);
  assert.deepEqual(figures('Call 30 of them.'), ['30']);
  const always = watcher(facts([{ id: 'h', type: 'statistic', text: '24 engineers and 7 depots', may_show: 'confirm_first' }]));
  assert.deepEqual(always('We answer 24/7.').map((h) => h.words), []);
  assert.deepEqual(always('We have 24 of them.').map((h) => h.words), ['24']);
  // A quotation of two words is still the customer's words.
  const short = watcher(facts([{ id: 'q', type: 'testimonial', text: '"Spotless work." Site manager', may_show: 'confirm_first' }]));
  assert.deepEqual(short('One client called it spotless work, and paid early.').map((h) => h.words), ['spotless work']);
  assert.deepEqual(short('Ask the site manager.').map((h) => h.words), []);
  assert.deepEqual(facts(rate)[0].numbers, [{ core: '47', unit: true }, { core: '16', unit: true }, { core: '3', unit: true }, { core: '30', unit: false }]);
  // The settings can ask for the bare number all the same.
  const wide = watcher(facts(rate, { unconfirmed: [{ proof: 'r', words: ['47'] }] }));
  assert.deepEqual(wide('We have 47 vans.').map((h) => h.words), ['47']);
  // A line of names: each name, without what describes it. A headline the press wrote: its words.
  const names = [
    { id: 'n1', type: 'partner', text: 'Harbour & Vane, a firm of building surveyors', may_show: 'confirm_first' },
    { id: 'n2', type: 'client_name', text: 'Clients who agreed to be named: Dovecote Dairy, Pell & Sons, Marrow Lane School and the Old Tannery.', may_show: 'confirm_first' },
    { id: 'n3', type: 'press', text: 'The Northern Ledger, 4 May 2026: "A small firm that tells owners what not to buy"', may_show: 'confirm_first' },
  ];
  const named = watcher(facts(names));
  const who = (t) => named(t).map((h) => `${h.fact.id}:${h.words}`);
  assert.deepEqual(who('We work with the surveyors Harbour & Vane, to offer more.'), ['n1:Harbour & Vane']);
  assert.deepEqual(who('For Dovecote Dairy, for Marrow Lane School and for Pell and Sons.'), ['n2:Dovecote Dairy', 'n2:Marrow Lane School']);
  assert.deepEqual(who('The press called us a small firm that tells owners what not to buy.'), ['n3:a small firm that tells owners what not to buy']);
  assert.deepEqual(who('A firm of building surveyors agreed to be named, and others did not.'), []);
});

// ---------------------------------------------------------------------------
// A draft shows what waits, marked where it stands.
// ---------------------------------------------------------------------------

test('a draft marks an unconfirmed fact in text, in an attribute, in the head, in schema data, in the feeds and in llms.txt', async () => {
  const dir = copyOf(sample, (edit) => {
    edit(anArticle, (t) => t.replace(/^title: .*$/m, 'title: What 400 energy audits of commercial buildings taught us').replace(/^description: .*$/m, 'description: An energy audit is a day on site and a year of meter data. Here is what 400 of them taught us about where a building loses its heat.'));
    edit(anArticle, (t) => `${t}\n\nAfter 400 surveys the pattern is plain.\n\n![The log of 400 surveys](img/site-survey.jpg)\n`);
  });
  const b = await build(dir, { draft: true });
  const page = read(b, 'insights/what-an-energy-audit-covers/index.html');
  assert.match(page, new RegExp(`<p>After 400 ${SPAN} surveys the pattern is plain\\.</p>`));
  assert.match(page, new RegExp(`<h1>What 400 ${SPAN} energy audits`));
  assert.match(page, /<title>Draft · What 400 \(to confirm\) energy audits of commercial buildings taught us \| Larkfield Energy Audits<\/title>/);
  assert.match(page, /<meta name="description" content="[^"]*what 400 of them taught us[^"]* \(to confirm\)">/);
  // The share title and its twin carry the same words, so the head's own rule still holds.
  const og = /<meta property="og:title" content="([^"]*)">/.exec(page)[1];
  assert.equal(og, 'Draft · What 400 energy audits of commercial buildings taught us (to confirm)');
  assert.equal(/<meta name="twitter:title" content="([^"]*)">/.exec(page)[1], og);
  assert.match(page, /alt="The log of 400 surveys \(to confirm\)"/);
  const posting = node(page, 'BlogPosting');
  assert.equal(posting.headline, 'What 400 energy audits of commercial buildings taught us (to confirm)');
  assert.ok(posting.description.endsWith(' (to confirm)'));
  assert.equal(posting.datePublished, '2026-09-08T00:00:00Z', 'a date the build wrote is left alone');
  // The feeds: the title and the description as words, the text as the page has it.
  const rss = read(b, 'feed.xml');
  assert.match(rss, /<title>What 400 energy audits of commercial buildings taught us \(to confirm\)<\/title>/);
  assert.match(rss, new RegExp(`<p>After 400 ${SPAN} surveys the pattern is plain\\.</p>`));
  const feed = JSON.parse(read(b, 'feed.json'));
  const item = feed.items.find((i) => i.url.endsWith('/what-an-energy-audit-covers/'));
  assert.equal(item.title, 'What 400 energy audits of commercial buildings taught us (to confirm)');
  assert.ok(item.content_html.includes(`After 400 ${SPAN} surveys`));
  assert.match(read(b, 'llms.txt'), /^- \[What 400 energy audits[^\n]*\(to confirm\)$/m);
  assert.match(read(b, 'llms.txt'), /^- Over 400 buildings surveyed since 2012\. \(to confirm\)$/m);
  // What a block had marked already is not marked twice.
  assert.match(read(b, 'index.html'), new RegExp(`<dt>Buildings surveyed ${SPAN}</dt><dd>400\\+</dd>`));
  assert.equal(read(b, 'index.html').split(SPAN).length, read(await built(sample, { draft: true }), 'index.html').split(SPAN).length);
  assert.ok(b.manifest.unconfirmed.marked.some((m) => m.file === 'feed.json' && m.fact === 'p7'));
});

test('a draft\'s tab and share titles say "Draft"; a build to publish says nothing of the kind', async () => {
  const draft = await built(sample, { draft: true });
  for (const p of draft.manifest.pages) {
    const page = read(draft, p.file);
    assert.match(page, /<title>Draft · /, p.file);
    assert.match(page, /<meta property="og:title" content="Draft · /, p.file);
    assert.match(page, /<meta name="twitter:title" content="Draft · /, p.file);
  }
  const live = await built(sample);
  for (const p of live.manifest.pages) assert.ok(!read(live, p.file).includes('Draft · '), p.file);
});

test('the mark is kept on one line', () => {
  const css = fs.readFileSync(new URL('../core/blocks/styles/blocks.css', import.meta.url), 'utf8');
  assert.match(css, /\.to-confirm\{[^}]*white-space:nowrap/);
});

test('a description or a headline is measured without the draft\'s mark', () => {
  const long = 'x'.repeat(DESCRIPTION.max);
  assert.equal(unmarked(long + MARK), long);
  const facts0 = { jsonld: [], words: '', prose: '', empties: [], duplicateIds: [], htmlCompressed: 1, firstPartyRequests: 1, syncScripts: [], blockingScripts: 0, inlineScripts: 0, lcp: 1, cls: 0, schemaProblems: [], schemaBlocks: 1, h1: 1, main: 1, skip: true, lang: 'en', title: 'A title', canonical: 'x', feeds: 2, consoleErrors: [] };
  const about0 = (description) => pageMisses({ ...facts0, description }).filter((m) => /description/.test(m));
  assert.deepEqual(about0(long + MARK), []);
  assert.deepEqual(about0(`${long}x${MARK}`), [`description is ${DESCRIPTION.max + 1} characters`]);
  assert.deepEqual(about0('short'), [`description missing or under ${DESCRIPTION.min} characters`]);
  const graph = (headline) => ({ '@context': 'https://schema.org', '@graph': [{ '@type': 'BlogPosting', '@id': 'https://x.example/a/#article', headline }] });
  const tooLong = (headline) => validateGraph(graph(headline), { requireSiteNodes: false }).filter((m) => /headline is longer/.test(m)).length;
  assert.equal(tooLong('h'.repeat(110) + MARK), 0);
  assert.equal(tooLong('h'.repeat(111) + MARK), 1);
});

// ---------------------------------------------------------------------------
// The company's own lines: founding year, people, licence, one-liners.
// ---------------------------------------------------------------------------

test('a founding year that a waiting line of the proof holds is in no schema data', async () => {
  const dir = copyOf(sample, (edit) => {
    edit('brief.json', (b) => { b.company.since = '2009'; b.proof.push({ id: 'p10', type: 'years_in_business', text: 'Trading since 2009', may_show: 'confirm_first' }); });
    edit('site.json', (s) => { delete s.organization.founding_date; });
  });
  for (const draft of [false, true]) {
    const b = await build(dir, { draft });
    assert.equal(node(read(b, 'index.html'), 'Organization').foundingDate, undefined);
    assert.match(b.warnings.join('\n'), /the brief's "since" line \(2009\) is what line p10 of the brief's proof holds, which waits to be confirmed: no founding date is written into the schema data/);
  }
  // Once the line is confirmed, the year is the founding date.
  const confirmed = copyOf(dir, (edit) => edit('brief.json', (b) => { b.proof.at(-1).may_show = 'yes'; }));
  assert.equal(node(read(await build(confirmed), 'index.html'), 'Organization').foundingDate, '2009');
  // The settings can state the year as confirmed. While the brief says it waits, the two disagree, and a build to publish stops.
  const both = copyOf(dir, (edit) => edit('site.json', (s) => { s.organization.founding_date = '2009'; }));
  assert.match(await stopped(both), /index\.html states what line p10 of the brief's proof holds, which waits to be confirmed: "2009" in the schema data, "foundingDate"/);
  const draft = await build(both, { draft: true });
  assert.equal(node(read(draft, 'index.html'), 'Organization').foundingDate, undefined, 'a bare year takes no mark: a draft leaves it out');
});

test('a person the settings mark to_confirm is in no build to publish, and marked in a draft', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.people.find((p) => p.id === 'tom-akerele').to_confirm = true; }));
  const live = await build(dir);
  const everything = [...live.manifest.pages.map((p) => read(live, p.file)), read(live, 'feed.xml'), read(live, 'feed.json')].join('\n');
  assert.ok(!everything.includes('Tom Akerele'), 'the name is nowhere');
  assert.ok(!everything.includes('Lead energy assessor'));
  assert.match(live.warnings.join('\n'), /a person is left out of this build: site\.json marks "tom-akerele" to_confirm/);
  const article = read(live, 'insights/what-an-energy-audit-covers/index.html');
  assert.match(article, /Written by <strong>Larkfield editorial team<\/strong>|Written by <strong>Larkfield/);
  assert.ok(!graphOf(article).some((n) => n['@type'] === 'Person' && n.name === 'Tom Akerele'));
  const draft = await build(dir, { draft: true });
  assert.match(read(draft, 'about/index.html'), new RegExp(`<h3>Tom Akerele ${SPAN}</h3>`));
  assert.equal(graphOf(read(draft, 'about/index.html')).find((n) => n['@type'] === 'Person' && /^Tom Akerele/.test(n.name)).name, 'Tom Akerele (to confirm)');
  assert.match(read(draft, 'insights/what-an-energy-audit-covers/index.html'), new RegExp(`Written by <strong>Tom Akerele</strong> ${SPAN}|Tom Akerele ${SPAN}`));
  // The name typed into a page is the same person, unconfirmed.
  const typed = copyOf(dir, (edit) => edit(about, (t) => `${t}\n\nAsk for Tom Akerele.\n`));
  assert.match(await stopped(typed), /about\/index\.html states what the entry "tom-akerele" under people in site\.json \(marked to_confirm\) holds, which waits to be confirmed: "Tom Akerele"/);
});

test('a licence and standards the company has not agreed to: marked in a draft, and a build to publish stops', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.legal.to_confirm = true; }));
  assert.match(await stopped(dir), /site\.json says that the content licence and the editorial standards wait to be confirmed \(legal\.to_confirm\)/);
  const draft = await build(dir, { draft: true });
  const page = read(draft, 'insights/what-an-energy-audit-covers/index.html');
  assert.match(page, new RegExp(`content licence</a>\\. ${SPAN}</p>`));
  assert.equal(node(page, 'BlogPosting').license, undefined);
  assert.equal(node(read(draft, 'case-studies/business-park-heating/index.html'), 'Article').license, undefined);
  assert.match(read(draft, 'feed.xml'), /<copyright>Copyright Larkfield Energy Audits\. Terms of reuse: https:\/\/larkfield\.example\/content-licence\/ \(to confirm\)<\/copyright>/);
  assert.match(read(draft, 'llms.txt'), /How it is written and checked: https:\/\/larkfield\.example\/editorial-standards\/\. \(to confirm\)$/m);
  // Without the line, nothing of this: the sample states its licence as its own.
  const plain = await built(sample, { draft: true });
  const plainPage = read(plain, 'insights/what-an-energy-audit-covers/index.html');
  assert.match(plainPage, /content licence<\/a>\.<\/p>/);
  assert.equal(node(plainPage, 'BlogPosting').license, 'https://larkfield.example/content-licence/');
  assert.match(read(plain, 'feed.xml'), /content-licence\/<\/copyright>/);
});

test('the settings give the company\'s lines and an offer\'s line other words, and the build to publish goes through', async () => {
  const brief = (edit) => edit('brief.json', (b) => {
    b.company.one_liner = 'Independent energy audits. We sell no equipment. Over 400 buildings surveyed.';
    b.company.description = 'Larkfield has surveyed 400 buildings and sells no equipment.';
    b.offers[0].one_liner = 'The survey behind over 400 buildings surveyed, for yours.';
  });
  const stuck = copyOf(sample, brief);
  assert.match(await stopped(stuck), /states what line p7/);
  const dir = copyOf(stuck, (edit) => edit('site.json', (s) => {
    s.organization.one_liner = 'Independent energy audits for small buildings. We sell no equipment.';
    s.organization.description = 'Larkfield surveys buildings and sells no equipment.';
    s.offers = { 'energy-audit': { one_liner: 'A survey of your building, turned into a ranked list.' } };
  }));
  const b = await build(dir);
  const home = read(b, 'index.html');
  assert.match(home, /<p>Independent energy audits for small buildings\. We sell no equipment\.<\/p>/);
  assert.equal(node(home, 'Organization').description, 'Independent energy audits for small buildings. We sell no equipment.');
  assert.match(home, /<p>A survey of your building, turned into a ranked list\.<\/p>/);
  assert.equal(node(read(b, 'energy-audit/index.html'), 'Service').description, 'A survey of your building, turned into a ranked list.');
  assert.match(read(b, 'llms.txt'), /^> Independent energy audits for small buildings\. We sell no equipment\.$/m);
  assert.match(read(b, 'llms.txt'), /^Larkfield surveys buildings and sells no equipment\.$/m);
  // An offer the brief does not have is named.
  const wrong = copyOf(sample, (edit) => edit('site.json', (s) => { s.offers = { 'window-cleaning': { one_liner: 'x' } }; }));
  assert.match(await stopped(wrong), /site\.json: offers names "window-cleaning", and the brief has no offer of that name \(it has: energy-audit, /);
});

test('the schema data assumes no kind of contact: it names the one the settings give', async () => {
  const plain = await built(sample);
  const point = node(read(plain, 'index.html'), 'Organization').contactPoint;
  assert.equal(point['@type'], 'ContactPoint');
  assert.equal('contactType' in point, false);
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.organization.contact_type = 'customer service'; }));
  assert.equal(node(read(await build(dir), 'index.html'), 'Organization').contactPoint.contactType, 'customer service');
});

// ---------------------------------------------------------------------------
// The settings' own list: more words for a line, a fact of its own, and the way out.
// ---------------------------------------------------------------------------

test('site.json adds words to a waiting line, and names a waiting fact of its own', async () => {
  const typed = (edit) => edit(about, (t) => `${t}\n\nFour hundred or so buildings later, we are ISO 50001 certified.\n`);
  assert.ok(await build(copyOf(sample, typed)), 'a paraphrase with no figure is not found by itself');
  const dir = copyOf(sample, (edit) => {
    typed(edit);
    edit('site.json', (s) => { s.unconfirmed = [{ proof: 'p7', words: ['four hundred or so'], note: 'As the managing director said it.' }, { id: 'iso-certificate', words: ['ISO 50001'] }]; });
  });
  const message = await stopped(dir);
  assert.match(message, /about\/index\.html states what line p7 of the brief's proof holds, which waits to be confirmed: "Four hundred or so"/);
  assert.match(message, /about\/index\.html states what "iso-certificate" in site\.json's list of what is unconfirmed holds, which waits to be confirmed: "ISO 50001"/);
  const draft = await build(dir, { draft: true });
  assert.match(read(draft, 'about/index.html'), new RegExp(`<p>Four hundred or so ${SPAN} buildings later, we are ISO 50001 ${SPAN} certified\\.</p>|<p>Four hundred or so buildings later, we are ISO 50001 ${SPAN} certified\\.</p>`));
  assert.deepEqual(draft.manifest.unconfirmed.watched.find((w) => w.id === 'iso-certificate'), { id: 'iso-certificate', from: 'settings', state: 'confirm_first', words: ['ISO 50001'], figures: [] });
});

test('where the words found say something else, site.json says what to look for instead', async () => {
  const typed = (edit) => edit(about, (t) => `${t}\n\nWe lay 400 mm of insulation where the roof allows it.\n`);
  const dir = copyOf(sample, typed);
  assert.match(await stopped(dir), /about\/index\.html states what line p7[^\n]*"400"/, 'the gate errs on the safe side');
  const narrowed = copyOf(dir, (edit) => edit('site.json', (s) => { s.unconfirmed = [{ proof: 'p7', words: ['400 buildings', 'buildings surveyed'], instead: true }]; }));
  const b = await build(narrowed);
  assert.match(read(b, 'about/index.html'), /We lay 400 mm of insulation/);
  assert.deepEqual(b.manifest.unconfirmed.watched.find((w) => w.id === 'p7'), { id: 'p7', from: 'proof', state: 'confirm_first', words: ['400 buildings', 'buildings surveyed'], figures: [], narrowed_in_settings: true });
  // The narrowed words are still held to.
  const still = copyOf(narrowed, (edit) => edit(about, (t) => `${t}\n\nThat makes 400 buildings.\n`));
  assert.match(await stopped(still), /about\/index\.html states what line p7[^\n]*"400 buildings"/);
});

test('an entry of the list that cannot be read is named', async () => {
  const bad = (list) => stopped(copyOf(sample, (edit) => edit('site.json', (s) => { s.unconfirmed = list; })));
  assert.match(await bad([{ proof: 'p7', id: 'x', words: ['a word'] }]), /unconfirmed, item 1: give either "proof" [^\n]* or "id" [^\n]*, and not both/);
  assert.match(await bad([{ words: ['a word'] }]), /unconfirmed, item 1: give either "proof"/);
  assert.match(await bad([{ proof: 'p77', words: ['a word'] }]), /unconfirmed, item 1: the brief has no proof line "p77"/);
  assert.match(await bad([{ id: 'x', words: ['a word'], instead: true }]), /unconfirmed, item 1: "instead" belongs to an entry that names a proof line/);
  assert.match(await bad([{ id: 'x', words: ['a'] }, { id: 'x', words: ['b word'] }]), /unconfirmed, item 2: the name "x" is used twice/);
  assert.match(await bad([{ id: 'x', words: ['…'] }]), /unconfirmed, item 1: "…" has no letters or digits to look for/);
  assert.ok(await bad([{ id: 'x', words: [] }]), 'the settings\' schema asks for at least one word');
  assert.ok(await bad([{ id: 'x', words: ['a word'], extra: 1 }]), 'and takes no field it does not know');
});

// ---------------------------------------------------------------------------
// The file for AI assistants.
// ---------------------------------------------------------------------------

test('a key message that states what waits is left out of a build to publish, also when it holds no figure', async () => {
  const dir = copyOf(sample, (edit) => edit('brief.json', (b) => { b.content.key_messages = ['We sell no equipment.', 'We insulated the print works, Bradford (roof insulation).', 'We work at Calder Mills Business Park.']; }));
  const live = await build(dir);
  assert.match(read(live, 'llms.txt'), /^- We sell no equipment\.$/m);
  assert.ok(!read(live, 'llms.txt').includes('print works'));
  assert.match(live.warnings.join('\n'), /llms\.txt leaves out a key message of the brief that states what the brief's proof has not confirmed \("We insulated the print works, Bradford \(roof insul"\)/);
  // What may not be shown is left out of a draft too; what waits is shown there, marked.
  const draft = await build(dir, { draft: true });
  assert.match(read(draft, 'llms.txt'), /^- We insulated the print works, Bradford \(roof insulation\)\. \(to confirm\)$/m);
  for (const b of [live, draft]) {
    assert.ok(!read(b, 'llms.txt').includes('Calder Mills'));
    assert.match(b.warnings.join('\n'), /llms\.txt leaves out a key message of the brief that states what the brief says may not be shown \("We work at Calder Mills Business Park\."\)/);
  }
});

// ---------------------------------------------------------------------------
// Figures where they belong, and where each comes from.
// ---------------------------------------------------------------------------

test('a service page, a plain page, the company\'s page and a landing page show figures from the proof', async () => {
  const figures = '\nfigures_heading: In numbers\nfigures:\n  - value: "2012"\n    label: Surveying since\n    proof: p1\n  - value: "400+"\n    label: Buildings surveyed\n    proof: p7\n  - value: "1 day"\n    label: On site, for most buildings\n    source:\n      label: Our survey reports\n';
  const files = { 'content/pages/energy-audit.md': 'energy-audit/index.html', 'content/pages/how-we-survey.md': 'how-we-survey/index.html', [about]: 'about/index.html', 'content/pages/audit-checklist.md': 'audit-checklist/index.html' };
  const dir = copyOf(sample, (edit) => { for (const f of Object.keys(files)) edit(f, (t) => t.replace(/\n---\n/, `${figures}---\n`)); });
  const live = await build(dir);
  const draft = await build(dir, { draft: true });
  for (const [source, file] of Object.entries(files)) {
    const page = read(live, file);
    assert.match(page, /<section class="section section--results section--tight" data-section="results"><div class="wrap"><h2 class="h3">In numbers<\/h2><dl class="figures figures--row">/, file);
    // The confirmed line, with the brief's source; the figure with its own; the one that waits, not at all.
    assert.match(page, /<div data-stat><dt>Surveying since<\/dt><dd>2012<\/dd><dd class="figure__source"><a class="source" data-source href="https:\/\/larkfield\.example\/about\/"[^>]*>Source/, file);
    assert.match(page, /<dd>1 day<\/dd><dd class="figure__source"><span class="source" data-source>Our survey reports<\/span>/, file);
    assert.ok(!page.includes('Buildings surveyed'), file);
    assert.match(live.warnings.join('\n'), new RegExp(`${file.replace('index.html', '').replace(/^/, '/')} leaves out what stands on the brief's proof p7`));
    assert.match(read(draft, file), new RegExp(`<div data-stat><dt>Buildings surveyed ${SPAN}</dt><dd>400\\+</dd>`), file);
    assert.ok(source);
  }
  // A page of these kinds is no case study for having figures: it is not listed as one.
  assert.ok(!read(live, 'case-studies/index.html').includes('how-we-survey'));
  // A figure that names a line the brief does not have is said, with the file.
  const wrong = copyOf(sample, (edit) => edit('content/pages/how-we-survey.md', (t) => t.replace(/\n---\n/, '\nfigures:\n  - value: "9"\n    label: Things\n    proof: p99\n---\n')));
  assert.match(await stopped(wrong), /how-we-survey\.md: the copy names the proof item "p99"/);
  const shape = copyOf(sample, (edit) => edit('content/pages/how-we-survey.md', (t) => t.replace(/\n---\n/, '\nfigures: many\n---\n')));
  assert.match(await stopped(shape), /how-we-survey\.md: front matter "figures" must be a list/);
});

test('a case page whose first result names its own line of the proof keeps that line\'s mark on the lists', async () => {
  // The page stands on no line itself; its result does. The result's words are not the line's
  // own, so only the block can know that it waits.
  const dir = copyOf(sample, (edit) => edit('content/pages/case-studies/print-works-roof.md', (t) => t.replace('proof: p9\n', '').replace('  - value: "17%"\n    label: less gas over the first year', '  - value: "A sixth"\n    label: less gas, by the first readings\n    proof: p9')));
  const draft = await build(dir, { draft: true });
  for (const file of ['case-studies/index.html', 'index.html']) {
    assert.match(read(draft, file), new RegExp(`<p class="item__result" data-stat>A sixth less gas, by the first readings ${SPAN} <a class="source" data-source`), file);
  }
  // A build to publish shows the page without the result that waits.
  const live = await build(dir);
  assert.ok(!read(live, 'case-studies/index.html').includes('A sixth'));
  assert.ok(read(live, 'case-studies/index.html').includes('A print works that lost its heat through the roof'));
});

test('a link to a page that this build leaves out stops a build to publish', async () => {
  const dir = copyOf(sample, (edit) => edit(about, (t) => `${t}\n\nRead about [the print works](/case-studies/print-works-roof/).\n`));
  assert.match(await stopped(dir), /content\/pages\/about\.md links to \/case-studies\/print-works-roof\/, which this build leaves out \(content\/pages\/case-studies\/print-works-roof\.md: it stands on the brief's proof line p9, which waits to be confirmed/);
  const draft = await build(dir, { draft: true });
  assert.match(read(draft, 'about/index.html'), /<a href="\/case-studies\/print-works-roof\/">the print works<\/a>/);
  // The same for the menu and the footer, which the settings write.
  const menu = copyOf(sample, (edit) => edit('site.json', (s) => { s.navigation.push({ label: 'A case', href: '/case-studies/print-works-roof/' }); }));
  assert.match(await stopped(menu), /links to \/case-studies\/print-works-roof\/, which this build leaves out/);
});

test('a case study\'s rows are not the schema\'s "about"', async () => {
  const b = await built(sample);
  const page = read(b, 'case-studies/business-park-heating/index.html');
  assert.match(page, /<dl class="facts">/);
  assert.equal('about' in node(page, 'Article'), false);
});

test('a "Source" link leads to where the figure comes from: on the cards of the case studies, and under a quotation', async () => {
  const b = await built(sample);
  // With no source of its own, the brief's source for the line is the case page itself: the link says so.
  assert.match(read(b, 'case-studies/index.html'), /<p class="item__result" data-stat>38% fewer heating hours a week <a class="source" data-source href="\/case-studies\/business-park-heating\/">The case study/);
  const dir = copyOf(sample, (edit) => {
    edit('content/pages/case-studies/business-park-heating.md', (t) => t.replace(/\n---\n/, '\nsource:\n  label: The park meter report\n  href: https://meters.example/park-report/\n---\n'));
    edit('brief.json', (b0) => { b0.proof.find((p) => p.id === 'p4').source_url = 'https://reviews.example/larkfield/'; });
  });
  const c = await build(dir);
  for (const file of ['case-studies/index.html', 'index.html']) {
    assert.match(read(c, file), /<p class="item__result" data-stat>38% fewer heating hours a week <a class="source" data-source href="https:\/\/meters\.example\/park-report\/" rel="noopener noreferrer">The park meter report/, file);
  }
  // The case page itself: a result with no source of its own takes the page's.
  assert.match(read(c, 'case-studies/business-park-heating/index.html'), /<dd>38%<\/dd><dd class="figure__source"><a class="source" data-source href="https:\/\/meters\.example\/park-report\/" rel="noopener noreferrer">The park meter report/);
  assert.match(read(c, 'index.html'), /<figcaption>Operations manager, a forty-unit business park <a class="source" data-source href="https:\/\/reviews\.example\/larkfield\/" rel="noopener noreferrer">Source<span class="sr-only">: Operations manager, a forty-unit business park<\/span><\/a><\/figcaption>/);
  // A result that names its own source keeps it on the cards, before the page's.
  const own = copyOf(dir, (edit) => edit('content/pages/case-studies/business-park-heating.md', (t) => t.replace('    label: fewer heating hours a week\n', '    label: fewer heating hours a week\n    source:\n      label: The time clock log\n      href: https://meters.example/clock-log/\n')));
  assert.match(read(await build(own), 'case-studies/index.html'), /38% fewer heating hours a week <a class="source" data-source href="https:\/\/meters\.example\/clock-log\/" rel="noopener noreferrer">The time clock log/);
  // A quotation with no source keeps its caption as it was.
  assert.match(read(b, 'index.html'), /<figcaption>Operations manager, a forty-unit business park<\/figcaption>/);
});

// ---------------------------------------------------------------------------
// Said at build time.
// ---------------------------------------------------------------------------

test('a description the check would refuse is said at build time', async () => {
  const dir = copyOf(sample, (edit) => {
    edit(about, (t) => t.replace(/^description: .*$/m, `description: ${'Larkfield is a small firm of energy assessors in Leeds. '.repeat(4).trim().slice(0, DESCRIPTION.max + 1)}`));
    edit('content/pages/how-we-survey.md', (t) => t.replace(/^description: .*$/m, 'description: What happens on the day.'));
  });
  const b = await build(dir);
  assert.match(b.warnings.join('\n'), new RegExp(`content/pages/about\\.md: the description is ${DESCRIPTION.max + 1} characters, and the check asks for ${DESCRIPTION.min} to ${DESCRIPTION.max}`));
  assert.match(b.warnings.join('\n'), /content\/pages\/how-we-survey\.md: the description is 24 characters, and the check asks for/);
  assert.ok(!(await built(sample)).warnings.some((w) => /the description is/.test(w)), 'the sample has none');
});

test('the check reads the finished files again: a change made after the build is seen', async () => {
  const folder = (b) => Object.fromEntries(['index.html', 'about/index.html', 'feed.xml', 'feed.json', 'llms.txt'].map((f) => [f, read(b, f)]));
  const live = await built(sample);
  assert.deepEqual(readAgain(folder(live), live.waiting), []);
  const changed = { ...folder(live), 'about/index.html': read(live, 'about/index.html').replace('</main>', '<p>Over 400 buildings surveyed.</p></main>') };
  assert.deepEqual(readAgain(changed, live.waiting).map((f) => [f.file, f.fact.id]), [['about/index.html', 'p7'], ['about/index.html', 'p7']]);
  // A draft passes as built: every find carries its mark. With one mark taken away it does not.
  const draft = await built(sample, { draft: true });
  assert.deepEqual(readAgain(folder(draft), draft.waiting), []);
  const bare = { ...folder(draft), 'llms.txt': read(draft, 'llms.txt').replace('since 2012. (to confirm)', 'since 2012.') };
  assert.deepEqual([...new Set(readAgain(bare, draft.waiting).map((f) => f.file))], ['llms.txt']);
  // What may not be shown at all is not let through by a mark typed beside it.
  const named = { ...folder(draft), 'about/index.html': read(draft, 'about/index.html').replace('</main>', '<p>We began at Calder Mills Business Park <span class="to-confirm">to confirm</span>.</p></main>') };
  assert.deepEqual(readAgain(named, draft.waiting).map((f) => [f.file, f.fact.id]), [['about/index.html', 'p5']]);
});

test('a folder that was changed by hand after its build is read by one command', async () => {
  const again = (...args) => spawnSync(process.execPath, [path.join(root, 'bin', 'read-again.js'), ...args], { encoding: 'utf8', timeout: 60000 });
  const b = await build(sample);
  const clean = again(sample, b.out);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /\d+ files read for 3 waiting facts\. None of them states one without its mark\./);
  // Someone types a line into a finished page, and another into a file the build never wrote.
  fs.writeFileSync(path.join(b.pub, 'about/index.html'), read(b, 'about/index.html').replace('</main>', '<p>Over 400 buildings surveyed.</p></main>'));
  fs.writeFileSync(path.join(b.pub, 'press.txt'), 'A client: Calder Mills Business Park.\n');
  for (const folder of [b.out, b.pub]) {
    const changed = again(sample, folder);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /- about\/index\.html states what line p7 of the brief's proof holds, which waits to be confirmed: "400", "Over 400 buildings surveyed" in a <p>/);
    assert.match(changed.stderr, /- press\.txt states what line p5 of the brief's proof holds, which may not be shown: "Calder Mills Business Park"/);
  }
  // A draft's folder passes as built: what waits carries its mark there.
  const draft = await build(sample, { draft: true });
  assert.equal(again(sample, draft.out).status, 0);
  assert.equal(again(sample).status, 2);
});

test('the check command reads what it serves: were the build ever to let a fact through, the check would name it', { skip }, async () => {
  need();
  // A copy of the generator whose build no longer stops at the gate, and a site that types a waiting fact.
  const gen = generatorCopy((edit) => edit('core/build.js', (t) => t.replace('if (held.length) throw new BuildError(', 'if (false) throw new BuildError(')));
  const dir = copyOf(minimal, (edit) => {
    edit('brief.json', (b) => { b.proof.push({ id: 'p7', type: 'statistic', text: 'Over 300 shop tills counted', may_show: 'confirm_first' }); });
    edit('content/pages/about.md', (t) => `${t}\n\nSo far we have counted over 300 shop tills.\n`);
  });
  const run = spawnSync(process.execPath, [path.join(gen, 'bin', 'check.js'), dir, '--out', tmp('served')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
  assert.match(run.stdout, /No served page or file states a fact that is not confirmed\s+\| MISS\s+\| about\/index\.html states what line p7 of the brief's proof holds/);
  // The generator as it is stops that build before anything is served.
  const real = spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), dir, '--out', tmp('served')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(real.status, 1);
  assert.match(real.stdout + real.stderr, /about\/index\.html states what line p7 of the brief's proof holds, which waits to be confirmed/);
  assert.doesNotMatch(real.stdout, /No served page or file states/);
});

test('words in a picture the site draws itself are read: a build to publish stops, a draft says that it could not mark them', async () => {
  const dir = copyOf(sample, (edit) => edit('assets/logo.svg', (t) => t.replace('</svg>', '<text x="4" y="40" font-size="8">Over 400 buildings surveyed</text></svg>')));
  assert.match(await stopped(dir), /\/assets\/logo\.[0-9a-f]{8}\.svg states what line p7 of the brief's proof holds, which waits to be confirmed: "400"/);
  const draft = await build(dir, { draft: true });
  assert.match(draft.warnings.join('\n'), /\/assets\/logo\.[0-9a-f]{8}\.svg states what line p7[^\n]*A draft cannot mark it there \(words inside a picture or a comment/);
  assert.deepEqual(draft.manifest.unconfirmed.not_marked.map((m) => m.fact), ['p7']);
});

test('the build\'s record says what was looked for, and where a draft carries a mark', async () => {
  const draft = await built(sample, { draft: true });
  const u = draft.manifest.unconfirmed;
  assert.deepEqual(u.watched.find((w) => w.id === 'p7'), { id: 'p7', from: 'proof', state: 'confirm_first', words: ['Over 400 buildings surveyed'], figures: ['400'] });
  assert.deepEqual(u.watched.find((w) => w.id === 'p5').words, ['Calder Mills Business Park']);
  assert.ok(u.marked.some((m) => m.file === 'llms.txt' && m.fact === 'p7' && m.words.includes('400')));
  assert.deepEqual(u.not_marked, []);
});
