// The Yomli inbox and a client's publish on another server, over one database.
// Server A's runner sends Yomli's article: it keeps it as a version, uploads the
// build, then switches. While the build goes up, the client's assistant, on
// server B, edits the home page (on top of the inbox's version, so the article
// is in their draft too), previews and publishes. The inbox's switch is made
// only while what was live at its check is still live, as the go-live module
// reads it under the site's lease over all servers; so neither the client's
// publish nor the article is lost. With logged: false, B's entry in the site's
// log has not landed yet when A comes to its switch: only the go-live module
// knows of B's switch. Invented sites and articles only.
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

for (const logged of [true, false]) {
  test(`two servers: a client's publish on another server while a Yomli article goes up stays live, and the article is not lost (${logged ? 'its log entry written' : 'its log entry not yet written'})`, async (t) => {
    const w = await inboxWorld(t);
    const pub = w.server.publisher;
    const realPreview = pub.preview.bind(pub);
    let V = null;
    // Server B, played in this process: the inbox's upload (its version, from
    // the inbox) is under way when the client edits, previews and publishes.
    // B's publish is the go-live module's switch, then the site's log entry,
    // as the publish tool makes them; with logged: false the entry lands only
    // after the inbox's run.
    pub.preview = async (site, n, outDir) => {
      if (V == null && site === 'north' && w.store.version(n)?.tool === 'yomli') {
        V = -1;
        const edited = await w.call('edit_page', { path: '/', headline: HEADLINE });
        assert.equal(edited.isError, undefined, JSON.stringify(edited));
        const preview = await w.call('preview');
        assert.equal(preview.isError, undefined, JSON.stringify(preview));
        V = preview.structuredContent.version;
        assert.ok(V > n, `the client's version ${V} is made on top of the inbox's ${n}`);
        await pub.makeLive('north', V);
        if (logged) await w.store.setLive(V, { by: w.by, how: 'publish' });
        assert.match((await w.livePage('/')).text, new RegExp(HEADLINE), 'the client\'s publish went live on B');
      }
      return realPreview(site, n, outDir);
    };
    const answer = await w.send([{ ...fixture }]);
    pub.preview = realPreview;
    assert.equal(answer.status, 202, JSON.stringify(answer.body));
    assert.ok(V > 0, 'the client published while the inbox\'s build went up');
    // B's publish ends: its log entry lands, late where it had not yet.
    if (!logged) await w.store.setLive(V, { by: w.by, how: 'publish' });

    const job = await jobOf(w.env.DB, answer.body.receipt);
    assert.equal(job.state, 'done', JSON.stringify(job));
    const live = w.store.live();
    // The client's publish stands: their words are live, and the go-live
    // module serves the version the site's log names.
    assert.match((await w.livePage('/')).text, new RegExp(HEADLINE), `the client's published words stay live (receipt: ${JSON.stringify(job.result)}; the go-live module serves version ${await pub.liveVersion('north')}, the log names ${live.version} by ${live.by?.assistant?.name ?? live.by?.account})`);
    assert.equal(await pub.liveVersion('north'), V, 'the go-live module serves the client\'s version');
    assert.deepEqual([live.version, live.how], [V, 'publish'], 'the site\'s log names the client\'s publish as live');
    assert.ok(!w.store.liveLog().some((e) => e.how === 'yomli' && e.at >= w.store.liveLog().find((x) => x.version === V)?.at), 'the inbox wrote no live entry for a switch over the client\'s');
    assert.equal(job.result.published, undefined, 'the receipt does not say the inbox\'s version went live');
    // The article is not lost: the client's version holds it, and it is live
    // with it. Where the receipt says otherwise, it says so plainly: held (in
    // the client's draft) or send_again.
    const post = readSite(w.store, V).posts.find((p) => p.slug === SLUG);
    assert.ok(post, 'the client\'s version holds the article');
    // The receipt matches what is live: the article is live with the client's
    // version, and the receipt says so, also while B's log entry has not landed
    // (the go-live module's word on what is live, not the log's).
    const state = job.result.articles.find((a) => a.id === String(fixture.id))?.state;
    assert.equal((await w.livePage(post.path)).status, 200, 'the article is on the live site');
    assert.equal(state, 'live', `the receipt says what is live: ${JSON.stringify(job.result)}`);
    // Nothing of this job is left for a later one to send over the client's choice.
    assert.equal((await sendState(w.env.DB, 'north')).pending, false);
    assert.ok(w.store.version(V - 1).tool === 'yomli' && w.store.version(V - 1).by.account === INBOX_BY.account);
  });
}
