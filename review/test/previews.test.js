// The drawings of layout changes: each line that would change how the version is laid out is
// shown, before Accept, as the version drawn with that one change. Here: which changes a round
// draws, that each drawing is what the next build makes once that line alone is accepted, how
// the store hands drawings to lines, what it refuses, and the screen in a browser, at a
// desktop's width and a phone's. The company and its people are the sample's, made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { layoutChanges, briefWith } from '../previews.js';
import { drawnOf, changeKey } from '../src/lines.js';
import { applyOutcome } from '../next-round.js';
import { serveReview } from '../serve.js';
import { buildSite } from '../../core/build.js';
import { pageForDisk } from '../../core/handover.js';
import { sample, tmp, makeStore, scoreAll, siteCopy, readBrief, writeBrief, browser, ADMIN } from './helpers.js';

const FIRST = '/arrangement/first_screen';
const LISTS = '/arrangement/lists';
const FACE = '/taste/type/heading_class';
const ORDER = '/section_order';

// --- which changes are drawn ---------------------------------------------------------------

// A version as a round defines it: enough for the list of its layout changes.
const version = (over = {}) => ({
  id: 'd1', direction: 'd1', name: 'Measured', origin: { looks: { first_screen: 'figures', lists: 'cards' }, section_order: ['hero', 'proof_bar', 'offers', 'faq', 'cta_band'] },
  looks: { first_screen: 'figures', lists: 'cards' }, arrangement: {}, settings: { '/taste/layout/hero': 'figures', '/taste/layout/grid': 'cards', [FACE]: 'serif_modern' },
  section_order: ['hero', 'proof_bar', 'offers', 'faq', 'cta_band'], addable: ['team'], choosable: true, ...over,
});

test('a version is drawn with each first screen, each way of setting out lists, each heading typeface and each part moved, left out or added, once each', () => {
  const v = version();
  const all = layoutChanges(v);
  const keys = all.map((c) => changeKey(c.setting, c.to));
  assert.equal(new Set(keys).size, keys.length, 'each change once');
  // Never the look it has now.
  assert.ok(!all.some((c) => c.setting === FIRST && c.to === 'figures'));
  assert.ok(!all.some((c) => c.setting === LISTS && c.to === 'cards'));
  assert.ok(!all.some((c) => c.setting === FACE && c.to === 'serif_modern'));
  assert.ok(all.some((c) => c.setting === FIRST && c.to === 'statement' && c.focus === 'hero'));
  assert.ok(all.some((c) => c.setting === LISTS && c.to === 'ruled_columns'));
  assert.ok(all.some((c) => c.setting === FACE && c.to === 'slab'));
  // The first screen is never left out or moved; another part may move above it.
  const orders = all.filter((c) => c.setting === ORDER);
  assert.ok(orders.every((c) => c.to.includes('hero')));
  // One step up for the questions is one step down for the offers: one drawing, both marked.
  const swap = orders.filter((c) => c.op.move && c.to.join() === 'hero,proof_bar,faq,offers,cta_band');
  assert.equal(swap.length, 1);
  assert.equal(swap[0].focus, 'faq offers');
  assert.ok(orders.some((c) => c.op.drop === 'faq' && c.focus === 'cta_band'), 'a part left out points at the part that takes its place');
  assert.ok(orders.some((c) => c.op.add === 'team' && c.op.where === 'high' && c.to.join() === 'hero,team,proof_bar,offers,faq,cta_band'));
  assert.ok(orders.every((c) => /^order-[0-9a-f]{12}$/.test(c.slug)));
});

test('a change a line would only record for a person is not drawn: a look the brief locked, a typeface it locked, a third structural change', () => {
  const locked = layoutChanges(version(), new Set(['/taste/layout/hero', FACE]));
  assert.ok(!locked.some((c) => c.setting === FIRST), 'a first screen the brief locked is reopened, never built by a round');
  assert.ok(!locked.some((c) => c.setting === FACE));
  // Two of the three (first screen, lists, parts) differ from the direction already: no third.
  const far = version({ looks: { first_screen: 'statement', lists: 'ruled_columns' } });
  const changes = layoutChanges(far);
  assert.ok(!changes.some((c) => c.op.add), 'adding a part would make a third');
  assert.ok(changes.some((c) => c.setting === FIRST), 'another first screen is still one of the two');
});

test('a drawing is built from the brief with that one change as the approval\'s next round', () => {
  const brief = { status: 'ready', stakeholders: [{ id: 's1', is_decider: true }], approval: { state: 'directions_shown', rounds: [{ n: 1, version: 'd1-r1', changes: [] }, { n: 2, version: 'x', changes: [] }] } };
  const c = { setting: FIRST, from: null, to: 'statement', op: {} };
  const next = briefWith(brief, version(), 2, c, 's1');
  assert.equal(next.approval.state, 'direction_chosen');
  assert.equal(next.approval.chosen_direction, 'd1');
  assert.deepEqual(next.approval.rounds.map((r) => [r.n, r.version]), [[1, 'd1-r1'], [2, 'd1-r2']]);
  assert.deepEqual(next.approval.rounds[1].changes.map((x) => [x.setting, x.to, x.asked_by]), [[FIRST, 'statement', 's1']]);
  assert.equal(next.status, 'directions_shown');
  assert.equal(brief.approval.state, 'directions_shown', 'the brief itself is not touched');
});

test('a line gets the drawing of its change, says where the build drew something else, says why one would not build, and names the versions that already have it', () => {
  const d1 = version({ previews: [
    { setting: FIRST, to: 'statement', path: '/v/d1/preview-first-screen-statement.html', focus: 'hero', drew: { first_screen: 'statement' } },
    { setting: FIRST, to: 'proof_led', path: '/v/d1/preview-first-screen-proof_led.html', focus: 'hero', drew: { first_screen: 'figures' } },
    { setting: ORDER, to: ['hero', 'proof_bar', 'faq', 'cta_band'], cannot: 'The brief requires What we offer on the home page: the next drafts could not be built without it.' },
    { setting: ORDER, to: ['hero', 'proof_bar', 'faq', 'offers', 'cta_band'], path: '/v/d1/preview-order-aaaaaaaaaaaa.html', focus: 'faq offers', drew: { parts: ['hero', 'proof_bar', 'faq', 'offers', 'cta_band'] } },
  ] });
  const d2 = version({ id: 'd2', direction: 'd2', looks: { first_screen: 'statement', lists: 'cards' }, section_order: ['hero', 'faq', 'offers', 'cta_band'] });
  const d3 = version({ id: 'd3', direction: 'd3', looks: { first_screen: 'proof_led', lists: 'cards' }, section_order: ['hero', 'proof_bar', 'faq', 'cta_band'], choosable: false });
  const def = { versions: [d1, d2, d3] };
  const line = (changes, over = {}) => ({ kind: 'setting', changes, reopens: [], breaks: [], ...over });
  const order = ['hero', 'proof_bar', 'offers', 'faq', 'cta_band'];

  const statement = drawnOf(def, d1, line([{ setting: FIRST, from: null, to: 'statement' }]));
  assert.deepEqual(statement, { preview: { path: '/v/d1/preview-first-screen-statement.html', focus: 'hero' }, seen_on: ['d2'] });
  // The build had content for no client's result to lead with: it drew its own first screen.
  assert.equal(drawnOf(def, d1, line([{ setting: FIRST, from: null, to: 'proof_led' }])).preview.otherwise, true);
  assert.deepEqual(drawnOf(def, d1, line([{ setting: FIRST, from: null, to: 'proof_led' }])).seen_on, ['d3']);
  const drop = drawnOf(def, d1, line([{ setting: ORDER, from: order, to: ['hero', 'proof_bar', 'faq', 'cta_band'] }], { kind: 'order', op: { drop: 'offers' } }));
  assert.equal(drop.preview, null);
  assert.match(drop.cannot, /requires What we offer/);
  assert.deepEqual(drop.seen_on, ['d3'], 'a version that has no offers on its home page');
  const up = drawnOf(def, d1, line([{ setting: ORDER, from: order, to: ['hero', 'proof_bar', 'faq', 'offers', 'cta_band'] }], { kind: 'order', op: { move: 'faq', by: -1 } }));
  assert.equal(up.preview.path, '/v/d1/preview-order-aaaaaaaaaaaa.html');
  assert.equal(up.preview.otherwise, undefined);
  assert.deepEqual(up.seen_on, ['d2'], 'the questions above the offers');
  // No drawing for a record, a line that reopens or breaks a settled point, or two changes at once.
  for (const over of [{ kind: 'record' }, { reopens: ['locked'] }, { breaks: [{ rule: 'h1' }] }]) assert.equal(drawnOf(def, d1, line([{ setting: FIRST, from: null, to: 'statement' }], over)).preview, null);
  assert.equal(drawnOf(def, d1, line([{ setting: FIRST, from: null, to: 'statement' }, { setting: LISTS, from: null, to: 'rows' }])).preview, null);
  // Not a layout change: nothing drawn, nobody pointed at.
  assert.deepEqual(drawnOf(def, d1, line([{ setting: '/taste/colour/saturation', from: 'moderate', to: 'muted' }])), { preview: null, seen_on: [] });
});

test('a line that puts back what an earlier round accepted is drawn both ways the first time: as the version is now, and with the change', () => {
  const d1 = version({ previews: [{ setting: FIRST, to: 'statement', path: '/v/d1/preview-first-screen-statement.html', focus: 'hero', drew: { first_screen: 'statement' } }] });
  const def = { versions: [d1] };
  const back = (settled, over = {}) => ({ kind: 'setting', changes: [{ setting: FIRST, from: 'figures', to: 'statement' }], reopens: ['The first screen was settled in round 1'], breaks: [], undoes: [{ round: 1, setting: FIRST, settled }], ...over });
  // The first time it comes back, the choice is built either way (lines.js marks it `settles`).
  const first = drawnOf(def, d1, back(false, { settles: true }));
  assert.deepEqual(first.preview, { path: '/v/d1/preview-first-screen-statement.html', focus: 'hero' });
  assert.deepEqual(first.keep, { path: '/v/d1/preview-as-is.html#focus=hero', focus: 'hero' });
  // Putting back what the decision-maker settled reopens it with the team: no round builds it.
  const again = drawnOf(def, d1, back(true));
  assert.equal(again.preview, null);
  assert.equal(again.keep, undefined);
});

// --- the sample's round, drawn ----------------------------------------------------------------

let site;
let r1;
let served;
let chrome;
before(async () => {
  site = siteCopy(sample, (b) => briefAsOf(b, 1));
  r1 = await buildReview({ siteDir: site, outDir: tmp('drawn'), browser: false, quiet: true });
  if (browser.skip || !browser.chromium) return;
  served = await serveReview({ dir: r1.out });
  chrome = await browser.chromium.launch();
});
after(async () => { await chrome?.close(); await served?.close(); });

const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const KEEP = (f) => !['_headers', '_redirects'].includes(f) && !/^assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js$/.test(f);

test('the round draws every layout change of each version that can be chosen: inert pages in the round\'s folder, allowed by the version\'s policy', () => {
  const headers = read(r1.out, 'public/_headers');
  const record = JSON.parse(read(r1.out, 'review.json'));
  for (const v of r1.definition.versions) {
    const drawn = v.previews.filter((p) => p.path);
    assert.ok(drawn.length >= 20, `${v.id}: ${drawn.length} drawings`);
    assert.equal(record.versions.find((x) => x.version === v.id).drawn, drawn.length);
    for (const setting of [FIRST, LISTS, FACE, ORDER]) assert.ok(drawn.some((p) => p.setting === setting), `${v.id} draws ${setting}`);
    for (const p of drawn) {
      const html = read(r1.out, 'public', p.path);
      // The review's own small script alone, and none of the frames' or the site's (bar the
      // page's schema data, which runs nothing).
      assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).filter((x) => x !== '<script type="application/ld+json">'), ['<script src="/_review/preview.js" defer>'], p.path);
      assert.match(html, /<html\b[^>]*data-preview-focus="[a-z_ ]+"/);
      for (const name of p.focus.split(' ')) assert.match(html, new RegExp(`data-section="${name}"`), `${p.path} has the part it points at`);
      // Every picture, drawing and font it asks for is in the round's folder.
      for (const [, src] of html.matchAll(/(?:src|href)="(\/v\/[^"#?]+)"/g)) assert.ok(fs.existsSync(path.join(r1.out, 'public', src)) || fs.existsSync(path.join(r1.out, 'public', src, 'index.html')), `${p.path} needs ${src}`);
      // Its inline style (another typeface is another style) is allowed where it is served.
      for (const [, css] of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
        const hash = `'sha256-${createHash('sha256').update(css).digest('base64')}'`;
        assert.ok(headers.split('\n').some((l) => l.includes(`/v/${v.id}/*`)) && headers.includes(hash), `${p.path}: its style is allowed`);
      }
    }
    // A drawing of another typeface has a style of its own.
    const face = drawn.find((p) => p.setting === FACE);
    assert.notEqual(read(r1.out, 'public', face.path).match(/<style>[\s\S]*?<\/style>/)?.[0], read(r1.out, 'public/v', v.id, 'index.html').match(/<style>[\s\S]*?<\/style>/)?.[0]);
    // What would not build is listed with why, and drawn nowhere.
    for (const p of v.previews.filter((x) => x.cannot)) assert.equal(p.path, undefined);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(r1.definition)) < 192 * 1024, 'the definition stays well inside what the store takes');
});


// The decision-maker's round, with the assessor's asks on Measured, up to the list of lines.
const ASKS = [
  { part: 'hero', verdict: 'change', aspect: 'first_screen', way: 'statement' },
  { part: 'case_studies', verdict: 'change', aspect: 'lists', way: 'ruled' },
  { part: 'faq', verdict: 'change', aspect: 'layout', way: 'move_up' },
  { part: 'insights', verdict: 'drop' },
  { part: 'offers', verdict: 'drop' },
  { part: 'problem', verdict: 'change', aspect: 'typeface', way: 'slab' },
];
async function decided(def) {
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const a of ASKS) assert.equal((await assessor.put('mark', { version: 'd1', page: '/', comment: '', ...a })).status, 200, a.part);
  for (const p of [assessor, office, md]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 2]]); assert.equal((await p.post('hand-in')).status, 200); }
  await md.put('base', { version: 'd1' });
  return { s, opened, md, lines: (await md.state()).data.decide.lines };
}

test('each line\'s drawing is the page the next build makes once that line alone is accepted', async () => {
  const { lines } = await decided(r1.definition);
  const drawnLines = lines.filter((l) => l.preview);
  assert.deepEqual(drawnLines.map((l) => l.what.split(':')[0]).sort(), ['A slab serif', 'In ruled columns', 'Leave Articles out of the home page', 'Move Questions up the home page', 'One strong sentence'].sort());
  const offers = lines.find((l) => /Leave What we offer out/.test(l.what));
  assert.equal(offers.preview, undefined);
  assert.equal(offers.cannot_draw, 'The brief requires What we offer on the home page: the next drafts could not be built without it.');
  assert.deepEqual(lines.find((l) => /In ruled columns/.test(l.what)).seen_on, ['d2'], 'On site already sets its lists out in ruled columns');

  for (const l of drawnLines) {
    // A round of its own, where only that line is accepted and sent.
    const { s, opened, md } = await decided(r1.definition);
    for (const x of lines) assert.equal((await md.put('answer', { line: x.key, answer: x.key === l.key ? 'accept' : 'decline' })).status, 200);
    assert.equal((await md.post('send')).status, 200, l.what);
    const outcome = (await s.manage(opened.manage).get('outcome')).data;
    const next = siteCopy(site);
    writeBrief(next, applyOutcome(readBrief(site), outcome).brief);
    const b = await buildSite({ siteDir: next, outDir: tmp('next'), draft: true, quiet: true });
    const files = fs.readdirSync(b.pub, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(b.pub, path.join(e.parentPath, e.name)).split(path.sep).join('/')).filter(KEEP);
    const made = pageForDisk(read(b.pub, 'index.html'), 'index.html', (f) => files.includes(f), new URL(b.pages[0].url).origin);
    const drawing = read(r1.out, 'public', l.preview.path)
      .replace(/ data-preview-focus="[^"]*" data-preview-says="[^"]*"/, '')
      .replace('<script src="/_review/preview.js" defer></script>\n', '');
    assert.equal(drawing, made, `${l.what}: drawn as it is built`);
  }
});

test('the store refuses a definition whose drawings are not the version\'s own pages, or name no change it draws', async () => {
  const s = await makeStore();
  const bad = (edit) => { const d = structuredClone(r1.definition); edit(d.versions[0]); return d; };
  for (const edit of [
    (v) => { v.previews[0].path = '/v/d2/preview-first-screen-statement.html'; },
    (v) => { v.previews[0].path = 'https://elsewhere.example/x.html'; },
    (v) => { v.previews[0].setting = '/taste/colour/saturation'; },
    (v) => { v.previews[0].focus = '<script>'; },
    (v) => { v.previews.push({ setting: ORDER, to: ['hero', 'faq'], cannot: 'x', path: '/v/d1/preview-x.html' }); },
    (v) => { v.choosable = false; },
  ]) {
    const r = await s.call(ADMIN, 'POST', '/v1/rounds', bad(edit));
    assert.equal(r.status, 422, r.text);
    assert.match(r.data.message, /drawings/);
  }
  assert.equal((await s.call(ADMIN, 'POST', '/v1/rounds', r1.definition)).status, 201);
});

// --- the screen, in a browser --------------------------------------------------------------------

async function toDecide(options) {
  const ctx = await chrome.newContext(options);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('popup', (p) => p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }));
  await page.goto(served.links.s1);
  await page.getByRole('button', { name: 'Decide' }).click();
  await page.locator('.lines').waitFor();
  return { ctx, page, errors };
}

test('in a browser: each layout line shows its drawing beside it at a desktop\'s width and under it on a phone; answering keeps the drawings, and nothing is refused', { skip: browser.skip }, async () => {
  browser.need();
  const t = served.tokens;
  const api = (tok, method, p, body) => fetch(`${served.url}/api/review/${p}`, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  for (const a of ASKS) await api(t.s2, 'PUT', 'mark', { version: 'd1', page: '/', comment: '', ...a });
  for (const who of ['s2', 's3', 's1']) {
    for (const [v, n] of [['d1', 4], ['d2', 3], ['d3', 2]]) await api(t[who], 'PUT', 'score', { version: v, score: n, works: '', turn_down: '' });
    await api(t[who], 'POST', 'hand-in', {});
  }
  await api(t.s1, 'PUT', 'base', { version: 'd1' });

  for (const [label, options] of [['desktop', { viewport: { width: 1440, height: 1000 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }]]) {
    const { ctx, page, errors } = await toDecide(options);
    const items = page.locator('.line-item');
    assert.equal(await items.count(), 6, label);
    assert.equal(await page.locator('.drawing').count(), 5, `${label}: every layout line but the one that would not build`);
    const first = items.filter({ hasText: 'One strong sentence' });
    const frame = first.locator('.drawing iframe');
    assert.equal(await frame.getAttribute('src'), '/v/d1/preview-first-screen-statement.html');
    await first.getByText('How Measured would look with this change alone: what Accept would build.').waitFor();
    // Beside the line at a desktop's width, under it on a phone; drawn at that screen's width.
    const [text, fig] = [await first.locator('.line-item__text').boundingBox(), await first.locator('.drawing').boundingBox()];
    if (label === 'desktop') { assert.ok(fig.x > text.x + text.width - 1, 'beside'); assert.match(await frame.getAttribute('style'), /width: 1280px/); }
    else { assert.ok(fig.y >= text.y + text.height - 1, 'under'); assert.match(await frame.getAttribute('style'), /width: 390px/); assert.ok(fig.x + fig.width <= 390, 'inside the screen'); }
    // The drawing shows the change, marks the part, and its links lead nowhere.
    const inside = page.frameLocator('.line-item:has-text("One strong sentence") .drawing iframe');
    await inside.locator('[data-section="hero"][data-preview-changed]').waitFor();
    const moved = page.frameLocator('.line-item:has-text("Move Questions up") .drawing iframe');
    await moved.locator('[data-section="faq"][data-preview-changed]').waitFor();
    assert.equal(await moved.locator('[data-preview-changed]').count(), 2, 'both parts that swap places');
    assert.equal(await moved.locator('.review-preview-note').count(), 0, 'no note inside the screen');
    // The one that would not build says why, and points at no drawing.
    await items.filter({ hasText: 'Leave What we offer out' }).getByText('Not drawn. The brief requires What we offer on the home page').waitFor();
    // A version on screen that already has the look: one press shows it.
    await items.filter({ hasText: 'In ruled columns' }).getByText('On site already has this.').waitFor();
    // Answering a line keeps every drawing where it is: none is loaded again.
    await page.evaluate(() => { for (const f of document.querySelectorAll('.drawing iframe')) f.dataset.kept = 'yes'; });
    await first.getByRole('button', { name: 'Decline' }).click();
    await first.locator('.choice--decline[aria-pressed="true"]').waitFor();
    assert.equal(await page.locator('.drawing iframe[data-kept="yes"]').count(), 5);
    await first.getByRole('button', { name: 'Accept' }).click();
    await first.locator('.choice--accept[aria-pressed="true"]').waitFor();
    assert.equal(await page.locator('.drawing iframe[data-kept="yes"]').count(), 5);
    // Nor does a screen that only grows shorter, as a phone's bar comes in as one scrolls.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: size.height - 120 });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.drawing iframe[data-kept="yes"]').count(), 5, `${label}: kept when only the height changes`);
    await page.setViewportSize(size);
    // Opened full size, it says what it is.
    const [tab] = await Promise.all([page.waitForEvent('popup'), first.getByRole('link', { name: 'Open it full size' }).click()]);
    await tab.locator('.review-preview-note', { hasText: 'Measured, drawn with one change: A first screen of' }).waitFor();
    await tab.close();
    await items.filter({ hasText: 'In ruled columns' }).getByRole('button', { name: "Look at On site's home page" }).click();
    await page.locator('iframe[data-version="d2"]').waitFor();
    assert.deepEqual(errors, [], `${label}: no error, and nothing a policy refused`);
    await ctx.close();
  }
});
