// The site's brief may name one person who signs the company's articles (company.person, with
// signs_articles). The site builder signs every article that names no author with them
// (core/foundation/authors.js). A post that the client asks for by conversation follows the
// same rule: with no author given it names none, so the builder signs it, and site control
// says who that is. An author given, "team" too, is kept. The person is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { seedSite } from '../src/admin.js';
import { buildOnlyCheck } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { SAMPLE, tool, tmp, rm, builtPage } from './helpers.js';

const ines = { name: 'Ines Calloway', job_title: 'Head of research', profiles: ['https://profiles.example/ines-calloway'] };

// One site, a copy of the sample whose brief names `person` (or nobody).
async function siteWith(person) {
  const from = tmp('brief-signer-site-');
  fs.cpSync(SAMPLE, from, { recursive: true });
  const file = path.join(from, 'brief.json');
  const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (person) brief.company = { ...brief.company, person };
  fs.writeFileSync(file, `${JSON.stringify(brief, null, 2)}\n`);
  const dataDir = tmp();
  const server = await startServer({ dataDir, check: buildOnlyCheck, mailer: memoryMailer() });
  await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from, name: 'Larkfield north', timezone: 'Europe/London' });
  const token = (await server.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'Test assistant' })).access_token;
  const call = async (name, args = {}) => { const r = await tool(server, token, name, args); assert.equal(r.isError, false, r.said); return r.data; };
  return { server, dataDir, call, close: async () => { await server.close(); rm(dataDir); rm(from); } };
}

const post = (title, extra = {}) => ({
  title, topics: ['Energy audits'], ...extra,
  description: 'What a boiler that runs all night costs a small office over one winter, and the two settings that stop it.',
  body: `Most small offices heat an empty building every night.\n\n## What it costs\n\n${'A boiler that runs through the night burns fuel that nobody feels. '.repeat(6)}\n\n## What to change\n\nSet the clock, and set the frost guard.`,
});

const graph = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((g) => g['@graph'] || [g]);
const authorOn = (html) => graph(html).find((n) => n['@type'] === 'BlogPosting').author;

test('a post written with no author is signed by the brief\'s person who signs the articles, on the built page too', async () => {
  const w = await siteWith({ ...ines, signs_articles: true });
  try {
    const site = await w.call('get_site');
    assert.deepEqual({ id: site.posts.signed_by_default.id, name: site.posts.signed_by_default.name, job_title: site.posts.signed_by_default.job_title }, { id: 'ines-calloway', name: 'Ines Calloway', job_title: 'Head of research' }, 'site control can say who signs posts');
    const listed = site.people.find((p) => p.id === 'ines-calloway');
    assert.ok(listed && listed.from_the_brief, 'and lists the person among the people a post can name');

    const saved = await w.call('save_post', post('Heating an empty office all night'));
    assert.equal(saved.author, 'ines-calloway');
    assert.match(saved.signed_by, /^Ines Calloway, Head of research/);
    // The post names no author of its own: the builder signs it, by its one rule.
    assert.equal((await w.call('get_post', { slug: saved.slug })).author, 'ines-calloway');

    const pre = await w.call('preview');
    assert.equal(pre.check.passed, true, JSON.stringify(pre.check));
    const html = builtPage(w, 'north', pre.version, saved.address);
    assert.ok(html, 'the post is built');
    assert.deepEqual(authorOn(html), { '@id': 'https://larkfield.example/#person-ines-calloway' });
    assert.match(html, /class="byline">Written by <strong><a href="\/about\/" rel="author"[^>]*>Ines Calloway<\/a><\/strong>, Head of research/);
    const person = graph(html).find((n) => n['@id'] === 'https://larkfield.example/#person-ines-calloway');
    assert.deepEqual(person.sameAs, ['https://profiles.example/ines-calloway']);
  } finally { await w.close(); }
});

test('an author given is kept: a person of the settings, "team", or the brief\'s person by name', async () => {
  const w = await siteWith({ ...ines, signs_articles: true });
  try {
    const tom = await w.call('save_post', post('What a survey of a small office finds', { author: 'tom-akerele' }));
    assert.equal(tom.author, 'tom-akerele');
    assert.equal(tom.signed_by, undefined);
    const team = await w.call('save_post', post('What the team checks before a report goes out', { author: 'team' }));
    assert.equal(team.author, 'team');
    const named = await w.call('save_post', post('Three questions to ask before a retrofit', { author: 'Ines Calloway' }));
    assert.equal(named.author, 'ines-calloway', 'the brief\'s person can be named, though the settings do not list them');

    const pre = await w.call('preview');
    assert.equal(pre.check.passed, true, JSON.stringify(pre.check));
    assert.deepEqual(authorOn(builtPage(w, 'north', pre.version, tom.address)), { '@id': 'https://larkfield.example/#person-tom-akerele' });
    assert.deepEqual(authorOn(builtPage(w, 'north', pre.version, team.address)), { '@id': 'https://larkfield.example/#team' });
    assert.deepEqual(authorOn(builtPage(w, 'north', pre.version, named.address)), { '@id': 'https://larkfield.example/#person-ines-calloway' });

    // A post's own author taken away (null) is signed as a post that names none.
    const back = await w.call('save_post', { slug: team.slug, author: null });
    assert.equal(back.saved, true);
    assert.equal((await w.call('get_post', { slug: team.slug })).author, 'ines-calloway');
  } finally { await w.close(); }
});

test('a brief\'s person who does not sign the articles, or no person: a post with no author is the business\'s', async () => {
  for (const person of [ines, { ...ines, signs_articles: false }, null]) {
    const w = await siteWith(person);
    try {
      const site = await w.call('get_site');
      assert.equal(site.posts.signed_by_default.id, 'team', JSON.stringify(person));
      assert.equal(site.people.some((p) => p.id === 'ines-calloway'), person !== null, 'a named person is still a person a post can name');
      const saved = await w.call('save_post', post('Heating an empty office all night'));
      assert.equal(saved.author, 'team');
      assert.match(saved.signed_by, /the business/);
      const pre = await w.call('preview');
      assert.equal(pre.check.passed, true, JSON.stringify(pre.check));
      assert.deepEqual(authorOn(builtPage(w, 'north', pre.version, saved.address)), { '@id': 'https://larkfield.example/#team' });
    } finally { await w.close(); }
  }
});
