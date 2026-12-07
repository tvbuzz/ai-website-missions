// Two sites ask for one host name at the same moment, each through its own server over the one
// database: one of them gets it, and the other is refused with nothing routed. Each server's
// check of the other sites' entries runs before either has written anything, so that check alone
// lets both through; what settles it is the claim on the host in the database (host_claims),
// made before Cloudflare is asked. Cloudflare's own answer to a host already attached elsewhere
// is played both ways: refused, and moved to the Worker that asks. Every name is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher } from '../src/golive.js';
import { startServer } from '../src/server.js';
import { buildOnlyCheck } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { world, tmp, rm } from './helpers.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');
const HOST = 'shared-test.example';

async function twoServers(t) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const publisherOf = (name) => ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, name, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, sleep: noWait });
  const w = await world({ publisher: publisherOf('server-one') });
  // The second server: its own folder and process state, the same database and file storage.
  const secondDir = tmp();
  const second = await startServer({ dataDir: secondDir, db: w.server.db, bucket: w.server.bucket, check: buildOnlyCheck, mailer: memoryMailer(), publisher: publisherOf('server-two') });
  t.after(async () => { await second.close(); rm(secondDir); await w.close(); await fake.close(); });
  return {
    fake, one: w.server.publisher, two: second.publisher, db: w.server.db,
    worker: async (site) => (await w.server.publisher.hostingOf(site)).worker,
    claims: async () => (await w.server.db.prepare('SELECT host, site FROM host_claims ORDER BY host').all()).results,
  };
}

for (const moves of [false, true]) {
  test(`two sites ask for one host at the same moment, Cloudflare ${moves ? 'moving' : 'refusing'} a host attached elsewhere: one site ends with it`, async (t) => {
    const s = await twoServers(t);
    s.fake.domainsMove(moves);
    // Both acts list the account's custom domains before either attaches: the race as it would
    // run on two servers. A listing waits for the other, or half a second.
    s.fake.holdDomainLists({ count: 2, ms: 500 });
    const both = await Promise.allSettled([
      s.one.attachHosts('north', [HOST, `www.${HOST}`]),
      s.two.attachHosts('south', [`www.${HOST}`, HOST]),
    ]);
    s.fake.holdDomainLists(null);
    const won = both.flatMap((r, i) => (r.status === 'fulfilled' ? [['north', 'south'][i]] : []));
    assert.equal(won.length, 1, `exactly one site gets the host: ${JSON.stringify(both.map((r) => r.status === 'fulfilled' ? r.value : String(r.reason?.message)))}`);
    const [winner] = won;
    const loser = winner === 'north' ? 'south' : 'north';
    const lost = both[winner === 'north' ? 1 : 0].reason;
    assert.match(String(lost?.message), new RegExp(`(is held for|is routed to) the site "${winner}" in our records\\. Nothing was routed`));
    assert.deepEqual(await s.claims(), [{ host: HOST, site: winner }, { host: `www.${HOST}`, site: winner }]);
    assert.deepEqual(s.fake.hostsOf(await s.worker(winner)).sort(), [HOST, `www.${HOST}`]);
    assert.deepEqual(s.fake.hostsOf(await s.worker(loser)), [], 'nothing reached Cloudflare for the other site');
    assert.deepEqual((await s.one.hostingOf(loser)).hosts ?? [], []);
    // Asked again, on either server, the other site is still refused; the winner may ask again.
    await assert.rejects((loser === 'north' ? s.one : s.two).attachHosts(loser, [HOST]), /routed to the site|held for the site/);
    assert.deepEqual((await (winner === 'north' ? s.two : s.one).attachHosts(winner, [HOST])).hosts, [HOST]);
  });
}

test('after a failed attach, a claim stays on a host Cloudflare routes to the site, and goes on the rest', async (t) => {
  const s = await twoServers(t);
  s.fake.refuseZone('elsewhere-test.example');
  // The go-live module attaches one host after another: the first is routed to north's Worker,
  // the second refused.
  await assert.rejects(s.one.attachHosts('north', ['www.north-own-test.example', 'www.elsewhere-test.example']));
  assert.deepEqual(s.fake.hostsOf(await s.worker('north')), ['www.north-own-test.example'], 'Cloudflare routes the first host to north');
  assert.deepEqual(await s.claims(), [{ host: 'www.north-own-test.example', site: 'north' }], 'the refused host is not held for north');
  // So another site asking for the routed host is refused by our records, not only by Cloudflare.
  await assert.rejects(s.two.attachHosts('south', ['www.north-own-test.example']), /"www\.north-own-test\.example" is held for the site "north" in our records\. Nothing was routed/);
  assert.deepEqual(s.fake.hostsOf(await s.worker('south')), []);
  // North, asking again for what Cloudflare takes, gets it.
  assert.deepEqual((await s.one.attachHosts('north', ['www.north-own-test.example'])).hosts, ['www.north-own-test.example']);
});

test('a failed attach that routed nothing leaves no claim, and a host a site no longer asks for is given up', async (t) => {
  const s = await twoServers(t);
  s.fake.refuseZone('refused-test.example');
  await assert.rejects(s.one.attachHosts('north', ['refused-test.example']));
  assert.deepEqual(await s.claims(), [], 'nothing is held for nothing');
  // North had another host claimed (its act was cut short, say); asking without it gives it up.
  await s.db.prepare('INSERT INTO host_claims (host, site, at) VALUES (?, ?, ?)').bind('dropped-test.example', 'north', '2026-12-07T10:00:00.000Z').run();
  assert.deepEqual((await s.one.attachHosts('north', ['www.north-test.example'])).hosts, ['www.north-test.example']);
  assert.deepEqual(await s.claims(), [{ host: 'www.north-test.example', site: 'north' }]);
  assert.deepEqual((await s.two.attachHosts('south', ['dropped-test.example'])).hosts, ['dropped-test.example']);
});

test('a refused claim takes back the claims the same act made, as nothing was asked of Cloudflare', async (t) => {
  const s = await twoServers(t);
  // North's act is under way on the other server: its claim is in, its entry not yet written.
  await s.db.prepare('INSERT INTO host_claims (host, site, at) VALUES (?, ?, ?)').bind('m-test.example', 'north', '2026-12-07T10:00:00.000Z').run();
  // South asks for a-test.example (claimed first, in order) and m-test.example (north's).
  await assert.rejects(s.two.attachHosts('south', ['m-test.example', 'a-test.example']), /"m-test\.example" is held for the site "north" in our records\. Nothing was routed/);
  assert.deepEqual(await s.claims(), [{ host: 'm-test.example', site: 'north' }], 'south\'s claim on a-test.example is taken back');
  assert.deepEqual(s.fake.hostsOf(await s.worker('south')), []);
  assert.deepEqual((await s.two.attachHosts('south', ['a-test.example'])).hosts, ['a-test.example']);
});

// A name inside or above another site's host is in that site's zone, or holds it: site control
// refuses it, also written with a final dot, and two sites claiming such a pair at once do not
// both get theirs.
test('a host inside or above another site\'s host, or its name with a final dot, is refused by name', async (t) => {
  const s = await twoServers(t);
  assert.deepEqual((await s.one.attachHosts('north', ['b-test.example', 'www.b-test.example', 'shop.c-test.example'])).hosts.length, 3);
  for (const host of ['blog.b-test.example', 'www.blog.b-test.example', 'B-TEST.example.', 'c-test.example', 'www.c-test.example']) {
    await assert.rejects(s.two.attachHosts('south', [host]), /in our records\. Nothing was routed/, host);
  }
  assert.deepEqual(s.fake.hostsOf(await s.worker('south')), []);
  assert.deepEqual((await s.two.attachHosts('south', ['other-c-test.example'])).hosts, ['other-c-test.example'], 'a name that only ends the same is not inside');
});

test('two sites claiming a domain and a name inside it at the same moment: they do not both get theirs', async (t) => {
  const s = await twoServers(t);
  s.fake.holdDomainLists({ count: 2, ms: 500 });
  const both = await Promise.allSettled([
    s.one.attachHosts('north', ['pair-test.example']),
    s.two.attachHosts('south', ['blog.pair-test.example']),
  ]);
  s.fake.holdDomainLists(null);
  const won = both.filter((r) => r.status === 'fulfilled').length;
  assert.ok(won <= 1, `at most one: ${JSON.stringify(both.map((r) => r.status === 'fulfilled' ? r.value : String(r.reason?.message)))}`);
  const claims = await s.claims();
  assert.ok(claims.length <= 1 && new Set(claims.map((c) => c.site)).size <= 1, JSON.stringify(claims));
});
