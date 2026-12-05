// A figure inside a sentence, and the rule on unconfirmed facts.
//
// Where a headline, a lead or another line of the copy holds a number that a confirmed,
// sourced line of the brief's proof also holds, the number is shown as a figure with its
// source link in the middle of the sentence (blocks/figures.js, line()). The rule on
// unconfirmed facts must still read the sentence as a reader does: with the number, and
// without the source link's words. Before, it read the sentence without the number, so a
// waiting fact's words that held that number went through a build to publish, a draft set no
// mark, and a second reading of the built folder found nothing.
//
// The sample's confirmed, sourced lines hold "38%" (a case study) and "2012" (since when the
// company surveys). Each test adds a waiting quote whose words hold one of them, types the
// same words into one place, and builds. The words state what the confirmed line states about
// its number, so that the number is shown as a figure with that line's source: a sentence that
// says something else keeps its number plain (figure-source-own-fact.test.js holds that, and
// that the rule reads such a sentence as well). Every company, person and figure here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { readAgain } from '../core/foundation/unconfirmed.js';
import { sample, tmp, copyOf } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('figs'), quiet: true, ...options });
const stopped = async (dir, options = {}) => {
  try { await build(dir, options); } catch (e) { return e.problems ? e.problems.join('\n') : String(e.stack); }
  return null;
};
const SPAN = '<span class="to-confirm">to confirm</span>';
const WORDS = 'Heating hours cut 38% at our works in a year';
const waiting = (words) => ({ id: 'p99', type: 'testimonial', text: `"${words}." Works manager, a made-up printer`, may_show: 'confirm_first' });
const home = 'content/home.md';
const how = 'content/pages/how-we-survey.md';
// One line of a content file, replaced by the waiting words, checked to be there.
const put = (file, re, make) => (edit) => edit(file, (t) => { const out = t.replace(re, (m, a) => `${a}${make}`); assert.notEqual(out, t, `${file} still has the line ${re}`); return out; });

// Each: where the words are typed, the direction, the change, the page, and the element on the
// page that must carry the words and, in a draft, the mark (its tag, and words just before it).
const PLACES = [
  ['the first screen\'s headline', 'd1', put(home, /^(\s*headline: ).*$/m, `"${WORDS}"`), 'index.html', 'h1'],
  ['the first screen\'s opening line', 'd1', put(home, /^(\s*lead: )We survey small commercial buildings.*$/m, `"${WORDS}. We sell no equipment."`), 'index.html', 'p class="lead"'],
  ['a section\'s heading', 'd1', put(home, /^(\s*heading: )Most buildings waste energy.*$/m, `"${WORDS}"`), 'index.html', 'h2'],
  ['a section\'s opening line', 'd1', put(home, /^(\s*lead: )Bills go up, a salesman.*$/m, `"${WORDS}, and nobody had checked the old kit."`), 'index.html', 'p class="lead"'],
  ['a card\'s text', 'd1', put(home, /^(\s*text: )Time clocks drift.*$/m, `"${WORDS}."`), 'index.html', 'p'],
  ['a step\'s text', 'd1', put(home, /^(\s*text: )Twenty minutes about the building.*$/m, `"${WORDS}."`), 'index.html', 'p'],
  ['the closing band\'s text', 'd1', put(home, /^(\s*text: )Tell us about the building\..*$/m, `"${WORDS}."`), 'index.html', 'p class="lead"'],
  ['an offer\'s words in one direction', 'd2', put(home, /^(\s*text: )A day on site and a year of meter data, turned into.*$/m, `"${WORDS}."`), 'index.html', 'p'],
  ['an inside page\'s headline', 'd2', put(how, /^(headline: ).*$/m, `"${WORDS}"`), 'how-we-survey/index.html', 'h1'],
];

// The element that holds the words, read from the page as it is written.
const holding = (page, tag) => {
  const name = tag.split(' ')[0];
  const body = page.slice(page.indexOf('<body'));
  const all = [...body.matchAll(new RegExp(`<${tag}>[\\s\\S]*?</${name}>`, 'g'))].map((m) => m[0]);
  return all.find((el) => el.includes('Heating hours cut') && el.includes('in a year'));
};
const seen = (el) => el.replace(/<span class="sr-only">[\s\S]*?<\/span>/g, '').replace(/<a class="source"[^>]*>[\s\S]*?<\/a>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

for (const [place, direction, change] of PLACES) {
  test(`a waiting fact's words that hold a confirmed figure stop a build to publish: ${place}`, async () => {
    const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting(WORDS)); }); change(edit); });
    const message = await stopped(dir, { direction });
    assert.ok(message, 'the build to publish stopped');
    assert.match(message, /line p99 of the brief's proof/);
    assert.match(message, /Heating hours cut 38% at our works in a year/, 'the stop names the words a reader sees, the figure among them');
    assert.doesNotMatch(message.split('\n').find((l) => /p99/.test(l)), /Source/, 'the source link\'s words are not read into the sentence');
  });
}

for (const [place, direction, change, file, tag] of PLACES) {
  test(`a waiting fact's words that hold a confirmed figure are marked in a draft, in sight: ${place}`, async () => {
    const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting(WORDS)); }); change(edit); });
    const draft = await build(dir, { direction, draft: true });
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, [], 'nothing is left unmarked');
    assert.ok(draft.manifest.unconfirmed.marked.some((m) => m.fact === 'p99' && m.file === file), 'the record lists the mark on that page');
    const page = fs.readFileSync(path.join(draft.pub, file), 'utf8');
    const el = holding(page, tag);
    assert.ok(el, `the page has the words in a <${tag}>`);
    // The confirmed number is still a figure with its source; the sentence takes the mark.
    assert.match(el, /<span class="fig" data-stat>38%<a class="source" data-source/);
    assert.match(seen(el), /in a year\.? ?to confirm/, `the mark stands right after the words, where a reader sees it: ${seen(el)}`);
    assert.doesNotMatch(el, /<span class="sr-only">[^<]*<span class="to-confirm">/, 'no mark hides in words for a screen reader alone');
    assert.equal(el.split(SPAN).length, 2, 'marked once');
  });
}

test('the second reading of a finished folder finds a waiting fact\'s words around a figure', async () => {
  // A folder changed by hand after its build: the draft, with every mark taken out.
  const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting(WORDS)); }); PLACES[0][2](edit); });
  const draft = await build(dir, { direction: 'd1', draft: true });
  const files = {};
  for (const f of fs.readdirSync(draft.pub, { recursive: true })) {
    const p = path.join(draft.pub, f);
    if (fs.statSync(p).isFile() && /\.(html|xml|json|txt)$/.test(f)) files[f] = fs.readFileSync(p, 'utf8').split(SPAN).join('').split(' (to confirm)').join('');
  }
  const finds = readAgain(files, draft.waiting).filter((f) => f.fact.id === 'p99' && f.file === 'index.html');
  assert.ok(finds.some((f) => /<h1>/.test(f.place) && f.words === WORDS), `found in the headline: ${JSON.stringify(finds.map((f) => [f.place, f.words]))}`);
});

test('the figure keeps its source, and the source link\'s words are read apart', async () => {
  // Nothing waits here: the headline's figure is a confirmed one, and the build to publish goes through.
  const dir = copyOf(sample, PLACES[0][2]);
  const b = await build(dir, { direction: 'd1' });
  const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(fs.readFileSync(path.join(b.pub, 'index.html'), 'utf8'))[1];
  assert.match(h1, /^Heating hours cut <span class="fig" data-stat>38%<a class="source" data-source href="[^"]+"[^>]*>[^<]*<span class="sr-only">: [^<]*38%[^<]*<\/span><\/a><\/span> at our works in a year$/);
});

test('a year in a sentence that a confirmed line holds: the same, for "since 2012"', async () => {
  const words = 'Surveying our sites since 2012 without one missed visit';
  const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting(words)); }); edit(home, (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}"${words}"`)); });
  assert.match(await stopped(dir, { direction: 'd1' }), /line p99 of the brief's proof[^\n]*Surveying our sites since 2012 without one missed visit/);
  const draft = await build(dir, { direction: 'd1', draft: true });
  const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(fs.readFileSync(path.join(draft.pub, 'index.html'), 'utf8'))[1];
  assert.match(h1, /<span class="fig" data-stat>2012<a class="source"/);
  assert.match(seen(h1), /without one missed visit to confirm$/);
});

// Places that mark a figure apart from a sentence: these read the figure with its words as one
// piece, and held before; they are kept here so that the mend does not undo them.
test('a waiting fact\'s words in the proof bar\'s note stop a build to publish, and are marked in a draft', async () => {
  const audit = 'content/pages/energy-audit.md';
  const cases = [
    ['the proof bar: a figure\'s note', 'd2', put(audit, /^(\s*note: )Longer for a site of more than ten buildings.*$/m, `"${WORDS}"`), 'energy-audit/index.html'],
  ];
  for (const [what, direction, change, file] of cases) {
    const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting(WORDS)); }); change(edit); });
    assert.match(await stopped(dir, { direction }), /line p99 of the brief's proof/, `${what}: stopped`);
    const draft = await build(dir, { direction, draft: true });
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, [], `${what}: nothing unmarked`);
    assert.ok(draft.manifest.unconfirmed.marked.some((m) => m.fact === 'p99' && m.file === file), `${what}: marked on ${file}`);
  }
});
