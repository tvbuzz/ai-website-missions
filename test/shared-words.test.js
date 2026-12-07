// No two pages a search engine may list carry the same title or description by the build's own
// doing, and where the site's words make two alike, the build says which pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sample, built, read, copyOf } from './helpers.js';
import { sharedWords } from '../core/build.js';
import { headFacts } from '../core/foundation/head-rules.js';

const titleOf = (h) => headFacts(h).titles[0];
const descriptionOf = (h) => headFacts(h).metas.find((m) => m.name === 'description')?.content;
const listed = (b) => b.manifest.pages.filter((p) => p.indexed && p.kind !== 'notfound' && p.kind !== 'thanks');

test('a topic page\'s title says it lists articles; its heading stays the topic\'s name', async () => {
  const b = await built(sample);
  const topics = b.manifest.pages.filter((p) => p.kind === 'topic');
  assert.ok(topics.length >= 2);
  for (const t of topics) {
    const page = read(b, t.file);
    const name = b.site.topics.find((x) => x.path === t.path).name;
    assert.equal(titleOf(page), `All articles on ${name} | ${b.site.name}`);
    assert.match(page, new RegExp(`<h1>${name}</h1>`));
  }
});

test('a topic named as another page is named, in the tab, apart from it', async () => {
  // The sample's topic "Retrofit" and a service page given the same title: before, both were "Retrofit | <site>".
  const dir = copyOf(sample, (edit) => edit('content/pages/retrofit-plan.md', (s) => s.replace(/^title: .*$/m, 'title: "Retrofit"')));
  const b = await built(dir);
  const titles = listed(b).map((p) => titleOf(read(b, p.file)));
  assert.ok(titles.includes(`Retrofit | ${b.site.name}`));
  assert.equal(new Set(titles).size, titles.length, `titles repeat: ${titles.join(' / ')}`);
  assert.ok(!b.warnings.some((w) => /share the title/.test(w)), b.warnings.filter((w) => /share/.test(w)).join('\n'));
});

test('a later page of the article list says which page it is in its description', async () => {
  const b = await built(sample);
  const pages = b.manifest.pages.filter((p) => p.kind === 'listing');
  assert.ok(pages.length >= 2, 'the sample lists its articles on more than one page');
  const descriptions = pages.map((p) => descriptionOf(read(b, p.file)));
  assert.equal(new Set(descriptions).size, descriptions.length);
  assert.equal(descriptions[0], b.site.articles.description);
  assert.equal(descriptions[1], `Page 2 of ${pages.length}. ${b.site.articles.description}`);
});

test('a later page keeps the list\'s own description where the page number would make it too long', async () => {
  const long = 'A list description of exactly the kind that runs long, so that adding the page number in front of it would take it past what a search result shows in full, as it would here.';
  const dir = copyOf(sample, (edit) => edit('site.json', (s) => { s.articles.description = long; }));
  const b = await built(dir);
  const second = b.manifest.pages.find((p) => p.kind === 'listing' && p.path.endsWith('/page/2/'));
  assert.equal(descriptionOf(read(b, second.file)), long);
  assert.ok(b.warnings.some((w) => w.includes('2 pages share the description') && w.includes(second.path)), 'the build says which pages share it');
});

test('the sample builds with no two listed pages alike, and says nothing of it', async () => {
  const b = await built(sample);
  const facts = listed(b).map((p) => ({ title: titleOf(read(b, p.file)), description: descriptionOf(read(b, p.file)) }));
  assert.equal(new Set(facts.map((f) => f.title)).size, facts.length);
  assert.equal(new Set(facts.map((f) => f.description)).size, facts.length);
  assert.ok(!b.warnings.some((w) => /pages share the/.test(w)));
});

test('the note names each group of pages that share words, and leaves out pages no search engine lists', () => {
  const site = { name: 'Example' };
  const page = (path, title, description, more = {}) => ({ path, kind: 'page', title, description, noindex: false, source: {}, ...more });
  const notes = sharedWords([
    page('/a/', 'Pricing', 'One description for both of these pages, word for word.'),
    page('/b/', 'Pricing', 'One description for both of these pages, word for word.'),
    page('/c/', 'Other', 'A description of its own.'),
    page('/thanks/', 'Thanks', 'A description of its own.', { kind: 'thanks', noindex: true }),
    page('/hidden/', 'Other', 'Hidden too.', { source: { noindex: true } }),
  ], site);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /^2 pages share the title "Pricing \| Example" \(\/a\/, \/b\/\)/);
  assert.match(notes[1], /^2 pages share the description "One description/);
  assert.ok(!notes.join(' ').includes('/thanks/') && !notes.join(' ').includes('/hidden/'));
});
