// A number in a sentence takes a line's source only where the sentence states that line's fact.
//
// Where a headline, a lead or another line of the copy holds a number that a confirmed, sourced
// line of the brief's proof also holds, the number is shown as a figure with that line's
// "Source" link (blocks/figures.js, line()). Before, the same number with a unit the line allows
// was enough: "38% of owners never read their own meter" took the source of a case whose heating
// hours were cut 38%, and a street number, a telephone number and a price that end in 2012 took
// the source of "since 2012". A visitor who followed the link found a source that did not say
// what the sentence said. Now the sentence must also say the number with the same unit and with
// the line's own words about it; a number that states no line stays plain text.
//
// The sample's confirmed, sourced lines: p1 "Surveying commercial buildings since 2012" and p8
// "Business park, West Yorkshire (heating controls): heating hours cut 38%; metered gas use down
// 21% in the first winter." The lines added here, the sentences and every figure are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { sample, tmp, copyOf } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('own-fact'), quiet: true, direction: 'd1', ...options });
const LINES = {
  p20: { id: 'p20', type: 'case_study', text: 'Print works, Halifax (heating): heating bills cut 38% in a year.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/print-works-heating/' },
  p21: { id: 'p21', type: 'case_study', text: 'Office block, Leeds (lighting): fittings cut 75%, from 240 to 60; lighting energy down 52%.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/office-lighting/' },
  p22: { id: 'p22', type: 'case_study', text: 'Shop, York (glazing): heat loss down 27% and comfort scores up 31%.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/shop-glazing/' },
  p23: { id: 'p23', type: 'case_study', text: 'Care home, Harrogate (boiler watch): heating faults answered 24/7 through the winter.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/care-home-boiler/' },
  p24: { id: 'p24', type: 'case_study', text: 'Leisure centre, Ripon (pool heating): heating faults fixed within 24 hours all winter.', may_show: 'yes', source_url: 'https://larkfield.example/case-studies/leisure-centre-pool/' },
};
// What a source link reads out: the line's words, cut at 90 characters.
const said = (text) => (text.length > 90 ? `${text.slice(0, 90)}…` : text);
const ABOUT = {
  p1: 'Surveying commercial buildings since 2012',
  p8: said('Business park, West Yorkshire (heating controls): heating hours cut 38%; metered gas use down 21% in the first winter.'),
  ...Object.fromEntries(Object.values(LINES).map((l) => [l.id, said(l.text)])),
};
// The sentence typed as the first screen's headline, with the lines given added to the brief.
const site = (sentence, lines = [], more) => copyOf(sample, (edit) => {
  if (lines.length) edit('brief.json', (b) => { b.proof.push(...lines.map((id) => LINES[id])); });
  edit('content/home.md', (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}${JSON.stringify(sentence)}`));
  more?.(edit);
});
const headline = async (sentence, lines) => {
  const b = await build(site(sentence, lines));
  return /<h1>([\s\S]*?)<\/h1>/.exec(fs.readFileSync(path.join(b.pub, 'index.html'), 'utf8'))[1];
};
// Each figure in a headline: its number, and the words its source link reads out (or "same line"
// for a later number of a line whose source the headline already gives).
const figuresIn = (h1) => [...h1.matchAll(/<span class="fig"( data-stat)?>([^<]*)(?:<a class="source"[^>]*>[^<]*<span class="sr-only">: ([^<]*)<\/span><\/a>)?<\/span>/g)].map((m) => [m[2], m[1] ? m[3] : 'same line']);

// A sentence that states the line's fact: the number keeps that line's source.
const STATES = [
  ['the line\'s own words', 'Surveying commercial buildings since 2012', [], [['2012', ABOUT.p1]]],
  ['the case\'s own words, in another order', 'Heating hours cut 38% at one business park', [], [['38%', ABOUT.p8]]],
  ['one word of the line and the small word before the number', 'Surveying our sites since 2012 without one missed visit', [], [['2012', ABOUT.p1]]],
  ['the unit spelled out', 'Heating hours cut 38 percent at one business park', [], [['38 percent', ABOUT.p8]]],
  ['two figures of one statement: the second is set off, and the source given once', 'Heating hours cut 38%, gas down 21%', [], [['38%', ABOUT.p8], ['21%', 'same line']]],
  ['another figure of the same line, and one word', 'A list of 240 fittings became 60', ['p21'], [['240', ABOUT.p21], ['60', 'same line']]],
  ['a range cut from one figure to another', 'Fittings cut from 240 to 60 in one office block', ['p21'], [['240', ABOUT.p21], ['60', 'same line']]],
  ['the same way as the line', 'Heat loss down 27% at a shop in York', ['p22'], [['27%', ABOUT.p22]]],
  ['a count of hours', 'Heating faults fixed within 24 hours all winter', ['p24'], [['24', ABOUT.p24]]],
];
for (const [what, sentence, lines, expected] of STATES) {
  test(`a sentence that states a line's fact keeps that line's source: ${what}`, async () => {
    assert.deepEqual(figuresIn(await headline(sentence, lines)), expected);
  });
}

// A sentence about something else: the number stays plain, with no source.
const OTHER = [
  ['a share of something the line does not count', '38% of owners never read their own meter', []],
  ['a street number', 'Our new office opens at 2012 Calder Road', []],
  ['a telephone number', 'Call 0113 496 2012 for a survey', []],
  ['a price that is the line\'s year', 'Reports from £2012 for a small shop', []],
  ['another unit, beside the line\'s own words', 'Surveying commercial buildings: reports from £2012', []],
  ['a year and a share that say something else', 'Open 24/7 since 2012, with 38% more staff', []],
  ['one word of the line, and another thing counted', 'Our heating bill fell 38% in a year', []],
  ['a year alone', 'Since 2012', []],
  ['one word of the line, said twice', 'Costs cut 38% in a year', []],
  ['the line\'s words from another of its statements', 'Owners cut their gas use 38% after one visit', []],
  ['the line\'s words in another sentence of the copy', 'We survey commercial buildings. Our phone line has not changed since 2012', []],
  ['the number went the other way', 'Heating hours rose 38% at one business park', []],
  ['the number went the other way, by the word nearest it', 'Heat loss up 27% at a shop', ['p22']],
  ['a share of something, with two of the line\'s words', '38% of owners cut their heating', []],
  ['a count in another unit', 'We keep 38 thermal cameras on the road', []],
  ['minutes', 'A survey takes 38 minutes of your time', []],
  // A short year beside a line's words around "24/7": the apostrophe reaches the page as an entity
  // (&#39;), and "24" after it once took the line's source. "24/7" holds no figure, and "'24" no 24.
  ['a short year, with an apostrophe, beside the words of a line that says "24/7"', "Heating faults through the winter of Q1 '24", ['p23']],
  ['"24/7" in the words of the line that says it', 'Heating faults answered 24/7 through the winter', ['p23']],
  ['"24 hours", where the line says "24/7"', 'Heating faults answered within 24 hours through the winter', ['p23']],
  ['a short year, with an apostrophe, beside the words of a line that counts 24 hours', "Heating faults fixed all winter since Q1 '24", ['p24']],
  ['"24/7", beside the words of a line that counts 24 hours', 'Heating faults fixed 24/7 all winter', ['p24']],
];
for (const [what, sentence, lines] of OTHER) {
  test(`a sentence about something else keeps its number plain: ${what}`, async () => {
    const h1 = await headline(sentence, lines);
    assert.deepEqual(figuresIn(h1), [], h1);
    assert.equal(h1, sentence.replace(/'/g, '&#39;'), 'the words as typed, with no markup');
  });
}

test('where two lines hold the number, the line the sentence states gives the source', async () => {
  // p8 comes first in the brief and shares two words with the sentence; p20 states it.
  assert.deepEqual(figuresIn(await headline('Heating bills cut 38% in a year at a print works', ['p20'])), [['38%', ABOUT.p20]]);
});

test('every figure in a sentence of the sample keeps its source, in each direction, published and as a draft', async () => {
  for (const direction of ['d1', 'd2', 'd3']) for (const draft of [false, true]) {
    const b = await buildSite({ siteDir: sample, outDir: tmp('own-fact-sample'), quiet: true, direction, draft });
    const found = [];
    for (const p of b.manifest.pages) {
      const page = fs.readFileSync(path.join(b.pub, p.file), 'utf8');
      for (const m of page.matchAll(/<(p|h1|h2|h3|li)\b[^>]*>((?:(?!<\/\1>)[\s\S])*?<span class="fig"[\s\S]*?)<\/\1>/g)) found.push([p.file, figuresIn(m[2])]);
    }
    assert.deepEqual(found, [['energy-audit/index.html', [['38%', ABOUT.p8]]]], `${direction}${draft ? ', draft' : ''}`);
  }
});

// A number that is left plain is a word of its sentence, and the rule on unconfirmed facts reads it there.
const WAITING = 'Our heating bill fell 38% in a year';
const waiting = { id: 'p99', type: 'testimonial', text: `"${WAITING}." Works manager, a made-up printer`, may_show: 'confirm_first' };
for (const [place, change, tag] of [
  ['the first screen\'s headline', (edit) => edit('content/home.md', (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}"${WAITING}"`)), 'h1'],
  ['the first screen\'s opening line', (edit) => edit('content/home.md', (t) => t.replace(/^(\s*lead: )We survey small commercial buildings.*$/m, (m, a) => `${a}"${WAITING}. We sell no equipment."`)), 'p class="lead"'],
]) {
  test(`a waiting fact's words around a number left plain stop a build to publish, and are marked in a draft: ${place}`, async () => {
    const dir = copyOf(sample, (edit) => { edit('brief.json', (b) => { b.proof.push(waiting); }); change(edit); });
    await assert.rejects(build(dir), (e) => /line p99 of the brief's proof[^\n]*Our heating bill fell 38% in a year/.test((e.problems || [e.message]).join('\n')));
    const draft = await build(dir, { draft: true });
    assert.deepEqual(draft.manifest.unconfirmed.not_marked, [], 'nothing is left unmarked');
    assert.ok(draft.manifest.unconfirmed.marked.some((m) => m.fact === 'p99' && m.file === 'index.html'));
    const page = fs.readFileSync(path.join(draft.pub, 'index.html'), 'utf8');
    const el = [...page.slice(page.indexOf('<body')).matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag.split(' ')[0]}>`, 'g'))].map((m) => m[1]).find((t) => t.includes('Our heating bill fell'));
    assert.equal(el.replace(/\.? ?<span class="to-confirm">to confirm<\/span>.*$/, ''), WAITING, `the number is plain, and the mark stands after the words: ${el}`);
    assert.equal(el.split('class="to-confirm"').length, 2, 'marked once');
  });
}
