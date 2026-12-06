// A date that is not on the calendar stops the build. JavaScript's own reading of
// 2026-02-30 is 2 March, without a word; that day would then stand in the page, its
// structured data and the feeds as when the piece was published. The build names the
// file and the line instead, so that the author can mend the typo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { toDate, isoFull, isoDay, dayProblem } from '../core/foundation/util.js';
import { sample, tmp, copyOf } from './helpers.js';

const article = 'content/articles/half-hourly-meter-data.md';
const caseStudy = 'content/pages/case-studies/business-park-heating.md';
const about = 'content/pages/about.md';
// The line on which a field stands in a file of the copy, counted from 1.
const lineOf = (text, key) => text.split('\n').findIndex((l) => l.startsWith(`${key}:`)) + 1;

test('an impossible day in a content file stops the build, naming the file and the line', async () => {
  const cases = [
    [article, 'date', '2026-02-30', /February 2026 has days 01 to 28/],
    [article, 'updated', '2026-04-31', /April 2026 has days 01 to 30/],
    [about, 'updated', '2026-13-01', /month 13/],
    [caseStudy, 'date', '2026-02-29', /February 2026 has days 01 to 28/],
    [caseStudy, 'updated', '2026-06-31T09:00:00Z', /June 2026 has days 01 to 30/],
  ];
  for (const [file, key, day, why] of cases) {
    let line = 0;
    const dir = copyOf(sample, (edit) => edit(file, (t) => {
      assert.ok(new RegExp(`^${key}: `, 'm').test(t), `${file} has a ${key} line to change`);
      const out = t.replace(new RegExp(`^${key}: .*$`, 'm'), `${key}: ${day}`);
      line = lineOf(out, key);
      return out;
    }));
    for (const draft of [false, true]) {
      const err = await buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true, draft }).then(() => null, (e) => e);
      assert.ok(err, `${file} ${key}: ${day} must stop the ${draft ? 'draft' : 'publish'} build`);
      const said = String(err.message) + (err.problems ? ` ${[].concat(err.problems).join(' ')}` : '');
      assert.ok(said.includes(`${file}, line ${line}: "${key}" is not a date`), `${file}, line ${line} is named: ${said}`);
      assert.match(said, why);
      assert.ok(said.includes(day.slice(0, 10)), `the day typed is shown: ${said}`);
    }
  }
});

test('a bad "updated" line is reported as itself, not as a bad "date"', async () => {
  const dir = copyOf(sample, (edit) => edit(article, (t) => t.replace(/^updated: .*$/m, 'updated: 2026-02-30')));
  const err = await buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true }).then(() => null, (e) => e);
  assert.ok(err);
  assert.match(err.message, /"updated" is not a date/);
  assert.doesNotMatch(err.message, /"date" is not a date/);
});

test('a site.json day that is not on the calendar stops the build too', async () => {
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.articles.updated = '2026-02-30'; }));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true }), /site\.json\/articles\/updated: must match format "date"/);
});

test('real days, leap days and timestamps read as before', () => {
  assert.equal(isoFull('2024-02-29'), '2024-02-29T00:00:00Z');
  assert.equal(isoFull('2000-02-29'), '2000-02-29T00:00:00Z');
  assert.equal(isoFull('2026-12-31'), '2026-12-31T00:00:00Z');
  assert.equal(isoFull('2026-11-03 09:30'), '2026-11-03T09:30:00Z');
  assert.equal(isoFull('2026-11-03T09:30:00Z'), '2026-11-03T09:30:00Z');
  assert.equal(isoFull('2026-11-03T09:30:00+02:00'), '2026-11-03T07:30:00Z');
  assert.equal(isoDay(new Date(Date.UTC(2026, 10, 3))), '2026-11-03');
  for (const ok of ['2024-02-29', '2026-01-31', '2026-04-30', '2026-11-03T23:59:59.5Z']) assert.equal(dayProblem(ok), null, ok);
});

test('a day off the calendar, in any form toDate takes, is refused rather than moved', () => {
  for (const bad of ['2026-02-29', '2100-02-29', '2026-02-30', '2026-04-31', '2026-09-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-02-30T10:00:00Z', '2026-02-30 10:00', '2026-02-30T10:00:00+02:00']) {
    assert.throws(() => toDate(bad), /Not a date/, bad);
  }
  // Words are read by the clock of the machine that builds, and roll over too: the build asks for the plain form.
  for (const words of ['Feb 30 2026', 'March 2, 2026', '2026/02/28']) assert.throws(() => toDate(words), /write the day as 2026-11-03/, words);
  assert.throws(() => toDate(new Date(NaN)), /Not a date/);
});
