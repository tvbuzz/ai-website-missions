// A client asks their assistant what brought the site's enquiries, and hears of their own
// site's alone.
//
// Site control's server with the hosted reader (leads.js): the go-live module's job reads the
// lead store's database through Cloudflare's interface, here the go-live module's local
// stand-in (publisher/test/fake-cloudflare.js), with the store on its database stand-in. Two
// sites' leads are in the one store. Nothing reaches past this machine, the key is made up on
// every run, and every person, company and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { makeStore, lead } from '../../lead-store/test/helpers.js';
import { storeLeads } from '../src/leads.js';
import { world, tool } from './helpers.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');
const STORE = 'lead-store';
// The store's clock in its tests stands at 2 March 2026: count that day.
const DAY = { from: '2026-03-02', to: '2026-03-03' };
const NORTH_ONLY = 'Wrenfield Dairy';
const SOUTH_ONLY = 'Quillon Bakery';

async function cloud() {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const kept = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const statements = [];
  const prepare = kept.db.prepare.bind(kept.db);
  kept.db.prepare = (sql) => { statements.push(String(sql)); return prepare(sql); };
  const databaseId = crypto.randomBytes(16).toString('hex');
  fake.addDatabase(databaseId, kept.db);
  fake.addWorker(STORE, { handler: (request) => kept.store.fetch(request, kept.env, { waitUntil() {} }) });
  fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: databaseId }], live: true });
  return { fake, key, kept, statements };
}

// Leads straight into the store, as its form functions send them.
async function seed(kept) {
  const admin = (await import('../../lead-store/test/helpers.js')).ADMIN;
  kept.env.ADMIN_TOKEN_SHA256 = crypto.createHash('sha256').update(admin).digest('hex');
  const site = async (id, origin) => {
    const made = await kept.call(admin, 'PUT', `/v1/admin/sites/${id}`, { name: `Larkfield ${id}`, origin, notify_to: [`${id}@example.test`], offers: { 'audit-checklist': { title: 'The audit checklist' }, 'survey-call': { title: 'A survey call' } } });
    assert.equal(made.status, 201, made.text);
    return (await kept.call(admin, 'POST', `/v1/admin/sites/${id}/tokens`, { scope: 'write', label: 'form function' })).data.token;
  };
  const north = await site('north', 'https://www.larkfield-north.example');
  const south = await site('south', 'https://www.larkfield-south.example');
  const send = async (token, over) => assert.equal((await kept.call(token, 'POST', '/v1/leads', lead({ site: 'www.larkfield.example', page: '/contact/', ...over }))).status, 201);
  // North: two from a campaign, one from a search, one whose visitor said no.
  await send(north, { name: NORTH_ONLY, email: 'orla@wrenfield.example', offers: ['audit-checklist'], campaign: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring-audit' }, landing: '/spring-offer/', referrer: '', source_basis: 'recorded' });
  await send(north, { name: 'Tamsin Royle', email: 'tamsin@wrenfield.example', offers: ['audit-checklist'], campaign: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring-audit' }, landing: '/spring-offer/', referrer: '', source_basis: 'recorded' });
  await send(north, { name: 'Ifan Morley', email: 'ifan@morley.example', offers: ['survey-call'], campaign: {}, landing: '/energy-audit/', referrer: 'www.google.com', source_basis: 'recorded' });
  await send(north, { name: 'Bea Lund', email: 'bea@lund.example', offers: [], campaign: { utm_source: 'secret-source', utm_campaign: 'kept-anyway' }, landing: '/hidden/', referrer: 'private.example', source_basis: 'withheld' });
  // South: five, all from a social network, under names north never has.
  for (let i = 0; i < 5; i += 1) await send(south, { name: `${SOUTH_ONLY} ${i}`, email: `owner${i}@quillon.example`, campaign: {}, landing: '/south-landing/', referrer: 'www.linkedin.com', source_basis: 'recorded' });
}

async function serve(c, extra = {}) {
  const leads = storeLeads({ accountId: ACCOUNT, storeWorker: STORE, env: { CLOUDFLARE_API_TOKEN: c.key }, fetch: localOnlyFetch, apiBase: c.fake.apiBase, sleep: noWait, ...extra });
  return world({ live: false, leads });
}

test('a client counts their own site\'s enquiries by what brought them, and sees no other site\'s', { timeout: 120000 }, async () => {
  const c = await cloud();
  await seed(c.kept);
  c.statements.length = 0;
  const w = await serve(c);
  try {
    const n = await tool(w.server, w.north, 'leads_by_source', DAY);
    assert.equal(n.isError, false, n.said);
    assert.equal(n.data.leads, 4);
    assert.equal(n.data.recorded, 3);
    assert.deepEqual(n.data.not_recorded, { visitor_did_not_agree: 1, site_keeps_no_source: 0, before_sources_were_kept: 0 });
    const counted = Object.fromEntries(n.data.groups.map((g) => [g.source, g.leads]));
    assert.deepEqual(counted, {
      'Campaign: newsletter / email': 2,
      'Search: google.com': 1,
      'Not recorded: the visitor did not agree, or their browser asks sites not to': 1,
    });
    // The listed enquiries name the offer by its title, and no person unless asked.
    const campaign = n.data.groups.find((g) => g.source.startsWith('Campaign'));
    assert.deepEqual(campaign.latest.map((l) => [l.campaign, l.landing, l.offers]), [['spring-audit', '/spring-offer/', ['The pre-survey checklist']], ['spring-audit', '/spring-offer/', ['The pre-survey checklist']]]);
    assert.doesNotMatch(n.raw, /Wrenfield|wrenfield|Okafor|Royle|@/);
    assert.match(n.data.note, /not recorded/i);
    // What the visitor who said no sent along was never kept, so it cannot be counted.
    assert.doesNotMatch(n.raw, /secret-source|kept-anyway|\/hidden\/|private\.example/);

    // Asked for, the names and addresses come, of this site's enquiries.
    const named = await tool(w.server, w.north, 'leads_by_source', { ...DAY, include_contacts: true, by: 'offer' });
    assert.equal(named.isError, false, named.said);
    assert.match(named.raw, new RegExp(NORTH_ONLY));
    assert.deepEqual(Object.fromEntries(named.data.groups.map((g) => [g.offer, g.leads])), { 'The pre-survey checklist': 2, 'Book a survey call': 1, 'No offer: a plain enquiry': 1 });

    // South's own token sees south's five, and north's sees none of them: no way to ask otherwise.
    const s = await tool(w.server, w.south, 'leads_by_source', { ...DAY, include_contacts: true });
    assert.equal(s.data.leads, 5);
    assert.deepEqual(s.data.groups.map((g) => [g.source, g.leads]), [['Social: linkedin.com', 5]]);
    assert.doesNotMatch(s.raw, new RegExp(NORTH_ONLY));
    for (const args of [{ ...DAY, include_contacts: true }, { ...DAY, include_contacts: true, by: 'landing' }, { ...DAY, include_contacts: true, by: 'page', latest: 10 }]) {
      const r = await tool(w.server, w.north, 'leads_by_source', args);
      assert.equal(r.isError, false, r.said);
      assert.doesNotMatch(r.raw, new RegExp(`${SOUTH_ONLY}|quillon|south-landing|linkedin`));
    }
    for (const args of [{ ...DAY, site: 'south' }, { ...DAY, site_id: 'south' }, { ...DAY, account: 'acct-south' }]) {
      const r = await tool(w.server, w.north, 'leads_by_source', args);
      assert.equal(r.isError || Boolean(r.error), true, JSON.stringify(args));
      assert.doesNotMatch(r.raw, new RegExp(SOUTH_ONLY));
    }
    // Every statement that site control had read a lead by was bound to a site, and none read a message.
    const reads = c.statements.filter((s) => /FROM leads/.test(s) && /^\s*SELECT/i.test(s));
    assert.ok(reads.length >= 5);
    for (const sql of reads) {
      assert.match(sql, /WHERE site_id = \?1/);
      assert.doesNotMatch(sql, /\bmessage\b/);
    }
  } finally { await w.close(); await c.fake.close?.(); }
});

test('a sign-in that may only read can count the enquiries; a question out of range is the client\'s to mend', { timeout: 120000 }, async () => {
  const c = await cloud();
  await seed(c.kept);
  const w = await serve(c);
  try {
    const bad = await tool(w.server, w.north, 'leads_by_source', { days: 30, from: '2026-03-01' });
    assert.equal(bad.isError, true);
    assert.match(bad.said, /not both/);
    const backwards = await tool(w.server, w.north, 'leads_by_source', { from: '2026-03-05', to: '2026-03-01' });
    assert.equal(backwards.isError, true);
    assert.match(backwards.said, /comes after/);
    // A read-only sign-in may count: it is a read.
    const reader = await w.token('north', ['site:read'], 'Reader');
    const r = await tool(w.server, reader, 'leads_by_source', DAY);
    assert.equal(r.isError, false, r.said);
    assert.equal(r.data.leads, 4);
  } finally { await w.close(); await c.fake.close?.(); }
});

test('with no lead store linked, or none reachable, the tool says so and shows nothing', { timeout: 120000 }, async () => {
  const none = await world({ live: false });
  try {
    const r = await tool(none.server, none.north, 'leads_by_source', DAY);
    assert.equal(r.isError, true);
    assert.match(r.said, /not linked to site control/);
  } finally { await none.close(); }
  const c = await cloud();
  const said = [];
  const leads = storeLeads({ accountId: ACCOUNT, storeWorker: 'no-such-worker', env: { CLOUDFLARE_API_TOKEN: c.key }, fetch: localOnlyFetch, apiBase: c.fake.apiBase, sleep: noWait });
  const w = await world({ live: false, leads, log: (e) => said.push(e) });
  try {
    const r = await tool(w.server, w.north, 'leads_by_source', DAY);
    assert.equal(r.isError, true);
    assert.match(r.said, /could not be reached just now/);
    assert.doesNotMatch(r.said, /no-such-worker|cloudflare/i);
  } finally { await w.close(); await c.fake.close?.(); }
});
