// The core roll-out and a client's publish on another server, over one database. The
// roll-out's switch is made only while the build it rebuilt from is still the one live,
// as the go-live module reads it under the site's lease: a client who published on
// another server while the rebuild went up keeps their words live. (First written as a
// reviewer's probe of the fifth join, which failed there: the roll-out switched to its
// rebuild over the client's publish and reported success.) Invented sites only.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher } from '../src/golive.js';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { probeCore } from '../src/rollout.js';
import { tool, tmp, rm, SAMPLE } from './helpers.js';
import { nextCore } from './next-core.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');

// One site, alder (the sample), live as version 1 through the go-live module on its stand-in.
async function liveSite({ rollout }) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const dataDir = tmp('two-servers-');
  const server = await startServer({
    dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout,
    publisher: ({ sites, db, bucket, dataDir: d, log }) => new GoLivePublisher({ sites, db, bucket, dataDir: d, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, siteFetch: fake.siteFetch, sleep: noWait }),
  });
  const store = await seedSite(server, { id: 'alder', account: 'acct-alder', accountName: 'Larkfield alder', email: 'alder@example.test', from: SAMPLE, name: 'Larkfield alder' });
  await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  const token = (await server.auth.issueDirect({ account: 'acct-alder', site: 'alder' })).access_token;
  const home = async () => (await (await fake.siteFetch(await server.publisher.liveUrl('alder'))).text());
  return { server, token, home, close: async () => { await server.close(); await fake.close(); rm(dataDir); } };
}

// Server A runs the roll-out; the client's assistant is on server B. The client previewed
// their edit before the pass; while A uploads its rebuild, the client says "publish" and B
// makes their version live. With logged: false, B's entry in the site's log has not landed
// yet when A comes to its switch: only the go-live module knows of B's switch.
for (const logged of [true, false]) {
  test(`two servers: a client's publish on another server while the roll-out uploads stays live (${logged ? 'its log entry written' : 'its log entry not yet written'})`, async () => {
    const next = nextCore({ stricter: false });
    const core = await probeCore(next.coreDir);
    const w = await liveSite({ rollout: { core, check: next.buildCheck } });
    try {
      const { server } = w;
      const edit = await tool(server, w.token, 'edit_page', { path: '/', headline: 'Energy audits, booked this week' });
      assert.equal(edit.isError, false, edit.said);
      const preview = await tool(server, w.token, 'preview');
      assert.equal(preview.isError, false, preview.said);
      const V = preview.data.version;

      const pub = server.publisher;
      const realPreview = pub.preview.bind(pub);
      let published = false;
      pub.preview = async (site, n, dir) => {
        if (!published && site === 'alder' && n !== V) {
          published = true;
          await pub.makeLive('alder', V);
          if (logged) await (await server.sites.open('alder')).setLive(V, { by: { account: 'acct-alder', assistant: { name: 'server B' } }, how: 'publish' });
          assert.match(await w.home(), /Energy audits, booked this week/, 'the client\'s publish went live on B');
        }
        return realPreview(site, n, dir);
      };
      const { run } = await server.rollout.run();
      pub.preview = realPreview;
      assert.ok(published, 'the client published while the roll-out uploaded');
      const store = await server.sites.open('alder');
      const live = store.live();
      assert.match(await w.home(), /Energy audits, booked this week/, `the client's published words stay live (roll-out outcome: ${run.sites.alder?.outcome}; live is version ${live.version} by ${live.by?.assistant?.name ?? live.by?.account}, how ${live.how})`);
      assert.equal(run.sites.alder.outcome, 'skipped', 'the roll-out does not report the site as moved to the new core');
      assert.match(run.sites.alder.reason, /made version \d+ live while the rebuild went up/);
      assert.equal(await pub.liveVersion('alder'), V, 'the go-live module serves the client\'s version');
      if (logged) assert.deepEqual([live.version, live.how], [V, 'publish'], 'the site\'s log names the client\'s publish as live, not the roll-out');
      else assert.notEqual(live.how, 'core_rollout', 'the roll-out wrote no live entry for a switch it did not make');
      // The history does not end on a step that never happened: a note says the update did not go live.
      const last = store.version(store.head());
      assert.match(last.summary, /did not go live: its client made version \d+ live meanwhile/);
      // The client's next publish builds on the new core: the roll-out is not lost, only deferred.
      const again = await tool(server, w.token, 'preview');
      assert.equal(again.isError, false, again.said);
    } finally { await w.close(); next.close(); }
  });
}
