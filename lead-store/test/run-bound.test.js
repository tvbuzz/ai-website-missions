// A sending run is bound by the size of the text it has to build.
//
// One notice is quick whatever a visitor typed, and forty of the longest hostile ones in one
// run were not: more than the processor time a run has on Cloudflare's free plan. A run that
// is cut off costs every mail it had in hand one of its seven tries, real notices among
// them. So a run counts the letters of what it would build before it takes anything on, and
// takes only what fits (RUN_LETTERS in deliveries.js). These tests hold:
//   - forty full-length hostile notices: a run builds what fits and leaves the rest as they
//     were, to the last column, and later runs send them, the head of the line first;
//   - forty ordinary enquiries still go in one run;
//   - the first notice always goes, and a mail that holds nothing a visitor typed is never held;
//   - short enquiries behind long ones go with the same run;
//   - a notice that was passed over is, to everything else in the store, a notice no run has
//     looked at: marked as seen, moved to a new address or deleted like any other.
// Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RUN_LETTERS, runLetters } from '../src/deliveries.js';
import { noticeLetters } from '../src/site-leads.js';
import { makeStore, joinery, lead, here } from './helpers.js';

const OLD = 'enquiries@harbourlane.example';
const NEW = 'workshop@harbourlane.example';
const UNSEEN = '\u{200b}';
const BLANK = '\u{2800}';
const filled = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

// The longest lead a form can bring, each field of a kind that is slow to build: a blank
// or an unseen mark on every one of 2,500 lines of the message, and the like in the rest.
function hostile(i) {
  const line = [`${BLANK}\n`, `${UNSEEN}\n`, `${UNSEEN} \n`][i % 3];
  const head = `x${i} `;
  return lead({
    name: `${filled(`n${BLANK}${UNSEEN}`, 99)}x`,
    email: `${filled(`e${UNSEEN}`, 189)}e@${'d'.repeat(50)}.example`,
    message: `${head}${filled(line, 4999 - head.length)}x`,
    page: `/${'p'.repeat(300)}`,
    campaign: Object.fromEntries(TAGS.map((k) => [k, `${filled(`c${UNSEEN} `, 99)}x`])),
    offers: Array.from({ length: 10 }, (_, j) => `${'k'.repeat(58)}-${j}`),
    sender: `sender-hostile-${String(i).padStart(4, '0')}`,
  });
}
// An enquiry as people write them: a paragraph.
const PARAGRAPH = 'We are refitting the ground floor of a terraced house and would like a quote for an oak staircase with a quarter landing, to replace the one that is there. The opening is 860 mm wide and the rise is about 2.7 m. We would want it fitted before the plasterers come in at the end of next month. Could someone come and measure up, and tell us roughly what it would cost and how long it would take to make?';
const ordinary = (i) => lead({ message: `${PARAGRAPH} (enquiry ${i})`, sender: `sender-ordinary-${String(i).padStart(4, '0')}` });

const rows = (s) => s.db.peek('SELECT * FROM deliveries ORDER BY next_try_at, lead_id, kind, target');
const notices = (s) => s.db.peek("SELECT lead_id, target, status, attempts FROM deliveries WHERE kind = 'notice' ORDER BY next_try_at, lead_id, target");
const leadOf = (mail) => mail.key.split('/')[2];
const run = async (s) => (await s.admin('POST', '/maintain')).data.delivered;
// What the store's own count says of each waiting notice, by lead.
const counted = (s) => new Map(s.db.peek(`SELECT d.lead_id, ${noticeLetters('d')} AS letters FROM deliveries AS d WHERE d.kind = 'notice'`).map((r) => [r.lead_id, r.letters]));
// The same count, made here from the lead as it is kept: whole characters of each field.
const points = (text) => [...text].length;
const byHand = (row) => points(row.message) + points(row.name) + points(row.email) + points(row.page) + points(row.campaign) + points(row.offers) + points(row.offers_unlisted);

// A store whose leads all wait for the timer: the mailer fails once for each as it comes
// in, so every notice has one try behind it and is due again a minute later. The leads
// arrive a second apart, so the line has them in the order they came.
async function waiting(leads, options) {
  const s = await makeStore(options);
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(leads.length);
  for (const one of leads) {
    assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201, 'the store takes this lead');
    s.forward(1);
  }
  assert.deepEqual(s.mailer.sent, []);
  s.forward(120);
  return { s, a };
}

test('forty full-length hostile notices: a run builds only what fits its bound, and leaves the rest as they were', async () => {
  const leads = Array.from({ length: 40 }, (_, i) => hostile(i));
  const { s } = await waiting(leads);
  const before = rows(s);
  assert.equal(before.length, 40);
  assert.ok(before.every((d) => d.status === 'waiting' && d.attempts === 1), 'each has had one try, and waits');

  // Each of these leads is some 6,900 letters by the store's count, so three fit and a fourth does not.
  const sizes = counted(s);
  for (const one of leads) assert.ok(sizes.get(one.id) > 6800 && sizes.get(one.id) < 7000, `${sizes.get(one.id)} letters`);
  const fit = 3;
  assert.ok(leads.slice(0, fit).reduce((n, l) => n + sizes.get(l.id), 0) <= RUN_LETTERS);
  assert.ok(leads.slice(0, fit + 1).reduce((n, l) => n + sizes.get(l.id), 0) > RUN_LETTERS);

  const asked = s.db.counts.queries;
  const said = s.logs.length;
  const delivered = await run(s);
  // The three at the head of the line went, and the run says of the rest that they wait.
  assert.deepEqual(delivered, { sent: fit, waiting: 40 - fit, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), leads.slice(0, fit).map((l) => l.id));
  // The log says so once, in counts, with nothing of a site or a person in it.
  assert.deepEqual(s.logs.slice(said).filter((l) => /wait/.test(l)), [`37 notices wait for a later run, with no try used: one run builds notices from at most ${RUN_LETTERS} letters of visitors' text`]);
  // It asked the database no more than any run: six times, and once for each thing it sent.
  assert.equal(s.db.counts.queries - asked, 6 + fit);

  // What was passed over is as it was, to the last column: no try used, the same next
  // time, never claimed, the same last word.
  const after = rows(s);
  const sentNow = new Set(s.mailer.sent.map(leadOf));
  assert.deepEqual(after.filter((d) => !sentNow.has(d.lead_id)), before.filter((d) => !sentNow.has(d.lead_id)));
  assert.equal(after.filter((d) => d.status === 'sent' && d.attempts === 2).length, fit);

  // Every later run makes headway, the head of the line first, until all have gone: each
  // mail once, and each after two tries, the one that failed and the one that sent it.
  let runs = 1;
  while (s.mailer.sent.length < 40) {
    const had = s.mailer.sent.length;
    s.forward(300);
    const next = await run(s);
    runs += 1;
    assert.ok(next.sent >= 1 && next.sent <= fit, `run ${runs} sent ${next.sent}`);
    assert.equal(next.waiting, 40 - had - next.sent);
    assert.ok(runs <= 14, 'forty notices, three a run');
  }
  assert.equal(runs, 14);
  assert.deepEqual(s.mailer.sent.map(leadOf), leads.map((l) => l.id), 'in the order of the line');
  assert.deepEqual(notices(s).map((d) => [d.status, d.attempts]), Array.from({ length: 40 }, () => ['sent', 2]));
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads WHERE announced_at IS NULL')[0].n, 0);
});

test('forty ordinary enquiries, each a paragraph long, still go in one run', async () => {
  const leads = Array.from({ length: 40 }, (_, i) => ordinary(i));
  const { s } = await waiting(leads);
  const sizes = counted(s);
  // The premise: an enquiry of some 500 letters all told, forty of them within the bound.
  for (const one of leads) assert.ok(sizes.get(one.id) > 450 && sizes.get(one.id) <= 600, `${sizes.get(one.id)} letters`);
  const said = s.logs.length;
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), leads.map((l) => l.id));
  assert.deepEqual(s.logs.slice(said).filter((l) => /wait/.test(l)), []);
});

test('short enquiries behind long ones go with the same run, and are not kept waiting by them', async () => {
  // Forty of the longest hostile leads at the head of the line, twelve ordinary enquiries
  // behind them: past the forty things a run takes, and within the two hundred it looks at.
  const long = Array.from({ length: 40 }, (_, i) => hostile(i));
  const short = Array.from({ length: 12 }, (_, i) => lead({ sender: `sender-short-${String(i).padStart(4, '0')}` }));
  const { s } = await waiting([...long, ...short]);
  assert.deepEqual(await run(s), { sent: 15, waiting: 37, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [...long.slice(0, 3), ...short].map((l) => l.id));
  // And a run that could take them all does: the bound keeps back text, not a count of mails.
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 3, waiting: 34, failed: 0, dropped: 0, moved: 0 });
});

test('the first notice always goes, however small the bound, and a mail with nothing of a visitor in it is never held', async () => {
  // The smallest bound there is: one letter. A site with a download and a CRM beside its notices.
  const s = await makeStore({ env: { RUN_LETTERS: '1' } });
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'stand-in', settings: {} } });
  const leads = Array.from({ length: 3 }, (_, i) => lead({ offers: ['audit-checklist'], email: `visitor-${i}@visitor.example`, sender: `sender-number-${i}000` }));
  s.mailer.failNext(6);
  s.crm.failNext(3);
  for (const one of leads) { assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201); s.forward(1); }
  assert.deepEqual([s.mailer.sent.length, s.crm.forwarded.length], [0, 0]);
  s.forward(120);
  // One run: the first notice, though it is longer than the bound, and every download and
  // every hand-over, which are built from nothing a visitor typed. Two notices wait.
  assert.deepEqual(await run(s), { sent: 7, waiting: 2, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.filter((m) => m.key.startsWith('notice/')).map(leadOf), [leads[0].id]);
  assert.equal(s.mailer.sent.filter((m) => m.key.startsWith('download/')).length, 3);
  assert.equal(s.crm.forwarded.length, 3);
  // Then one notice a run, in the order of the line, each after its two tries.
  for (const next of [leads[1], leads[2]]) {
    s.forward(300);
    const delivered = await run(s);
    assert.equal(delivered.sent, 1);
    assert.equal(leadOf(s.mailer.sent.at(-1)), next.id);
  }
  assert.deepEqual(notices(s).map((d) => [d.status, d.attempts]), [['sent', 2], ['sent', 2], ['sent', 2]]);
});

test('the bound holds for the pass right after a lead is kept too, and what it passes over goes with the timer', async () => {
  // One lead of the longest kind for a site with five addresses: five notices of the same
  // text. Three fit; two wait, with no try behind them, and the next timed run sends them.
  const notify = Array.from({ length: 5 }, (_, i) => `office-${i}@harbourlane.example`);
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: notify });
  const one = hostile(0);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.deepEqual(s.mailer.sent.map((m) => m.to), notify.slice(0, 3));
  assert.deepEqual(notices(s).map((d) => [d.target, d.status, d.attempts]), [...notify.slice(0, 3).map((to) => [to, 'sent', 1]), ...notify.slice(3).map((to) => [to, 'waiting', 0])]);
  assert.deepEqual(await run(s), { sent: 2, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map((m) => m.to), notify);
  // An ordinary enquiry goes to all five at once.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', { ...joinery, notify_to: notify });
  assert.equal((await t.call(b.write, 'POST', '/v1/leads', ordinary(0))).status, 201);
  assert.deepEqual(t.mailer.sent.map((m) => m.to), notify);
});

test('mail that cannot go yet is put off as before: the bound keeps back only what a run would build', async () => {
  // No mailer at all. Nothing is built, so nothing counts: every notice is put off for
  // fifteen minutes with the reason, as it was before there was a bound.
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  for (let i = 0; i < 6; i += 1) assert.equal((await s.call(a.write, 'POST', '/v1/leads', hostile(i))).status, 201);
  s.forward(900);
  const said = s.logs.length;
  assert.deepEqual(await run(s), { sent: 0, waiting: 6, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.logs.slice(said).filter((l) => /wait for a later run/.test(l)), []);
  assert.ok(s.db.peek('SELECT attempts, last_error FROM deliveries').every((d) => d.attempts === 0 && d.last_error === 'no mailer is set'));
});

test('a notice that a run passed over is marked as seen, moved or deleted like one that no run has looked at', async () => {
  // Five of the longest leads wait. A run takes three and passes over the fourth and the fifth.
  const leads = Array.from({ length: 5 }, (_, i) => hostile(i));
  const { s, a } = await waiting(leads);
  const [, , , fourth, fifth] = leads;
  // While that run is still at work, with its first mail in hand, the client marks the
  // fourth lead as seen. Its notice was never claimed, so it is simply taken out of the
  // line, and the answer counts it as withdrawn: it will not go.
  const send = s.mailer.send.bind(s.mailer);
  let answer = null;
  s.mailer.send = async (message) => {
    if (!answer) { answer = {}; answer = (await s.call(a.manage, 'POST', '/v1/leads/seen', { ids: [fourth.id] })).data; }
    return send(message);
  };
  assert.deepEqual(await run(s), { sent: 3, waiting: 2, failed: 0, dropped: 0, moved: 0 });
  s.mailer.send = send;
  assert.deepEqual(answer, { ok: true, marked: 1, notices_withdrawn: 1 });
  assert.deepEqual(notices(s).map((d) => [d.lead_id, d.target, d.status, d.attempts]), [...leads.slice(0, 3).map((l) => [l.id, OLD, 'sent', 2]), [fifth.id, OLD, 'waiting', 1]]);

  // Then the site's address changes. The fifth lead's notice follows it in one step with
  // the change, as a waiting notice does, and nothing is left for the old address.
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: [NEW] })).status, 200);
  assert.deepEqual(notices(s).filter((d) => d.status === 'waiting').map((d) => [d.lead_id, d.target, d.attempts]), [[fifth.id, NEW, 0]]);
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 1, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  // Later, whatever is tried: no mail for the lead that was read, one to the new address
  // for the other, and nobody left untold.
  s.forward(86400);
  await s.tick();
  assert.equal((await s.admin('POST', '/retry-failed')).data.requeued, 0);
  s.forward(86400);
  await s.tick();
  assert.deepEqual(s.mailer.sent.map((m) => [leadOf(m), m.to]), [...leads.slice(0, 3).map((l) => [l.id, OLD]), [fifth.id, NEW]]);
  assert.equal((await s.call(a.manage, 'GET', '/v1/leads/unannounced')).data.count, 0);

  // A lead deleted while its notice was passed over takes the notice with it.
  const again = Array.from({ length: 4 }, (_, i) => hostile(i));
  const u = await waiting(again);
  assert.deepEqual(await run(u.s), { sent: 3, waiting: 1, failed: 0, dropped: 0, moved: 0 });
  assert.equal((await u.s.call(u.a.manage, 'DELETE', `/v1/leads/${again[3].id}`)).status, 200);
  u.s.forward(300);
  assert.deepEqual(await run(u.s), { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.equal(u.s.mailer.sent.length, 3);
  assert.equal(u.s.db.peek('SELECT count(*) AS n FROM deliveries WHERE lead_id = ?1', again[3].id)[0].n, 0);
});

test('two runs at once: each has its own bound, each notice goes once, and what neither took is as it was', async () => {
  const leads = Array.from({ length: 12 }, (_, i) => hostile(i));
  const { s } = await waiting(leads);
  const both = await Promise.all([run(s), run(s)]);
  // Each run is a run of its own, with its own time, and takes at most its three. Whether
  // the second reads the line before or after the first has claimed, only one of them can
  // claim a row: no mail goes twice, and the rest are as they were.
  for (const one of both) assert.ok(one.sent <= 3, JSON.stringify(both));
  const sent = both[0].sent + both[1].sent;
  assert.ok(sent === 3 || sent === 6, JSON.stringify(both));
  assert.deepEqual(s.mailer.sent.map(leadOf).sort(), leads.slice(0, sent).map((l) => l.id).sort());
  assert.deepEqual(notices(s).map((d) => [d.status, d.attempts]), [...Array.from({ length: sent }, () => ['sent', 2]), ...Array.from({ length: 12 - sent }, () => ['waiting', 1])]);
});

test('the store counts the letters of the text a notice is built from, and reads no word of a lead to do it', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'stand-in', settings: {} } });
  // Leads of many kinds: the longest hostile one, ordinary ones, letters of two halves
  // (which the database counts once), and writing in which a letter takes three bytes.
  const kinds = [
    hostile(1), hostile(2), hostile(3), ordinary(1),
    lead({ name: 'Mira \u{1f600} Okafor', message: filled('\u{1f600}\u{e0061} ', 3000), sender: 'sender-number-1000' }),
    lead({ name: '\u{5c71}\u{7530} \u{592a}\u{90ce}', message: filled('\u{304a}\u{554f}\u{3044}\u{5408}\u{308f}\u{305b}\u{3067}\u{3059}\u{3002}', 1200), sender: 'sender-number-2000' }),
    lead({ message: '', campaign: { utm_source: 'a "quoted" \\ source' }, offers: ['audit-checklist', 'no-such-offer'], sender: 'sender-number-3000' }),
    // A character at which the database's count of a text stops. The store's cleaning takes
    // it out of everything it keeps, so no lead can hide its length behind one.
    lead({ name: 'Mira\u{0}Okafor', message: `\u{0}${filled('word \u{0}', 4000)}`, campaign: { utm_term: 'a\u{0}b' }, sender: 'sender-number-4000' }),
  ];
  for (const one of kinds) assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  const kept = new Map(s.db.peek('SELECT * FROM leads').map((row) => [row.id, row]));
  const sizes = counted(s);
  assert.equal(sizes.size, kinds.length);
  for (const one of kinds) assert.equal(sizes.get(one.id), byHand(kept.get(one.id)), `the lead with the name ${JSON.stringify(one.name).slice(0, 30)}`);
  assert.ok([...kept.values()].every((row) => Object.values(row).every((v) => typeof v !== 'string' || !v.includes('\u{0}'))));
  assert.ok(sizes.get(kinds.at(-1).id) > 3000);
  // A count is never more than the letters a script sees in the same text, and never less than half.
  for (const row of kept.values()) {
    const units = row.message.length + row.name.length + row.email.length + row.page.length + row.campaign.length + row.offers.length + row.offers_unlisted.length;
    assert.ok(sizes.get(row.id) <= units && sizes.get(row.id) * 2 >= units);
  }
  // A download mail and a CRM hand-over count nothing: neither is built from a visitor's text.
  const others = s.db.peek(`SELECT d.kind, ${noticeLetters('d')} AS letters FROM deliveries AS d WHERE d.kind <> 'notice'`);
  assert.deepEqual(others.map((d) => [d.kind, d.letters]).sort(), [...kinds.map(() => ['crm', 0]), ['download', 0]].sort());
  // Nor does a notice whose lead is gone (past the store, which deletes the two together).
  s.db.peek('DELETE FROM leads WHERE id = ?1', kinds[0].id);
  assert.equal(counted(s).get(kinds[0].id), 0);

  // The count's own text: every column of a lead it names is inside length(), or is one of
  // the two that find the lead, through the row's own site.
  const text = noticeLetters('d');
  const named = [...text.matchAll(/(length\()?l\.([a-z_]+)/g)];
  assert.deepEqual(named.filter(([, inLength]) => inLength).map(([, , column]) => column), ['message', 'name', 'email', 'page', 'campaign', 'offers', 'offers_unlisted']);
  assert.deepEqual(named.filter(([, inLength]) => !inLength).map(([, , column]) => column), ['site_id', 'id']);
  assert.match(text, /FROM leads AS l WHERE l\.site_id = d\.site_id AND l\.id = d\.lead_id\)/);
  // And it is the only text outside site-leads.js's own statements that reaches a lead's
  // words at all: the sending pass puts it into the list of what is due, twice.
  const source = fs.readFileSync(path.join(here, '..', 'src', 'deliveries.js'), 'utf8');
  assert.equal(source.split("${noticeLetters('d')}").length - 1, 1);
  assert.equal(source.split('SELECT ${columns} FROM deliveries AS d WHERE').length - 1, 2);
});

test('the list of what is due is still read by its index, and each lead\'s size by the lead\'s own key', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const caught = new Set();
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { if (/^SELECT d\.site_id[\s\S]* AS letters FROM deliveries AS d WHERE/.test(sql)) caught.add(sql); return prepare(sql); };
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  await s.tick();
  s.db.prepare = prepare;
  assert.equal(caught.size, 2, 'the pass after a lead is kept, and the timer\'s');
  for (const sql of caught) {
    const plan = s.db.peek(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail);
    // The line by its own index or key, with no sorting of what was found, and no reading
    // of every row; the lead by its key.
    const first = /lead_id = \?2/.test(sql) ? 'SEARCH d USING PRIMARY KEY (site_id=? AND lead_id=?)' : 'SEARCH d USING INDEX deliveries_due (status=? AND next_try_at<?)';
    assert.equal(plan[0], first, plan.join(' | '));
    assert.ok(plan.includes('SEARCH l USING PRIMARY KEY (site_id=? AND id=?)'), plan.join(' | '));
    assert.ok(!plan.some((step) => /SCAN|TEMP B-TREE/.test(step)), plan.join(' | '));
  }
});

test('a plain setting may give another bound, and anything that is no whole number leaves ours', async () => {
  assert.equal(RUN_LETTERS, 24000);
  for (const [set, want] of [['60000', 60000], [60000, 60000], [' 1 ', 1], ['000500', 500]]) assert.equal(runLetters({ RUN_LETTERS: set }), want, JSON.stringify(set));
  for (const set of [undefined, null, '', ' ', '0', 0, '-5', -5, '1.5', 1.5, '1e9', 'many', '24000 letters', '9'.repeat(13), 2 ** 60, NaN, Infinity, true, {}, ['7']]) assert.equal(runLetters({ RUN_LETTERS: set }), RUN_LETTERS, String(set));
  assert.equal(runLetters({}), RUN_LETTERS);
  // With a bound for a plan that has the time, forty of the longest go in one run as before.
  const { s } = await waiting(Array.from({ length: 40 }, (_, i) => hostile(i)), { env: { RUN_LETTERS: '1000000' } });
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
});
