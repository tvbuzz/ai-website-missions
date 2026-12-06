// What the brief says may never be shown stops every build, a draft too, whatever stands beside it.
//
// A draft marks a fact that waits "to confirm", and one mark covers the heading, the paragraph, the
// attribute, the line or the drawn text it stands in. That mark is there for the fact that waits. It
// says nothing of a fact the client refused to show at all (may_show: "no"), so it must never let one
// through: not in the same sentence, not in the same piece, not where the copy names a line
// ([400](proof:p7)), and not in the reading of a finished folder.
//
// The sample's brief: p7 "Over 400 buildings surveyed" waits to be confirmed. The line p25 added
// here, the sentences and every figure are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { waitingFacts, exitGate, readAgain } from '../core/foundation/unconfirmed.js';
import { root, sample, tmp, copyOf, read } from './helpers.js';

const P25 = { id: 'p25', type: 'case_study', text: 'Hotel, Whitby (lighting): 52 rooms relit in a week.', may_show: 'no' };
const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('never-shown'), quiet: true, direction: 'd1', ...options });
const site = (headline, lines = [P25]) => copyOf(sample, (edit) => {
  edit('brief.json', (b) => { b.proof.push(...lines); });
  if (headline != null) edit('content/home.md', (t) => t.replace(/^(\s*headline: ).*$/m, (m, a) => `${a}${JSON.stringify(headline)}`));
});
const problems = (e) => (e.problems || [e.message]).join('\n');
const STOPS_ON_P25 = /index\.html states what line p25 of the brief's proof holds, which may not be shown: "52" in a <h1>/;
const stopsOnP25 = (e) => STOPS_ON_P25.test(problems(e)) || assert.fail(problems(e));

// ---------------------------------------------------------------------------
// The whole build.
// ---------------------------------------------------------------------------

test('a headline that holds both a waiting figure and a never-shown one stops a draft, naming the never-shown one', async () => {
  const both = 'Over 400 buildings surveyed; a Whitby hotel had 52 rooms relit in a week';
  for (const draft of [true, false]) await assert.rejects(build(site(both), { draft }), stopsOnP25);
  // The never-shown figure alone stopped a draft before, and still does.
  await assert.rejects(build(site('A Whitby hotel had 52 rooms relit in a week'), { draft: true }), stopsOnP25);
  // The waiting figure alone still builds as a draft, marked.
  const b = await build(site('Over 400 buildings surveyed, and a report for each'), { draft: true });
  assert.match(read(b, 'index.html'), /<h1>Over <span class="fig" data-stat>400 <span class="to-confirm">to confirm<\/span><a class="source"[^\n]*<\/span> buildings surveyed, and a report for each<\/h1>/);
});

test('a line the copy names does not hide a never-shown figure beside it, and its name never reaches the page', async () => {
  const named = '[400](proof:p7) buildings surveyed; a Whitby hotel had 52 rooms relit in a week';
  for (const draft of [true, false]) {
    await assert.rejects(build(site(named), { draft }), (e) => {
      // A build to publish stops on the named waiting line first; a draft, on the never-shown figure.
      assert.match(problems(e), draft ? STOPS_ON_P25 : /states 400 as the proof line "p7"/);
      assert.ok(!problems(e).includes('x-proof'), 'the build\'s own name for a named line is not in what it says');
      return true;
    });
  }
  // Without the never-shown figure the same named sentence builds as a draft, marked, with no name on the page.
  const b = await build(site('[400](proof:p7) buildings surveyed, and a report for each'), { draft: true });
  const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(read(b, 'index.html'))[1];
  assert.match(h1, /<span class="to-confirm">to confirm<\/span>/);
  assert.ok(!/proof:|x-proof/.test(read(b, 'index.html')), 'nothing of the name reaches the page');
});

test('the reading of a finished draft names a never-shown figure that stands beside a marked one', async () => {
  const dir = site('Over 400 buildings surveyed, and a report for each');
  const b = await build(dir, { draft: true });
  const file = path.join(b.pub, 'index.html');
  // Changed by hand after the build: the never-shown figure is put into the marked headline.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('buildings surveyed, and a report for each</h1>', 'buildings surveyed; a Whitby hotel had 52 rooms relit in a week</h1>'));
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'read-again.js'), dir, b.out], { encoding: 'utf8', timeout: 60000 });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /index\.html states what line p25 of the brief's proof holds, which may not be shown: "52" in a <h1>/);
  assert.ok(!/states what line p7/.test(run.stderr), 'the marked waiting figure passes, as before');
});

// ---------------------------------------------------------------------------
// Every kind of place a mark can cover.
// ---------------------------------------------------------------------------

const facts = (() => {
  const w = waitingFacts({ proof: [
    { id: 'w', type: 'statistic', text: 'Over 900 kitchens fitted', may_show: 'confirm_first' },
    { id: 'never', type: 'press', text: 'Closed by the council for a week', may_show: 'no' },
  ] });
  assert.deepEqual(w.problems, []);
  return w.facts;
})();
const SPAN = '<span class="to-confirm">to confirm</span>';
const page = (body, title = 'Example') => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
// Each place: the waiting figure carries its mark, and the never-shown words stand beside it.
const PLACES = [
  ['a heading, marked by an element', { pages: { 'index.html': page(`<h1>Over 900 ${SPAN} kitchens fitted, and closed by the council for a week</h1>`) } }],
  ['a paragraph, marked in an inner element', { pages: { 'index.html': page(`<p><em>Over 900 ${SPAN} kitchens fitted</em>; closed by the council for a week.</p>`) } }],
  ['a figure with its source', { pages: { 'index.html': page(`<p>Closed by the council for a week, then <span class="fig" data-stat>900 ${SPAN}<a class="source" data-source href="https://example.com/">Source</a></span> kitchens.</p>`) } }],
  ['a tab title marked in words', { pages: { 'index.html': page('<p>x</p>', 'Over 900 kitchens fitted (to confirm); closed by the council for a week') } }],
  ['an attribute', { pages: { 'index.html': page('<img src="/a.png" alt="Over 900 kitchens fitted; closed by the council for a week (to confirm)">') } }],
  ['schema data', { pages: { 'index.html': page('<script type="application/ld+json">{"description":"Over 900 kitchens fitted; closed by the council for a week (to confirm)"}</script>') } }],
  ['a feed', { files: { 'feed.xml': '<rss><channel><item><title>Over 900 kitchens fitted; closed by the council for a week (to confirm)</title></item></channel></rss>' } }],
  ['a JSON file', { files: { 'feed.json': JSON.stringify({ items: [{ title: 'Over 900 kitchens fitted; closed by the council for a week (to confirm)' }] }) } }],
  ['a line of text', { files: { 'llms.txt': 'Over 900 kitchens fitted; closed by the council for a week (to confirm)\n' } }],
  ['a drawn picture', { pictures: { '/assets/chart.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>Over 900 kitchens fitted; closed by the council for a week</tspan><tspan>(to confirm)</tspan></text></svg>' } }],
];

for (const [where, given] of PLACES) {
  test(`a mark for a waiting fact does not cover a never-shown one beside it: ${where}`, () => {
    for (const draft of [true, false]) {
      const pages = Object.entries(given.pages || {}).map(([file, html]) => ({ path: '/', file, html }));
      const pictures = new Map(Object.entries(given.pictures || {}).map(([url, svg]) => [url, Buffer.from(svg)]));
      const gate = exitGate({ pages, files: { ...(given.files || {}) }, pictures, facts, draft });
      assert.ok(gate.stops.some((f) => f.fact.id === 'never'), `${draft ? 'a draft' : 'a build to publish'} stops on it`);
      assert.ok(!gate.marked.some((f) => f.fact.id === 'never'), 'and never counts it as marked');
    }
    // The reading of finished files names it too, once for each place it stands.
    const files = { ...(given.pages || {}), ...(given.files || {}), ...Object.fromEntries(Object.entries(given.pictures || {}).map(([u, s]) => [u.split('/').pop(), s])) };
    assert.ok(readAgain(files, facts).some((f) => f.fact.id === 'never'));
  });
}

test('a waiting fact alone in each of those places still passes a draft with its mark, as before', () => {
  for (const [, given] of PLACES) {
    const strip = (t) => t.replace(/[;,]? ?(?:and )?closed by the council for a week,?/gi, '');
    const pages = Object.entries(given.pages || {}).map(([file, html]) => ({ path: '/', file, html: strip(html) }));
    const pictures = new Map(Object.entries(given.pictures || {}).map(([url, svg]) => [url, Buffer.from(strip(svg))]));
    const files = Object.fromEntries(Object.entries(given.files || {}).map(([n, t]) => [n, strip(t)]));
    const gate = exitGate({ pages, files, pictures, facts, draft: true });
    assert.deepEqual(gate.stops, [], JSON.stringify(gate.stops.map((f) => f.place)));
    assert.ok(gate.marked.length > 0);
  }
});
