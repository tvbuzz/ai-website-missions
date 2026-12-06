// What brought each lead: kept only as the form function says the visitor's choice allows,
// counted for one site alone, and read the same way through Cloudflare's interface
// (direct.js) as through the store's own address. Every person and company is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';
import { sourceOf, bySource, kindOfHost, sourcesQuery, GROUPINGS } from '../src/sources.js';
import { leadSources } from '../src/direct.js';
import { checkLead } from '../src/validate.js';
import { noticeMessage } from '../src/notify.js';

const VISIT = { campaign: { utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'spring-audit' }, landing: '/guides/audit/', referrer: 'www.linkedin.com' };

test('a lead whose form function says the source was withheld keeps none of it, whatever came with it', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  for (const basis of ['withheld', 'off']) {
    const sent = lead({ ...VISIT, source_basis: basis });
    assert.equal((await s.call(a.write, 'POST', '/v1/leads', sent)).status, 201);
    const [row] = s.db.peek('SELECT campaign, landing, referrer, source_basis, page, offers FROM leads WHERE id = ?1', sent.id);
    assert.deepEqual(JSON.parse(row.campaign), {}, `${basis}: no campaign tag`);
    assert.equal(row.landing, '', `${basis}: no landing page`);
    assert.equal(row.referrer, '', `${basis}: no referring site`);
    assert.equal(row.source_basis, basis);
    // The enquiry itself stays whole: the page it was sent from is part of it.
    assert.equal(row.page, '/services/staircases/');
  }
});

test('a lead whose source was recorded keeps the landing page and the referring site\'s host alone', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const sent = lead({ ...VISIT, referrer: 'WWW.LinkedIn.com', source_basis: 'recorded' });
  await s.call(a.write, 'POST', '/v1/leads', sent);
  const [row] = s.db.peek('SELECT campaign, landing, referrer, source_basis FROM leads WHERE id = ?1', sent.id);
  assert.equal(row.landing, '/guides/audit/');
  assert.equal(row.referrer, 'www.linkedin.com');
  assert.equal(row.source_basis, 'recorded');
  assert.deepEqual(JSON.parse(row.campaign), VISIT.campaign);
  // An address, a path, a port or a word that is no host is not kept as the referring site.
  for (const bad of ['https://www.linkedin.com/feed/', 'linkedin.com/in/someone', 'linkedin.com:443', 'localhost', 'a b.example', 'x'.repeat(254) + '.example']) {
    assert.equal(checkLead(lead({ referrer: bad, source_basis: 'recorded' })).lead.referrer, '', bad);
  }
  for (const bad of ['//evil.example/', '/a?b=c', 'guides/audit/', '/a.html']) assert.equal(checkLead(lead({ landing: bad, source_basis: 'recorded' })).lead.landing, '', bad);
  // An unknown word is no word: kept as a form function from before the word would send it.
  assert.equal(checkLead(lead({ source_basis: 'yes' })).lead.source_basis, '');
});

test('the notice says where the visit began and which site sent it, as the browser\'s word, and says when nothing could be kept', async () => {
  const site = { id: 'harbour-lane', ...joinery };
  const base = { id: '00000000-0000-4000-8000-000000000001', received_at: '2026-03-02T09:00:00.000Z', expires_at: '2027-03-02T09:00:00.000Z', name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: '', offers: [], offers_unlisted: [], page: '/contact/', campaign: {}, landing: '', referrer: '', source_basis: '' };
  const kept = noticeMessage({ site, lead: { ...base, landing: '/guides/audit/', referrer: 'www.linkedin.com', source_basis: 'recorded' }, to: 'a@harbourlane.example', from: 'n@mail.example' }).text;
  assert.match(kept, /^> Landed on: https:\/\/www\.harbourlane\.example\/guides\/audit\/$/m);
  assert.match(kept, /^> Came from: www\.linkedin\.com$/m);
  assert.doesNotMatch(kept, /not recorded/);
  const withheld = noticeMessage({ site, lead: { ...base, source_basis: 'withheld' }, to: 'a@harbourlane.example', from: 'n@mail.example' }).text;
  assert.match(withheld, /^Source: {4}not recorded: the visitor did not agree to it/m);
  assert.doesNotMatch(withheld, /Landed on|Came from/);
});

test('each lead\'s source in a client\'s words: a campaign, a kind of site, direct, or why it was not recorded', () => {
  assert.equal(sourceOf({ source_basis: 'recorded', campaign: { utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'spring' } }).channel, 'Campaign: linkedin / social');
  assert.equal(sourceOf({ source_basis: 'recorded', campaign: {}, referrer: 'www.google.co.uk' }).channel, 'Search: google.co.uk');
  assert.equal(sourceOf({ source_basis: 'recorded', campaign: {}, referrer: 'chatgpt.com' }).channel, 'AI assistant: chatgpt.com');
  assert.equal(sourceOf({ source_basis: 'recorded', campaign: {}, referrer: 'lnkd.in' }).channel, 'Social: lnkd.in');
  assert.equal(sourceOf({ source_basis: 'recorded', campaign: {}, referrer: 'trade-weekly.example' }).channel, 'Link from another site: trade-weekly.example');
  assert.match(sourceOf({ source_basis: 'recorded', campaign: {} }).channel, /^Direct/);
  // Nothing recorded is never "direct": nothing can be told from nothing kept.
  assert.match(sourceOf({ source_basis: 'withheld', campaign: {} }).channel, /^Not recorded: the visitor did not agree/);
  assert.match(sourceOf({ source_basis: 'off', campaign: {} }).channel, /^Not recorded: this site keeps no source/);
  assert.match(sourceOf({ source_basis: '', campaign: {} }).channel, /^Not recorded: the enquiry came before/);
  // A lead from before the word that carries tags is counted by them.
  assert.equal(sourceOf({ source_basis: '', campaign: { utm_source: 'newsletter' } }).channel, 'Campaign: newsletter');
  // Where a withheld lead somehow holds tags (it cannot be kept so), they are not read.
  assert.equal(sourceOf({ source_basis: 'withheld', campaign: { utm_source: 'x' }, referrer: 'google.com' }).recorded, false);
  assert.equal(kindOfHost('evil-google.com'), 'Link from another site', 'a host is a search engine\'s only under its own name');
});

test('leads by source: one site\'s count, with no name or address unless asked, and none of another site\'s', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  await s.call(a.write, 'POST', '/v1/leads', lead({ ...VISIT, source_basis: 'recorded', offers: ['audit-checklist'] }));
  await s.call(a.write, 'POST', '/v1/leads', lead({ ...VISIT, source_basis: 'recorded', message: 'second', offers: ['survey-call'] }));
  await s.call(a.write, 'POST', '/v1/leads', lead({ campaign: {}, landing: '/', referrer: 'www.google.com', source_basis: 'recorded', message: 'third' }));
  await s.call(a.write, 'POST', '/v1/leads', lead({ ...VISIT, source_basis: 'withheld', message: 'fourth' }));
  // The other site's leads, many and all from one campaign of its own.
  for (let i = 0; i < 5; i++) await s.call(b.write, 'POST', '/v1/leads', lead({ name: 'Tomas Lindqvist', email: `tomas${i}@visitor.example`, site: 'www.northfield.example', campaign: { utm_source: 'dental-mailer' }, source_basis: 'recorded', message: `b${i}` }));

  const mine = await s.call(a.manage, 'GET', '/v1/leads/sources?days=30');
  assert.equal(mine.status, 200);
  assert.equal(mine.data.leads, 4);
  assert.equal(mine.data.recorded, 3);
  assert.equal(mine.data.not_recorded.visitor_did_not_agree, 1);
  assert.deepEqual(mine.data.groups.map((g) => [g.source, g.leads]), [['Campaign: linkedin / social', 2], ['Not recorded: the visitor did not agree, or their browser asks sites not to', 1], ['Search: google.com', 1]]);
  assert.doesNotMatch(mine.text, /dental-mailer|tomas|Lindqvist/, 'nothing of the other site');
  assert.doesNotMatch(mine.text, /mira\.okafor|Mira Okafor/, 'no name or address unless asked');
  const named = await s.call(a.manage, 'GET', '/v1/leads/sources?days=30&contacts=1');
  assert.match(named.text, /mira\.okafor@visitor\.example/);
  assert.doesNotMatch(named.text, /tomas/);
  // The other site's own token sees its own five, and nothing of the first.
  const theirs = await s.call(b.manage, 'GET', '/v1/leads/sources?days=30&contacts=1');
  assert.equal(theirs.data.leads, 5);
  assert.doesNotMatch(theirs.text, /linkedin|mira/i);
  // A write token reads nothing.
  assert.equal((await s.call(a.write, 'GET', '/v1/leads/sources')).status, 403);
  // By offer and by landing page.
  const byOffer = await s.call(a.manage, 'GET', '/v1/leads/sources?by=offer');
  assert.deepEqual(Object.fromEntries(byOffer.data.groups.map((g) => [g.offer, g.leads])), { 'audit-checklist': 1, 'survey-call': 1, 'No offer: a plain enquiry': 2 });
  const byLanding = await s.call(a.manage, 'GET', '/v1/leads/sources?by=landing');
  assert.deepEqual(Object.fromEntries(byLanding.data.groups.map((g) => [g.landing, g.leads])), { '/guides/audit/': 2, '/': 1, 'Not recorded: the visitor did not agree, or their browser asks sites not to': 1 });
  // A time with no lead in it.
  const before = await s.call(a.manage, 'GET', '/v1/leads/sources?from=2025-01-01&to=2025-02-01');
  assert.equal(before.data.leads, 0);
  assert.equal((await s.call(a.manage, 'GET', '/v1/leads/sources?by=everything')).status, 400);
});

test('the same count through Cloudflare\'s interface: the store\'s own statement, bound to the one site', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  await s.call(a.write, 'POST', '/v1/leads', lead({ ...VISIT, source_basis: 'recorded' }));
  await s.call(b.write, 'POST', '/v1/leads', lead({ site: 'www.northfield.example', email: 'tomas@visitor.example', campaign: { utm_source: 'dental-mailer' }, source_basis: 'recorded' }));
  const at = Math.floor(s.time.ms / 1000);
  const { query } = sourcesQuery({ days: 30 }, at);
  const made = leadSources('harbour-lane', query);
  assert.equal(made.statements.length, 1);
  assert.match(made.statements[0].sql, /WHERE site_id = \?1 AND/);
  assert.equal(made.statements[0].params[0], 'harbour-lane');
  assert.doesNotMatch(made.statements[0].sql, /\bname\b|\bemail\b|\bmessage\b/, 'no name, address or message without contacts');
  const rows = s.db.peek(made.statements[0].sql, ...made.statements[0].params);
  const direct = made.shape([rows]);
  const own = (await s.call(a.manage, 'GET', '/v1/leads/sources?days=30')).data;
  delete own.ok;
  assert.deepEqual(direct, own, 'the two ways answer the same');
  assert.throws(() => leadSources('Not A Site', query), /not a site id/);
});

test('a count reads at most its cap of leads, the newest, and says there were more', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: `l${i}`, received_at: `2026-03-0${i + 1}T00:00:00.000Z`, source_basis: 'recorded', campaign: {}, offers: [], page: '/' }));
  const out = bySource(rows, { cap: 5 });
  assert.equal(out.leads, 5);
  assert.equal(out.more, true);
  assert.equal(bySource(rows.slice(0, 5), { cap: 5 }).more, false);
  assert.deepEqual(GROUPINGS, ['channel', 'campaign', 'landing', 'page', 'offer']);
});

test('what a count may be asked: days, or a from and a to, and no more than three years', () => {
  const at = Date.parse('2026-03-02T09:00:00Z') / 1000;
  assert.equal(sourcesQuery({}, at).query.from, at - 30 * 86400);
  assert.equal(sourcesQuery({ from: '2026-01-01', to: '2026-02-01' }, at).query.to, Date.parse('2026-02-01T00:00:00Z') / 1000);
  for (const bad of [{ days: 0 }, { days: 1096 }, { days: 'x' }, { from: '2026-02-30' }, { from: '2026-02-01', to: '2026-01-01' }, { from: '2020-01-01', to: '2026-01-01' }, { days: 3, from: '2026-01-01' }, { by: 'name' }, { latest: 11 }]) {
    assert.ok(sourcesQuery(bad, at).error, JSON.stringify(bad));
  }
});
