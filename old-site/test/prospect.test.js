// The prospect report, on the invented old site: where the answers to the buyer questions sit on
// the old site and on the draft rebuild, checked against what the pages hold; a copy of the
// draft with its words taken out must lose every answer; and the whole command, from the
// address to the report, whose every figure must be the run's own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serveLegacySite } from './fixtures/legacy-site.js';
import { crawlSite } from '../src/crawl.js';
import { draftFacts } from '../src/facts.js';
import { writeSampleSite } from '../src/sample.js';
import { whereAnswersSit, oldPages, builtPages, norm } from '../src/answers.js';
import { prospectReport } from '../src/prospect.js';
import { buildSite } from '../../core/build.js';

let old, crawl, facts, draft, answers;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-test-'));
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* the whole-command test is skipped */ }

before(async () => {
  old = await serveLegacySite();
  crawl = await crawlSite({ start: `${old.url}/`, delayMs: 0 });
  facts = draftFacts(crawl);
  const site = path.join(tmp, 'site');
  writeSampleSite(site, { facts, crawl, origin: 'https://old-site.example' });
  await buildSite({ siteDir: site, outDir: path.join(tmp, 'built'), draft: true, quiet: true });
  draft = builtPages(path.join(tmp, 'built', 'public'), 'https://old-site.example');
  answers = whereAnswersSit({ facts, crawl, old: oldPages(crawl, null), draft });
});
after(async () => { await old?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const row = (id) => answers.rows.find((r) => r.id === id);

test('each answer is placed where the pages hold it, on both sites', () => {
  // The old site gives its prices on a page of their own, the draft on its home page and assistant file.
  assert.equal(row('pricing').old.place, 'deeper');
  assert.ok(row('pricing').old.where.includes('/prices.html'), JSON.stringify(row('pricing').old));
  assert.equal(row('pricing').draft.place, 'front');
  // Its footer, on every page, gives the town, the email address and the telephone number.
  assert.equal(row('where').old.place, 'front');
  assert.equal(row('contact').old.place, 'front');
  assert.equal(row('contact').old.factsFound, 2);
  // The people: on the team page only, on both.
  assert.equal(row('people').old.place, 'deeper');
  assert.ok(row('people').old.where.includes('/team.php'));
  // Nothing drawn, nothing looked for: who it is for, what sets it apart.
  for (const id of ['who-for', 'different']) assert.equal(row(id).old.place, 'unknown');
  // The questions a site should not answer are left to a real assistant.
  assert.deepEqual(answers.leftOut, ['not-guarantee', 'not-financing', 'not-hours']);
  // Every answer looked for is a fact drawn from the old site, and shown as unconfirmed.
  for (const r of answers.rows) for (const f of r.facts) if (f.pointer !== 'newest article') assert.equal(f.unconfirmed, true);
  assert.equal(answers.newest.title, 'Survey levels explained');
  const t = answers.totals;
  assert.equal(t.old.front + t.old.deeper + t.old.none + t.old.unknown, answers.asked);
});

test('the check finds a fact only where its words are: a copy of the draft with its words taken out finds none', () => {
  const filler = (text) => text.replace(/[\p{L}\p{N}]+/gu, 'lorem');
  const stripped = { front: draft.front.map((p) => ({ ...p, text: filler(p.text) })), pages: draft.pages.map((p) => ({ ...p, text: filler(p.text) })) };
  const out = whereAnswersSit({ facts, crawl, old: oldPages(crawl, null), draft: stripped });
  for (const r of out.rows) assert.ok(['none', 'unknown'].includes(r.draft.place), `${r.id} was found on the stripped draft: ${JSON.stringify(r.draft)}`);
  // And one fact taken out of the home page alone moves its answer deeper, not away.
  const email = 'info@pellowbrook-surveyors.example';
  const phone = /0?1632[\s().-]*960[\s().-]*418|\+?44\s*1632\s*960\s*418/g;
  const noFront = { front: draft.front.map((p) => ({ ...p, text: p.text.split(email).join(' ').replace(phone, ' ') })), pages: draft.pages };
  const moved = whereAnswersSit({ facts, crawl, old: oldPages(crawl, null), draft: noFront }).rows.find((r) => r.id === 'contact');
  assert.equal(moved.draft.place, 'deeper', JSON.stringify(moved.draft));
});

test('the reader normalises as both sites need: case, punctuation and joined figures', () => {
  assert.equal(norm('37%of Revenue — typically'), '37 of revenue typically');
  assert.equal(norm('From £450; Building'), 'from 450 building');
});

test('the whole command: from the address to a report whose every figure is the run\'s own', { skip: chromium ? false : 'Playwright is not installed here' }, async () => {
  const out = path.join(tmp, 'run');
  const { run, report } = await prospectReport({ address: `${old.url}/`, out, chromium, delayMs: 0, runs: 1, speedPages: 1 });
  for (const f of ['report.md', 'run.json', 'facts.json', 'map.json', 'answers.json', 'scorecard-old.json', 'scorecard-draft.json', 'scorecard.md', '_redirects']) assert.ok(fs.existsSync(path.join(out, f)), `${f} is missing`);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  const [o] = JSON.parse(fs.readFileSync(path.join(out, 'scorecard-old.json'), 'utf8'));
  const [d] = JSON.parse(fs.readFileSync(path.join(out, 'scorecard-draft.json'), 'utf8'));
  const map = JSON.parse(fs.readFileSync(path.join(out, 'map.json'), 'utf8'));
  // The score table, row by row, against the scorecards' own files.
  for (const [k, name] of [['speed', 'Speed'], ['schema', 'Schema'], ['feeds', 'Feeds'], ['links', 'Links'], ['basics', 'Page basics']]) {
    const line = report.split('\n').find((l) => l.startsWith(`| ${name} |`));
    assert.ok(line.startsWith(`| ${name} | ${o.scores[k]} | ${d.scores[k]} |`), `${name}: ${line}`);
  }
  // The draft is locked, and the report says what the lock costs, from the scorecard's own count.
  assert.equal(d.draft, true);
  assert.match(report, new RegExp(`${d.links.draftGatePoints} of the ${100 - d.scores.links} points lost are the draft's lock`));
  // The addresses, from the map.
  const own = map.counts.same + map.counts.page;
  assert.match(report, new RegExp(`${own} of your ${map.counts.addresses} old addresses`));
  assert.match(report, new RegExp(`${map.checks.ok} of ${map.checks.asked} answered as planned`));
  assert.equal(map.checks.ok, map.checks.asked);
  // Both sites were served on this machine: no word of a network between them.
  assert.doesNotMatch(report, /over the internet/);
  // The time, from the address to the report, is the run's own and covers every step.
  assert.equal(saved.reading.reused, false);
  assert.ok(run.ms >= saved.steps.reduce((n, s) => n + s.ms, 0));
  assert.match(report, /From your address to this report took/);

  // From the same reading and the old site's saved scores: nothing is read again, and the report says so.
  const again = path.join(tmp, 'again');
  const second = await prospectReport({ address: `${old.url}/`, out: again, chromium, reading: path.join(out, 'reading'), oldScores: path.join(out, 'scorecard-old.json'), runs: 1, speedPages: 1 });
  assert.equal(second.run.reading.reused, true);
  assert.deepEqual(second.run.scores.old, run.scores.old);
  assert.match(second.report, /not repeated for this report/);
  assert.match(second.report, /From that reading to this report took/);
});
