// Two things real clients do at approval. They ask for something no site built here can have,
// like a live Instagram feed: the round names it, says why in plain words, offers what we can do
// instead, and approval goes ahead once the decision-maker has chosen, with the must-have still
// in the brief and the choice in the approval's words. And they ban things, like online ordering
// or pop-ups: the approval asks them to confirm each is absent, never to tick it as if it were
// there. The company, its people and their words are the sample's, made up, with three rules
// added in the words of an invented restaurant's people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { cannotBuild, CANNOT_BUILD } from '../src/cannot-build.js';
import { makeStore, scoreAll, definition, sample, siteCopy, readBrief, tmp, browser } from './helpers.js';

const FEED = 'Our Instagram feed on the home page';

// The sample as round 2 found it, with an impossible must-have and two bans to confirm.
export function withAsks(b) {
  const x = briefAsOf(b, 1);
  for (const p of x.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
  x.approval = { ...x.approval, state: 'direction_chosen', chosen_direction: 'd1', rounds: [{ n: 1, version: 'd1-r1', changes: [{ setting: '/taste/colour/saturation', from: 'moderate', to: 'muted', what: 'Calmer colours (asked by Lead energy assessor)', asked_by: 's2' }] }] };
  x.must_haves.push({ id: 'm8', text: FEED, by: ['s3'], kind: 'integration', scope: 'home_page', check: { type: 'human_review' } });
  x.must_nots.push({ id: 'n6', text: 'Online ordering', by: ['s1'], kind: 'feature', check: { type: 'human_review' } });
  x.must_nots.push({ id: 'n7', text: 'Pop-ups', by: ['s2'], kind: 'feature', check: { type: 'human_review' } });
  return x;
}

test('what we can\'t build is told by its words: a feed or a shop is, a link to one is not, and a ban never is', () => {
  const feed = cannotBuild({ text: FEED });
  assert.equal(feed.kind, 'social_feed');
  assert.equal(feed.what, 'A live feed of posts from Instagram');
  assert.match(feed.why, /runs no other company's code/);
  assert.deepEqual(feed.instead.map((i) => i.id), ['link']);
  assert.match(feed.instead[0].text, /^A link to your Instagram page/);
  for (const [text, kind] of [
    ['Show our latest TikTok videos', 'social_feed'], ['Our YouTube video playing on the home page', 'video_player'],
    ['An embedded Google map of the restaurant', 'map'], ['A way to order bread online for collection', 'shop'],
    ['An online shop for our loose-leaf teas', 'shop'], ['Book a table with live availability', 'booking'],
    ['A live chat in the corner', 'chat'], ['A members\' area for our clients', 'accounts'], ['Readers can leave comments on articles', 'comments'],
  ]) assert.equal(cannotBuild({ text })?.kind, kind, text);
  for (const text of [
    'A link to our Instagram', 'Links to our Instagram and Facebook pages in the footer', 'A way to book a repair',
    'A way to book a survey call on every page', 'Our phone number where a visitor never has to look for it', 'Opening hours on every page',
  ]) assert.equal(cannotBuild({ text }), null, text);
  // A must-not is something to keep off the site, which every site here can do.
  assert.equal(cannotBuild({ text: 'Online ordering' }, 'must_not'), null);
  assert.equal(cannotBuild({ text: 'Online ordering', list: 'must_not' }), null);
  // Every entry offers at least one thing we can do, in plain words.
  for (const e of CANNOT_BUILD) assert.ok(e.instead('x').length >= 1 && e.instead('x').every((i) => i.text.length > 20), e.id);
});

test('the store: a must-have we can\'t build waits for a choice, never for a tick; a ban is confirmed absent; a new decision-maker chooses again', async () => {
  const cannot = [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }];
  const def = definition();
  for (const v of def.versions) v.checks = { ...v.checks, cannot, human: [{ id: 'n6', list: 'must_not', text: 'Online ordering' }] };
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1', 5], ['d2', 3], ['d3', 2]]);
  await md.post('view', { version: 'd1', width: 'desktop' });
  await md.post('view', { version: 'd1', width: 'phone' });
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'link' })).status, 409, 'not before their own marks are in');
  await md.post('hand-in');

  let a = (await md.state()).data.decide.approve.d1;
  assert.deepEqual(a.why, [
    `One must-have is something we can't build: choose what to do instead under "What we can't build" ("${FEED}").`,
    'Confirm that each thing banned is not on this version: "Online ordering".',
  ]);
  assert.deepEqual(a.human, [{ id: 'n6', list: 'must_not', text: 'Online ordering' }]);
  assert.deepEqual(a.cannot[0].choices.map((c) => c.id), ['link', 'leave_out']);
  // A tick cannot say the feed is there: it is not one of the things to tick.
  assert.equal((await md.put('tick', { version: 'd1', rule: 'm8' })).status, 422);
  // Only the ways offered, and only the decision-maker.
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'feed' })).status, 422);
  assert.equal((await md.put('cannot', { rule: 'm2', choice: 'link' })).status, 422);
  assert.equal((await assessor.put('cannot', { rule: 'm8', choice: 'link' })).status, 403);
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'leave_out' })).status, 200);
  assert.match((await md.state()).data.decide.approve.d1.statement, /as I chose: "Our Instagram feed on the home page" \(left out\)\.$/);
  assert.equal((await md.put('cannot', { rule: 'm8', choice: 'link' })).status, 200, 'the last choice counts');
  assert.equal((await md.put('tick', { version: 'd1', rule: 'n6' })).status, 200);
  a = (await md.state()).data.decide.approve.d1;
  assert.deepEqual(a.why, []);
  assert.equal(a.statement, `I approve version d1 of Measured as the design of our site. The full site will now be built from it. It does not have what can't be built here, as I chose: "${FEED}" (in its place: a link to your Instagram page in the footer of every page, which search engines also read as yours).`);
  // The choice is the decision-maker's: handed to another, it is theirs to make again.
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  const next = (await assessor.state()).data.decide;
  assert.deepEqual(next.cannot, {});
  assert.match(next.approve.d1.why.join(' '), /something we can't build/);
  // The history keeps each choice as it came.
  const history = (await s.manage(opened.manage).get('round')).data.history;
  assert.deepEqual(history.filter((h) => h.act === 'cannot').map((h) => h.body.choice), ['leave_out', 'link']);
});

test('a round with an Instagram feed and two bans reaches approval: the feed named and chosen for, the bans confirmed absent, and the brief keeping all three', { skip: browser.skip }, async () => {
  browser.need();
  const site = siteCopy(sample, withAsks);
  const r2 = await buildReview({ siteDir: site, outDir: tmp('asks'), quiet: true, previews: false });
  const v = r2.definition.versions[0];
  // Before this, the feed was a box to tick "it is there", which no version could ever honestly be.
  assert.deepEqual(v.checks.cannot.map((r) => [r.id, r.text, r.kind, r.instead.map((i) => i.id)]), [['m8', FEED, 'social_feed', ['link']]]);
  assert.deepEqual(v.checks.human, [
    { id: 'n3', list: 'must_not', text: 'No stock photographs of handshakes' },
    { id: 'n6', list: 'must_not', text: 'Online ordering' },
    { id: 'n7', list: 'must_not', text: 'Pop-ups' },
  ]);
  assert.deepEqual([v.checks.must_haves_met, v.checks.must_nots_clear, v.checks.reasons], [true, true, []]);
  assert.deepEqual(r2.record.versions[0].checks.cannot_build, [FEED]);

  const s = await makeStore();
  const opened = await s.open(r2.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1-r1', 4]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1-r1', 5]]);
  await md.post('view', { version: 'd1-r1', width: 'desktop' });
  await md.post('view', { version: 'd1-r1', width: 'phone' });
  await md.post('hand-in');
  const before = (await md.state()).data.decide.approve['d1-r1'].why;
  assert.deepEqual(before, [
    `One must-have is something we can't build: choose what to do instead under "What we can't build" ("${FEED}").`,
    'Confirm that each thing banned is not on this version: "No stock photographs of handshakes", "Online ordering", "Pop-ups".',
  ]);
  await md.put('cannot', { rule: 'm8', choice: 'link' });
  for (const rule of ['n3', 'n6', 'n7']) await md.put('tick', { version: 'd1-r1', rule });
  const { statement, why } = (await md.state()).data.decide.approve['d1-r1'];
  assert.deepEqual(why, []);
  assert.equal((await md.post('approve', { version: 'd1-r1', statement })).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.decision.cannot_build.map((c) => [c.rule, c.text, c.choice, c.by]), [['m8', FEED, 'link', 's1']]);
  assert.match(outcome.decision.cannot_build[0].instead, /^A link to your Instagram page/);
  assert.deepEqual(outcome.decision.human_checks.map((h) => h.rule).sort(), ['n3', 'n6', 'n7']);

  const { brief } = applyOutcome(readBrief(site), outcome);
  assert.equal(brief.status, 'approved');
  // Nothing is dropped: the must-have and the bans stand in the brief, in the people's words.
  assert.deepEqual(brief.must_haves.find((r) => r.id === 'm8'), withAsks(readBrief(sample)).must_haves.find((r) => r.id === 'm8'));
  assert.deepEqual(brief.must_nots.slice(-2).map((r) => r.text), ['Online ordering', 'Pop-ups']);
  // The approval says what was chosen in its place, in words the brief keeps.
  assert.match(brief.approval.statement, /"Our Instagram feed on the home page" \(in its place: a link to your Instagram page/);
  assert.deepEqual(brief.approval.human_checks.map((h) => h.rule).sort(), ['n3', 'n6', 'n7']);
  // An outcome whose choice is about words the brief does not hold, or not in the approval's words, is refused.
  const other = structuredClone(outcome);
  other.decision.cannot_build[0].text = 'Our TikTok feed';
  assert.throws(() => applyOutcome(readBrief(site), other), /a must-have this brief does not hold in those words/);
  const unsaid = structuredClone(outcome);
  unsaid.decision.statement = 'I approve version d1-r1 of Measured as the design of our site. The full site will now be built from it.';
  assert.throws(() => applyOutcome(readBrief(site), unsaid), /the approval's words do not name "Our Instagram feed on the home page"/);
});

test('the screen: what we can\'t build is named with why and a choice, bans are marked as bans, and approval opens once both are done', { skip: browser.skip }, async () => {
  browser.need();
  const { serveReview } = await import('../serve.js');
  const out = tmp('asks-screen');
  await buildReview({ siteDir: siteCopy(sample, withAsks), outDir: out, quiet: true, previews: false });
  const served = await serveReview({ dir: out });
  const chrome = await browser.chromium.launch();
  try {
    const api = (who, method, what, body) => fetch(`${served.url}/api/review/${what}`, { method, headers: { authorization: `Bearer ${served.tokens[who]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    for (const p of ['s2', 's3', 's1']) await api(p, 'PUT', 'score', { version: 'd1-r1', score: 4, works: '', turn_down: '' });
    for (const width of ['desktop', 'phone']) await api('s1', 'POST', 'view', { version: 'd1-r1', width });
    for (const p of ['s2', 's3', 's1']) await api(p, 'POST', 'hand-in', {});
    const page = await (await chrome.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(served.links.s1);
    await page.getByRole('button', { name: 'Decide' }).click();
    const cannot = page.locator('.cannot');
    await cannot.waitFor();
    assert.match(await cannot.innerText(), /You asked for: .?Our Instagram feed on the home page.?[\s\S]*A live feed of posts from Instagram: we can't build it\./);
    const bans = page.locator('.ticks--must_not');
    assert.match(await bans.locator('legend').innerText(), /Must never be on the site: confirm each is absent/);
    assert.deepEqual(await bans.locator('.ban__what').allInnerTexts(), ['No stock photographs of handshakes', 'Online ordering', 'Pop-ups']);
    assert.equal(await bans.locator('.ban').count(), 3);
    assert.equal(await page.locator('.ticks--must_have').count(), 0, 'no ban is listed with the must-haves');
    const approve = page.getByRole('button', { name: 'Approve version d1-r1' });
    assert.equal(await approve.isDisabled(), true);
    await page.getByRole('button', { name: /^Instead: A link to your Instagram page/ }).click();
    await page.locator('.cannot', { hasText: 'All 1 chosen.' }).waitFor();
    for (let i = 0; i < 3; i++) {
      await bans.locator('input[type=checkbox]').nth(i).check();
      await page.waitForFunction((n) => document.querySelectorAll('.ticks--must_not input:checked').length >= n, i + 1);
    }
    await page.locator('.statement', { hasText: 'as I chose: "Our Instagram feed on the home page" (in its place: a link to your Instagram page' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.approve__one .btn--primary').disabled);
    assert.deepEqual(errors, []);
  } finally {
    await chrome.close();
    await served.close();
  }
});

test('a must-have we can\'t build is chosen for only where a version that can be chosen lists it', async () => {
  // From the second round on, earlier versions are shown to compare: they cannot be chosen or
  // approved, so a must-have only one of them lists is never asked about, and a choice for it
  // would be kept, shown nowhere and never reach the outcome. The tenth join's mend.
  const def = definition();
  const [d1, , d3] = def.versions;
  d3.choosable = false;
  d3.checks = { ...d3.checks, cannot: [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }] };
  assert.equal(d1.checks?.cannot, undefined);
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1', 4], ['d2', 3]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1', 5], ['d2', 3]]);
  await md.post('hand-in');
  const r = await md.put('cannot', { rule: 'm8', choice: 'link' });
  assert.equal(r.status, 422);
  assert.match(r.data.message, /no such must-have/);
});

// From the tenth join's separate look: must-haves we build were read as ones we can't. A must-have
// is read clause by clause; a feed's word must stand next to the network's name; a booking needs
// its free times or a calendar to book in; words about what the client doesn't do ask for words.
test('must-haves we build are not read as ones we can\'t', () => {
  for (const text of [
    'A table of our live music nights', 'Our calendar of events, and how to book a table by phone',
    'Our latest case studies, and our LinkedIn', 'Say plainly that we don\'t sell online', 'A page on how we keep your passwords safe',
    'Our latest news and our Facebook page', 'Explain that we have no online shop', 'No login needed to read anything',
    'Our latest projects, plus our Instagram handle', 'A calendar of upcoming workshops', 'Live music on Fridays, and how to book',
  ]) assert.equal(cannotBuild({ text }), null, text);
  for (const [text, kind] of [
    ['Show our latest LinkedIn posts', 'social_feed'], ['Latest posts from Instagram and Facebook', 'social_feed'],
    ['Our LinkedIn feed, and a contact form', 'social_feed'], ['A booking calendar', 'booking'],
    ['Clients book appointments in a calendar that shows free slots', 'booking'], ['Table reservations with real-time availability', 'booking'],
    ['We sell online and ship worldwide', 'shop'], ['A password-protected area for trade customers', 'accounts'],
  ]) assert.equal(cannotBuild({ text })?.kind, kind, text);
  // What is shown names the clause that asks for it.
  assert.equal(cannotBuild({ text: 'Our case studies, and our latest Instagram posts' }).what, 'A live feed of posts from Instagram');
});

// From the tenth join's separate look (read there, run here first). A choice counts only as the
// present decision-maker's, as a tick does: one written as the role moved is not theirs. And a
// choice kept for a rule that no version that can be chosen lists (written before that was
// refused) can still be taken back.
test('only the present decision-maker\'s choice opens approval, and a stray choice can be taken back', async () => {
  const cannot = [{ id: 'm8', text: FEED, ...cannotBuild({ text: FEED }) }];
  const def = definition();
  for (const v of def.versions) v.checks = { ...v.checks, cannot };
  const s = await makeStore();
  const opened = await s.open(def);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 3]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1', 5], ['d2', 3], ['d3', 2]]);
  await md.post('hand-in');
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  // The old decision-maker's choice, written as the role moved (here, straight into the store).
  const round = (await s.db.prepare('SELECT id FROM rounds').first()).id;
  await s.db.prepare("INSERT INTO cannot_build (round_id, rule, choice, by, at) VALUES (?1, 'm8', 'link', 's1', 0)").bind(round).run();
  let why = (await assessor.state()).data.decide.approve.d1.why.join(' ');
  assert.match(why, /something we can't build/, 'the old decision-maker\'s choice is not the new one\'s');
  assert.equal((await assessor.put('cannot', { rule: 'm8', choice: 'leave_out' })).status, 200);
  why = (await assessor.state()).data.decide.approve.d1.why.join(' ');
  assert.doesNotMatch(why, /something we can't build/);
  // A choice kept for a rule no choosable version lists any more: taken back, not refused.
  await s.db.prepare("INSERT INTO cannot_build (round_id, rule, choice, by, at) VALUES (?1, 'm99', 'link', 's2', 0)").bind(round).run();
  assert.equal((await assessor.del('cannot', { rule: 'm99' })).status, 200);
  assert.equal((await s.db.prepare("SELECT COUNT(*) AS n FROM cannot_build WHERE rule = 'm99'").first()).n, 0);
  assert.equal((await assessor.del('cannot', { rule: 'm99' })).status, 422, 'gone now, and listed by no version');
  assert.equal((await md.del('cannot', { rule: 'm8' })).status, 403, 'only the decision-maker');
});
