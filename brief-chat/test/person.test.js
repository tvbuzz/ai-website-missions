// The one person the site should name (the founder or the lead expert), and the company's own
// pages elsewhere: question 7 asks for them, by chat and in a pasted brief; the brief holds them
// as the person gave them, the merge keeps them, and the generator names them. A person nobody
// named is never made up. Every company, person and address here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runScript, tempDir } from './helpers.js';
import { writeSite } from './site.js';
import { exportBriefs } from '../src/intake.js';
import { byNumber } from '../src/questions.js';
import { takePaste } from '../src/paste.js';
import { newInterview } from '../src/interview.js';
import { individualBrief } from '../src/brief.js';
import { validate } from '../../core/foundation/load.js';
import { buildSite } from '../../core/build.js';
import * as kestrel from './scripts/kestrel.js';

const CTX = { now: '2026-12-07T12:00:00Z', today: '2026-12-07', isDecider: true, personId: 's1' };
const Q7 = byNumber(7);

test('question 7 asks for the one person the site should name, and the company\'s own pages elsewhere', () => {
  const words = Q7.words({});
  assert.match(words, /one person the site should name, such as the founder or your lead expert/);
  assert.match(words, /their job/);
  assert.match(words, /whether they sign your articles/);
  assert.match(words, /company's own pages elsewhere, such as its LinkedIn page/);
  for (const k of ['person', 'company_profiles']) assert.ok(Q7.reading[k], `the reading lists ${k}`);
});

test('a person with no job is asked for it once; an address that is not one is asked about, and never kept as one', () => {
  const noJob = Q7.read({ person: { name: 'Rowan Hale' } });
  assert.equal(Q7.thin(noJob).about, 'person');
  const badAddress = Q7.read({ person: { name: 'Rowan Hale', job_title: 'Founder', profiles: ['my linkedin'] }, company_profiles: ['linkedin.com/company/kestrel-lane'] });
  assert.deepEqual(badAddress.person.profiles, undefined);
  assert.deepEqual(badAddress.company_profiles, ['https://linkedin.com/company/kestrel-lane']);
  assert.match(Q7.thin(badAddress).ask, /"my linkedin" doesn't read as a web address/);
  assert.deepEqual(Q7.read({ person: { job_title: 'Founder' } }), Q7.read({}), 'no name, no person');
  assert.throws(() => Q7.read({ person: { name: 'Rowan Hale', email: 'rowan@kestrel.example.com' } }), /does not take: "email"/);
});

test('by chat: the person and the profiles go into the brief, the merged brief keeps them, and the site names the person', async () => {
  const script = structuredClone({ INTAKE: kestrel.INTAKE, CONVERSATIONS: kestrel.CONVERSATIONS });
  const conv = script.CONVERSATIONS.find((c) => c.turns.some(([tool, args]) => tool === 'answer' && args.question === 7));
  const at = conv.turns.findIndex(([tool, args]) => tool === 'answer' && args.question === 7);
  const turn = conv.turns[at];
  // With the person and the company's pages given at once, question 7 asks no more.
  conv.turns.splice(at + 1, 1);
  turn[2] = {};
  turn[1] = {
    question: 7,
    said: `${turn[1].said} Name me on the site: Rowan Hale, owner and lead physiotherapist, I write all our notes. My profile is profiles.example.com/rowan-hale. Our page elsewhere is register.example.com/kestrel-lane.`,
    reading: { ...turn[1].reading, person: { name: 'Rowan Hale', job_title: 'Owner and lead physiotherapist', profiles: ['profiles.example.com/rowan-hale'], signs_articles: true }, company_profiles: ['register.example.com/kestrel-lane'] },
  };
  const run = await runScript(script);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  const want = { name: 'Rowan Hale', job_title: 'Owner and lead physiotherapist', profiles: ['https://profiles.example.com/rowan-hale'], signs_articles: true };
  assert.deepEqual(out.own[0].company.person, want);
  assert.deepEqual(out.merged.company.person, want);
  assert.deepEqual(out.merged.company.profiles, ['https://register.example.com/kestrel-lane']);
  assert.deepEqual(validate('brief.schema.json', out.merged), [], 'the merged brief fits the format');

  const dir = writeSite(path.join(tempDir('brief-chat-person-'), 'site'), out.merged, kestrel.SITE);
  const outDir = path.join(path.dirname(dir), 'dist');
  await buildSite({ siteDir: dir, outDir, direction: out.merged.directions[0].id, quiet: true });
  const graph = (file) => [...fs.readFileSync(path.join(outDir, 'public', file), 'utf8').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])['@graph']);
  const home = graph('index.html');
  assert.deepEqual(home.find((n) => n['@type'] === 'Organization').sameAs, ['https://register.example.com/kestrel-lane']);
  const article = graph(`${kestrel.SITE.article.section.slice(1)}${kestrel.SITE.article.slug}/index.html`);
  const author = article.find((n) => n['@type'] === 'BlogPosting').author['@id'];
  const person = article.find((n) => n['@id'] === author);
  assert.equal(person.name, 'Rowan Hale');
  assert.deepEqual(person.sameAs, ['https://profiles.example.com/rowan-hale']);
});

test('by chat, with nobody named: the brief has no person, and the site names nobody', async () => {
  const run = await runScript(kestrel);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.equal(out.merged.company.person, undefined);
  assert.equal(out.merged.company.profiles, undefined);
});

test('a pasted brief: the person is kept only as the paste gives them, and a paste without one is asked', () => {
  const text = 'Hazelby Kites makes kites by hand. We have a logo. Our founder Ada Brennan writes every article on the site. Her profile is profiles.example.com/ada-brennan. Our LinkedIn page is linkedin.com/company/hazelby-kites.';
  const iv = newInterview();
  takePaste(iv, { text, answers: [
    { question: 1, reading: { name: 'Hazelby Kites', one_liner: 'Makes kites by hand.' }, quotes: { name: 'Hazelby Kites makes kites', one_liner: 'makes kites by hand' } },
    { question: 7, reading: { logo: 'have', person: { name: 'Ada Brennan', job_title: 'Founder', profiles: ['profiles.example.com/ada-brennan'], signs_articles: true }, company_profiles: ['linkedin.com/company/hazelby-kites'] },
      quotes: { logo: 'We have a logo', person: 'Our founder Ada Brennan writes every article on the site' } },
  ] }, CTX);
  assert.deepEqual(iv.answers[7].value.person, { name: 'Ada Brennan', job_title: 'Founder', profiles: ['https://profiles.example.com/ada-brennan'], signs_articles: true });
  assert.deepEqual(iv.answers[7].value.company_profiles, ['https://linkedin.com/company/hazelby-kites']);
  const { brief } = individualBrief(iv, CTX);
  assert.equal(brief.company.person.name, 'Ada Brennan');

  // A name, a job or a profile the paste does not give is not used; with no name, no person.
  const iv2 = newInterview();
  takePaste(iv2, { text, answers: [
    { question: 7, reading: { logo: 'have', person: { name: 'Ada Brennan-Fox', job_title: 'Chief executive', profiles: ['profiles.example.com/someone-else'], signs_articles: true } },
      quotes: { logo: 'We have a logo', person: 'Our founder Ada Brennan writes every article on the site' } },
  ] }, CTX);
  assert.equal(iv2.answers[7].value.person, undefined, 'the name is not the paste\'s, so the person goes whole');
  assert.ok(iv2.pasted.not_used.some((d) => d.question === 7 && /person/.test(d.field)));

  // A paste that names nobody is asked about the person, and about the company's pages.
  const iv3 = newInterview();
  takePaste(iv3, { text: 'Hazelby Kites makes kites by hand. We have a logo and our own photos. Keep our red exactly. No articles.', answers: [
    { question: 7, reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact' }, articles_feed: 'none' }, quotes: { logo: 'We have a logo', photos: 'our own photos', brand_colours: 'Keep our red exactly', articles_feed: 'No articles' } },
  ] }, CTX);
  assert.equal(iv3.answers[7].value.person, undefined);
  assert.match(iv3.paste_follow_ups[7].ask, /whether the site should name one person, such as the founder or your lead expert/);
  assert.match(iv3.paste_follow_ups[7].ask, /company's own pages elsewhere/);
});

test('a pasted "signs the articles" needs words that say so', () => {
  const text = 'Hazelby Kites makes kites by hand. Our founder is Ada Brennan.';
  const iv = newInterview();
  takePaste(iv, { text, answers: [
    { question: 7, reading: { person: { name: 'Ada Brennan', job_title: 'Founder', signs_articles: true } }, quotes: { person: 'Our founder is Ada Brennan' } },
  ] }, CTX);
  assert.deepEqual(iv.answers[7].value.person, { name: 'Ada Brennan', job_title: 'Founder' });
});

test('merged: the decider named nobody, a colleague named someone: the merged brief names them; pages elsewhere from everyone, once each', async () => {
  const quillmere = await import('./scripts/quillmere.js');
  const script = structuredClone({ INTAKE: quillmere.INTAKE, CONVERSATIONS: quillmere.CONVERSATIONS });
  // Each person's answer to question 7 is their last turn on it: the follow-up's, which asks for
  // the company's pages elsewhere and who writes the articles.
  const q7of = (who) => script.CONVERSATIONS.filter((c) => c.who === who).flatMap((c) => c.turns).filter(([tool, args]) => tool === 'answer' && args.question === 7).at(-1);
  const mk = q7of('mk');
  mk[1] = { ...mk[1], said: 'Put our founder on the site: Iris Vale, founder. Our page is register.example.com/quillmere.', reading: { ...mk[1].reading, person: { name: 'Iris Vale', job_title: 'Founder' }, company_profiles: ['register.example.com/quillmere'] } };
  const md = q7of('md');
  const { person: _named, ...mdReading } = md[1].reading;
  md[1] = { ...md[1], said: 'We are on register.example.com/quillmere, and profiles.example.com/quillmere. Nobody writes articles yet.', reading: { ...mdReading, company_profiles: ['register.example.com/quillmere', 'profiles.example.com/quillmere'] } };
  const run = await runScript(script);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.deepEqual(out.merged.company.person, { name: 'Iris Vale', job_title: 'Founder' });
  assert.deepEqual(out.merged.company.profiles, ['https://register.example.com/quillmere', 'https://profiles.example.com/quillmere']);
  assert.deepEqual(validate('brief.schema.json', out.merged), []);
});
