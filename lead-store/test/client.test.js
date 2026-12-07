// What the client can do with their own leads, and how long a lead is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';

// A small reader for the export, strict enough to notice a broken quote.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 1; } else cell += c;
  }
  assert.equal(quoted, false, 'every quote is closed');
  assert.equal(cell, '', 'the file ends with a line end');
  return rows;
}

test('the client lists their leads newest first, page by page', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, limits: { per_sender_10_minutes: 100, per_sender_day: 100 } });
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    const one = lead();
    ids.push(one.id);
    await s.call(a.write, 'POST', '/v1/leads', one);
    if (i % 2) s.forward(60); // some share a second, to try the order within one
  }
  const seen = [];
  let before = '';
  for (let page = 0; page < 5; page += 1) {
    const res = await s.call(a.manage, 'GET', `/v1/leads?limit=3${before ? `&before=${before}` : ''}`);
    assert.equal(res.status, 200);
    seen.push(...res.data.leads.map((l) => l.id));
    if (!res.data.next) break;
    before = res.data.next;
  }
  assert.equal(seen.length, 7);
  assert.deepEqual([...seen].sort(), [...ids].sort(), 'each lead once, none twice');
  const times = [];
  for (const id of seen) times.push((await s.call(a.manage, 'GET', `/v1/leads/${id}`)).data.lead.received_at);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
  assert.equal((await s.call(a.manage, 'GET', '/v1/site')).data.site.leads, 7);
  // A cursor that is not one starts from the top; it is never read as anything else.
  assert.equal((await s.call(a.manage, 'GET', "/v1/leads?before=1'%20OR%201=1--")).data.leads.length, 7);
});

test('the export holds every lead of the site, as CSV or JSON, and survives awkward text', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const awkward = lead({ name: 'Ilse "the fixer", van Dam', message: 'Line one\nline two, with a comma; and "quotes"', offers: ['survey-call', 'audit-checklist'], campaign: { utm_source: 'partner', utm_medium: 'email', utm_campaign: 'q1', utm_term: 'stairs', utm_content: 'footer' } });
  await s.call(a.write, 'POST', '/v1/leads', awkward);
  await s.call(a.write, 'POST', '/v1/leads', lead({ name: 'Mira Okafor' }));

  const csv = await s.call(a.manage, 'GET', '/v1/leads/export');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="leads-harbour-lane-2026-03-02.csv"');
  const rows = parseCsv(csv.text);
  assert.deepEqual(rows[0], ['id', 'received_at', 'expires_at', 'name', 'email', 'message', 'offers', 'page', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'host', 'returning_visitor', 'announced_at', 'offers_unlisted', 'landing', 'referrer', 'source_basis', 'source']);
  assert.equal(rows.length, 3);
  const row = Object.fromEntries(rows[0].map((k, i) => [k, rows.find((r) => r[0] === awkward.id)[i]]));
  assert.equal(row.name, 'Ilse "the fixer", van Dam');
  assert.equal(row.message, 'Line one\nline two, with a comma; and "quotes"');
  assert.equal(row.offers, 'survey-call audit-checklist');
  assert.equal(row.utm_content, 'footer');
  assert.equal(row.returning_visitor, 'no');
  assert.equal(row.announced_at, '2026-03-02T09:00:00.000Z', 'its notice went out, so the export says when');

  const asJson = await s.call(a.manage, 'GET', '/v1/leads/export?format=json');
  assert.match(asJson.headers.get('content-type'), /^application\/json/);
  assert.equal(asJson.data.length, 2);
  assert.deepEqual(asJson.data.find((l) => l.id === awkward.id).offers, ['survey-call', 'audit-checklist']);
  assert.equal((await s.call(a.manage, 'GET', '/v1/leads/export?format=xml')).status, 400);
  // An export of nothing is still a file with its heading.
  const b = await s.addSite('northfield', dental);
  assert.equal(parseCsv((await s.call(b.manage, 'GET', '/v1/leads/export')).text).length, 1);
  assert.deepEqual((await s.call(b.manage, 'GET', '/v1/leads/export?format=json')).data, []);
});

test('a name typed as a spreadsheet formula is exported as text, not as a formula', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const names = ['=HYPERLINK("evil.example","Click")', '+1+1', '-2+3', '@SUM(A1:A9)'];
  for (const name of names) assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ name, sender: `sender-for-${names.indexOf(name)}-aaaa` }))).status, 201, name);
  await s.call(a.write, 'POST', '/v1/leads', lead({ name: 'Plain Name', message: '=cmd|\' /C calc\'!A0', sender: 'sender-for-message-aaaa' }));
  const rows = parseCsv((await s.call(a.manage, 'GET', '/v1/leads/export')).text).slice(1);
  for (const r of rows) for (const cell of r) assert.ok(!/^[=+\-@\t\r]/.test(cell), `a cell starts a formula: ${cell.slice(0, 30)}`);
  const exported = rows.map((r) => r[3]);
  for (const name of names) assert.ok(exported.includes(`'${name}`), name);
  // The JSON export, which no spreadsheet runs, keeps the text exactly as typed.
  const asJson = (await s.call(a.manage, 'GET', '/v1/leads/export?format=json')).data;
  assert.ok(names.every((n) => asJson.some((l) => l.name === n)));
});

test('an export of more leads than one page reads holds each of them once', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [], limits: { per_sender_10_minutes: 5000, per_sender_day: 5000, per_site_hour: 5000 } });
  const total = 1203;
  for (let i = 0; i < total; i += 1) {
    const res = await s.call(a.write, 'POST', '/v1/leads', lead());
    assert.equal(res.status, 201);
    if (i % 400 === 399) s.forward(1);
  }
  const rows = parseCsv((await s.call(a.manage, 'GET', '/v1/leads/export')).text).slice(1);
  assert.equal(rows.length, total);
  assert.equal(new Set(rows.map((r) => r[0])).size, total);
  assert.equal((await s.call(a.manage, 'GET', '/v1/leads/export?format=json')).data.length, total);
});

test('the client deletes one lead, or everything held of one person', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  const first = lead();
  const second = lead({ message: 'A second enquiry from the same person' });
  const other = lead({ name: 'Tomas Lindqvist', email: 'tomas@visitor.example' });
  for (const l of [first, second, other]) await s.call(a.write, 'POST', '/v1/leads', l);
  await s.call(b.write, 'POST', '/v1/leads', lead({ message: 'The same person wrote to the dentist too' }));

  const gone = await s.call(a.manage, 'DELETE', `/v1/leads/${first.id}`);
  assert.deepEqual(gone.data, { ok: true, deleted: 1 });
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${first.id}`)).status, 404);
  assert.equal((await s.call(a.manage, 'DELETE', `/v1/leads/${first.id}`)).status, 404, 'twice is not found, not an error');
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries WHERE lead_id = ?', first.id)[0].n, 0, 'what was to be sent for it goes too');

  // "Delete what you hold of me": by address, in any spelling of its letters.
  const erased = await s.call(a.manage, 'POST', '/v1/leads/erase', { email: ' Mira.Okafor@Visitor.example ' });
  assert.deepEqual(erased.data, { ok: true, deleted: 1 });
  const left = (await s.call(a.manage, 'GET', '/v1/leads')).data.leads;
  assert.deepEqual(left.map((l) => l.id), [other.id]);
  assert.ok(!JSON.stringify(s.db.peek('SELECT * FROM leads WHERE site_id = ?', 'harbour-lane')).includes('mira.okafor'));
  assert.equal((await s.call(b.manage, 'GET', '/v1/leads')).data.leads.length, 1, 'the other site\'s lead from the same person is that site\'s to delete');
  assert.equal((await s.call(a.manage, 'POST', '/v1/leads/erase', { email: 'not an address' })).status, 422);
  assert.equal((await s.call(a.manage, 'POST', '/v1/leads/erase', {})).status, 422);
});

test('old leads expire: after the site\'s keeping time they are deleted, with everything about them', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, retention_days: 30 });
  const b = await s.addSite('northfield', dental); // the default: 365 days
  const old = lead();
  await s.call(a.write, 'POST', '/v1/leads', old);
  await s.call(b.write, 'POST', '/v1/leads', lead());
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${old.id}`)).data.lead.expires_at, '2026-04-01T09:00:00.000Z');
  s.forward(29 * 86400);
  const recent = lead({ message: 'A month later' });
  await s.call(a.write, 'POST', '/v1/leads', recent);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 3, 'a day early, nothing goes');

  s.forward(86400 + 1);
  await s.tick();
  assert.deepEqual((await s.call(a.manage, 'GET', '/v1/leads')).data.leads.map((l) => l.id), [recent.id]);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries WHERE lead_id = ?', old.id)[0].n, 0);
  assert.equal((await s.call(b.manage, 'GET', '/v1/leads')).data.leads.length, 1, 'the other site keeps its own for its own time');
  // The counts of who sent how often hold no lead and go after two days.
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 1);
  s.forward(336 * 86400);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 0);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries')[0].n, 0);
});

test('a shorter keeping time reaches the leads already kept; it is between a day and three years', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  s.forward(10 * 86400);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { retention_days: 7 })).status, 200);
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${one.id}`)).data.lead.expires_at, '2026-03-09T09:00:00.000Z');
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0, 'already past the new time, so it goes at the next pass');
  for (const retention_days of [0, -1, 1096, 1.5, '30', null]) {
    assert.equal((await s.admin('PUT', '/sites/harbour-lane', { retention_days })).status, 422, String(retention_days));
  }
  assert.equal((await s.admin('GET', '/sites/harbour-lane')).data.site.retention_days, 7);
});

test('a client that leaves: the site is deleted with its leads and its tokens, and only on a clear word', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  await s.call(b.write, 'POST', '/v1/leads', lead());
  assert.equal((await s.admin('DELETE', '/sites/harbour-lane')).status, 400);
  assert.equal((await s.admin('DELETE', '/sites/harbour-lane?confirm=northfield')).status, 400);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 2);
  const gone = await s.admin('DELETE', '/sites/harbour-lane?confirm=harbour-lane');
  assert.deepEqual(gone.data, { ok: true, deleted: { leads: 1, site: 1 } });
  for (const table of ['leads', 'deliveries', 'sends', 'tokens']) assert.equal(s.db.peek(`SELECT count(*) AS n FROM ${table} WHERE site_id = ?`, 'harbour-lane')[0].n, 0, table);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 401, 'its tokens are dead');
  assert.equal((await s.call(a.manage, 'GET', '/v1/leads')).status, 401);
  assert.equal((await s.call(b.manage, 'GET', '/v1/leads')).data.leads.length, 1);
});

test('a returning visitor is marked on their second lead, within one site only', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  const visitor = 'Vk9zZXhhbXBsZXZpc2l0b3I';
  const first = lead({ visitor });
  await s.call(a.write, 'POST', '/v1/leads', first);
  s.forward(3600);
  const second = lead({ visitor, message: 'Back with one more question' });
  await s.call(a.write, 'POST', '/v1/leads', second);
  await s.call(b.write, 'POST', '/v1/leads', lead({ visitor }));
  const get = async (site, id) => (await s.call(site.manage, 'GET', `/v1/leads/${id}`)).data.lead;
  assert.equal((await get(a, first.id)).returning_visitor, false);
  assert.equal((await get(a, second.id)).returning_visitor, true);
  assert.equal((await s.call(b.manage, 'GET', '/v1/leads')).data.leads[0].returning_visitor, false, 'the same number on another site means nothing there');
  assert.ok(!('visitor' in (await get(a, second.id))), 'the number itself is not handed out');
  assert.match(s.mailer.sent.at(-2).text, /Returning: this browser has sent a form on the site before/);
});

test('a site\'s settings are checked: a plain https origin, real addresses, https downloads, no secret in the CRM settings', async () => {
  const s = await makeStore();
  const bad = {
    name: ['', 'x'.repeat(101), 'Evil <evil@x.example>'],
    origin: ['http://www.harbourlane.example', 'https://www.harbourlane.example/path', 'https://user:pw@www.harbourlane.example', 'javascript:alert(1)', 'not a url'],
    notify_to: ['one@harbourlane.example', ['not-an-address'], ['a@b.example\nBcc: c@d.example'], Array(6).fill('a@harbourlane.example')],
    offers: [{ 'Bad Key': { title: 'x' } }, { ok: { title: '' } }, { ok: { title: 'x', download_url: 'http://plain.example/a.pdf' } }, { ok: { title: 'x', download_url: 'javascript:alert(1)' } }, []],
    crm: [{ adapter: 'x', settings: { api_key: 'abc' } }, { adapter: 'x', settings: { nested: { Password: 'abc' } } }, { adapter: 'Not A Name' }, 'x'],
  };
  for (const [field, values] of Object.entries(bad)) {
    for (const value of values) {
      const res = await s.admin('PUT', '/sites/harbour-lane', { ...joinery, [field]: value });
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(value)}`);
      assert.ok(res.data.fields[field], field);
    }
  }
  assert.equal((await s.admin('PUT', '/sites/Not_A_Site', joinery)).status, 404);
  assert.equal((await s.admin('GET', '/sites')).data.sites.length, 0);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', joinery)).status, 201);
  // A change names only what changes; the rest stays.
  const changed = await s.admin('PUT', '/sites/harbour-lane', { notify_to: ['office@harbourlane.example'] });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.site.name, 'Harbour Lane Joinery');
  assert.deepEqual(changed.data.site.notify_to, ['office@harbourlane.example']);
  assert.equal(Object.keys(changed.data.site.offers).length, 2);
});
