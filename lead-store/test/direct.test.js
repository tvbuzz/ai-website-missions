// The store's own statements for the one caller that writes its database without going
// through this Worker: the go-live step that sets a new site's write token, which sends them
// through Cloudflare's interface to the database (publisher/src/lead-store-database.js), so
// that the store needs no address for its admin interface.
//
// Each statement is run here on the store's own tables, beside what the admin interface
// does with the same request, and the token it makes is tried on the store's own code. The
// values go in as text, as Cloudflare's interface sends them. Every name here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeStore, joinery, dental, lead, ADMIN } from './helpers.js';
import { siteThere, addSite, setOffers, listTokens, newWriteToken, withdrawToken, cleanLabel } from '../src/direct.js';
import { createLeadStore } from '../src/app.js';
import { memoryMailer } from '../src/mail.js';

// One statement, as the database's own binding runs it: its rows.
const runOn = async (s, statement) => {
  assert.ok(statement.params.every((value) => typeof value === 'string'), 'every value goes as text');
  return (await s.db.prepare(statement.sql).bind(...statement.params).all()).results;
};
const seconds = (s) => Math.floor(s.time.ms / 1000);
// Every column of a row, the id or hash aside, so that a column that one way
// writes and the other does not is seen.
const siteRow = (s, id) => {
  const [{ id: _id, ...rest }] = s.db.peek('SELECT * FROM sites WHERE id = ?1', id);
  return rest;
};
const tokenRow = (s, id) => {
  const [{ hash: _hash, ...rest }] = s.db.peek('SELECT * FROM tokens WHERE substr(hash, 1, 12) = ?1', id);
  return rest;
};

test('a site added by its statement is the site the admin interface adds, and one that is there already is left as it is', async () => {
  const s = await makeStore();
  const at = seconds(s);
  const withMore = { ...joinery, retention_days: 90, crm: { adapter: 'made-up-crm', settings: { list: 'enquiries' } }, limits: { per_site_hour: 30 } };
  for (const [i, settings] of [joinery, dental, withMore].entries()) {
    const made = addSite(`direct-${i}`, settings, at);
    assert.equal(made.ok, true);
    assert.deepEqual(await runOn(s, siteThere(`direct-${i}`)), []);
    assert.deepEqual(await runOn(s, made), [{ id: `direct-${i}` }]);
    assert.deepEqual(await runOn(s, siteThere(`direct-${i}`)), [{ id: `direct-${i}` }]);
    assert.equal((await s.admin('PUT', `/sites/admin-${i}`, settings)).status, 201);
    // Row for row, every column, with the same kinds of value (a whole number stays one).
    assert.deepEqual(siteRow(s, `direct-${i}`), siteRow(s, `admin-${i}`));
    const { id: _a, ...direct } = (await s.admin('GET', `/sites/direct-${i}`)).data.site;
    const { id: _b, ...viaAdmin } = (await s.admin('GET', `/sites/admin-${i}`)).data.site;
    assert.deepEqual(direct, viaAdmin);
  }
  // Run again, with other settings, it changes nothing and answers no row.
  const before = siteRow(s, 'direct-0');
  s.forward(60);
  assert.deepEqual(await runOn(s, addSite('direct-0', dental, seconds(s))), []);
  assert.deepEqual(siteRow(s, 'direct-0'), before);
});

test('settings the store would refuse are refused by its own rule, in its own words, before any statement', async () => {
  const s = await makeStore();
  for (const bad of [{ name: 'No Address' }, { ...joinery, origin: 'http://www.harbourlane.example' }, { ...joinery, crm: { adapter: 'x', settings: { api_key: 'made-up' } } }]) {
    const refused = addSite('some-site', bad, seconds(s));
    assert.equal(refused.ok, false);
    assert.equal(refused.sql, undefined);
    const put = await s.admin('PUT', '/sites/some-site', bad);
    assert.equal(put.status, 422);
    assert.deepEqual(refused.errors, put.data.fields);
  }
  assert.throws(() => addSite('Not A Site', joinery, seconds(s)), /is not a site id the lead store takes/);
  assert.throws(() => addSite('some-site', joinery, 1.5), /whole seconds since 1970/);
  assert.throws(() => siteThere('../sites'), /is not a site id/);
  assert.deepEqual(s.db.peek('SELECT id FROM sites'), []);
});

test('with the admin interface closed, a write token made by its statement keeps a lead for its own site, and withdrawn it is refused', async () => {
  // ADMIN_TOKEN_SHA256 left unset: the store has no admin at all, as on Cloudflare.
  const s = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const at = seconds(s);
  for (const [id, settings] of [['harbour-lane', joinery], ['northfield', dental]]) assert.deepEqual(await runOn(s, addSite(id, settings, at)), [{ id }]);
  for (const [method, address, body] of [['GET', '/v1/admin/sites'], ['GET', '/v1/admin/sites/harbour-lane/tokens'], ['POST', '/v1/admin/sites/harbour-lane/tokens', { scope: 'write' }], ['GET', '/v1/admin/health']]) {
    assert.equal((await s.call(ADMIN, method, address, body)).status, 401, `${method} ${address}`);
  }

  const made = await newWriteToken('harbour-lane', 'go-live 0123456789abcdef', at);
  assert.match(made.token, /^ls_w_[A-Za-z0-9_-]{43}$/);
  const hash = createHash('sha256').update(made.token).digest('hex');
  assert.equal(made.id, hash.slice(0, 12));
  // Only the hash goes to the database: the token is in no statement and no value.
  assert.equal(made.params[0], hash);
  assert.equal(`${made.sql}\n${made.params.join('\n')}`.includes(made.token), false);
  assert.deepEqual(await runOn(s, made), [{ id: made.id }]);
  assert.deepEqual(s.db.peek('SELECT hash, site_id, scope, label, created_at, revoked_at FROM tokens'), [{ hash, site_id: 'harbour-lane', scope: 'write', label: 'go-live 0123456789abcdef', created_at: at, revoked_at: null }]);

  // The store's own code takes it as the site's write token, and as nothing more.
  assert.equal((await s.call(made.token, 'POST', '/v1/leads', lead())).status, 201);
  assert.deepEqual(s.db.peek('SELECT site_id FROM leads'), [{ site_id: 'harbour-lane' }]);
  assert.equal((await s.call(made.token, 'GET', '/v1/leads')).status, 403);
  assert.equal((await s.call(made.token, 'GET', '/v1/admin/sites')).status, 403);

  // Listed as the admin interface lists a token: by its id, never its whole hash.
  assert.deepEqual(await runOn(s, listTokens('harbour-lane')), [{ id: made.id, scope: 'write', label: 'go-live 0123456789abcdef', created_at: at, revoked_at: null }]);
  assert.deepEqual(await runOn(s, listTokens('northfield')), []);

  // A site the store does not have gets no token, and nothing is written.
  const none = await newWriteToken('no-such-site', 'go-live x', at);
  assert.deepEqual(await runOn(s, none), []);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM tokens')[0].n, 1);

  // Withdrawn: under another site nothing; under its own, once.
  s.forward(60);
  assert.deepEqual(await runOn(s, withdrawToken('northfield', made.id, seconds(s))), []);
  assert.deepEqual(await runOn(s, withdrawToken('harbour-lane', made.id, seconds(s))), [{ id: made.id }]);
  assert.deepEqual(await runOn(s, withdrawToken('harbour-lane', made.id, seconds(s) + 5)), []);
  assert.equal(s.db.peek('SELECT revoked_at FROM tokens')[0].revoked_at, at + 60);
  assert.equal((await s.call(made.token, 'POST', '/v1/leads', lead())).status, 401);
  assert.throws(() => withdrawToken('harbour-lane', '../tokens', seconds(s)), /twelve hexadecimal characters/);
});

test('the statements answer as the admin interface does: the same list, the same label, one withdrawal between them', async () => {
  const s = await makeStore();
  await s.addSite('harbour-lane', joinery);
  const messy = `go-live <b>"made-up"</b> ‮ ${'a'.repeat(80)}`;
  const viaAdmin = (await s.admin('POST', '/sites/harbour-lane/tokens', { scope: 'write', label: messy })).data;
  const direct = await newWriteToken('harbour-lane', messy, seconds(s));
  await runOn(s, direct);
  const byId = (a, b) => (a.id < b.id ? -1 : 1);
  const listed = (await s.admin('GET', '/sites/harbour-lane/tokens')).data.tokens.map((t) => ({ id: t.id, scope: t.scope, label: t.label, revoked: t.revoked_at !== null })).sort(byId);
  const mine = (await runOn(s, listTokens('harbour-lane'))).map((t) => ({ id: t.id, scope: t.scope, label: t.label, revoked: t.revoked_at !== null })).sort(byId);
  assert.deepEqual(mine, listed);
  assert.equal(listed.length, 4);
  const labelOf = (id) => listed.find((t) => t.id === id).label;
  assert.equal(labelOf(direct.id), labelOf(viaAdmin.id));
  assert.equal(labelOf(direct.id), cleanLabel(messy));
  // Row for row, every column but the hash.
  assert.deepEqual(tokenRow(s, direct.id), tokenRow(s, viaAdmin.id));
  assert.match(cleanLabel(messy), /^[\w .-]{1,60}$/);
  // One withdrawal between the two ways: whichever comes second finds nothing to do.
  assert.equal((await s.admin('DELETE', `/sites/harbour-lane/tokens/${direct.id}`)).status, 200);
  assert.deepEqual(await runOn(s, withdrawToken('harbour-lane', direct.id, seconds(s))), []);
  assert.deepEqual(await runOn(s, withdrawToken('harbour-lane', viaAdmin.id, seconds(s))), [{ id: viaAdmin.id }]);
  assert.equal((await s.admin('DELETE', `/sites/harbour-lane/tokens/${viaAdmin.id}`)).status, 404);
  // Withdrawn, the two rows are alike too, every column but the hash.
  assert.deepEqual(tokenRow(s, direct.id), tokenRow(s, viaAdmin.id));
});

test('a site\'s offers set by their statement are the offers the admin interface sets, and nothing else of the site moves', async () => {
  const s = await makeStore();
  const offers = {
    'audit-checklist': { title: 'The workshop audit checklist', download_url: 'https://www.harbourlane.example/downloads/audit-checklist-2.pdf' },
    'spring-letter': { title: 'The spring letter' },
  };
  for (const id of ['direct-0', 'admin-0']) assert.deepEqual(await runOn(s, addSite(id, { ...joinery, retention_days: 90 }, seconds(s))), [{ id }]);
  s.forward(60);
  const set = setOffers('direct-0', offers, seconds(s));
  assert.equal(set.ok, true);
  assert.deepEqual((await runOn(s, set)).map((row) => JSON.parse(row.offers)), [offers]);
  assert.equal((await s.admin('PUT', '/sites/admin-0', { offers })).status, 200);
  // Row for row, every column: the same offers, the same time of change, the rest as it was.
  assert.deepEqual(siteRow(s, 'direct-0'), siteRow(s, 'admin-0'));
  assert.equal(siteRow(s, 'direct-0').retention_days, 90);
  assert.deepEqual(JSON.parse(siteRow(s, 'direct-0').notify_to), joinery.notify_to);
  // An empty list is a list: the site then has no offers at all.
  assert.deepEqual((await runOn(s, setOffers('direct-0', {}, seconds(s)))).map((row) => JSON.parse(row.offers)), [{}]);
  // A site that is not there answers no row, and none is made.
  assert.deepEqual(await runOn(s, setOffers('not-there', offers, seconds(s))), []);
  assert.deepEqual(s.db.peek("SELECT id FROM sites WHERE id = 'not-there'"), []);
});

test('offers the store would refuse are refused by its own rule, in its own words, before any statement', async () => {
  const s = await makeStore();
  assert.deepEqual(await runOn(s, addSite('some-site', joinery, seconds(s))), [{ id: 'some-site' }]);
  const before = siteRow(s, 'some-site');
  for (const bad of [
    { ['k'.repeat(61)]: { title: 'Too long a key' } },
    { 'a-key': { title: 'T'.repeat(151) } },
    { 'a-key': { title: 'A file', download_url: 'http://www.harbourlane.example/file.pdf' } },
    Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`offer-${i}`, { title: `Offer ${i}` }])),
    'not a list of offers',
  ]) {
    const refused = setOffers('some-site', bad, seconds(s));
    assert.equal(refused.ok, false);
    assert.equal(refused.sql, undefined);
    const put = await s.admin('PUT', '/sites/some-site', { offers: bad });
    assert.equal(put.status, 422);
    assert.deepEqual(refused.errors, { offers: put.data.fields.offers });
  }
  assert.throws(() => setOffers('Not A Site', {}, seconds(s)), /is not a site id the lead store takes/);
  assert.throws(() => setOffers('some-site', {}, 1.5), /whole seconds since 1970/);
  assert.deepEqual(siteRow(s, 'some-site'), before);
});

test('a download that waits for an offer, or a file, that the statement takes away is given up, not sent', async () => {
  for (const offers of [
    { 'survey-call': { title: 'A survey call' } },
    { 'audit-checklist': { title: 'The workshop audit checklist' }, 'survey-call': { title: 'A survey call' } },
  ]) {
    const s = await makeStore({ mailer: null });
    const a = await s.addSite('harbour-lane', joinery);
    await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['audit-checklist'] }));
    // With no mailer, the download waits; then the site's list loses the offer, or its file.
    assert.equal((await runOn(s, setOffers('harbour-lane', offers, seconds(s)))).length, 1);
    const mailer = memoryMailer();
    const withMail = createLeadStore({ mailer, crm: [s.crm], clock: () => s.time.ms, log: (l) => s.logs.push(l) });
    s.forward(3600);
    await withMail.scheduled({}, s.env);
    const rows = Object.fromEntries(s.db.peek('SELECT kind, status, last_error FROM deliveries').map((d) => [d.kind, [d.status, d.last_error]]));
    assert.deepEqual(rows.download, ['failed', 'the offer has no download any more']);
    assert.deepEqual(mailer.sent.map((m) => m.to), ['enquiries@harbourlane.example']);
  }
});
