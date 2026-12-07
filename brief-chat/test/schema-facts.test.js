// The facts the site's schema data needs that only the company can give, asked for in the chat
// and in a pasted brief before anything is approved: the company's own pages elsewhere, the day
// each case study was first published and who wrote it, and who writes its articles, by name.
// Each is asked once, as the question's one follow-up; "none" is an answer; and nothing is kept
// that is not in the person's own words. Every company, person and address here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { server, call, runScript, tempDir } from './helpers.js';
import { writeSite } from './site.js';
import { createIntake, exportBriefs } from '../src/intake.js';
import { QUESTIONS } from '../src/questions.js';
import { dayInWords } from '../src/text.js';
import { validate } from '../../core/foundation/load.js';
import { buildSite } from '../../core/build.js';
import * as quillmere from './scripts/quillmere.js';

const Q6 = QUESTIONS.find((q) => q.n === 6);
const Q7 = QUESTIONS.find((q) => q.n === 7);
const CASE = 'A bakery chain that cut its waste by a third';

test('a day is in their words only whole: its year, its month and its day', () => {
  assert.equal(dayInWords('2025-06-02', 'It went up on 2 June 2025.'), true);
  assert.equal(dayInWords('2025-06-02', 'June 2nd, 2025'), true);
  assert.equal(dayInWords('2025-06-02', '02/06/2025'), true);
  assert.equal(dayInWords('2025-09-15', '15 Sept 2025'), true);
  assert.equal(dayInWords('2025-06-01', 'June 2025'), false, 'a month and a year give no day');
  assert.equal(dayInWords('2025-06-02', '12 June 2025'), false);
  assert.equal(dayInWords('2025-06-02', '2 July 2025'), false);
  assert.equal(dayInWords('2025-02-30', '30 February 2025'), false, 'not a day on the calendar');
});

test('a day is in their words only as a date they wrote: figures scattered through the chat give none', () => {
  assert.equal(dayInWords('2024-05-03', 'We did 3 projects in 2024. It may be shown.'), false, '"may" the verb is no month, and 3 is no day of it');
  assert.equal(dayInWords('2025-06-02', 'June 2025, 2 case studies.'), false);
  assert.equal(dayInWords('2025-06-02', 'In June we wrote 2 pieces; 2025 was busy.'), false);
  assert.equal(dayInWords('2024-05-03', 'It went live on 3 May 2024, and it may be shown.'), true);
  assert.equal(dayInWords('2025-06-02', 'the 2nd of June, 2025'), true);
  assert.equal(dayInWords('2025-09-15', 'Sept. 15th, 2025'), true);
  assert.equal(dayInWords('2025-06-02', '2025/6/2'), true);
});

test('question 6: a case study with no day or no writer is asked about once, with why; a case study not to be shown is not', () => {
  const read = (proof) => Q6.read({ proof });
  const both = Q6.thin(read([{ type: 'case_study', text: CASE, may_show: 'yes' }]));
  assert.equal(both.about, 'case_study');
  assert.match(both.ask, /For the case study "A bakery chain[^"]*": on what day it was first published, and who wrote it: a named person, not "the team"/);
  assert.match(both.ask, /Search engines and AI assistants trust a case study that has both\. If there is none, say so\./);
  const day = Q6.thin(read([{ type: 'case_study', text: CASE, may_show: 'yes', author: { name: 'Sam Okafor', job_title: 'Head baker' } }]));
  assert.match(day.ask, /on what day it was first published\?/);
  assert.doesNotMatch(day.ask, /who wrote it/);
  assert.equal(Q6.thin(read([{ type: 'case_study', text: CASE, may_show: 'yes', published: '2025-06-02', author: { name: 'Sam Okafor' } }])), null);
  assert.equal(Q6.thin(read([{ type: 'case_study', text: CASE, may_show: 'no' }])), null, 'never shown, so nothing to state about it');
  // Whether a line may be shown, and the case study's facts: one follow-up holds both.
  const two = Q6.thin(read([{ type: 'statistic', text: 'Over 40 cafes served' }, { type: 'case_study', text: CASE, may_show: 'yes' }, { type: 'case_study', text: 'A hotel that bakes no more', may_show: 'yes' }]));
  assert.equal(two.about, 'may_show');
  assert.match(two.ask, /^"Over 40 cafes served": may it be shown[\s\S]* Then: For each case study \("A bakery chain[^"]*"; "A hotel that bakes no more"\)/);
});

test('question 6 reads a day and a writer on a case study alone, a day on the calendar, and a person by name', () => {
  const ok = Q6.read({ proof: [{ type: 'case_study', text: CASE, published: '2025-06-02', author: { name: 'Sam Okafor', job_title: 'Head baker', profiles: ['profiles.example.com/sam-okafor'] } }] });
  assert.deepEqual(ok.proof[0], { type: 'case_study', text: CASE, may_show: null, published: '2025-06-02', author: { name: 'Sam Okafor', job_title: 'Head baker', profiles: ['https://profiles.example.com/sam-okafor'] } });
  assert.throws(() => Q6.read({ proof: [{ type: 'statistic', text: 'Over 40 cafes served', published: '2025-06-02' }] }), /only a case study takes the day/);
  assert.throws(() => Q6.read({ proof: [{ type: 'testimonial', text: 'Best bread in town', author: { name: 'Sam Okafor' } }] }), /only a case study takes who wrote it/);
  assert.throws(() => Q6.read({ proof: [{ type: 'case_study', text: CASE, published: '2025-02-30' }] }), /a day on the calendar/);
  assert.throws(() => Q6.read({ proof: [{ type: 'case_study', text: CASE, published: 'June 2025' }] }), /YYYY-MM-DD/);
  assert.throws(() => Q6.read({ proof: [{ type: 'case_study', text: CASE, author: { name: 'The team' } }] }), /A team is no person/);
  assert.throws(() => Q6.read({ proof: [{ type: 'case_study', text: CASE, author: { name: 'Sam Okafor', email: 'sam@fernhollow.example' } }] }), /does not take: "email"/);
  assert.throws(() => Q7.read({ person: { name: 'Our staff', job_title: 'Bakers' } }), /A team is no person/);
});

test('question 7: the company\'s pages elsewhere and who writes its articles are asked for once, in one follow-up', () => {
  const none = Q7.thin(Q7.read({ logo: 'have' }));
  assert.equal(none.about, 'schema_facts');
  assert.match(none.ask, /^Search engines and AI assistants read two things only you can give: the addresses of the company's own pages elsewhere, such as its LinkedIn page; and who writes your articles: their name as it should be shown, and their job \(a named person, not "the team"\)\. If there is none, say so\.$/);
  const named = Q7.thin(Q7.read({ person: { name: 'Sam Okafor', job_title: 'Head baker' }, company_profiles: ['profiles.example.com/fernhollow'] }));
  assert.match(named.ask, /one thing only you can give: whether Sam Okafor writes your articles, or else who does/);
  assert.equal(Q7.thin(Q7.read({ person: { name: 'Sam Okafor', job_title: 'Head baker', signs_articles: true }, company_profiles: ['profiles.example.com/fernhollow'] })), null);
  // A job missing, and the facts: one message.
  const job = Q7.thin(Q7.read({ person: { name: 'Sam Okafor', signs_articles: true } }));
  assert.equal(job.about, 'person');
  assert.match(job.ask, /^What is Sam Okafor's job, as the site should show it\? Search engines and AI assistants read one thing only you can give: the addresses of the company's own pages/);
});

// Questions 1 to 5 of a bakery, plainly, so that the chat stands at question 6.
async function toSix() {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  const ask = (tool, args) => call(srv.handle, made.code, tool, args);
  await ask('answer', { question: 1, said: 'Fernhollow Bakery. Sourdough for cafes in town.', reading: { name: 'Fernhollow Bakery', one_liner: 'Sourdough for cafes in town.' } });
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  await ask('answer', { question: 3, said: 'Cafe owners who want bread by seven.', reading: { buyers: [{ label: 'Cafe owners', wants: 'Bread delivered by seven.', knows_the_field: 'familiar' }] } });
  await ask('answer', { question: 4, said: 'Ask for a quote, to email. First we talk about what you need, then a week of trial deliveries. Write to orders@fernhollow.example, we answer the same day.', reading: { primary_action: { type: 'get_quote', label: 'Ask for a quote' }, lead_delivery: 'email', first_steps: [{ step: 'A talk about what you need', takes: 'a few minutes' }, { step: 'Trial deliveries', takes: 'a week' }], contact: { email: 'orders@fernhollow.example', reply_time: 'the same day' } } });
  await ask('answer', { question: 5, said: 'Sourdough, delivered daily. We price by the size of the daily order, on request.', reading: { offers: [{ name: 'Daily sourdough', one_liner: 'Delivered by seven.' }], pricing: { published: false, line: 'We price by the size of the daily order.' } } });
  assert.equal((await ask('start_interview')).data.question.number, 6);
  return { srv, made, ask };
}

test('in the chat: the follow-up asks for the day and the writer; what they give is kept; a day they did not say whole is left out, and asked for', async () => {
  const { srv, made, ask } = await toSix();
  const first = await ask('answer', { question: 6, said: 'Our case study: a bakery chain that cut its waste by a third, fine to show. We did it last summer.', reading: { proof: [{ type: 'case_study', text: CASE, may_show: 'yes', published: '2025-06-01' }] } });
  assert.equal(first.ok, true, first.message);
  assert.match(first.data.notice.not_in_their_words[0], /the day 2025-06-01/, 'a day they never said is not kept');
  assert.match(first.data.notice.so, /A case study's day or writer that is not in their words is left out/);
  assert.match(first.data.follow_up.ask, /on what day it was first published, and who wrote it/);
  const then = await ask('answer', { question: 6, said: 'It went up on our site on 2 June 2025. Our head baker, Sam Okafor, wrote it.', reading: { proof: [{ type: 'case_study', text: CASE, may_show: 'yes', published: '2025-06-02', author: { name: 'Sam Okafor', job_title: 'Head baker' } }] } });
  assert.equal(then.ok, true, then.message);
  assert.equal(then.data.question.number, 7, 'asked once');
  const seven = await ask('answer', { question: 7, said: 'Logo yes. No photos. Colours I do not mind.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' } } });
  assert.match(seven.data.follow_up.ask, /the addresses of the company's own pages elsewhere[\s\S]*who writes your articles/);
  // A team is no answer to who writes them; a person is.
  const team = await ask('answer', { question: 7, said: 'The team writes them.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, person: { name: 'The team', signs_articles: true } } });
  assert.equal(team.ok, false);
  assert.match(team.message, /A team is no person/);
  const done = await ask('answer', { question: 7, said: 'We are at profiles.example.com/fernhollow. Sam Okafor writes our articles, he is our head baker.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, company_profiles: ['profiles.example.com/fernhollow'], person: { name: 'Sam Okafor', job_title: 'Head baker', signs_articles: true } } });
  assert.equal(done.ok, true, done.message);
  assert.equal(done.data.question.number, 8);
  const iv = srv.store.read(made.intake).people[0].interview;
  assert.deepEqual(iv.answers[6].value.proof[0], { type: 'case_study', text: CASE, may_show: 'yes', published: '2025-06-02', author: { name: 'Sam Okafor', job_title: 'Head baker' } });
  assert.deepEqual(iv.answers[7].value.person, { name: 'Sam Okafor', job_title: 'Head baker', signs_articles: true });
  assert.deepEqual(iv.answers[7].value.company_profiles, ['https://profiles.example.com/fernhollow']);
});

test('in the chat: "none" is an answer, and is not asked again', async () => {
  const { ask } = await toSix();
  await ask('answer', { question: 6, said: 'A bakery chain that cut its waste by a third, yes.', reading: { proof: [{ type: 'case_study', text: CASE, may_show: 'yes' }] } });
  const none = await ask('answer', { question: 6, said: 'We never published it with a date, and nobody signed it.', reading: { proof: [{ type: 'case_study', text: CASE, may_show: 'yes' }] } });
  assert.equal(none.data.question.number, 7);
});

test('in a pasted brief: a case study\'s day and writer are kept when the paste gives them whole, and the rest is asked for', async () => {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  const ask = (tool, args) => call(srv.handle, made.code, tool, args);
  const text = [
    'Fernhollow Bakery. Sourdough for cafes in town.',
    'Proof: our case study on a bakery chain that cut its waste by a third, fine to show. It went up on 2 June 2025 and our head baker Sam Okafor wrote it.',
    'Another case study: a hotel that bakes no more, fine to show. Published in June 2025.',
  ].join('\n');
  const r = await ask('paste_my_brief', {
    text,
    answers: [
      { question: 1, reading: { name: 'Fernhollow Bakery', one_liner: 'Sourdough for cafes in town.' }, quotes: { name: 'Fernhollow Bakery. Sourdough', one_liner: 'Sourdough for cafes in town.' } },
      { question: 6, reading: { proof: [
        { type: 'case_study', text: 'A bakery chain that cut its waste by a third', may_show: 'yes', published: '2025-06-02', author: { name: 'Sam Okafor', job_title: 'Head baker' } },
        { type: 'case_study', text: 'A hotel that bakes no more', may_show: 'yes', published: '2025-06-01' },
      ] },
      quotes: {
        'proof.0': 'our case study on a bakery chain that cut its waste by a third, fine to show',
        'proof.0.published': 'It went up on 2 June 2025',
        'proof.0.author': 'our head baker Sam Okafor wrote it',
        'proof.1': 'Another case study: a hotel that bakes no more, fine to show',
        'proof.1.published': 'Published in June 2025',
      } },
    ],
  });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.data.not_used.map((d) => [d.what, d.why]), [['proof.1.published', 'its quote does not give this day whole']]);
  const iv = srv.store.read(made.intake).people[0].interview;
  assert.deepEqual(iv.answers[6].value.proof.map((p) => [p.published, p.author?.name]), [['2025-06-02', 'Sam Okafor'], [undefined, undefined]]);
  const six = r.data.still_to_ask.find((x) => x.question === 6);
  assert.match(six.ask, /For the case study "A hotel that bakes no more": on what day it was first published, and who wrote it/);
  // Question 7 is not in the paste: it is asked whole, the company's pages elsewhere with it.
  assert.match(r.data.still_to_ask.find((x) => x.question === 7).ask, /the company's own pages elsewhere/);
});

test('end to end: what one person gave reaches the brief and the merged brief, a colleague\'s "don\'t know" takes nothing away, and the site states it', async () => {
  const run = await runScript(quillmere);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  const caseStudy = (b) => b.proof.find((p) => p.type === 'case_study');
  const md = out.own.find((b) => b.stakeholders[0].role === 'Managing director');
  assert.equal(caseStudy(md).published, '2024-03-14');
  assert.deepEqual(caseStudy(md).author, { name: 'Priya Raman', job_title: 'Principal acoustician' });
  assert.deepEqual(md.company.profiles, ['https://profiles.example.com/quillmere-acoustics']);
  assert.deepEqual(md.company.person, { name: 'Priya Raman', job_title: 'Principal acoustician', signs_articles: true });
  const b = out.merged;
  assert.equal(caseStudy(b).published, '2024-03-14');
  assert.deepEqual(caseStudy(b).author, { name: 'Priya Raman', job_title: 'Principal acoustician' });
  assert.ok(b.proof.filter((p) => p.type !== 'case_study').every((p) => p.published === undefined && p.author === undefined));
  assert.deepEqual(validate('brief.schema.json', b), []);
  for (const own of out.own) assert.deepEqual(validate('brief.schema.json', own), []);

  const dir = writeSite(path.join(tempDir('schema-facts-'), 'site'), b, quillmere.SITE);
  const built = await buildSite({ siteDir: dir, outDir: path.join(path.dirname(dir), 'dist'), direction: b.directions[0].id, quiet: true });
  assert.ok(!built.schemaFacts.missing.some((f) => f.fact === 'profiles' || f.fact === 'articles_writer'), JSON.stringify(built.schemaFacts.missing));
  const graph = [...fs.readFileSync(path.join(built.pub, 'notes/clapping-test/index.html'), 'utf8').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => { const g = JSON.parse(m[1]); return g['@graph'] || [g]; });
  const article = graph.find((n) => /Article|BlogPosting/.test(n['@type']));
  const author = graph.find((n) => n['@id'] === article.author['@id']) || article.author;
  assert.equal(author['@type'], 'Person');
  assert.equal(author.name, 'Priya Raman');
});
