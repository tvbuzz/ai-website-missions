// The Yomli inbox joined to site control (src/inbox.js), in the hosted shape
// on one machine: Yomli signs a hand-over and sends it to the front; the
// front's door keeps it and wakes the runner in the server's container; the
// runner writes the articles into the site's newest version in a work process
// (with its own time limit, inbox-seconds), keeps them as a version made by
// the inbox, and makes it live through the go-live module, on its stand-in
// for Cloudflare. A client's unpublished draft is never sent for them, and an
// article that waits for the client's yes goes live on release_articles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { handleFront, scheduledFront } from '../../front/front.js';
import { startServer } from '../src/server.js';
import { hostedOptions } from '../src/hosted.js';
import { localDatabase } from '../src/db.js';
import { folderBucket } from '../src/bucket.js';
import { memoryMailer } from '../src/mail.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck } from '../src/build.js';
import { readSite } from '../src/content.js';
import { callTool } from '../src/tools.js';
import { createWork } from '../src/work.js';
import { InputError } from '../src/input-error.js';
import { connectYomli, storePrepare, INBOX_BY } from '../src/inbox.js';
import { setHold, probeCore } from '../src/rollout.js';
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
const article = (over = {}) => ({ ...fixture, ...over });

// A Node server that hands each request to a fetch-style handler, as the
// platform would hand it to a Worker or a container.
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

// The front with the inbox's secret, the server started with its hosted
// settings, and site "north" live as version 1, connected to Yomli with key k1.
async function inboxWorld(t) {
  const dir = tmp('inbox-hosted-');
  const key = madeUpKey();
  const account = crypto.randomBytes(16).toString('hex');
  const fake = await startFakeCloudflare({ apiToken: key, accountId: account });
  const env = {
    FRONT_SECRET: secret(), INTERNAL_SECRET: secret(), INBOX_MASTER_SECRET: crypto.randomBytes(32).toString('base64url'),
    DB: await localDatabase(path.join(dir, 'd1.db')), FILES: folderBucket(path.join(dir, 'r2')),
  };
  // What the Worker leaves to waitUntil: the tests wait for it.
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  let serverUrl = null;
  const toServer = (r) => fetch(new URL(new URL(r.url).pathname + new URL(r.url).search, serverUrl), { method: r.method, headers: r.headers, body: r.body, redirect: 'manual', duplex: 'half' });
  const front = await serve((request) => handleFront(request, env, { toServer, toChecker: null, ctx }));
  const logs = [];
  const options = await hostedOptions({
    PUBLIC_URL: front.url, FRONT_SECRET: env.FRONT_SECRET, INTERNAL_URL: front.url, INTERNAL_SECRET: env.INTERNAL_SECRET,
    CLOUDFLARE_ACCOUNT_ID: account, WORKERS_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key,
  }, { mailer: memoryMailer(), apiBase: fake.apiBase, publisherFetch: localOnlyFetch, sleep: noWait });
  const server = await startServer({ dataDir: path.join(dir, 'container'), ...options, check: buildOnlyCheck, host: '127.0.0.1', log: (e) => logs.push(e) });
  serverUrl = `http://127.0.0.1:${server.port}`;
  const store = await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
  await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  await connectYomli(server, 'north', ['k1']);
  const yomliSecret = await siteSecret(env.INBOX_MASTER_SECRET, 'north', 'k1');
  t.after(async () => { await server.close(); await front.close(); await fake.close(); env.DB.close(); rm(dir); });
  // Every wake and run under way, ended.
  const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); await server.inbox.idle(); };
  const send = async (articles) => { const r = await handOver({ url: front.url, site: 'north', keyId: 'k1', secret: yomliSecret, articles }); await settle(); return r; };
  const livePage = async (p) => { const r = await fake.siteFetch(`${await server.publisher.liveUrl('north')}${p.replace(/^\//, '')}`); return { status: r.status, text: await r.text() }; };
  const postPath = () => readSite(store, store.head()).posts.find((p) => p.slug === SLUG)?.path;
  const by = { account: 'acct-north', assistant: { name: 'Test assistant' } };
  const call = (name, args = {}) => callTool(name, args, { store, env: server.env, by });
  return { env, fake, front, server, store, logs, send, settle, livePage, postPath, call, ctx, toServer, yomliSecret };
}

test('an article Yomli sends goes live on the client\'s site with nobody running a command: a version made by the inbox, built in a work process, made live by the go-live module', async (t) => {
  const w = await inboxWorld(t);
  const answer = await w.send([article()]);
  assert.equal(answer.status, 202, JSON.stringify(answer.body));
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'live']]);
  assert.equal(job.result.published.version, 2);
  // The draft has a new version, named as the inbox's in its history, and it is live.
  assert.equal(w.store.head(), 2);
  const v2 = w.store.version(2);
  assert.equal(v2.tool, 'yomli');
  assert.deepEqual(v2.by, INBOX_BY);
  assert.match(v2.summary, /^Yomli: 1 article written in/);
  assert.ok(v2.changed.some((c) => c.path === `content/articles/${SLUG}.md`), JSON.stringify(v2.changed));
  assert.equal(w.store.live().version, 2);
  assert.equal(w.store.live().how, 'yomli');
  assert.equal(w.store.preview(2).check.kind, 'build-only');
  const page = await w.livePage(w.postPath());
  assert.equal(page.status, 200);
  assert.match(page.text, /What a smart meter cannot tell you/);
  // The same hand-over again changes nothing: no new version, nothing sent.
  const again = await w.send([article()]);
  assert.equal(again.status, 200);
  assert.equal(again.body.same, true);
  assert.equal(w.store.head(), 2);
  // Nothing in the job's result names a folder of the container.
  assert.doesNotMatch(JSON.stringify(job.result), /\/(tmp|home|root|var)\//);
});

test('a draft with changes the client has not published is never sent for them: the article goes into the draft and waits for their next publish', async (t) => {
  const w = await inboxWorld(t);
  const edited = await w.call('edit_page', { path: '/about/', eyebrow: 'Not yet for visitors' });
  assert.equal(edited.isError, undefined, JSON.stringify(edited));
  assert.equal(w.store.head(), 2);
  const answer = await w.send([article()]);
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.match(job.result.note, /not published, so nothing was sent/);
  assert.equal(job.result.published, undefined);
  // The article is in the draft, above the client's change; the live site is as it was.
  assert.equal(w.store.head(), 3);
  assert.equal(w.store.version(3).tool, 'yomli');
  assert.equal(w.store.live().version, 1);
  assert.equal((await w.livePage(w.postPath())).status, 404);
  assert.doesNotMatch((await w.livePage('/about/')).text, /Not yet for visitors/);
  // The client's own publish takes both out.
  await goLive({ store: w.store, publisher: w.server.publisher, check: buildOnlyCheck });
  assert.equal(w.store.live().version, 3);
  assert.match((await w.livePage(w.postPath())).text, /What a smart meter cannot tell you/);
  assert.match((await w.livePage('/about/')).text, /Not yet for visitors/);
});

// The client takes a version back while the inbox's own version is going up:
// what is live has changed since the inbox's hold check, so the inbox does not
// make its version live over the client's choice. Its articles stay in its own
// version, and go live only with a version the client publishes that holds them.
test('a take-back the client makes while the inbox uploads stands: the inbox does not make its version live over it', async (t) => {
  const w = await inboxWorld(t);
  const edited = await w.call('edit_page', { path: '/about/', eyebrow: 'A line the client later regrets' });
  assert.equal(edited.isError, undefined, JSON.stringify(edited));
  await goLive({ store: w.store, publisher: w.server.publisher, check: buildOnlyCheck });
  assert.equal(w.store.live().version, 2);
  // While the inbox's version is being put up, the client takes 2 back to 1.
  const pub = w.server.publisher;
  const realPreview = pub.preview.bind(pub);
  let undoCall = null;
  pub.preview = async (site, version, dir) => {
    if (w.store.version(version)?.tool === 'yomli' && !undoCall) {
      undoCall = w.call('undo', { to_version: 1, make_live: true });
      await new Promise((r) => setTimeout(r, 200));
    }
    return realPreview(site, version, dir);
  };
  const answer = await w.send([article()]);
  const undone = await undoCall;
  assert.ok(undoCall, 'the client\'s take-back ran during the upload');
  assert.equal(undone.isError, undefined, JSON.stringify(undone));
  assert.match(undone.content[0].text, /back to the content of version 1/);
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(job.result.published, undefined, JSON.stringify(job.result));
  assert.match(job.result.note, /changed while the articles were being sent/);
  assert.match(job.result.note, /version 3/);
  // What is live is the client's take-back, not the inbox's version.
  const live = w.store.live();
  assert.notEqual(live.how, 'yomli', JSON.stringify(live));
  assert.equal(w.store.version(3).tool, 'yomli');
  assert.notEqual(live.version, 3);
  assert.doesNotMatch((await w.livePage('/about/')).text, /A line the client later regrets/);
  // Nothing is left for a later hand-over to send on the client's behalf.
  assert.equal((await sendState(w.env.DB, 'north')).pending, false);
  // A newer hand-over goes live on top of what the client chose, and keeps their take-back.
  const next = await w.send([article({ id: '9002', title: 'A second note', slug: 'a-second-note' })]);
  const later = await jobOf(w.env.DB, next.body.receipt);
  assert.equal(later.state, 'done', JSON.stringify(later));
  assert.ok(later.result.published, JSON.stringify(later.result));
  assert.equal(w.store.live().how, 'yomli');
  assert.doesNotMatch((await w.livePage('/about/')).text, /A line the client later regrets/);
});

test('an article that waits for the client\'s yes is listed by get_site and goes live on release_articles, through the database route that refuses the word "release" in a statement', async (t) => {
  const w = await inboxWorld(t);
  // The studio sets the site to ask its client first, and that is published.
  const settings = JSON.parse(w.store.readText(1, 'site.json'));
  settings.yomli.publish = 'after_approval';
  await w.store.commit({ base: 1, changes: [{ path: 'site.json', data: `${JSON.stringify(settings, null, 2)}\n` }], by: { account: 'acct-north', assistant: { name: 'studio setup' } }, tool: 'studio', summary: 'Articles from Yomli wait for the client' });
  await goLive({ store: w.store, publisher: w.server.publisher, check: buildOnlyCheck });
  const answer = await w.send([article()]);
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.deepEqual(job.result.articles.map((a) => a.state), ['held']);
  assert.match(job.result.note, /nothing new went live/);
  assert.equal(w.store.live().version, 2);
  const site = await w.call('get_site');
  const waiting = site.structuredContent.waiting_articles;
  assert.deepEqual(waiting.map((a) => [a.id, a.waits_for]), [['9001', 'the client\'s yes (release_articles)']]);
  // An id that does not wait is refused, and nothing is written.
  const wrong = await w.call('release_articles', { ids: ['4242'] });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /No article waits with the id "4242"/);
  // The client's yes.
  const yes = await w.call('release_articles', { ids: ['9001'] });
  assert.equal(yes.isError, undefined, JSON.stringify(yes));
  await w.settle();
  const released = await jobOf(w.env.DB, yes.structuredContent.receipt);
  assert.equal(released.state, 'done', JSON.stringify(released));
  assert.deepEqual(released.result.articles.map((a) => [a.id, a.state]), [['9001', 'live']]);
  assert.equal(w.store.live().version, w.store.head());
  assert.match((await w.livePage(w.postPath())).text, /What a smart meter cannot tell you/);
  assert.equal((await w.call('get_site')).structuredContent.waiting_articles, undefined);
});

test('only the front reaches the runner\'s door: a wake from outside is not found, and the server takes nothing that did not come through the front', async (t) => {
  const w = await inboxWorld(t);
  const outside = await fetch(`${w.front.url}/_internal/inbox/run`, { method: 'POST', headers: { authorization: `Bearer ${w.env.INTERNAL_SECRET.slice(1)}x` } });
  assert.equal(outside.status, 404);
  const direct = await fetch(`http://127.0.0.1:${w.server.port}/_internal/inbox/run`, { method: 'POST', headers: { authorization: `Bearer ${w.env.INTERNAL_SECRET}` } });
  assert.equal(direct.status, 403);
  // Through the front's own way, with its headers, the wake is taken.
  const wake = await w.toServer(new Request('https://container.internal/_internal/inbox/run', { method: 'POST', headers: { authorization: `Bearer ${w.env.INTERNAL_SECRET}`, 'x-front-secret': w.env.FRONT_SECRET } }));
  assert.equal(wake.status, 202);
  await w.settle();
  // The timer wakes the runner only when a job is due: none is, so no wake goes out.
  let wakes = 0;
  const ctx = { pending: [], waitUntil(p) { this.pending.push(p); } };
  scheduledFront({}, w.env, ctx, { toServer: async (r) => { wakes += 1; return w.toServer(r); } });
  await Promise.all(ctx.pending);
  assert.equal(wakes, 0);
  // A hand-over signed with a key the site does not take is refused at the front.
  const other = await handOver({ url: w.front.url, site: 'north', keyId: 'k2', secret: await siteSecret(w.env.INBOX_MASTER_SECRET, 'north', 'k2'), articles: [article()] });
  assert.equal(other.status, 401);
  assert.equal(w.store.head(), 1);
});

test('the inbox\'s job in the work process has a time limit of its own, inbox-seconds, which a job that runs past it does not outlive', async (t) => {
  // storePrepare asks the work process for inbox-seconds, not work-seconds.
  const asked = [];
  const work = { limits: { inboxSeconds: 77 }, run: async (site, job, options) => { asked.push({ site, kind: job.kind, ...options }); return { ok: true, lasting: 'stop here', dir: tmp('inbox-asked-') }; } };
  const sites = { open: async () => ({ head: () => 1, dir: '/nowhere', live: () => null }) };
  await assert.rejects(storePrepare({ sites, work })({ site: 'north', kind: 'import' }, { data: {}, pendingBefore: false }), /stop here/);
  assert.deepEqual(asked, [{ site: 'north', kind: 'inbox', keep: true, lifeSeconds: 77 }]);

  // A job that runs past its limit is ended, and the log names inbox-seconds.
  const dir = tmp('inbox-limit-');
  t.after(() => rm(dir));
  const logs = [];
  const runner = createWork({ root: path.join(dir, 'work'), log: (e) => logs.push(e) });
  t.after(() => runner.close());
  const server = await startServer({ dataDir: path.join(dir, 'data'), check: buildOnlyCheck, mailer: memoryMailer() });
  t.after(() => server.close());
  const store = await seedSite(server, { id: 'north', account: 'acct-north', accountName: 'Larkfield north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
  const started = Date.now();
  await assert.rejects(
    runner.run('north', { kind: 'inbox', store: store.dir, base: 1, inbox: { kind: 'import', data: { articles: [article()] }, ids: null, pendingBefore: true } }, { lifeSeconds: 0.3 }),
    (e) => e instanceof InputError,
  );
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(logs.filter((e) => e.level === 'limit').map((e) => [e.job, e.limit, e.is]), [['inbox', 'inbox-seconds', 0.3]]);
  assert.equal(runner.limits.inboxSeconds, 120);
});

// The core roll-out's hold (rollout.js) and the inbox: a build on the shared
// core the studio has held back does not go live by the inbox either. The
// article is kept in the inbox's version, which records the core it was built
// on, and the job is tried again later, as a client's publish is refused and
// tried again.
test('while the studio holds the shared core back, the inbox does not make a build on it live: the article waits in its version and the job is tried again', async (t) => {
  const w = await inboxWorld(t);
  const core = await probeCore();
  await setHold(w.server.db, { on: true, why: 'a test holds the core this server builds with', core });
  const answer = await w.send([article()]);
  assert.equal(answer.status, 202, JSON.stringify(answer.body));
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'retry', JSON.stringify(job));
  assert.match(JSON.stringify(job.result), /held back the shared core/);
  // The article is in the inbox's version, built on the held core; nothing went live.
  assert.equal(w.store.head(), 2);
  assert.equal(w.store.version(2).tool, 'yomli');
  assert.equal(w.store.preview(2)?.core?.digest, core.digest, 'the inbox\'s preview records the core it was built on');
  assert.equal(w.store.live().version, 1);
  assert.equal((await w.livePage(w.postPath())).status, 404);
});

// A site whose changes are paused (src/holds.js: its client's payments stopped) still takes
// what Yomli hands in, into its draft, and sends nothing: the live site stays as it was. Once
// the pause is lifted, the client's next publish takes the article out.
test('while a site\'s changes are paused, an article Yomli sends goes into the draft and is not sent; the live site is untouched', async (t) => {
  const w = await inboxWorld(t);
  assert.equal(await w.server.holds.set('north', 'Changes are paused while the payments are settled.'), true);
  const answer = await w.send([article()]);
  assert.equal(answer.status, 202, JSON.stringify(answer.body));
  const job = await jobOf(w.env.DB, answer.body.receipt);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.match(job.result.note, /paused while its payments are settled, so nothing was sent/);
  assert.equal(job.result.published, undefined);
  assert.equal(w.store.head(), 2, 'the article is kept in the draft, as a version of its own');
  assert.equal(w.store.version(2).tool, 'yomli');
  assert.equal(w.store.live().version, 1, 'what is live is what was live');
  assert.equal((await w.livePage(w.postPath())).status, 404);
  // Lifted: the client publishes, and the article goes out with it.
  assert.equal(await w.server.holds.clear('north'), true);
  await goLive({ store: w.store, publisher: w.server.publisher, check: buildOnlyCheck });
  assert.match((await w.livePage(w.postPath())).text, /What a smart meter cannot tell you/);
});
