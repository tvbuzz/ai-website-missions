// Step 4: the several versions and the review. Round 1 is built from the brief by bin/review.js
// (every direction the sample round kept, each a draft) and served by review/serve.js, with its
// store on the database stand-in. The three colleagues act from their own links through the
// screen's own calls; the owner, who decides, acts on the screen in Chromium: scores, looks at a
// version at a desktop's and a phone's width, marks a part, hands in, answers the fact that waits,
// answers each line, and sends. bin/next-round.js writes the outcome into the brief; round 2 is
// built and the owner ticks what only a person can check and approves, on the screen. The
// people's marks are the eighth join's plan for this business (its review-plans.mjs), with the
// owner's mark made on the screen and the colleagues also scoring round 2.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openBrowser, shot, writeJson, WORK, root } from './lib.js';
import { serveReview } from '../../review/serve.js';

const work = path.join(WORK, 'fennick');
const site = path.join(work, 'site');
// The site folder as the sample round left it: this step can run again.
fs.rmSync(site, { recursive: true, force: true });
fs.cpSync(path.join(work, 'site-after-samples'), site, { recursive: true });
const PLAN = {
  1: {
    s2: { score: { d1: [4, 'The hours and the booking are easy to find', ''], d2: [3, 'The dark pages feel like the dining room at night', 'The booking is further down'] }, marks: [
      { version: 'd1', page: '/', part: 'contact_form', verdict: 'change', aspect: 'other', way: 'other', comment: 'A booking needs the day, the time and how many people. This form asks "How can we help?".' }] },
    s3: { score: { d1: [3, 'The bakery has its own page', 'No bread on the home page'], d2: [3, 'The big picture of the food', 'Still no bread on the home page'] }, marks: [
      { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'pictures', way: 'more', comment: 'Show the bread and the people who bake it.' }] },
    s4: { score: { d1: [2, 'Clear and quick', 'Too pale: I asked for dark pages and bold colour'], d2: [5, 'Dark and bold, as I asked', ''] }, marks: [
      { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'colour', way: 'stronger', comment: 'It looks like every other café site.' }] },
    s1: { score: { d1: [4, 'Calm, and the food comes first', ''], d2: [3, 'The food is large', 'Too dark for a weekend brunch'] },
      onScreen: { part: 'cta_band', verdict: 'Change', aspect: 'Layout', way: 'Higher on the page', comment: 'Booking a table should come before the list.' },
      decide: { base: 'd1', answers: { 'up the home page': 'accept', 'More pictures': 'accept', 'Stronger colours': 'decline', 'day, the time': 'accept' }, facts: { 'Restaurant of the Year 2025': 'confirm' } } },
  },
  2: {
    s2: { score: { 'd1-r1': [4, 'The booking band has moved up', 'I would still put booking before the list'] } },
    s3: { score: { 'd1-r1': [4, 'More room for pictures, once we send our photos', ''] } },
    s4: { score: { 'd1-r1': [3, 'Calmer than I would like, but it is us', ''] } },
    s1: { score: { 'd1-r1': [5, 'Room for more pictures, and the booking band is higher up', ''] }, decide: { approve: 'd1-r1', instead: { 'Instagram feed': 'link' } } },
  },
};

const { browser, page, problems } = await openBrowser({ width: 1440, height: 950 });
const how = 'The review screen as built, served on this machine with its store on the database stand-in.';
const results = {};
async function round(n) {
  const dir = path.join(work, `r${n}`);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(execFileSync('node', ['bin/review.js', site, '--out', dir], { cwd: root, encoding: 'utf8' }).slice(0, 1500));
  const served = await serveReview({ dir });
  const def = served.definition;
  const plan = PLAN[n];
  const nameOf = (v) => def.versions.find((x) => x.id === v).name;
  const api = (token) => async (method, what, body) => {
    const r = await fetch(`${served.url}/api/review/${what}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${what}: ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  let k = n === 1 ? 15 : 26;
  const pic = async (name, opts = {}) => shot(page, `${String(k++).padStart(2, '0')}-r${n}-${name}.png`, { step: n === 1 ? 'review1' : 'review2', how, ...opts });
  try {
    for (const person of def.people.filter((x) => !x.decider)) {
      const acts = plan[person.id];
      if (!acts) continue;
      const as = api(served.tokens[person.id]);
      for (const [v, [score, works, turn]] of Object.entries(acts.score)) await as('PUT', 'score', { version: v, score, works, turn_down: turn });
      for (const m of acts.marks || []) await as('PUT', 'mark', m);
      await as('POST', 'hand-in', {});
    }
    const me = def.people.find((x) => x.decider);
    const acts = plan[me.id];
    const as = api(served.tokens[me.id]);
    await page.goto(served.links[me.id]);
    await page.locator('.bar').waitFor();
    await page.waitForTimeout(1500);
    await pic('arrive');
    for (const [v, [score, works, turn]] of Object.entries(acts.score)) {
      const group = page.getByRole('radiogroup', { name: `If ${nameOf(v)} were our site: a score from 1 to 5` });
      await group.getByRole('radio', { name: String(score) }).click();
      await group.locator('[aria-checked="true"]').waitFor();
      const column = page.locator('.column').filter({ has: group });
      if (works) { await column.getByLabel('One thing that works').fill(works); await column.getByLabel('One thing that works').press('Tab'); }
      if (turn) { await column.getByLabel(/turn it down/).fill(turn); await column.getByLabel(/turn it down/).press('Tab'); }
    }
    const target = acts.decide.approve || acts.decide.base;
    if (acts.onScreen) {
      // A mark on one part, made by clicking it in the version.
      const m = acts.onScreen;
      const frame = page.frameLocator(`iframe[data-version="${target}"]`).first();
      const part = frame.locator(`[data-section="${m.part}"]`).first();
      await part.scrollIntoViewIfNeeded();
      await part.click({ position: { x: 30, y: 10 } });
      const editor = page.getByRole('group', { name: /^Mark / }).first();
      await editor.getByRole('button', { name: m.verdict, exact: true }).click();
      await editor.getByRole('button', { name: m.aspect, exact: true }).click();
      await editor.getByRole('button', { name: m.way, exact: true }).click();
      await editor.locator('textarea').fill(m.comment);
      await page.waitForTimeout(400);
      await pic('mark-a-part');
      await editor.getByRole('button', { name: 'Save mark' }).click();
      await page.locator('.bar__progress', { hasText: '1 mark' }).waitFor();
    }
    await page.waitForTimeout(500);
    if (n === 1) await pic('scored');
    const viewed = async (width) => { for (let i = 0; i < 50; i++) { const st = await as('GET', 'state'); if (st.mine.views.some((x) => x.version === target && x.width === width)) return true; await page.waitForTimeout(200); } return false; };
    await page.getByRole('button', { name: `Look closer at ${nameOf(target)}` }).first().click();
    await page.getByRole('group', { name: 'Width' }).getByRole('button', { name: 'Desktop' }).click();
    if (!(await viewed('desktop'))) throw new Error('the desktop view was not counted');
    await page.waitForTimeout(1200);
    if (n === 1) await pic('look-closer-desktop');
    await page.getByRole('group', { name: 'Width' }).getByRole('button', { name: 'Phone' }).click();
    if (!(await viewed('phone'))) throw new Error('the phone view was not counted');
    await page.waitForTimeout(1200);
    await pic('look-closer-phone');
    await page.getByRole('button', { name: 'Hand in my marks' }).click();
    await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
    await page.getByRole('button', { name: 'Decide', exact: true }).first().click();
    await page.locator('section.decide').waitFor();
    await page.waitForTimeout(600);
    const facts = page.locator('section.facts li.fact');
    const listed = await facts.count();
    if (listed) await page.locator('section.facts').scrollIntoViewIfNeeded();
    if (listed) await pic('facts-to-confirm');
    for (let i = 0; i < listed; i++) {
      const item = facts.nth(i);
      const says = (await item.locator('.fact__says').innerText()).trim();
      const hit = Object.entries(acts.decide.facts || {}).find(([re]) => new RegExp(re, 'i').test(says));
      if (!hit) continue;
      await item.getByRole('button', { name: hit[1] === 'confirm' ? 'Confirm' : 'Drop', exact: true }).click();
      await item.locator(`.fact__answer--${hit[1]}`).waitFor();
    }
    if (acts.decide.base) {
      await page.locator('fieldset.base').getByLabel(nameOf(acts.decide.base)).check();
      await page.waitForTimeout(800);
      const items = page.locator('li.line-item');
      const count = await items.count();
      for (let i = 0; i < count; i++) {
        const text = (await items.nth(i).innerText()).replace(/\s+/g, ' ');
        const hit = Object.entries(acts.decide.answers).find(([re]) => new RegExp(re, 'i').test(text));
        const answer = hit ? hit[1] : 'later';
        const label = { accept: /^(Accept|Agree to reopen)$/, decline: /^Decline$/, later: /^After launch$/ }[answer];
        await items.nth(i).getByRole('button', { name: label }).click();
        await items.nth(i).locator('button[aria-pressed="true"]').waitFor();
      }
      await page.locator('section.decide').scrollIntoViewIfNeeded();
      await pic('decide', { full: true, maxHeight: 4000 });
      await page.getByRole('button', { name: 'Send the accepted changes for the next drafts' }).click();
      await page.getByText(/Sent: the next drafts/).first().waitFor();
    } else {
      // A must-have no site here can have (the marketing lead's Instagram feed) is no box to tick:
      // the owner chooses what the site does in its place, on the screen, before approving. The
      // approval's picture shows the choice above the ticks.
      const cannot = page.locator('section.cannot li.cannot__one');
      results.cannot = [];
      for (let i = 0; i < await cannot.count(); i++) {
        const item = cannot.nth(i);
        const asked = (await item.locator('.cannot__asked').innerText()).trim();
        const hit = Object.entries(acts.decide.instead || {}).find(([re]) => new RegExp(re, 'i').test(asked));
        if (!hit) throw new Error(`no choice planned for: ${asked}`);
        const button = item.locator(`button[data-key$=":${hit[1]}"]`);
        const words = (await button.innerText()).trim();
        await button.click();
        await item.locator(`button[data-key$=":${hit[1]}"][aria-pressed="true"]`).waitFor();
        results.cannot.push({ asked, chose: words });
      }
      const box = page.locator('.approve__one').filter({ hasText: `(version ${acts.decide.approve})` });
      const ticks = box.locator('label.check');
      const tickList = [];
      for (let i = 0; i < await ticks.count(); i++) tickList.push((await ticks.nth(i).innerText()).trim());
      results.ticks = tickList;
      // Each of these was read on the round's built pages before it was ticked (see the report).
      // Approval waits until every line is ticked: each must-have once seen, and each ban
      // ("Online ordering", "Pop-ups"), listed apart and marked "Banned", once checked absent.
      const TICK = /opening hours and address on every page|menu on the page|Allergen information|page for private dining|Online ordering|Pop-ups/;
      for (let i = 0; i < tickList.length; i++) if (TICK.test(tickList[i])) { await ticks.nth(i).getByRole('checkbox').check(); await page.waitForTimeout(200); }
      await page.waitForTimeout(600);
      results.why = await box.locator('.why li').allInnerTexts().catch(() => []);
      await box.scrollIntoViewIfNeeded();
      await pic('approve', { full: true, maxHeight: 4000 });
      const button = box.getByRole('button', { name: `Approve version ${acts.decide.approve}` });
      if (await button.isDisabled()) throw new Error(`approval held: ${results.why.join(' | ')}`);
      await button.click();
      await page.getByText(new RegExp(`Approved: version ${acts.decide.approve}`)).first().waitFor();
      await page.waitForTimeout(500);
      await pic('approved');
    }
    const r = await fetch(`${served.url}/v1/round/outcome`, { headers: { authorization: `Bearer ${served.manage}` } });
    const outcome = await r.json();
    if (r.status !== 200) throw new Error(`outcome ${r.status} ${JSON.stringify(outcome)}`);
    const file = path.join(work, `outcome-${n}.json`);
    writeJson(file, outcome);
    const next = execFileSync('node', ['bin/next-round.js', site, '--outcome', file, '--write'], { cwd: root, encoding: 'utf8' });
    fs.writeFileSync(path.join(work, `next-round-${n}.txt`), next);
    console.log(next);
    // Each version of the round at full size, as the screen's "full size" opens it.
    if (n === 1) for (const v of def.versions) {
      await page.goto(`${served.url}/v/${v.id}/`);
      await page.waitForTimeout(800);
      await shot(page, `14${v.id === 'd1' ? 'a' : 'b'}-version-${v.id}.png`, { full: true, maxHeight: 3200, step: 'versions', how: `Version ${v.id} (${v.name}) of round 1, as the review serves it: a draft, built by the generator from the brief.` });
    }
  } finally {
    await served.close();
  }
}
try {
  await round(1);
  await round(2);
  writeJson(path.join(work, 'review-results.json'), results);
} finally {
  if (problems.length) console.log('browser problems:', problems);
  await browser.close();
}
