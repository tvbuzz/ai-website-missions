// The facts the schema data needs that only the company can give: its pages elsewhere, the day
// each case study was first published, who wrote it, and who writes the articles. The build lists
// each one missing with what it costs on the schema score, and takes a case study's day and author
// from its line of the brief's proof, where the client gave them and the page gives none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, extractJsonLd } from '../core/index.js';
import { validate } from '../core/foundation/load.js';
import { scoreSchema, looksLikeArticle } from '../check/scorecard.js';
import { sample, tmp, read, copyOf } from './helpers.js';

const CASES = 'content/pages/case-studies';
const graphOf = (b, file) => extractJsonLd(read(b, file)).map((t) => JSON.parse(t)).flatMap((g) => g['@graph'] || [g]);
const build = (dir, draft = false) => buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true, draft });

// The sample with none of the four facts: no profiles, no day or author on a case study, and
// every article signed by the business.
const bare = (more) => copyOf(sample, (edit, dir) => {
  edit('brief.json', (b) => { delete b.company.profiles; delete b.company.person; });
  edit('site.json', (s) => { delete s.organization.same_as; });
  for (const f of fs.readdirSync(path.join(dir, CASES))) edit(`${CASES}/${f}`, (t) => t.replace(/^date: .*\n/m, '').replace(/^author: .*\n/m, ''));
  for (const f of fs.readdirSync(path.join(dir, 'content/articles'))) edit(`content/articles/${f}`, (t) => t.replace(/^author:\n(?: {2}.*\n)+/m, '').replace(/^author: .*\n/m, '').replace(/^reviewer: .*\n/m, ''));
  more?.(edit, dir);
});

// What a person who keeps the company's records gives, at the intake or at a review round.
const given = (edit) => edit('brief.json', (b) => {
  b.company.profiles = ['https://profiles.example/larkfield'];
  b.company.person = { name: 'Morgan Ashdown', job_title: 'Managing director', profiles: ['https://profiles.example/morgan-ashdown'], signs_articles: true };
  for (const p of b.proof.filter((x) => x.type === 'case_study')) {
    p.published = '2025-06-02';
    p.author = { name: 'Sam Okafor', job_title: 'Lead surveyor', profiles: ['https://profiles.example/sam-okafor'] };
  }
});

// The schema score as the scorecard gives it, read from the built files without a browser.
// The pages a crawler finds by links: not the 404 page, nor a thank-you page reached by a form.
const schemaScore = (b) => scoreSchema(b.manifest.pages.filter((p) => !['notfound', 'thanks'].includes(p.kind)).map((p) => {
  const jsonld = extractJsonLd(read(b, p.file));
  return { url: b.site.origin + p.path, path: p.path, isHome: p.path === '/', isArticle: looksLikeArticle({ path: p.path, jsonld }), jsonld };
})).score;

test('the sample lacks none of the facts only the company can give', async () => {
  for (const draft of [false, true]) {
    const b = await build(sample, draft);
    assert.deepEqual(b.schemaFacts.missing, [], JSON.stringify(b.schemaFacts));
    assert.deepEqual(b.manifest.schema_facts, b.schemaFacts);
  }
});

test('each missing fact is listed once, with its cost in points of the schema score', async () => {
  const b = await build(bare(), true);
  const f = b.schemaFacts;
  const share = 10 / f.article_pages;
  const of = (id) => f.missing.find((x) => x.id === id);
  assert.equal(of('profiles').cost, 3);
  for (const p of ['p8', 'p9']) {
    assert.equal(of(`case_study_date:${p}`).proof, p);
    assert.equal(of(`case_study_date:${p}`).cost, Math.round(share * 10) / 10);
    assert.equal(of(`case_study_author:${p}`).cost, Math.round(share * 10) / 10);
  }
  const articles = b.manifest.pages.filter((p) => p.kind === 'article').length;
  assert.equal(of('articles_writer').pages.length, articles);
  assert.equal(of('articles_writer').cost, Math.round(share * articles * 10) / 10);
  assert.equal(f.missing.length, 6);
});

test('the costs are what the scorecard gives back once the facts are given', async () => {
  const without = await build(bare(), true);
  const withFacts = await build(bare(given), true);
  const before = schemaScore(without);
  const after = schemaScore(withFacts);
  assert.deepEqual(withFacts.schemaFacts.missing, [], JSON.stringify(withFacts.schemaFacts.missing));
  assert.equal(after, 100);
  // The score is rounded, and shows 99 at most while anything is lost: the listed costs add up to
  // what was lost, within that rounding.
  assert.ok(Math.abs((100 - before) - without.schemaFacts.cost) <= 1, `lost ${100 - before}, listed ${without.schemaFacts.cost}`);
});

test("a case study takes its day and author from its line of the brief's proof", async () => {
  const b = await build(bare(given), true);
  const graph = graphOf(b, 'case-studies/business-park-heating/index.html');
  const a = graph.find((n) => n['@type'] === 'Article');
  assert.equal(a.datePublished.slice(0, 10), '2025-06-02');
  const person = graph.find((n) => n['@id'] === a.author['@id']);
  assert.equal(person['@type'], 'Person');
  assert.equal(person.name, 'Sam Okafor');
  assert.deepEqual(person.sameAs, ['https://profiles.example/sam-okafor']);
  // The articles: signed by the brief's person, who signs them.
  const art = b.manifest.pages.find((p) => p.kind === 'article');
  const post = graphOf(b, art.file).find((n) => /Article|BlogPosting/.test(n['@type']));
  assert.match(post.author['@id'], /morgan-ashdown/);
});

test("the page's own day and author win over the brief's", async () => {
  const dir = copyOf(sample, given);
  const b = await build(dir);
  const a = graphOf(b, 'case-studies/business-park-heating/index.html').find((n) => n['@type'] === 'Article');
  assert.equal(a.datePublished.slice(0, 10), '2026-11-19');
  assert.match(a.author['@id'], /tom-akerele/);
});

test("a day from the brief later than the page's last change stops the build, and says where it came from", async () => {
  const dir = bare((edit) => edit('brief.json', (b) => { b.proof.find((x) => x.id === 'p8').published = '2026-12-01'; }));
  await assert.rejects(build(dir), /earlier than the day the brief's proof line p8 gives/);
});

test("the brief's format takes a day and an author on a case study's line alone", async () => {
  const brief = JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8'));
  const ok = structuredClone(brief);
  Object.assign(ok.proof.find((x) => x.id === 'p8'), { published: '2025-06-02', author: { name: 'Sam Okafor' } });
  assert.deepEqual(validate('brief.schema.json', ok, 'brief.json'), []);
  for (const [field, value] of [['published', '2025-06-02'], ['author', { name: 'Sam Okafor' }]]) {
    const wrong = structuredClone(brief);
    wrong.proof.find((x) => x.id === 'p1')[field] = value;
    assert.ok(validate('brief.schema.json', wrong, 'brief.json').length, field);
  }
  const notADay = structuredClone(brief);
  notADay.proof.find((x) => x.id === 'p8').published = '2025-02-30';
  assert.ok(validate('brief.schema.json', notADay, 'brief.json').length);
  const told = structuredClone(brief);
  told.approval = { ...told.approval, facts_not_given: [{ fact: 'case_study_date', proof: 'p8', by: 's1', at: '2026-12-01', round: 1 }] };
  assert.deepEqual(validate('brief.schema.json', told, 'brief.json'), []);
});
