// A place for proof on every home page. A brief's figures, the names behind the business and its
// cases stand on the front page in each direction's structure, also where the section order gives
// them no place (a brief drafted from an old site, or one direction's order). Only what the brief
// says, and only what this build may show; a brief with no proof gets no empty section. Every
// company, figure and name here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { structureOf } from '../core/theme/structure.js';
import { withProof } from '../core/blocks/pages/home.js';
import { namesOf, numeral } from '../core/blocks/sections.js';
import { minimal, sample, tmp, copyOf, read } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('home-proof'), quiet: true, ...options });
const section = (pageHtml, type) => (pageHtml.match(new RegExp(`<section[^>]*data-section="${type}"[\\s\\S]*?</section>`)) || [''])[0];
const sectionsOf = (pageHtml) => [...pageHtml.matchAll(/<section[^>]*data-section="([a-z_]+)"/g)].map((m) => m[1]);
const graphOf = (pageHtml) => JSON.parse(pageHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const orgOf = (pageHtml) => graphOf(pageHtml)['@graph'].find((n) => n['@id'].endsWith('#org'));
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// The invented proof of an invented business: two figures, a line of clients, a partner, a case.
const PROOF = [
  { id: 'q1', type: 'statistic', text: 'Over 250 kitchens kept', may_show: 'yes', source_url: 'https://tidewater.example/about/' },
  { id: 'q2', type: 'statistic', text: '12% lower food costs in the first year, on average', may_show: 'confirm_first' },
  { id: 'q3', type: 'client_name', text: 'Kitchens we keep the books for: Harbour Lane Cafe, The Salt Room, Northgate Bakery and Pell & Daughter', may_show: 'yes' },
  { id: 'q4', type: 'partner', text: 'Member of the Coastal Hospitality Guild', may_show: 'yes' },
  { id: 'q5', type: 'case_study', text: 'A forty-cover bistro, Whitby: month-end closed in 3 days, down from 11', may_show: 'yes' },
  { id: 'q6', type: 'award', text: 'Small Practice of the Year 2025, Northern Accounting Awards', may_show: 'yes', source_url: 'https://awards.example/2025/' },
  { id: 'q7', type: 'certification', text: 'Chartered bookkeepers', may_show: 'confirm_first', source_url: 'https://register.example/tidewater' },
  { id: 'q8', type: 'testimonial', text: '"The one page is the only report I read." Owner, a harbour-side cafe', may_show: 'yes' },
];
// The minimal site with this proof, and a section order that has no place for any of it.
const withProofLines = (proof = PROOF, more) => copyOf(minimal, (edit, dir) => {
  edit('brief.json', (b) => { b.proof = proof; });
  more?.(edit, dir);
});

test('each family has its place for proof: after the first screen, after the offers, or after the articles', () => {
  const order = ['hero', 'insights', 'offers', 'method', 'cta_band'];
  const placed = (hero) => withProof(order, structureOf({ '/taste/layout/hero': hero }).proofAt).order;
  assert.deepEqual(placed('proof_led'), ['hero', 'proof_bar', 'case_studies', 'results', 'insights', 'offers', 'method', 'cta_band']);
  assert.deepEqual(placed('data_led'), ['hero', 'proof_bar', 'insights', 'offers', 'case_studies', 'results', 'method', 'cta_band']);
  assert.deepEqual(placed('statement'), ['hero', 'proof_bar', 'insights', 'offers', 'case_studies', 'results', 'method', 'cta_band']);
  assert.deepEqual(placed('split_media'), ['hero', 'insights', 'offers', 'proof_bar', 'case_studies', 'results', 'method', 'cta_band']);
  assert.deepEqual(placed('editorial_lead'), ['hero', 'insights', 'proof_bar', 'case_studies', 'results', 'offers', 'method', 'cta_band']);
  // An order that has its places keeps them where they are, and nothing is added.
  const own = ['hero', 'offers', 'case_studies', 'proof_bar', 'results', 'cta_band'];
  assert.deepEqual(withProof(own, structureOf({ '/taste/layout/hero': 'proof_led' }).proofAt), { order: own, added: [] });
  // A family with none of its sections falls back to right after the first screen.
  assert.deepEqual(withProof(['hero', 'cta_band'], structureOf({ '/taste/layout/hero': 'split_media' }).proofAt).order, ['hero', 'proof_bar', 'case_studies', 'results', 'cta_band']);
});

test('a brief whose order leaves proof out still shows it on the home page, in every direction', async () => {
  const dir = withProofLines();
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await build(dir, { direction });
    const home = read(b, 'index.html');
    const bar = section(home, 'proof_bar');
    assert.ok(bar, `${direction}: a proof bar`);
    // The figure as a numeral with its label and source; the names as a row under their own words.
    assert.match(bar, /<dd>250\+<\/dd>/);
    assert.match(bar, /href="https:\/\/tidewater\.example\/about\/"/);
    assert.match(bar, /<p class="proof-bar__label">Kitchens we keep the books for<\/p>/);
    for (const name of ['Harbour Lane Cafe', 'The Salt Room', 'Northgate Bakery', 'Pell &amp; Daughter']) assert.ok(bar.includes(`<li>${name}</li>`), `${direction}: ${name} in a row of its own`);
    assert.ok(bar.includes('Member of the Coastal Hospitality Guild'));
    // The case from the brief, and a customer's words with it.
    assert.match(text(section(home, 'case_studies')), /A forty-cover bistro, Whitby .*Month-end closed in 3 days, down from 11/);
    assert.ok(section(home, 'results').includes('The one page is the only report I read.'));
    // A line that waits is not in a build to publish.
    assert.ok(!home.includes('12% lower food costs'), `${direction}: a line that waits stays out`);
    assert.deepEqual(b.manifest.home_proof_placed, ['proof_bar', 'case_studies', 'results']);
    assert.ok(!b.warnings.some((w) => /Home sections with nothing to show/.test(w)), `${direction}: ${b.warnings.join('; ')}`);
  }
  // Where the family puts it: figures lead (d1) and words beside a picture (d2), in this brief.
  const [d1, d2] = await Promise.all(['d1', 'd2'].map((direction) => build(dir, { direction })));
  assert.deepEqual(sectionsOf(read(d1, 'index.html')).slice(0, 3), ['hero', 'proof_bar', 'offers']);
  assert.deepEqual(sectionsOf(read(d2, 'index.html')).slice(0, 3), ['hero', 'offers', 'proof_bar']);
});

test('a draft shows what waits, marked, and says the same in the file for assistants', async () => {
  const b = await build(withProofLines(), { draft: true });
  const home = read(b, 'index.html');
  const bar = section(home, 'proof_bar');
  assert.match(bar, /<dt>Lower food costs in the first year, on average <span class="to-confirm">to confirm<\/span><\/dt><dd>12%<\/dd>/);
  const llms = read(b, 'llms.txt');
  const part = llms.slice(llms.indexOf('## Results, clients and credentials'));
  assert.ok(part.length < llms.length, 'the file for assistants has the part');
  assert.match(part, /- Over 250 kitchens kept \(source: https:\/\/tidewater\.example\/about\/\)/);
  assert.match(part, /- 12% lower food costs in the first year, on average \(to confirm\)/);
  assert.match(part, /- Kitchens we keep the books for: Harbour Lane Cafe, The Salt Room/);
  assert.match(part, /- A forty-cover bistro, Whitby: month-end closed in 3 days, down from 11/);
  assert.ok(!/Calder Mills/.test(llms), 'what may not be shown is nowhere');
});

test('a brief with no proof to show gets no empty section and no part in the file for assistants', async () => {
  for (const proof of [[], [{ id: 'x1', type: 'client_name', text: 'Harbour Lane Cafe', may_show: 'no' }]]) {
    const b = await build(withProofLines(proof));
    const home = read(b, 'index.html');
    for (const type of ['proof_bar', 'case_studies', 'results']) assert.equal(section(home, type), '', `no ${type}`);
    assert.equal(b.manifest.home_proof_placed, undefined);
    assert.ok(!read(b, 'llms.txt').includes('Results, clients and credentials'));
    assert.ok(!b.warnings.some((w) => /Home sections with nothing to show/.test(w)), b.warnings.join('; '));
  }
});

test('lines the copy held back on purpose stay back in a section the core placed', async () => {
  // The copy's proof bar picks two lines; the order has no closing results. The other figure,
  // which a placed results section would otherwise show, stays out, and so does the partner.
  const dir = withProofLines(PROOF, (edit) => {
    edit('brief.json', (b) => { for (const d of b.directions) d.section_order = ['hero', 'proof_bar', 'offers', 'method', 'cta_band']; });
    edit('content/home.md', (t) => t.replace('  offers:\n', '  proof_bar:\n    show: [q1, q3]\n  offers:\n'));
  });
  const b = await build(dir, { draft: true });
  const home = read(b, 'index.html');
  assert.ok(section(home, 'proof_bar').includes('Harbour Lane Cafe'));
  assert.ok(!home.includes('12% lower food costs'), 'the figure the copy left out');
  assert.ok(!home.includes('Coastal Hospitality Guild'), 'the partner the copy left out');
  // What the copy did not pick among (a case, a customer's words) still gets its place.
  assert.deepEqual(b.manifest.home_proof_placed, ['case_studies', 'results']);
  assert.ok(home.includes('The one page is the only report I read.'));
});

test('the file for assistants is one text in every direction, and leaves out what the copy held back', async () => {
  // A second case, which the copy's own list of cases leaves out, and a proof bar that picks two lines.
  const proof = [...PROOF, { id: 'q9', type: 'case_study', text: 'A tea room, Scarborough: VAT returns filed on time for 8 quarters running', may_show: 'yes' }];
  const dir = withProofLines(proof, (edit) => {
    edit('content/home.md', (t) => t.replace('  offers:\n', '  proof_bar:\n    show: [q1, q3]\n  case_studies:\n    items:\n      - title: A forty-cover bistro\n        text: Month-end in three days.\n        proof: q5\n  offers:\n'));
  });
  const files = await Promise.all(['d1', 'd2', 'd3'].map((direction) => build(dir, { direction }).then((b) => read(b, 'llms.txt'))));
  assert.equal(files[1], files[0]);
  assert.equal(files[2], files[0]);
  const part = files[0].slice(files[0].indexOf('## Results, clients and credentials'));
  for (const kept of ['Over 250 kitchens kept', 'Kitchens we keep the books for', 'A forty-cover bistro, Whitby', 'The one page is the only report I read']) assert.ok(part.includes(kept), kept);
  for (const held of ['Coastal Hospitality Guild', 'Small Practice of the Year', 'A tea room, Scarborough']) assert.ok(!part.includes(held), held);
});

test('a line of proof typed with markup reaches the file for assistants as words, never as a tag', async () => {
  const proof = [...PROOF, { id: 'q9', type: 'award', text: 'Shortlisted, <b>Coast</b> & Dales Awards</script>', may_show: 'yes' }];
  const llms = read(await build(withProofLines(proof)), 'llms.txt');
  assert.ok(llms.includes('Shortlisted, \\<b\\>Coast\\</b\\> & Dales Awards\\</script\\>'));
  assert.doesNotMatch(llms, /<b>|<\/script>/);
});

test('names the first screen shows are not said again in the proof bar', async () => {
  const dir = withProofLines(PROOF.filter((p) => p.type !== 'testimonial' && p.type !== 'case_study' && p.type !== 'statistic'), (edit) => {
    edit('brief.json', (b) => { Object.assign(b.directions.find((d) => d.id === 'd1').settings, { '/taste/layout/hero': 'proof_led' }); });
  });
  const b = await build(dir, { direction: 'd1' });
  const home = read(b, 'index.html');
  assert.equal(b.manifest.theme.structure.first_screen, 'names');
  const main = home.match(/<main[\s\S]*<\/main>/)[0];
  assert.ok(section(main, 'hero').includes('Small Practice of the Year 2025'), 'the first screen names the award');
  assert.ok(!section(main, 'proof_bar').includes('Small Practice of the Year 2025'), 'the proof bar does not name it again');
  assert.ok(section(main, 'hero').includes('Harbour Lane Cafe'), 'and the clients');
  assert.ok(!section(main, 'proof_bar').includes('Harbour Lane Cafe'), 'which the bar does not name again');
  assert.ok(section(main, 'proof_bar').includes('Coastal Hospitality Guild'), 'what the first screen did not show stands in the bar');
});

test('the schema names an award and a credential only where the client let them be shown and a stranger can check them', async () => {
  const b = await build(withProofLines(), { draft: true });
  const org = orgOf(read(b, 'index.html'));
  assert.deepEqual(org.award, ['Small Practice of the Year 2025, Northern Accounting Awards']);
  // The credential waits to be confirmed: not in the schema data, even in a draft.
  assert.equal(org.hasCredential, undefined);
  // No review, rating or list of clients is written into it.
  const graph = JSON.stringify(graphOf(read(b, 'index.html')));
  for (const word of ['Review', 'aggregateRating', 'Harbour Lane Cafe', 'ratingValue']) assert.ok(!graph.includes(word), word);
  const confirmed = await build(withProofLines(PROOF.map((p) => (p.id === 'q7' ? { ...p, may_show: 'yes' } : p))));
  assert.deepEqual(orgOf(read(confirmed, 'index.html')).hasCredential, [{ '@type': 'EducationalOccupationalCredential', name: 'Chartered bookkeepers', credentialCategory: 'certification', url: 'https://register.example/tidewater' }]);
  // An award with no page to check it by stays out.
  const unsourced = await build(withProofLines(PROOF.map((p) => (p.id === 'q6' ? { ...p, source_url: undefined } : p))));
  assert.equal(orgOf(read(unsourced, 'index.html')).award, undefined);
});

test('a line of names is split only where commas list them', () => {
  assert.deepEqual(namesOf('Clients include: Northgate Mills, the Corn Exchange and Hallam Library.'), { label: 'Clients include', names: ['Northgate Mills', 'the Corn Exchange', 'Hallam Library'] });
  assert.deepEqual(namesOf('Partners: Marks and Spencer, Boots'), { label: 'Partners', names: ['Marks and Spencer', 'Boots'] });
  // One name; names run together with no comma (only the client can split them); a case, not names.
  for (const t of ['Partners: Marks and Spencer', 'Trusted by leaders at: Acme Northwind Contoso Fabrikam', 'Member of the Coastal Hospitality Guild', 'Clients: a cafe in Whitby. A bakery in Leeds, two pubs']) assert.equal(namesOf(t), null, t);
});

test('a sign written against a figure stays with it', () => {
  assert.deepEqual(numeral('40+ kitchens on our books'), { value: '40+', label: 'Kitchens on our books' });
  assert.deepEqual(numeral('12%of food costs saved in a year'), { value: '12%', label: 'Of food costs saved in a year' });
  assert.deepEqual(numeral('Over 400 buildings surveyed'), { value: '400+', label: 'Buildings surveyed' });
});

test('the sample keeps its own places and gains a proof bar only where a direction had none', async () => {
  const placed = await Promise.all(['d1', 'd2', 'd3'].map((direction) => build(sample, { direction }).then((b) => b.manifest.home_proof_placed)));
  assert.deepEqual(placed, [undefined, ['proof_bar'], ['proof_bar']]);
});
