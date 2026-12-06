// A case study is an article in its data, and an article says when it was first published.
// That day comes from the case study's own "date" line, and from nowhere else: its "updated"
// day is when it last changed. Without the line, the data states no publication date, and
// the build says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite, extractJsonLd } from '../core/index.js';
import { sample, tmp, read, built, copyOf } from './helpers.js';

const articleOf = (b, file) => {
  const graph = extractJsonLd(read(b, file)).map((t) => JSON.parse(t)).flatMap((g) => g['@graph'] || [g]);
  return graph.find((n) => n['@type'] === 'Article');
};
const caseStudy = 'content/pages/case-studies/business-park-heating.md';

test('every case study states the day it was first published, from its own date line', async () => {
  for (const draft of [false, true]) {
    const b = await built(sample, { draft });
    const pages = b.manifest.pages.filter((p) => p.kind === 'case_study');
    assert.ok(pages.length, 'the sample builds at least one case study');
    for (const p of pages) {
      const a = articleOf(b, p.file);
      assert.ok(a, `${p.file}: an Article node`);
      assert.match(a.datePublished || '', /^\d{4}-\d{2}-\d{2}T/, `${p.file}: datePublished`);
      assert.ok(a.dateModified >= a.datePublished, `${p.file}: modified on or after published`);
    }
  }
});

test('the date written is the date line, not the updated line', async () => {
  const dir = copyOf(sample, (edit) => edit(caseStudy, (t) => t.replace(/^date: .*$/m, 'date: 2026-03-02')));
  const b = await buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true });
  const a = articleOf(b, 'case-studies/business-park-heating/index.html');
  assert.equal(a.datePublished.slice(0, 10), '2026-03-02');
  assert.equal(a.dateModified.slice(0, 10), '2026-11-19');
});

test('a case study with no date line states no publication date, and the build says so', async () => {
  const dir = copyOf(sample, (edit) => edit(caseStudy, (t) => t.replace(/^date: .*\n/m, '')));
  const b = await buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true });
  const a = articleOf(b, 'case-studies/business-park-heating/index.html');
  assert.ok(a, 'the Article node is still there');
  assert.equal(a.datePublished, undefined, 'no date is invented');
  assert.ok(a.dateModified, 'the day it last changed is still stated');
  assert.ok(b.warnings.some((w) => w.includes(caseStudy) && w.includes('datePublished')), b.warnings.join(' | '));
});

test('a date line is checked: a real day, not after updated, and on a case study alone', async () => {
  const cases = [
    [caseStudy, (t) => t.replace(/^date: .*$/m, 'date: 2026-12-01'), /"updated" is earlier than "date"/],
    [caseStudy, (t) => t.replace(/^date: .*$/m, 'date: soon'), /date/],
    ['content/pages/about.md', (t) => t.replace(/^updated:/m, 'date: 2026-01-05\nupdated:'), /"date" is read on a case study alone/],
  ];
  for (const [file, change, want] of cases) {
    const dir = copyOf(sample, (edit) => edit(file, change));
    await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true }), want, file);
  }
});
