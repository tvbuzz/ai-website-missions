// A round built from the sample's brief, decided in the store, and read by the next build:
// the chosen version and the accepted changes become the next round's drafts, and an
// approval becomes the brief's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf, partsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { buildSite } from '../../core/index.js';
import { loadSite } from '../../core/foundation/load.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, writeBrief, tmp, browser } from './helpers.js';

const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test('round 1 of the sample: its three directions, each page a person is shown with its parts, and pages that send nothing', async () => {
  const out = tmp('r1');
  const { definition } = await buildReview({ siteDir: sample, outDir: out, asOfRound: 1, browser: false, quiet: true, previews: false });
  assert.equal(definition.n, 1);
  assert.deepEqual(definition.versions.map((v) => [v.id, v.name, v.choosable]), [['d1', 'Measured', true], ['d2', 'On site', true], ['d3', 'Briefing', true]]);
  assert.deepEqual(definition.people, [
    { id: 's1', role: 'Managing director', decider: true },
    { id: 's2', role: 'Lead energy assessor', decider: false },
    { id: 's3', role: 'Office and marketing manager', decider: false },
  ]);
  const [d1] = definition.versions;
  assert.deepEqual(d1.pages.map((p) => [p.kind, p.path]), [
    ['home', '/'], ['service', '/certificates/'], ['page', '/how-we-survey/'], ['case_study', '/case-studies/business-park-heating/'],
    ['article', '/insights/planning-a-retrofit-in-phases/'], ['about', '/about/'], ['contact', '/contact/'], ['landing', '/audit-checklist/'],
  ]);
  // The buying block ("Working with", core 0.13.0) stands before the closing call to action; it is a part a person can mark, not a section of the order.
  const homeParts = d1.section_order.flatMap((s) => (s === 'cta_band' ? ['buying', s] : [s]));
  assert.deepEqual(d1.pages[0].parts, ['header', ...homeParts, 'footer'], 'the home page: its sections in their order, between the header and the footer');
  assert.deepEqual(d1.pages[4].parts, ['header', 'body', 'related', 'offer', 'footer'], 'an article\'s own text is a part');
  assert.equal(d1.settings['/taste/colour/saturation'], 'moderate');
  // What a round may not change without the decision-maker reopening it: the brief's locks, and what its people settled.
  assert.ok(definition.locked.includes('/taste/tone/technicality'), 'the conflict on trade terms was settled');
  assert.deepEqual(definition.rules.map((r) => r.id), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'n1', 'n2', 'n3', 'n4', 'n5']);
  // Without a browser, its rules are untested, and that holds approval back; the proof that waits does too.
  assert.equal(d1.checks.must_haves_met, false);
  assert.match(d1.checks.reasons.join(' '), /"A way to book a survey call on every page" needs a browser to test/);
  assert.deepEqual(d1.checks.waiting, ["line p7 of the brief's proof", "line p9 of the brief's proof"]);
  assert.deepEqual(d1.checks.human, [{ id: 'n3', list: 'must_not', text: 'No stock photographs of handshakes' }]);
  assert.deepEqual(d1.checks.cannot, [], 'the sample asks for nothing we can\'t build');
  assert.deepEqual(JSON.parse(read(out, 'round.json')), definition);

  // Each version's pages are its draft, with the review's frame script, and nothing that sends.
  const home = read(out, 'public/v/d1/index.html');
  assert.match(home, /<script src="\/_review\/frame\.js" defer><\/script>\n<\/head>/);
  assert.match(home, /<p class="draft-strip__mark">Draft · Direction 1 of 3: Measured<\/p>/);
  assert.doesNotMatch(home, /assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js/);
  assert.match(home, /<p class="meta form-off">/, 'the form says it is switched off');
  assert.doesNotMatch(home, /href="\/(?!\/)[^"]*"/, 'every address of the site leads from file to file, inside its version');
  assert.ok(!fs.existsSync(path.join(out, 'public/v/d1/_headers')));
  assert.deepEqual(partsOf(home), d1.pages[0].parts, 'the parts the frame finds are the ones the round lists');
  // The policies: the screen runs its own script alone; a version's pages keep the site's own, shown in the review's frames, sending nothing.
  const headers = read(out, 'public/_headers');
  assert.match(headers, /^\/_review\/\*\n {2}Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';[^\n]*frame-ancestors 'none'/m);
  const d1Policy = new RegExp(`^/v/d1/\\*\\n {2}Content-Security-Policy: ([^\\n]+)`, 'm').exec(headers)[1];
  assert.match(d1Policy, /style-src 'self' 'sha256-[A-Za-z0-9+/=]+'/, 'the site\'s own style hash');
  for (const d of ["script-src 'self'", "connect-src 'none'", "form-action 'none'", "frame-ancestors 'self'"]) assert.ok(d1Policy.split('; ').includes(d), d);
  assert.doesNotMatch(d1Policy, /analytics/);
  // The screen: one page, its script and style, its name escaped.
  assert.match(read(out, 'public/index.html'), /<title>Larkfield Energy Audits: review, round 1<\/title>/);
  for (const f of ['screen.js', 'screen.css', 'frame.js', 'frame.css']) assert.ok(fs.existsSync(path.join(out, 'public/_review', f)), f);
  // And the round opens in the store as it is.
  const s = await makeStore();
  const opened = await s.open(definition);
  assert.equal((await s.as(opened.links.s3).state()).data.versions.length, 3);
});

test('a review round comes before approval: the sample\'s approved brief builds one only to look at an earlier round again', async () => {
  await assert.rejects(buildReview({ siteDir: sample, outDir: tmp('x'), browser: false, quiet: true, previews: false }), /The brief is approved, as version d1-r1\. A review round comes before approval/);
  const again = await buildReview({ siteDir: sample, outDir: tmp('x'), asOfRound: 2, browser: false, quiet: true, previews: false });
  assert.deepEqual(again.definition.versions.map((v) => [v.id, v.choosable, v.compare_to ?? null]), [['d1-r1', true, null], ['d1', false, 'd1-r1'], ['d2', false, null], ['d3', false, null]]);
  // The other directions of the first round are shown again, so a whole set can still be taken from one.
  assert.deepEqual(again.definition.versions.filter((v) => v.earlier).map((v) => v.id), ['d2', 'd3']);
  await assert.rejects(buildReview({ siteDir: sample, outDir: tmp('x'), asOfRound: 3, browser: false, quiet: true, previews: false }), /The brief has no round 3 to look at again: its next round is 2/);
});

test('a decided round becomes the next drafts: the brief takes the chosen version and the accepted changes, the generator builds them, and round 2 shows them beside the version before', async () => {
  const site = siteCopy(sample, (b) => briefAsOf(b, 1));
  const r1 = await buildReview({ siteDir: site, outDir: tmp('r1'), browser: false, quiet: true, previews: false });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'The green shouts.' });
  await assessor.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep' });
  await office.put('mark', { version: 'd1', page: '/', part: 'faq', verdict: 'drop', comment: 'The questions belong on the service pages.' });
  await office.put('mark', { version: 'd1', page: '/about/', part: 'body', verdict: 'change', aspect: 'words', way: 'shorter' });
  await office.put('mark', { version: 'd2', page: '/', part: 'hero', verdict: 'keep', comment: 'The building is us.' });
  await md.put('mark', { version: 'd1', page: '/', part: 'method', verdict: 'change', aspect: 'layout', way: 'move_up' });
  for (const [p, sc] of [[assessor, [4, 3, 2]], [office, [3, 5, 2]], [md, [5, 3, 1]]]) {
    await scoreAll(p, [['d1', sc[0]], ['d2', sc[1]], ['d3', sc[2]]]);
    assert.equal((await p.post('hand-in')).status, 200);
  }
  await md.put('base', { version: 'd1' });
  for (const l of (await md.state()).data.decide.lines) assert.equal((await md.put('answer', { line: l.key, answer: 'accept' })).status, 200, l.key);
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;

  const { brief, version } = applyOutcome(readBrief(site), outcome);
  assert.equal(version, 'd1-r1');
  assert.equal(brief.approval.state, 'direction_chosen');
  assert.equal(brief.approval.chosen_direction, 'd1');
  assert.deepEqual(brief.approval.rounds.map((r) => [r.n, r.version, r.changes.length]), [[1, 'd1-r1', 4]]);
  writeBrief(site, brief);
  loadSite(site, { allowDraft: true }); // still a brief the generator reads, in its locked format
  assert.throws(() => applyOutcome(brief, outcome), /it is the outcome of round 1, and the brief's next round is 2/);

  // The next build makes that version, by itself.
  const b = await buildSite({ siteDir: site, outDir: tmp('b'), draft: true, quiet: true });
  assert.deepEqual(b.manifest.theme.direction, { id: 'd1', name: 'Measured', version: 'd1-r1' });
  assert.equal(b.manifest.theme.settings['/taste/colour/saturation'], 'muted');
  const order = r1.definition.versions[0].section_order.filter((x) => x !== 'faq');
  const i = order.indexOf('method');
  [order[i - 1], order[i]] = [order[i], order[i - 1]];
  assert.deepEqual(b.manifest.theme.section_order, order);
  assert.doesNotMatch(read(b.pub, 'index.html'), /data-section="faq"/);
  assert.equal(b.manifest.draft_mark, 'Draft · Direction 1 of 3: Measured · Version d1-r1');
  // The direction as the brief gives it is still there to build.
  const original = await buildSite({ siteDir: site, outDir: tmp('d1'), direction: 'd1', draft: true, quiet: true });
  assert.equal(original.manifest.theme.settings['/taste/colour/saturation'], 'moderate');

  // Round 2: the new version, which can be chosen, beside the one before it.
  const r2 = await buildReview({ siteDir: site, outDir: tmp('r2'), browser: false, quiet: true, previews: false });
  assert.equal(r2.definition.n, 2);
  assert.deepEqual(r2.definition.versions.map((v) => [v.id, v.choosable, v.compare_to ?? null]), [['d1-r1', true, null], ['d1', false, 'd1-r1'], ['d2', false, null], ['d3', false, null]]);
  assert.deepEqual(r2.definition.versions[0].section_order, order);
  assert.equal(r2.definition.versions[0].settings['/taste/colour/saturation'], 'muted');
  assert.match(read(r2.out, 'public/v/d1-r1/index.html'), /Draft · Direction 1 of 3: Measured · Version d1-r1/);
  const s2 = await makeStore();
  const round2 = await s2.open(r2.definition);
  assert.deepEqual((await s2.as(round2.links.s2).state()).data.me.to_score, ['d1-r1'], 'only the newest version is scored and chosen');
});

test('round 2 ends with the decision-maker\'s approval, which the brief keeps and the next build makes', { skip: browser.skip }, async () => {
  browser.need();
  // The sample's two lines of proof that wait are answered, and round 1 made d1-r1.
  const site = siteCopy(sample, (b) => {
    const x = briefAsOf(b, 1);
    for (const p of x.proof) if (p.may_show === 'confirm_first') p.may_show = 'yes';
    x.approval = { ...x.approval, state: 'direction_chosen', chosen_direction: 'd1', rounds: [{ n: 1, version: 'd1-r1', changes: [{ setting: '/taste/colour/saturation', from: 'moderate', to: 'muted', what: 'Calmer colours (asked by Lead energy assessor)', asked_by: 's2' }] }] };
    return x;
  });
  const r2 = await buildReview({ siteDir: site, outDir: tmp('r2'), quiet: true, previews: false });
  const v = r2.definition.versions[0];
  assert.deepEqual([v.checks.must_haves_met, v.checks.must_nots_clear, v.checks.proof_confirmed, v.checks.reasons], [true, true, true, []], 'counted in a browser');
  const s = await makeStore();
  const opened = await s.open(r2.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1-r1', 4]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1-r1', 5, 'Calmer, and still ours']]);
  await md.post('view', { version: 'd1-r1', width: 'desktop' });
  await md.post('view', { version: 'd1-r1', width: 'phone' });
  await md.post('hand-in');
  await md.put('tick', { version: 'd1-r1', rule: 'n3' });
  const { statement, why } = (await md.state()).data.decide.approve['d1-r1'];
  assert.deepEqual(why, []);
  assert.equal(statement, 'I approve version d1-r1 of Measured as the design of our site. The full site will now be built from it.');
  assert.equal((await md.post('approve', { version: 'd1-r1', statement })).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;

  const { brief } = applyOutcome(readBrief(site), outcome);
  assert.equal(brief.status, 'approved');
  const a = brief.approval;
  assert.deepEqual([a.state, a.approved_version, a.approved_by, a.statement], ['approved', 'd1-r1', 's1', statement]);
  assert.equal(a.approved_at, outcome.decision.at.replace(/\.\d+Z$/, 'Z'));
  assert.deepEqual(a.viewed, { desktop: true, phone: true });
  assert.deepEqual(a.checks, { must_haves_met: true, must_nots_clear: true, proof_confirmed: true });
  assert.deepEqual(a.human_checks.map((h) => [h.rule, h.by]), [['n3', 's1']]);
  assert.equal(a.approved_account, outcome.decision.account);
  assert.equal(brief.stakeholders.find((x) => x.id === 's1').account, outcome.decision.account, 'the decision-maker\'s own account');
  writeBrief(site, brief);
  loadSite(site);
  const live = await buildSite({ siteDir: site, outDir: tmp('live'), quiet: true });
  assert.deepEqual(live.manifest.theme.direction, { id: 'd1', name: 'Measured', version: 'd1-r1' });
  assert.equal(live.manifest.theme.settings['/taste/colour/saturation'], 'muted');
  assert.equal(live.manifest.draft, false);
});

test('an outcome is applied only to its own brief, by its decision-maker, on the newest version', () => {
  const brief = briefAsOf(readBrief(sample), 1);
  const outcome = { format: 'review-outcome/1', site: 'sample', brief_id: brief.brief_id, round: 1, decision: { kind: 'next_round', by: 's1', account: 'rv_a_x', link: 'opening', moves: [], at: '2026-03-02T09:00:00.000Z', version: 'd2' }, changes: [{ setting: '/taste/density', from: 'airy', to: 'balanced', what: 'Tighter', asked_by: 's2' }], later: [], declined: [], scores: [] };
  assert.equal(applyOutcome(brief, outcome).version, 'd2-r1');
  assert.throws(() => applyOutcome(brief, { ...outcome, brief_id: 'another' }), /it is the outcome of a review of brief another/);
  assert.throws(() => applyOutcome(brief, { ...outcome, decision: { ...outcome.decision, by: 's2' } }), /s2 is not the brief's decision-maker/);
  assert.throws(() => applyOutcome(brief, { ...outcome, changes: [] }), /it accepts no change; a version kept as it is, is approved/);
  // A change made on top of something else than what the person saw stops here, not at the next build.
  assert.throws(() => applyOutcome(brief, { ...outcome, changes: [{ ...outcome.changes[0], from: 'dense' }] }), /changes \/taste\/density from "dense", but at that point this version has "airy"/);
  assert.throws(() => applyOutcome(readBrief(sample), outcome), /the brief is approved already, as version d1-r1/);
});
