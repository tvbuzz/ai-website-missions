// Step 3: the round of sample first screens, before any version is built. The round is built by
// bin/samples.js from the ready brief, served by samples/serve.js (the store on the database
// stand-in, not Cloudflare's runtime). Three colleagues react from their own links through the
// screen's own calls; the owner reacts on the screen itself, in Chromium. The closed round is read
// with its manage token and written into the brief by bin/samples-apply.js. The reactions are
// invented for the showcase, in keeping with what each person's brief asked for.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openBrowser, shot, writeJson, WORK, root } from './lib.js';
import { serveSamples } from '../../samples/serve.js';

const work = path.join(WORK, 'fennick');
const site = path.join(work, 'site');
// The site folder as the brief left it, before any round: this step can run again.
fs.rmSync(site, { recursive: true, force: true });
fs.cpSync(path.join(work, 'site-before-samples'), site, { recursive: true });
const dir = path.join(work, 'samples');
fs.rmSync(dir, { recursive: true, force: true });
console.log(execFileSync('node', ['bin/samples.js', site, '--out', dir], { cwd: root, encoding: 'utf8' }));
const served = await serveSamples({ dir });
const def = served.definition;
// Reactions are given by what a sample shows, not by its letter: the letters are mixed by the brief.
const keyOf = (s) => `${s.direction}:${s.contrast || 'as it stands'}`;
const KEYS = { 'Sample A': 'd1:as it stands', 'Sample B': 'd1:type', 'Sample C': 'd2:as it stands', 'Sample D': 'd2:colour' };
const byLabel = Object.fromEntries(Object.entries(KEYS).map(([k, key]) => { const s = def.samples.find((x) => keyOf(x) === key); if (!s) throw new Error(`no sample ${key}: ${def.samples.map(keyOf)}`); return [k, s.id]; }));
// Each person's reactions, by what the sample shows (KEYS above): [like or dislike, why].
const REACT = {
  s2: { 'Sample A': ['like', 'Calm and uncluttered'], 'Sample B': ['like', 'Quiet, and the hours are easy to see'], 'Sample C': ['dislike', 'Hard to read the hours on dark'], 'Sample D': ['like', ''] },
  s3: { 'Sample A': ['like', ''], 'Sample B': ['like', 'The headings feel like our chalkboard'], 'Sample C': ['like', 'Like the bakery at 5am'], 'Sample D': ['like', ''] },
  s4: { 'Sample A': ['dislike', 'Every café site looks like this'], 'Sample B': ['like', 'The serif makes it feel special'], 'Sample C': ['like', 'Dark, like the room after 7pm'], 'Sample D': ['dislike', 'Loses the evening feel'] },
};
const OWNER = { 'Sample A': ['like', 'Calm, and the food comes first'], 'Sample B': ['like', 'The headings feel like our printed menu'], 'Sample C': ['dislike', 'Too dark for a weekend brunch'], 'Sample D': ['dislike', 'If it is the other way, let it be dark'] };
const api = (token) => async (method, what, body) => {
  const r = await fetch(`${served.url}/api/samples/${what}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (r.status >= 300) throw new Error(`${what}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
// Every sample is drawn before a picture is taken: each frame is brought into view (a frame out
// of sight may wait to load) and its first screen's hero waited for, then the page goes back to
// the top. Waiting for the first frame only left the later ones white.
async function allFramesDrawn(page, least = 4) {
  const frames = page.locator('.card iframe');
  const count = await frames.count();
  for (let i = 0; i < count; i++) {
    await frames.nth(i).scrollIntoViewIfNeeded();
    await page.frameLocator('.card iframe').nth(i).locator('[data-section="hero"]').waitFor();
  }
  await page.evaluate(async () => {
    for (const f of document.querySelectorAll('.card iframe')) {
      const d = f.contentDocument;
      if (d) await Promise.all([...d.images].map((im) => im.decode().catch(() => null)));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(800);
  if (count < least) throw new Error(`only ${count} sample frames on the page`);
}
const { browser, page, problems } = await openBrowser({ width: 1440, height: 1000 });
const how = 'The sample screen as built, served on this machine with its store on the database stand-in.';
try {
  for (const [who, marks] of Object.entries(REACT)) {
    const as = api(served.tokens[who]);
    for (const [label, [verdict, reason]] of Object.entries(marks)) await as('PUT', 'reaction', { sample: byLabel[label], verdict, reason });
    await as('POST', 'hand-in', {});
  }
  const owner = def.people.find((p) => p.role.startsWith('Owner')).id;
  await page.goto(served.links[owner]);
  await page.locator('.card iframe').first().waitFor();
  await allFramesDrawn(page);
  await shot(page, '12-samples-arrive.png', { step: 'samples', how });
  for (const s of def.samples) {
    const [verdict, reason] = OWNER[Object.keys(byLabel).find((k) => byLabel[k] === s.id)];
    const group = page.getByRole('group', { name: `Your reaction to ${s.label}` });
    const name = verdict === 'like' ? 'Like' : 'Not for us';
    await group.getByRole('button', { name }).click();
    await group.getByRole('button', { name, pressed: true }).waitFor();
    if (reason) { const why = page.locator(`[data-sample="${s.id}"]`).getByLabel('Why? (optional)'); await why.fill(reason); await why.press('Enter'); await why.blur(); }
  }
  await page.waitForTimeout(600);
  await allFramesDrawn(page);
  await shot(page, '13-samples-marked.png', { full: true, stretch: true, maxHeight: 2200, step: 'samples', how });
  await page.getByRole('button', { name: 'Hand in my reactions' }).click();
  await page.waitForTimeout(2500);
  await allFramesDrawn(page, 0);
  console.log((await page.locator('body').innerText()).slice(0, 600));
  await shot(page, '14-samples-everyone.png', { full: true, stretch: true, maxHeight: 3000, step: 'samples', how: 'After the owner hands in: what everyone thought, and where they disagree.' });
  const r = await fetch(`${served.url}/v1/samples/outcome`, { headers: { authorization: `Bearer ${served.manage}` } });
  const outcome = await r.json();
  if (r.status !== 200) throw new Error(`outcome ${r.status} ${JSON.stringify(outcome)}`);
  const recordFile = path.join(work, 'samples-outcome.json');
  writeJson(recordFile, outcome);
  const applied = execFileSync('node', ['bin/samples-apply.js', site, '--record', recordFile, '--write'], { cwd: root, encoding: 'utf8' });
  fs.writeFileSync(path.join(work, 'samples-apply.txt'), applied);
  console.log(applied);
  fs.rmSync(path.join(work, 'site-after-samples'), { recursive: true, force: true });
  fs.cpSync(site, path.join(work, 'site-after-samples'), { recursive: true });
} finally {
  if (problems.length) console.log('browser problems:', problems);
  await browser.close();
  await served.close();
}
