// A brief builds as the interview writes it. One test, at least, for each thing
// that had to be bent by hand before, and for each gap the first real brief
// showed. Every company in these tests is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { markLinks } from '../core/build.js';
import { validate, tokenTable } from '../core/foundation/load.js';
import { pageScope, countVerdict, evaluateRules, marksIn, MARKS } from '../core/foundation/rules.js';
import { quoteParts } from '../core/blocks/figures.js';
import { resolveTheme } from '../core/theme/resolve.js';
import { FILES, LOCK, drift, digest, readLock, schemaDir } from '../bin/format-lock.js';
import { root, sample, minimal, tmp, built, copyOf, read } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('x'), quiet: true, ...options });
const pagesOf = (b) => b.manifest.pages.map((p) => [p, read(b, p.file)]);
const all = (b) => pagesOf(b).map(([, h]) => h).join('\n');
const briefOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
const graphOf = (pageHtml) => JSON.parse(pageHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
const article = 'content/articles/counting-the-till.md';
const rule = (text, check, extra = {}) => ({ id: 'x1', text, by: ['s1'], kind: 'content', check, ...extra });

// ---------------------------------------------------------------------------
// One format, in one place.
// ---------------------------------------------------------------------------

test('the format: the files that state it are the ones the lock names', () => {
  assert.deepEqual(drift(), []);
  assert.deepEqual(Object.keys(readLock().files), FILES);
  // The lock is no formality: change one byte of a format file and it says which.
  const dir = tmp('format');
  for (const f of FILES) fs.copyFileSync(path.join(schemaDir, f), path.join(dir, f));
  fs.appendFileSync(path.join(dir, 'brief.schema.json'), ' ');
  assert.deepEqual(drift(dir), [`brief.schema.json in ${dir} is not the file the lock names`]);
});

// The intake keeps its copy outside this repository. Where that folder can be read, the two
// are compared byte for byte; where it cannot, the test says so by name and is not counted.
const intake = process.env.INTAKE_FORMAT_DIR || '';
test('the format: the intake\'s copy is this one, byte for byte', { skip: intake && fs.existsSync(path.join(intake, 'brief.schema.json')) ? false : (intake ? `INTAKE_FORMAT_DIR (${intake}) holds no brief.schema.json` : 'set INTAKE_FORMAT_DIR to the folder of the intake\'s copy to compare') }, () => {
  for (const f of [...FILES, LOCK]) {
    assert.ok(fs.existsSync(path.join(intake, f)), `${f} is missing from the intake's folder`);
    assert.equal(digest(path.join(intake, f)), digest(path.join(schemaDir, f)), `${f} differs between the generator and the intake`);
  }
});

test('the format: what the interview writes is accepted as written', () => {
  const brief = briefOf(sample);
  assert.deepEqual(validate('brief.schema.json', brief, 'brief.json'), []);
  // The lines the generator's own copy of the format used to refuse.
  assert.ok(brief.stakeholders.every((s) => s.status === 'answered' && s.brief_id), 'each person has a status and their own brief\'s id');
  assert.ok(brief.conflicts.some((c) => c.resolution.rule?.what), 'a conflict settled by a rule carries the rule');
  assert.ok(brief.must_haves.some((r) => r.scope === 'every_page'), 'a rule says where it must hold');
  const bad = structuredClone(brief);
  bad.must_haves[0].scope = 'most_pages';
  assert.match(validate('brief.schema.json', bad, 'brief.json').join('\n'), /must_haves\/0\/scope: must be equal to one of the allowed values/);
});

// ---------------------------------------------------------------------------
// Rules: where a rule must hold.
// ---------------------------------------------------------------------------

test('rule scope: "no" or "not" before the place, and "on all our pages", still mean every page', () => {
  const every = [
    'Say that we sell no equipment on every page', 'A phone number, not a form, on every page', 'No-nonsense contact details on every page',
    'A notice that we do not sell data, on every page', 'Our address on every page of the site', 'The logo on every one of our pages',
    'A way to call on each of our pages', 'The licence number on all our pages', 'A booking button on every web page', 'The phone number on every screen',
    'The phone number in the footer of the whole site', 'No banner on every page', 'Never hide the phone number: it goes on every page',
    'on every page', 'on all pages', 'on all of the pages', 'everywhere', 'sitewide', 'throughout the site', 'across the website', 'On every page, no exceptions',
  ];
  for (const words of every) {
    assert.equal(pageScope({ text: words }), 'every', words);
    // The thing on a few pages only must not pass.
    assert.equal(countVerdict(rule(words, { type: 'text_present', target: 'x' }), 3, 22, true).result, 'fail', words);
    assert.equal(countVerdict(rule(words, { type: 'text_present', target: 'x' }), 22, 22, true).result, 'pass', words);
  }
  for (const words of ['Not on every page', 'It need not be on every page', 'Not needed everywhere', 'On every page except the legal ones', 'Each page of the services section']) assert.equal(pageScope({ text: words }), 'some', words);
});

test('rule scope: the brief\'s scope line is read first, the words only without it', () => {
  const check = { type: 'element_present', target: 'a.btn' };
  assert.equal(pageScope(rule('A way to reach us', check, { scope: 'every_page' })), 'every');
  assert.equal(pageScope(rule('A way to reach us on every page', check, { scope: 'any_page' })), 'any');
  assert.equal(pageScope(rule('A way to reach us on every page', check, { scope: 'home_page' })), 'home');
  const v = countVerdict(rule('A way to reach us', check, { scope: 'every_page' }), 21, 22, true);
  assert.equal(v.result, 'fail');
  assert.match(v.need, /every page \(the brief's scope line\)/);
  // The home page: on other pages only is not enough, on the home page alone is.
  const home = rule('A link to our price list from the home page', check);
  assert.equal(pageScope(home), 'home');
  assert.equal(countVerdict(home, 5, 22, false).result, 'fail');
  assert.equal(countVerdict(home, 1, 22, true).result, 'pass');
  // A must-not holds everywhere, unless the brief names the home page.
  const none = rule('No price list', { type: 'element_absent', target: '.price' });
  assert.equal(countVerdict(none, 1, 22, false).result, 'fail');
  assert.equal(countVerdict({ ...none, scope: 'home_page' }, 1, 22, false).result, 'pass');
  assert.equal(countVerdict({ ...none, scope: 'home_page' }, 1, 22, true).result, 'fail');
});

test('rule scope: the build fails a rule about words that is worded with "no" before "on every page", or as "on all our pages"', async () => {
  for (const text of ['Say that we keep no paper on every page', 'Say "independent kitchens" on all our pages']) {
    const dir = copyOf(minimal, (edit) => edit('brief.json', (brief) => {
      brief.must_haves.push({ id: 'm-all', text, by: brief.must_haves[0].by, kind: 'content', check: { type: 'text_present', target: 'independent kitchens' } });
    }));
    await assert.rejects(build(dir), /\(m-all\) does not hold: "independent kitchens" is on 1 of \d+ pages; the rule says every page \(the rule's words\)/, text);
  }
  // The same rule with a scope line that says "somewhere" builds.
  const dir = copyOf(minimal, (edit) => edit('brief.json', (brief) => {
    brief.must_haves.push({ id: 'm-all', text: 'Say "independent kitchens" on all our pages', scope: 'any_page', by: brief.must_haves[0].by, kind: 'content', check: { type: 'text_present', target: 'independent kitchens' } });
  }));
  const b = await build(dir);
  assert.equal(b.rules.find((r) => r.id === 'm-all').result, 'pass');
  assert.equal(b.rules.find((r) => r.id === 'm-all').scope_asked, 'any_page');
});

// ---------------------------------------------------------------------------
// Marks: what a rule's test may look for is what the blocks write.
// ---------------------------------------------------------------------------

test('marks: every mark a page carries is on the list, and every mark on the list is on some page', async () => {
  const builds = [await built(sample, { direction: 'd1' }), await built(sample, { direction: 'd3' }), await built(sample, { direction: 'd1', draft: true }), await built(minimal)];
  const seen = new Set();
  for (const b of builds) for (const [, pageHtml] of pagesOf(b)) {
    const markup = pageHtml.replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    for (const tag of markup.match(/<[a-z][^>]*>/g) || []) for (const m of tag.match(/\sdata-[a-z][a-z0-9-]*/g) || []) seen.add(m.trim());
  }
  const listed = Object.keys(MARKS.marks);
  assert.deepEqual([...seen].filter((m) => !listed.includes(m)), [], 'a page carries a mark that core/schema/marks.json does not list');
  assert.deepEqual(listed.filter((m) => !seen.has(m)), [], 'core/schema/marks.json lists a mark that no page carries');
  for (const never of Object.keys(MARKS.never)) assert.ok(!seen.has(never), `${never} is listed as never written`);
});

test('marks: the brief\'s own tests find what they name', async () => {
  const b = await built(sample, { direction: 'd1' });
  const home = read(b, 'index.html');
  for (const [p, pageHtml] of pagesOf(b)) {
    assert.match(pageHtml, /<header[\s\S]*<a class="btn[^"]*" href="\/contact\/" data-action="primary"[\s\S]*<\/header>/, `${p.path}: the main button, in the header`);
  }
  assert.match(home, /<a href="\/how-we-survey\/" data-link="method">/, 'the page named "method" in its content file');
  assert.match(home, /<a[^>]* href="\/about\/"[^>]* data-link="about"/);
  assert.match(home, /<form class="lead-form[^"]*"[^>]* data-form="contact"/);
  assert.match(read(b, 'audit-checklist/index.html'), /<form[^>]* data-form="download"/);
  assert.equal(b.manifest.marks.method, '/how-we-survey/');
  // Two pages cannot take one name.
  const dir = copyOf(sample, (edit) => edit('content/pages/about.md', (t) => t.replace(/^---\n/, '---\nmark: method\n')));
  await assert.rejects(build(dir), /Two pages take the name "method"/);
});

test('marks: a test that names a mark no block writes goes to a person, and says why', async () => {
  assert.deepEqual(marksIn('a[data-action=\'primary\'] , [data-cta]'), { names: ['data-action', 'data-cta'], unknown: ['data-cta'], never: [] });
  const dir = copyOf(sample, (edit) => edit('brief.json', (brief) => {
    brief.must_haves.push({ id: 'm-x', text: 'A chat window', by: ['s1'], kind: 'feature', check: { type: 'element_present', target: '[data-chat]' } });
  }));
  const b = await build(dir);
  const r = b.rules.find((x) => x.id === 'm-x');
  assert.equal(r.result, 'person');
  assert.match(r.detail, /looks for data-chat, which no building block writes/);
  const carousel = b.rules.find((x) => x.target === '[data-carousel]');
  assert.equal(carousel.result, 'browser');
  assert.deepEqual(carousel.by_construction, ['data-carousel']);
});

// A page's name is written into every link that leads to the page. It comes from a content
// file, so it is taken only as a plain name, and written as text whatever it holds.
const withMark = (mark) => copyOf(sample, (edit) => edit('content/pages/how-we-survey.md', (t) => t.replace('mark: method\n', `mark: ${mark}\n`)));
const PLANTED = `'method">read <a href="https://example.org/sign-in">Your session ended: sign in again</a> or <a href="/how-we-survey/'`;

test('marks: a page\'s name that is no plain name stops the build, with the file and the field', async () => {
  // Words that close the attribute and plant a link to another site: the smallest case.
  await assert.rejects(build(withMark(PLANTED)), (e) => {
    assert.match(e.message, /content\/pages\/how-we-survey\.md: front matter "mark" is .*, and must be a short name/);
    return true;
  });
  for (const mark of ['How We Survey', 'x onmouseover=alert(1)', `'x" style="position:fixed;inset:0;background:red" data-y="'`, '"x><b>bold</b>"', 'méthode', '9lives']) {
    await assert.rejects(build(withMark(mark)), /front matter "mark" is .*, and must be a short name/, `the name ${mark} was taken`);
  }
  // A long one is not printed whole in the message.
  await assert.rejects(build(withMark('X'.repeat(5000))), (e) => e.message.length < 2000 && /\(5002 characters\)/.test(e.message));
  // A plain name is taken, and is on the links.
  const b = await build(withMark('our_method-2'));
  assert.match(read(b, 'index.html'), /<a href="\/how-we-survey\/"[^>]* data-link="our_method-2">/);
  assert.equal(b.manifest.marks['our_method-2'], '/how-we-survey/');
});

test('marks: where the name is written into a link it is written as text, whatever it holds', () => {
  const link = '<p>See <a href="/how-we-survey/">how we survey</a>.</p>';
  const out = String(markLinks(link, new Map([['/how-we-survey/', PLANTED.slice(1, -1)]])));
  assert.equal((out.match(/<a\b/g) || []).length, 1, 'the name opened a second link');
  assert.equal((out.match(/<\/a>/g) || []).length, 1);
  assert.ok(!/href="https:\/\/example\.org/.test(out), 'the name planted a link to another site');
  assert.match(out, /^<p>See <a href="\/how-we-survey\/" data-link="method&quot;&gt;read &lt;a href=&quot;https:\/\/example\.org\/sign-in&quot;&gt;[^"<>]*"&gt;how we survey<\/a>\.<\/p>$|^<p>See <a href="\/how-we-survey\/" data-link="[^"<>]*">how we survey<\/a>\.<\/p>$/);
  for (const name of ['x" onmouseover="alert(1)', 'x"><script>alert(1)</script>', 'x\' style=\'color:red', 'a&b']) {
    const one = String(markLinks(link, new Map([['/how-we-survey/', name]])));
    assert.match(one, /^<p>See <a href="\/how-we-survey\/" data-link="[^"<>']*">how we survey<\/a>\.<\/p>$/, `the name ${name} left its attribute`);
  }
  assert.equal(String(markLinks(link, new Map([['/how-we-survey/', 'method']]))), '<p>See <a href="/how-we-survey/" data-link="method">how we survey</a>.</p>');
});

test('a content file: a field of the wrong form, or one a direction does not take, stops the build by name', async () => {
  const cases = [
    [(t) => t.replace('directions:\n  d2:\n', 'directions:\n  d2:\n    headline: Not a field of a direction\n'), /content\/home\.md: front matter "directions", "d2" has a field it does not take: "headline"/],
    [(t) => t.replace('directions:\n', 'directions:\n  d1:\n    sections:\n      hero:\n        leave_out: ["Eyebrow!"]\n'), /content\/home\.md: front matter "directions", "d1", "sections", "hero", "leave_out", item 1 is "Eyebrow!", and must be the name of a field/],
  ];
  for (const [change, said] of cases) await assert.rejects(build(copyOf(sample, (edit) => edit('content/home.md', change))), said);
  const src = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('          label: Our survey reports, 2012 to 2026\n', '          label: Our survey reports, 2012 to 2026\n          href: "javascript:alert(1)"\n')));
  await assert.rejects(build(src), /content\/home\.md: front matter .*"source", "href" is "javascript:alert\(1\)", and must be an address on this site .* or a full address that starts with https:\/\//);
});

// ---------------------------------------------------------------------------
// Figures and their sources.
// ---------------------------------------------------------------------------

// Every element marked data-stat, with what it holds. (A figure sits in a div, a list item or a paragraph, never nested.)
const figuresIn = (pageHtml) => [...pageHtml.matchAll(/<(div|li|p)\b[^>]*\sdata-stat[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]);

test('figures: every figure on every page names its source, as a link or in words', async () => {
  for (const options of [{ direction: 'd1' }, { direction: 'd2' }, { direction: 'd3' }, { direction: 'd1', draft: true }]) {
    const b = await built(sample, options);
    let count = 0;
    for (const [p, pageHtml] of pagesOf(b)) for (const f of figuresIn(pageHtml)) {
      count += 1;
      assert.match(f, /\sdata-source[\s>]/, `${p.path}: a figure without a source: ${f.slice(0, 80)}`);
    }
    assert.ok(count >= 6, `direction ${options.direction} shows figures (${count})`);
    assert.ok(!b.warnings.some((w) => /with no source/.test(w)), b.warnings.join(' | '));
  }
  const home = read(await built(sample, { direction: 'd1' }), 'index.html');
  // A figure that stands on the brief's proof takes the brief's source; one with its own names it; one with no page to link says so in words.
  assert.match(home, /<div data-stat><dt>Surveying commercial buildings since<\/dt><dd>2012<\/dd><dd class="figure__source"><a class="source" data-source href="https:\/\/larkfield\.example\/about\/"/);
  assert.match(home, /<a class="source" data-source href="\/how-we-survey\/"[^>]*>How we survey/);
  assert.match(home, /<span class="source" data-source>Our survey reports, 2012 to 2026<\/span>/);
  // A statistic of the brief's proof stands in the proof bar with its source, and is not said a second time further down.
  assert.match(home, /<ul class="proof-bar proof-bar--figures"[^>]*><li data-stat>Across our retrofit plans[^<]*<a class="source" data-source href="https:\/\/larkfield\.example\/insights\/what-an-energy-audit-covers\/"/);
  assert.equal(home.split('Across our retrofit plans').length - 1, 2, 'once as the figure, once in the words read out with its source link');
  // A name in the proof bar (a certificate, a publication, a partner) links to its source too, when the brief gives one.
  assert.match(home, /<li>Accredited non-domestic energy assessors <a class="source" data-source href="https:\/\/larkfield\.example\/about\/" rel="noopener noreferrer">Source<span class="sr-only">: Accredited non-domestic energy assessors<\/span><\/a><\/li>/);
});

test('figures: one typed with no source is said at build, and one that names a proof line the brief lacks stops it', async () => {
  const bare = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('        source:\n          label: Our survey reports, 2012 to 2026\n', '')));
  const b = await build(bare);
  assert.match(b.warnings.join('\n'), /\/ shows a figure with no source \("1 in 3 Savings in a typical report/);
  assert.ok(figuresIn(read(b, 'index.html')).some((f) => !/data-source/.test(f)), 'the figure is shown, and carries no source mark: the brief\'s own rule can find it');
  const wrong = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('proof: p1', 'proof: p99')));
  await assert.rejects(build(wrong), /content\/home\.md: the copy names the proof item "p99", which the brief does not have/);
});

test('figures: what waits to be confirmed is on no page of a build to publish, and is marked in a draft', async () => {
  const live = await built(sample, { direction: 'd1' });
  assert.ok(!all(live).includes('400+'), 'an unconfirmed figure is on a page');
  assert.match(live.warnings.join('\n'), /\/ leaves out what stands on the brief's proof p7/);
  const draft = await built(sample, { direction: 'd1', draft: true });
  assert.match(read(draft, 'index.html'), /<dt>Buildings surveyed <span class="to-confirm">to confirm<\/span><\/dt><dd>400\+<\/dd>/);
});

// ---------------------------------------------------------------------------
// The brief's remarks are not printed as facts.
// ---------------------------------------------------------------------------

test('a proof item\'s note is the interviewer\'s remark: no page prints it, and a quotation is signed by who said it', async () => {
  assert.deepEqual(quoteParts('"It paid for itself." Operations manager, a business park'), { words: 'It paid for itself.', signer: 'Operations manager, a business park' });
  assert.deepEqual(quoteParts('“We said "no" twice.” — Head of buying'), { words: 'We said "no" twice.', signer: 'Head of buying' });
  assert.deepEqual(quoteParts('It paid for itself.'), { words: 'It paid for itself.', signer: '' });
  for (const options of [{ direction: 'd1' }, { direction: 'd1', draft: true }]) {
    const b = await built(sample, options);
    const text = all(b);
    for (const p of briefOf(sample).proof.filter((x) => x.note)) assert.ok(!text.includes(p.note), `the note of ${p.id} is on a page: ${p.note}`);
  }
  const home = read(await built(sample, { direction: 'd1' }), 'index.html');
  assert.match(home, /<figure class="quote[^"]*" data-part="quote"><blockquote><p>The audit paid for itself in the first winter, and for once nobody tried to sell us a boiler\.<\/p><\/blockquote><figcaption>Operations manager, a forty-unit business park<\/figcaption><\/figure>/);
  // The copy places it with a section; the section that would show it by itself does not say it again.
  assert.equal(home.split('nobody tried to sell us a boiler').length - 1, 1);
  assert.ok(home.indexOf('data-part="quote"') > home.indexOf('data-section="method"') && home.indexOf('data-part="quote"') < home.indexOf('data-section="case_studies"'), 'the quotation follows the section whose copy names it');
});

test('the company\'s legal name and founding date: a remark in the brief is printed nowhere, the settings\' confirmed values are', async () => {
  const b = await built(sample, { direction: 'd1' });
  const home = read(b, 'index.html');
  assert.match(home, /© Larkfield Energy Audits Ltd\./);
  assert.ok(!all(b).includes('spelled out'), 'the brief\'s remark on the legal name is on a page');
  const org = graphOf(home).find((n) => n['@type'] === 'Organization');
  assert.equal(org.legalName, 'Larkfield Energy Audits Ltd');
  assert.equal(org.foundingDate, '2012');
  // Without the settings' lines the remark is still not used: the name stands in, no date is claimed, and the build says so.
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { delete s.organization.legal_name; delete s.organization.founding_date; }));
  const plain = await build(dir);
  const page = read(plain, 'index.html');
  assert.match(page, /© Larkfield Energy Audits\./);
  assert.ok(!page.includes('company papers'));
  const node = graphOf(page).find((n) => n['@type'] === 'Organization');
  assert.equal(node.legalName, undefined);
  assert.equal(node.foundingDate, undefined, '"Surveying since 2012, as a company a little later" is a sentence, not a date');
  assert.match(plain.warnings.join('\n'), /the brief's legal name reads as a remark/);
  assert.match(plain.warnings.join('\n'), /the brief's "since" line is a sentence, not a year/);
  // A brief that holds a plain name and a plain year is believed, as before.
  const second = read(await built(minimal), 'index.html');
  const brief = briefOf(minimal);
  assert.equal(graphOf(second).find((n) => n['@type'] === 'Organization').legalName, brief.company.legal_name);
});

test('an offer can be held back from the home page', async () => {
  const home = read(await built(sample, { direction: 'd1' }), 'index.html');
  assert.ok(home.includes('Retrofit plan') && !home.includes('Staff briefings'), 'the copy lists three of the four offers');
  const allOffers = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('    show: [energy-audit, retrofit-plan, certificates]\n', '')));
  assert.ok(read(await build(allOffers), 'index.html').includes('Staff briefings'));
  const wrong = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('show: [energy-audit,', 'show: [boilers,')));
  await assert.rejects(build(wrong), /content\/home\.md: the copy lists "boilers" under "show", and the brief has no such offer/);
});

test('the brief\'s words to avoid: a sentence is said once and not searched for', async () => {
  const b = await built(sample, { direction: 'd1' });
  assert.equal(b.warnings.filter((w) => /hold a sentence, not a word or a phrase \("writing the firm's name any way but Larkfield/.test(w)).length, 1);
});

// ---------------------------------------------------------------------------
// A draft.
// ---------------------------------------------------------------------------

test('a draft: one setting, and every page says so, no search engine is let in, and the file for AI assistants marks what is not confirmed', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.draft = true; }));
  for (const b of [await build(dir), await built(sample, { direction: 'd1', draft: true })]) {
    assert.equal(b.manifest.draft, true);
    for (const [p, pageHtml] of pagesOf(b)) {
      assert.match(pageHtml, /<body[^>]*>\s*<a class="skip"[^>]*>[^<]*<\/a>\s*<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication\./, `${p.path}: the draft mark, first thing on the page`);
      assert.match(pageHtml, /<meta name="robots" content="noindex">/, p.path);
    }
    assert.equal(read(b, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
    const llms = read(b, 'llms.txt');
    assert.match(llms, /Draft, not for publication\..* Do not quote this file/);
    assert.match(llms, /^- Over 400 buildings surveyed since 2012\. \(to confirm\)$/m);
    assert.match(llms, /^- We are independent: we sell no equipment and take no commission\.$/m, 'a line with nothing unconfirmed in it is not marked');
    assert.match(llms, /## Case studies/);
  }
  // The draft's own words can be set.
  const own = copyOf(sample, (edit) => edit('site.json', (s) => { s.draft = true; s.draft_notice = 'First showing. Nothing here is agreed.'; }));
  assert.match(read(await build(own), 'index.html'), /data-draft aria-label="Draft"><p>First showing\. Nothing here is agreed\.<\/p>/);
});

test('a build to publish: no draft mark, and an unconfirmed figure is left out of the file for AI assistants, by name', async () => {
  const b = await built(sample, { direction: 'd1' });
  assert.equal(b.manifest.draft, false);
  assert.ok(!all(b).includes('data-draft'));
  const llms = read(b, 'llms.txt');
  assert.ok(!llms.includes('400'), 'an unconfirmed figure is in llms.txt');
  assert.ok(!llms.includes('Draft'));
  assert.match(b.warnings.join('\n'), /llms\.txt leaves out a key message of the brief that holds a figure the brief's proof has not confirmed \("Over 400 buildings surveyed since 2012\."\)/);
  // Once the brief says the figure may be shown, the line is back.
  const dir = copyOf(sample, (edit) => edit('brief.json', (brief) => { brief.proof.find((p) => p.id === 'p7').may_show = 'yes'; }));
  assert.match(read(await build(dir), 'llms.txt'), /^- Over 400 buildings surveyed since 2012\.$/m);
});

// ---------------------------------------------------------------------------
// A page for a case study, a plain page, and the home page's list of cases.
// ---------------------------------------------------------------------------

test('a case study page: facts, results with their sources, schema data, and a place in the lists', async () => {
  const b = await built(sample, { direction: 'd1' });
  const page = read(b, 'case-studies/business-park-heating/index.html');
  assert.match(page, /<dl class="facts"><div><dt>Building<\/dt><dd>A forty-unit business park, West Yorkshire<\/dd><\/div>/);
  const figures = figuresIn(page);
  assert.equal(figures.length, 2);
  assert.match(figures[0], /<dd>38%<\/dd><dd class="figure__source"><span class="source" data-source>From this case study<\/span>/, 'a result with no other source says that the case study is where it comes from');
  assert.match(figures[1], /<span class="source" data-source>The client&#39;s gas meter, winter 2025 to 2026<\/span>/);
  const node = graphOf(page).find((n) => n['@type'] === 'Article');
  assert.equal(node.headline, 'A business park that heated empty units');
  assert.equal(node.publisher['@id'], 'https://larkfield.example/#org');
  assert.equal(graphOf(page).find((n) => n['@type'] === 'WebPage').mainEntity['@id'], node['@id']);
  // The list of cases, and the home page's section, each show the first result with a link to the case.
  const index = read(b, 'case-studies/index.html');
  assert.match(index, /<h2 class="h3"><a href="\/case-studies\/business-park-heating\/">A business park that heated empty units<\/a><\/h2>/);
  assert.equal(graphOf(index).find((n) => n['@type'] === 'ItemList').numberOfItems, 1);
  const home = read(b, 'index.html');
  assert.match(home, /data-section="case_studies"[\s\S]*<p class="item__result" data-stat>38% fewer heating hours a week <a class="source" data-source href="\/case-studies\/business-park-heating\/">The case study/);
  assert.match(read(b, 'llms.txt'), /## Case studies\n\n- \[Case studies\]\(https:\/\/larkfield\.example\/case-studies\/\)/);
  assert.match(read(b, 'sitemap.xml'), /<loc>https:\/\/larkfield\.example\/case-studies\/business-park-heating\/<\/loc>/);
});

test('a case study that stands on unconfirmed proof is built only in a draft, and marked there', async () => {
  const live = await built(sample, { direction: 'd1' });
  assert.ok(!live.manifest.pages.some((p) => p.path === '/case-studies/print-works-roof/'));
  assert.ok(!all(live).includes('print-works-roof'), 'no page links to the case that was left out');
  assert.match(live.warnings.join('\n'), /print-works-roof\.md is left out of this build: it stands on the brief's proof line p9, which waits to be confirmed/);
  const draft = await built(sample, { direction: 'd1', draft: true });
  const page = read(draft, 'case-studies/print-works-roof/index.html');
  assert.match(page, /<p class="case__state"> <span class="to-confirm">to confirm<\/span><\/p>/);
  assert.match(read(draft, 'case-studies/index.html'), /17% less gas over the first year <span class="to-confirm">to confirm<\/span>/);
  const wrong = copyOf(sample, (edit) => edit('content/pages/case-studies/print-works-roof.md', (t) => t.replace('proof: p9', 'proof: p99')));
  await assert.rejects(build(wrong), /print-works-roof\.md: the brief has no proof item "p99"/);
});

test('case studies from the brief alone: each is its subject, its result as a figure, and the brief\'s source', async () => {
  const dir = copyOf(sample, (edit, d) => {
    fs.rmSync(path.join(d, 'content/pages/case-studies'), { recursive: true });
    fs.rmSync(path.join(d, 'content/pages/case-studies.md'));
    edit('site.json', (s) => { s.navigation = s.navigation.filter((n) => n.href !== '/case-studies/'); });
  });
  const home = read(await build(dir), 'index.html');
  assert.match(home, /<h3>Business park, West Yorkshire \(heating controls\)<\/h3><p class="item__result" data-stat>Heating hours cut 38%; metered gas use down 21% in the first winter\. <a class="source" data-source href="https:\/\/larkfield\.example\/case-studies\/business-park-heating\/" rel="noopener noreferrer">Source/);
  assert.ok(!home.includes('Print works'), 'the case that waits to be confirmed is not shown');
});

test('a plain page: words, questions and the closing call, under a name of its own', async () => {
  const b = await built(sample, { direction: 'd1' });
  const page = read(b, 'how-we-survey/index.html');
  assert.match(page, /<body class="page--page /);
  assert.match(page, /<h1>How we survey, <em>step by step<\/em><\/h1>/);
  assert.match(page, /data-section="faq"[\s\S]*data-section="cta_band"/);
  assert.match(read(b, 'llms.txt'), /## Pages\n\n(- .*\n)*- \[How we survey\]/);
});

// ---------------------------------------------------------------------------
// One site's words, three openings.
// ---------------------------------------------------------------------------

test('each direction may open in its own words, over the same site', async () => {
  const [d1, d2, d3] = await Promise.all(['d1', 'd2', 'd3'].map((direction) => built(sample, { direction })));
  const h1 = (b) => read(b, 'index.html').match(/<h1>([\s\S]*?)<\/h1>/)[1];
  assert.equal(h1(d1), 'Find out where your building <em>loses its energy</em>');
  assert.equal(h1(d2), 'We walk the building <em>before</em> we say a word about it');
  assert.equal(h1(d3), 'What a year of meter data <em>says</em> about a building');
  // Only what a direction says for itself changes: the eyebrow d2 does not set is the shared one, and a page that sets none is the same words.
  assert.match(read(d2, 'index.html'), /<p class="eyebrow">Independent energy audits<\/p>\s*<h1>We walk/);
  assert.match(read(d3, 'index.html'), /<p class="eyebrow">The Larkfield briefing<\/p>/);
  // A direction may leave a shared field out, and give the home page a title of its own.
  const offers = (b) => read(b, 'index.html').match(/<section[^>]*data-section="offers"[\s\S]*?<\/section>/)[0];
  for (const b of [d1, d2]) assert.match(offers(b), /<p class="eyebrow">What we do<\/p>[\s\S]*Most clients start with an audit/);
  assert.match(offers(d3), /Three services, one after the other/);
  assert.doesNotMatch(offers(d3), /What we do|Most clients start with an audit/);
  const title = (b) => read(b, 'index.html').match(/<title>([^<]*)<\/title>/)[1];
  assert.equal(title(d2), 'Larkfield Energy Audits | We walk the building first');
  assert.notEqual(title(d1), title(d2));
  assert.equal(title(d3), title(d1));
  // An inside page that sets no words for a direction says the same in each: its title, its opening, its body.
  // How those parts are arranged is the direction's own (test/design-range.test.js).
  const words = (b, file, part) => read(b, file).match(part)[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const part of [/<title>[^<]*<\/title>/, /<h1>[\s\S]*?<\/h1>/, /<p class="lead">[\s\S]*?<\/p>/, /<div class="prose">[\s\S]*?<\/div>/]) {
    for (const b of [d2, d3]) assert.equal(words(b, 'how-we-survey/index.html', part), words(d1, 'how-we-survey/index.html', part));
  }
  for (const b of [d1, d2, d3]) assert.ok(read(b, 'index.html').includes('The same four steps for a corner shop or a business park.'), 'the shared words of a section every direction shows');
  const wrong = copyOf(sample, (edit) => edit('content/home.md', (t) => t.replace('\n  d3:\n', '\n  d9:\n')));
  await assert.rejects(build(wrong), /content\/home\.md: "directions" names "d9", and the brief has no such direction \(it has: d1, d2, d3\)/);
});

// ---------------------------------------------------------------------------
// The small findings.
// ---------------------------------------------------------------------------

test('a control character pasted into an article, or held in the settings, reaches no feed', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit(article, (t) => t.replace(/\n---\n/, '\n---\nRing the till\u0007 and turn the page\f over.\n\n'));
    edit('site.json', (s) => { s.articles.title = `Notes\u0007`; });
  });
  const b = await build(dir);
  for (const file of ['feed.xml', 'sitemap.xml']) assert.doesNotMatch(read(b, file), /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/, `${file} holds a control character`);
  assert.match(read(b, 'feed.xml'), /Ring the till and turn the page over\./);
  assert.match(b.warnings.join('\n'), /content\/articles\/counting-the-till\.md held 2 control characters/);
  assert.match(b.warnings.join('\n'), /site\.json held 1 control character/);
  for (const [p, pageHtml] of pagesOf(b)) assert.doesNotMatch(pageHtml, /[\u0007\f]/, `${p.path} holds a control character`);
});

test('a design setting of the wrong type is named, and trips nothing', async () => {
  const table = tokenTable();
  for (const [setting, value, want] of [
    ['/taste/layout/hero', ['data_led'], /\/taste\/layout\/hero must be one of statement, split_media, data_led, editorial_lead, proof_led, and is a list: \["data_led"\]/],
    ['/taste/layout/hero', { is: 'data_led' }, /\/taste\/layout\/hero must be one of .*, and is a group of fields/],
    ['/taste/colour/scheme', ['dark'], /\/taste\/colour\/scheme must be one of light, dark, mixed, and is a list/],
    ['/taste/motion', ['expressive'], /\/taste\/motion must be one of none, subtle, expressive, and is a list/],
  ]) {
    const brief = briefOf(sample);
    brief.directions[0].settings[setting] = value;
    assert.match(resolveTheme(brief, table, 'd1').problems.join('\n'), want);
    const dir = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions[0].settings[setting] = value; }));
    await assert.rejects(build(dir), (e) => { assert.match(e.message, want); assert.doesNotMatch(e.message, /Cannot read properties|TypeError/); return true; });
  }
});

test('movement on scroll moves, and never fades: text on its way in keeps its contrast', () => {
  const css = fs.readFileSync(path.join(root, 'core/blocks/styles/blocks.css'), 'utf8');
  const rise = css.match(/@keyframes rise\{[^@]*\}\}/)[0];
  assert.match(rise, /translateY\(24px\)/, 'the section still moves into place');
  assert.doesNotMatch(rise, /opacity/, 'a fade lowers the contrast of text for as long as it lasts');
  assert.match(css, /\.motion-expressive \.section>\.wrap\{animation:rise /, 'and the expressive direction still uses it');
});

test('a site with no logo shows its name in words, with the site\'s icon before it', async () => {
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { delete s.organization.logo; delete s.organization.logo_on_dark; }));
  const page = read(await build(dir), 'index.html');
  assert.match(page, /<a class="brand brand--wordmark" href="\/"[^>]*><img class="brand__mark" src="\/assets\/icon\.[0-9a-f]{8}\.svg"[^>]* alt=""[^>]*><span class="brand__name">Tidewater Bookkeeping<\/span><\/a>/);
  // Since core 0.14.0 the schema data names the site's 192-pixel icon as the logo, never nothing.
  assert.match(graphOf(page).find((n) => n['@type'] === 'Organization').logo.url, /\/assets\/icons\/icon-192\.[0-9a-f]{8}\.png$/);
});

test('the check command: --help ends without a stack trace, and an option it does not know is answered with the usage', () => {
  const run = (args) => spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), ...args], { encoding: 'utf8', timeout: 60000 });
  const help = run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: node bin\/check\.js <site folder>.*--draft/);
  assert.equal(help.stderr, '');
  const unknown = run(['sites/sample', '--no-such-option']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Usage: node bin\/check\.js/);
  assert.doesNotMatch(unknown.stderr, /\n\s+at /, 'a stack trace');
});

test('rules that need a browser are left for the check, each with the scope it was read with', async () => {
  const b = await built(sample, { direction: 'd1' });
  const brief = briefOf(sample);
  const rules = evaluateRules(brief, { theme: b.theme, homeSections: b.manifest.home_sections, pages: b.pages });
  assert.deepEqual(rules.filter((r) => r.result === 'browser').map((r) => r.id), ['m1', 'm5', 'm6', 'n2', 'n5']);
  assert.equal(rules.find((r) => r.id === 'm7').scope, 'every_page');
  assert.match(rules.find((r) => r.id === 'm4').detail, /"sell no equipment" is on (\d+) of \1 pages; the rule says every page \(the rule's words\)/);
});
