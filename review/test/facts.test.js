// The facts the drafts mark "to confirm", on the review screen beside approval: the
// decision-maker confirms, corrects or drops each, and the next build follows. The sample is
// made up, and so is every word typed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome, applySettingsFacts } from '../next-round.js';
import { buildSite } from '../../core/build.js';
import { loadSite } from '../../core/foundation/load.js';
import { serveReview } from '../serve.js';
import { ADMIN, makeStore, scoreAll, sample, siteCopy, tmp, readBrief, writeBrief, browser } from './helpers.js';

const all = [['d1', 4], ['d2', 3], ['d3', 2]];
const PRINT_WORKS = 'Print works, Bradford (roof insulation): gas use down 17% over the first year.';
const CORRECTED = 'Print works, Leeds (roof insulation): gas use down 15% over the first year.';
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(html|xml|json|txt)$/.test(e.name)).map((e) => path.join(e.parentPath, e.name));
const everything = (pub) => files(pub).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
const read = (pub, rel) => fs.readFileSync(path.join(pub, rel), 'utf8');

// Round 1 of a copy of the sample, opened, everyone handed in: the decision-maker's turn.
async function roundOne(editSite, editBrief) {
  const site = siteCopy(sample, (b) => { const x = briefAsOf(b, 1); editBrief?.(x); return x; });
  if (editSite) {
    const file = path.join(site, 'site.json');
    fs.writeFileSync(file, `${JSON.stringify(editSite(JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2)}\n`);
  }
  const r1 = await buildReview({ siteDir: site, outDir: tmp('r1'), browser: false, quiet: true, previews: false });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  return { site, r1, s, opened, md, assessor, office };
}
const handAllIn = async (...people) => { for (const p of people) { await scoreAll(p, all); assert.equal((await p.post('hand-in')).status, 200); } };

// One accepted change, so that the round can be sent to the next drafts with the facts' answers.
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

test('the round lists each fact the drafts mark "to confirm", with the words it says and the pages it stands on', async () => {
  const { r1 } = await roundOne();
  const facts = r1.definition.facts;
  assert.deepEqual(facts.map((f) => [f.id, f.from, f.kind, f.says, f.may.join()]), [
    ['p7', 'proof', 'statistic', 'Over 400 buildings surveyed', 'confirm,correct,drop'],
    ['p9', 'proof', 'case_study', PRINT_WORKS, 'confirm,correct,drop'],
  ]);
  // Where each version's draft marks it: the home page, the case studies, the file for assistants.
  assert.ok(facts[0].on.includes('/') && facts[0].on.includes('llms.txt'), facts[0].on.join());
  assert.ok(facts[1].on.includes('/') && facts[1].on.includes('/case-studies/'), facts[1].on.join());
  // A line that may not be shown is no question for anyone: it is not listed.
  assert.ok(!facts.some((f) => f.id === 'p5'));
});

test('only the decision-maker answers a fact, once they have handed in; a correction is outside text, bounded and cleaned', async () => {
  const r = await roundOne();
  const { md, assessor, office } = r;
  assert.equal((await assessor.put('fact', { fact: 'p7', answer: 'confirm' })).status, 403, 'not the decision-maker');
  assert.equal((await md.put('fact', { fact: 'p7', answer: 'confirm' })).status, 409, 'not before they hand in');
  await handAllIn(md, assessor, office);
  const refused = async (body, pattern) => { const x = await md.put('fact', body); assert.equal(x.status, 422, x.text); assert.match(x.data.message, pattern); };
  await refused({ fact: 'p5', answer: 'confirm' }, /This round lists no such fact/);
  await refused({ fact: 'p7', answer: 'maybe' }, /answered confirm, correct, drop/);
  await refused({ fact: 'p7', answer: 'confirm', words: 'Over 500' }, /Only a correction carries words/);
  await refused({ fact: 'p7', answer: 'correct', words: '' }, /Type the words as they should stand/);
  await refused({ fact: 'p7', answer: 'correct', words: 'over 400 BUILDINGS surveyed!' }, /Those are the words as they stand: confirm them instead/);
  await refused({ fact: 'p7', answer: 'correct', words: 'Over 350​ buildings surveyed' }, /shows as nothing/);
  await refused({ fact: 'p7', answer: 'correct', words: 'x'.repeat(301) }, /longer than 300 letters/);

  // Before any answer, approval says which facts wait, by their words.
  const before = (await md.state()).data.decide;
  assert.deepEqual(before.facts.list.map((f) => f.id), ['p7', 'p9']);
  assert.match(before.approve.d1.why.join(' '), /Some facts on the pages still wait for the company to confirm them: confirm, correct or drop each of the 2 under "Facts to confirm" \("Over 400 buildings surveyed"; "Print works, Bradford/);

  assert.equal((await md.put('fact', { fact: 'p7', answer: 'confirm' })).status, 200);
  const fixed = await md.put('fact', { fact: 'p9', answer: 'correct', words: `  ${CORRECTED.replace(' ', '  ')}\n` });
  assert.equal(fixed.status, 200, fixed.text);
  const d = fixed.data.decide;
  assert.deepEqual(d.facts.answers.p7.answer, 'confirm');
  assert.deepEqual([d.facts.answers.p9.answer, d.facts.answers.p9.words, d.facts.answers.p9.by], ['correct', CORRECTED, 's1'], 'blanks of every width are one space, the ends trimmed');
  assert.ok(!d.approve.d1.why.some((w) => /facts on the pages/.test(w)), 'every fact answered: approval no longer waits on them');
  // Changed, then cleared: the last answer counts, and the history keeps each.
  assert.equal((await md.put('fact', { fact: 'p7', answer: 'drop' })).status, 200);
  assert.equal((await md.del('fact', { fact: 'p7' })).status, 200);
  assert.equal((await md.del('fact', { fact: 'p7' })).status, 404);
  assert.match((await md.state()).data.decide.approve.d1.why.join(' '), /confirm, correct or drop it under "Facts to confirm" \("Over 400 buildings surveyed"\)/);
  const history = (await r.s.manage(r.opened.manage).get('round')).data.history.filter((h) => ['fact', 'unfact'].includes(h.act)).map((h) => [h.act, h.by, h.body.fact, h.body.answer ?? null]);
  assert.deepEqual(history, [['fact', 's1', 'p7', 'confirm'], ['fact', 's1', 'p9', 'correct'], ['fact', 's1', 'p7', 'drop'], ['unfact', 's1', 'p7', null]]);

  // A new decision-maker starts the facts again, as the list.
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  assert.deepEqual((await assessor.state()).data.decide.facts.answers, {});
});

test('confirmed and corrected facts reach the next build: the mark is gone, the corrected words show, and copy that still says the old words stops the build by name', async () => {
  const r = await roundOne();
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  await r.md.put('fact', { fact: 'p7', answer: 'confirm' });
  await r.md.put('fact', { fact: 'p9', answer: 'correct', words: CORRECTED });
  const outcome = await send();
  // The outcome keeps who answered what, and when, and what each fact said then.
  assert.deepEqual(outcome.facts.map((f) => [f.id, f.answer, f.by, f.was, f.words ?? null]), [['p7', 'confirm', 's1', 'Over 400 buildings surveyed', null], ['p9', 'correct', 's1', PRINT_WORKS, CORRECTED]]);
  assert.match(outcome.facts[0].at, /^2026-03-02T/);

  const { brief } = applyOutcome(readBrief(r.site), outcome);
  const line = (id) => brief.proof.find((p) => p.id === id);
  assert.deepEqual([line('p7').may_show, line('p7').confirmed_by, line('p7').confirmed_at, line('p7').text], ['yes', 's1', '2026-03-02', 'Over 400 buildings surveyed']);
  assert.deepEqual([line('p9').may_show, line('p9').confirmed_by, line('p9').text], ['yes', 's1', CORRECTED]);
  // The old words stay, as a line that may not be shown, right after the line they were.
  assert.deepEqual(brief.proof.map((p) => p.id).slice(brief.proof.findIndex((p) => p.id === 'p9'), brief.proof.findIndex((p) => p.id === 'p9') + 2), ['p9', 'p9-old-r1']);
  assert.deepEqual([line('p9-old-r1').text, line('p9-old-r1').may_show, line('p9-old-r1').type], [PRINT_WORKS, 'no', 'statistic']);
  assert.match(line('p9-old-r1').note, /before s1 corrected them at review round 1, 2026-03-02/);
  writeBrief(r.site, brief);
  loadSite(r.site, { allowDraft: true }); // a brief the generator reads, in its locked format

  // The case study's own copy still says 17% and Bradford: the next draft stops on the old figure, by name.
  await assert.rejects(buildSite({ siteDir: r.site, outDir: tmp('stale'), draft: true, quiet: true }), (e) => {
    assert.match(e.message, /p9-old-r1/);
    assert.match(e.message, /17%/);
    assert.match(e.message, /print-works-roof/);
    return true;
  });
  // The team writes the case from the corrected line; then the draft builds.
  const caseFile = path.join(r.site, 'content/pages/case-studies/print-works-roof.md');
  fs.writeFileSync(caseFile, fs.readFileSync(caseFile, 'utf8').replace('A print works, Bradford', 'A print works, Leeds').replace('"17%"', '"15%"'));
  const b = await buildSite({ siteDir: r.site, outDir: tmp('next'), draft: true, quiet: true });
  const marked = b.manifest.unconfirmed.marked.map((m) => m.fact);
  assert.ok(!marked.includes('p7') && !marked.includes('p9'), `no mark on a confirmed or corrected fact: ${marked.join()}`);
  assert.doesNotMatch(read(b.pub, 'index.html'), /class="to-confirm"/);
  assert.match(read(b.pub, 'case-studies/index.html'), /15%/);
  assert.match(read(b.pub, 'case-studies/print-works-roof/index.html'), /Leeds/);
  assert.doesNotMatch(everything(b.pub), /17%|Bradford/);
});

test('a dropped fact is gone from every page, both feeds, llms.txt and the schema data, and leaves no link to a page that is not there', async () => {
  const r = await roundOne();
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  await r.md.put('fact', { fact: 'p7', answer: 'drop' });
  await r.md.put('fact', { fact: 'p9', answer: 'drop' });
  const outcome = await send();
  const { brief } = applyOutcome(readBrief(r.site), outcome);
  for (const id of ['p7', 'p9']) {
    const p = brief.proof.find((x) => x.id === id);
    assert.equal(p.may_show, 'no');
    assert.equal(p.confirmed_by, undefined, 'a drop confirms nothing');
    assert.match(p.note, /Dropped by s1 at review round 1, 2026-03-02: never shown\./);
  }
  writeBrief(r.site, brief);
  const b = await buildSite({ siteDir: r.site, outDir: tmp('dropped'), draft: true, quiet: true });
  const text = everything(b.pub);
  assert.doesNotMatch(text, /17%|Bradford|Over 400 buildings|400\+/);
  assert.ok(!fs.existsSync(path.join(b.pub, 'case-studies/print-works-roof/index.html')), 'the case that stood on the dropped line is not built');
  assert.doesNotMatch(text, /print-works-roof/, 'no page, feed or file links to it');
  for (const f of files(b.pub).filter((x) => x.endsWith('.html'))) assert.doesNotMatch(jsonLd(fs.readFileSync(f, "utf8")), /17%|Bradford|400 buildings/, f);
  // A link the team wrote to the case that is gone stops the build, by name: no page ships a link that leads nowhere.
  const article = path.join(r.site, 'content/articles/planning-a-retrofit-in-phases.md');
  fs.appendFileSync(article, '\nSee [the print works](/case-studies/print-works-roof/).\n');
  await assert.rejects(buildSite({ siteDir: r.site, outDir: tmp('link'), draft: true, quiet: true }), /links to \/case-studies\/print-works-roof\/, which this build leaves out/);
  // The rest of the home page's figures stand: the hole closes up.
  assert.match(read(b.pub, 'index.html'), /Surveying commercial buildings since/);
  assert.equal(b.manifest.unconfirmed.marked.length, 0, 'nothing left to mark');
});

test('a correction is the decision-maker\'s text: escaped on every page and in the schema data, and kept in the brief\'s own format', async () => {
  // An award the company has not confirmed yet: the proof bar names it, in full.
  const r = await roundOne(null, (b) => b.proof.push({ id: 'p10', type: 'award', text: 'Shortlisted, Yorkshire Green Business Awards', may_show: 'confirm_first' }));
  assert.deepEqual(r.r1.definition.facts.map((f) => f.id), ['p7', 'p9', 'p10']);
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  const words = 'Shortlisted, <b>Yorkshire</b> & "Green" Business Awards 2026</script>';
  assert.equal((await r.md.put('fact', { fact: 'p10', answer: 'correct', words })).status, 200);
  await r.md.put('fact', { fact: 'p7', answer: 'confirm' });
  await r.md.put('fact', { fact: 'p9', answer: 'confirm' });
  const outcome = await send();
  const beforeBrief = readBrief(r.site);
  const { brief } = applyOutcome(beforeBrief, outcome);
  assert.equal(brief.proof.find((p) => p.id === 'p10').text, words);
  writeBrief(r.site, brief);
  loadSite(r.site, { allowDraft: true });
  const b = await buildSite({ siteDir: r.site, outDir: tmp('escaped'), draft: true, quiet: true });
  const text = everything(b.pub);
  assert.doesNotMatch(text, /<b>Yorkshire<\/b>|Awards 2026<\/script>/, 'never markup');
  assert.match(read(b.pub, 'index.html'), /<li>Shortlisted, &lt;b&gt;Yorkshire&lt;\/b&gt; &amp; &quot;Green&quot; Business Awards 2026&lt;\/script&gt;<\/li>/, 'shown as the words typed, with no mark');
  for (const f of files(b.pub).filter((x) => x.endsWith('.html'))) {
    const ld = jsonLd(fs.readFileSync(f, 'utf8'));
    assert.doesNotMatch(ld, /<\/script|<b>/i, f);
  }
  // An outcome edited by hand on the way is refused, and nothing is written.
  const tampered = structuredClone(outcome);
  tampered.facts.find((f) => f.id === 'p10').words = 'Shortlisted‮, Yorkshire';
  assert.throws(() => applyOutcome(structuredClone(beforeBrief), tampered), /the corrected words of p10 are not words this takes/);
  const someoneElse = structuredClone(outcome);
  someoneElse.facts.find((f) => f.id === 'p9').by = 's2';
  assert.throws(() => applyOutcome(structuredClone(beforeBrief), someoneElse), /the fact p9 was answered by s2, who did not decide this round/);
  // A brief that moved on since the round was opened takes no answer to words it no longer holds.
  const moved = siteCopy(sample, (x) => { const y = briefAsOf(x, 1); y.proof.find((p) => p.id === 'p9').text = 'Print works, Halifax'; return y; });
  assert.throws(() => applyOutcome(readBrief(moved), outcome), /the brief's proof line p9 now says "Print works, Halifax", and the decision-maker answered it as/);
  const confirmedSince = siteCopy(sample, (x) => { const y = briefAsOf(x, 1); y.proof.find((p) => p.id === 'p9').may_show = 'yes'; return y; });
  assert.throws(() => applyOutcome(readBrief(confirmedSince), outcome), /the brief's proof line p9 no longer waits to be confirmed/);
});

test('facts of the site\'s own settings: a person and a fact of its own are listed, confirmed or dropped, and site.json follows', async () => {
  const r = await roundOne((s) => {
    s.people.find((p) => p.id === 'hannah-whitlow').to_confirm = true;
    s.unconfirmed = [{ id: 'iso-certificate', words: ['ISO 50001'] }, { proof: 'p9', words: ['a fifth less gas'] }];
    return s;
  });
  const facts = r.r1.definition.facts;
  assert.deepEqual(facts.map((f) => [f.id, f.from, f.says, f.may.join()]), [
    ['p7', 'proof', 'Over 400 buildings surveyed', 'confirm,correct,drop'],
    ['p9', 'proof', PRINT_WORKS, 'confirm,correct,drop'],
    ['person:hannah-whitlow', 'person', 'Hannah Whitlow, Retrofit coordinator', 'confirm,drop'],
    ['settings:iso-certificate', 'settings', 'ISO 50001', 'confirm,drop'],
  ]);
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  const no = await r.md.put('fact', { fact: 'person:hannah-whitlow', answer: 'correct', words: 'Hannah Whitlow, Retrofit lead' });
  assert.equal(no.status, 422, 'a person of the settings is confirmed or dropped, not corrected here');
  for (const [fact, answer, words] of [['person:hannah-whitlow', 'confirm'], ['settings:iso-certificate', 'drop'], ['p7', 'confirm'], ['p9', 'correct', CORRECTED]]) {
    assert.equal((await r.md.put('fact', { fact, answer, words })).status, 200, fact);
  }
  const outcome = await send();
  const settings = JSON.parse(fs.readFileSync(path.join(r.site, 'site.json'), 'utf8'));
  const { settings: next, left } = applySettingsFacts(settings, outcome);
  assert.equal(next.people.find((p) => p.id === 'hannah-whitlow').to_confirm, undefined, 'confirmed: no longer marked');
  const iso = next.unconfirmed.find((e) => e.id === 'iso-certificate');
  assert.match(iso.note, /Dropped by s1 at review round 1, 2026-03-02: take these words out of the copy/);
  assert.equal(left.length, 1);
  assert.match(left[0], /"iso-certificate" was dropped by s1: a build to publish stops while the copy still says "ISO 50001"/);
  // Words the team added to the line that was corrected now watch the old words' line.
  assert.equal(next.unconfirmed.find((e) => e.words[0] === 'a fifth less gas').proof, 'p9-old-r1');
  // Applied twice (a tick that stopped between two writes), it writes the same.
  assert.deepEqual(applySettingsFacts(next, outcome).settings, next);
  const { brief } = applyOutcome(readBrief(r.site), outcome);
  writeBrief(r.site, brief);
  fs.writeFileSync(path.join(r.site, 'site.json'), `${JSON.stringify(next, null, 2)}\n`);
  loadSite(r.site, { allowDraft: true });
});

// A fact drawn from the client's old site stands in the brief, at a place (field), with the page
// it came from (source). The round lists it with that page; confirmed, it simply stays; corrected
// or dropped, the brief follows, and the old words are held so that no page can still say them.
test('facts from the old site: listed with the page each came from, then confirmed, corrected or dropped in the brief itself', async () => {
  const OLD = 'https://www.larkfield-old.example.com';
  const note = 'From your old site, please confirm: drafted from its pages.';
  const r = await roundOne((s) => {
    s.unconfirmed = [
      { id: 'old-site-free-first', field: '/buying/pricing/free_first', words: ['The first twenty-minute call is free.'], source: `${OLD}/prices.html`, note },
      { id: 'old-site-based-in', field: '/company/based_in', words: ['Leeds, United Kingdom'], source: `${OLD}/contact.html`, note },
      { id: 'old-site-legal-name', field: '/company/legal_name', words: ['Larkfield Energy Audits Ltd'], source: `${OLD}/`, note },
    ];
    return s;
  }, (b) => { b.company.legal_name = 'Larkfield Energy Audits Ltd'; });
  const facts = r.r1.definition.facts.filter((f) => f.kind === 'old_site_fact');
  assert.deepEqual(facts.map((f) => [f.id, f.field, f.says, f.may.join(), f.source]), [
    ['settings:old-site-free-first', '/buying/pricing/free_first', 'The first twenty-minute call is free.', 'confirm,correct,drop', `${OLD}/prices.html`],
    ['settings:old-site-based-in', '/company/based_in', 'Leeds, United Kingdom', 'confirm,correct,drop', `${OLD}/contact.html`],
    ['settings:old-site-legal-name', '/company/legal_name', 'Larkfield Energy Audits Ltd', 'confirm,correct,drop', `${OLD}/`],
  ]);
  const send = await sendWithOneChange(r);
  await handAllIn(r.md, r.assessor, r.office);
  const answers = [['settings:old-site-free-first', 'correct', 'The first call is free, and short.'], ['settings:old-site-based-in', 'confirm'], ['settings:old-site-legal-name', 'drop']];
  for (const f of r.r1.definition.facts) if (!answers.some(([id]) => id === f.id)) answers.push([f.id, 'confirm']);
  for (const [fact, answer, words] of answers) assert.equal((await r.md.put('fact', { fact, answer, words })).status, 200, fact);
  const outcome = await send();
  const { brief } = applyOutcome(readBrief(r.site), outcome);
  assert.equal(brief.buying.pricing.free_first, 'The first call is free, and short.', 'corrected in the brief itself');
  assert.equal(brief.company.based_in, 'Leeds, United Kingdom', 'confirmed: it stays');
  assert.equal(brief.company.legal_name, undefined, 'dropped: gone from the brief');
  const settings = JSON.parse(fs.readFileSync(path.join(r.site, 'site.json'), 'utf8'));
  const { settings: next } = applySettingsFacts(settings, outcome);
  assert.deepEqual(next.unconfirmed.filter((e) => e.field), [], 'nothing from the old site waits any more');
  const held = Object.fromEntries(next.unconfirmed.map((e) => [e.id, e]));
  assert.deepEqual(held['old-site-free-first-old-r1'].words, ['The first twenty-minute call is free.'], 'the corrected words are held, so no page still says them');
  assert.deepEqual(held['old-site-legal-name-old-r1'].words, ['Larkfield Energy Audits Ltd']);
  assert.equal(held['old-site-based-in-old-r1'], undefined, 'a confirmed fact holds nothing back');
  assert.deepEqual(applySettingsFacts(next, outcome).settings, next, 'applied twice, the same');
  writeBrief(r.site, brief);
  fs.writeFileSync(path.join(r.site, 'site.json'), `${JSON.stringify(next, null, 2)}\n`);
  loadSite(r.site, { allowDraft: true });
});

test('on the screen: the decision-maker sees each fact beside approval, confirms one, corrects another in their own words, and the store keeps both', { skip: browser.skip }, async () => {
  browser.need();
  const out = tmp('facts-screen');
  await buildReview({ siteDir: sample, outDir: out, asOfRound: 1, browser: false, quiet: true, previews: false });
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
    const box = page.getByRole('region', { name: 'Facts to confirm' });
    await box.waitFor();
    assert.equal(await box.locator('.facts__left').innerText(), '2 of 2 still to answer.');
    assert.deepEqual(await box.locator('.fact__says').allInnerTexts(), ['Over 400 buildings surveyed', PRINT_WORKS]);
    assert.match(await box.locator('.fact__where').first().innerText(), /On: Home page/);
    assert.match(await page.locator('.approve__one .why').first().innerText(), /confirm, correct or drop each of the 2 under "Facts to confirm"/);

    await box.locator('[data-fact="p7"]').getByRole('button', { name: 'Confirm' }).click();
    await box.locator('[data-fact="p7"] .fact__answer', { hasText: 'Confirmed' }).waitFor();
    await box.locator('[data-fact="p9"]').getByRole('button', { name: 'Correct' }).click();
    const input = box.getByLabel('The words as they should stand');
    assert.equal(await input.inputValue(), PRINT_WORKS, 'the words as they stand, to edit');
    const typed = 'Print works, <i>Leeds</i> (roof insulation): gas use down 15% over the first year.';
    await input.fill(typed);
    await box.getByRole('button', { name: 'Save the correction' }).click();
    await box.locator('[data-fact="p9"] .fact__answer', { hasText: 'Corrected to:' }).waitFor();
    assert.equal(await box.locator('[data-fact="p9"] .fact__answer q').innerText(), typed, 'set as text');
    assert.equal(await box.locator('i').count(), 0, 'never read as markup');
    assert.equal(await box.locator('.facts__left').innerText(), 'All 2 answered.');
    assert.doesNotMatch(await page.locator('.approve__one').first().innerText(), /Facts to confirm/);

    const kept = await (await fetch(`${served.url}/api/review/state`, { headers: { authorization: `Bearer ${served.tokens.s1}` } })).json();
    assert.deepEqual(Object.entries(kept.decide.facts.answers).map(([id, a]) => [id, a.answer, a.words ?? null]).sort(), [['p7', 'confirm', null], ['p9', 'correct', typed]]);
    // Another person's screen offers no answer: the facts are the decision-maker's.
    const other = await ctx.newPage();
    await other.goto(served.links.s2);
    await other.locator('.bar').waitFor();
    assert.equal(await other.getByRole('button', { name: 'Decide' }).count(), 0);
    assert.deepEqual(errors, [], 'no error, and nothing the screen\'s policy refused');
    await ctx.close();
  } finally {
    await chrome.close();
    await served.close();
  }
});

// A fact's answer counts only as the present decision-maker's, as a tick and a can't-build choice
// do (review/src/gates.js): a hand-over clears the answers, so only one written as the role moved
// could carry over. Such an answer opened approval, then the brief refused the whole outcome when
// it took it (next-round.js: a fact answered by someone who did not decide).
test('an answer left by the previous decision-maker opens nothing, is not shown as the new one\'s, and is not carried into the outcome', async () => {
  const r = await roundOne();
  const { s, opened, md, assessor, office } = r;
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' });
  await handAllIn(md, assessor, office);
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  // The old decision-maker's answer, written as the role moved (here, straight into the store).
  const round = (await s.db.prepare('SELECT id FROM rounds').first()).id;
  await s.db.prepare("INSERT INTO facts (round_id, fact, answer, words, by, at) VALUES (?1, 'p9', 'confirm', NULL, 's1', 0)").bind(round).run();
  assert.equal((await assessor.put('fact', { fact: 'p7', answer: 'confirm' })).status, 200);
  const d = (await assessor.state()).data.decide;
  assert.deepEqual(Object.keys(d.facts.answers), ['p7'], 'only the present decision-maker\'s answers are shown as theirs');
  assert.match(d.approve.d1.why.join(' '), /confirm, correct or drop it under "Facts to confirm" \("Print works, Bradford/, 'the old answer does not open approval');
  // Sent on with p9 unanswered by the present decision-maker: the outcome carries p7 alone, and the brief takes it.
  assert.equal((await assessor.put('base', { version: 'd1' })).status, 200);
  for (const l of (await assessor.state()).data.decide.lines) assert.equal((await assessor.put('answer', { line: l.key, answer: 'accept' })).status, 200);
  const sent = await assessor.post('send');
  assert.equal(sent.status, 200, sent.text);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.facts.map((f) => [f.id, f.by]), [['p7', 's2']]);
  const { brief } = applyOutcome(readBrief(r.site), outcome);
  assert.equal(brief.proof.find((p) => p.id === 'p9').may_show, 'confirm_first', 'p9 still waits');
  assert.equal(brief.proof.find((p) => p.id === 'p7').confirmed_by, 's2');
});

// A fact the draft drew from the client's old site that the client's own line of proof, cleared
// to show, states whole: the screen shows it as confirmed by that line, and asks nothing. The
// build's gate goes by the same rule (core/foundation/unconfirmed.js), so screen and gate agree.
// The sample's cleared line p1 is "Surveying commercial buildings since 2012"; the entries here,
// their addresses and every other figure are made up.
const OLD_SITE = 'https://www.larkfield-old.example.com';
const DRAFTED = (id, words, more = {}) => ({ id, words, source: `${OLD_SITE}/about.html`, note: 'From your old site, please confirm: drafted from its pages.', ...more });

test('a drafted fact the client\'s cleared line states is shown as confirmed by that line, not asked again', async () => {
  const r = await roundOne((s) => {
    s.unconfirmed = [
      DRAFTED('old-site-since', ['2012'], { field: '/company/since' }),
      DRAFTED('old-site-surveys', ['1,400 surveys']),
    ];
    return s;
  });
  // The year the old site gave is the year the client's own line gives: nothing to answer.
  assert.deepEqual(r.r1.definition.stated, [{
    id: 'settings:old-site-since',
    says: 'Surveying since 2012, as a company a little later',
    by: [{ id: 'p1', says: 'Surveying commercial buildings since 2012' }],
    field: '/company/since',
    source: `${OLD_SITE}/about.html`,
  }]);
  // What no cleared line gives is still the client's to answer.
  assert.deepEqual(r.r1.definition.facts.map((f) => f.id), ['p7', 'p9', 'settings:old-site-surveys']);
  assert.deepEqual(r.r1.record.stated, [{ id: 'settings:old-site-since', by: ['p1'] }]);
  // And approval waits only on what is still asked, by name.
  const why = (await r.md.state()).data;
  assert.equal(why.decide, undefined, 'before the people hand in, nobody decides');
  await handAllIn(r.md, r.assessor, r.office);
  const open = (await r.md.state()).data.decide;
  assert.deepEqual(open.facts.stated.map((f) => f.id), ['settings:old-site-since']);
  assert.match(open.approve.d1.why.join(' '), /confirm, correct or drop each of the 3 under "Facts to confirm"/);
  assert.doesNotMatch(open.approve.d1.why.join(' '), /2012/, 'the client is not asked about their own words');
  // The store takes no answer to it: it is not a fact of this round.
  const no = await r.md.put('fact', { fact: 'settings:old-site-since', answer: 'confirm' });
  assert.equal(no.status, 422, no.text);
  for (const [fact, answer] of [['p7', 'confirm'], ['p9', 'confirm'], ['settings:old-site-surveys', 'confirm']]) {
    assert.equal((await r.md.put('fact', { fact, answer })).status, 200, fact);
  }
  assert.deepEqual((await r.md.state()).data.decide.approve.d1.why.filter((w) => /Facts to confirm/.test(w)), []);
});

test('once the client\'s line waits again, the drafted fact is asked like any other', async () => {
  const r = await roundOne((s) => { s.unconfirmed = [DRAFTED('old-site-since', ['2012'], { field: '/company/since' })]; return s; },
    (b) => { b.proof.find((p) => p.id === 'p1').may_show = 'confirm_first'; });
  assert.equal(r.r1.definition.stated, undefined);
  assert.ok(r.r1.definition.facts.some((f) => f.id === 'settings:old-site-since'), r.r1.definition.facts.map((f) => f.id).join());
});

test('the same digits in a cleared line that says something else state nothing: the drafted year is asked', async () => {
  const r = await roundOne((s) => { s.unconfirmed = [DRAFTED('old-site-since', ['2012'], { field: '/company/since' })]; return s; },
    (b) => { b.proof.find((p) => p.id === 'p1').text = 'Shortlisted for a 2012 regional energy award'; });
  assert.equal(r.r1.definition.stated, undefined);
  assert.ok(r.r1.definition.facts.some((f) => f.id === 'settings:old-site-since'), 'an award\'s year is not the year they started');
});

test('a round whose stated list is not the store\'s to keep is refused', async () => {
  const s = await makeStore();
  const def = structuredClone((await roundOne()).r1.definition);
  const bad = async (stated, why, over = {}) => {
    const refused = await s.call(ADMIN, 'POST', '/v1/rounds', { ...def, ...over, stated });
    assert.equal(refused.status, 422, refused.text);
    assert.match(refused.text, why);
  };
  const line = { id: 'p1', says: 'Surveying commercial buildings since 2012' };
  await bad([{ id: 'p1', says: 'Surveying since 2012', by: [line] }], /needs an id: settings:<id>/);
  await bad([{ id: 'settings:old-site-since', says: 'Surveying since 2012', by: [] }], /must name the client's lines that state it/);
  await bad([{ id: 'settings:old-site-since', says: '', by: [line] }], /needs the words it says/);
  await bad([{ id: 'settings:old-site-since', says: 'x', by: [line], source: 'not an address' }], /not a web address/);
  // The same fact cannot be both the client's own word and a question for them.
  const asked = { id: 'settings:old-site-since', from: 'settings', says: 'x', may: ['confirm', 'drop'], on: [] };
  await bad([{ id: 'settings:old-site-since', says: 'x', by: [line] }], /is also listed to confirm/, { facts: [...def.facts, asked] });
});

test('on the screen: a fact the client\'s own line states is shown as confirmed by that line, with nothing to answer', { skip: browser.skip }, async () => {
  browser.need();
  const site = siteCopy(sample, (b) => briefAsOf(b, 1));
  const file = path.join(site, 'site.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  settings.unconfirmed = [DRAFTED('old-site-since', ['2012'], { field: '/company/since' }), DRAFTED('old-site-surveys', ['1,400 surveys'])];
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  const out = tmp('stated-screen');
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
    const box = page.getByRole('region', { name: 'Facts to confirm' });
    await box.waitFor();
    // The drafted year is there as the client's own word, with the line that says it, and no choice.
    const stated = box.locator('[data-stated="settings:old-site-since"]');
    await stated.waitFor();
    assert.equal(await stated.locator('.fact__says').innerText(), 'Surveying since 2012, as a company a little later');
    assert.equal(await stated.locator('.fact__answer').innerText(), 'Confirmed by your own line: Surveying commercial buildings since 2012');
    assert.equal(await stated.locator('.fact__answer q').innerText(), 'Surveying commercial buildings since 2012', 'their line, quoted');
    assert.match(await stated.locator('.fact__source').innerText(), /From your old site: https:\/\/www\.larkfield-old\.example\.com\/about\.html/);
    assert.equal(await stated.getByRole('button').count(), 0, 'nothing to answer');
    // The three that do wait are the three asked, and the year is not among them.
    assert.equal(await box.locator('.facts__left').innerText(), '3 of 3 still to answer.');
    assert.equal(await box.locator('[data-fact] .fact__says').count(), 3);
    assert.doesNotMatch(await box.locator('ol').innerText(), /as a company a little later/);
    assert.doesNotMatch(await page.locator('.approve__one').first().innerText(), /as a company a little later/);
    assert.deepEqual(errors, [], 'no error, and nothing the screen\'s policy refused');
    await ctx.close();
  } finally {
    await chrome.close();
    await served.close();
  }
});

test('on the screen: with nothing left to ask, the box only says what the company has said already, and approval waits on no fact', { skip: browser.skip }, async () => {
  browser.need();
  const site = siteCopy(sample, (b) => { const x = briefAsOf(b, 1); for (const p of x.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes'; return x; });
  const file = path.join(site, 'site.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  settings.unconfirmed = [DRAFTED('old-site-since', ['2012'], { field: '/company/since' })];
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  const out = tmp('stated-only-screen');
  const built = await buildReview({ siteDir: site, outDir: out, browser: false, quiet: true });
  assert.deepEqual(built.definition.facts, []);
  assert.deepEqual(built.definition.stated.map((f) => f.id), ['settings:old-site-since']);
  for (const v of built.definition.versions) assert.equal(v.checks.proof_confirmed, true, `${v.id}: nothing waits`);
  const served = await serveReview({ dir: out });
  const chrome = await browser.chromium.launch();
  try {
    const ctx = await chrome.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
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
    const box = page.getByRole('region', { name: 'Facts you have confirmed already' });
    await box.waitFor();
    assert.equal(await box.locator('.facts__left').count(), 0, 'nothing to count down');
    assert.equal(await box.getByRole('button').count(), 0, 'nothing to answer');
    assert.equal(await box.locator('[data-stated="settings:old-site-since"] .fact__answer q').innerText(), 'Surveying commercial buildings since 2012');
    assert.doesNotMatch(await page.locator('.approve__one').first().innerText(), /Facts to confirm|wait for the company/);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await chrome.close();
    await served.close();
  }
});
