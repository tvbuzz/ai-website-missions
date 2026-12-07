// Where the twelfth join's pieces meet in the review. The moved-feed mend made a fact's answer
// count only as the present decision-maker's (facts.js, factsAnswered); the schema-facts line came
// with answers of its own, for the facts only the company can give, which still counted whoever
// wrote them. An answer written by the one before, as the role moved, opened approval, and the
// brief then refused the whole outcome (next-round.js: answered by someone who did not decide).
// The company, its people and every fact here are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { makeStore, scoreAll, sample, siteCopy, tmp, readBrief } from './helpers.js';

const all = [['d1', 4], ['d2', 3], ['d3', 2]];
const CASES = 'content/pages/case-studies';

// The sample at round 1 with none of the facts only the company can give.
function bareSite() {
  const site = siteCopy(sample, (b) => { const x = briefAsOf(b, 1); delete x.company.profiles; return x; });
  for (const f of fs.readdirSync(path.join(site, CASES))) {
    const file = path.join(site, CASES, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^date: .*\n/m, '').replace(/^author: .*\n/m, ''));
  }
  return site;
}
const handAllIn = async (...people) => { for (const p of people) { await scoreAll(p, all); assert.equal((await p.post('hand-in')).status, 200); } };

test('a schema fact answered by the previous decision-maker opens nothing, is not shown as the new one\'s, and is not carried into the outcome', async () => {
  const site = bareSite();
  const r1 = await buildReview({ siteDir: site, outDir: tmp('r1'), browser: false, quiet: true });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' });
  await handAllIn(md, assessor, office);
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  // The old decision-maker's answer to the profiles fact, written as the role moved (straight into the store).
  const round = (await s.db.prepare('SELECT id FROM rounds').first()).id;
  await s.db.prepare("INSERT INTO schema_facts (round_id, fact, answer, given, by, at) VALUES (?1, 'profiles', 'none', NULL, 's1', 0)").bind(round).run();
  assert.equal((await assessor.put('schema-fact', { fact: 'case_study_date:p8', answer: 'give', day: '2024-03-15' })).status, 200);
  const d = (await assessor.state()).data.decide;
  assert.deepEqual(Object.keys(d.schema_facts.answers), ['case_study_date:p8'], 'only the present decision-maker\'s answers are shown as theirs');
  assert.match(d.approve.d1.why.join(' '), /under "Facts only you can give" \([^)]*"your company's pages elsewhere"/, 'the old answer does not open approval');
  // Sent on: the outcome carries the present decision-maker's answer alone, and the brief takes it.
  assert.equal((await assessor.put('base', { version: 'd1' })).status, 200);
  for (const l of (await assessor.state()).data.decide.lines) assert.equal((await assessor.put('answer', { line: l.key, answer: 'accept' })).status, 200);
  const sent = await assessor.post('send');
  assert.equal(sent.status, 200, sent.text);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.deepEqual(outcome.schema_facts.map((f) => [f.id, f.by]), [['case_study_date:p8', 's2']]);
  const { brief } = applyOutcome(readBrief(site), outcome);
  assert.equal(brief.proof.find((p) => p.id === 'p8').published, '2024-03-15');
  assert.ok(!(brief.approval?.facts_not_given || []).some((f) => f.fact === 'profiles'), 'the old "none" is not kept');
});
