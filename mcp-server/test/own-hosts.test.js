// Site control keeps which site has which host name. A host that another site's entry holds is
// never routed to a site, whatever Cloudflare shows at that moment: here a host of one site is
// taken off at Cloudflare by hand, and the other site, asking for it, is refused with nothing
// routed. Every name is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher } from '../src/golive.js';
import { world } from './helpers.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');

test('a host that our records give to another site is refused by name, and nothing is routed', async () => {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const w = await world({ publisher: ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, sleep: noWait }) });
  try {
    const pub = w.server.publisher;
    const north = (await pub.hostingOf('north')).worker;
    const south = (await pub.hostingOf('south')).worker;
    assert.deepEqual((await pub.attachHosts('north', ['www.north-test.example', 'north-test.example'])).hosts, ['www.north-test.example', 'north-test.example']);
    // Taken off at Cloudflare by hand: our records still give it to north.
    fake.detachDomain('www.north-test.example');
    await assert.rejects(pub.attachHosts('south', ['www.south-test.example', 'WWW.North-Test.example']), /"www\.north-test\.example" is routed to the site "north" in our records\. Nothing was routed/);
    assert.deepEqual(fake.hostsOf(south), [], 'nothing was routed to south, not even its own host');
    assert.deepEqual((await pub.hostingOf('south')).hosts ?? [], []);
    // South's own hosts alone go through; north gets its host back.
    assert.deepEqual((await pub.attachHosts('south', ['www.south-test.example'])).hosts, ['www.south-test.example']);
    assert.deepEqual((await pub.attachHosts('north', ['www.north-test.example'])).hosts, ['www.north-test.example']);
    assert.deepEqual(fake.hostsOf(north).sort(), ['north-test.example', 'www.north-test.example']);
  } finally { await w.close(); await fake.close(); }
});
