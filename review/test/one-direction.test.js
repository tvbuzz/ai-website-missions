// A brief with one direction that does not say it is the only one: the merge makes one alone only
// when everyone who spoke agreed on so much that nothing they left free puts a second together
// differently enough, and then says so on it (one-version.test.js); where they agreed on less, it
// makes two that share what they agreed (agreed-versions.test.js). A brief cut to one by hand
// says nothing of the kind, and the format asks two directions of a brief whose version was
// chosen or approved. So the outcome is refused before anything is written, in words that say
// why, and not written into a brief that no build can read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReview, briefAsOf } from '../build.js';
import { applyOutcome } from '../next-round.js';
import { validate } from '../../core/foundation/load.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief, tmp } from './helpers.js';

test('an outcome for a one-direction brief is refused in words, never written as a brief no build reads', async () => {
  const site = siteCopy(sample, (b) => briefAsOf(b, 1));
  const r1 = await buildReview({ siteDir: site, outDir: tmp('one'), browser: false, quiet: true, previews: false });
  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const people = r1.definition.people.map((p) => [p, s.as(opened.links[p.id])]);
  const [, md] = people.find(([p]) => p.decider);
  await md.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter.' });
  for (const [, p] of people) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 2]]); assert.equal((await p.post('hand-in')).status, 200); }
  assert.equal((await md.put('base', { version: 'd1' })).status, 200);
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'next_round');

  // With its directions whole the brief takes the outcome, and still holds to the format.
  const { brief } = applyOutcome(readBrief(site), outcome);
  assert.deepEqual(validate('brief.schema.json', brief), []);
  // The same brief with one direction, ready (which the format allows), is refused, and says why.
  const one = readBrief(site);
  one.directions = one.directions.slice(0, 1);
  one.status = 'ready';
  assert.deepEqual(validate('brief.schema.json', one), []);
  assert.throws(() => applyOutcome(one, outcome), /the brief has a single direction that does not say it is the only one, and the brief's format asks for two or more once a version has been chosen or approved .*Nothing is written/);
});
