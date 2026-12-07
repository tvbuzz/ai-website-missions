// Two people can pull one setting back and forth across rounds: the designer asks for stronger
// colour, the head of sales for calmer, and a decision-maker who accepts each in turn flips the
// strength of colour every round until the round limit. Any change accepted in an earlier round
// of the version (a setting, the arrangement, or the home page's order) is a settled point: a
// line that would put it back is shown to the decision-maker beside what was settled, as one
// choice between the two. Keeping is a decline; changing is accepted by saying so, never by a
// plain accept, and is built as a settlement. A line that would put back a settlement is a
// reopening, which the team takes back to the brief, and is not built. Every example here is
// invented.
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { linesFor, settingUndone } from '../src/lines.js';
import { historyOf, buildReview } from '../build.js';
import { serveReview } from '../serve.js';
import { ADMIN, makeStore, definition, scoreAll, sample, tmp, browser } from './helpers.js';

const SAT = '/taste/colour/saturation';
const WEIGHT = '/taste/type/heading_weight';
const FACE = '/taste/type/heading_class';
const stronger = { round: 2, setting: SAT, from: 'moderate', to: 'vivid', what: 'Stronger colours: strength of colour from moderate to vivid, on every page (asked by Designer)' };
const order = ['hero', 'offers', 'proof_bar', 'faq', 'cta_band'];
const pages = [{ kind: 'home', path: '/', title: 'Home', parts: ['header', ...order, 'footer'] }];
const origin = { looks: { first_screen: 'split_media', lists: 'cards' }, section_order: order };
const settings = { [SAT]: 'vivid', '/taste/colour/scheme': 'light', [WEIGHT]: 900, [FACE]: 'sans_grotesque', '/taste/density': 'balanced', '/taste/layout/hero': 'split_media' };
const version = (history, over = {}) => ({ id: 'd2-r2', name: 'Version d2', settings: { ...settings }, section_order: order, pages, looks: { ...origin.looks }, arrangement: {}, origin, ...(history ? { history } : {}), ...over });
const people = [{ id: 'p1', role: 'Founder' }, { id: 'p2', role: 'Designer' }, { id: 'p3', role: 'Head of sales' }];
const mark = (by, aspect, way, part = 'offers', v = 'd2-r2') => ({ by, version: v, page: '/', part, verdict: 'change', aspect, way, comment: '', at: 0 });
const linesOf = (versions, marks, borrows = []) => Object.fromEntries(linesFor({ versions: [].concat(versions), locked: [], rules: [], people }, marks, borrows, 'd2-r2').map((l) => [l.key, l]));

test('calmer colour after stronger colour was accepted is held, with what keeping and changing mean', () => {
  const l = linesOf(version([stronger]), [mark('p3', 'colour', 'calmer')])[`set:${SAT}:"moderate"`];
  assert.equal(l.kind, 'setting');
  assert.deepEqual(l.changes, [{ setting: SAT, from: 'vivid', to: 'moderate' }], 'the change it asks for is still what it says');
  assert.deepEqual(l.undoes, [{ round: 2, setting: SAT, what: stronger.what, settled: false, keep: 'Keep the strength of colour vivid', change: 'Change it to moderate' }]);
  assert.deepEqual(l.reopens, [`The strength of colour was settled in round 2 ("${stronger.what}"), and this puts it back`]);
  assert.equal(l.settles, true);
});

test('once the decision-maker has chosen between the two, putting it back again is a reopening for the team alone', () => {
  // Round 3: they chose calmer over the stronger colour of round 2. Round 4: stronger again.
  const chose = { round: 3, setting: SAT, from: 'vivid', to: 'moderate', what: 'Settled by the decision-maker, between the two: Calmer colours (asked by Head of sales)', settled: true };
  const l = linesOf(version([stronger, chose], { settings: { ...settings, [SAT]: 'moderate' } }), [mark('p2', 'colour', 'stronger')])[`set:${SAT}:"vivid"`];
  assert.deepEqual(l.undoes.map((u) => [u.round, u.settled]), [[3, true]]);
  assert.equal(l.settles, undefined, 'not built on an accept');
  assert.deepEqual(l.reopens, [`The strength of colour was settled in round 3, by the decision-maker choosing between the two, ("${chose.what}"), and this puts it back`]);
  // A line that also reopens a lock is a reopening alone, whatever it undoes.
  const both = linesFor({ versions: [version([stronger])], locked: [SAT], rules: [], people }, [mark('p3', 'colour', 'calmer')], [], 'd2-r2')[0];
  assert.equal(both.reopens.length, 2);
  assert.equal(both.settles, undefined);
});

test('a step further back than it came is held too; the same way again, a setting nobody changed, or a value already moved on, is not', () => {
  // Muted is further back than moderate, the way it came from.
  assert.deepEqual(settingUndone({ setting: SAT, from: 'vivid', to: 'muted' }, [stronger]), stronger);
  // Heading weight is a range: 700 to 900 accepted, quieter from 900 is back toward 700.
  const bolder = { round: 1, setting: WEIGHT, from: 700, to: 900, what: 'Bolder headings' };
  assert.deepEqual(settingUndone({ setting: WEIGHT, from: 900, to: 700 }, [bolder]), bolder);
  assert.deepEqual(settingUndone({ setting: WEIGHT, from: 900, to: 800 }, [bolder]), bolder);
  assert.equal(settingUndone({ setting: WEIGHT, from: 700, to: 900 }, [{ ...bolder, from: 500, to: 700 }]), null, 'bolder again, the way it went');
  // No history for that setting; a version that no longer has what was accepted.
  assert.equal(settingUndone({ setting: SAT, from: 'vivid', to: 'moderate' }, [bolder]), null);
  assert.equal(settingUndone({ setting: SAT, from: 'muted', to: 'moderate' }, [stronger]), null, 'something since moved it on');
  // The latest change to the setting counts: back to vivid after a round that settled moderate.
  const calmer = { round: 3, setting: SAT, from: 'vivid', to: 'moderate', what: 'Calmer colours, after a reopening' };
  assert.deepEqual(settingUndone({ setting: SAT, from: 'moderate', to: 'vivid' }, [stronger, calmer]), calmer);
  // Stronger from vivid is no line at all ("already at its end"), and asks nothing to settle.
  const end = Object.values(linesOf(version([stronger]), [mark('p2', 'colour', 'stronger')]))[0];
  assert.equal(end.kind, 'record');
  assert.equal(end.undoes, undefined);
});

test('a chosen value goes back only to what it was: another typeface is a new choice', () => {
  const face = { round: 1, setting: FACE, from: 'serif_modern', to: 'sans_grotesque', what: 'A plain sans-serif' };
  const lines = linesOf(version([face]), [mark('p3', 'typeface', 'serif_modern'), mark('p2', 'typeface', 'mono', 'faq')]);
  assert.equal(lines[`set:${FACE}:"serif_modern"`].undoes[0].round, 1);
  assert.equal(lines[`set:${FACE}:"serif_modern"`].undoes[0].keep, 'Keep the heading typeface a plain sans-serif');
  assert.equal(lines[`set:${FACE}:"mono"`].undoes, undefined);
  assert.deepEqual(lines[`set:${FACE}:"mono"`].reopens, []);
});

test('an arrangement goes back to the look the version had before it, also where it had none of its own', () => {
  const statement = { round: 1, setting: '/arrangement/first_screen', from: null, to: 'statement', what: 'One strong sentence: first screen from a picture beside the words to one strong sentence' };
  const v = version([statement], { arrangement: { first_screen: 'statement' }, looks: { ...origin.looks, first_screen: 'statement' } });
  const lines = linesOf(v, [mark('p3', 'first_screen', 'picture', 'hero'), mark('p2', 'first_screen', 'figures', 'hero')]);
  const back = lines['set:/arrangement/first_screen:"split_media"'];
  assert.equal(back.undoes[0].round, 1);
  assert.equal(back.undoes[0].keep, 'Keep the first screen one strong sentence');
  assert.equal(lines['set:/arrangement/first_screen:"data_led"'].undoes, undefined, 'led by figures is a third look, a new choice');
});

test('a set taken from another version puts back only what was settled as a line of its own', () => {
  const other = { ...version(undefined), id: 'd1-r2', name: 'Version d1', settings: { ...settings, [SAT]: 'moderate', '/taste/colour/scheme': 'dark' } };
  const lines = linesOf([version([stronger]), other], [], [{ by: 'p3', into: 'd2-r2', from: 'd1-r2', set: 'colour', at: 0 }]);
  assert.deepEqual(lines['borrow:d1-r2:colour'].changes.map((c) => c.setting), ['/taste/colour/scheme'], 'the page colour is new, and built on an accept');
  assert.deepEqual(lines['borrow:d1-r2:colour'].reopens, []);
  const settled = lines['borrow:d1-r2:colour:settled'];
  assert.deepEqual(settled.changes, [{ setting: SAT, from: 'vivid', to: 'moderate' }]);
  assert.equal(settled.undoes[0].round, 2);
  assert.equal(settled.reopens.length, 1);
});

test('the round carries every setting each version\'s earlier rounds changed, from the brief\'s own rounds', () => {
  const brief = {
    directions: [{ id: 'd1' }, { id: 'd2' }],
    approval: { rounds: [
      { n: 1, version: 'd2-r1', changes: [] },
      { n: 2, version: 'd2-r2', changes: [{ setting: SAT, from: 'moderate', to: 'vivid', what: stronger.what }, { what: 'New words for the first screen' }, { setting: '/arrangement/lists', from: null, to: 'ruled_columns', what: 'In ruled columns' }] },
      { n: 3, version: 'd2-r3', changes: [{ setting: SAT, from: 'vivid', to: 'moderate', what: 'Settled by the decision-maker, between the two: Calmer colours' }] },
    ] },
  };
  assert.deepEqual(historyOf(brief, 'd2-r2'), [
    { round: 2, setting: SAT, from: 'moderate', to: 'vivid', what: stronger.what },
    { round: 2, setting: '/arrangement/lists', from: null, to: 'ruled_columns', what: 'In ruled columns' },
  ]);
  assert.deepEqual(historyOf(brief, 'd2-r3').at(-1), { round: 3, setting: SAT, from: 'vivid', to: 'moderate', what: 'Settled by the decision-maker, between the two: Calmer colours', settled: true }, 'a choice between the two is marked as settled');
  assert.deepEqual(historyOf(brief, 'd1-r1'), [], 'another direction\'s rounds are not this version\'s');
});

// A round of the sample (made by hand) where an earlier round made the colour of Measured vivid.
function settledRound() {
  const def = definition({ n: 2 });
  def.versions = [{ ...def.versions[0], id: 'd1-r1', settings: { ...def.versions[0].settings, [SAT]: 'vivid' }, history: [{ round: 1, setting: SAT, from: 'moderate', to: 'vivid', what: 'Stronger colours: strength of colour from moderate to vivid, on every page (asked by Lead energy assessor)' }] }];
  return def;
}

test('in the store: a plain accept is refused; keeping is a decline that builds nothing; changing is built, marked as settled', async () => {
  for (const choice of ['keep', 'change']) {
    const s = await makeStore();
    const opened = await s.open(settledRound());
    const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
    await office.put('mark', { version: 'd1-r1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The colour is loud for our clients.' });
    for (const p of [assessor, office, md]) { await scoreAll(p, [['d1-r1', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
    assert.equal((await md.put('base', { version: 'd1-r1' })).status, 200);
    const line = (await md.state()).data.decide.lines.find((l) => l.key === `set:${SAT}:"moderate"`);
    assert.deepEqual(line.undoes.map((u) => [u.round, u.keep, u.change]), [[1, 'Keep the strength of colour vivid', 'Change it to moderate']]);
    const plain = await md.put('answer', { line: line.key, answer: 'accept' });
    assert.equal(plain.status, 409);
    assert.match(plain.data.message, /strength of colour was settled in round 1 .*Choose between the two once: decline it to keep what was settled, or accept it/);
    const r = await md.put('answer', choice === 'keep' ? { line: line.key, answer: 'decline' } : { line: line.key, answer: 'accept', reopen: true });
    assert.equal(r.status, 200, r.text);
    if (choice === 'keep') {
      // Kept, nothing is left to build: the version stays as round 1 settled it, to approve.
      assert.equal((await md.state()).data.decide.answers[line.key].answer, 'decline');
      const sent = await md.post('send');
      assert.equal(sent.status, 409);
      assert.equal(sent.data.error, 'not_yet');
    } else {
      const sent = await md.post('send');
      assert.equal(sent.status, 200, sent.text);
      const outcome = (await s.manage(opened.manage).get('outcome')).data;
      assert.deepEqual(outcome.changes.map((c) => [c.setting, c.from, c.to]), [[SAT, 'vivid', 'moderate']], 'built');
      assert.equal(outcome.changes[0].what, 'Settled by the decision-maker, between the two: Calmer colours: strength of colour from vivid to moderate, on every page (asked by Office and marketing manager)');
      assert.equal(outcome.changes[0].problem, 'Office and marketing manager: The colour is loud for our clients.');
    }
  }
});

test('the store refuses an earlier change with no setting, or a value too large to be one', async () => {
  for (const history of [[{ round: 1, from: 'moderate', to: 'vivid', what: 'Stronger colours' }], [{ round: 1, setting: SAT, from: 'moderate', to: 'x'.repeat(2100), what: 'Stronger colours' }], [{ round: 1, setting: '/section_order', from: 'hero', to: ['hero'], what: 'Moved' }]]) {
    const s = await makeStore();
    const def = definition();
    def.versions[0] = { ...def.versions[0], history };
    const r = await s.call(ADMIN, 'POST', '/v1/rounds', def);
    assert.equal(r.status, 422, r.text);
    assert.match(r.text, /earlier changes must each be a round, a setting/);
  }
});

// On the screen: the two side by side, and the decision-maker's two answers.
let served;
let chrome;
before(async () => {
  if (browser.skip || !browser.chromium) return;
  const out = tmp('settle');
  await buildReview({ siteDir: sample, outDir: out, asOfRound: 1, browser: false, quiet: true });
  const file = path.join(out, 'round.json');
  const def = JSON.parse(fs.readFileSync(file, 'utf8'));
  const d1 = def.versions.find((v) => v.id === 'd1');
  d1.history = [{ round: 1, setting: SAT, from: d1.settings[SAT] === 'vivid' ? 'moderate' : d1.settings[SAT], to: 'vivid', what: 'Stronger colours: strength of colour to vivid, on every page (asked by Lead energy assessor)' }];
  d1.settings[SAT] = 'vivid';
  fs.writeFileSync(file, JSON.stringify(def));
  served = await serveReview({ dir: out });
  chrome = await browser.chromium.launch();
});
after(async () => { await chrome?.close(); await served?.close(); });

test('on the screen: what was settled and what is asked now side by side, keep or change, once', { skip: browser.skip }, async () => {
  browser.need();
  const call = (token, method, what, body) => fetch(`${served.url}/api/review/${what}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  const state = (token) => fetch(`${served.url}/api/review/state`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
  const versions = (await state(served.tokens.s1)).versions.filter((v) => v.choosable).map((v) => v.id);
  assert.equal((await call(served.tokens.s3, 'PUT', 'mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: '' })).status, 200);
  for (const who of ['s2', 's3', 's1']) {
    for (const v of versions) assert.equal((await call(served.tokens[who], 'PUT', 'score', { version: v, score: 4, works: '', turn_down: '' })).status, 200);
    assert.equal((await call(served.tokens[who], 'POST', 'hand-in', {})).status, 200);
  }
  assert.equal((await call(served.tokens.s1, 'PUT', 'base', { version: 'd1' })).status, 200);
  const ctx = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(served.links.s1);
  await page.locator('.bar').waitFor();
  await page.getByRole('button', { name: 'Decide' }).click();
  const pair = page.getByRole('group', { name: 'Settled before, asked again' });
  await pair.waitFor();
  const sides = await pair.locator('.settle__side').allInnerTexts();
  assert.equal(sides.length, 2);
  assert.match(sides[0], /^Settled in round 1\s+Stronger colours: strength of colour to vivid, on every page \(asked by Lead energy assessor\)$/);
  assert.match(sides[1], /^Asked now\s+Calmer colours: strength of colour from vivid to moderate, on every page \(asked by Office and marketing manager\)$/);
  const keep = page.getByRole('button', { name: 'Keep the strength of colour vivid' });
  const change = page.getByRole('button', { name: 'Change it to moderate', exact: true });
  assert.match(await page.locator('.line-item .warn').first().innerText(), /Choose one, once: the one you choose is built, and settles it\./);
  await keep.click();
  await page.locator('button[aria-pressed="true"]', { hasText: 'Keep the strength of colour vivid' }).waitFor();
  const key = `set:${SAT}:"moderate"`;
  assert.equal((await state(served.tokens.s1)).decide.answers[key].answer, 'decline');
  await change.click();
  await page.locator('button[aria-pressed="true"]', { hasText: 'Change it to moderate' }).waitFor();
  const a = (await state(served.tokens.s1)).decide.answers[key];
  assert.deepEqual([a.answer, a.reopen], ['accept', true]);
  assert.deepEqual(errors, []);
  await ctx.close();
});
