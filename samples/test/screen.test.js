// The sample screen in a browser, on a round of the sample site as it stood before the first
// look, served with the store on the database stand-in: one person marks every sample at a
// desktop's width and hands in; another does the same on a phone, and then sees the first one's
// reactions and where the two disagree. What they did is read back from the store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildSamples } from '../build.js';
import { serveSamples } from '../serve.js';
import { sample, siteBefore, tmp, browser } from './helpers.js';

let served;
let chrome;
before(async () => {
  if (browser.skip || !browser.chromium) return;
  const out = tmp('screen');
  await buildSamples({ siteDir: siteBefore(sample), outDir: out, quiet: true });
  served = await serveSamples({ dir: out });
  chrome = await browser.chromium.launch();
});
after(async () => { await chrome?.close(); await served?.close(); });

const stateOf = async (token) => (await fetch(`${served.url}/api/samples/state`, { headers: { authorization: `Bearer ${token}` } })).json();

// A page that reports every error, a refused script, style or picture among them.
async function open(options, link) {
  const ctx = await chrome.newContext(options);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(link);
  await page.locator('.card').first().waitFor();
  return { ctx, page, errors };
}

test('at a desktop: every sample marked liked or not, a reason given, and handed in', { skip: browser.skip }, async () => {
  browser.need();
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, served.links.s2);
  // The link's token leaves the address bar at once.
  assert.equal(new URL(page.url()).hash, '');
  const labels = served.definition.samples.map((s) => s.label);
  assert.deepEqual(await page.locator('.card h2').allTextContents(), labels);
  // Each sample is drawn in a frame that runs nothing, and shows the site's own first screen.
  for (const f of await page.locator('.card iframe').all()) assert.equal(await f.getAttribute('sandbox'), '');
  const first = page.frameLocator('.card iframe').first();
  await first.locator('[data-section="hero"]').waitFor();
  await first.locator('header.site-header').waitFor();
  const hand = page.getByRole('button', { name: 'Hand in my reactions' });
  assert.equal(await hand.isDisabled(), true, 'not before every sample is marked');

  // s2 likes the samples of the first two letters' directions, and not the rest.
  const liked = new Set(served.definition.samples.slice(0, 2).map((s) => s.direction));
  for (const s of served.definition.samples) {
    const group = page.getByRole('group', { name: `Your reaction to ${s.label}` });
    await group.getByRole('button', { name: liked.has(s.direction) ? 'Like' : 'Not for us' }).click();
    await group.getByRole('button', { name: liked.has(s.direction) ? 'Like' : 'Not for us', pressed: true }).waitFor();
  }
  const why = page.locator(`[data-sample="${served.definition.samples[0].id}"]`).getByLabel('Why? (optional)');
  await why.fill('The figures, first');
  await why.press('Enter');
  await why.blur();
  await page.locator('.bar__progress', { hasText: `${labels.length} of ${labels.length} marked` }).waitFor();
  await hand.click();
  await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
  assert.equal(await page.getByRole('group', { name: `Your reaction to ${labels[0]}` }).getByRole('button', { name: 'Like' }).isDisabled(), true, 'kept as given');

  const st = await stateOf(served.tokens.s2);
  assert.equal(st.me.handed_in, true);
  assert.equal(st.mine.length, labels.length);
  assert.equal(st.mine.find((r) => r.sample === served.definition.samples[0].id).reason, 'The figures, first');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('on a phone: one sample under another; after handing in, the others\' reactions and where people disagree', { skip: browser.skip }, async () => {
  browser.need();
  const { ctx, page, errors } = await open({ ...browser.chromium && { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }, served.links.s1);
  // One column: each card as wide as the screen allows.
  const boxes = await Promise.all((await page.locator('.card').all()).slice(0, 2).map((c) => c.boundingBox()));
  assert.ok(boxes[1].y > boxes[0].y + boxes[0].height - 1, 'the second sample is under the first');
  assert.ok(boxes[0].width <= 390);
  // s1 likes everything: wherever s2 did not, the two disagree.
  for (const s of served.definition.samples) await page.getByRole('group', { name: `Your reaction to ${s.label}` }).getByRole('button', { name: 'Like' }).tap();
  await page.getByRole('button', { name: 'Hand in my reactions' }).tap();
  await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
  const s2 = await stateOf(served.tokens.s2);
  const split = s2.mine.filter((r) => r.verdict === 'dislike').map((r) => served.definition.samples.find((s) => s.id === r.sample).label);
  assert.ok(split.length > 0);
  assert.deepEqual((await page.locator('.card:has(.pill--split) h2').allTextContents()).map((t) => t.replace('People disagree', '')), split);
  const card = page.locator(`[data-sample="${served.definition.samples[0].id}"]`);
  assert.match(await card.locator('.theirs').textContent(), /Lead energy assessor likes it: "The figures, first"/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('without a link of its own, the screen says whose link to ask for, and keeps nothing', { skip: browser.skip }, async () => {
  browser.need();
  const ctx = await chrome.newContext();
  const page = await ctx.newPage();
  await page.goto(served.url);
  await page.getByRole('heading', { name: 'Open the samples from your own link' }).waitFor();
  // A link the store does not know (a new page: a change of the address's fragment alone loads nothing).
  const other = await ctx.newPage();
  await other.goto(`${served.url}/#t=fs_p_${'x'.repeat(43)}`);
  await other.getByRole('heading', { name: 'This link does not open the samples' }).waitFor();
  await ctx.close();
});
