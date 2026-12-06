// A timed run gives each site a turn in the line.
//
// One shared store keeps every client's enquiries, and a timed run sends at most forty
// things. Before, it took the first forty of the line, whichever site they were for: while
// mail was down, a stranger who filled one client's form with short enquiries made every
// other client's enquiries wait behind them, one run, five minutes, for each forty ahead.
// Now the run reads the head of each site's line and takes them in turns: the first of every
// site, then the second of every site, and so on (fair() in deliveries.js). These tests hold:
//   - two hundred short enquiries for one client ahead of five for another: the next timed
//     run sends the five, and the places they leave go to the first client;
//   - what a run passed over is as it was, to the last column, and a run still asks the
//     database six questions and one for each thing it sends;
//   - places a site cannot use go to the others, and the head of the line still goes first;
//   - long notices take turns too, and long notices of forty sites do not hide an ordinary
//     enquiry of a forty-first;
//   - a row not due yet takes no place from one that is;
//   - and, as before the turns, a forty-first site with something due goes with the next
//     run, also behind forty sites of long notices.
// They measure no time.
// Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fair } from '../src/deliveries.js';
import { makeStore, joinery, dental, lead } from './helpers.js';

const HARBOUR = 'enquiries@harbourlane.example';
const NORTH = 'frontdesk@northfield.example';
const leadOf = (mail) => mail.key.split('/')[2];
const rows = (s) => s.db.peek('SELECT * FROM deliveries ORDER BY next_try_at, site_id, lead_id, kind, target');
const run = async (s) => (await s.admin('POST', '/maintain')).data.delivered;
let senders = 0;
const short = (over = {}) => lead({ sender: `sender-turns-${String(senders++).padStart(5, '0')}`, ...over });
const UNSEEN = '\u{200b}';
// A long notice: well over the 600 letters of an ordinary one, short of the bound.
const longOne = (over = {}) => short({ message: `${'Long enquiry '.repeat(300)}${UNSEEN} ${senders}`, ...over });

// A store whose leads all wait for the timer: the mailer fails once for each as it comes
// in, so every notice has one try behind it and is due again a minute later. The leads
// arrive a second apart, in the order given.
async function waiting(groups) {
  const s = await makeStore();
  const sites = {
    harbour: await s.addSite('harbour-lane', { ...joinery, limits: { per_site_hour: 1000 } }),
    north: await s.addSite('northfield', dental),
    third: await s.addSite('third-site', { name: 'Third Site Studio', origin: 'https://www.thirdsite.example', notify_to: ['hello@thirdsite.example'] }),
  };
  const host = { harbour: 'www.harbourlane.example', north: 'www.northfield.example', third: 'www.thirdsite.example' };
  const made = { harbour: [], north: [], third: [] };
  for (const [site, leads] of groups) {
    s.mailer.failNext(leads.length);
    for (const one of leads) {
      const sent = { ...one, site: host[site] };
      assert.equal((await s.call(sites[site].write, 'POST', '/v1/leads', sent)).status, 201, 'the store takes this lead');
      made[site].push(sent);
      s.forward(1);
    }
  }
  assert.deepEqual(s.mailer.sent, []);
  s.forward(120);
  return { s, made };
}

test('two hundred short enquiries for one client ahead of five for another: the next timed run sends the five', async () => {
  // Mail was down, and a stranger filled one client's form: two hundred short enquiries,
  // all of them ahead of five for another client.
  const { s, made } = await waiting([['harbour', Array.from({ length: 200 }, () => short())], ['north', Array.from({ length: 5 }, () => short())]]);
  const before = rows(s);
  assert.equal(before.length, 205);
  assert.ok(before.slice(0, 200).every((d) => d.site_id === 'harbour-lane'), 'the premise: every row of the flood is ahead of the other client\'s');
  assert.ok(before.every((d) => d.long === 0), 'the premise: all are ordinary');

  // The timer itself, not the admin's call for the same work.
  const asked = s.db.counts.queries;
  await s.tick();
  // Forty go: the other client's five, each once, to its own address, and thirty-five of
  // the flood. The head of the line goes first, and the two sites take turns.
  assert.equal(s.mailer.sent.length, 40);
  const north = s.mailer.sent.filter((m) => m.to === NORTH);
  assert.deepEqual(north.map(leadOf), made.north.map((l) => l.id));
  assert.deepEqual(s.mailer.sent.filter((m) => m.to === HARBOUR).map(leadOf), made.harbour.slice(0, 35).map((l) => l.id));
  assert.equal(leadOf(s.mailer.sent[0]), made.harbour[0].id);
  assert.deepEqual(s.mailer.sent.slice(0, 10).map(leadOf), made.harbour.slice(0, 5).flatMap((l, i) => [l.id, made.north[i].id]));
  // It asked the database what every run asks: six questions, and one for each thing it sent.
  assert.equal(s.db.counts.queries - asked, 6 + 40);
  // What it passed over is as it was, to the last column: no try used, no place lost.
  const gone = new Set(s.mailer.sent.map(leadOf));
  const after = rows(s);
  assert.deepEqual(after.filter((d) => !gone.has(d.lead_id)), before.filter((d) => !gone.has(d.lead_id)));
  assert.equal(after.filter((d) => d.status === 'sent' && d.attempts === 2).length, 40);
  assert.equal(s.db.peek("SELECT count(*) AS n FROM leads WHERE site_id = 'northfield' AND announced_at IS NULL")[0].n, 0);
  // The flood goes on in its order, forty a run, each once.
  for (let k = 1; k <= 4; k += 1) {
    s.forward(300);
    assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  }
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 5, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.filter((m) => m.to === HARBOUR).map(leadOf), made.harbour.map((l) => l.id));
  assert.equal(new Set(s.mailer.sent.map(leadOf)).size, 205);
});

test('places that one site cannot use go to the others, and the head of the line still goes first', async () => {
  // A hundred for the first site, three for the second, thirty for the third.
  const { s, made } = await waiting([['harbour', Array.from({ length: 100 }, () => short())], ['north', Array.from({ length: 3 }, () => short())], ['third', Array.from({ length: 30 }, () => short())]]);
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  const by = (to) => s.mailer.sent.filter((m) => m.to === to).map(leadOf);
  // Three rounds of three; then the first and the third site share the rest, in turns.
  assert.deepEqual(by(NORTH), made.north.map((l) => l.id));
  assert.deepEqual(by(HARBOUR), made.harbour.slice(0, 19).map((l) => l.id));
  assert.deepEqual(by('hello@thirdsite.example'), made.third.slice(0, 18).map((l) => l.id));
  assert.equal(leadOf(s.mailer.sent[0]), made.harbour[0].id);
});

test('long notices take turns too: another site\'s long notice is not hidden behind a site\'s fifty', async () => {
  const { s, made } = await waiting([['harbour', Array.from({ length: 50 }, () => longOne())], ['north', Array.from({ length: 2 }, () => longOne())]]);
  assert.ok(s.db.peek('SELECT long FROM deliveries').every((d) => d.long === 1), 'the premise: all are long');
  const sent = await run(s);
  // The bound lets in some of them; the head of the line goes, and the other site has its
  // turn right after it.
  assert.ok(sent.sent >= 3, `${sent.sent} long notices fit the bound`);
  assert.equal(leadOf(s.mailer.sent[0]), made.harbour[0].id);
  assert.equal(leadOf(s.mailer.sent[1]), made.north[0].id);
  assert.ok(s.mailer.sent.slice(0, 4).map(leadOf).includes(made.north[1].id), 'the other site\'s second is in the second round');
});

test('a row that is not due yet is not read, and takes no place from one that is', async () => {
  // Forty for each of two sites; then thirty-nine of the second site's are put off by an
  // hour, as a failed try would put them off. Were they read, they would take turns, and
  // places, that the claim then could not use.
  const { s, made } = await waiting([['harbour', Array.from({ length: 40 }, () => short())], ['north', Array.from({ length: 40 }, () => short())]]);
  const later = Math.floor(s.time.ms / 1000) + 3600;
  const off = made.north.slice(1).map((l) => l.id);
  for (const id of off) s.db.peek('UPDATE deliveries SET next_try_at = ?1 WHERE lead_id = ?2', later, id);
  const before = rows(s);
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.deepEqual(s.mailer.sent.filter((m) => m.to === NORTH).map(leadOf), [made.north[0].id]);
  assert.deepEqual(s.mailer.sent.filter((m) => m.to === HARBOUR).map(leadOf), made.harbour.slice(0, 39).map((l) => l.id));
  const gone = new Set(s.mailer.sent.map(leadOf));
  assert.deepEqual(rows(s).filter((d) => !gone.has(d.lead_id)), before.filter((d) => !gone.has(d.lead_id)));
  // When their time comes, they go.
  s.forward(3600);
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.equal(s.mailer.sent.filter((m) => m.to === NORTH).length, 40);
});

test('fair() takes the sites in turns, the site with the oldest head first, and loses no row', () => {
  const row = (site, t, lead = `${site}-${t}`) => ({ site_id: site, lead_id: lead, kind: 'notice', target: 'x', next_try_at: t });
  const a = [row('a', 1), row('a', 2), row('a', 3), row('a', 4)];
  const b = [row('b', 5)];
  const c = [row('c', 2), row('c', 9)];
  assert.deepEqual(fair([b, a, [], c]).map((d) => d.lead_id), ['a-1', 'c-2', 'b-5', 'a-2', 'c-9', 'a-3', 'a-4']);
  // Two heads due in the same second: by the site's key.
  assert.deepEqual(fair([[row('z', 1)], [row('m', 1)]]).map((d) => d.site_id), ['m', 'z']);
  assert.deepEqual(fair([]), []);
});

// Forty-one more sites, each with its own address. They arrive in the order given.
async function manySites(count) {
  const s = await makeStore();
  const sites = [];
  for (let i = 0; i < count; i += 1) {
    const id = `site-${String(i).padStart(2, '0')}`;
    sites.push({ id, host: `www.${id}.example`, to: `desk@${id}.example`, ...(await s.addSite(id, { name: `Studio ${i}`, origin: `https://www.${id}.example`, notify_to: [`desk@${id}.example`] })) });
  }
  return { s, sites };
}

test('a guard, which held before the turns too: a forty-first site with something due goes with the next run, and long notices of forty sites do not hide an ordinary enquiry of another', async () => {
  // Forty-one sites, each with one short enquiry waiting: a run has forty places.
  {
    // They arrive last site first, so the order of their names is not the order of the line.
    const { s, sites } = await manySites(41);
    const arrived = [...sites].reverse();
    s.mailer.failNext(41);
    for (const site of arrived) { assert.equal((await s.call(site.write, 'POST', '/v1/leads', short({ site: site.host }))).status, 201); s.forward(1); }
    s.forward(120);
    const asked = s.db.counts.queries;
    await s.tick();
    assert.equal(s.db.counts.queries - asked, 6 + 40);
    // The forty whose enquiries have waited longest; the site whose enquiry came last waits a run.
    assert.deepEqual(s.mailer.sent.map((m) => m.to), arrived.slice(0, 40).map((x) => x.to));
    s.forward(300);
    assert.deepEqual(await run(s), { sent: 1, waiting: 0, failed: 0, dropped: 0, moved: 0 });
    assert.equal(s.mailer.sent[40].to, arrived[40].to);
  }
  // Forty sites each with a long notice waiting, and behind them a forty-first site with an
  // ordinary enquiry. The sites are found for each kind apart, so the enquiry is read and
  // goes with the next run, beside the long notice at the head of the line.
  {
    const { s, sites } = await manySites(41);
    s.mailer.failNext(41);
    for (const site of sites.slice(0, 40)) { assert.equal((await s.call(site.write, 'POST', '/v1/leads', longOne({ site: site.host }))).status, 201); s.forward(1); }
    assert.equal((await s.call(sites[40].write, 'POST', '/v1/leads', short({ site: sites[40].host }))).status, 201);
    s.forward(120);
    assert.deepEqual(s.db.peek('SELECT long, count(*) AS n FROM deliveries GROUP BY long ORDER BY long').map((d) => [d.long, d.n]), [[0, 1], [1, 40]]);
    await run(s);
    assert.equal(s.mailer.sent[0].to, sites[0].to);
    assert.ok(s.mailer.sent.some((m) => m.to === sites[40].to), 'the ordinary enquiry of the forty-first site went');
  }
});

test('a run reads about two hundred rows of each kind however many sites wait: ten sites, one with a hundred, send twenty-nine', async () => {
  const { s, sites } = await manySites(10);
  const first = { ...joinery, limits: { per_site_hour: 1000 } };
  assert.equal((await s.admin('PUT', '/sites/site-00', { ...first, name: 'Studio 0', origin: 'https://www.site-00.example', notify_to: ['desk@site-00.example'] })).status, 200);
  s.mailer.failNext(109);
  for (let i = 0; i < 100; i += 1) { assert.equal((await s.call(sites[0].write, 'POST', '/v1/leads', short({ site: sites[0].host }))).status, 201); s.forward(1); }
  for (const site of sites.slice(1)) { assert.equal((await s.call(site.write, 'POST', '/v1/leads', short({ site: site.host }))).status, 201); s.forward(1); }
  s.forward(120);
  // Twenty of the first site's are read, and every other site's one: all of them go.
  assert.deepEqual(await run(s), { sent: 29, waiting: 0, failed: 0, dropped: 0, moved: 0 });
  assert.equal(s.mailer.sent.filter((m) => m.to === sites[0].to).length, 20);
  assert.deepEqual(sites.slice(1).map((x) => s.mailer.sent.filter((m) => m.to === x.to).length), Array.from({ length: 9 }, () => 1));
  // The flooded site alone catches up, two hundred deep, forty a run.
  s.forward(300);
  assert.deepEqual(await run(s), { sent: 40, waiting: 0, failed: 0, dropped: 0, moved: 0 });
});
