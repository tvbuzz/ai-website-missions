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
//     the long ones do not use up their room, however many of them wait: the size of each
//     notice stands on its own row, and the run reads the ordinary and the long ones apart;
//   - that size is right at every place a notice is put in line, and the table refuses a
//     row without one;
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
import { leadLetters } from '../src/site-leads.js';
import { makeStore, joinery, dental, lead, here, schema } from './helpers.js';
import { d1Standin } from './d1-standin.js';

const OLD = 'enquiries@harbourlane.example';
const NEW = 'workshop@harbourlane.example';
const UNSEEN = '\u{200b}';
const BLANK = '\u{2800}';
const filled = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
// The longest notice that the table does not mark as long (migrations/0001_init.sql).
const ORDINARY = 600;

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
    // The longest landing page and referring host the store keeps, where the source may be kept.
    landing: `/${'l'.repeat(300)}`,
    referrer: `${'r'.repeat(61)}.${'s'.repeat(61)}.${'t'.repeat(61)}.${'u'.repeat(57)}.example`.slice(0, 245) + '.example',
    source_basis: 'recorded',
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
// The size that stands on each notice's own row, by lead.
const counted = (s) => new Map(s.db.peek("SELECT lead_id, letters FROM deliveries WHERE kind = 'notice'").map((r) => [r.lead_id, r.letters]));
// The same count, made here from the lead as it is kept: whole characters of each field.
const points = (text) => [...text].length;
const byHand = (row) => points(row.message) + points(row.name) + points(row.email) + points(row.page) + points(row.campaign) + points(row.offers) + points(row.offers_unlisted) + points(row.landing) + points(row.referrer);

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

  // Each of these leads is some 7,400 letters by the store's count (its landing page and the
  // host that brought it among them), so three fit and a fourth does not.
  const sizes = counted(s);
  for (const one of leads) assert.ok(sizes.get(one.id) > 7300 && sizes.get(one.id) < 7500, `${sizes.get(one.id)} letters`);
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
  // takes.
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
  // the long ones than the one at the head: so the enquiries waited one run, not seven. They
  // go out in the order of the two sites' turns: the head of the line, the other site's
  // first, the first site's next, and so on.
  s.forward(300);
  const second = await run(s);
  assert.equal(s.mailer.sent.filter((m) => m.to === 'frontdesk@northfield.example').length, 40);
  assert.deepEqual(s.mailer.sent.slice(1 + fit).map(leadOf), [long[1], plain[fit], long[2], ...plain.slice(fit + 1)].map((l) => l.id));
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

test('the bound holds to the letter, and so does what counts as an ordinary notice', async () => {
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

  // An ordinary notice is one of up to 600 letters: the table marks every longer one as
  // long, and the run goes by that mark. With a bound of three long notices and a hundred
  // letters, a notice of just 600 goes before the long ones behind the head, and takes the
  // room of the third of them. One letter more and it is a long one itself, which goes after
  // them if room is left: there is none.
  const bound = 3 * long + 100;
  for (const [extra, mark, want] of [[0, 0, [0, 1, 4]], [1, 1, [0, 1, 2]]]) {
    const leads = [hostile(0), hostile(1), hostile(2), hostile(3), lead({ message: 'm'.repeat(ORDINARY - (hundred - 100) + extra), sender: 'sender-third-0001' })];
    const { s } = await waiting(leads, { env: { RUN_LETTERS: String(bound) } });
    assert.equal(counted(s).get(leads[4].id), ORDINARY + extra);
    assert.deepEqual(s.db.peek('SELECT long FROM deliveries WHERE lead_id = ?1', leads[4].id), [{ long: mark }]);
    assert.deepEqual(await run(s), { sent: 3, waiting: 2, failed: 0, dropped: 0, moved: 0 });
    assert.deepEqual(s.mailer.sent.map(leadOf), want.map((i) => leads[i].id), `a notice of ${ORDINARY + extra} letters`);
  }
});

// A store with a line of long notices for one site and, behind them, enquiries: for another
// site, or for the same one. Nothing has gone out: mail failed once for each as it came in.
async function flood(long, plain, { sameSite = false, env } = {}) {
  const s = await makeStore(env ? { env } : {});
  const a = await s.addSite('harbour-lane', { ...joinery, limits: { per_site_hour: 1000 } });
  const b = await s.addSite('northfield', dental);
  s.mailer.failNext(long.length + plain.length);
  for (const one of long) { assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201); s.forward(1); }
  for (const one of plain) {
    const [token, site] = sameSite ? [a.write, 'www.harbourlane.example'] : [b.write, 'www.northfield.example'];
    assert.equal((await s.call(token, 'POST', '/v1/leads', { ...one, site })).status, 201);
    s.forward(1);
  }
  assert.deepEqual(s.mailer.sent, []);
  s.forward(120);
  return { s, a, b, to: sameSite ? OLD : 'frontdesk@northfield.example' };
}
// The line as it stands, in its order: each waiting row that is due, with its mark.
const line = (s) => s.db.peek("SELECT lead_id, long FROM deliveries WHERE status = 'waiting' AND next_try_at <= ?1 ORDER BY next_try_at, site_id, lead_id, kind, target", Math.floor(s.time.ms / 1000));

test('three hundred long hostile notices ahead of forty ordinary enquiries: the next timed run sends the enquiries, thirty-nine beside the long notice at the head, and the run after sends the fortieth', async () => {
  // Mail was down, and a stranger filled the line: three hundred of the longest leads a form
  // can bring, all ahead of forty short enquiries for another client. A run that read the
  // first two hundred rows of one line saw long notices only, sent three, and would have
  // needed thirty-four runs, nearly three hours, to come to the first enquiry.
  const long = Array.from({ length: 300 }, (_, i) => hostile(i));
  const plain = Array.from({ length: 40 }, (_, i) => lead({ sender: `sender-plain-${String(i).padStart(4, '0')}` }));
  const { s, to } = await flood(long, plain);
  const before = rows(s);
  assert.deepEqual(line(s).map((d) => d.long), [...Array.from({ length: 300 }, () => 1), ...Array.from({ length: 40 }, () => 0)], 'the premise: every long notice is ahead of every enquiry');
  const sizes = counted(s);
  assert.ok(sizes.get(long[0].id) + plain.reduce((n, l) => n + sizes.get(l.id), 0) <= RUN_LETTERS, 'the premise: by their letters, all forty fit beside one long notice');

  // The timer itself, not the admin's call for the same work.
  const asked = s.db.counts.queries;
  await s.tick();
  // A run takes forty things. The first notice of the line always goes, so one place is the
  // long notice's at the head; the other thirty-nine are enquiries, in their order, each
  // once, to the other client's address.
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0], ...plain.slice(0, 39)].map((l) => l.id));
  assert.deepEqual(s.mailer.sent.slice(1).map((m) => m.to), plain.slice(0, 39).map(() => to));
  // It asked the database what every run asks: six questions, and one for each thing it sent.
  assert.equal(s.db.counts.queries - asked, 6 + 40);
  // The other 299 long notices are as they were, to the last column, and so is the fortieth enquiry.
  const gone = new Set(s.mailer.sent.map(leadOf));
  const after = rows(s);
  assert.deepEqual(after.filter((d) => !gone.has(d.lead_id)), before.filter((d) => !gone.has(d.lead_id)));
  assert.equal(after.filter((d) => d.status === 'waiting').length, 300);
  assert.equal(after.filter((d) => d.status === 'sent' && d.attempts === 2).length, 40);
  // The run after, five minutes later, sends the fortieth enquiry, and the long ones go on
  // as before, the head of the line first, three a run. They go out in the order of the two
  // sites' turns: the head of the line, the other site's enquiry, the first site's next.
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 4, waiting: 197, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.slice(40).map(leadOf), [long[1], plain[39], long[2], long[3]].map((l) => l.id));
  assert.equal(s.db.peek("SELECT count(*) AS n FROM leads WHERE site_id = 'northfield' AND announced_at IS NULL")[0].n, 0);
  assert.equal(s.mailer.sent.filter((m) => m.to === to).length, 40);
});

test('enquiries of a paragraph each behind three hundred long notices of their own site: all that fit go with the next run, the rest with the one after', async () => {
  // The same line, with enquiries as people write them, some 520 letters each, and for the
  // site the long ones are for. One long notice always goes first and takes its room, so
  // forty such enquiries do not all fit beside it: those that do go at once, in their order,
  // and the rest five minutes later. None waits for the long ones to clear.
  const long = Array.from({ length: 300 }, (_, i) => hostile(i));
  const plain = Array.from({ length: 40 }, (_, i) => ordinary(i));
  const { s, to } = await flood(long, plain, { sameSite: true });
  const sizes = counted(s);
  let room = RUN_LETTERS - sizes.get(long[0].id);
  let fit = 0;
  while (fit < 40 && sizes.get(plain[fit].id) <= room) { room -= sizes.get(plain[fit].id); fit += 1; }
  assert.ok(fit >= 30 && fit < 40, `${fit} enquiries fit beside one long notice`);
  // The run counts as waiting what it looked at and left: the rest of the enquiries, and
  // the 199 other long notices among the two hundred it read.
  const asked = s.db.counts.queries;
  assert.deepEqual(await run(s), { sent: 1 + fit, waiting: 40 - fit + 199, failed: 0, dropped: 0, moved: 0 });
  assert.equal(s.db.counts.queries - asked, 6 + 1 + fit);
  assert.deepEqual(s.mailer.sent.map(leadOf), [long[0], ...plain.slice(0, fit)].map((l) => l.id));
  assert.ok(s.mailer.sent.every((m) => m.to === to));
  s.forward(300);
  await run(s);
  assert.deepEqual(s.mailer.sent.slice(1 + fit).map(leadOf), [long[1], long[2], ...plain.slice(fit)].map((l) => l.id));
  assert.equal(s.db.peek("SELECT count(*) AS n FROM deliveries WHERE status = 'waiting' AND long = 0")[0].n, 0);
});

test('a run reads the first two hundred rows of each kind, and no further', async () => {
  // Two hundred notices of some 1,600 letters at the head of the line, behind them a notice
  // of some 700, which is a long one too, and behind that a short enquiry. The bound is the
  // letters of one of the two hundred, the notice of 700 and the enquiry together: no two of
  // the two hundred fit, and both of the others fit beside one of them.
  //   The enquiry is of the other kind, and the run sees it whatever stands before it.
  //   The notice of 700 is the 201st long one, and this run does not see it, though there
  //   is room for it. This is the limit the read-me names: among long notices, a shorter
  //   one waits its turn behind two hundred longer ones.
  const long = () => Array.from({ length: 200 }, (_, i) => lead({ message: `${String(i).padStart(4, '0')} ${'w'.repeat(1495)}`, sender: `sender-long-${String(i).padStart(5, '0')}` }));
  const middling = () => lead({ message: 'm'.repeat(600), sender: 'sender-middling-00' });
  const site = { ...joinery, limits: { per_site_hour: 1000 } };
  const probe = await waiting([long()[0], middling(), lead({ sender: 'sender-short-0000' })], {}, site);
  const [big, middle, small] = notices(probe.s).map((d) => counted(probe.s).get(d.lead_id));
  assert.ok(big > middle && middle > ORDINARY && small < ORDINARY && small < middle, `${big}, ${middle}, ${small}`);

  const leads = [...long(), middling(), lead({ sender: 'sender-short-0000' })];
  const [first, second] = leads;
  const [mid, short] = leads.slice(200);
  const { s } = await waiting(leads, { env: { RUN_LETTERS: String(big + middle + small) } }, site);
  assert.deepEqual(line(s).map((d) => d.long), [...Array.from({ length: 201 }, () => 1), 0]);
  // It counts as waiting what it looked at and passed over: 199 long ones, not 200.
  assert.deepEqual(await run(s), { sent: 2, waiting: 199, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [first.id, short.id]);
  // With one long notice gone, the notice of 700 is the 200th: the next run sees and sends it.
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 2, waiting: 198, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [first.id, short.id, second.id, mid.id]);
});

test('among ordinary notices too, a run reads the first two hundred', async () => {
  // Two hundred enquiries of a paragraph each, and behind them one of a line. The bound is
  // the letters of one paragraph and the line together: no two paragraphs fit, and the line
  // fits beside one. It is the 201st ordinary row, so this run does not see it; the next
  // one does. With the store's own bound a run takes forty of them long before that.
  const site = { ...joinery, limits: { per_site_hour: 1000 } };
  const leads = [...Array.from({ length: 200 }, (_, i) => ordinary(i)), lead({ sender: 'sender-short-0000' })];
  const probe = await waiting([leads[0], leads[200]], {}, site);
  const [paragraph, small] = notices(probe.s).map((d) => counted(probe.s).get(d.lead_id));
  assert.ok(paragraph <= ORDINARY && small < paragraph, `${paragraph}, ${small}`);
  const { s } = await waiting(leads, { env: { RUN_LETTERS: String(paragraph + 9 + small) } }, site);
  assert.deepEqual(line(s).map((d) => d.long), Array.from({ length: 201 }, () => 0));
  assert.ok([...counted(s).values()].filter((n) => n !== small).every((n) => n >= paragraph && n <= paragraph + 9));
  assert.deepEqual(await run(s), { sent: 1, waiting: 199, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [leads[0].id]);
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 2, waiting: 198, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.map(leadOf), [leads[0].id, leads[1].id, leads[200].id]);
});

test('a long notice behind ordinary ones becomes the head of the line and then goes, whatever arrives after it', async () => {
  // Ordinary notices go first, so a long one can be passed over while ordinary ones fill a
  // run. It is not left for ever: nothing that arrives later stands ahead of it in the line,
  // so once those that were ahead of it have gone it is the first notice a run comes to.
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, limits: { per_site_hour: 1000 } });
  const arrive = async (leads) => {
    s.mailer.failNext(leads.length);
    for (const one of leads) { assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201); s.forward(1); }
  };
  const early = Array.from({ length: 45 }, (_, i) => ordinary(i));
  const long = hostile(0);
  await arrive([...early, long]);
  s.forward(120);
  // Forty of the forty-five enquiries: the run is full before it comes to the long notice.
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  // Forty more enquiries arrive. The next run takes the five that were ahead of the long
  // notice and thirty-five of the new ones, and passes the long one over once more.
  const late = Array.from({ length: 40 }, (_, i) => ordinary(100 + i));
  await arrive(late);
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 40, waiting: 1, failed: 0, dropped: 0, moved: 0 });
  assert.ok(!s.mailer.sent.map(leadOf).includes(long.id));
  assert.deepEqual(s.db.peek('SELECT status, attempts FROM deliveries WHERE lead_id = ?1', long.id), [{ status: 'waiting', attempts: 1 }]);
  // Now it is the head of the line, with forty more enquiries behind it: it goes first.
  await arrive(Array.from({ length: 40 }, (_, i) => ordinary(200 + i)));
  s.forward(300);
  const had = s.mailer.sent.length;
  const third = await run(s);
  assert.equal(leadOf(s.mailer.sent[had]), long.id);
  assert.ok(third.sent > 30 && third.sent <= 40, JSON.stringify(third));
});

test('a long notice and an ordinary one that are due in the same second are taken in the order of their keys', async () => {
  // The run reads the two kinds apart and puts them in one line again. With a bound of one
  // letter it takes the first notice it comes to and no other, which shows which is first.
  for (const [longId, plainId, first] of [['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b', 'long'], ['00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000a', 'plain']]) {
    const s = await makeStore({ env: { RUN_LETTERS: '1' } });
    const a = await s.addSite('harbour-lane', joinery);
    s.mailer.failNext(2);
    for (const one of [{ ...hostile(0), id: longId }, lead({ id: plainId, sender: 'sender-plain-0000' })]) assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
    s.forward(120);
    assert.deepEqual(s.db.peek('SELECT DISTINCT next_try_at FROM deliveries').length, 1, 'both are due at the same second');
    assert.deepEqual(await run(s), { sent: 1, waiting: 1, failed: 0, dropped: 0, moved: 0 });
    assert.deepEqual(s.mailer.sent.map(leadOf), [first === 'long' ? longId : plainId]);
  }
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

test('the store counts the letters of the text a notice is built from, writes the count on the notice\'s own row, and reads no word of a lead to do it', async () => {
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
    const units = row.message.length + row.name.length + row.email.length + row.page.length + row.campaign.length + row.offers.length + row.offers_unlisted.length + row.landing.length + row.referrer.length;
    assert.ok(sizes.get(row.id) <= units && sizes.get(row.id) * 2 >= units);
  }
  // The table marks as long each notice of more than 600 letters, and no other row.
  const marks = s.db.peek('SELECT kind, letters, long FROM deliveries');
  assert.ok(marks.every((d) => d.long === (d.letters > ORDINARY ? 1 : 0)));
  assert.ok(marks.some((d) => d.long === 1) && marks.some((d) => d.kind === 'notice' && d.long === 0));
  // A download mail and a hand-over to a CRM count nothing: neither builds a notice.
  assert.deepEqual(marks.filter((d) => d.kind !== 'notice').map((d) => [d.kind, d.letters, d.long]).sort(), [...kinds.map(() => ['crm', 0, 0]), ['download', 0, 0]].sort());

  // The count's own text: every column of a lead it names is inside length().
  const text = leadLetters('l');
  const named = [...text.matchAll(/(length\()?l\.([a-z_]+)/g)];
  assert.deepEqual(named.filter(([, inLength]) => inLength).map(([, , column]) => column), ['message', 'name', 'email', 'page', 'campaign', 'offers', 'offers_unlisted', 'landing', 'referrer']);
  assert.deepEqual(named.filter(([, inLength]) => !inLength), []);
  // Every statement of the store that puts a row in line is in the one file that reads and
  // writes leads, and each names the count: the three that put a notice in line take it from
  // the lead, and the one for a download or a hand-over writes none.
  const source = (name) => fs.readFileSync(path.join(here, '..', 'src', name), 'utf8');
  const inserts = fs.readdirSync(path.join(here, '..', 'src')).flatMap((name) => [...source(name).matchAll(/INSERT INTO deliveries \(([^)]*)\)\s*SELECT ([^\n]*)/g)].map((m) => [name, m[1], m[2]]));
  assert.equal(inserts.length, 4);
  // There is no fifth of another shape, and nothing changes a count once it is written.
  const whole = fs.readdirSync(path.join(here, '..', 'src')).map(source).join('\n');
  assert.equal(whole.split('INSERT INTO deliveries').length - 1, 4);
  const sets = [...whole.matchAll(/UPDATE deliveries SET ([^`"]*?)(?: WHERE|[`"])/g)].map((m) => m[1]);
  assert.ok(sets.length >= 6, String(sets.length));
  assert.ok(sets.every((set) => !/letters|long/.test(set)), sets.join(' | '));
  assert.ok(inserts.every(([name, columns]) => name === 'site-leads.js' && /, letters$/.test(columns)));
  assert.equal(inserts.filter(([, , select]) => /'notice', a\.value, 'waiting', \?\d, \$\{leadLetters\('l'\)\} FROM /.test(select)).length, 3);
  assert.equal(inserts.filter(([, , select]) => /^\?1, \?2, \?3, \?4, \?5, \?6, \?7, 0 WHERE /.test(select)).length, 1);
  // The sending pass counts nothing itself and reads no lead to list what is due.
  assert.ok(!source('deliveries.js').includes('leadLetters'));
  // The count on a row stays true because a lead's text never changes once it is kept:
  // the store's only changes to a lead are the time somebody was told of it and the time
  // it expires.
  const changes = fs.readdirSync(path.join(here, '..', 'src')).flatMap((name) => [...source(name).matchAll(/UPDATE leads SET ([a-z_]+) = [^,]*? WHERE/g)].map((m) => m[1]));
  assert.deepEqual(changes.sort(), ['announced_at', 'announced_at', 'expires_at']);
  assert.equal(fs.readdirSync(path.join(here, '..', 'src')).reduce((n, name) => n + source(name).split('UPDATE leads').length - 1, 0), 3);
});

test('the size is right at every place a notice is put in line: with the lead, when the site\'s addresses change, and when a run moves a notice', async () => {
  const sized = (s) => s.db.peek("SELECT d.lead_id, d.target, d.status, d.letters, d.long FROM deliveries AS d WHERE d.kind = 'notice' ORDER BY d.lead_id, d.target");
  const right = (s, context) => {
    const kept = new Map(s.db.peek('SELECT * FROM leads').map((row) => [row.id, row]));
    const found = sized(s);
    for (const d of found) {
      assert.equal(d.letters, byHand(kept.get(d.lead_id)), `${context}: the notice to ${d.target}`);
      assert.equal(d.long, d.letters > ORDINARY ? 1 : 0, context);
    }
    return found;
  };
  // With the lead: one row for each of the site's addresses, each with the lead's size.
  const s = await makeStore();
  const three = ['office-0@harbourlane.example', 'office-1@harbourlane.example', 'office-2@harbourlane.example'];
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: three });
  // The long lead here carries no landing page or referring host, so that three of its notices
  // and the six short ones fit one run's letters, as the count below sets out.
  const leads = [{ ...hostile(0), landing: '', referrer: '' }, ordinary(0), lead({ message: '', sender: 'sender-empty-0000' })];
  s.mailer.failNext(9);
  for (const one of leads) assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  const first = right(s, 'with the lead');
  assert.equal(first.length, 9);
  assert.deepEqual([...new Set(first.map((d) => d.long))].sort(), [0, 1]);
  const size = new Map(first.map((d) => [d.lead_id, d.letters]));

  // The site's addresses change: the notices that wait follow, in one step with the change.
  // One address stays and two are new; the rows put in line for the new ones carry the size.
  const now = ['office-0@harbourlane.example', NEW, 'workshop-2@harbourlane.example'];
  assert.equal((await s.admin('PUT', '/sites/harbour-lane', { notify_to: now })).status, 200);
  const followed = right(s, 'after the change of addresses');
  assert.deepEqual([...new Set(followed.map((d) => d.target))].sort(), [...now].sort());
  assert.equal(followed.length, 9);
  assert.ok(followed.every((d) => d.letters === size.get(d.lead_id)));

  // A notice that slipped past such a change (here the site's row is changed behind the
  // store's back) is stopped by the run that comes to it and put in line for the addresses
  // of now. Those rows carry the size too, and the next run sends them by it.
  s.db.peek('UPDATE sites SET notify_to = ?1 WHERE id = ?2', JSON.stringify([OLD]), 'harbour-lane');
  s.forward(120);
  const moving = await run(s);
  // The run takes the first long notice, the six ordinary ones and, with the room left,
  // two more long ones: each was for an address the site no longer has.
  assert.deepEqual(moving, { sent: 0, waiting: 0, failed: 0, dropped: 0, moved: 9 });
  const moved = right(s, 'after a run moved them');
  assert.deepEqual(moved.map((d) => [d.target, d.status]), Array.from({ length: 3 }, () => [OLD, 'waiting']));
  assert.ok(moved.every((d) => d.letters === size.get(d.lead_id)));
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 3, waiting: 0, failed: 0, dropped: 0, moved: 0 });

  // Given up and put back in line: the row keeps its size.
  const t = await makeStore();
  const b = await t.addSite('harbour-lane', joinery);
  const one = hostile(5);
  t.mailer.failNext(1, { temporary: false });
  assert.equal((await t.call(b.write, 'POST', '/v1/leads', one)).status, 201);
  const failed = right(t, 'given up');
  assert.deepEqual(failed.map((d) => d.status), ['failed']);
  assert.equal((await t.admin('POST', '/retry-failed')).data.requeued, 1);
  assert.deepEqual(right(t, 'put back in line').map((d) => [d.status, d.letters]), [['waiting', failed[0].letters]]);
});

test('the table refuses a row that is put in line without its size, a notice with none, and a size on what builds no notice', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const one = lead();
  s.mailer.failNext(1);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', one)).status, 201);
  const put = (columns, values) => s.db.prepare(`INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at${columns}) VALUES ('harbour-lane', ?1, ?2, ?3, 'waiting', 0${values})`);
  // No size named: there is no default to fall back on.
  await assert.rejects(put('', '').bind(one.id, 'notice', NEW).run(), /NOT NULL constraint failed: deliveries\.letters/);
  await assert.rejects(put('', '').bind(one.id, 'download', 'audit-checklist').run(), /NOT NULL constraint failed: deliveries\.letters/);
  // A notice with no letters, or a download or a hand-over with some.
  await assert.rejects(put(', letters', ', 0').bind(one.id, 'notice', NEW).run(), /CHECK constraint failed/);
  await assert.rejects(put(', letters', ', -5').bind(one.id, 'notice', NEW).run(), /CHECK constraint failed/);
  await assert.rejects(put(', letters', ', 5').bind(one.id, 'download', 'audit-checklist').run(), /CHECK constraint failed/);
  await assert.rejects(put(', letters', ', 5').bind(one.id, 'crm', 'stand-in').run(), /CHECK constraint failed/);
  // The mark is the database's own: nothing can write it, with a row or later.
  await assert.rejects(put(', letters, long', ', 700, 0').bind(one.id, 'notice', NEW).run(), /cannot INSERT into generated column/);
  await assert.rejects(s.db.prepare('UPDATE deliveries SET long = 1').run(), /cannot UPDATE generated column/);
  // What is right is taken: a notice with its size, and a download with none.
  assert.equal((await put(', letters', ', 700').bind(one.id, 'notice', NEW).run()).meta.changes, 1);
  assert.equal((await put(', letters', ', 0').bind(one.id, 'download', 'audit-checklist').run()).meta.changes, 1);
  assert.deepEqual(s.db.peek('SELECT kind, target, letters, long FROM deliveries ORDER BY kind, target').map((d) => [d.kind, d.target, d.long]), [['download', 'audit-checklist', 0], ['notice', OLD, 0], ['notice', NEW, 1]]);
});

test('a database made from the table as it was before is not half-used: the store\'s statements are refused there, and the file run against it stops at the index', async () => {
  // The table of what has to go out as the copy before this one made it: no size on a row.
  const earlier = `CREATE TABLE IF NOT EXISTS deliveries (
    site_id TEXT NOT NULL, lead_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('notice', 'download', 'crm')),
    target TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('waiting', 'sending', 'sent', 'failed', 'skipped')),
    attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL, claimed_at INTEGER, done_at INTEGER,
    reference TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (site_id, lead_id, kind, target)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries (status, next_try_at);`;
  const db = d1Standin();
  await db.exec(earlier);
  await assert.rejects(db.exec(schema), /no such column: long/);
  // And the store's own statements would be refused there, not half-done: the one that
  // puts a notice in line, the timer's list of what is due, and the overview's.
  assert.throws(() => db.peek("INSERT INTO deliveries (site_id, lead_id, kind, target, status, next_try_at, letters) VALUES ('s', 'l', 'notice', 't', 'waiting', 0, 5)"), /no column named letters/);
  assert.throws(() => db.peek("SELECT d.site_id, d.lead_id, d.kind, d.target, d.attempts, d.letters, d.long, d.next_try_at FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = ?2 AND d.next_try_at <= ?1 ORDER BY d.next_try_at, d.site_id, d.lead_id, d.kind, d.target LIMIT ?3", 0, 0, 200), /no such column: d\.letters/);
  assert.throws(() => db.peek("SELECT min(next_try_at) AS t FROM deliveries WHERE status = 'waiting' AND long = 0"), /no such column: long/);
  db.close();
});

test('the timer\'s two lists of what is due are read site by site, each by the index, in its order, and no lead is read to make them', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const caught = new Set();
  const asked = [];
  const prepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { asked.push(sql); if (/ FROM deliveries AS d WHERE d\.status = 'waiting'/.test(sql)) caught.add(sql); return prepare(sql); };
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  // The pass right after a lead is kept asks as it did before there was a bound.
  assert.equal(caught.size, 0);
  assert.ok(asked.includes("SELECT site_id, lead_id, kind, target, attempts FROM deliveries WHERE site_id = ?1 AND lead_id = ?2 AND status = 'waiting' AND next_try_at <= ?3 ORDER BY kind, target LIMIT ?4"));
  // A notice waits for the timer, so that the run reads a head too.
  s.mailer.failNext(1);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  s.forward(120);
  asked.length = 0;
  caught.clear();
  await s.tick();
  s.db.prepare = prepare;
  // Two texts: the sites that have something due, asked for each kind; and the head of one
  // site's line, asked for each site and kind that has something due.
  const sites = "SELECT id, first FROM (SELECT s.id AS id, (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = ?2 AND d.site_id = s.id) AS first FROM sites AS s) WHERE first <= ?1 ORDER BY first, id LIMIT ?3";
  const head = "SELECT d.site_id, d.lead_id, d.kind, d.target, d.attempts, d.letters, d.long, d.next_try_at FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = ?2 AND d.site_id = ?3 AND d.next_try_at <= ?1 ORDER BY d.next_try_at, d.lead_id, d.kind, d.target LIMIT ?4";
  assert.deepEqual([...caught].sort(), [head, sites].sort(), 'the timer\'s');
  assert.equal(asked.filter((text) => text === sites).length, 2);
  assert.equal(asked.filter((text) => text === head).length, 1, 'one site, with ordinary rows due only');
  for (const long of [0, 1]) {
    // The head of a site's line by its own index and nothing else: no sorting of what was
    // found, no reading of every row, and no lead.
    assert.deepEqual(s.db.peek(`EXPLAIN QUERY PLAN ${head}`, 0, long, 'harbour-lane', 200).map((r) => r.detail), ['SEARCH d USING INDEX deliveries_due_by_site (status=? AND long=? AND site_id=? AND next_try_at<?)']);
    // The sites: each one look into the index at the head of its own line. What is sorted is
    // the list of sites, one row for each.
    const plan = s.db.peek(`EXPLAIN QUERY PLAN ${sites}`, 0, long, 40).map((r) => r.detail);
    assert.equal(plan[0], 'SCAN s USING COVERING INDEX sqlite_autoindex_sites_1');
    assert.deepEqual(plan.filter((d) => / d /.test(d)), plan.filter((d) => d === 'SEARCH d USING INDEX deliveries_due_by_site (status=? AND long=? AND site_id=?)'));
    assert.ok(plan.filter((d) => / d /.test(d)).length >= 1);
    assert.deepEqual(plan.filter((d) => /SCAN/.test(d)), ['SCAN s USING COVERING INDEX sqlite_autoindex_sites_1']);
  }
  // The other statements that find rows by their state still do so by the index.
  for (const [text, values] of [
    ["UPDATE deliveries SET status = 'waiting', claimed_at = NULL, last_error = ?2 WHERE status = 'sending' AND claimed_at < ?1", [0, '']],
    ["UPDATE deliveries SET status = 'waiting', attempts = 0, next_try_at = ?1, done_at = NULL WHERE status = 'failed'", [0]],
  ]) {
    assert.ok(asked.includes(text) || fs.readFileSync(path.join(here, '..', 'src', 'deliveries.js'), 'utf8').includes(text), text);
    assert.deepEqual(s.db.peek(`EXPLAIN QUERY PLAN ${text}`, ...values).map((r) => r.detail), ['SEARCH deliveries USING INDEX deliveries_due_by_site (status=?)']);
  }
});

test('the overview says how long the oldest waiting row has waited, whichever kind and site it is', async () => {
  const oldest = async (s) => (await s.admin('GET', '/health')).data.oldest_waiting_seconds;
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  assert.equal(await oldest(s), null);
  // A long notice waits, due in a minute; then an ordinary one, a second later; then one of
  // another site, a second after that.
  s.mailer.failNext(3);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', hostile(0))).status, 201);
  s.forward(1);
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', ordinary(0))).status, 201);
  s.forward(1);
  assert.equal((await s.call(b.write, 'POST', '/v1/leads', { ...ordinary(1), site: 'www.northfield.example' })).status, 201);
  assert.deepEqual(s.db.peek('SELECT long, site_id FROM deliveries ORDER BY next_try_at').map((d) => [d.long, d.site_id]), [[1, 'harbour-lane'], [0, 'harbour-lane'], [0, 'northfield']]);
  s.forward(158);
  assert.equal(await oldest(s), 100);
  // The long one goes; the ordinary one is now the oldest.
  s.db.peek("UPDATE deliveries SET status = 'sent' WHERE long = 1");
  assert.equal(await oldest(s), 99);
  // The first site's go too: the other site's is the oldest.
  s.db.peek("UPDATE deliveries SET status = 'sent' WHERE site_id = 'harbour-lane'");
  assert.equal(await oldest(s), 98);
  // And the long one alone.
  s.db.peek("UPDATE deliveries SET status = CASE long WHEN 1 THEN 'waiting' ELSE 'sent' END");
  assert.equal(await oldest(s), 100);
  // Each is one look into the index, two for each site.
  const sql = "SELECT min(t) AS t FROM (SELECT (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = 0 AND d.site_id = s.id) AS t FROM sites AS s UNION ALL SELECT (SELECT min(d.next_try_at) FROM deliveries AS d WHERE d.status = 'waiting' AND d.long = 1 AND d.site_id = s.id) FROM sites AS s)";
  assert.ok(fs.readFileSync(path.join(here, '..', 'src', 'deliveries.js'), 'utf8').includes(sql));
  const plan = s.db.peek(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail);
  assert.deepEqual(plan.filter((d) => / d /.test(d)), ['SEARCH d USING INDEX deliveries_due_by_site (status=? AND long=? AND site_id=?)', 'SEARCH d USING INDEX deliveries_due_by_site (status=? AND long=? AND site_id=?)']);
  assert.deepEqual(plan.filter((d) => /^SCAN/.test(d)), ['SCAN s USING COVERING INDEX sqlite_autoindex_sites_1', 'SCAN s USING COVERING INDEX sqlite_autoindex_sites_1']);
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
