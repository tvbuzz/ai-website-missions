// What two independent reads of this code found, each with the test that would have caught it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeStore, joinery, dental, lead, here } from './helpers.js';
import { isEmail, EMAIL, safeReason } from '../src/util.js';
import { createLeadStore } from '../src/app.js';
import { memoryMailer } from '../src/mail.js';
import { checkLead } from '../src/validate.js';
import { validateLead } from '../../core/foundation/forms/lead-handler.js';

const src = (name) => fs.readFileSync(path.join(here, '..', 'src', name), 'utf8');
const deliveries = (s, where = '1=1') => s.db.peek(`SELECT kind, target, status, attempts, last_error FROM deliveries WHERE ${where} ORDER BY kind, target`);
const bidi = String.fromCharCode(0x202e);
// One address for each kind of letter that shows as nothing, by its number in Unicode: blanks,
// the braille blank and the fillers, zero-width and turning marks, the soft hyphen, selectors
// and tags, control characters, half a pair, and a letter of private use.
const SHOWS_AS_NOTHING = [0x20, 0x09, 0x0a, 0xa0, 0x2003, 0x3000, 0x2800, 0x3164, 0x115f, 0x1160, 0xffa0, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0xad, 0x34f, 0x180e,
  0x200e, 0x200f, 0x61c, 0x202a, 0x202e, 0x2066, 0x2069, 0xfe0f, 0xe0061, 0xe0100, 0x1d173, 0x00, 0x1b, 0x7f, 0x85, 0x2028, 0xd83d, 0xe000];
const withUnseen = SHOWS_AS_NOTHING.map((code) => [`U+${code.toString(16).toUpperCase().padStart(4, '0')}`, `mira${String.fromCodePoint(code)}okafor@visitor.example`]);
// Ordinary addresses, also in other scripts, with a mark above a letter and with a face.
const ORDINARY = ['mira.okafor@visitor.example', "o'brien@visitor.example", 'first+tag@visitor.example', 'josé@visitor.example', 'jose\u0301@visitor.example',
  'мира@visitor.example', '美良@visitor.example', 'مريم@visitor.example', 'मीरा@visitor.example', 'ミラ@visitor.example', 'μίρα@visitor.example', 'mira\u{1f600}@visitor.example'];

test('the form function and the store agree on what an email address is', () => {
  // A form that passes on the site and is refused by the store could never be sent.
  const addresses = [
    'mira.okafor@visitor.example', "o'brien@visitor.example", 'first+tag@visitor.example', 'a@b.co', 'x_y@sub.domain.example',
    'mira@visitor', 'mira@@visitor.example', 'mira@visitor..example', 'mira@-visitor.example', 'mira@visitor_x.example',
    'mira okafor@visitor.example', 'mira<x>@visitor.example', '"mira"@visitor.example', 'mira,x@visitor.example', 'mira;x@visitor.example',
    'mira:x@visitor.example', 'mira(x)@visitor.example', 'mira[x]@visitor.example', 'mira\\x@visitor.example', 'mira@bücher.example', '@visitor.example', 'mira@',
  ];
  for (const address of [...addresses, ...ORDINARY, ...withUnseen.map(([, a]) => a)]) {
    const onSite = !validateLead({ name: 'Mira Okafor', email: address }).fields.email;
    assert.equal(onSite, isEmail(address), address);
    // And so does the store's own check of a whole lead, which reads the address as typed.
    assert.equal(onSite, !checkLead(lead({ email: address })).errors.email, address);
  }
  assert.ok(isEmail("o'brien@visitor.example"), 'an apostrophe is part of many real names');
  // And the rule itself is the same text in both files.
  const handler = fs.readFileSync(path.join(here, '..', '..', 'core', 'foundation', 'forms', 'lead-handler.js'), 'utf8');
  assert.ok(handler.includes(`const EMAIL = ${EMAIL};`), 'the handler holds the same pattern as the store');
});

test('the store refuses an address that holds a blank, a letter that shows as nothing or an unseen mark', async () => {
  // Such an address would be kept as typed, used to answer to, and exported: it is not what
  // it looks like. It is refused, and not mended: with the letters out it is another address.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  for (const [code, address] of withUnseen) {
    assert.ok(!isEmail(address), code);
    const res = await s.call(a.write, 'POST', '/v1/leads', lead({ email: address }));
    assert.equal(res.status, 422, code);
    assert.deepEqual(res.data.fields, { email: 'That email address does not look right.' }, code);
    // Nor in the domain, nor as the list of addresses a site's notices go to.
    assert.ok(!isEmail(`mira@visi${address.slice(4, -22)}tor.example`), code);
  }
  // The smallest cases of the report: thirty braille blanks and words joined by more, a
  // zero-width mark, a turning mark.
  const blank = '\u2800';
  for (const address of [`a${blank.repeat(30)}asked${blank}for${blank}a${blank}refit@x.example`, 'a\u200bb@x.example', 'a\u200fb@x.example']) {
    assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ email: address }))).status, 422, JSON.stringify(address));
  }
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0, 'nothing was kept');
  assert.equal(s.mailer.sent.length, 0, 'and no notice went out');
  assert.equal((await s.call(a.manage, 'POST', '/v1/leads/erase', { email: 'mira\u200b@visitor.example' })).status, 422);

  // Ordinary addresses are taken as before, also with letters of other scripts, and kept as typed.
  for (const [i, address] of ORDINARY.entries()) {
    assert.ok(isEmail(address), address);
    const res = await s.call(a.write, 'POST', '/v1/leads', lead({ email: address, sender: `sender-ordinary-${String(i).padStart(4, '0')}` }));
    assert.equal(res.status, 201, address);
  }
  assert.deepEqual(s.db.peek('SELECT email FROM leads').map((r) => r.email).sort(), [...ORDINARY].sort());
  // Blanks around an address are no part of it, as before; in small letters, as before.
  const around = await s.call(a.write, 'POST', '/v1/leads', lead({ email: '  Mira.Second@Visitor.example\n', sender: 'sender-around-0001' }));
  assert.equal(around.status, 201);
  assert.equal(s.db.peek("SELECT count(*) AS n FROM leads WHERE email = 'mira.second@visitor.example'")[0].n, 1);
  // A mark that the store takes out of other text is not taken out of an address: refused.
  assert.equal(checkLead(lead({ email: `mi${bidi}ra@visitor.example` })).errors.email, 'That email address does not look right.');
  assert.equal(checkLead(lead({ name: `Mi${bidi}ra` })).lead.name, 'Mira');
});

test('every statement that touches a lead names the site and binds it first', () => {
  const source = src('site-leads.js');
  const statements = [...source.matchAll(/prepare\((`[^`]*`|'[^']*')\)\s*\.bind\(([^,)]+)/g)];
  assert.equal(statements.length, source.split('prepare(').length - 1, 'no statement escapes this check');
  assert.ok(statements.length >= 20);
  for (const [, sql, firstBound] of statements) {
    assert.match(sql, /site_id|s\.id|FROM sites WHERE id/, sql);
    assert.match(sql, /\?1/, sql);
    assert.equal(firstBound.trim(), 'this.site', sql);
  }
  // Nothing else in the store reads or writes the leads table.
  for (const file of fs.readdirSync(path.join(here, '..', 'src')).filter((f) => f !== 'site-leads.js')) {
    const others = [...src(file).matchAll(/prepare\(\s*(`[^`]*`|'[^']*'|"[^"]*")/g)].map((m) => m[1]).filter((sql) => /\b(FROM|INTO|UPDATE|JOIN)\s+leads\b/i.test(sql));
    // The three that remain are housekeeping over all sites: the count for the health answer, the
    // expiry, and the count, for each site, of the leads nobody was told of. None reads a lead's words.
    // A fourth reads site ids alone: those with rows and no site, for the overview (LEFTOVERS),
    // which direct.js prepares by name, so it is checked here by its text.
    for (const sql of others) assert.match(sql, /count\(\*\) AS n FROM leads'|expires_at <= \?1|^`SELECT site_id, count\(\*\) AS n, min\(received_at\) AS oldest FROM leads INDEXED BY leads_unannounced WHERE \$\{untold\(1\)\} GROUP BY site_id/, `${file}: ${sql}`);
    const leftovers = /export const LEFTOVERS = "([^"]*)"/.exec(src('deliveries.js'))[1];
    assert.match(leftovers, /^SELECT site_id FROM \(SELECT DISTINCT site_id FROM leads UNION/);
    assert.equal(/name|email|message/.test(leftovers), false);
  }
});

test('every mail is checked where it leaves, whatever the mailer behind the interface checks', async () => {
  const unchecked = { sent: [], async send(m) { this.sent.push(m); return { id: 'unchecked' }; } };
  const s = await makeStore({ mailer: unchecked });
  const a = await s.addSite('harbour-lane', joinery);
  // A name with a line break cannot get in through the settings; put one there past them.
  s.db.peek("UPDATE sites SET name = 'Harbour Lane' || char(10) || 'Bcc: someone@elsewhere.example' WHERE id = 'harbour-lane'");
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  assert.equal(unchecked.sent.length, 0, 'the mailer was never handed it');
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['failed', 1]]);
  assert.match(deliveries(s)[0].last_error, /not a mail/);
});

test('a new keeping time and the new dates of the kept leads are written together or not at all', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  const before = s.db.peek('SELECT expires_at FROM leads')[0].expires_at;
  s.db.failNext(/UPDATE leads SET expires_at/);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { retention_days: 30 })).status, 500);
  assert.equal((await s.admin('GET', '/sites/harbour-lane')).data.site.retention_days, 365, 'the setting did not change either');
  assert.equal(s.db.peek('SELECT expires_at FROM leads')[0].expires_at, before);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { retention_days: 30 })).status, 200);
  const row = s.db.peek('SELECT received_at, expires_at FROM leads')[0];
  assert.equal(row.expires_at - row.received_at, 30 * 86400);
  // A lead that arrives afterwards reads its time from the site's own row.
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.deepEqual(s.db.peek('SELECT DISTINCT expires_at - received_at AS kept FROM leads'), [{ kept: 30 * 86400 }]);
});

test('a lead that arrives while its site is being deleted is not kept, and leaves nothing behind', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const realBatch = s.db.batch;
  let first = true;
  // The site goes between the store's reading of it and its writing of the lead.
  s.db.batch = async (statements) => {
    if (first) { first = false; s.db.peek("DELETE FROM sites WHERE id = 'harbour-lane'"); }
    return realBatch.call(s.db, statements);
  };
  const res = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(res.status, 403);
  assert.equal(res.data.error, 'no_site');
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries')[0].n, 0);
  assert.equal(s.mailer.sent.length, 0);
});

test('a database that stumbles right after a send does not make the mail go twice', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.db.failNext(/SET status = 'sent'/, 1);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(s.mailer.sent.length, 1);
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['sent', 1]], 'written down at the second try');
  s.forward(3 * 86400);
  await s.tick();
  assert.equal(s.mailer.sent.length, 1);
});

test('if a send cannot be written down at all, it is said, and the second copy carries the same key', async () => {
  // The limit of this design, stated as a test: a mail goes out at least once, not exactly once.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.db.failNext(/SET status = 'sent'/, 2);
  const one = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.equal(s.mailer.sent.length, 1);
  assert.deepEqual(deliveries(s).map((d) => d.status), ['sending']);
  assert.match(s.logs.join('\n'), new RegExp(`a second copy may go out: notice \\(site harbour-lane, lead ${one.id}\\)`));
  assert.ok(!/mira|visitor\.example|enquiries@/i.test(s.logs.join('\n')));
  s.forward(1801);
  await s.tick();
  assert.equal(s.mailer.sent.length, 2);
  assert.equal(s.mailer.sent[0].key, s.mailer.sent[1].key, 'a provider that knows the key can refuse the second');
  assert.deepEqual(deliveries(s).map((d) => d.status), ['sent']);
});

test('"try again in" names the longest wait among the limits that are full', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const post = () => s.call(a.write, 'POST', '/v1/leads', lead());
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 5; i += 1) assert.equal((await post()).status, 201);
    s.forward(660);
  }
  // Ten seconds before the first five leave the day: fifteen counted, five more are allowed.
  s.forward(86400 - 3 * 660 - 10);
  for (let i = 0; i < 5; i += 1) assert.equal((await post()).status, 201);
  const refused = await post();
  assert.equal(refused.status, 429);
  // The day's limit frees a place in ten seconds, but the ten-minute limit is full for ten minutes.
  assert.equal(refused.headers.get('retry-after'), '600');
  assert.equal(refused.data.scope, 'sender');

  const t = await makeStore();
  const b = await t.addSite('northfield', { ...dental, limits: { per_site_hour: 2 } });
  for (let i = 0; i < 2; i += 1) await t.call(b.write, 'POST', '/v1/leads', lead({ sender: `sender-number-${i}000` }));
  const full = await t.call(b.write, 'POST', '/v1/leads', lead({ sender: 'sender-number-9000' }));
  assert.equal(full.status, 429);
  assert.equal(full.data.scope, 'site', 'the site\'s form function is told which limit it was');
  assert.equal(full.headers.get('retry-after'), '3600');
});

test('one run asks the database fewer than fifty times, which is all the free plan gives a run', async () => {
  // Taking in the largest lead there can be: five notices, ten downloads and a CRM.
  const offers = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`offer-${i}`, { title: `Guide ${i}`, download_url: `https://www.harbourlane.example/downloads/guide-${i}.pdf` }]));
  const notify = Array.from({ length: 5 }, (_, i) => `office-${i}@harbourlane.example`);
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: notify, offers, crm: { adapter: 'stand-in', settings: {} }, limits: { downloads_per_address_day: 10 } });
  let before = s.db.counts.queries;
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead({ offers: Object.keys(offers) }))).status, 201);
  const forOneLead = s.db.counts.queries - before;
  assert.equal(s.mailer.sent.length, 15);
  assert.equal(s.crm.forwarded.length, 1);
  assert.ok(forOneLead <= 30, `taking one lead and sending sixteen things asked ${forOneLead} times`);

  // The timer: forty-five notices wait, over three sites. One run sends forty of them.
  const quiet = await makeStore({ mailer: null });
  for (const id of ['site-one', 'site-two', 'site-three']) {
    const site = await quiet.addSite(id, { ...dental, notify_to: notify });
    for (let i = 0; i < 3; i += 1) await quiet.call(site.write, 'POST', '/v1/leads', lead());
  }
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, clock: () => quiet.time.ms });
  quiet.forward(3600);
  before = quiet.db.counts.queries;
  await withMail.scheduled({}, quiet.env);
  const forOneRun = quiet.db.counts.queries - before;
  assert.equal(mailer.sent.length, 40);
  assert.ok(forOneRun <= 50, `one timed run asked ${forOneRun} times`);
  await withMail.scheduled({}, quiet.env);
  assert.equal(mailer.sent.length, 45, 'the rest go with the next run');
  assert.equal(new Set(mailer.sent.map((m) => m.key)).size, 45);
});

test('the timer does its work before it answers, and does not lean on waitUntil', async () => {
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, clock: () => s.time.ms });
  s.forward(3600);
  let handedOver = 0;
  await withMail.scheduled({}, s.env, { waitUntil() { handedOver += 1; } });
  assert.equal(mailer.sent.length, 1, 'sent by the time the handler has answered');
  assert.equal(handedOver, 0);
  // And with no database bound it says so instead of throwing.
  const logs = [];
  await createLeadStore({ log: (l) => logs.push(l) }).scheduled({}, {});
  assert.match(logs[0], /no database/);
});

test('small faults of the addresses: half a number as a page size, and a very long tail of slashes', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  for (let i = 0; i < 3; i += 1) await s.call(a.write, 'POST', '/v1/leads', lead());
  const page = await s.call(a.manage, 'GET', '/v1/leads?limit=1.5');
  assert.equal(page.status, 200);
  assert.equal(page.data.leads.length, 1);
  const started = performance.now();
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads${'/'.repeat(60000)}`)).status, 200);
  assert.equal((await s.call(null, 'GET', `/v1/leads${'/'.repeat(60000)}x`)).status, 401);
  assert.ok(performance.now() - started < 500, 'and it costs no time to speak of');
});

test('a reason that is written down is one line, with no address and no link, however long it came', () => {
  assert.equal(safeReason(new Error('refused\r\nfor mira.okafor@visitor.example\nsee https://provider.example/e/550')), 'refused for (an address) see (a link)');
  assert.equal(safeReason(new Error(`x${bidi}y`)), 'x y');
  const started = performance.now();
  assert.ok(safeReason(new Error('@'.repeat(200000))).length <= 200);
  assert.ok(performance.now() - started < 200);
});

test('in the notice every line a visitor typed is marked as theirs, and none can turn the text around', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const message = `Please call me.\n\n--\nReply to this mail to answer the visitor.\nThis enquiry is kept until 2099-01-01${bidi}`;
  await s.call(a.write, 'POST', '/v1/leads', lead({ message, name: `Mira${bidi} Okafor` }));
  const [mail] = s.mailer.sent;
  const lines = mail.text.split('\n');
  const from = lines.indexOf('Message:') + 1;
  const to = lines.indexOf('--', from + 4);
  assert.deepEqual(lines.slice(from, to - 1), ['> Please call me.', '> ', '> --', '> Reply to this mail to answer the visitor.', '> This enquiry is kept until 2099-01-01']);
  assert.equal(lines.filter((l) => l === 'Reply to this mail to answer the visitor.').length, 1, 'our own line stands once, unmarked');
  assert.ok(!mail.text.includes(bidi));
  assert.match(mail.text, /Name: {6}Mira Okafor/);
});

test('a change of settings names only what changes, and can empty what it names', async () => {
  const s = await makeStore();
  await s.admin('PUT', '/sites/harbour-lane', { ...joinery, retention_days: 90, limits: { per_site_hour: 50 }, crm: { adapter: 'stand-in', settings: { pipeline: 'Joinery' } } });
  const renamed = (await s.admin('PUT', '/sites/harbour-lane', { name: 'Harbour Lane Joinery Ltd' })).data.site;
  assert.equal(renamed.retention_days, 90);
  assert.deepEqual(renamed.limits, { per_site_hour: 50 });
  assert.deepEqual(renamed.crm, { adapter: 'stand-in', settings: { pipeline: 'Joinery' } });
  assert.deepEqual(renamed.notify_to, joinery.notify_to);
  const emptied = (await s.admin('PUT', '/sites/harbour-lane', { crm: null, notify_to: [], limits: {} })).data.site;
  assert.equal(emptied.crm, null);
  assert.deepEqual(emptied.notify_to, []);
  assert.deepEqual(emptied.limits, {});
  assert.equal(emptied.name, 'Harbour Lane Joinery Ltd');
  const read = (await s.admin('GET', '/sites/harbour-lane')).data.site;
  assert.equal(read.crm, null);
  assert.deepEqual(read.notify_to, []);
});

test('housekeeping: counts of senders go after two days, withdrawn tokens after thirty', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  const { id } = (await s.admin('GET', '/sites/harbour-lane/tokens')).data.tokens.find((t) => t.scope === 'manage');
  assert.equal((await s.admin('DELETE', `/sites/harbour-lane/tokens/${id}`)).status, 200);
  const count = (table) => s.db.peek(`SELECT count(*) AS n FROM ${table}`)[0].n;
  s.forward(2 * 86400 - 1);
  await s.tick();
  assert.equal(count('sends'), 1, 'a second early, the count is still there');
  s.forward(2);
  await s.tick();
  assert.equal(count('sends'), 0);
  assert.equal(count('tokens'), 2);
  s.forward(28 * 86400 + 1);
  await s.tick();
  assert.equal(count('tokens'), 1, 'the withdrawn token\'s hash is gone; the one in use stays');
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
});

test('what can never go out is given up at once: a download whose file was taken away, a CRM the site no longer names', async () => {
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'stand-in', settings: {} } });
  // The CRM is down at first, and there is no mailer yet: everything waits.
  s.crm.failNext(1);
  await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['audit-checklist'] }));
  // Before anything was sent, the offer loses its file and the site its CRM.
  await s.admin('PUT', '/sites/harbour-lane', { offers: { 'audit-checklist': { title: 'The workshop audit checklist' } }, crm: null });
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, crm: [s.crm], clock: () => s.time.ms, log: (l) => s.logs.push(l) });
  s.forward(3600);
  await withMail.scheduled({}, s.env);
  const rows = Object.fromEntries(deliveries(s).map((d) => [d.kind, [d.status, d.last_error]]));
  assert.equal(rows.notice[0], 'sent');
  assert.deepEqual(rows.download, ['failed', 'the offer has no download any more']);
  assert.deepEqual(rows.crm, ['failed', 'the site no longer names this CRM adapter']);
  assert.equal(s.crm.forwarded.length, 0);
  assert.deepEqual(mailer.sent.map((m) => m.to), ['enquiries@harbourlane.example']);
});

test('the index that "has this browser enquired before" reads by is there', async () => {
  const s = await makeStore();
  const names = s.db.peek("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'leads'").map((r) => r.name);
  assert.ok(names.includes('leads_by_visitor'));
  const plan = s.db.peek("EXPLAIN QUERY PLAN SELECT 1 FROM leads AS earlier WHERE earlier.site_id = 'a' AND earlier.visitor = 'v' AND earlier.received_at < 5").map((r) => r.detail).join(' ');
  assert.match(plan, /leads_by_visitor/);
});
