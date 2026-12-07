// The one version. Where everyone who spoke agreed on the look so fully that nothing they left
// free puts a second version together differently enough, the merge makes one direction and says
// why on it (only_one). The round shows that one version, the screen tells the client plainly why
// there is one, and the decision-maker may approve it as it is, or send changes to it: the brief
// takes either outcome and still holds to its format. A single direction that does not say so is
// still refused (one-direction.test.js). The company is the sample's, made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { serveReview } from '../serve.js';
import { applyOutcome } from '../next-round.js';
import { buildSite } from '../../core/index.js';
import { validate, tokenTable } from '../../core/foundation/load.js';
import { directionsDistinct, agreedTooMuch } from '../../core/theme/resolve.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, writeBrief, tmp, browser } from './helpers.js';

const LOCKED = ['/taste/layout/hero', '/taste/layout/grid', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/density', '/taste/imagery/kind', '/taste/tone/assertiveness', '/taste/layout/align', '/taste/layout/nav'];
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);
const WHY = 'Everyone who gave their view agreed on the first screen, the arrangement, the page colour, the heading type, how much sits on a screen, the kind of pictures and how boldly it claims. A second version would only repeat this one, so there is one: approve it, or mark what to change.';

// The sample's brief, as one its people agreed on in every setting that shapes a page.
function agreedOnAll(brief) {
  const b = briefAsOf(brief, 1);
  b.conflicts = [];
  // The two lines of proof that wait are answered, so that the version can be approved.
  for (const p of b.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
  for (const p of LOCKED) {
    const n = leafAt(b.taste, p);
    delete n.conflict;
    n.locked = true;
    n.state = 'agreed';
  }
  const [d1] = brief.directions;
  const kept = Object.fromEntries(LOCKED.map((p) => [p, leafAt(b.taste, p).value]));
  b.directions = [JSON.parse(JSON.stringify({ ...d1, carries: undefined, settings: kept, only_one: { why: WHY } }))];
  return b;
}

// A copy of the sample with that brief, and its words for the other two directions taken out.
function oneVersionSite() {
  const site = siteCopy(sample, agreedOnAll);
  for (const f of ['content/home.md', 'content/pages/energy-audit.md']) {
    const file = path.join(site, f);
    const text = fs.readFileSync(file, 'utf8');
    const out = text.replace(/^(?:#.*\n)?directions:\n(?:(?: {2,}.*)?\n)*/m, '');
    assert.notEqual(out, text, f);
    fs.writeFileSync(file, out);
  }
  return site;
}

async function oneRound({ inBrowser = false } = {}) {
  const site = oneVersionSite();
  const out = tmp('one-version');
  const r1 = await buildReview({ siteDir: site, outDir: out, browser: inBrowser, quiet: true, previews: false });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const people = r1.definition.people.map((p) => [p, s.as(opened.links[p.id])]);
  const [, md] = people.find(([p]) => p.decider);
  return { site, r1, s, opened, people, md };
}

test('a brief agreed on so fully that a second version would only repeat the first: one version, and the screen says why', async () => {
  const table = tokenTable();
  const site = oneVersionSite();
  const brief = readBrief(site);
  assert.equal(agreedTooMuch(brief, table), true);
  assert.deepEqual(validate('brief.schema.json', brief), []);
  assert.deepEqual(directionsDistinct(brief, table), []);
  // The format takes it at every status a version is shown, chosen or approved in.
  assert.deepEqual(validate('brief.schema.json', { ...brief, status: 'directions_shown' }), []);
  // The same brief whose one direction does not say why is not taken there.
  const silent = { ...brief, status: 'directions_shown', directions: brief.directions.map(({ only_one, ...d }) => d) };
  assert.notDeepEqual(validate('brief.schema.json', silent), []);

  const { r1, md } = await oneRound();
  assert.deepEqual(r1.definition.versions.map((v) => [v.id, v.choosable, v.only_one]), [['d1', true, WHY]]);
  // The store hands the reason to the screen with the version.
  const state = (await md.state()).data;
  assert.equal(state.versions.length, 1);
  assert.equal(state.versions[0].only_one, WHY);
  // And the screen sets it out, as text, where the version is shown and where it is decided.
  const screen = fs.readFileSync(new URL('../screen/screen.js', import.meta.url), 'utf8');
  assert.match(screen, /const onlyOne = \(x\) => \(x\.only_one \? h\('p', \{ class: 'only-one', role: 'note' \}, h\('strong', \{\}, 'The one version\. '\), x\.only_one\) : null\);/);
  assert.equal(screen.split('onlyOne(').length - 1, 3, 'beside the version, in its panel, and where it is decided');
});

test('the decision-maker approves the one version as it is: the brief takes it, and builds', { skip: browser.skip }, async () => {
  browser.need();
  // The must-haves are counted in a browser, as a round to approve is built.
  const { site, r1, s, opened, people, md } = await oneRound({ inBrowser: true });
  assert.deepEqual([r1.definition.versions[0].checks.must_haves_met, r1.definition.versions[0].checks.must_nots_clear, r1.definition.versions[0].checks.proof_confirmed], [true, true, true]);
  for (const [, p] of people) { await scoreAll(p, [['d1', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
  await md.post('view', { version: 'd1', width: 'desktop' });
  await md.post('view', { version: 'd1', width: 'phone' });
  for (const r of r1.definition.versions[0].checks.human || []) assert.equal((await md.put('tick', { version: 'd1', rule: r.id })).status, 200);
  const gate = (await md.state()).data.decide.approve.d1;
  assert.deepEqual(gate.why, []);
  assert.equal((await md.post('approve', { version: 'd1', statement: gate.statement })).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'approved');

  const { brief, version } = applyOutcome(readBrief(site), outcome);
  assert.equal(version, 'd1');
  assert.equal(brief.status, 'approved');
  assert.equal(brief.approval.approved_version, 'd1');
  assert.deepEqual(validate('brief.schema.json', brief), []);
  // The approved one-version brief builds as it is.
  writeBrief(site, brief);
  const built = await buildSite({ siteDir: site, outDir: tmp('one-version-built'), quiet: true });
  assert.equal(built.manifest.theme.direction.id, 'd1');
});

test('the decision-maker sends changes to the one version: the brief takes the next round', async () => {
  const { site, s, opened, people, md } = await oneRound();
  await md.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter.' });
  for (const [, p] of people) { await scoreAll(p, [['d1', 3]]); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await md.put('base', { version: 'd1' })).status, 200);
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'next_round');
  const { brief, version } = applyOutcome(readBrief(site), outcome);
  assert.equal(version, 'd1-r1');
  assert.equal(brief.status, 'directions_shown');
  assert.equal(brief.approval.chosen_direction, 'd1');
  assert.deepEqual(validate('brief.schema.json', brief), []);
});

test('on the screen: the one version, with why there is one, beside it and where it is decided', { skip: browser.skip }, async () => {
  browser.need();
  const out = tmp('one-version-screen');
  await buildReview({ siteDir: oneVersionSite(), outDir: out, browser: false, quiet: true, previews: false });
  const served = await serveReview({ dir: out });
  const chrome = await browser.chromium.launch();
  try {
    const ctx = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(served.links.s1);
    await page.locator('.bar').waitFor();
    assert.match(await page.locator('.bar__round').textContent(), /1 version$/);
    const note = page.getByRole('note');
    assert.equal(await note.count(), 1);
    assert.equal((await note.textContent()).trim(), `The one version. ${WHY}`);
    // Scored and handed in, the decision-maker sees it again where they decide.
    await page.getByRole('radiogroup', { name: /a score from 1 to 5/ }).getByRole('radio', { name: '4' }).click();
    await page.locator('.bar__progress', { hasText: '1 of 1 scored' }).waitFor();
    await page.getByRole('button', { name: 'Hand in my marks' }).click();
    await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
    await page.getByRole('button', { name: 'Decide' }).click();
    await page.locator('.decide .only-one').waitFor();
    assert.equal((await page.locator('.decide .only-one').textContent()).trim(), `The one version. ${WHY}`);
    await page.screenshot({ path: path.join(out, 'decide.png'), fullPage: false });
    assert.deepEqual(errors, [], 'no error, and nothing the page\'s policy refused');
    await ctx.close();
  } finally {
    await chrome.close();
    await served.close();
  }
});
