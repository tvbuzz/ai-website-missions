// The copy can name the line of the brief's proof that a number in a sentence states.
//
// A number in a headline, a lead or another short line of the copy takes a line's "Source" link by
// the words rule (blocks/figures.js, line()): the same number, the same unit, two of the line's own
// words about it. A sentence that states the fact in other words is left plain by that rule, and
// one that shares a line's words but means something else can still take its link. So the writer
// can say it: [38%](proof:p8) gives the number p8's source whatever words stand around it, and
// [38%](proof:none) leaves it plain. A name the brief does not have, or a line that does not hold
// the number, stops the build. "proof:p8" never reaches the page.
//
// The sample's lines used here: p1 "Surveying commercial buildings since 2012" (confirmed), p7 "Over
// 400 buildings surveyed" (waits), p8 the heating case (confirmed: "heating hours cut 38%; metered
// gas use down 21%"). The lines added here, the sentences and every figure are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { sample, tmp, copyOf } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('names-source'), quiet: true, direction: 'd1', ...options });
const LINES = {
  p20: { id: 'p20', type: 'case_study', text: 'Print works, Halifax (heating): heating bills cut 38% in a year.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/print-works-heating/' },
  p25: { id: 'p25', type: 'case_study', text: 'Hotel, Whitby (lighting): 52 rooms relit in a week.', may_show: 'no' },
  p26: { id: 'p26', type: 'statistic', text: 'Surveys booked within 48 hours of a call', may_show: 'yes' },
};
const said = (text) => (text.length > 90 ? `${text.slice(0, 90)}…` : text);
const ABOUT = {
  p1: 'Surveying commercial buildings since 2012',
  p7: 'Over 400 buildings surveyed',
  p8: said('Business park, West Yorkshire (heating controls): heating hours cut 38%; metered gas use down 21% in the first winter.'),
  p20: said(LINES.p20.text),
};
const site = (sentence, lines = [], more) => copyOf(sample, (edit) => {
  if (lines.length) edit('brief.json', (b) => { b.proof.push(...lines.map((id) => LINES[id])); });
  if (sentence != null) edit('content/home.md', (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}${JSON.stringify(sentence)}`));
  more?.(edit);
});
const h1Of = (b) => /<h1>([\s\S]*?)<\/h1>/.exec(fs.readFileSync(path.join(b.pub, 'index.html'), 'utf8'))[1];
const headline = async (sentence, lines, options) => h1Of(await build(site(sentence, lines), options));
// Each figure in a headline: its number, and the words its source link reads out ("no link" for a
// figure with none, "same line" for a later number of a line whose source the headline already gives).
const figuresIn = (h1) => [...h1.matchAll(/<span class="fig"( data-stat)?>([^<]*?)( ?<span class="to-confirm">[^<]*<\/span>)?(?:<a class="source"[^>]*>[^<]*<span class="sr-only">: ([^<]*)<\/span><\/a>)?<\/span>/g)]
  .map((m) => [m[2], !m[1] ? 'same line' : m[4] ?? 'no link', ...(m[3] ? ['to confirm'] : [])]);
const problems = (e) => (e.problems || [e.message]).join('\n');
const refused = (pattern) => (e) => pattern.test(problems(e)) || assert.fail(problems(e));

test('a sentence that names its line takes that line\'s source, where the same words unnamed stay plain', async () => {
  const words = 'One business park now runs its boilers 38% less';
  const plain = await headline(words);
  assert.deepEqual(figuresIn(plain), [], 'unnamed, the paraphrase is plain, as before');
  assert.equal(plain, words, 'and written as typed');
  const h1 = await headline('One business park now runs its boilers [38%](proof:p8) less');
  assert.deepEqual(figuresIn(h1), [['38%', ABOUT.p8]]);
  assert.match(h1, /^One business park now runs its boilers <span class="fig" data-stat>38%<a class="source" data-source href="https:\/\/larkfield\.example\/case-studies\/business-park-heating\/" rel="noopener noreferrer">Source<span class="sr-only">: /);
  assert.ok(!/proof:|x-proof/.test(h1), 'nothing of the name reaches the page');
});

test('a named line gives the source whatever another line the words would choose', async () => {
  // Unnamed, the words choose p20 (see the test on figures' own facts); named, p8 gives it.
  assert.deepEqual(figuresIn(await headline('Heating bills cut 38% in a year at a print works', ['p20'])), [['38%', ABOUT.p20]]);
  assert.deepEqual(figuresIn(await headline('Heating bills cut [38%](proof:p8) in a year at a print works', ['p20'])), [['38%', ABOUT.p8]]);
});

test('proof:none withholds the source for sure, where the words would give it', async () => {
  assert.deepEqual(figuresIn(await headline('Heating hours cut 38% at one business park')), [['38%', ABOUT.p8]]);
  const h1 = await headline('Heating hours cut [38%](proof:none) at one business park');
  assert.equal(h1, 'Heating hours cut 38% at one business park', 'plain, as typed without the name');
});

test('two numbers of one named line: the source is given once, and a number left unnamed is still read by the words', async () => {
  assert.deepEqual(figuresIn(await headline('Hours with the heating on fell [38%](proof:p8), and gas [21%](proof:p8)')), [['38%', ABOUT.p8], ['21%', 'same line']]);
  assert.deepEqual(figuresIn(await headline('Fewer hours, [38%](proof:p8) of them, since 2012 surveying commercial buildings')), [['38%', ABOUT.p8], ['2012', ABOUT.p1]]);
});

test('the unit as the sentence says it, and emphasis inside the name, are kept', async () => {
  assert.deepEqual(figuresIn(await headline('Heating on for [38 percent](proof:p8) fewer hours')), [['38 percent', ABOUT.p8]]);
  assert.deepEqual(figuresIn(await headline('Heating on for [38&#37;](proof:p8) fewer hours')), [['38%', ABOUT.p8]]);
  assert.deepEqual(figuresIn(await headline('Heating on for [38%](<proof:p8>) fewer hours')), [['38%', ABOUT.p8]]);
  const h1 = await headline('Heating on for [*38%*](proof:p8) fewer hours');
  assert.match(h1, /<span class="fig" data-stat><em>38%<\/em><a class="source"/);
});

test('a named line with no source is a figure without a link, and the build notes it', async () => {
  const b = await build(site('Most clients get a visit within [48](proof:p26) hours', ['p26']));
  assert.deepEqual(figuresIn(h1Of(b)), [['48', 'no link']]);
  assert.ok(b.warnings.some((w) => /^\/ shows (?:a figure|\d figures) with no source \("48: p26 has no source_url"/.test(w)), b.warnings.join('\n'));
  const em = await build(site('Most clients get a visit within [*48*](proof:p26) hours', ['p26']));
  assert.ok(em.warnings.some((w) => /^\/ shows (?:a figure|\d figures) with no source \("48: p26 has no source_url"/.test(w)), 'the warning gives the words, not their markup');
});

test('a line that waits: a draft marks the named figure once, and a build to publish stops', async () => {
  const sentence = 'We have looked round [400](proof:p7) sites like yours';
  await assert.rejects(build(site(sentence)), refused(/states 400 as the proof line "p7" \(\[400\]\(proof:p7\)\), which waits to be confirmed/));
  const b = await build(site(sentence), { draft: true });
  const h1 = h1Of(b);
  assert.deepEqual(figuresIn(h1), [['400', ABOUT.p7, 'to confirm']]);
  assert.equal(h1.split('class="to-confirm"').length, 2, `marked once: ${h1}`);
  assert.deepEqual(b.manifest.unconfirmed.not_marked, []);
});

test('a line the brief says may never be shown stops a draft too', async () => {
  for (const draft of [false, true]) {
    await assert.rejects(build(site('Whole hotels relit: [52](proof:p25) rooms in a week', ['p25']), { draft }), refused(/states 52 as the proof line "p25"[^\n]*may not be shown/));
  }
});

// What the build refuses, and says.
const WRONG = [
  ['a name the brief does not have', 'Heating hours cut [38%](proof:p88)', /names the proof line "p88" for 38%[^\n]*the brief has no such line \(it has: p1, p2/],
  ['a line that does not hold that number', 'Heating hours cut [39%](proof:p8)', /names the proof line "p8" for 39%[^\n]*that line does not hold 39%: it says "Business park/],
  ['the line\'s number in another unit', 'Reports from [£2012](proof:p1)', /names the proof line "p1" for £2012[^\n]*does not hold £2012/],
  ['the line\'s number with another kind of thing', 'Heating hours cut [38](proof:p8)', /names the proof line "p8" for 38 \(/],
  ['more than the number in the name', 'Heating [hours cut 38%](proof:p8)', /with the words "hours cut 38%"[^\n]*must be one number alone/],
  ['a unit written as an entity, which the line does not give', 'Visits booked within [48&#37;](proof:p26) of calls', /names the proof line "p26" for 48% [^\n]*does not hold 48%/],
  ['a short year with its apostrophe written as an entity', 'Booked in Q1 [&rsquo;48](proof:p26)', /with the words "’48"[^\n]*must be one number alone/],
  ['no number in the name', 'Heating [hours](proof:p8) cut 38%', /with the words "hours"[^\n]*must be one number alone/],
  ['a space after the colon: the name would stand as typed', 'Heating hours cut [38%](proof: p8)', /^\/ shows the name of a proof line as it was typed \("…[^\n]*\]\(proof: p8\)"\)/m],
];
for (const [what, sentence, pattern] of WRONG) {
  test(`a wrong name stops the build, in a draft too: ${what}`, async () => {
    for (const draft of [false, true]) await assert.rejects(build(site(sentence, ['p26']), { draft }), refused(pattern));
  });
}

test('a name where nothing reads it stops the build: a page\'s description, a field of plain words, a page\'s text', async () => {
  const description = site(null, [], (edit) => edit('content/pages/about.md', (t) => t.replace(/^description: Larkfield is/m, 'description: Since [2012](proof:p1) Larkfield is')));
  await assert.rejects(build(description), refused(/^\/about\/ shows the name of a proof line as it was typed \("…[^\n]*Since \[2012\]\(proof:p1\)"\)/m));
  // The same name as a field escapes it: in angle brackets, or with the colon escaped, Markdown reads it as the same name.
  for (const name of ['[2012](<proof:p1>)', '[2012](proof\\:p1)']) {
    const escaped = site(null, [], (edit) => edit('content/pages/about.md', (t) => t.replace(/^description: Larkfield is/m, `description: Since ${name} Larkfield is`)));
    await assert.rejects(build(escaped, { draft: true }), refused(/^\/about\/ shows the name of a proof line as it was typed/m));
  }
  const body = site(null, [], (edit) => edit('content/pages/about.md', (t) => `${t.trimEnd()}\n\nWe have surveyed since [2012](proof:p1).\n`));
  await assert.rejects(build(body), refused(/a text of Markdown names a line of the brief's proof as a link \("proof:p1"\)/));
});

test('the sample, which names no line, is built as before: its one figure in a sentence keeps its source', async () => {
  const b = await build(sample, { draft: true });
  const page = fs.readFileSync(path.join(b.pub, 'energy-audit/index.html'), 'utf8');
  assert.equal([...page.matchAll(/<span class="fig" data-stat>/g)].length, 1);
  assert.ok(!/x-proof|\(proof:/.test(page));
});

test('a section\'s lead can name its line too, as every short line of the copy can', async () => {
  const dir = site(null, [], (edit) => edit('content/home.md', (t) => t.replace("lead: Each figure is read off the client's own meter. The link beside it opens the whole case.", 'lead: "Each figure is read off the client\'s own meter: one site now runs its boilers [38%](proof:p8) less."')));
  const page = fs.readFileSync(path.join((await build(dir)).pub, 'index.html'), 'utf8');
  const lead = /<p class="lead">(Each figure is read off[\s\S]*?)<\/p>/.exec(page)[1];
  assert.deepEqual(figuresIn(lead), [['38%', ABOUT.p8]]);
  assert.ok(lead.startsWith('Each figure is read off the client&#39;s own meter: one site now runs its boilers <span class="fig" data-stat>38%<a class="source"'), lead);
});

test('the closing band\'s heading can name its line, in every direction, also where a page repeats it beside its text', async () => {
  // A direction that sets a page's text beside a box of what to do next prints the band's heading
  // there again, as plain words: the name is taken out there, and the number stays.
  const dir = site(null, [], (edit) => edit('content/home.md', (t) => t.replace('heading: Start with a twenty-minute call', 'heading: "Heating hours cut [38%](proof:p8): start with a call"')));
  for (const direction of ['d1', 'd2', 'd3']) for (const draft of [false, true]) {
    const b = await build(dir, { direction, draft });
    const home = fs.readFileSync(path.join(b.pub, 'index.html'), 'utf8');
    const band = /<section class="section section--cta_band[\s\S]*?<h2>([\s\S]*?)<\/h2>/.exec(home)[1];
    assert.deepEqual(figuresIn(band), [['38%', ABOUT.p8]], `${direction}${draft ? ', draft' : ''}`);
    for (const p of b.manifest.pages) assert.ok(!/\(proof:|x-proof/.test(fs.readFileSync(path.join(b.pub, p.file), 'utf8')), `${p.file}, ${direction}`);
  }
});

test('a named line whose source is the page it stands on: the figure has no link, and the build notes it', async () => {
  const dir = site(null, [], (edit) => {
    edit('brief.json', (b) => { b.proof.find((p) => p.id === 'p8').source_url = 'https://larkfield.example/'; });
    edit('content/home.md', (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}"One site now runs its boilers [38%](proof:p8) less"`));
  });
  const b = await build(dir);
  assert.deepEqual(figuresIn(h1Of(b)), [['38%', 'no link']]);
  assert.ok(b.warnings.some((w) => /^\/ shows (?:a figure|\d figures) with no source \("38%: p8's source is this page"\)/.test(w)), b.warnings.join('\n'));
});

test('a brief with a line called "none" cannot use proof:none, and is told why', async () => {
  const dir = site('Heating hours cut [38%](proof:none) at one business park', [], (edit) => edit('brief.json', (b) => { b.proof.push({ id: 'none', type: 'statistic', text: 'A made-up line of 38% that happens to be called none', may_show: 'yes' }); }));
  await assert.rejects(build(dir), refused(/"none" is both a line of the brief's proof and the word for "no line"/));
});
