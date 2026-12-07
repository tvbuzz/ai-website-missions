// The review screen in a browser, on round 1 of the sample, served with the store on the
// database stand-in: a person marks a part by clicking it in the page, scores each version and
// hands in; on a phone, one version at a time. What they did is read back from the store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildReview } from '../build.js';
import { serveReview } from '../serve.js';
import { sample, tmp, browser } from './helpers.js';

let served;
let chrome;
before(async () => {
  if (browser.skip || !browser.chromium) return;
  const out = tmp('screen');
  await buildReview({ siteDir: sample, outDir: out, asOfRound: 1, browser: false, quiet: true, previews: false });
  served = await serveReview({ dir: out });
  chrome = await browser.chromium.launch();
});
after(async () => { await chrome?.close(); await served?.close(); });

// What the store holds for one person, by their own link.
const stateOf = async (token) => (await fetch(`${served.url}/api/review/state`, { headers: { authorization: `Bearer ${token}` } })).json();

// A page that reports every error, a refused script or style among them.
async function open(options, link) {
  const ctx = await chrome.newContext(options);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(link);
  await page.locator('.bar').waitFor();
  return { ctx, page, errors };
}

test('at a desktop: the versions side by side; a part clicked in the page is marked, each version scored, and the marks handed in', { skip: browser.skip }, async () => {
  browser.need();
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, served.links.s2);
  // The link's token leaves the address bar at once.
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await page.locator('.column h2').allTextContents().then((t) => t.map((x) => x.trim())).then((t) => t.join('|')), 'Measured|On site|Briefing');
  const hand = page.getByRole('button', { name: 'Hand in my marks' });
  assert.equal(await hand.isDisabled(), true, 'not before every version is scored');

  // A click on the proof bar of the first version opens the mark for that part.
  const frame = page.frameLocator('iframe[data-version="d1"]');
  await frame.locator('[data-section="proof_bar"]').click({ position: { x: 30, y: 10 } });
  const editor = page.getByRole('group', { name: 'Mark Proof bar of Measured' });
  await editor.getByRole('button', { name: 'Change' }).click();
  await editor.getByRole('button', { name: 'Colour' }).click();
  await editor.getByRole('button', { name: 'Calmer colours' }).click();
  await editor.getByLabel('Why (optional)').fill('The green shouts.');
  await editor.getByRole('button', { name: 'Save mark' }).click();
  await page.locator('.bar__progress', { hasText: '1 mark' }).waitFor();
  // The page itself shows the mark on the part.
  await frame.locator('[data-section="proof_bar"][data-review-mark="Change"]').waitFor();

  for (const [version, n] of [['Measured', '4'], ['On site', '3'], ['Briefing', '2']]) {
    await page.getByRole('radiogroup', { name: `If ${version} were our site: a score from 1 to 5` }).getByRole('radio', { name: n }).click();
    await page.locator('.bar__progress').filter({ hasText: /scored/ }).waitFor();
  }
  await page.getByRole('radiogroup', { name: 'If Measured were our site: a score from 1 to 5' }).locator('[aria-checked="true"]').waitFor();
  await page.locator('.column').first().getByLabel('One thing that works').fill('The figures, first');
  await page.locator('.column').first().getByLabel('One thing that works').press('Tab');
  await page.locator('.bar__progress', { hasText: '3 of 3 scored' }).waitFor();
  await hand.click();
  await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
  // Handed in, their scores and marks are kept as they gave them: the screen offers no change.
  assert.equal(await page.getByRole('radiogroup', { name: 'If Measured were our site: a score from 1 to 5' }).getByRole('radio', { name: '5' }).isDisabled(), true);
  await frame.locator('[data-section="proof_bar"]').click({ position: { x: 30, y: 10 } });
  const kept1 = page.getByRole('group', { name: 'Your mark on Proof bar of Measured' });
  await kept1.getByText('You have handed in: your marks are kept as you gave them.').waitFor();
  assert.equal(await kept1.getByRole('button', { name: 'Save mark' }).count(), 0);

  const kept = await stateOf(served.tokens.s2);
  assert.deepEqual(kept.mine.marks.map((m) => [m.version, m.page, m.part, m.verdict, m.aspect, m.way, m.comment]), [['d1', '/', 'proof_bar', 'change', 'colour', 'calmer', 'The green shouts.']]);
  assert.deepEqual(kept.mine.scores.map((s) => [s.version, s.score, s.works]).sort(), [['d1', 4, 'The figures, first'], ['d2', 3, ''], ['d3', 2, '']]);
  assert.equal(kept.me.handed_in, true);
  assert.deepEqual(errors, [], 'no error, and nothing the pages\' policies refused');
  await ctx.close();
});

test('on a phone: one version at a time, the page at a phone\'s width, the marks below it; the decision-maker sees why a version cannot be approved yet', { skip: browser.skip }, async () => {
  browser.need();
  const { ctx, page, errors } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }, served.links.s1);
  assert.equal(await page.getByRole('button', { name: 'Side by side' }).count(), 0, 'no side by side on a phone');
  await page.getByRole('button', { name: 'Phone' }).click();
  const frame = page.locator('iframe[data-version="d1"]');
  await frame.waitFor();
  assert.match(await frame.getAttribute('style'), /width: 390px/);
  // A page drawn at a width counts as seen at it.
  await page.waitForFunction(async () => true);
  await page.frameLocator('iframe[data-version="d1"]').locator('header.site-header').waitFor();
  for (let i = 0; i < 20 && !(await stateOf(served.tokens.s1)).mine.views.some((v) => v.width === 'phone'); i += 1) await page.waitForTimeout(100);
  assert.deepEqual((await stateOf(served.tokens.s1)).mine.views.map((v) => [v.version, v.width]), [['d1', 'phone']]);
  // The parts of the page, listed under it, open a mark.
  await page.getByRole('button', { name: /^First screen/ }).click();
  await page.getByRole('group', { name: 'Mark First screen of Measured' }).getByRole('button', { name: 'Keep' }).click();
  await page.getByRole('button', { name: 'Save mark' }).click();
  await page.getByRole('button', { name: /^First screen\s*Keep$/ }).waitFor();
  // Score every version, one at a time, and hand in.
  for (const [name, n] of [['Measured', '5'], ['On site', '3'], ['Briefing', '1']]) {
    await page.getByRole('group', { name: 'Version' }).getByRole('button', { name }).click();
    await page.getByRole('radiogroup', { name: `If ${name} were our site: a score from 1 to 5` }).getByRole('radio', { name: n }).click();
    await page.getByRole('radiogroup', { name: `If ${name} were our site: a score from 1 to 5` }).locator('[aria-checked="true"]').waitFor();
  }
  await page.getByRole('button', { name: 'Hand in my marks' }).click();
  await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
  // Handed in, they see how the others who handed in marked each part, in the page and below it.
  await page.getByRole('group', { name: 'Version' }).getByRole('button', { name: 'Measured' }).click();
  // The page is drawn again for the version chosen, so it is found by its frame, not by the page loaded first.
  const inPage = page.frameLocator('iframe[data-version="d1"]');
  await inPage.locator('[data-section="proof_bar"][data-review-badge="others: 1 change"]').waitFor();
  await inPage.locator('[data-section="hero"][data-review-badge="Keep"]').waitFor();
  assert.match(await page.locator('.theirs').first().innerText(), /Lead energy assessor: Change · Colour: Calmer colours \("The green shouts\."\)/);
  await page.getByRole('button', { name: 'Decide' }).click();
  const approve = page.getByRole('button', { name: 'Approve version d1' });
  assert.equal(await approve.isDisabled(), true);
  const why = await page.locator('.approve__one').first().locator('.why').innerText();
  assert.match(why, /Waiting for Office and marketing manager\./, 'the assessor handed in, at the desktop');
  assert.match(why, /Open Measured at a desktop's width first/);
  assert.match(why, /Some facts on the pages still wait for the company to confirm them/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
