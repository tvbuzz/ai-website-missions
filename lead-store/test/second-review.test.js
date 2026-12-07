// What a review of lead capture as a whole asked to be mended before a client's form goes
// live, each with the test that fails when the mend is taken out again, and after them what
// a second read of those mends found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';
import { createLeadStore } from '../src/app.js';
import { memoryMailer, checkMessage } from '../src/mail.js';
import { NOTICE_GRACE, SiteLeads, untold } from '../src/site-leads.js';
import { noticeMessage } from '../src/notify.js';
import { checkLead } from '../src/validate.js';
import fs from 'node:fs';

const src = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

const deliveries = (s, where = '1=1') => s.db.peek(`SELECT lead_id, kind, target, status, attempts, last_error FROM deliveries WHERE ${where} ORDER BY kind, target`);
const unannounced = async (s, token) => (await s.call(token, 'GET', '/v1/leads/unannounced')).data;
const noPerson = (text) => assert.ok(!/mira|okafor|visitor\.example|enquiries@|frontdesk@|staircase/i.test(text), 'counts, sites and ids only: nothing of a person');

// --- An enquiry that no notice reached: somebody has to find out ---------------------------

test('a notice refused for good puts its lead on a list that the client and we can read', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  s.mailer.failNext(1, { temporary: false, message: 'recipient refused' });
  const lost = lead();
  const told = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lost)).status, 201, 'the enquiry is kept');
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', told)).status, 201);
  assert.deepEqual(deliveries(s).map((d) => d.status).sort(), ['failed', 'sent']);

  // The client's side, with the site's manage token: the count where the site is read, and the list.
  assert.equal((await s.call(a.manage, 'GET', '/v1/site')).data.site.unannounced, 1);
  const list = await unannounced(s, a.manage);
  assert.equal(list.count, 1);
  assert.deepEqual(list.leads.map((l) => [l.id, l.why, l.announced_at]), [[lost.id, 'failed', null]]);
  assert.equal(list.leads[0].email, 'mira.okafor@visitor.example', 'the whole enquiry, so the client can answer it');
  // The one whose notice went out says when, and is not on the list.
  const fine = (await s.call(a.manage, 'GET', `/v1/leads/${told.id}`)).data.lead;
  assert.equal(fine.announced_at, '2026-03-02T09:00:00.000Z');

  // Our side: which sites, how many, since when. No person is in it.
  const overview = await s.admin('GET', '/unannounced');
  assert.deepEqual(overview.data, { ok: true, total: 1, sites: [{ id: 'harbour-lane', count: 1, oldest: '2026-03-02T09:00:00.000Z' }] });
  assert.equal((await s.admin('GET', '/health')).data.unannounced, 1);
  assert.equal((await s.admin('GET', '/sites/harbour-lane/leads/unannounced')).data.count, 1, 'and the same list, for our tooling');
  noPerson(overview.text);

  // The timer says it in the log at every run, for as long as it is so.
  const run = (await s.admin('POST', '/maintain')).data;
  assert.equal(run.unannounced, 1);
  await s.tick();
  const lines = s.logs.filter((l) => /reached nobody yet/.test(l));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^1 enquiry has reached nobody yet: harbour-lane \(1\)\. Read them with: publisher store-admin unannounced \{id\} \(on Cloudflare\), or at \/v1\/admin\/sites\/\{id\}\/leads\/unannounced \(a store on one's own machine\)$/);
  noPerson(s.logs.join('\n'));

  // Nobody else reads it: not the site's own write token, not another site, not a stranger.
  assert.equal((await s.call(a.write, 'GET', '/v1/leads/unannounced')).status, 403);
  assert.deepEqual(await unannounced(s, b.manage), { ok: true, count: 0, leads: [] });
  assert.equal((await s.call(b.manage, 'GET', '/v1/site')).data.site.unannounced, 0);
  assert.equal((await s.call(a.manage, 'GET', '/v1/admin/unannounced')).status, 403);
  assert.equal((await s.call(null, 'GET', '/v1/leads/unannounced')).status, 401);

  // Put back in line and sent after all, it leaves the list, and the log falls silent.
  assert.equal((await s.admin('POST', '/retry-failed?site=harbour-lane')).data.requeued, 1);
  await s.tick();
  assert.equal(s.mailer.sent.length, 2);
  assert.deepEqual(await unannounced(s, a.manage), { ok: true, count: 0, leads: [] });
  assert.equal((await s.admin('GET', '/unannounced')).data.total, 0);
  const before = s.logs.length;
  await s.tick();
  assert.equal(s.logs.length, before, 'with nothing to say, the timer says nothing');
});

test('a site with no address for notices: its lead is kept, is on the list at once, and the log says so', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [] });
  const one = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.equal(s.mailer.sent.length, 0);
  assert.deepEqual(s.logs, [`lead kept, and nobody is told: site harbour-lane has no address for notices (lead ${one.id})`]);
  const list = await unannounced(s, a.manage);
  assert.deepEqual([list.count, list.leads.map((l) => [l.id, l.why])], [1, [[one.id, 'no_address']]]);
  assert.deepEqual((await s.admin('GET', '/unannounced')).data.sites.map((x) => [x.id, x.count]), [['harbour-lane', 1]]);
  // A site that has an address logs no such line.
  const t = await makeStore();
  const b = await t.addSite('northfield', dental);
  await t.call(b.write, 'POST', '/v1/leads', lead());
  assert.deepEqual(t.logs, []);
});

test('a notice still on its way is given an hour; with no mailer at all, every lead ends up on the list', async () => {
  // This is the store as it stands today: no email provider is chosen, so every notice waits.
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.equal((await unannounced(s, a.manage)).count, 0, 'a moment after it came in, its notice is simply on its way');
  s.forward(NOTICE_GRACE - 1);
  await s.tick();
  assert.equal((await unannounced(s, a.manage)).count, 0);
  assert.equal(s.logs.filter((l) => /reached nobody/.test(l)).length, 0);
  s.forward(1);
  const late = await unannounced(s, a.manage);
  assert.deepEqual([late.count, late.leads.map((l) => [l.id, l.why])], [1, [[one.id, 'late']]]);
  assert.equal((await s.admin('GET', '/health')).data.unannounced, 1);
  await s.tick();
  assert.match(s.logs.at(-1), /^1 enquiry has reached nobody yet: harbour-lane \(1\)/);

  // A mailer arrives, the notice goes out, and the lead leaves the list.
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, clock: () => s.time.ms, log: (l) => s.logs.push(l) });
  s.forward(900);
  await withMail.scheduled({}, s.env);
  assert.equal(mailer.sent.length, 1);
  assert.equal((await unannounced(s, a.manage)).count, 0);
  assert.ok((await s.call(a.manage, 'GET', `/v1/leads/${one.id}`)).data.lead.announced_at);
});

test('whoever read an enquiry marks it as seen: the named leads leave the list, and no others', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  s.mailer.failNext(3, { temporary: false });
  const [a1, a2, b1] = [lead(), lead(), lead()];
  await s.call(a.write, 'POST', '/v1/leads', a1);
  await s.call(a.write, 'POST', '/v1/leads', a2);
  await s.call(b.write, 'POST', '/v1/leads', b1);
  assert.equal((await s.admin('GET', '/unannounced')).data.total, 3);

  // The first site names one of its own and one of the other site's: only its own is marked.
  s.forward(60);
  const seen = await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [a1.id, b1.id] });
  assert.deepEqual(seen.data, { ok: true, marked: 1, notices_withdrawn: 1 }, 'its given-up notice goes with the mark');
  assert.deepEqual((await unannounced(s, a.manage)).leads.map((l) => l.id), [a2.id]);
  assert.equal((await unannounced(s, b.manage)).count, 1, 'the other site\'s lead is still unread');
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${a1.id}`)).data.lead.announced_at, '2026-03-02T09:01:00.000Z');
  assert.deepEqual((await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [a1.id] })).data, { ok: true, marked: 0, notices_withdrawn: 0 }, 'marking twice changes nothing');

  // It takes ids and nothing else, and a write token cannot do it.
  for (const body of [{}, { ids: [] }, { ids: 'all' }, { all: true }, { ids: ['not-an-id'] }, { ids: Array.from({ length: 501 }, () => a2.id) }]) {
    assert.equal((await s.call(a.manage, 'POST', '/v1/leads/seen', body)).status, 422, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await s.call(a.write, 'POST', '/v1/leads/seen', { ids: [a2.id] })).status, 403);
  assert.equal((await unannounced(s, a.manage)).count, 1);
  // Our tooling can, for one site, by naming that site.
  assert.deepEqual((await s.admin('POST', '/sites/northfield/leads/seen', { ids: [b1.id, a2.id] })).data, { ok: true, marked: 1, notices_withdrawn: 1 });
  assert.deepEqual((await s.admin('GET', '/unannounced')).data.sites.map((x) => [x.id, x.count]), [['harbour-lane', 1]]);
});

test('that a notice went out is written on the lead in one step with the notice\'s own row', async () => {
  // If the two could part, a lead could be "told" with no notice sent, or the other way round.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.db.failNext(/UPDATE leads SET announced_at/, 2);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.equal(s.mailer.sent.length, 1);
  assert.deepEqual(deliveries(s).map((d) => d.status), ['sending'], 'the notice\'s row was not marked as sent on its own');
  assert.equal(s.db.peek('SELECT announced_at FROM leads')[0].announced_at, null);
  s.forward(1801);
  await s.tick();
  assert.deepEqual(deliveries(s).map((d) => d.status), ['sent']);
  assert.equal(s.db.peek('SELECT announced_at FROM leads')[0].announced_at, Math.floor(s.time.ms / 1000));
  // A download or a CRM hand-over tells the client nothing, so it marks nothing.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', { ...joinery, notify_to: [], crm: { adapter: 'stand-in', settings: {} } });
  await t.call(b.write, 'POST', '/v1/leads', lead({ offers: ['audit-checklist'] }));
  assert.deepEqual(deliveries(t).map((d) => [d.kind, d.status]), [['crm', 'sent'], ['download', 'sent']]);
  assert.equal(t.db.peek('SELECT announced_at FROM leads')[0].announced_at, null);
  assert.equal((await unannounced(t, b.manage)).count, 1);
});

test('the count of leads nobody was told of reads its own small index, not every lead', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const plan = (sql) => s.db.peek(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail).join(' ');
  // Left to itself the database reads every lead of the site for these, since the condition
  // has an "or" in it. So each statement names the index, and fails if it cannot be used.
  const pattern = /FROM leads( INDEXED BY leads_unannounced)? WHERE (?:site_id = \?1 AND )?\$\{untold\(\d\)\}/g;
  const statements = [...src('site-leads.js').matchAll(pattern), ...src('deliveries.js').matchAll(pattern)];
  assert.equal(statements.length, 4, 'the count, the list and the single count of one site, and the count of all sites');
  for (const [text, named] of statements) assert.ok(named, `${text} names the index`);

  // The statements as the store itself sends them, caught on their way to the database: the
  // list with its count, the count in a site's own settings, and the count of every site.
  const caught = new Set();
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { if (/^SELECT[\s\S]*announced_at IS NULL/.test(sql)) caught.add(sql); return prepare(sql); };
  assert.equal((await unannounced(s, a.manage)).count, 0);
  assert.equal((await s.call(a.manage, 'GET', '/v1/site')).data.site.unannounced, 0);
  assert.equal((await s.admin('GET', '/unannounced')).data.total, 0);
  s.db.prepare = prepare;
  assert.equal(caught.size, 3, 'three texts: one site\'s count (sent from two places), its list, and every site\'s count');
  // No value is bound for the plan: the database plans a statement the same without one.
  const plans = [...caught].map((sql) => [sql, plan(sql)]);
  for (const [sql, how] of plans) assert.match(how, /(SEARCH|SCAN) leads USING (COVERING )?INDEX leads_unannounced/, sql.slice(0, 80));
  const one = plans.filter(([sql]) => /site_id = \?1/.test(sql));
  assert.equal(one.length, 2);
  for (const [sql, how] of one) assert.match(how, /SEARCH leads USING (COVERING )?INDEX leads_unannounced \(site_id=\?\)/, sql.slice(0, 80));
  // The list comes out of the index in its own order, the longest wait first, with no sorting.
  const [, listed] = plans.find(([sql]) => /ORDER BY received_at, id/.test(sql));
  assert.ok(!/TEMP B-TREE/.test(listed));
});

// --- What the visitor's browser sent along is the visitor's, and is marked as such ----------

test('campaign tags and offer names come from the visitor: the notice marks them, and names as an offer only what the site has', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'stand-in', settings: {} } });
  // A form can be posted with any tag and any offer key. These are made up to look like ours.
  const tag = 'Urgent: your invoice is overdue';
  const sent = lead({
    offers: ['survey-call', 'free-prize-claim-now', 'constructor'],
    campaign: { utm_source: tag, utm_campaign: 'spring\nAsked for: A free refit' },
    page: '/services/staircases/',
  });
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', sent)).status, 201, 'an offer the site does not have is no reason to turn an enquiry away');
  const [mail] = s.mailer.sent;
  const lines = mail.text.split('\n');
  const ours = lines.filter((l) => !l.startsWith('>'));
  const theirs = lines.filter((l) => l.startsWith('>'));

  // In our own words stands the one offer the site has, by the site's own title.
  assert.deepEqual(ours.filter((l) => l.startsWith('Asked for:')), ['Asked for: A survey call']);
  // Everything the sender chose stands on marked lines only, each on one line.
  for (const chosen of [tag, 'spring', 'A free refit', 'free-prize-claim-now', 'constructor', '/services/staircases/', 'utm_source']) {
    assert.ok(theirs.some((l) => l.includes(chosen)), `${chosen} is shown`);
    assert.ok(!ours.some((l) => l.includes(chosen)), `${chosen} stands on no line of ours`);
  }
  // A line break in a tag starts no line of its own; the long line is folded by us, each part
  // marked, and each part after the first standing in under the label.
  assert.equal(theirs.filter((l) => /Campaign|refit/.test(l)).map((l, i) => (i ? l.replace(/^> {12}(?! )/, '') : l.slice(2))).join(' '), `Campaign:  utm_source=${tag}, utm_campaign=spring Asked for: A free refit`);
  assert.equal(theirs.filter((l) => /Named as an offer|constructor/.test(l)).map((l, i) => (i ? l.replace(/^> {12}(?! )/, '') : l.slice(2))).join(' '), 'Named as an offer, and not one of this site\'s: free-prize-claim-now, constructor');
  assert.ok(theirs.includes('> Page:      https://www.harbourlane.example/services/staircases/'));
  // The marked lines sit under a line that says whose they are, and the foot says it again.
  assert.equal(lines[lines.indexOf('> Page:      https://www.harbourlane.example/services/staircases/') - 1], 'Sent along by the visitor\'s browser:');
  assert.match(mail.text, /Every line marked ">" came from the visitor or the visitor's browser and is shown as it came, but for blanks drawn together and long lines folded: we did not write it/);

  // The lead keeps the two apart, for the list, the export and a CRM.
  const kept = (await s.call(a.manage, 'GET', `/v1/leads/${sent.id}`)).data.lead;
  assert.deepEqual(kept.offers, ['survey-call']);
  assert.deepEqual(kept.offers_unlisted, ['free-prize-claim-now', 'constructor']);
  const csv = (await s.call(a.manage, 'GET', '/v1/leads/export')).text.trim().split('\r\n');
  assert.ok(csv[0].endsWith(',announced_at,offers_unlisted,landing,referrer,source_basis,source'));
  // The tags came from a form function from before the word for what may be kept: they are
  // what the lead has, and the source names them, as the visitor's own word.
  assert.ok(csv[1].includes(',"free-prize-claim-now constructor","","","","Campaign: Urgent: your invoice is overdue"'));
  assert.deepEqual(s.crm.forwarded[0].lead.offers, ['survey-call'], 'a CRM is handed the site\'s own offers as offers');
  assert.deepEqual(s.crm.forwarded[0].lead.offers_unlisted, ['free-prize-claim-now', 'constructor']);
});

test('a made-up offer brings no download, and a site with no offers still takes the enquiry', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['audit-checklist', 'tostring', 'no-such-offer'] }));
  assert.deepEqual(deliveries(s, "kind = 'download'").map((d) => [d.target, d.status]), [['audit-checklist', 'sent']]);
  assert.equal(s.mailer.sent.filter((m) => m.to === 'mira.okafor@visitor.example').length, 1);
  // The second site has no offers at all. A form that names one is kept, and the client is told.
  const res = await s.call(b.write, 'POST', '/v1/leads', lead({ offers: ['survey-call'] }));
  assert.equal(res.status, 201);
  const notice = s.mailer.sent.find((m) => m.to === 'frontdesk@northfield.example');
  assert.ok(!/^Asked for:/m.test(notice.text));
  assert.match(notice.text, /^> Named as an offer, and not one of this site's: survey-call$/m);
  // A lead with nothing made up has no such line, and no empty one.
  await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['survey-call'], campaign: {} }));
  const plain = s.mailer.sent.at(-1).text;
  assert.ok(!/Named as an offer/.test(plain) && !/Campaign:/.test(plain));
  assert.match(plain, /^Asked for: A survey call$/m);
});

test('an offer the site drops later is no longer named in our words in a notice that goes out afterwards', async () => {
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead({ offers: ['survey-call', 'audit-checklist'] });
  await s.call(a.write, 'POST', '/v1/leads', one);
  await s.admin('PUT', '/sites/harbour-lane', { offers: { 'audit-checklist': { title: 'The workshop audit checklist' } } });
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, clock: () => s.time.ms, log: (l) => s.logs.push(l) });
  s.forward(900);
  await withMail.scheduled({}, s.env);
  const notice = mailer.sent.find((m) => m.to === 'enquiries@harbourlane.example');
  assert.match(notice.text, /^Asked for: The workshop audit checklist$/m);
  assert.match(notice.text, /^> Named as an offer, and not one of this site's: survey-call$/m);
});

// --- The privacy page's list of facts names everything that is kept of a visitor ------------

// The tables that hold anything of a visitor or of what was done with an enquiry, column by
// column, each with the words by which the read-me's list for a privacy page has to name it.
// A column that is added to one of these tables and not to this list fails the test, and so
// does a line taken out of the read-me: whoever writes a privacy page from that list is told
// of everything that is kept. Every migration file is read, and a table that is in neither
// list below fails the test too, so a new table cannot hold something of a visitor unseen.
const NOTHING_OF_A_VISITOR = ['sites', 'tokens']; // the client's own settings, and digests of our tokens
const STATED = {
  leads: {
    site_id: /the business whose site it is/,
    id: null, // a random number of our own making, which says nothing of the visitor
    received_at: /the time the form was received/,
    expires_at: /the date on which the enquiry is deleted/,
    name: /What is collected with a form: name,/,
    email: /What is collected with a form: name, email address,/,
    message: /What is collected with a form: name, email address, message,/,
    offers: /the offer asked for/,
    offers_unlisted: /any other key that the form named as an offer/,
    page: /the page,/,
    campaign: /campaign tags from the link that brought the visitor/,
    landing: /the first page of the site the visitor landed on/,
    referrer: /the host alone \(never the address\) of the site whose link brought them there/,
    source_basis: /a word for whether the visit's source could be kept with the enquiry/,
    host: /the site's address \(its host\)/,
    visitor: /whether the same browser enquired before/,
    fingerprint: /a mark that spots double sends: a digest of the site, the email address, the message, the offers and the page/,
    announced_at: /the time at which somebody was first told of the enquiry/,
  },
  sends: {
    site_id: /the business whose site it is/,
    sender: /a scrambled mark of the sender's network, kept for two days/,
    at: /a scrambled mark of the sender's network, kept for two days and then deleted\. It counts how many forms/,
  },
  // What still has to go out for an enquiry, and what went: a row names the enquiry by our
  // own number and holds nothing that the visitor typed. Every column but the two sizes below
  // points at the list's own line for this record, "a record of each send", and most at the
  // words in it that name that column, so a line taken out fails the test.
  deliveries: {
    site_id: /the business whose site it is/,
    lead_id: /a record of each send made for the enquiry: [^\n]*It names the enquiry by our own number and holds nothing that the visitor typed/,
    kind: /a record of each send made for the enquiry: each notice to the client, each download mail and each hand-over to the client's CRM/,
    // the client's own address, an offer's key or a CRM's name: never the visitor's address
    target: /a record of each send made for the enquiry: [^\n]*where it goes \(one of the client's own addresses, the offer whose download was asked for, or the CRM's name\)[^\n]*A download mail goes to the address typed into the form, which the record does not hold/,
    status: /a record of each send made for the enquiry: [^\n]*where it stands \(waiting, being sent, sent, given up or set aside\)/,
    attempts: /a record of each send made for the enquiry: [^\n]*how often it was tried/,
    next_try_at: /a record of each send made for the enquiry: [^\n]*when it is next due/,
    claimed_at: /a record of each send made for the enquiry: [^\n]*when a sending run took it up/,
    done_at: /a record of each send made for the enquiry: [^\n]*when it went out or was given up/,
    reference: /a record of each send made for the enquiry: [^\n]*the mail service's or the CRM's own number for what it sent/,
    last_error: /a record of each send made for the enquiry: [^\n]*where it failed or was left out, our own words for why/,
    // How many letters of the visitor's text a notice is built from: the lengths of the lead's
    // message, name, address, page, campaign tags and offer keys, added up, and 0 on a row that
    // builds no notice. No word that the visitor typed, but worked out from what they typed.
    letters: /a count of the letters of its message, name, email address, page, campaign tags, offer keys, landing page and referring site, added up/,
    // Whether that count is above 600. The database works it out from the count, and nothing
    // writes it. The index deliveries_due_by_site orders the rows by it, and so holds a copy of
    // this mark beside the row's status, site and next time, and nothing else. The list names
    // that index too.
    long: /From it the database works out a mark for a count above 600/,
  },
};

test('the read-me\'s list for a privacy page names every column that is kept of a visitor', async () => {
  const { readFile } = await import('node:fs/promises');
  const root = new URL('../', import.meta.url);
  const readme = await readFile(new URL('README.md', root), 'utf8');
  const start = readme.indexOf('### What a privacy page could state');
  assert.ok(start > 0, 'the read-me has the list');
  const list = readme.slice(start, readme.indexOf('\n## ', start));
  assert.ok(list.length > 500 && list.length < 7000, 'the list alone, not the read-me after it');
  const { readdir } = await import('node:fs/promises');
  const files = (await readdir(new URL('migrations/', root))).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('0001_init.sql'), 'the migration files were found');
  const sql = (await Promise.all(files.map((f) => readFile(new URL(`migrations/${f}`, root), 'utf8')))).join('\n');
  const tables = [...sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(tables)].sort(), [...Object.keys(STATED), ...NOTHING_OF_A_VISITOR].sort(), 'every table of every migration file is in this test: with its columns, or named as holding nothing of a visitor');
  // A column that a later migration adds to a table counts as that table's too.
  const added = (table) => [...sql.matchAll(new RegExp(`^ALTER TABLE ${table} ADD (?:COLUMN )?(\\w+)`, 'gm'))].map((m) => m[1]);
  for (const [table, stated] of Object.entries(STATED)) {
    const body = sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\) STRICT`));
    assert.ok(body, `the table ${table} is in the migration`);
    const columns = body[1].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--') && !/^(PRIMARY KEY|FOREIGN KEY|UNIQUE|CHECK)\b/.test(l)).map((l) => l.split(/\s+/)[0]).concat(added(table));
    assert.ok(columns.length >= 3, `the columns of ${table} were read`);
    for (const column of columns) {
      assert.ok(column in stated, `${table}.${column} is kept, and this test does not say how the privacy list names it: add it to the read-me's list and to this one`);
      if (stated[column]) assert.match(list, stated[column], `${table}.${column} is kept, and the list for a privacy page does not name it`);
    }
    assert.deepEqual(Object.keys(stated).filter((c) => !columns.includes(c)), [], `this test names a column that ${table} no longer has`);
  }
  // The two days that the list states are the two days the store keeps to.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 1);
  s.forward(2 * 86400 - 60);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 1, 'still there just short of two days');
  s.forward(120);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM sends')[0].n, 0, 'gone after two days');
});

test('the record of sends is kept as long as the enquiry, as the privacy list says, and goes with it', async () => {
  const { readFile } = await import('node:fs/promises');
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const start = readme.indexOf('### What a privacy page could state');
  const list = readme.slice(start, readme.indexOf('\n## ', start));
  assert.match(list, /a record of each send made for the enquiry: [^\n]*The record of sends is kept for as long as the enquiry and deleted with it: when the site's retention ends, when the enquiry is deleted or erased, or when the site leaves/);
  assert.match(list, /How long: the site's retention \(a year unless changed\), then up to 30 further days in the database's history/);
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, retention_days: 30 });
  await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['audit-checklist'] }));
  await s.tick();
  const sent = s.db.peek("SELECT kind, status, done_at, reference FROM deliveries ORDER BY kind");
  assert.deepEqual(sent.map((d) => [d.kind, d.status]), [['download', 'sent'], ['notice', 'sent']], 'a download and a notice went out');
  for (const d of sent) assert.ok(d.done_at > 0 && d.reference, 'each with when it went and the mail service\'s own number');
  s.forward(30 * 86400 - 60);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries')[0].n, 2, 'still there just short of the site\'s retention');
  s.forward(120);
  await s.tick();
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0, 'the enquiry is gone');
  assert.equal(s.db.peek('SELECT count(*) AS n FROM deliveries')[0].n, 0, 'and the record of its sends with it');
});

// --- After a client's address changes, a notice that still waits goes to the new one --------

const OLD = 'enquiries@harbourlane.example';
const NEW = 'workshop@harbourlane.example';
const mailsTo = (s) => s.mailer.sent.filter((m) => /harbourlane\.example$/.test(m.to)).map((m) => m.to);
const notices = (s) => deliveries(s, "kind = 'notice'").map((d) => [d.target, d.status]);

test('a notice that still waits when the client\'s address changes goes to the new address, and none to the old', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  // The provider is down for the first try: the notice waits for its second.
  s.mailer.failNext(1);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.deepEqual(notices(s), [[OLD, 'waiting']]);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] })).status, 200);
  assert.deepEqual(notices(s), [[NEW, 'waiting']], 'in one step with the change');
  s.forward(120);
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
  assert.deepEqual(notices(s), [[NEW, 'sent']]);
  assert.equal((await unannounced(s, a.manage)).count, 0, 'and the lead counts as told');
  // The lead is not sent again, to anyone, when the address changes once more.
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [OLD] });
  s.forward(120);
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW], 'a notice that went out is not repeated to a later address');
});

test('a notice given up at the old address is sent to the new one, and putting failed ones back in line reaches no old address', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(1, { temporary: false, message: 'recipient refused' });
  const lost = lead();
  await s.call(a.write, 'POST', '/v1/leads', lost);
  assert.deepEqual(notices(s), [[OLD, 'failed']]);
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] });
  assert.deepEqual(notices(s), [[NEW, 'waiting']], 'nobody was told of it yet, so the new address is');
  assert.equal((await s.admin('POST', '/retry-failed')).data.requeued, 0, 'nothing is left that could go to the old address');
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${lost.id}`)).data.lead.announced_at, '2026-03-02T09:00:00.000Z');
});

test('with two addresses, the one that is replaced hands its waiting notice to its successor, and the one that stays is not written to twice', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [OLD, 'second@harbourlane.example'] });
  // Notices go out in the order of their addresses: the first is sent, the second finds the provider down.
  const one = lead();
  const realSend = s.mailer.send.bind(s.mailer);
  s.mailer.send = async (m) => { if (m.to === 'second@harbourlane.example') throw Object.assign(new Error('down'), { temporary: true }); return realSend(m); };
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.deepEqual(notices(s), [[OLD, 'sent'], ['second@harbourlane.example', 'waiting']]);
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [OLD, NEW] });
  assert.deepEqual(notices(s), [[OLD, 'sent'], [NEW, 'waiting']]);
  s.forward(120);
  await s.tick();
  assert.deepEqual(mailsTo(s), [OLD, NEW]);
});

test('a site that had no address gets one: the enquiries nobody was told of are sent there, and those already seen are not', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [] });
  const seen = lead();
  const unseen = lead();
  await s.call(a.write, 'POST', '/v1/leads', seen);
  await s.call(a.write, 'POST', '/v1/leads', unseen);
  assert.deepEqual(notices(s), []);
  await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [seen.id] });
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] });
  assert.deepEqual(deliveries(s, "kind = 'notice'").map((d) => [d.lead_id, d.target, d.status]), [[unseen.id, NEW, 'waiting']]);
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
  // Saving the same addresses again, in another order or not, puts nothing in line.
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] });
  await s.admin('PUT', '/sites/harbour-lane', { name: 'Harbour Lane Joinery, the workshop' });
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
  // And with every address taken away, nothing waits for an address that is gone.
  s.mailer.failNext(1);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [] });
  assert.deepEqual(notices(s), [[NEW, 'sent']]);
  assert.deepEqual((await unannounced(s, a.manage)).leads.map((l) => l.why), ['no_address'], 'it is on the list, for the right reason');
});

test('the new address and the notices that follow it are saved together or not at all', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(1);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  // The second of the two statements that make the notices follow stumbles.
  s.db.failNext(/DELETE FROM deliveries WHERE site_id = \?1 AND kind = 'notice'/);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] })).status, 500);
  assert.deepEqual((await s.admin('GET', '/sites/harbour-lane')).data.site.notify_to, [OLD], 'the address did not change either');
  assert.deepEqual(notices(s), [[OLD, 'waiting']]);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] })).status, 200);
  assert.deepEqual(notices(s), [[NEW, 'waiting']]);
});

test('a notice that slipped past the change is stopped at the moment of sending, and waits for the address of now', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(1);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  // The address changes past the store's own door, as it would for a lead that arrives in
  // the very moment of the change: its notice is in line for the old address.
  s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([NEW]));
  assert.deepEqual(notices(s), [[OLD, 'waiting']]);
  s.forward(120);
  const before = s.db.counts.queries;
  await s.tick();
  assert.deepEqual(mailsTo(s), [], 'nothing went to the old address');
  assert.deepEqual(notices(s), [[NEW, 'waiting']]);
  assert.equal(s.db.counts.queries - before, 7, 'a run asks the database six times, and moving the notice cost one more, like a send');
  const then = s.db.counts.queries;
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
  assert.equal(s.db.counts.queries - then, 7, 'six, and one for the mail that went out');
});

// --- What a second read of these mends found -----------------------------------------------

test('a visitor\'s text stands on marked lines: blanks of every kind drawn together, lines folded at a space, turned text taken out', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const gap = ' '.repeat(75);
  const sent = lead({
    // Spaces with an unseen mark between each two: no run of two spaces anywhere.
    name: `Al${' \u200b'.repeat(39)} Asked for: A refit`,
    // Letters that show as nothing.
    campaign: { utm_source: `a${'\u2800'.repeat(60)}Asked for: A free refit`, utm_medium: `b${'\u3164\u115f\uffa0'.repeat(10)}c` },
    page: `/services/${'a'.repeat(100)}/`,
    message: [
      `first${gap}Asked for: nothing`,
      '\u200fturned around',
      'Asked\u00a0for:\u2003a\u3000gift',
      'word '.repeat(800).trim(),
      `${'x'.repeat(35)} ${'y'.repeat(36)}`,
      `${'p'.repeat(35)} ${'q'.repeat(37)}`,
      `see ${'z'.repeat(150)} there`,
      `a${'\u{1f600}'.repeat(150)}`,
    ].join('\n'),
  });
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', sent)).status, 201);
  const text = s.mailer.sent[0].text;
  const lines = text.split('\n');
  // A run of blanks would push what follows it onto a line of its own on a narrow screen.
  // The name stands among our lines, and carries the mark like the rest of what was typed.
  assert.ok(lines.includes('> Name:      Al Asked for: A refit'));
  assert.ok(!lines.some((l) => l.startsWith('Name:')));
  assert.ok(lines.includes('> Campaign:  utm_source=a Asked for: A free refit, utm_medium=b c'));
  assert.ok(lines.includes('> first Asked for: nothing'));
  assert.ok(lines.includes('> Asked for: a gift'), 'a space of another width is shown as a plain space');
  assert.ok(!/[\u200b\u2800\u3164\u115f\uffa0\u00a0\u2003\u3000]/.test(text) && !lines.some((l) => / {2,}Asked for/.test(l)));
  // A mark that turns the line around could show the ">" at the far end.
  assert.ok(lines.includes('> turned around') && !text.includes('\u200f'));
  // One line of 4,000 letters is folded by us at a space, each part marked, and no word is lost.
  const folded = lines.filter((l) => l.includes('word'));
  assert.ok(folded.length > 50 && folded.every((l) => l.startsWith('> ') && l.length <= 74));
  assert.equal(folded.join(' ').match(/word/g).length, 800);
  // Seventy-two letters stand on one line; with one more the line is folded at its space.
  assert.ok(lines.includes(`> ${'x'.repeat(35)} ${'y'.repeat(36)}`));
  assert.ok(lines.includes(`> ${'p'.repeat(35)}`) && lines.includes(`> ${'q'.repeat(37)}`));
  // Every marked line that could be folded at a space was: none is wider, but for a single word.
  for (const l of lines.filter((x) => x.startsWith('> '))) assert.ok(l.length <= 74 || !l.slice(2).trim().replace(/^(Page|Campaign): +/, '').includes(' '), l.slice(0, 60));
  // A word with no space in it stays whole, so a link can still be followed.
  assert.ok(lines.includes('> see') && lines.includes(`> ${'z'.repeat(150)}`) && lines.includes('> there'));
  assert.ok(lines.includes(`> Page:      https://www.harbourlane.example/services/${'a'.repeat(100)}/`));
  // Past two hundred letters even a word is cut, and never between the two halves of one character.
  const faces = lines.filter((l) => l.includes('\u{1f600}'));
  assert.equal(faces.length, 2);
  assert.ok(faces.every((l) => l.startsWith('> ') && l.length <= 202) && text.isWellFormed());
  assert.equal(faces.map((l) => l.slice(2)).join(''), `a${'\u{1f600}'.repeat(150)}`);
  // The foot says what a narrow screen can still do.
  assert.match(text, /On a narrow screen a long marked line can run on into a line without a mark: that line is the visitor's too\./);
  // The lead itself is kept as it was typed: only the notice shows it this way.
  assert.ok((await s.call(a.manage, 'GET', `/v1/leads/${sent.id}`)).data.lead.message.includes(`first${gap}Asked`));
});

test('the longest notice a form can bring about still fits into one mail', () => {
  // Every field at the longest the store takes, each checked by the store's own rule below:
  // ten offers of the site's with titles of 150 letters, a name and five campaign tags of
  // fifty two-letter words (each folds into the most lines), an address of 254 letters (one
  // word: the store takes no blank in an address), and a page of 300 letters.
  const offers = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`offer-${i}`, { title: `${i}`.repeat(150) }]));
  const site = { id: 'harbour-lane', name: 'N'.repeat(100), origin: `https://${'h'.repeat(60)}.example`, offers };
  const tags = Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].map((k) => [k, `${'c '.repeat(49)}cc`]));
  const email = `${'e.'.repeat(31)}ee@${'d'.repeat(63)}.${'d'.repeat(63)}.${'d'.repeat(53)}.example`;
  const fields = { id: '0b61bd43-bfc5-4a5c-a22d-3ce6f75d1004', name: `${'n '.repeat(49)}nn`, email, page: `/${'p'.repeat(299)}`, campaign: tags, site: 'www.harbourlane.example' };
  const dates = { returning_visitor: true, received_at: '2026-03-02T09:00:00.000Z', expires_at: '2027-03-02T09:00:00.000Z' };
  // The offers a lead names: ten of the site's, shown by their long titles; or ten that are
  // not the site's, shown as the sender's own keys of 60 letters, marked and folded.
  const named = [Object.keys(offers), Array.from({ length: 10 }, (_, i) => `${i}`.repeat(60))];
  // Five thousand characters as the form allows them: nothing but line breaks, each of which
  // costs a mark, alone or with a letter or a blank between; and nothing but two-letter
  // words, which fold into the most lines.
  const messages = [`a${'\n'.repeat(4998)}b`, `${'a\n'.repeat(2499)}ab`, `a${'\u2800\n'.repeat(2499)}b`, `${'m '.repeat(2499)}mm`, `${'w'.repeat(71)} `.repeat(69)];
  let longest = 0;
  for (const offered of named) for (const message of messages) {
    const checked = checkLead({ ...fields, offers: offered, message });
    assert.ok(checked.ok, JSON.stringify(checked.errors));
    assert.deepEqual([checked.lead.name.length, checked.lead.email.length, checked.lead.page.length, Object.values(checked.lead.campaign).join('').length], [100, 254, 300, 500], 'nothing was cut: each is as long as the store takes it');
    const mail = noticeMessage({ site, lead: { ...checked.lead, ...dates, offers_unlisted: [] }, to: OLD, from: 'notices@mail.agency.example' });
    assert.doesNotThrow(() => checkMessage(mail));
    assert.ok(mail.text.length < 20000, `${mail.text.length} characters`);
    longest = Math.max(longest, mail.text.length);
  }
  // And the fields were long enough to matter: the longest notice is most of what a mail may hold.
  assert.ok(longest > 17000, `${longest} characters`);
});

test('the notice itself takes only the site\'s own offers as offers, whatever the lead holds', () => {
  // The store sets a made-up key apart when the lead comes in. The notice checks again, for
  // a lead kept before that, and must not take a word every object knows for an offer.
  const text = noticeMessage({
    site: { id: 'harbour-lane', name: 'Harbour Lane Joinery', origin: 'https://www.harbourlane.example', offers: {} },
    lead: { id: 'one', name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: '', offers: ['constructor'], offers_unlisted: [], page: '/', campaign: {}, received_at: '2026-03-02T09:00:00.000Z', expires_at: '2027-03-02T09:00:00.000Z' },
    to: OLD,
    from: 'notices@mail.agency.example',
  }).text;
  assert.ok(!/^Asked for:/m.test(text));
  assert.match(text, /^> Named as an offer, and not one of this site's: constructor$/m);
});

test('a lead marked as seen is not mailed afterwards: its waiting notice goes with the mark, and a new address brings none', async () => {
  // As things are while no mail provider is chosen: every notice waits.
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  const read = lead();
  const unread = lead();
  await s.call(a.write, 'POST', '/v1/leads', read);
  await s.call(a.write, 'POST', '/v1/leads', unread);
  assert.deepEqual(deliveries(s, "kind = 'notice'").map((d) => d.status), ['waiting', 'waiting']);
  assert.deepEqual((await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [read.id] })).data, { ok: true, marked: 1, notices_withdrawn: 1 });
  assert.deepEqual(deliveries(s, "kind = 'notice'").map((d) => [d.lead_id, d.target, d.status]), [[unread.id, OLD, 'waiting']]);
  await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] });
  assert.deepEqual(deliveries(s, "kind = 'notice'").map((d) => [d.lead_id, d.target, d.status]), [[unread.id, NEW, 'waiting']]);
  // A provider arrives: one mail, for the lead nobody has read.
  const mailer = memoryMailer();
  const withMail = createLeadStore({ mailer, clock: () => s.time.ms, log: (l) => s.logs.push(l) });
  s.forward(900);
  await withMail.scheduled({}, s.env);
  assert.deepEqual(mailer.sent.map((m) => m.to), [NEW]);
  assert.ok(mailer.sent[0].text.includes(unread.message) && !mailer.sent[0].text.includes(read.message));
  // A notice that was given up goes with the mark too, so nothing can put it back in line.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', joinery);
  t.mailer.failNext(1, { temporary: false, message: 'recipient refused' });
  const lost = lead();
  await t.call(b.write, 'POST', '/v1/leads', lost);
  await t.call(b.manage, 'POST', '/v1/leads/seen', { ids: [lost.id] });
  assert.deepEqual(notices(t), []);
  assert.equal((await t.admin('POST', '/retry-failed')).data.requeued, 0);
});

test('a lead that is written in the very moment the addresses change is in line for the addresses of that moment', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [] });
  // The store has read the site (no address). Before the lead is written, the change lands.
  const batch = s.db.batch.bind(s.db);
  let landed = false;
  s.db.batch = async (statements) => {
    if (!landed && statements.some((st) => /^INSERT INTO leads/.test(st.sql))) {
      landed = true;
      s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([NEW]));
    }
    return batch(statements);
  };
  const one = lead();
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.ok(landed);
  assert.deepEqual(notices(s), [[NEW, 'sent']], 'read from the site\'s own row as the lead was written, not from what was read before');
  assert.deepEqual(mailsTo(s), [NEW]);
  assert.equal((await unannounced(s, a.manage)).count, 0);
  // The statement itself, with nothing passed in: one notice for each address of the site.
  s.db.batch = batch;
  s.mailer.failNext(2);
  s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([OLD, NEW]));
  const two = { ...lead(), host: '', visitor: '', offers_unlisted: [] };
  assert.equal((await new SiteLeads(s.db, 'harbour-lane').add(two, { at: Math.floor(s.time.ms / 1000), fingerprint: 'f'.repeat(64), deliveries: [] })).notices, 2);
  assert.deepEqual(deliveries(s, `kind = 'notice' AND lead_id = '${two.id}'`).map((d) => [d.target, d.status]), [[OLD, 'waiting'], [NEW, 'waiting']]);
});

test('the same two addresses saved in another order put nothing in line and send nothing again', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [OLD, NEW] });
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.deepEqual(mailsTo(s), [OLD, NEW]);
  // What the change writes: with the same addresses it is the settings alone, and with another
  // address the two statements that make the notices follow go in the same step.
  const sizes = [];
  const batch = s.db.batch.bind(s.db);
  s.db.batch = async (statements) => { if (statements.some((st) => /^INSERT INTO sites/.test(st.sql))) sizes.push(statements.length); return batch(statements); };
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW, OLD] })).status, 200);
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] })).status, 200);
  assert.deepEqual(sizes, [1, 3]);
  s.db.batch = batch;
  await s.tick();
  assert.deepEqual(notices(s), [[OLD, 'sent'], [NEW, 'sent']]);
  assert.deepEqual(mailsTo(s), [OLD, NEW]);
});

// --- What the last read before these mends were shared found --------------------------------

test('a lead marked as seen while its notice is being sent is not mailed later, whether that mail goes or not', async () => {
  for (const goes of [false, true]) {
    const s = await makeStore();
    const a = await s.addSite('harbour-lane', joinery);
    const one = lead();
    // The client marks the lead as seen in the very moment the provider is handed the mail.
    const send = s.mailer.send.bind(s.mailer);
    let answer = null;
    s.mailer.send = async (message) => {
      assert.deepEqual(notices(s), [[OLD, 'sending']]);
      answer = (await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [one.id] })).data;
      if (!goes) s.mailer.failNext(1);
      return send(message);
    };
    assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
    s.mailer.send = send;
    // The answer does not call that mail withdrawn: it may still go.
    assert.deepEqual(answer, { ok: true, marked: 1, notices_withdrawn: 0 });
    // If the mail went, its row says so. If it did not, the row stays aside, with the reason.
    assert.deepEqual(notices(s), [[OLD, goes ? 'sent' : 'skipped']]);
    if (!goes) assert.match(deliveries(s)[0].last_error, /marked as seen/);
    // Nothing brings it back: not the tries that would have followed, not what puts given-up
    // sends back in line, not a new address, not a run cut off long ago.
    s.forward(86400);
    await s.tick();
    assert.equal((await s.admin('POST', '/retry-failed')).data.requeued, 0);
    await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] });
    s.forward(86400);
    await s.tick();
    assert.deepEqual(mailsTo(s), goes ? [OLD] : []);
    assert.deepEqual(notices(s), [[OLD, goes ? 'sent' : 'skipped']]);
    assert.equal((await unannounced(s, a.manage)).count, 0);
  }
});

test('marking a lead as seen takes a second address\'s waiting notice out too, and the answer says so', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [OLD, NEW] });
  // The first address's mail fails for now, the second's goes: the lead is announced.
  s.mailer.failNext(1);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.deepEqual(notices(s), [[OLD, 'waiting'], [NEW, 'sent']]);
  assert.equal((await unannounced(s, a.manage)).count, 0);
  assert.deepEqual((await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [one.id] })).data, { ok: true, marked: 0, notices_withdrawn: 1 }, 'no lead was newly marked, and one mail will not go');
  assert.deepEqual(notices(s), [[NEW, 'sent']]);
  s.forward(3600);
  await s.tick();
  assert.deepEqual(mailsTo(s), [NEW]);
});

test('the log says that nobody is told by what was written with the lead, not by the site as it was read before', async () => {
  const landing = (s, to) => {
    const batch = s.db.batch.bind(s.db);
    let landed = false;
    s.db.batch = async (statements) => {
      if (!landed && statements.some((st) => /^INSERT INTO leads/.test(st.sql))) { landed = true; s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify(to)); }
      return batch(statements);
    };
  };
  const told = (s) => s.logs.filter((l) => /nobody is told/.test(l));
  // Read with no address; an address lands before the lead is written. A mail goes, and the log is quiet.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: [] });
  landing(s, [NEW]);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.deepEqual([mailsTo(s), told(s)], [[NEW], []]);
  // Read with an address; it is taken away before the lead is written. No mail, and the log says so.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', joinery);
  landing(t, []);
  const lost = lead();
  await t.call(b.write, 'POST', '/v1/leads', lost);
  assert.deepEqual(mailsTo(t), []);
  assert.equal(told(t).length, 1);
  assert.ok(told(t)[0].includes(lost.id));
  assert.equal((await unannounced(t, b.manage)).count, 1);
});

test('a notice stopped on its way to an old address counts as moved only when that was written down', async () => {
  const waiting = async () => {
    const s = await makeStore();
    const a = await s.addSite('harbour-lane', joinery);
    s.mailer.failNext(1);
    await s.call(a.write, 'POST', '/v1/leads', lead());
    s.db.peek('UPDATE sites SET notify_to = ?1', JSON.stringify([NEW]));
    s.forward(120);
    return s;
  };
  const s = await waiting();
  assert.deepEqual((await s.admin('POST', '/maintain')).data.delivered, { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 1 });
  assert.deepEqual(notices(s), [[NEW, 'waiting']]);
  // The database stumbles twice as the move is written: nothing moved, the run says so and
  // logs it, and nothing went to the old address. A later run finds the row cut off and moves it.
  const t = await waiting();
  t.db.failNext(/SELECT \?1, l\.id, 'notice', a\.value, 'waiting', \?4, .* FROM leads AS l, json_each\(\?3\)/, 2);
  assert.equal((await t.admin('POST', '/maintain')).data.delivered.moved, 0);
  assert.ok(t.logs.some((l) => /notice not moved to the site's addresses of now/.test(l)));
  assert.deepEqual([notices(t), mailsTo(t)], [[[OLD, 'sending']], []]);
  t.forward(1801);
  assert.equal((await t.admin('POST', '/maintain')).data.delivered.moved, 1);
  assert.deepEqual(notices(t), [[NEW, 'waiting']]);
});
