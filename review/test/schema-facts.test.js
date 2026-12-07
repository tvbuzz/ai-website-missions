// The facts the site's schema data lacks that only the company can give, on the review screen
// beside approval: its pages elsewhere, the day each case study was first published and who wrote
// it, and who writes its articles. Each says what it is worth on the schema score; the decision-
// maker gives it, or answers that there is none, before approving, and the next build follows.
// The company, its people and every fact typed here are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome, schemaFactsLeft } from '../next-round.js';
import { buildSite } from '../../core/build.js';
import { loadSite } from '../../core/foundation/load.js';
import { serveReview } from '../serve.js';
import { profileAddress, schemaAnswer } from '../src/schema-facts.js';
import { makeStore, scoreAll, sample, siteCopy, tmp, readBrief, writeBrief, browser } from './helpers.js';

const all = [['d1', 4], ['d2', 3], ['d3', 2]];
const CASES = 'content/pages/case-studies';

// A copy of the sample at round 1, with none of the facts only the company can give: no pages
// elsewhere, and no day or author on either case study. Its articles keep their authors.
function bareSite() {
  const site = siteCopy(sample, (b) => { const x = briefAsOf(b, 1); delete x.company.profiles; return x; });
  for (const f of fs.readdirSync(path.join(site, CASES))) {
    const file = path.join(site, CASES, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^date: .*\n/m, '').replace(/^author: .*\n/m, ''));
  }
  return site;
}

async function roundOne(site = bareSite()) {
  const r1 = await buildReview({ siteDir: site, outDir: tmp('r1'), browser: false, quiet: true });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  return { site, r1, s, opened, md, assessor, office };
}
const handAllIn = async (...people) => { for (const p of people) { await scoreAll(p, all); assert.equal((await p.post('hand-in')).status, 200); } };

// One accepted change, so that the round can be sent on to the next drafts with its answers.
async function sendWithOneChange({ s, opened, md, assessor }) {
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' });
  return async () => {
    await md.put('base', { version: 'd1' });
    for (const l of (await md.state()).data.decide.lines) assert.equal((await md.put('answer', { line: l.key, answer: 'accept' })).status, 200);
    const sent = await md.post('send');
    assert.equal(sent.status, 200, sent.text);
    return (await s.manage(opened.manage).get('outcome')).data;
  };
}

test('the round lists each fact the schema data lacks, once, with what it costs on the schema score', async () => {
  const { r1 } = await roundOne();
  const list = r1.definition.schema_facts;
  assert.deepEqual(list.map((f) => f.id).sort(), ['case_study_author:p8', 'case_study_author:p9', 'case_study_date:p8', 'case_study_date:p9', 'profiles']);
  const of = (id) => list.find((f) => f.id === id);
  assert.equal(of('profiles').cost, 3);
  assert.ok(of('case_study_date:p8').cost > 0 && of('case_study_date:p8').cost < 3, String(of('case_study_date:p8').cost));
  assert.equal(of('case_study_date:p8').proof, 'p8');
  assert.deepEqual(of('case_study_date:p8').pages, ['/case-studies/business-park-heating/']);
  assert.deepEqual(r1.record.schema_facts.map((f) => f.id).sort(), list.map((f) => f.id).sort());
  // The sample as it is lacks none: the round lists none, and approval waits on none.
  const full = await buildReview({ siteDir: siteCopy(sample, (b) => briefAsOf(b, 1)), outDir: tmp('full'), browser: false, quiet: true });
  assert.deepEqual(full.definition.schema_facts, []);
});

test('only the decision-maker answers, once handed in; what they type is checked, and approval waits until each is answered', async () => {
  const r = await roundOne();
  const { md, assessor, office } = r;
  assert.equal((await assessor.put('schema-fact', { fact: 'profiles', answer: 'none' })).status, 403, 'not the decision-maker');
  assert.equal((await md.put('schema-fact', { fact: 'profiles', answer: 'none' })).status, 409, 'not before they hand in');
  await handAllIn(md, assessor, office);
  const refused = async (body, pattern) => { const x = await md.put('schema-fact', body); assert.equal(x.status, 422, x.text); assert.match(x.data.message, pattern); };
  await refused({ fact: 'p7', answer: 'none' }, /lists no such fact/);
  await refused({ fact: 'profiles', answer: 'maybe' }, /Give the fact, or answer that there is none/);
  await refused({ fact: 'profiles', answer: 'give', profiles: [] }, /at least one address/);
  await refused({ fact: 'profiles', answer: 'give', profiles: ['http://profiles.example/larkfield'] }, /starts with https/);
  await refused({ fact: 'profiles', answer: 'give', profiles: ['https://user:pw@profiles.example/x'] }, /starts with https/);
  await refused({ fact: 'profiles', answer: 'give', profiles: ['https://127.0.0.1/x'] }, /starts with https/);
  await refused({ fact: 'profiles', answer: 'give', day: '2025-01-01' }, /addresses alone/);
  await refused({ fact: 'profiles', answer: 'none', profiles: ['https://profiles.example/x'] }, /carries nothing else/);
  await refused({ fact: 'case_study_date:p8', answer: 'give', day: '2025-02-30' }, /as it is on the calendar/);
  await refused({ fact: 'case_study_date:p8', answer: 'give', day: '2027-01-01' }, /has not come yet/);
  await refused({ fact: 'case_study_author:p8', answer: 'give', name: 'The team' }, /named person/);
  await refused({ fact: 'case_study_author:p8', answer: 'give', name: 'Sam​ Okafor' }, /shows as nothing/);
  await refused({ fact: 'case_study_author:p8', answer: 'give', name: 'Sam Okafor', note: 'x' }, /takes no "note"/);

  const before = (await md.state()).data.decide;
  assert.equal(before.schema_facts.list.length, 5);
  assert.match(before.approve.d1.why.join(' '), /only your company can give: give each of the 5, or answer that there is none, under "Facts only you can give"/);

  const ok = async (body) => { const x = await md.put('schema-fact', body); assert.equal(x.status, 200, x.text); return x.data.decide; };
  await ok({ fact: 'profiles', answer: 'give', profiles: ['https://Profiles.example/larkfield', 'https://profiles.example/larkfield'] });
  await ok({ fact: 'case_study_date:p8', answer: 'give', day: '2025-06-02' });
  await ok({ fact: 'case_study_author:p8', answer: 'give', name: '  Sam   Okafor ', job_title: 'Lead surveyor', profiles: ['https://profiles.example/sam-okafor'] });
  await ok({ fact: 'case_study_date:p9', answer: 'none' });
  const d = await ok({ fact: 'case_study_author:p9', answer: 'none' });
  assert.deepEqual(d.schema_facts.answers.profiles.given, { profiles: ['https://profiles.example/larkfield'] }, 'kept as a browser writes it, once');
  assert.deepEqual(d.schema_facts.answers['case_study_author:p8'].given, { name: 'Sam Okafor', job_title: 'Lead surveyor', profiles: ['https://profiles.example/sam-okafor'] });
  assert.ok(!d.approve.d1.why.some((w) => /only your company can give/.test(w)), d.approve.d1.why.join(' | '));
  // An answer cleared is asked again.
  const cleared = await md.del('schema-fact', { fact: 'case_study_date:p9' });
  assert.equal(cleared.status, 200);
  assert.match(cleared.data.decide.approve.d1.why.join(' '), /give it, or answer that there is none/);
  // A new decision-maker answers them again, as the facts and the choices.
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  assert.deepEqual((await assessor.state()).data.decide.schema_facts.answers, {});
});

test('the answers reach the brief and the next build: given facts are stated and leave the list; one said none is shown, and not asked again', async () => {
  const r = await roundOne();
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  const give = (body) => r.md.put('schema-fact', body).then((x) => assert.equal(x.status, 200, x.text));
  await give({ fact: 'profiles', answer: 'give', profiles: ['https://profiles.example/larkfield'] });
  await give({ fact: 'case_study_date:p8', answer: 'give', day: '2025-06-02' });
  await give({ fact: 'case_study_author:p8', answer: 'give', name: 'Sam Okafor', job_title: 'Lead surveyor', profiles: ['https://profiles.example/sam-okafor'] });
  await give({ fact: 'case_study_date:p9', answer: 'give', day: '2025-09-15' });
  await give({ fact: 'case_study_author:p9', answer: 'none' });
  const outcome = await send();
  assert.deepEqual(outcome.schema_facts.map((f) => [f.id, f.answer, f.by]).sort(), [
    ['case_study_author:p8', 'give', 's1'], ['case_study_author:p9', 'none', 's1'], ['case_study_date:p8', 'give', 's1'], ['case_study_date:p9', 'give', 's1'], ['profiles', 'give', 's1'],
  ]);

  const { brief } = applyOutcome(readBrief(r.site), outcome);
  const line = (id) => brief.proof.find((p) => p.id === id);
  assert.deepEqual(brief.company.profiles, ['https://profiles.example/larkfield']);
  assert.equal(line('p8').published, '2025-06-02');
  assert.deepEqual(line('p8').author, { name: 'Sam Okafor', job_title: 'Lead surveyor', profiles: ['https://profiles.example/sam-okafor'] });
  assert.equal(line('p9').published, '2025-09-15');
  assert.equal(line('p9').author, undefined);
  assert.deepEqual(brief.approval.facts_not_given, [{ fact: 'case_study_author', proof: 'p9', by: 's1', at: '2026-03-02', round: 1 }]);
  assert.deepEqual(schemaFactsLeft(readBrief(r.site), outcome), []);
  writeBrief(r.site, brief);
  loadSite(r.site, { allowDraft: true }); // a brief the generator reads, in its locked format

  // The next draft states what was given.
  const b = await buildSite({ siteDir: r.site, outDir: tmp('next'), draft: true, quiet: true });
  const graph = (file) => [...fs.readFileSync(path.join(b.pub, file), 'utf8').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => { const g = JSON.parse(m[1]); return g['@graph'] || [g]; });
  const article = graph('case-studies/business-park-heating/index.html').find((n) => n['@type'] === 'Article');
  assert.equal(article.datePublished.slice(0, 10), '2025-06-02');
  assert.match(article.author['@id'], /sam-okafor/);
  assert.ok(graph('index.html').some((n) => (n.sameAs || []).includes('https://profiles.example/larkfield')));
  assert.deepEqual(b.schemaFacts.missing.map((f) => f.id), ['case_study_author:p9']);

  // Round 2 lists the one said none, with when, and does not wait on it.
  const r2 = await buildReview({ siteDir: r.site, outDir: tmp('r2'), browser: false, quiet: true });
  assert.deepEqual(r2.definition.schema_facts.map((f) => [f.id, f.not_given]), [['case_study_author:p9', { by: 's1', at: '2026-03-02', round: 1 }]]);
  const s2 = await makeStore();
  const opened = await s2.open(r2.definition);
  const md2 = s2.as(opened.links.s1);
  for (const p of [md2, s2.as(opened.links.s2), s2.as(opened.links.s3)]) {
    const st = (await p.state()).data;
    for (const v of st.versions.filter((x) => x.choosable)) assert.equal((await p.put('score', { version: v.id, score: 3 })).status, 200);
    assert.equal((await p.post('hand-in')).status, 200);
  }
  const why = Object.values((await md2.state()).data.decide.approve).flatMap((a) => a.why).join(' ');
  assert.doesNotMatch(why, /only your company can give/);
  // Given later, it leaves the list of what was not given.
  assert.equal((await md2.put('schema-fact', { fact: 'case_study_author:p9', answer: 'give', name: 'Ada Brennan', job_title: 'Surveyor' })).status, 200);
});

test("a writer for the articles becomes the brief's person, who signs them; another name than the brief's person is left for the team", async () => {
  const site = bareSite();
  for (const f of fs.readdirSync(path.join(site, 'content/articles'))) {
    const file = path.join(site, 'content/articles', f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^author:\n(?: {2}.*\n)+/m, '').replace(/^author: .*\n/m, '').replace(/^reviewer: .*\n/m, ''));
  }
  const r = await roundOne(site);
  const writer = r.r1.definition.schema_facts.find((f) => f.id === 'articles_writer');
  assert.ok(writer && writer.pages.length >= 5 && writer.cost > 5, JSON.stringify(writer));
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  assert.equal((await r.md.put('schema-fact', { fact: 'articles_writer', answer: 'give', name: 'Morgan Ashdown' })).status, 422, 'a job, as the site shows the person');
  assert.equal((await r.md.put('schema-fact', { fact: 'articles_writer', answer: 'give', name: 'Morgan Ashdown', job_title: 'Managing director', profiles: ['https://profiles.example/morgan-ashdown'] })).status, 200);
  const outcome = await send();
  const { brief } = applyOutcome(readBrief(r.site), outcome);
  assert.deepEqual(brief.company.person, { name: 'Morgan Ashdown', job_title: 'Managing director', profiles: ['https://profiles.example/morgan-ashdown'], signs_articles: true });
  writeBrief(r.site, brief);
  const b = await buildSite({ siteDir: r.site, outDir: tmp('next'), draft: true, quiet: true });
  assert.ok(!b.schemaFacts.missing.some((f) => f.id === 'articles_writer'), JSON.stringify(b.schemaFacts.missing));

  // The brief names another person already: nothing is written over them.
  const other = readBrief(r.site);
  other.company.person = { name: 'Priya Raman', job_title: 'Energy analyst' };
  const left = schemaFactsLeft(other, outcome);
  assert.equal(left.length, 1);
  assert.match(left[0], /Morgan Ashdown \(Managing director\) as the one who writes the articles, and the brief names Priya Raman/);
});

test('an outcome that does not hold is refused, and nothing is written', async () => {
  const r = await roundOne();
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  await r.md.put('schema-fact', { fact: 'case_study_date:p8', answer: 'give', day: '2025-06-02' });
  const outcome = await send();
  const brief = readBrief(r.site);
  const bad = (change, pattern) => { const o = structuredClone(outcome); change(o); assert.throws(() => applyOutcome(brief, o), pattern); };
  bad((o) => { o.schema_facts[0].by = 's2'; }, /answered by s2, who did not decide/);
  bad((o) => { o.schema_facts[0].proof = 'p1'; }, /p1 is not a case study/);
  bad((o) => { o.schema_facts[0].given.day = '2030-01-01'; }, /not a day before the answer/);
  bad((o) => { o.schema_facts.push({ ...o.schema_facts[0] }); }, /twice/);
  bad((o) => { o.schema_facts[0].fact = 'favourite_colour'; }, /a way this does not know/);
});

test('addresses and answers are checked as plain text, never as markup', () => {
  assert.equal(profileAddress('https://profiles.example/a b'), null);
  assert.equal(profileAddress('javascript:alert(1)'), null);
  assert.equal(profileAddress('https://profiles.example/<b>x</b>'), null);
  assert.equal(profileAddress('https://profiles.example/"onmouseover="x'), null);
  assert.equal(profileAddress('https://profiles.example:8443/x'), null);
  assert.equal(profileAddress('https://localhost/x'), null);
  assert.equal(profileAddress('https://PROFILES.example'), 'https://profiles.example/');
  const fact = { id: 'case_study_author:p8', fact: 'case_study_author' };
  const a = schemaAnswer(fact, { answer: 'give', name: '<b>Sam</b> Okafor' }, '2026-03-02');
  assert.equal(a.ok, true);
  assert.equal(a.kept.given.name, '<b>Sam</b> Okafor', 'kept as text; the build escapes every value');
});

test('on the screen: the decision-maker sees what each fact is worth, gives one, says none to another, and approval stops waiting', { skip: browser.skip }, async () => {
  browser.need();
  const site = bareSite();
  const out = tmp('give-screen');
  await buildReview({ siteDir: site, outDir: out, browser: false, quiet: true });
  const served = await serveReview({ dir: out });
  const chrome = await browser.chromium.launch();
  try {
    const ctx = await chrome.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(served.links.s1);
    await page.locator('.bar').waitFor();
    for (const [name, n] of [['Measured', '5'], ['On site', '3'], ['Briefing', '2']]) {
      await page.getByRole('radiogroup', { name: `If ${name} were our site: a score from 1 to 5` }).getByRole('radio', { name: n }).click();
      await page.getByRole('radiogroup', { name: `If ${name} were our site: a score from 1 to 5` }).locator('[aria-checked="true"]').waitFor();
    }
    await page.getByRole('button', { name: 'Hand in my marks' }).click();
    await page.locator('.pill--done', { hasText: 'Handed in' }).waitFor();
    await page.getByRole('button', { name: 'Decide' }).click();
    const box = page.getByRole('region', { name: 'Facts only you can give' });
    await box.waitFor();
    assert.match(await box.locator('.facts__left').innerText(), /^5 of 5 still to answer\. Still missing: about \d+(\.\d)? points\.$/);
    assert.match(await box.locator('[data-schema-fact="profiles"] .fact__where').innerText(), /Worth about 3 points\./);
    assert.match(await page.locator('.approve__one .why').first().innerText(), /under "Facts only you can give"/);

    const profiles = box.locator('[data-schema-fact="profiles"]');
    await profiles.getByLabel(/^Addresses, starting https:/).fill('https://profiles.example/<b>larkfield</b>');
    await profiles.getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => /not a public web address/.test(document.getElementById('live').textContent));
    await profiles.getByLabel(/^Addresses, starting https:/).fill('https://profiles.example/larkfield');
    await profiles.getByRole('button', { name: 'Save' }).click();
    await box.locator('[data-schema-fact="profiles"] .fact__answer', { hasText: 'Given: https://profiles.example/larkfield' }).waitFor();
    await box.locator('[data-schema-fact="case_study_date:p8"]').getByRole('button', { name: 'There is none' }).click();
    await box.locator('[data-schema-fact="case_study_date:p8"] .fact__answer', { hasText: 'there is none' }).waitFor();
    const author = box.locator('[data-schema-fact="case_study_author:p8"]');
    await author.getByLabel('Their name, as it should be shown').fill('<i>Sam</i> Okafor');
    await author.getByRole('button', { name: 'Save' }).click();
    await author.locator('.fact__answer', { hasText: 'Given: <i>Sam</i> Okafor' }).waitFor();
    assert.equal(await box.locator('i').count(), 0, 'never read as markup');
    for (const id of ['case_study_date:p9', 'case_study_author:p9']) {
      await box.locator(`[data-schema-fact="${id}"]`).getByRole('button', { name: 'There is none' }).click();
      await box.locator(`[data-schema-fact="${id}"] .fact__answer`).waitFor();
    }
    assert.match(await box.locator('.facts__left').innerText(), /^All 5 answered\./);
    assert.doesNotMatch(await page.locator('.approve__one').first().innerText(), /Facts only you can give/);
    // Another person's screen offers no answer: the facts are the decision-maker's.
    const other = await ctx.newPage();
    await other.goto(served.links.s2);
    await other.locator('.bar').waitFor();
    assert.equal(await other.getByRole('button', { name: 'Decide' }).count(), 0);
    assert.deepEqual(errors.filter((e) => !/422/.test(e)), [], 'no error but the refused address, and nothing the screen\'s policy refused');
    await ctx.close();
  } finally {
    await chrome.close();
    await served.close();
  }
});
