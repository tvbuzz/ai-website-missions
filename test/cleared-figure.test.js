// A figure the client cleared to show is no unconfirmed fact, also where an old site's draft
// gives the same figure and waits.
//
// The old-site tool fills a place the client left empty (the year they started) and lists it in
// site.json as a fact of its own that waits (unconfirmed, with id and field). Where the client's
// own line of proof, cleared to show (may_show "yes"), gives the same year, the build shows that
// line: in the proof on the home page and, from core 0.16.0 on, in llms.txt. Before, the gate held
// the waiting fact's bare figure against every text it wrote, found it in the client's own line,
// and stopped the build to publish on the client's own words. A figure a confirmed line gives was
// already no find for a waiting line of the proof; a fact of its own now goes by the same rule.
// A figure no confirmed line gives still waits, and still stops the build.
//
// The sample's confirmed line p1 is "Surveying commercial buildings since 2012". The entries
// added here, the addresses and every other figure are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { waitingFacts, watcher, watchList, statedByProof } from '../core/foundation/unconfirmed.js';
import { sample, tmp, copyOf, read } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('cleared'), quiet: true, ...options });
const stopped = async (dir, options = {}) => {
  try { await build(dir, options); } catch (e) { return e.problems ? e.problems.join('\n') : String(e.stack); }
  return null;
};
// An entry as the old-site tool writes it: a fact of its own, the place it fills, where it came from.
const drafted = (id, field, words) => ({ id, field, source: 'https://old.larkfield.example/about/', words, note: 'Drafted from the old site: to confirm.' });
const withEntry = (entry, more) => copyOf(sample, (edit) => {
  edit('site.json', (s) => { s.unconfirmed = [...(s.unconfirmed || []), entry]; });
  more?.(edit);
});

test('a waiting old-site year that the client\'s cleared line also gives: the build to publish goes through, in every direction', async () => {
  const dir = withEntry(drafted('old-site-since', '/company/since', ['2012']));
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await build(dir, { direction });
    // The client's own line is shown, with its year, where a reader and an assistant read it.
    const everything = [read(b, 'index.html'), read(b, 'about/index.html'), read(b, 'llms.txt')].join('\n');
    assert.match(everything, /since 2012/i, `${direction}: the year is shown`);
    // The record says the figure was not looked for, and which line cleared it.
    assert.deepEqual(b.manifest.unconfirmed.watched.find((w) => w.id === 'old-site-since'), { id: 'old-site-since', from: 'settings', state: 'confirm_first', words: [], figures: [], figures_cleared_by_proof: ['p1'] });
  }
});

test('a waiting old-site year that no cleared line gives still stops the build to publish', async () => {
  const dir = withEntry(drafted('old-site-since', '/company/since', ['2009']), (edit) => {
    edit('content/pages/about.md', (t) => `${t}\n\nThe practice was founded in 2009.\n`);
  });
  assert.match(await stopped(dir), /about\/index\.html states what "old-site-since" in site\.json's list of what is unconfirmed holds, which waits to be confirmed: "2009"/);
  // A draft marks it.
  const draft = await build(dir, { draft: true });
  assert.match(read(draft, 'about/index.html'), /founded in 2009 <span class="to-confirm">to confirm<\/span>/);
});

test('once the client\'s line waits again, the old-site year waits with it', async () => {
  const dir = withEntry(drafted('old-site-since', '/company/since', ['2012']), (edit) => {
    edit('brief.json', (b) => { b.proof.find((p) => p.id === 'p1').may_show = 'confirm_first'; });
  });
  assert.match(await stopped(dir), /"old-site-since" in site\.json's list of what is unconfirmed holds, which waits to be confirmed: "2012"/);
});

test('only the same figure is cleared: with its unit where the waiting one has one; the entry\'s words still wait', () => {
  const proof = [
    { id: 'c1', type: 'statistic', text: 'Trading since 1994, with 47 staff', may_show: 'yes' },
    { id: 'c2', type: 'statistic', text: 'Bills cut 12% on average', may_show: 'yes' },
    { id: 'w1', type: 'statistic', text: 'Over 900 kitchens fitted', may_show: 'confirm_first' },
  ];
  const settings = { unconfirmed: [
    drafted('old-site-since', '/company/since', ['1994']),
    drafted('old-site-share', '/company/description', ['47%']),
    drafted('old-site-cut', '/company/one_liner', ['12%']),
    drafted('old-site-line', '/company/one_liner', ['Kitchens fitted since 1994']),
    drafted('old-site-count', '/company/description', ['900']),
  ] };
  const w = waitingFacts({ proof }, settings);
  assert.deepEqual(w.problems, []);
  const by = Object.fromEntries(watchList(w.facts).map((f) => [f.id, f]));
  assert.deepEqual(by['old-site-since'].figures, [], 'a bare year a cleared line gives');
  assert.deepEqual(by['old-site-since'].figures_cleared_by_proof, ['c1']);
  assert.deepEqual(by['old-site-share'].figures, ['47 with its unit'], '"47%" is not "47 staff"');
  assert.equal('figures_cleared_by_proof' in by['old-site-share'], false);
  // A place with no sense a line can be read for: the same figure in a cleared line may say
  // something else, so it waits for the client's answer.
  assert.deepEqual(by['old-site-cut'].figures, ['12 with its unit'], '"12%" beside "12%", but for a one-liner');
  assert.equal('figures_cleared_by_proof' in by['old-site-cut'], false);
  assert.deepEqual(by['old-site-line'].words, ['Kitchens fitted since 1994'], 'words still wait');
  // A figure only a waiting line gives is no figure the client cleared.
  assert.deepEqual(by['old-site-count'].figures, ['900']);
  const look = watcher(w.facts);
  const found = (t) => look(t).map((h) => `${h.fact.id}:${h.words}`);
  assert.deepEqual(found('Trading since 1994, with 47 staff.'), []);
  assert.deepEqual(found('Kitchens fitted since 1994 across the county.'), ['old-site-line:Kitchens fitted since 1994']);
  assert.deepEqual(found('47% of our work is repeat business.'), ['old-site-share:47%']);
});

// The same figure is the same fact only where the cleared line says it in the place's sense: a
// year a company started is "since 2011", "founded in 2011", "est. 2011". The same four digits
// in an award, a count or a date say something else, and the drafted year waits. So does an
// entry that names no place, like the old words a review held back after a correction.
test('a cleared line states a drafted year only in its sense: not an award\'s year, a count, a date, or an entry with no place', () => {
  const run = (text, entry = drafted('old-site-since', '/company/since', ['2011'])) => {
    const w = waitingFacts({ proof: [{ id: 'c1', type: 'statistic', text, may_show: 'yes' }] }, { unconfirmed: [entry] });
    assert.deepEqual(w.problems, []);
    return { figures: watchList(w.facts)[0].figures, stated: statedByProof(w.facts[0]) };
  };
  for (const text of ['Trading since 2011', 'Founded in 2011 by two surveyors', 'Est. 2011', 'Established 2011, still independent']) {
    assert.deepEqual(run(text), { figures: [], stated: ['c1'] }, text);
  }
  for (const text of ['Winner, 2011 regional business award', 'Over 2,011 surveys completed', 'Opened our second office on 4 May 2011', 'A 2011 report named us']) {
    assert.deepEqual(run(text), { figures: ['2011'], stated: null }, text);
  }
  // The old words a correction held back name no place: the client's line clears none of them.
  const held = { id: 'old-site-since-old-r1', source: 'https://old.larkfield.example/about/', words: ['2011'], note: 'held' };
  assert.deepEqual(run('Trading since 2011', held), { figures: ['2011'], stated: null });
});
