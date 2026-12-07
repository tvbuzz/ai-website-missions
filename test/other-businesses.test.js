// What a business that is not a consultancy needs of the core, found by building three invented
// ones end to end (a restaurant, a firm of solicitors, a software product): the schema data names
// the kind of business; a business that people come to says when it is open, in its schema data
// and on every page; and an offer known only by its name is not said twice. Every company here
// is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { validateGraph } from '../core/foundation/jsonld/validate.js';
import { BUSINESS_TYPES, PLACES, isPlace } from '../core/foundation/jsonld/business-types.js';
import { hoursLine } from '../core/blocks/frame.js';
import { minimal, tmp, copyOf, read, root } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('kind'), quiet: true, ...options });
const graphOf = (pageHtml) => JSON.parse(pageHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const business = (doc) => doc['@graph'].find((n) => n['@id'].endsWith('#org'));
const HOURS = [
  { label: 'Bakery counter', days: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], opens: '08:00', closes: '14:00' },
  { label: 'Dinner', days: ['Wednesday', 'Thursday', 'Friday', 'Saturday'], opens: '18:00', closes: '22:00' },
];
const kind = (org) => copyOf(minimal, (edit) => edit('site.json', (s) => { s.organization = { ...s.organization, ...org }; }));

test('the kinds of business the settings take are the ones the schema data knows', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'core/schema/site.schema.json'), 'utf8'));
  assert.deepEqual(schema.properties.organization.properties.type.enum, BUSINESS_TYPES);
  for (const t of ['Restaurant', 'Bakery', 'LegalService', 'Dentist', 'Plumber']) assert.ok(isPlace(t), t);
  for (const t of ['Organization', 'Corporation', 'OnlineBusiness']) assert.ok(!isPlace(t), t);
  assert.equal(new Set(BUSINESS_TYPES).size, BUSINESS_TYPES.length);
  assert.ok(PLACES.every((t) => BUSINESS_TYPES.includes(t)));
});

test('without a kind the business is an Organization, as before, and its pages show no hours', async () => {
  const b = await build(minimal);
  const home = read(b, 'index.html');
  assert.equal(business(graphOf(home))['@type'], 'Organization');
  assert.equal(business(graphOf(home)).openingHoursSpecification, undefined);
  assert.doesNotMatch(home, /site-footer__hours/);
});

test('a restaurant is a Restaurant in the schema data, with its hours there and in every footer', async () => {
  const dir = kind({ type: 'Restaurant', telephone: '01632 960 418', address: { street: '14 Quay Street', locality: 'Harrowmere', country: 'GB' }, opening_hours: HOURS });
  const b = await build(dir);
  for (const p of b.manifest.pages) {
    const page = read(b, p.file);
    const doc = graphOf(page);
    assert.deepEqual(validateGraph(doc), [], `${p.path}: the graph holds`);
    const org = business(doc);
    assert.equal(org['@type'], 'Restaurant', p.path);
    assert.deepEqual(org.openingHoursSpecification, [
      { '@type': 'OpeningHoursSpecification', dayOfWeek: HOURS[0].days, opens: '08:00', closes: '14:00' },
      { '@type': 'OpeningHoursSpecification', dayOfWeek: HOURS[1].days, opens: '18:00', closes: '22:00' },
    ]);
    assert.match(page, /<p class="site-footer__hours"><strong>Opening hours<\/strong><br>Bakery counter: Tuesday to Sunday, 08:00 to 14:00<br>Dinner: Wednesday to Saturday, 18:00 to 22:00<\/p>/, p.path);
  }
});

test('hours are given only to a business that people come to, and a local business without an address is told', async () => {
  await assert.rejects(build(kind({ opening_hours: HOURS })), /organization\.opening_hours is given, but organization\.type is not set/);
  await assert.rejects(build(kind({ type: 'OnlineBusiness', opening_hours: HOURS })), /"OnlineBusiness", which is not a business that people come to/);
  const b = await build(kind({ type: 'LegalService' }));
  assert.ok(b.warnings.some((n) => /names the business a LegalService, and gives no address/.test(n)), b.warnings.join(" | "));
  assert.equal(business(graphOf(read(b, 'index.html')))['@type'], 'LegalService');
  // A kind that is no business is refused by the settings themselves.
  await assert.rejects(build(kind({ type: 'Recipe' })), /organization/);
});

test('a regulated business links its complaints procedure from every page, and a site without one shows no such link', async () => {
  const dir = copyOf(minimal, (edit, at) => {
    edit('site.json', (s) => { s.legal = { ...s.legal, complaints: '/complaints/' }; });
    fs.writeFileSync(path.join(at, 'content/pages/complaints.md'), '---\ntitle: "Complaints procedure"\ndescription: "How to complain to Tidewater, how a complaint is handled, and where to go if you are still unhappy."\nupdated: "2026-10-02"\ntemplate: "legal"\npath: "/complaints/"\n---\n\nTell us what went wrong, and we reply in full within eight weeks.\n');
  });
  const b = await build(dir);
  for (const p of b.manifest.pages) assert.match(read(b, p.file), /<li><a href="\/privacy\/">Privacy<\/a><\/li><li><a href="\/complaints\/">Complaints procedure<\/a><\/li>/, p.path);
  assert.doesNotMatch(read(await build(minimal), 'index.html'), /Complaints procedure/);
  // A link in every footer to a page that is not there stops the build.
  await assert.rejects(build(copyOf(minimal, (edit) => edit('site.json', (s) => { s.legal = { ...s.legal, complaints: '/complaints/' }; }))), /legal\.complaints is \/complaints\/, and no page of the site has that address/);
});

test('the schema check takes a business of any known kind as the site\'s organisation, and still wants one', () => {
  const graph = (type) => ({ '@context': 'https://schema.org', '@graph': [
    { '@type': type, '@id': 'https://s.example/#org', name: 'S', url: 'https://s.example/' },
    { '@type': 'WebSite', '@id': 'https://s.example/#site', name: 'S', url: 'https://s.example/', publisher: { '@id': 'https://s.example/#org' } },
  ] });
  assert.deepEqual(validateGraph(graph('Dentist')), []);
  assert.deepEqual(validateGraph(graph('Organization')), []);
  assert.deepEqual(validateGraph(graph('Thing')), ['The graph has no Organization node (nor one of a more specific kind of business)']);
  // A kind of business is held to what an organisation must have.
  const noName = graph('Bakery'); delete noName['@graph'][0].name;
  assert.match(validateGraph(noName).join(' '), /Bakery https:\/\/s\.example\/#org: "name" is missing/);
});

test('opening hours in words: days that follow one another are a run', () => {
  assert.equal(hoursLine({ days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '09:00', closes: '17:30' }), 'Monday to Friday, 09:00 to 17:30');
  assert.equal(hoursLine({ label: 'Brunch', days: ['Sunday', 'Saturday'], opens: '09:00', closes: '13:00' }), 'Brunch: Saturday and Sunday, 09:00 to 13:00');
  assert.equal(hoursLine({ days: ['Monday', 'Wednesday', 'Thursday', 'Friday', 'Sunday'], opens: '10:00', closes: '16:00' }), 'Monday, Wednesday to Friday and Sunday, 10:00 to 16:00');
  assert.equal(hoursLine({ days: ['Friday'], opens: '18:00', closes: '01:00' }), 'Friday, 18:00 to 01:00');
});

test('an offer known only by its name is said once on the home page, not as its own line again', async () => {
  const dir = copyOf(minimal, (edit) => edit('brief.json', (b) => { b.offers[0].one_liner = `${b.offers[0].name}.`; }));
  const b = await build(dir);
  const home = read(b, 'index.html');
  const offers = home.slice(home.indexOf('data-section="offers"'));
  const name = 'Energy audit';
  assert.match(offers, new RegExp(`${name}(</a>)?</h3>(?!<p>)`), 'no line under the name');
  // An offer with a line of its own keeps it.
  assert.match(offers, /Retrofit plan(<\/a>)?<\/h3><p>A costed, phased plan/);
});

test('a page that no link reaches from the home page is named, and a site whose menu leads everywhere has no such note', async () => {
  const unreached = (b) => b.warnings.filter((n) => /^no link leads to/.test(n));
  assert.deepEqual(unreached(await build(minimal)), []);
  // The three invented businesses' menus left out their articles' listing: nothing led to it, nor to the articles under it.
  // Since the next steps (core 0.13.0), the step a sent enquiry offers is a way in too, on the contact
  // and thank-you pages: here it leads to the about page instead, so that nothing leads to the notes.
  const noWayIn = (s) => { s.navigation = s.navigation.filter((n) => n.href !== s.articles.path); s.next_steps = { ...s.next_steps, after_enquiry: ['/about/'] }; };
  const menuOnly = await build(copyOf(minimal, (edit) => edit('site.json', (s) => { s.navigation = s.navigation.filter((n) => n.href !== s.articles.path); })));
  assert.deepEqual(unreached(menuOnly), [], 'the enquiry\'s next step leads to the notes');
  const b = await build(copyOf(minimal, (edit) => edit('site.json', noWayIn)));
  const [note] = unreached(b);
  assert.ok(note, b.warnings.join(' | '));
  assert.match(note, /^no link leads to \d+ pages from the home page: \/notes\//);
  for (const a of b.articles) assert.ok(note.includes(a.path), `${a.path} is named`);
  assert.match(note, /Put the first in site\.json's navigation, or link them from a page's words$/);
  // A link in a page's words is a way in too, written as the site's own full address or not.
  const words = await build(copyOf(minimal, (edit, at) => {
    edit('site.json', noWayIn);
    const f = path.join(at, 'content/pages/about.md');
    fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8').trimEnd()}\n\nRead [our notes](https://tidewater.example/notes/).\n`);
  }));
  assert.deepEqual(unreached(words), [], words.warnings.join(' | '));
});
