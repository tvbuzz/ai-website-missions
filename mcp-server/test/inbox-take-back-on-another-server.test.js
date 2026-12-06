// The Yomli inbox on server A, and the client on server B, over one database
// and one file storage. B is a second set of sites (its own copies), as a
// second container has: A's copy of the site, opened before B's change, does
// not know of it until it is read afresh. Server A's runner sends Yomli's
// article: it keeps it as a version, uploads the build, then switches.
//   A take-back of the draft on B (before, or during A's switch): the article
//   goes live, and must stay in the client's draft (put back into it as a
//   version of its own), or the receipt says to send it again.
//   A publish on B whose log entry lands late: B publishes the draft, which
//   holds the article, so it is live; only the go-live module knows of B's
//   switch when A comes to its own. The receipt must say live, as it is.
// In each case the receipt matches what is live and what the draft holds.
// Invented sites and articles only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { handleFront } from '../../front/front.js';
import { startServer } from '../src/server.js';
import { hostedOptions } from '../src/hosted.js';
import { localDatabase } from '../src/db.js';
import { Sites } from '../src/store.js';
import { folderBucket } from '../src/bucket.js';
import { memoryMailer } from '../src/mail.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck } from '../src/build.js';
import { readSite } from '../src/content.js';
import { callTool } from '../src/tools.js';
import { connectYomli, INBOX_BY } from '../src/inbox.js';
import { siteSecret } from '../../inbox/src/sign.js';
import { handOver } from '../../inbox/src/send.js';
import { jobOf, sendState } from '../../inbox/src/queue.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { tmp, rm, SAMPLE } from './helpers.js';

const secret = () => crypto.randomBytes(24).toString('base64url');
const here = path.dirname(new URL(import.meta.url).pathname);
const fixture = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'test', 'fixtures', 'yomli', 'articles.json'), 'utf8')).articles[0];
const SLUG = 'what-a-smart-meter-cannot-tell-you';
const HEADLINE = 'Energy audits, booked this week';

async function serve(handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const headers = new Headers(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
      headers.set('cf-connecting-ip', '198.51.100.7');
      const response = await handler(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: hasBody ? req : undefined, duplex: 'half' }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) { res.writeHead(500).end(String(e?.stack || e)); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// The front with the inbox's secret, the server with its hosted settings (the
// go-live module on its stand-in for Cloudflare), and site "north" live as
// version 1, connected to Yomli.
async function inboxWorld(t) {
  const dir = tmp('inbox-two-servers-');
  const key = madeUpKey();
  const account = crypto.randomBytes(16).toString('hex');
  const fake = await startFakeCloudflare({ apiToken: key, accountId: account });
  const env = {
    FRONT_SECRET: secret(), INTERNAL_SECRET: secret(), INBOX_MASTER_SECRET: crypto.randomBytes(32).toString('base64url'),
    DB: await localDatabase(path.join(dir, 'd1.db')), FILES: folderBucket(path.join(dir, 'r2')),
  };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  let serverUrl = null;
  const toServer = (r) => fetch(new URL(new URL(r.url).pathname + new URL(r.url).search, serverUrl), { method: r.method, headers: r.headers, body: r.body, redirect: 'manual', duplex: 'half' });
  const front = await serve((request) => handleFront(request, env, { toServer, toChecker: null, ctx }));
  const options = await hostedOptions({
    PUBLIC_URL: front.url, FRONT_SECRET: env.FRONT_SECRET, INTERNAL_URL: front.url, INTERNAL_SECRET: env.INTERNAL_SECRET,
    CLOUDFLARE_ACCOUNT_ID: account, WORKERS_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key,
  }, { mailer: memoryMailer(), apiBase: fake.apiBase, publisherFetch: localOnlyFetch, sleep: noWait });
  const server = await startServer({ dataDir: path.join(dir, 'container'), ...options, check: buildOnlyCheck, host: '127.0.0.1', log: () => {} });
  serverUrl = `http://127.0.0.1:${server.port}`;
  const store = await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
  await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  await connectYomli(server, 'north', ['k1']);
  const yomliSecret = await siteSecret(env.INBOX_MASTER_SECRET, 'north', 'k1');
  t.after(async () => { await server.close(); await front.close(); await fake.close(); env.DB.close(); rm(dir); });
  const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); await server.inbox.idle(); };
  const send = async (articles) => { const r = await handOver({ url: front.url, site: 'north', keyId: 'k1', secret: yomliSecret, articles }); await settle(); return r; };
  const livePage = async (p) => { const r = await fake.siteFetch(`${await server.publisher.liveUrl('north')}${p.replace(/^\//, '')}`); return { status: r.status, text: await r.text() }; };
  const by = { account: 'acct-north', assistant: { name: 'server B' } };
  const call = (name, args = {}) => callTool(name, args, { store, env: server.env, by });
  return { env, server, store, send, livePage, call, by };
}


// Server B is a second copy of the sites over the same database and storage, as a
// second container has. The client, on B, takes the draft back to version 1 (undo,
// draft only), as in inbox.test.js "an article that goes live while the client takes
// back only their draft is put into the new draft too". when: 'before' does it while
// the build uploads (before server A's go-live step opens the site); 'during' does it
// while A's switch is under way (after A's go-live step opened the site).
for (const when of ['before', 'during']) {
  test(`a draft take-back on another server ${when} the inbox's switch keeps the article in the client's draft, or the receipt says to send it again`, async (t) => {
    const w = await inboxWorld(t);
    const pub = w.server.publisher;
    const dirB = tmp('server-b-');
    t.after(() => rm(dirB));
    const sitesB = new Sites({ db: w.env.DB, bucket: w.env.FILES, cache: dirB });
    let undone = null;
    const takeBackOnB = async () => {
      const storeB = await sitesB.open('north');
      const rec = await storeB.restore({ to: 1, by: { account: 'acct-north', assistant: { name: 'server B' } } });
      undone = rec.version;
    };
    const realPreview = pub.preview.bind(pub);
    const realMakeLive = pub.makeLive.bind(pub);
    if (when === 'before') {
      pub.preview = async (site, n, outDir) => {
        if (undone == null && site === 'north' && w.store.version(n)?.tool === 'yomli') await takeBackOnB();
        return realPreview(site, n, outDir);
      };
    } else {
      pub.makeLive = async (site, n, opts) => {
        if (undone == null && site === 'north' && w.store.version(n)?.tool === 'yomli') {
          await takeBackOnB();
          console.log(`# server A's copy: head ${w.store.head()}; server B's undo made version ${undone}`);
        }
        return realMakeLive(site, n, opts);
      };
    }
    const answer = await w.send([{ ...fixture }]);
    pub.preview = realPreview; pub.makeLive = realMakeLive;
    assert.equal(answer.status, 202, JSON.stringify(answer.body));
    assert.ok(undone > 0, 'the client took the draft back on B during the run');
    const job = await jobOf(w.env.DB, answer.body.receipt);
    assert.equal(job.state, 'done', JSON.stringify(job));
    const state = job.result.articles.find((a) => a.id === String(fixture.id))?.state;
    // What the database holds, read afresh as a third server would.
    const sitesC = new Sites({ db: w.env.DB, bucket: w.env.FILES, cache: tmp('server-c-') });
    const fresh = await sitesC.open('north');
    const head = fresh.head();
    const inDraft = readSite(fresh, head).posts.some((p) => p.slug === SLUG);
    console.log(`# when=${when} receipt state=${state} note=${JSON.stringify(job.result.note ?? null)} published=${JSON.stringify(job.result.published ?? null)} draft head=${head} (B's undo ${undone}) draft holds the article=${inDraft} live version=${fresh.live()?.version} by ${fresh.live()?.how}`);
    if (state === 'live' || state === 'held') assert.ok(inDraft, `the receipt says ${state}, so the client's draft (version ${head}) must hold the article, or their next publish takes it off with no word: ${JSON.stringify(job.result)}`);
    else assert.equal(state, 'send_again', JSON.stringify(job.result));
    // The receipt matches what is live: the inbox's switch was made, so the article is on the live site.
    assert.equal(state, 'live', JSON.stringify(job.result));
    const post = readSite(fresh, head).posts.find((p) => p.slug === SLUG);
    assert.equal((await w.livePage(post.path)).status, 200, 'an article the receipt calls live is on the live site');
    assert.match(job.result.note ?? '', /put back into the client's new draft/, 'the receipt says the article was put back into the client\'s draft');
  });
}

// The client publishes on B while A's build goes up: B's publish is the go-live
// module's switch to the draft's newest version (the inbox's own, which holds
// the article), then B's entry in the site's log, which lands only after A's
// run. A's switch is refused (what is live moved); the receipt must not say
// "held" for an article that is live.
test('a publish on another server whose log entry lands late: the receipt says live, as the article is', async (t) => {
  const w = await inboxWorld(t);
  const pub = w.server.publisher;
  const dirB = tmp('server-b-');
  t.after(() => rm(dirB));
  const sitesB = new Sites({ db: w.env.DB, bucket: w.env.FILES, cache: dirB });
  const realMakeLive = pub.makeLive.bind(pub);
  let V = null;
  pub.makeLive = async (site, n, opts) => {
    if (V == null && site === 'north' && w.store.version(n)?.tool === 'yomli') {
      const storeB = await sitesB.open('north');
      V = storeB.head();
      assert.equal(V, n, 'B\'s draft is at the inbox\'s version');
      await realMakeLive(site, V);
    }
    return realMakeLive(site, n, opts);
  };
  const answer = await w.send([{ ...fixture }]);
  pub.makeLive = realMakeLive;
  assert.equal(answer.status, 202, JSON.stringify(answer.body));
  assert.ok(V > 0, 'the client published on B during the run');
  // B's publish ends: its log entry lands, late.
  await (await sitesB.open('north')).setLive(V, { by: w.by, how: 'publish' });
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(await pub.liveVersion('north'), V, 'the go-live module serves the client\'s publish');
  assert.equal(job.result.published, undefined, 'the receipt does not say the inbox\'s version went live: B\'s publish did');
  const sitesC = new Sites({ db: w.env.DB, bucket: w.env.FILES, cache: tmp('server-c-') });
  const fresh = await sitesC.open('north');
  assert.ok(!fresh.liveLog().some((e) => e.how === 'yomli'), 'the inbox wrote no live entry of its own');
  const post = readSite(fresh, V).posts.find((p) => p.slug === SLUG);
  assert.ok(post, 'the published version holds the article');
  assert.equal((await w.livePage(post.path)).status, 200, 'the article is live');
  const state = job.result.articles.find((a) => a.id === String(fixture.id))?.state;
  assert.equal(state, 'live', `the receipt says what is live: ${JSON.stringify(job.result)}`);
  assert.match(job.result.note ?? '', /published a version that holds them/);
});
