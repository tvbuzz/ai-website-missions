// An article, or a case study, may name the person who wrote it. Its author line names a person
// of site.json by id, or writes the person out (name, and optionally job_title, url and
// same_as), as an expert's article from outside the site arrives. With it, the schema data
// credits that Person, under one id for the same person on every page, and the page shows the
// byline. Without it, the article stays the business's, exactly as before: no name is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, extractJsonLd } from '../core/index.js';
import { personId } from '../core/foundation/authors.js';
import { sample, minimal, tmp, read, copyOf, built } from './helpers.js';

const graphOf = (b, file) => extractJsonLd(read(b, file)).map((t) => JSON.parse(t)).flatMap((g) => g['@graph'] || [g]);
const articleNode = (g) => g.find((n) => n['@type'] === 'BlogPosting' || n['@type'] === 'Article');
const fileOf = (b, kind, slug) => b.manifest.pages.find((p) => p.kind === kind && p.file.includes(slug)).file;
const build = (dir, options = {}) => buildSite({ siteDir: dir, outDir: tmp('authors'), quiet: true, ...options });

const till = 'content/articles/counting-the-till.md';
// An invented expert, as an expert's article would carry them.
const expert = ['author:', '  name: Dana Whitfield', '  job_title: Head of retail research', '  url: https://dana-whitfield.example/', '  same_as:', '    - https://profiles.example/dana-whitfield'].join('\n');
const withAuthor = (t, lines) => t.replace(/^author: .*$/m, lines);

test('an article whose author line writes a person out credits that person, in its data and on its page', async () => {
  const dir = copyOf(minimal, (edit) => edit(till, (t) => withAuthor(t, expert)));
  const b = await build(dir);
  const file = fileOf(b, 'article', 'counting-the-till');
  const g = graphOf(b, file);
  const id = 'https://tidewater.example/#person-dana-whitfield';
  assert.deepEqual(articleNode(g).author, { '@id': id });
  const person = g.find((n) => n['@id'] === id);
  assert.equal(person['@type'], 'Person');
  assert.equal(person.name, 'Dana Whitfield');
  assert.equal(person.jobTitle, 'Head of retail research');
  assert.equal(person.url, 'https://dana-whitfield.example/');
  assert.deepEqual(person.sameAs, ['https://profiles.example/dana-whitfield']);
  assert.equal(person.worksFor, undefined, 'no employer is stated that nobody gave');
  const page = read(b, file);
  assert.match(page, /class="byline">Written by <strong><a href="https:\/\/dana-whitfield\.example\/" rel="author">Dana Whitfield<\/a><\/strong>, Head of retail research/);
  const feed = JSON.parse(fs.readFileSync(path.join(b.pub, 'feed.json'), 'utf8'));
  assert.deepEqual(feed.items[0].authors, [{ name: 'Dana Whitfield', url: 'https://dana-whitfield.example/' }]);
  assert.match(fs.readFileSync(path.join(b.pub, 'feed.xml'), 'utf8'), /<dc:creator>Dana Whitfield<\/dc:creator>/);
});

test('an article with no author line, or "team", stays the business\'s, as before', async () => {
  for (const change of [(t) => t, (t) => t.replace(/^author: .*\n/m, '')]) {
    const dir = copyOf(minimal, (edit) => edit(till, change));
    const b = await build(dir);
    const file = fileOf(b, 'article', 'counting-the-till');
    const g = graphOf(b, file);
    assert.deepEqual(articleNode(g).author, { '@id': 'https://tidewater.example/#org' });
    assert.equal(g.filter((n) => n['@type'] === 'Person').length, 0, 'no person is made up');
    assert.match(read(b, file), /class="byline">Written by <strong>[^<]+<\/strong> ·/);
  }
  // A site with an editorial team credits the team, as before.
  const dir = copyOf(sample, (edit) => edit('content/articles/half-hourly-meter-data.md', (t) => t.replace(/^author: .*$/m, 'author: team')));
  const t = await build(dir);
  assert.deepEqual(articleNode(graphOf(t, fileOf(t, 'article', 'half-hourly-meter-data'))).author, { '@id': 'https://larkfield.example/#team' });
});

test('one person on several articles is one node, the same on every page, with every profile they were given', async () => {
  const second = till.replace('counting-the-till', 'closing-the-month');
  const dir = copyOf(minimal, (edit, root) => {
    edit(till, (t) => withAuthor(t, expert));
    const text = fs.readFileSync(path.join(root, till), 'utf8')
      .replace(/^title: .*$/m, 'title: "Closing the month"').replace(/^date: .*$/m, 'date: "2026-10-01"').replace(/^updated: .*$/m, 'updated: "2026-10-05"')
      .replace(/^author:[\s\S]*?(?=^---)/m, ['author:', '  name: dana whitfield', '  same_as:', '    - https://other.example/dana'].join('\n') + '\n');
    fs.writeFileSync(path.join(root, second), text);
  });
  const b = await build(dir);
  const people = ['counting-the-till', 'closing-the-month'].map((slug) => graphOf(b, fileOf(b, 'article', slug)).find((n) => n['@type'] === 'Person'));
  assert.equal(people[0]['@id'], 'https://tidewater.example/#person-dana-whitfield');
  assert.deepEqual(people[0], people[1], 'the same node on both pages');
  assert.deepEqual(people[0].sameAs, ['https://profiles.example/dana-whitfield', 'https://other.example/dana']);
  assert.equal(people[0].jobTitle, 'Head of retail research', 'a title given once is kept');
  assert.equal(people[0].name, 'dana whitfield', 'the name as the newest article writes it');
});

test('a name written out that is a person of site.json is that person, as site.json gives them', async () => {
  const file = 'content/articles/half-hourly-meter-data.md';
  const dir = copyOf(sample, (edit) => edit(file, (t) => withAuthor(t, 'author:\n  name: Priya Raman\n  url: https://priya.example/')));
  const b = await build(dir);
  const g = graphOf(b, fileOf(b, 'article', 'half-hourly-meter-data'));
  assert.deepEqual(articleNode(g).author, { '@id': 'https://larkfield.example/#person-priya-raman' });
  assert.equal(g.find((n) => n['@id'] === 'https://larkfield.example/#person-priya-raman').url, 'https://larkfield.example/about/');
  assert.ok(b.warnings.some((w) => w.includes(file) && w.includes('a url') && w.includes('site.json')), b.warnings.join(' | '));
  // A person site.json leaves out of a build to publish (to_confirm) signs nothing in it: the team does.
  const waiting = copyOf(sample, (edit) => {
    edit(file, (t) => withAuthor(t, 'author:\n  name: Priya Raman'));
    edit('site.json', (s) => { s.people.find((p) => p.id === 'priya-raman').to_confirm = true; });
  });
  const pub = await build(waiting);
  const page = fileOf(pub, 'article', 'half-hourly-meter-data');
  assert.deepEqual(articleNode(graphOf(pub, page)).author, { '@id': 'https://larkfield.example/#team' });
  assert.doesNotMatch(read(pub, page), /Priya/);
});

test('a case study credits the person its author line names, and the business without one', async () => {
  const b = await built(sample);
  const file = fileOf(b, 'case_study', 'business-park-heating');
  const g = graphOf(b, file);
  assert.deepEqual(articleNode(g).author, { '@id': 'https://larkfield.example/#person-tom-akerele' });
  assert.ok(g.some((n) => n['@id'] === 'https://larkfield.example/#person-tom-akerele' && n['@type'] === 'Person'));
  assert.match(read(b, file), /class="byline">Written by <strong><a href="\/about\/" rel="author"[^>]*>Tom Akerele<\/a><\/strong>, Lead energy assessor/);
  const dir = copyOf(sample, (edit) => edit('content/pages/case-studies/business-park-heating.md', (t) => t.replace(/^author: .*\n/m, '')));
  const t = await build(dir);
  const plain = graphOf(t, file);
  assert.deepEqual(articleNode(plain).author, { '@id': 'https://larkfield.example/#org' });
  assert.equal(plain.filter((n) => n['@type'] === 'Person').length, 0);
  assert.doesNotMatch(read(t, file), /class="byline"/);
});

test('an author line is checked: a known id, a name, full https addresses, and on an article or a case study alone', async () => {
  const cases = [
    [till, (t) => withAuthor(t, 'author: someone-else'), /site\.json has no person "someone-else" \(author\)/],
    [till, (t) => withAuthor(t, 'author:\n  job_title: Analyst'), /"author" needs "name"/],
    [till, (t) => withAuthor(t, 'author:\n  name: Dana Whitfield\n  url: http://dana.example/'), /"url" is "http:\/\/dana\.example\/", and must be a full address that starts with https:\/\//],
    [till, (t) => withAuthor(t, 'author:\n  name: Dana Whitfield\n  same_as: https://dana.example/'), /"same_as" must be a list/],
    [till, (t) => withAuthor(t, 'author:\n  name: Dana Whitfield\n  email: dana@example.com'), /has a field it does not take: "email"/],
    ['content/pages/about.md', (t) => t.replace(/^updated:/m, 'author: team\nupdated:'), /"author" is read on a case study alone/],
  ];
  for (const [file, change, want] of cases) {
    const dir = copyOf(minimal, (edit) => edit(file, change));
    await assert.rejects(build(dir), want, String(want));
  }
});

test('a person\'s id is their name in small letters, the same however it is capitalised or accented', () => {
  assert.equal(personId('Dana Whitfield'), 'dana-whitfield');
  assert.equal(personId('  DANA   whitfield '), 'dana-whitfield');
  assert.equal(personId('Zoë O\'Brien-Ngata'), 'zoe-o-brien-ngata');
  assert.match(personId('李明'), /^p-[0-9a-f]{10}$/);
  assert.equal(personId('李明'), personId('李明'));
});

test('a case study that a build leaves out speaks for nobody: its author\'s page and profiles reach no page of that build', async () => {
  // An invented guest writes one article, and also the case study that waits for its client's yes.
  const guest = (more) => ['author:', '  name: Maren Holt', ...more].join('\n');
  const dir = copyOf(sample, (edit) => {
    edit('content/articles/half-hourly-meter-data.md', (t) => withAuthor(t, guest([])));
    edit('content/pages/case-studies/print-works-roof.md', (t) => withAuthor(t, guest(['  url: https://maren-holt.example/', '  same_as:', '    - https://profiles.example/maren-holt'])));
  });
  const all = (b) => fs.readdirSync(b.pub, { recursive: true }).filter((f) => /\.(html|xml|json|txt)$/.test(f)).map((f) => fs.readFileSync(path.join(b.pub, f), 'utf8')).join('\n');
  const pub = await build(dir);
  assert.ok(!pub.manifest.pages.some((p) => p.path === '/case-studies/print-works-roof/'), 'the case study waits, so it is left out');
  const file = fileOf(pub, 'article', 'half-hourly-meter-data');
  const person = graphOf(pub, file).find((n) => n['@id'] === 'https://larkfield.example/#person-maren-holt');
  assert.equal(person.name, 'Maren Holt');
  assert.deepEqual([person.url, person.sameAs], [undefined, undefined], 'only what the article itself says of her');
  assert.doesNotMatch(all(pub), /maren-holt\.example|profiles\.example\/maren-holt/);
  // A draft shows the waiting case study, marked, and with it what it says of her.
  const draft = await build(dir, { draft: true });
  const drafted = graphOf(draft, fileOf(draft, 'article', 'half-hourly-meter-data')).find((n) => n['@id'] === 'https://larkfield.example/#person-maren-holt');
  assert.equal(drafted.url, 'https://maren-holt.example/');
});

test('two people whose names share only a title, in Latin letters, are two people with two ids', async () => {
  for (const [one, two] of [['Dr. 李明', 'Dr. 王芳'], ['Иван Петров, PhD', 'Анна Смирнова, PhD']]) {
    assert.notEqual(personId(one), personId(two));
    assert.match(personId(one), /^[a-z]+-[0-9a-f]{10}$/);
  }
  // The same name written with other spacing or stops is still one person.
  assert.equal(personId('Dr. 李明'), personId('dr 李明'));
  // Two articles of the sample, one by each.
  const dir = copyOf(sample, (edit) => {
    edit('content/articles/half-hourly-meter-data.md', (t) => withAuthor(t, 'author:\n  name: Dr. 李明'));
    edit('content/articles/heat-pumps-for-small-offices.md', (t) => withAuthor(t, 'author:\n  name: Dr. 王芳'));
  });
  const b = await build(dir);
  const byOf = (slug) => { const g = graphOf(b, fileOf(b, 'article', slug)); return g.find((n) => n['@id'] === articleNode(g).author['@id']); };
  const [li, wang] = [byOf('half-hourly-meter-data'), byOf('heat-pumps-for-small-offices')];
  assert.deepEqual([li.name, wang.name], ['Dr. 李明', 'Dr. 王芳']);
  assert.notEqual(li['@id'], wang['@id']);
  assert.match(read(b, fileOf(b, 'article', 'heat-pumps-for-small-offices')), /Written by <strong>Dr\. 王芳<\/strong>/);
  assert.ok(!b.warnings.some((w) => /take one id/.test(w)), b.warnings.join(' | '));
});
