// A separate look at the eleventh join found that one check every build runs, the one that looks
// for a proof line's name left as it was typed ("](proof:p8)"), read a long run of spaces after
// "](" in time that grew with the square of its length: it tried every split of the run between
// the spaces before an escape ("<", "&lt;") and the spaces after it. An article whose code box held
// 100,000 spaces after "](" took the sample's build from under a second to 12.5 seconds; a
// megabyte, under the feed's size limit, would take about 20 minutes. Articles from Yomli and
// from an expert's feed both reach every build. A sweep of one character or short piece repeated
// through a whole build found three more on the same path. Two patterns that find an email
// address, one that leaves it out of the reading for words and figures and one that keeps it
// readable where Cloudflare would hide it, were tried from every character of a long run with no
// address in it (100,000 letters, digits, dots or dashes: about 11 seconds). And the folding of a
// text for comparing words asked a growing string whether it ended in a space, which copied it
// each time: 128 KB of "1 1 1 …" took 22 seconds. All now read such a text once, and find exactly
// what they found before. Every article, address and figure here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, BuildError } from '../core/index.js';
import { importArticles } from '../core/articles-in.js';
import { waitingFacts, watcher, fold } from '../core/foundation/unconfirmed.js';
import { fromRunStarts } from '../core/foundation/util.js';
import { cloudflareHides, keepAddressesReadable } from '../core/foundation/email-off.js';
import { sample, copyOf, tmp, root } from './helpers.js';

const MB = 1024 * 1024;
const first = JSON.parse(fs.readFileSync(path.join(root, 'test', 'fixtures', 'yomli', 'articles.json'), 'utf8')).articles[0];
const timed = async (dir) => {
  const t = performance.now();
  await buildSite({ siteDir: dir, outDir: tmp('long-runs'), quiet: true });
  return performance.now() - t;
};
// The Yomli import holds a body to 400,000 characters; the build reads whatever article file a
// site holds, so the long run is added to the file the import wrote, as a build would find it.
const withArticle = async (more = '') => {
  const dir = copyOf(sample);
  const { results } = await importArticles({ siteDir: dir, data: [first] });
  assert.equal(results[0].state, 'live', JSON.stringify(results[0]));
  if (more) fs.appendFileSync(path.join(dir, results[0].file), more);
  return dir;
};

// A megabyte of spaces adds well under a second. A megabyte of "<" or "&" adds about two and a half
// seconds here, all of it in proportion to the text: each becomes a four- or five-character entity
// in the page, both feeds and the reading for figures. Before the mend, 20,000 "<" alone took ten.
test('an article holding a megabyte of one character in a code box builds in normal time', async () => {
  const plain = await withArticle();
  await timed(plain); // the first build warms the libraries up
  const normal = await timed(plain);
  const box = (run) => `\n\n\`\`\`\n${run}\n\`\`\`\n`;
  const runs = [
    ['spaces after "]("', box(`](${' '.repeat(MB)}x`), 2000],
    ['spaces after "](<"', box(`](<${' '.repeat(MB)}x`), 2000],
    ['spaces after "](" in a paragraph', `\n\nSee ](${' '.repeat(MB)}x\n`, 2000],
    ['letters with no "@"', box('a'.repeat(MB)), 2000],
    ['digits, dots and dashes with no "@"', box('1.-_'.repeat(MB / 4)), 2000],
    ["an address's first part, a megabyte long", box(`${'a'.repeat(MB)}@x`), 2000],
    ['short words', box('1 '.repeat(MB / 2)), 2000],
    ['dates', box('4 May 2026 '.repeat(Math.floor(MB / 11))), 3000],
    ['"<" with no "@"', box('<'.repeat(MB)), 5000],
  ];
  for (const [what, more, within] of runs) {
    const ms = await timed(await withArticle(more));
    assert.ok(ms < normal + within, `${what}: built in ${Math.round(ms)} ms, a normal build in ${Math.round(normal)} ms`);
  }
});

// The same names are still found: with spaces around an escape, and in each escaped form.
const about = (name) => copyOf(sample, (edit) => edit('content/pages/about.md', (t) => t.replace(/^description: Larkfield is/m, `description: Since ${name} Larkfield is`)));
for (const name of ['[2012](  <  proof:p1>)', '[2012](<proof:p1>)', '[2012](   proof:p1)', '[2012](proof\\:p1)', '[2012](PROOF:p1)', '[2012](<   proof\\:p1>)']) {
  test(`a proof line's name typed in a description still stops the build: ${JSON.stringify(name)}`, async () => {
    await assert.rejects(buildSite({ siteDir: about(name), outDir: tmp('long-runs'), quiet: true, draft: true }),
      (e) => e instanceof BuildError && /\/about\/ shows the name of a proof line as it was typed/m.test(e.message));
  });
}

test('an email address is still left out of the reading for figures, also beside a long run', () => {
  const { facts } = waitingFacts({ proof: [{ id: 't', type: 'statistic', text: 'Over 400 boilers serviced', may_show: 'confirm_first' }] });
  const look = watcher(facts);
  assert.equal(look('We serviced 400 of them.').length, 1, 'the figure is read in a sentence');
  for (const text of ['Write to 400@larkfield.example today.', `${'b'.repeat(200000)} 400@larkfield.example`, `${'b'.repeat(200000)}@x 400@larkfield.example`, '(400@larkfield.example)']) {
    assert.equal(look(text).length, 0, text.slice(-40));
  }
  assert.equal(look(`${'b'.repeat(200000)} 400 boilers`).length, 1, 'a figure after a long run is still read');
});

test('a pattern read from where its runs start finds what the plain pattern finds', () => {
  const plain = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
  const quick = fromRunStarts(plain.source, 'g', '[A-Za-z0-9._%+-]');
  const pieces = ['a', 'B', '@', '.', 'com', '1', ' ', '<', '(', '-', '_', 'x.y', '%', '+'];
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
  const texts = ['a@b.com1@c.org', 'write to a@b.co.uk, or c@d.org.', '', '@', 'a@b.c'];
  for (let i = 0; i < 20000; i++) texts.push(Array.from({ length: 1 + (next() % 16) }, () => pieces[next() % pieces.length]).join(''));
  for (const text of texts) {
    assert.deepEqual([...text.matchAll(quick)].map((m) => [m[0], m.index]), [...text.matchAll(plain)].map((m) => [m[0], m.index]), text);
    assert.equal(text.replace(quick, (m) => `[${m}]`), text.replace(plain, (m) => `[${m}]`), text);
  }
});

test('an address in a page is still kept readable, also beside a long run', () => {
  const page = `<p>${'b'.repeat(200000)} write to team@larkfield.example</p>`;
  assert.deepEqual(cloudflareHides(page), [{ address: 'team@larkfield.example', at: 'text' }]);
  assert.deepEqual(cloudflareHides(keepAddressesReadable(page)), []);
});

test('a text is folded for comparing as before: small letters without accents, every other run as one space', () => {
  assert.deepEqual(fold('Héllo,  Wörld'), { s: ' hello world ', at: [0, 0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13] });
  assert.deepEqual(fold(''), { s: ' ', at: [0] });
  assert.equal(fold('ﬁve so\u00ADlar 24/7').s, ' five solar 24 7 ');
  assert.equal(fold('1 '.repeat(100000)).s, ` ${'1 '.repeat(100000)}`);
});
