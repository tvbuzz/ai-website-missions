// A timed sending run is bound by the size of the text it has to build.
//
// One notice is quick whatever a visitor typed. Forty of the longest hostile ones in one run
// were not: measured in Node on one machine, they took more than the 10 ms of processor time
// that Cloudflare's free plan gives a run. A run that is cut off costs every mail it had in
// hand one of its seven tries, real notices among them. So a timed run counts the letters of
// what it would build before it takes anything on, and takes only what fits (RUN_LETTERS in
// deliveries.js). These tests hold:
//   - forty full-length hostile notices: a run builds what fits and leaves the rest as they
//     were, to the last column, and later runs send them, the head of the line first;
//   - forty ordinary enquiries still go in one run;
//   - the first notice always goes, and a download or a hand-over to a CRM is never held;
//   - ordinary enquiries behind long ones go with the same run, another site's too, and
//     the long ones do not use up their room;
//   - a notice that was passed over is, to everything else in the store, a notice no run has
//     looked at: marked as seen, moved to a new address or deleted like any other;
//   - the pass right after a lead is kept is not bound: one lead's notices go at once.
// They measure no time.
// Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RUN_LETTERS, runLetters } from '../src/deliveries.js';
import { noticeLetters } from '../src/site-leads.js';
import { makeStore, joinery, dental, lead, here } from './helpers.js';

const OLD = 'enquiries@harbourlane.example';
const NEW = 'workshop@harbourlane.example';
const UNSEEN = '\u{200b}';
const BLANK = '\u{2800}';
const filled = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

// A lead with every field as long as a form can bring it, each of a kind that is slow to
// build: a blank or an unseen mark on every one of 2,500 lines of the message, and the like
// in the rest. (Tags full of quotes would count a few hundred letters more.) The address
// is only long: the store refuses one with a blank or an unseen mark in it.
function hostile(i) {
  const line = [`${BLANK}\n`, `${UNSEEN}\n`, `${UNSEEN} \n`][i % 3];
  const head = `x${i} `;
  return lead({
    name: `${filled(`n${BLANK}${UNSEEN}`, 99)}x`,
    email: `${filled('e.', 189)}e@${'d'.repeat(50)}.example`,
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
async function waiting(leads, options, site = joinery) {
  const s = await makeStore(options);
  const a = await s.addSite('harbour-lane', site);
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

test('ordinary enquiries behind long ones go with the same run, another site\'s too, and the long ones do not use up their room', async () => {
  // Forty of the longest hostile leads for one site at the head of the line, and behind
  // them forty enquiries of a paragraph each for another site: past the forty things a run
  // takes, and within the two hundred rows it looks at.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  const long = Array.from({ length: 40 }, (_, i) => hostile(i));
  const plain = Array.from({ length: 40 }, (_, i) => ({ ...ordinary(i), site: 'www.northfield.example' }));
  s.mailer.failNext(80);
  for (const one of long) { assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201); s.forward(1); }
  for (const one of plain) { assert.equal((await s.call(b.write, 'POST', '/v1/leads', one)).status, 201); s.forward(1); }
  assert.deepEqual(s.mailer.sent, []);
  s.forward(120);
  // What should go: the long notice at the head of the line, which always goes, and then
  // as many of the enquiries as the rest of the bound holds, in their order. Were the long
  // ones taken in the order of the line first, three of them would leave room for six.
  const sizes = counted(s);
  let room = RUN_LETTERS - sizes.get(long[0].id);
  let fit = 0;
  while (fit < 40 && sizes.get(plain[fit].id) <= room) { room -= sizes.get(plain[fit].id); fit += 1; }
  assert.ok(fit >= 30 && fit < 40, `${fit} enquiries fit beside one long notice`);
  assert.deepEqual(await run(s), { sent: 1 + fit, waiting: 80 - 1 - fit, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0], ...plain.slice(0, fit)].map((l) => l.id));
  assert.ok(s.mailer.sent.slice(1).every((m) => m.to === 'frontdesk@northfield.example'));
  // The next run sends the rest of the enquiries, and with the room that is left more of
  // the long ones than the one at the head: so the enquiries waited one run, not seven.
  s.forward(300);
  const second = await run(s);
  assert.equal(s.mailer.sent.filter((m) => m.to === 'frontdesk@northfield.example').length, 40);
  assert.deepEqual(s.mailer.sent.slice(1 + fit).map(leadOf), [long[1], long[2], ...plain.slice(fit)].map((l) => l.id));
  assert.deepEqual(second, { sent: 2 + 40 - fit, waiting: 37, failed: 0, dropped: 0, moved: 0 });
});

test('a run takes forty things at most, also when more would fit its bound', async () => {
  // Two long notices at the head of the line and thirty-nine short enquiries behind them:
  // forty-one things of some 20,000 letters, which is within the bound. The run takes the
  // first long one and the thirty-nine; the second long one waits, untouched, for the next.
  const long = [hostile(0), hostile(1)];
  const short = Array.from({ length: 39 }, (_, i) => lead({ sender: `sender-short-${String(i).padStart(4, '0')}` }));
  const { s } = await waiting([...long, ...short]);
  const sizes = counted(s);
  assert.ok([...sizes.values()].reduce((n, letters) => n + letters, 0) <= RUN_LETTERS);
  assert.deepEqual(await run(s), { sent: 40, waiting: 1, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0], ...short].map((l) => l.id));
  assert.deepEqual(notices(s).filter((d) => d.status === 'waiting').map((d) => [d.lead_id, d.attempts]), [[long[1].id, 1]]);
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 1, waiting: 0, failed: 0, dropped: 0, moved: 0 });
});

test('the bound and the share of an ordinary notice hold to the letter', async () => {
  // Leads of a known size: the same text gives the same count in every store.
  const first = () => lead({ message: 'f'.repeat(700), sender: 'sender-first-0001' });
  const second = () => lead({ message: 's'.repeat(900), sender: 'sender-second-001' });
  const probe = await waiting([first(), second(), hostile(0), lead({ message: 'm'.repeat(100), sender: 'sender-third-0001' })]);
  const [a, b, long, hundred] = notices(probe.s).map((d) => counted(probe.s).get(d.lead_id));
  // Two notices whose letters together are the bound, to the letter: both go.
  const exact = await waiting([first(), second()], { env: { RUN_LETTERS: String(a + b) } });
  assert.deepEqual(await run(exact.s), { sent: 2, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  // One letter less, and the second waits.
  const tight = await waiting([first(), second()], { env: { RUN_LETTERS: String(a + b - 1) } });
  assert.deepEqual(await run(tight.s), { sent: 1, waiting: 1, failed: 0, dropped: 0, moved: 0 });

  // An ordinary notice is one of up to an even share of the bound, a fortieth. With a bound
  // of three long notices and a hundred letters, a notice of just that share goes before
  // the long ones behind the head, and takes the room of the third of them. One letter more
  // and it is a long one itself, which goes after them if room is left: there is none.
  const bound = 3 * long + 100;
  const share = Math.floor(bound / 40);
  for (const [extra, want] of [[0, [0, 1, 4]], [1, [0, 1, 2]]]) {
    const leads = [hostile(0), hostile(1), hostile(2), hostile(3), lead({ message: 'm'.repeat(share - (hundred - 100) + extra), sender: 'sender-third-0001' })];
    const { s } = await waiting(leads, { env: { RUN_LETTERS: String(bound) } });
    assert.equal(counted(s).get(leads[4].id), share + extra);
    assert.deepEqual(await run(s), { sent: 3, waiting: 2, failed: 0, dropped: 0, moved: 0 });
    assert.deepEqual(s.mailer.sent.map(leadOf), want.map((i) => leads[i].id), `a notice of ${share + extra} letters, the share being ${share}`);
  }
});

test('a run looks at the first two hundred rows that are due, and no further', async () => {
  // A bound of 2,000 letters, and two hundred notices of some 1,650 at the head of the
  // line: the first goes and no second one fits. A short enquiry behind them would fit,
  // but it is row 201, and this run does not see it. This is the limit the read-me names.
  const long = Array.from({ length: 200 }, (_, i) => lead({ message: `${String(i).padStart(4, '0')} ${'w'.repeat(1495)}`, sender: `sender-long-${String(i).padStart(5, '0')}` }));
  const short = lead({ sender: 'sender-short-0000' });
  const { s } = await waiting([...long, short], { env: { RUN_LETTERS: '2000' } }, { ...joinery, limits: { per_site_hour: 1000 } });
  const sizes = counted(s);
  assert.ok(sizes.get(long[0].id) + sizes.get(short.id) <= 2000 && sizes.get(long[0].id) * 2 > 2000);
  // It counts as waiting what it looked at and passed over: 199, not 200.
  assert.deepEqual(await run(s), { sent: 1, waiting: 199, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0].id]);
  // With one long notice gone, the short enquiry is row 200: the next run sees and sends it.
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 2, waiting: 198, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0].id, long[1].id, short.id]);
});

test('the first notice always goes, however small the bound, and a download or a hand-over to a CRM is never held', async () => {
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
  // every hand-over, which build no notice. Two notices wait.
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

test('the pass right after a lead is kept is not bound: one lead\'s notices go to every address at once', async () => {
  // One lead of the longest kind for a site with five addresses: five notices of the same
  // text, more letters than a timed run takes. They all go with the lead, as they did
  // before there was a bound, and nothing is left for the timer.
  const notify = Array.from({ length: 5 }, (_, i) => `office-${i}@harbourlane.example`);
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: notify });
  const one = hostile(0);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  assert.ok(counted(s).get(one.id) * 5 > RUN_LETTERS);
  assert.deepEqual(s.mailer.sent.map((m) => m.to), notify);
  assert.deepEqual(notices(s).map((d) => [d.target, d.status, d.attempts]), notify.map((to) => [to, 'sent', 1]));
  assert.deepEqual(s.logs.filter((l) => /wait for a later run/.test(l)), []);
  assert.deepEqual(await run(s), { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  // Where they did not go at once, the timer takes them by its bound: three, then two.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', { ...joinery, notify_to: notify });
  t.mailer.failNext(5);
  assert.equal((await t.call(b.write, 'POST', '/v1/leads', hostile(0))).status, 201);
  t.forward(120);
  assert.deepEqual(await run(t), { sent: 3, waiting: 2, failed: 0, dropped: 0, moved: 0 });
  t.forward(300);
  assert.deepEqual(await run(t), { sent: 2, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(t.mailer.sent.map((m) => m.to).sort(), notify);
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
  const later = Math.floor(s.time.ms / 1000) + 900;
  assert.deepEqual(s.db.peek('SELECT attempts, last_error, next_try_at FROM deliveries'), Array.from({ length: 6 }, () => ({ attempts: 0, last_error: 'no mailer is set', next_try_at: later })));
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

  // A lead deleted after a run passed its notice over takes the notice with it.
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
  // A download mail and a hand-over to a CRM count nothing: neither builds a notice.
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
  // The sending pass puts it into one statement, the timer's list of what is due.
  const source = fs.readFileSync(path.join(here, '..', 'src', 'deliveries.js'), 'utf8');
  assert.equal(source.split("${noticeLetters('d')}").length - 1, 1);
  assert.ok(source.includes("SELECT d.site_id, d.lead_id, d.kind, d.target, d.attempts, ${noticeLetters('d')} AS letters FROM deliveries AS d WHERE d.status = 'waiting' AND d.next_try_at <= ?1 ORDER BY d.next_try_at LIMIT ?2"));
});

test('the timer\'s list of what is due is still read by its index, and each lead\'s size by the lead\'s own key', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const caught = new Set();
  const asked = [];
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { asked.push(sql); if (/ AS letters FROM deliveries AS d WHERE/.test(sql)) caught.add(sql); return prepare(sql); };
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  // The pass right after a lead is kept asks as it did before there was a bound.
  assert.equal(caught.size, 0);
  assert.ok(asked.includes("SELECT site_id, lead_id, kind, target, attempts FROM deliveries WHERE site_id = ?1 AND lead_id = ?2 AND status = 'waiting' AND next_try_at <= ?3 ORDER BY kind, target LIMIT ?4"));
  await s.tick();
  s.db.prepare = prepare;
  assert.equal(caught.size, 1, 'the timer\'s');
  for (const sql of caught) {
    const plan = s.db.peek(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail);
    // The line by its own index, with no sorting of what was found, and no reading of
    // every row; the lead by its key.
    assert.equal(plan[0], 'SEARCH d USING INDEX deliveries_due (status=? AND next_try_at<?)', plan.join(' | '));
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
  assert.deepEqual(s.logs.filter((l) => /RUN_LETTERS/.test(l)), []);
  // A setting that cannot be used is not passed over in silence: each run says so, and
  // goes by the store's own number.
  const mistyped = await waiting(Array.from({ length: 4 }, (_, i) => hostile(i)), { env: { RUN_LETTERS: '60,000' } });
  assert.deepEqual(mistyped.s.logs.filter((l) => /RUN_LETTERS/.test(l)), [], 'the pass after a lead has no bound to speak of');
  assert.deepEqual(await run(mistyped.s), { sent: 3, waiting: 1, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(mistyped.s.logs.filter((l) => /RUN_LETTERS/.test(l)), [`the setting RUN_LETTERS is no whole number from 1: a run builds notices from at most ${RUN_LETTERS} letters, the store's own number`]);
});
