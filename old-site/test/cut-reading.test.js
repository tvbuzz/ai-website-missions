// A prospect report on a reading that could not see the whole site. Two cases a prospect's old
// site often meets: its address sends visitors from https to plain http (a redirect the reading
// keeps refusing), and the reading runs out of time. Either the report says so in its first
// screen, with how much was read, or the run stops with an error that names the real cause.
// Every site, name and address here is invented.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serveLegacySite } from './fixtures/legacy-site.js';
import { crawlSite } from '../src/crawl.js';
import { prospectReport, renderReport, readingLimits, nothingRead } from '../src/prospect.js';
import { renderPage, readingNote } from '../src/page.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-reading-test-'));
let old;
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* the whole-command test is skipped */ }
before(async () => { old = await serveLegacySite(); });
after(async () => { await old?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// A stand-in for the network: each address answers what the table says; everything asked is kept.
const standIn = (table) => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    const r = table[url];
    if (!r) return { status: 404, type: 'text/html', body: '' };
    if (r.error) return { status: null, error: r.error };
    if (r.to) return { status: r.status || 301, location: r.to, headers: {} };
    return { status: r.status || 200, type: 'text/html', body: r.body ?? '<html><body><p>Hello</p></body></html>' };
  };
  return { asked, fetcher };
};
// A clock for the reading that moves a second each time it is read.
const clock = () => { let t = Date.parse('2026-03-02T09:00:00Z'); return () => (t += 1000); };

test('a first redirect from https to plain http: the run stops with an error that names it, and run.json says the same', async () => {
  const { asked, fetcher } = standIn({ 'https://old-site.example/': { to: 'http://old-site.example/' } });
  const out = path.join(tmp, 'refused');
  await assert.rejects(
    prospectReport({ address: 'https://old-site.example/', out, delayMs: 0, crawlWith: { fetcher } }),
    (e) => {
      assert.equal(e.code, 'PROSPECT_STOPPED');
      assert.match(e.message, /^No page of https:\/\/old-site\.example\/ could be read\. https:\/\/old-site\.example\/ answered with a 301 redirect to http:\/\/old-site\.example\/, and the reading does not follow it, as it leaves https for plain http/);
      // Not the old, misleading cause.
      assert.doesNotMatch(e.message, /drafted facts lack/);
      return true;
    },
  );
  // The redirect is still refused: nothing on plain http was asked for.
  assert.ok(!asked.some((u) => u.startsWith('http:')), asked.join(' '));
  const run = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  assert.equal(run.stopped.at, 'read the old site');
  assert.match(run.stopped.why, /leaves https for plain http/);
  assert.deepEqual(run.reading.limits.refused, { from: 'https://old-site.example/', to: 'http://old-site.example/', status: 301, code: 'https-to-http', why: 'it leaves https for plain http' });
  assert.equal(run.reading.limits.pagesRead, 0);
  // No report that looks whole: none at all.
  for (const f of ['report.md', 'report.html', 'facts.json']) assert.ok(!fs.existsSync(path.join(out, f)), `${f} was written`);
});

test('no page answers with a web page: the error says what the home page answered, never that facts are missing', async () => {
  const cases = [
    [{ 'https://down.example/': { status: 503, body: 'busy' } }, /its home page, https:\/\/down\.example\/, answered 503, and no other address answered with a web page/],
    [{ 'https://down.example/': { error: 'ECONNREFUSED' } }, /its home page, https:\/\/down\.example\/, could not be reached \(ECONNREFUSED\)/],
    [{ 'https://down.example/robots.txt': { body: 'User-agent: *\nDisallow: /\n' } }, /is closed to crawlers by the site's robots file/],
  ];
  for (const [table, re] of cases) {
    const { fetcher } = standIn(table);
    const out = fs.mkdtempSync(path.join(tmp, 'down-'));
    await assert.rejects(prospectReport({ address: 'https://down.example/', out, delayMs: 0, crawlWith: { fetcher } }), (e) => {
      assert.equal(e.code, 'PROSPECT_STOPPED');
      assert.match(e.message, re);
      assert.doesNotMatch(e.message, /drafted facts lack/);
      return true;
    });
    assert.ok(!fs.existsSync(path.join(out, 'report.md')));
  }
});

test('a reading that runs out of time before any page: the error says so', async () => {
  const crawl = await crawlSite({ start: `${old.url}/`, delayMs: 0, maxMs: 1000, now: clock() });
  assert.equal(crawl.timedOut, true);
  assert.equal(readingLimits(crawl).pagesRead, 0);
  assert.match(nothingRead(crawl, `${old.url}/`), /the reading stopped at its time limit before it read one/);
});

test('a reading cut so short that no offer was read: the error names what is missing and that the reading was cut', async () => {
  const out = path.join(tmp, 'too-short');
  await assert.rejects(prospectReport({ address: `${old.url}/`, out, delayMs: 0, maxMs: 20_000, crawlWith: { now: clock() } }), (e) => {
    assert.equal(e.code, 'PROSPECT_STOPPED');
    assert.match(e.message, /^From the \d+ pages read of http:\/\/127\.0\.0\.1:\d+\/, the drafted facts lack an offer, which the draft rebuild needs\. The reading of your site stopped at its time limit of 20 s, after \d+ pages, with \d+ more addresses it knew of not yet asked for\./);
    return true;
  });
  const run = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  assert.equal(run.stopped.at, 'write the draft site');
  assert.equal(run.reading.limits.cut.by, 'time');
  assert.ok(!fs.existsSync(path.join(out, 'report.md')));
});

// An invented run whose reading was not whole: the figures are made up for this test alone.
const invented = (limits) => {
  const sc = (x) => ({ speed: 70, schema: 40, feeds: 0, links: 80, basics: 75, readAt: '2026-01-02T00:00:00Z', pages: 9, draftLock: true, lockPoints: 20, lcpMs: 2500, weightKb: [300, 900], linksOther: [], ...x });
  return {
    address: 'https://old.example/', endedAt: '2026-01-02T00:00:00Z', ms: 6000, options: { oldScores: null, speedPages: 2, runs: 1 },
    reading: { reused: false, ms: 5000, requests: 9, endedAt: '2026-01-02T00:00:00Z', limits },
    scores: { old: sc({ home: 'https://old.example/', draftLock: false, lockPoints: 0 }), draft: sc({ speed: 99, schema: 90, feeds: 100 }) },
    map: { addresses: 30, same: 4, page: 3, section: 2, home: 1, gone: 15, unasked: 12, collapsed: 0, rules: 10, checked: 30, asPlanned: 30 },
    answers: { old: { front: 1, deeper: 1, none: 0, unknown: 0 }, draft: { front: 2, deeper: 0, none: 0, unknown: 0 } },
    oldLlms: { state: 'none' }, facts: { drafted: 3, missing: [] }, draft: { unlinked: 0, proofDrafted: 0, proofShown: 0 },
  };
};
const ans = { asked: 2, rows: [
  { question: 'Where are they?', facts: [{ value: 'Mill Lane' }], old: { place: 'deeper' }, draft: { place: 'front' }, why: '' },
  { question: 'What do they do?', facts: [{ value: 'Surveys' }], old: { place: 'front' }, draft: { place: 'front' }, why: '' },
] };
const firstScreen = (html) => html.slice(0, html.indexOf('</header>'));

test('a cut-short reading is said in the first screen of both reports, with the pages read and those left', () => {
  const run = invented({ pagesRead: 8, cut: { by: 'time', limitMs: 3 * 60 * 60 * 1000, maxPages: 3000, unread: 12, ms: 3 * 60 * 60 * 1000 } });
  const md = renderReport({ run, answers: ans, old: {}, draft: {}, facts: {} });
  const note = 'The reading of your site stopped at its time limit of 180 min, after 8 pages, with 12 more addresses it knew of not yet asked for. So the facts drawn from your site, the draft built from them, your old addresses and where each answer sits cover only the pages read, and are not complete; your site\'s scores come from a separate scoring of it.';
  assert.equal(readingNote(run), note);
  // Before the summary, in the report and on the page.
  assert.ok(md.indexOf(`**Read this first.** ${note}`) > 0 && md.indexOf(`**Read this first.**`) < md.indexOf('**In short.**'), md);
  const html = renderPage({ run, answers: ans, facts: {} });
  assert.match(firstScreen(html), /<p class="caveat" role="note"><strong>Read this first\.<\/strong> The reading of your site stopped at its time limit of 180 min, after 8 pages, with 12 more addresses/);
  // The addresses never asked for are not counted as dead.
  assert.match(md, /and 3 that were already dead get the "not found" page, as do 12 that the reading stopped before asking for, until a full reading places them\./);
  assert.match(html, /and 3 that were already dead get the "not found" page; 12 that the reading stopped before asking for get it too, until a full reading places them\./);
  // The page's numbers are still all the report's.
  const numbersIn = (s) => new Set(s.match(/\d+(?:\.\d+)?/g) || []);
  const known = numbersIn(`${md} Mill Lane Surveys`);
  const strays = [...numbersIn(html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' '))].filter((n) => !known.has(n));
  assert.deepEqual(strays, []);
  // A cap on pages, said as such.
  assert.match(readingNote(invented({ pagesRead: 50, cut: { by: 'pages', maxPages: 50, unread: 1 } })), /stopped at its cap of 50 pages, after 50 pages, with 1 more address it knew of not yet asked for\./);
});

test('a refused first redirect with pages still read: both reports name it, where it pointed and how much was read', () => {
  const run = invented({ pagesRead: 5, refused: { from: 'https://old.example/', to: 'http://old.example/home', status: 302, code: 'https-to-http', why: 'it leaves https for plain http' } });
  const md = renderReport({ run, answers: ans, old: {}, draft: {}, facts: {} });
  assert.match(md, /\*\*Read this first\.\*\* Your address https:\/\/old\.example\/ sends visitors on to http:\/\/old\.example\/home \(a 302 redirect\)\. We did not follow it, as it leaves https for plain http, so we read only what answers on https:\/\/old\.example itself: 5 pages\. So the facts/);
  assert.match(firstScreen(renderPage({ run, answers: ans, facts: {} })), /Your address https:\/\/old\.example\/ sends visitors on to http:\/\/old\.example\/home \(a 302 redirect\)/);
  // A whole reading, and a run saved before readings recorded their limits, say nothing of the kind.
  for (const limits of [{ pagesRead: 30 }, undefined]) {
    const whole = invented(limits);
    assert.equal(readingNote(whole), '');
    assert.doesNotMatch(renderReport({ run: whole, answers: ans, old: {}, draft: {}, facts: {} }), /Read this first/);
    assert.doesNotMatch(renderPage({ run: whole, answers: ans, facts: {} }), /class="caveat"/);
  }
});

test('the whole command on a reading cut by its time limit: the report says so, and its counts are the reading\'s own', { skip: chromium ? false : 'Playwright is not installed here' }, async () => {
  const out = path.join(tmp, 'cut');
  const { run, report } = await prospectReport({ address: `${old.url}/`, out, chromium, delayMs: 0, maxMs: 60_000, crawlWith: { now: clock() }, runs: 1, speedPages: 1 });
  const crawl = JSON.parse(fs.readFileSync(path.join(out, 'reading', 'crawl.json'), 'utf8'));
  assert.equal(crawl.timedOut, true);
  const read = crawl.addresses.filter((a) => a.status === 200 && Array.isArray(a.blocks)).length;
  assert.ok(read > 0 && crawl.unread > 0);
  assert.deepEqual(run.reading.limits.cut, { by: 'time', limitMs: 60_000, maxPages: 3000, unread: crawl.unread, ms: crawl.ms });
  assert.match(report, new RegExp(`\\*\\*Read this first\\.\\*\\* The reading of your site stopped at its time limit of 60 s, after ${read} pages, with ${crawl.unread} more addresses it knew of not yet asked for\\.`));
  // The addresses it knew of but never asked for: none is called dead.
  const map = JSON.parse(fs.readFileSync(path.join(out, 'map.json'), 'utf8'));
  const unasked = map.addresses.filter((a) => a.unasked);
  assert.ok(unasked.length > 0);
  assert.equal(map.counts.unasked, unasked.filter((a) => ['gone', 'unruled'].includes(a.category)).length);
  for (const a of unasked) assert.match(a.gone, /the reading stopped before asking for it/);
  assert.match(report, new RegExp(`as ${map.counts.unasked === 1 ? 'does' : 'do'} ${map.counts.unasked} that the reading stopped before asking for`));
  const html = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
  assert.match(firstScreen(html), /<strong>Read this first\.<\/strong> The reading of your site stopped at its time limit of 60 s/);
});
