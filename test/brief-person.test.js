// The brief may name one person the client wants the site to name (company.person: the founder
// or the lead expert), and the company's own pages elsewhere (company.profiles). The person is a
// person of the site, as the settings' people are; where the client said so, they sign every
// article that names no author. The profiles are the organisation's sameAs. A brief that names
// nobody gives nobody: no person is ever made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite, extractJsonLd, BuildError } from '../core/index.js';
import { sample, minimal, tmp, read, copyOf } from './helpers.js';
import { briefPersonOf, authorOf } from '../core/foundation/authors.js';

const graphOf = (b, file) => extractJsonLd(read(b, file)).map((t) => JSON.parse(t)).flatMap((g) => g['@graph'] || [g]);
const articleNode = (g) => g.find((n) => n['@type'] === 'BlogPosting');
const fileOf = (b, kind, slug = '') => b.manifest.pages.find((p) => p.kind === kind && p.file.includes(slug)).file;
const build = (dir, options = {}) => buildSite({ siteDir: dir, outDir: tmp('brief-person'), quiet: true, ...options });
const till = 'content/articles/counting-the-till.md';
const noAuthorLine = (t) => t.replace(/^author: .*\n/m, '');
// An invented person, as a client's own people would give them.
const maya = { name: 'Maya Okafor', job_title: 'Founder', profiles: ['https://profiles.example/maya-okafor'] };
const withPerson = (person, extra = {}) => (b) => ({ ...b, company: { ...b.company, person, ...extra } });

test('the brief\'s profiles are the organisation\'s sameAs, after the settings\' own, once each', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit('brief.json', (b) => ({ ...b, company: { ...b.company, profiles: ['https://profiles.example/tidewater', 'https://register.example/tidewater'] } }));
    edit('site.json', (s) => ({ ...s, organization: { ...s.organization, same_as: ['https://register.example/tidewater'] } }));
  });
  const b = await build(dir);
  for (const file of [fileOf(b, 'home'), fileOf(b, 'article', 'counting-the-till')]) {
    const org = graphOf(b, file).find((n) => n['@type'] === 'Organization');
    assert.deepEqual(org.sameAs, ['https://register.example/tidewater', 'https://profiles.example/tidewater']);
  }
});

test('a brief with no profiles states none, as before', async () => {
  const b = await build(minimal);
  assert.equal(graphOf(b, fileOf(b, 'home')).find((n) => n['@type'] === 'Organization').sameAs, undefined);
});

test('the brief\'s person who signs the articles is the author of an article that names none, with a profile', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit('brief.json', withPerson({ ...maya, signs_articles: true }));
    edit(till, noAuthorLine);
  });
  const b = await build(dir);
  const g = graphOf(b, fileOf(b, 'article', 'counting-the-till'));
  const id = 'https://tidewater.example/#person-maya-okafor';
  assert.deepEqual(articleNode(g).author, { '@id': id });
  const person = g.find((n) => n['@id'] === id);
  assert.equal(person['@type'], 'Person');
  assert.equal(person.name, 'Maya Okafor');
  assert.equal(person.jobTitle, 'Founder');
  assert.deepEqual(person.sameAs, ['https://profiles.example/maya-okafor']);
  assert.equal(person.url, 'https://tidewater.example/about/', 'their page is the about page, as for every person of the site');
  assert.deepEqual(person.worksFor, { '@id': 'https://tidewater.example/#org' });
  assert.match(read(b, fileOf(b, 'article', 'counting-the-till')), /class="byline">Written by <strong><a href="\/about\/" rel="author"[^>]*>Maya Okafor<\/a><\/strong>, Founder/);
  // The about page names them too.
  const about = graphOf(b, fileOf(b, 'about'));
  assert.ok(about.some((n) => n['@id'] === id && n.name === 'Maya Okafor'));
});

test('an article that names its author, or "team", keeps it: the brief\'s person signs only what names nobody', async () => {
  const dir = copyOf(minimal, (edit) => edit('brief.json', withPerson({ ...maya, signs_articles: true })));
  const b = await build(dir);
  assert.deepEqual(articleNode(graphOf(b, fileOf(b, 'article', 'counting-the-till'))).author, { '@id': 'https://tidewater.example/#org' });
});

test('a person the client did not say signs the articles is named on the site, and signs nothing', async () => {
  for (const person of [maya, { ...maya, signs_articles: false }]) {
    const dir = copyOf(minimal, (edit) => { edit('brief.json', withPerson(person)); edit(till, noAuthorLine); });
    const b = await build(dir);
    assert.deepEqual(articleNode(graphOf(b, fileOf(b, 'article', 'counting-the-till'))).author, { '@id': 'https://tidewater.example/#org' });
    assert.ok(graphOf(b, fileOf(b, 'about')).some((n) => n['@type'] === 'Person' && n.name === 'Maya Okafor'));
  }
});

test('a person the settings already list stands as the settings give them, once', async () => {
  // The sample's settings name Priya Raman, Managing director. The brief names her with another title.
  const dir = copyOf(sample, (edit) => {
    edit('brief.json', withPerson({ name: 'priya  raman', job_title: 'Founder', profiles: ['https://profiles.example/priya'], signs_articles: true }));
    edit('content/articles/half-hourly-meter-data.md', noAuthorLine);
  });
  const b = await build(dir, { direction: 'd1' });
  const g = graphOf(b, fileOf(b, 'article', 'half-hourly-meter-data'));
  assert.deepEqual(articleNode(g).author, { '@id': 'https://larkfield.example/#person-priya-raman' });
  const people = graphOf(b, fileOf(b, 'about')).filter((n) => n['@type'] === 'Person');
  assert.equal(people.filter((n) => /priya/i.test(n.name)).length, 1);
  assert.equal(people.find((n) => /priya/i.test(n.name)).jobTitle, 'Managing director');
});

test('a brief\'s person whose id is another person\'s of the settings stops the build, said', async () => {
  const dir = copyOf(minimal, (edit) => {
    edit('brief.json', withPerson(maya));
    edit('site.json', (s) => ({ ...s, people: [{ id: 'maya-okafor', name: 'Maya Okafor-Lind', job_title: 'Bookkeeper' }] }));
  });
  await assert.rejects(build(dir), (e) => e instanceof BuildError && /brief's person Maya Okafor would take the id "maya-okafor"/.test(e.message));
});

test('the brief\'s format takes a person with a name and a job, and https profiles only', async () => {
  for (const [person, why] of [[{ name: 'Maya Okafor' }, /job_title/], [{ ...maya, profiles: ['http://profiles.example/maya'] }, /profiles/], [{ ...maya, email: 'maya@tidewater.example' }, /additional|email/i]]) {
    const dir = copyOf(minimal, (edit) => edit('brief.json', withPerson(person)));
    await assert.rejects(build(dir), (e) => e instanceof BuildError && why.test(e.message), JSON.stringify(person));
  }
});

test('a brief that names nobody gives no person anywhere', async () => {
  const dir = copyOf(minimal, (edit) => edit(till, noAuthorLine));
  const b = await build(dir);
  for (const p of b.manifest.pages) assert.equal(graphOf(b, p.file).filter((n) => n['@type'] === 'Person').length, 0, p.file);
});

test('the rule site control asks too: who the brief\'s person is, and who signs an article', () => {
  const settings = { people: [{ id: 'kit-osei', name: 'Kit Osei', job_title: 'Bookkeeper' }] };
  const brief = (person) => ({ company: { name: 'Tidewater', person } });
  assert.equal(briefPersonOf(brief(undefined), settings), null);
  const b = briefPersonOf(brief({ ...maya, signs_articles: true }), settings);
  assert.deepEqual(b, { person: { id: 'maya-okafor', name: 'Maya Okafor', job_title: 'Founder', same_as: ['https://profiles.example/maya-okafor'], from_brief: true }, listed: false, signs: true });
  assert.equal(settings.people.length, 1, 'nothing is changed');
  assert.deepEqual(briefPersonOf(brief({ name: 'kit  OSEI', job_title: 'Founder' }), settings), { person: settings.people[0], listed: true, signs: false });
  assert.equal(briefPersonOf(brief(maya), { people: [{ id: 'maya-okafor', name: 'Maya Okafor-Lind', job_title: 'Bookkeeper' }] }).clash.name, 'Maya Okafor-Lind');
  assert.equal(authorOf({}, 'maya-okafor'), 'maya-okafor');
  assert.equal(authorOf({ author: 'team' }, 'maya-okafor'), 'team');
  assert.equal(authorOf({ author: 'kit-osei' }, 'maya-okafor'), 'kit-osei');
  assert.equal(authorOf({ yomli: { id: 7 } }, 'maya-okafor'), undefined, 'an article from Yomli keeps its own');
  assert.equal(authorOf({}, null), undefined);
});
