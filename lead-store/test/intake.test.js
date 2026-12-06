// Taking a lead in, and the boundary between sites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makeStore, joinery, dental, lead, ADMIN } from './helpers.js';
import { SiteLeads } from '../src/site-leads.js';
import { checkLead } from '../src/validate.js';

test('a lead is kept under the site its token belongs to, with page and campaign tags', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const sent = lead({ offers: ['survey-call'] });
  const res = await s.call(a.write, 'POST', '/v1/leads', sent);
  assert.equal(res.status, 201);
  assert.deepEqual(res.data, { ok: true, id: sent.id });
  const kept = s.db.peek('SELECT * FROM leads');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].site_id, 'harbour-lane');
  assert.equal(kept[0].email, 'mira.okafor@visitor.example');
  assert.equal(kept[0].page, '/services/staircases/');
  assert.deepEqual(JSON.parse(kept[0].campaign), { utm_source: 'newsletter', utm_campaign: 'spring' });
  assert.deepEqual(JSON.parse(kept[0].offers), ['survey-call']);
  // The time is the store's own, not what the sender claims.
  assert.equal(kept[0].received_at, Math.floor(s.time.ms / 1000));
  assert.equal(kept[0].expires_at - kept[0].received_at, 365 * 86400);
});

test('one site can never read, export or delete another site\'s leads', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  const mine = lead();
  await s.call(a.write, 'POST', '/v1/leads', mine);
  const theirs = lead({ name: 'Tomas Lindqvist', email: 'tomas@visitor.example', site: 'www.northfield.example' });
  await s.call(b.write, 'POST', '/v1/leads', theirs);

  // Each manage token sees its own site and nothing of the other.
  const listA = await s.call(a.manage, 'GET', '/v1/leads');
  const listB = await s.call(b.manage, 'GET', '/v1/leads');
  assert.deepEqual(listA.data.leads.map((l) => l.id), [mine.id]);
  assert.deepEqual(listB.data.leads.map((l) => l.id), [theirs.id]);
  for (const format of ['csv', 'json']) {
    const out = await s.call(b.manage, 'GET', `/v1/leads/export?format=${format}`);
    assert.ok(out.text.includes('tomas@visitor.example') && !out.text.includes('mira.okafor'), format);
  }
  // By id, the other site's lead does not exist: same answer as for an id nobody has.
  const byId = await s.call(b.manage, 'GET', `/v1/leads/${mine.id}`);
  const nobody = await s.call(b.manage, 'GET', `/v1/leads/${randomUUID()}`);
  assert.equal(byId.status, 404);
  assert.deepEqual(byId.data, nobody.data);
  assert.equal((await s.call(b.manage, 'DELETE', `/v1/leads/${mine.id}`)).status, 404);
  assert.deepEqual((await s.call(b.manage, 'POST', '/v1/leads/erase', { email: 'mira.okafor@visitor.example' })).data, { ok: true, deleted: 0 });
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads WHERE site_id = ?', 'harbour-lane')[0].n, 1, 'still there');

  // A site cannot name another site: not in the address, not in a header, not in the body.
  for (const address of ['/v1/leads?site=harbour-lane', '/v1/leads?site_id=harbour-lane', '/v1/admin/sites/harbour-lane/leads', '/v1/admin/sites/harbour-lane/leads/export']) {
    const res = await s.call(b.manage, 'GET', address);
    assert.ok(!res.text.includes('mira.okafor'), address);
  }
  assert.equal((await s.call(b.manage, 'GET', '/v1/admin/sites/harbour-lane/leads')).status, 403);
  const smuggled = lead({ site_id: 'harbour-lane', site: 'www.harbourlane.example', siteId: 'harbour-lane' });
  assert.equal((await s.call(b.write, 'POST', '/v1/leads', smuggled)).status, 201);
  assert.equal(s.db.peek('SELECT site_id FROM leads WHERE id = ?', smuggled.id)[0].site_id, 'northfield', 'the token decides, whatever the body says');
});

test('the same lead id under two sites is two leads, and each site sees its own', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  const id = randomUUID();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ id, name: 'For Harbour Lane' }))).status, 201);
  assert.equal((await s.call(b.write, 'POST', '/v1/leads', lead({ id, name: 'For Northfield' }))).status, 201);
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${id}`)).data.lead.name, 'For Harbour Lane');
  assert.equal((await s.call(b.manage, 'GET', `/v1/leads/${id}`)).data.lead.name, 'For Northfield');
  await s.call(a.manage, 'DELETE', `/v1/leads/${id}`);
  assert.equal((await s.call(b.manage, 'GET', `/v1/leads/${id}`)).status, 200, 'deleting one leaves the other');
});

test('the code that reads leads cannot be made without one site', async () => {
  const s = await makeStore();
  for (const bad of [undefined, null, '', '%', 'a b', "x' OR '1'='1", 'A'.repeat(64), ['harbour-lane'], { id: 'x' }]) {
    assert.throws(() => new SiteLeads(s.db, bad), /one site/);
  }
  const leads = new SiteLeads(s.db, 'harbour-lane');
  assert.throws(() => { leads.site = 'northfield'; }, TypeError, 'and it cannot be pointed at another site later');
});

test('a write token adds and reads nothing; a manage token reads and adds nothing', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  for (const [method, address] of [['GET', '/v1/leads'], ['GET', '/v1/leads/export'], ['GET', '/v1/site'], ['POST', '/v1/leads/erase'], ['DELETE', `/v1/leads/${randomUUID()}`], ['GET', '/v1/admin/sites'], ['PUT', '/v1/admin/sites/harbour-lane']]) {
    const res = await s.call(a.write, method, address, method === 'GET' || method === 'DELETE' ? undefined : {});
    assert.equal(res.status, 403, `${method} ${address}`);
    assert.ok(!res.text.includes('mira'));
  }
  assert.equal((await s.call(a.manage, 'POST', '/v1/leads', lead())).status, 403);
  assert.equal((await s.call(a.manage, 'GET', '/v1/admin/sites')).status, 403);
  // The admin token has no site of its own: it must say which, in the address.
  assert.equal((await s.call(ADMIN, 'GET', '/v1/leads')).status, 403);
  assert.equal((await s.call(ADMIN, 'POST', '/v1/leads', lead())).status, 403);
  assert.equal((await s.admin('GET', '/sites/harbour-lane/leads')).data.leads.length, 1);
});

test('no token, a wrong token and a withdrawn token get nothing', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  for (const token of ['', 'short', 'ls_w_' + 'A'.repeat(43), a.write.slice(0, -1), `${a.write}x`, a.write.toUpperCase()]) {
    const res = await s.call(token, 'POST', '/v1/leads', lead());
    assert.equal(res.status, 401, token);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }
  const basic = await s.store.fetch(new Request('https://lead-store/v1/leads', { method: 'POST', headers: { authorization: `Basic ${a.write}` }, body: '{}' }), s.env);
  assert.equal(basic.status, 401);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);

  // Withdrawing a token: it stops at once, and a new one takes over.
  const tokens = (await s.admin('GET', '/sites/harbour-lane/tokens')).data.tokens;
  const writeId = tokens.find((t) => t.scope === 'write').id;
  assert.equal((await s.admin('DELETE', `/sites/harbour-lane/tokens/${writeId}`)).status, 200);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 401);
  const fresh = (await s.admin('POST', '/sites/harbour-lane/tokens', { scope: 'write' })).data.token;
  assert.equal((await s.call(fresh, 'POST', '/v1/leads', lead())).status, 201);
  assert.equal((await s.admin('DELETE', `/sites/harbour-lane/tokens/${writeId}`)).status, 404, 'already withdrawn');
});

test('no token is kept anywhere, only its hash; a token is shown once', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  assert.match(a.write, /^ls_w_[A-Za-z0-9_-]{43}$/);
  assert.match(a.manage, /^ls_m_[A-Za-z0-9_-]{43}$/);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  const everything = JSON.stringify(['sites', 'tokens', 'leads', 'deliveries', 'sends'].map((t) => s.db.peek(`SELECT * FROM ${t}`)));
  for (const secret of [a.write, a.manage, ADMIN]) assert.ok(!everything.includes(secret));
  const listed = await s.admin('GET', '/sites/harbour-lane/tokens');
  assert.ok(!listed.text.includes(a.write) && !listed.text.includes(a.manage));
  assert.deepEqual(listed.data.tokens.map((t) => t.scope).sort(), ['manage', 'write']);
  assert.ok(listed.data.tokens.every((t) => /^[0-9a-f]{12}$/.test(t.id)));
  assert.equal((await s.admin('POST', '/sites/harbour-lane/tokens', { scope: 'admin' })).status, 422);
});

test('without an admin secret there is no admin, and a short or malformed one counts as none', async () => {
  for (const ADMIN_TOKEN_SHA256 of [undefined, '', 'abc', 'z'.repeat(64)]) {
    const s = await makeStore({ env: { ADMIN_TOKEN_SHA256 } });
    assert.equal((await s.admin('GET', '/sites')).status, 401);
    assert.equal((await s.admin('PUT', '/sites/harbour-lane', joinery)).status, 401);
  }
});

test('a visitor\'s entry is hostile text: it is checked again by the store, and kept as text', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const post = (over) => s.call(a.write, 'POST', '/v1/leads', lead(over));
  // Refused, each with the field named. A leaked write token cannot push past the form's own checks.
  const bad = {
    id: 'not-a-uuid',
    name: 'Buy now https://spam.example',
    email: 'not-an-address',
    message: 'x'.repeat(5001),
    offers: ['<script>alert(1)</script>'],
  };
  for (const [field, value] of Object.entries(bad)) {
    const res = await post({ [field]: value });
    assert.equal(res.status, 422, field);
    assert.ok(res.data.fields[field], field);
  }
  assert.ok((await post({ name: 'Ann\nBcc: x@y.example' })).data.fields.name);
  assert.ok((await post({ email: 'a@b.example\r\nBcc: x@y.example' })).data.fields.email);
  assert.ok((await post({ email: '<a@b.example>' })).data.fields.email);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);

  // Kept, but only as the text it is: SQL, markup and control characters do nothing.
  const sql = "Robert'); DROP TABLE leads;--";
  const markup = '<img src=x onerror=alert(1)> {{7*7}} ${7*7}';
  const res = await post({ name: sql, message: `${markup}\u0000\u0007\u001b[31m\r\nsecond line`, page: 'https://evil.example/', campaign: { utm_source: 'a\nb', evil: 'x', utm_term: 'y'.repeat(300) } });
  assert.equal(res.status, 201);
  const got = (await s.call(a.manage, 'GET', `/v1/leads/${res.data.id}`)).data.lead;
  assert.equal(got.name, sql);
  assert.equal(got.message, `${markup}[31m\nsecond line`);
  assert.equal(got.page, '/', 'an address that is not a path on the site is dropped');
  assert.deepEqual(Object.keys(got.campaign).sort(), ['utm_source', 'utm_term']);
  assert.equal(got.campaign.utm_source, 'a b');
  assert.equal(got.campaign.utm_term.length, 100);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 1, 'the table is still there');
  // Fields nobody asked for are not kept.
  assert.deepEqual(Object.keys(checkLead({ ...lead(), extra: 'x', is_admin: true }).lead).sort(), ['campaign', 'email', 'host', 'id', 'landing', 'message', 'name', 'offers', 'page', 'referrer', 'sender', 'source_basis', 'visitor']);
});

test('too much, not JSON, not an object: refused before anything is read into the database', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ message: 'x'.repeat(40000) }))).status, 413);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', '{not json')).status, 400);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', [lead()])).status, 422);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', 'null')).status, 422);
  // A body with no stated length, sent in pieces, is cut off at the limit.
  let sent = 0;
  const stream = new ReadableStream({ pull(c) { sent += 1; if (sent > 500) c.close(); else c.enqueue(new TextEncoder().encode('x'.repeat(1024))); } });
  const res = await s.store.fetch(new Request('https://lead-store/v1/leads', { method: 'POST', headers: { authorization: `Bearer ${a.write}` }, body: stream, duplex: 'half' }), s.env);
  assert.equal(res.status, 413);
  assert.ok(sent < 80, `reading stopped early (${sent} KB of 500)`);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);
});

test('the store answers servers only: nothing without a token, no cross-origin header, its own headers on every answer', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const answers = [
    await s.call('', 'GET', '/'),
    await s.call('', 'GET', '/v1/leads'),
    await s.call('', 'OPTIONS', '/v1/leads'),
    await s.call(a.manage, 'GET', '/v1/leads'),
    await s.call(a.manage, 'GET', '/v1/leads/export'),
    await s.call(a.manage, 'GET', '/v1/nothing-here'),
    await s.call(a.write, 'POST', '/v1/leads', lead()),
  ];
  assert.deepEqual(answers.map((r) => r.status), [404, 401, 401, 200, 200, 404, 201]);
  for (const res of answers) {
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('a fault inside the store is answered plainly and logged without anybody\'s details', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  await s.db.exec('DROP TABLE sends');
  const res = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(res.status, 500);
  assert.deepEqual(res.data, { ok: false, error: 'failed', message: 'The store could not do that just now.' });
  assert.equal(s.logs.length, 1);
  assert.ok(!/mira|visitor\.example|staircase/i.test(s.logs[0]), s.logs[0]);
  assert.equal((await s.store.fetch(new Request('https://lead-store/v1/leads'), {})).status, 503, 'and with no database bound it says so');
});
