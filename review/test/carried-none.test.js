// A "there is none" to a fact only the company can give, said in an earlier round, is that
// decision-maker's own answer. It is carried into the next round only while they still decide,
// as a choice for a must-have we can't build is (build.js, carriedChoices); and when the role
// moves within a round, the new decision-maker is asked for the fact, and never told that they
// answered it. The company, its people and every fact here are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReview, briefAsOf } from '../build.js';
import { makeStore, definition, scoreAll, sample, siteCopy, tmp } from './helpers.js';

const CASES = 'content/pages/case-studies';
const NONE = { fact: 'profiles', by: 's1', at: '2026-02-20', round: 1 };

// The sample with no pages elsewhere for the company, its brief saying s1 answered "none" to
// them in an earlier round, and `decider` as the one who decides now.
function siteWithNone(decider) {
  const site = siteCopy(sample, (b) => {
    const x = briefAsOf(b, 1);
    delete x.company.profiles;
    x.approval.facts_not_given = [NONE];
    x.stakeholders = x.stakeholders.map(({ is_decider: _, ...s }) => (s.id === decider ? { ...s, is_decider: true } : s));
    return x;
  });
  for (const f of fs.readdirSync(path.join(site, CASES))) {
    const file = path.join(site, CASES, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^date: .*\n/m, '').replace(/^author: .*\n/m, ''));
  }
  return site;
}

test('a "there is none" is carried into the next round only while the one who said it still decides', async () => {
  const same = await buildReview({ siteDir: siteWithNone('s1'), outDir: tmp('same'), browser: false, quiet: true });
  assert.deepEqual(same.definition.schema_facts.find((f) => f.id === 'profiles').not_given, { by: 's1', at: '2026-02-20', round: 1 });
  const moved = await buildReview({ siteDir: siteWithNone('s2'), outDir: tmp('moved'), browser: false, quiet: true });
  const profiles = moved.definition.schema_facts.find((f) => f.id === 'profiles');
  assert.ok(profiles, 'the fact is still missing, so it is listed');
  assert.equal(profiles.not_given, undefined, 'the new decision-maker is asked, not told they answered');
});

const FACT = { id: 'profiles', fact: 'profiles', cost: 4, says: "The company's own pages elsewhere", pages: ['/'], not_given: { by: 's1', at: '2026-02-20', round: 1 } };
const all = [['d1', 4], ['d2', 3], ['d3', 2]];

test('the store takes a carried "there is none" only from the round\'s decision-maker', async () => {
  const s = await makeStore();
  const refused = await s.call('review-test-admin-token-not-a-secret-0123456789', 'POST', '/v1/rounds', definition({ n: 2, schema_facts: [{ ...FACT, not_given: { ...FACT.not_given, by: 's2' } }] }));
  assert.equal(refused.status, 422, refused.text);
  assert.match(refused.data.message, /carries "there is none" from s2, who does not decide this round/);
});

test('after the role moves within a round, the new decision-maker is asked for a fact the one before said none to', async () => {
  const s = await makeStore();
  const opened = await s.open(definition({ n: 2, schema_facts: [FACT] }));
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [md, assessor, office]) { await scoreAll(p, all); assert.equal((await p.post('hand-in')).status, 200); }
  // The one who said none decides: shown as theirs, and approval does not wait on it.
  const before = (await md.state()).data.decide;
  assert.deepEqual(before.schema_facts.list[0].not_given, FACT.not_given);
  assert.doesNotMatch(before.approve.d1.why.join(' '), /Facts only you can give/);
  // The role moves: the new decision-maker did not say it, so it is theirs to answer.
  assert.equal((await md.post('hand-over', { to: 's2' })).status, 200);
  const after = (await assessor.state()).data.decide;
  assert.equal(after.schema_facts.list[0].not_given, undefined, 'never "you answered" to someone who did not');
  assert.match(after.approve.d1.why.join(' '), /under "Facts only you can give" \("your company's pages elsewhere"\)/);
  // Their own "none" counts, and opens approval.
  assert.equal((await assessor.put('schema-fact', { fact: 'profiles', answer: 'none' })).status, 200);
  assert.doesNotMatch((await assessor.state()).data.decide.approve.d1.why.join(' '), /Facts only you can give/);
});
