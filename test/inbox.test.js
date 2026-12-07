// The inbox: Yomli hands an article over once, signed, and it is received,
// kept, written into its client's site, built and passed to the go-live module,
// with no person running a command. Cloudflare is the go-live module's local
// stand-in, and D1 and R2 are stand-ins on this machine (inbox-stand-ins.js):
// nothing is deployed, sent or created anywhere. Every article, site, name,
// account, key and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sample, tmp, root } from './helpers.js';
import { buildSite, extractJsonLd } from '../core/index.js';
import { connectPublisher } from '../publisher/src/index.js';
import { startFakeCloudflare } from '../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../publisher/test/helpers.js';
import { standInD1, standInR2, standInCtx } from './inbox-stand-ins.js';
import { siteSecret, signRequest, signedText, sha256Hex, WINDOW_SECONDS } from '../inbox/src/sign.js';
import { migrate, setSiteKeys, addRelease, jobOf, claim, fault, MOST_TRIES, BACKOFF_SECONDS, MOST_WAITING, LEASE_SECONDS } from '../inbox/src/queue.js';
import { MAX_BYTES } from '../inbox/src/receive.js';
import { inboxFetch, inboxScheduled, wakeRequest } from '../inbox/src/worker.js';
import { createWakeHandler } from '../inbox/src/server.js';
import { createRunner } from '../inbox/src/local.js';
import { folderSites } from '../inbox/src/sites.js';
import { publisherGoLive } from '../inbox/src/golive.js';
import { handOver, receiptOf } from '../inbox/src/send.js';

const ACCOUNT = '0'.repeat(32);
const SITE = 'larkfield-energy';
const DOMAIN = 'https://www.larkfield.example';
const INBOX = 'https://inbox.example';
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'test', 'fixtures', 'yomli', 'articles.json'), 'utf8')).articles[0];
const SLUG = 'what-a-smart-meter-cannot-tell-you';
const article = (over = {}) => ({ ...fixture, ...over });
const graphOf = (html) => extractJsonLd(html).map((x) => JSON.parse(x)).flatMap((x) => x['@graph'] || [x]);
const sinceEpoch = (ms) => Math.floor(ms / 1000);

// One inbox, one client site that is live already, the go-live module on its stand-in, and a runner.
async function setUp(t, { site = SITE, change, goLiveFault = 0, wrapSites = (x) => x } = {}) {
  const sitesRoot = tmp('inbox-sites');
  const stateRoot = tmp('inbox-state');
  fs.cpSync(sample, path.join(sitesRoot, site), { recursive: true });
  let clock = Date.parse('2026-12-07T08:00:00Z');
  const now = () => clock;
  const tick = (seconds) => { clock += seconds * 1000; };
  const db = await migrate(standInD1());
  const files = standInR2();
  const master = crypto.randomBytes(32).toString('base64url');
  const internal = crypto.randomBytes(32).toString('base64url');
  await setSiteKeys(db, site, ['k1'], sinceEpoch(clock));
  const secret = await siteSecret(master, site, 'k1');

  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  t.after(async () => { await fake.close(); for (const d of [sitesRoot, stateRoot]) fs.rmSync(d, { recursive: true, force: true }); });

  // The form's address comes from a build of the site, as the go-live module's settings need it.
  const first = await buildSite({ siteDir: path.join(sitesRoot, site), outDir: tmp('inbox-first'), quiet: true });
  const settingsFor = (s) => ({
    site: s, workerName: `site-${s}`, accountId: ACCOUNT, previews: true, compatibilityDate: '2026-07-01',
    handler: './worker/lead-handler.js', handlerPaths: [first.site.forms.action],
    htmlHandling: 'force-trailing-slash', notFoundHandling: '404-page', plan: 'paid',
  });
  const connect = ({ settings, stateDir }) => connectPublisher({ settings, stateDir, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, log: () => {}, sleep: noWait });
  const module = publisherGoLive({ settingsFor, stateDirFor: (s) => path.join(stateRoot, s), connect });
  // What the go-live module was asked, and a fault for the first n publishes, where a test asks for one.
  const calls = [];
  let faults = 0;
  const goLive = {
    async publish(s, build, options) {
      calls.push(`publish ${s}`);
      if (faults > 0) { faults -= 1; throw new Error('Cloudflare answered 503 (a test made it)'); }
      return module.publish(s, build, options);
    },
    async makeLive(s, version) { calls.push(`live ${s} ${version}`); return module.makeLive(s, version); },
  };

  // The site is live before Yomli sends anything: version 1, by the go-live module.
  const v1 = await goLive.publish(site, first);
  await goLive.makeLive(site, v1.version);
  fake.attachDomain(new URL(DOMAIN).host, `site-${site}`);
  calls.length = 0;
  fs.rmSync(first.out, { recursive: true, force: true });
  // What the test changes comes after: the site was live as it was.
  faults = goLiveFault;
  if (change) {
    const file = path.join(sitesRoot, site, 'site.json');
    fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2));
  }

  const logs = [];
  const runner = createRunner({ db, files, sites: wrapSites(folderSites(sitesRoot), { db, tick: (n) => { clock += n * 1000; }, now: () => sinceEpoch(clock) }), goLive, now: () => sinceEpoch(clock), log: (l) => logs.push(l) });
  const waker = createWakeHandler({ runner, secret: internal });
  const env = { DB: db, FILES: files, INBOX_MASTER_SECRET: master, INTERNAL_SECRET: internal };
  let wakes = 0;
  const toRunner = async (request) => { wakes += 1; return waker.handle(request); };
  // The Worker, as Cloudflare would run it: the answer first, then what it left to waitUntil.
  const worker = async (request) => {
    const ctx = standInCtx();
    const answer = await inboxFetch(request, env, ctx, { toRunner, now });
    await ctx.settled();
    await waker.idle();
    return answer;
  };
  const yomliFetch = (url, init) => worker(new Request(url, init));
  const send = (articles, over = {}) => handOver({ url: INBOX, site, keyId: 'k1', secret, articles, fetch: yomliFetch, now, ...over });
  const timer = async () => { const ctx = standInCtx(); inboxScheduled({}, env, ctx, { toRunner, now }); await ctx.settled(); await waker.idle(); };
  const live = async (p) => fake.siteFetch(`${DOMAIN}${p}`);
  const liveVersion = () => fake.inspect(`site-${site}`).liveVersionId;
  const jobs = async () => (await db.prepare('SELECT * FROM inbox_jobs ORDER BY received, receipt').all()).results;
  return { site, db, files, env, master, secret, internal, fake, calls, logs, runner, waker, worker, send, timer, live, liveVersion, jobs, now, tick, sitesRoot, wakes: () => wakes, yomliFetch, goLive, module };
}

test('an article handed over once is received, built and made live through the go-live module, with no person', async (t) => {
  const s = await setUp(t);
  const before = s.liveVersion();
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 404, 'the article is not on the site before');

  const answer = await s.send([article()]);
  assert.equal(answer.status, 202);
  assert.match(answer.body.receipt, /^r_[0-9a-f]{32}$/);
  assert.equal(answer.body.articles, 1);
  assert.equal(s.wakes(), 1, 'the door woke the runner itself');

  // The go-live module was asked once to put a new version up, and once to make it live.
  assert.deepEqual(s.calls, [`publish ${s.site}`, `live ${s.site} 2`]);
  assert.notEqual(s.liveVersion(), before);

  // What visitors get now: the article's page, with its schema and questions, in both feeds and the sitemap.
  const page = await s.live(`/insights/${SLUG}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<h1[^>]*>What a smart meter cannot tell you about your building<\/h1>/);
  assert.ok(!/<script>document\.title|onclick=|ads\.example\.net|javascript:/.test(html), 'what the cleaner takes out stays out');
  const types = graphOf(html).map((n) => n['@type']).flat();
  assert.ok(types.includes('BlogPosting') && types.includes('FAQPage'), `BlogPosting and FAQPage, not ${types.join(', ')}`);
  assert.match(await (await s.live('/feed.xml')).text(), new RegExp(`/insights/${SLUG}/`));
  assert.match(await (await s.live('/feed.json')).text(), new RegExp(`/insights/${SLUG}/`));
  assert.match(await (await s.live('/sitemap.xml')).text(), new RegExp(`/insights/${SLUG}/`));

  // The site's own source holds it, so the next change of the site keeps it.
  assert.ok(fs.existsSync(path.join(s.sitesRoot, s.site, 'content', 'articles', `${SLUG}.md`)));
  // The article itself is kept in the storage, and the job says what came of it.
  const [job] = await s.jobs();
  assert.equal(job.state, 'done');
  assert.ok(s.files.objects.has(job.body_key));
  const receipt = await receiptOf({ url: INBOX, site: s.site, keyId: 'k1', secret: s.secret, receipt: answer.body.receipt, fetch: s.yomliFetch, now: s.now });
  assert.equal(receipt.status, 200);
  assert.deepEqual(receipt.body, { receipt: answer.body.receipt, state: 'done', articles: [{ id: '9001', state: 'live' }], published: { version: 2 } });
});

test('the same hand-over again is the same job; a newer version of the article updates its page in place', async (t) => {
  const s = await setUp(t);
  const one = await s.send([article()]);
  s.tick(30);
  // Yomli lost the answer and sends again: a new nonce, the same body.
  const again = await s.send([article()]);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { receipt: one.body.receipt, state: 'done', same: true });
  assert.equal((await s.jobs()).length, 1);
  assert.deepEqual(s.calls, [`publish ${s.site}`, `live ${s.site} 2`], 'no second build went out');

  s.tick(3600);
  const newer = await s.send([article({ title: 'What a smart meter will never tell you', updated_at: '2026-12-06 09:00:00' })]);
  assert.equal(newer.status, 202);
  assert.deepEqual(s.calls.slice(2), [`publish ${s.site}`, `live ${s.site} 3`]);
  const html = await (await s.live(`/insights/${SLUG}/`)).text();
  assert.match(html, /<h1[^>]*>What a smart meter will never tell you<\/h1>/, 'the same address, the new words');
  const job = await jobOf(s.db, newer.body.receipt);
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'updated']]);
});

test('a request that is not signed for the site, now and once, keeps nothing, writes no job and wakes nobody', async (t) => {
  const s = await setUp(t);
  const other = await siteSecret(s.master, 'another-site', 'k1');
  const body = JSON.stringify({ articles: [article()] });
  const pathOf = `/yomli/v1/sites/${s.site}/articles`;
  const signed = async (over = {}) => {
    const headers = await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: pathOf, body, timestamp: sinceEpoch(s.now()), nonce: crypto.randomBytes(16).toString('hex'), ...over });
    return { 'content-type': 'application/json', ...headers };
  };
  const post = async (headers, sentBody = body, where = pathOf) => s.worker(new Request(`${INBOX}${where}`, { method: 'POST', headers, body: sentBody }));
  const notSigned = /not signed for this site/;

  for (const [what, answer, status, pattern] of [
    ['no signature', await post({ 'content-type': 'application/json' }), 401, notSigned],
    ['another site\'s secret', await post(await signed({ secret: other })), 401, notSigned],
    ['a key the site does not hold', await post(await signed({ keyId: 'k2', secret: await siteSecret(s.master, s.site, 'k2') })), 401, notSigned],
    ['a body changed after signing', await post(await signed(), body.replace('smart meter', 'smart metre')), 401, notSigned],
    ['signed for another path', await post(await signed({ path: '/yomli/v1/sites/another-site/articles' })), 401, notSigned],
    ['a site the inbox does not know', await post(await signed({ path: '/yomli/v1/sites/nobody-here/articles', secret: await siteSecret(s.master, 'nobody-here', 'k1') }), body, '/yomli/v1/sites/nobody-here/articles'), 401, notSigned],
    ['a time too far back', await post(await signed({ timestamp: sinceEpoch(s.now()) - WINDOW_SECONDS - 5 })), 401, /more than 300 seconds/],
    ['a time too far ahead', await post(await signed({ timestamp: sinceEpoch(s.now()) + WINDOW_SECONDS + 5 })), 401, /more than 300 seconds/],
    ['too large', await post(await signed(), 'x'.repeat(MAX_BYTES + 1)), 413, /at most/],
    ['no such route', await post(await signed(), body, `/yomli/v1/sites/${s.site}/articles/../../x`), 404, /No such route/],
  ]) {
    assert.equal(answer.status, status, what);
    assert.match((await answer.json()).error, pattern, what);
  }
  // A site's other secret, of a key it held once, stops working when the key is taken off.
  await setSiteKeys(s.db, s.site, ['k1', 'k2'], 0);
  const k2 = await siteSecret(s.master, s.site, 'k2');
  await setSiteKeys(s.db, s.site, ['k2'], 0);
  assert.equal((await post(await signed())).status, 401, 'k1 no longer opens the site');

  assert.equal((await post(await signed({ keyId: 'k2', secret: k2 }), '{"articles": []}')).status, 401, 'the signature covers the body: this one was signed for another');

  assert.equal((await s.jobs()).length, 0);
  assert.equal(s.files.objects.size, 0);
  assert.equal(s.wakes(), 0);
});

test('a replay is refused, and a signed body that is no hand-over spends its nonce and keeps nothing', async (t) => {
  const s = await setUp(t);
  const pathOf = `/yomli/v1/sites/${s.site}/articles`;
  const send = async (body, nonce) => {
    const headers = await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: pathOf, body, timestamp: sinceEpoch(s.now()), nonce });
    return s.worker(new Request(`${INBOX}${pathOf}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }));
  };
  const body = JSON.stringify([article()]);
  const nonce = 'n-0123456789abcdef';
  assert.equal((await send(body, nonce)).status, 202);
  s.tick(20);
  const replay = await send(body, nonce);
  assert.equal(replay.status, 409);
  assert.match((await replay.json()).error, /nonce was used before/);
  assert.equal((await s.jobs()).length, 1);

  for (const [bad, n] of [['{"articles": [}', 'n-not-json-000000001'], ['[]', 'n-empty-list-0000001'], ['"text"', 'n-a-string-000000001']]) {
    const answer = await send(bad, n);
    assert.equal(answer.status, 400, bad);
    assert.equal((await send(bad, n)).status, 409, `${bad}: its nonce is spent`);
  }
  assert.equal((await s.jobs()).length, 1);
  assert.equal(s.files.objects.size, 1);

  // A nonce is kept longer than a timestamp is good: one that has aged out could not be sent with a good time.
  s.tick(2 * WINDOW_SECONDS + 120);
  const aged = await send(JSON.stringify([article({ id: 9002, slug: 'another', title: 'Another invented article about meters' })]), nonce);
  assert.equal(aged.status, 202, 'after the window the nonce store forgets it; the timestamp is what stops an old request');
});

test('a site that waits for its client\'s yes holds the article, sends nothing, and takes it live on the yes', async (t) => {
  const s = await setUp(t, { change: (site) => ({ ...site, yomli: { ...site.yomli, publish: 'after_approval' } }) });
  const before = s.liveVersion();
  const answer = await s.send([article()]);
  assert.equal(answer.status, 202);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'done');
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'held']]);
  assert.equal(job.result.note, 'nothing new went live, so nothing was sent');
  assert.deepEqual(s.calls, []);
  assert.equal(s.liveVersion(), before);
  assert.ok(fs.existsSync(path.join(s.sitesRoot, s.site, 'content', 'held', `${SLUG}.md`)), 'held in the site\'s source');

  // The client's yes, as site control will give it: a release job, and a wake.
  await addRelease(s.db, { site: s.site, ids: ['9001'], now: sinceEpoch(s.now()) });
  await s.timer();
  assert.deepEqual(s.calls, [`publish ${s.site}`, `live ${s.site} 2`]);
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 200);
});

test('a fault at the go-live module is tried again later, by the timer, and the article goes live once', async (t) => {
  const s = await setUp(t, { goLiveFault: 1 });
  const answer = await s.send([article()]);
  let job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'retry');
  assert.equal(job.tries, 1);
  assert.match(job.result.fault, /503/);
  assert.equal(job.not_before, sinceEpoch(s.now()) + BACKOFF_SECONDS[0]);
  // The source was kept before the go-live, so the next try finds the article written already.
  assert.ok(fs.existsSync(path.join(s.sitesRoot, s.site, 'content', 'articles', `${SLUG}.md`)));

  const woken = s.wakes();
  await s.timer();
  assert.equal((await jobOf(s.db, answer.body.receipt)).state, 'retry', 'not before its time');
  assert.equal(s.wakes(), woken, 'the timer does not wake the container when no job is due');
  s.tick(BACKOFF_SECONDS[0]);
  await s.timer();
  job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'done');
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'unchanged']], 'written on the first try');
  assert.deepEqual(job.result.published, { version: 2 }, 'and sent on the second, all the same');
  assert.deepEqual(s.calls, [`publish ${s.site}`, `publish ${s.site}`, `live ${s.site} 2`]);
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 200);
});

test('a runner that dies mid-job leaves a lease that runs out; another runner takes the job and ends it', async (t) => {
  const s = await setUp(t);
  // The door keeps the hand-over, but its wake is lost.
  const ctx = standInCtx();
  const lost = await inboxFetch(new Request(`${INBOX}/yomli/v1/sites/${s.site}/articles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: `/yomli/v1/sites/${s.site}/articles`, body: JSON.stringify([article()]), timestamp: sinceEpoch(s.now()), nonce: 'n-lost-wake-00000001' })) },
    body: JSON.stringify([article()]),
  }), s.env, ctx, { toRunner: async () => { throw new Error('the container did not answer'); }, now: s.now });
  assert.equal(lost.status, 202, 'Yomli is answered whatever becomes of the wake');
  await ctx.settled();
  const { receipt } = await lost.json();

  // A runner takes it and dies: its lease stands, and nobody else takes the site meanwhile.
  const dead = await claim(s.db, { now: sinceEpoch(s.now()), holder: 'runner-that-died' });
  assert.equal(dead.receipt, receipt);
  await s.timer();
  assert.equal((await jobOf(s.db, receipt)).state, 'working');
  assert.deepEqual(s.calls, []);

  s.tick(15 * 60 + 1);
  await s.timer();
  const job = await jobOf(s.db, receipt);
  assert.equal(job.state, 'done');
  assert.equal(job.holder, s.runner.holder);
  assert.deepEqual(s.calls, [`publish ${s.site}`, `live ${s.site} 2`]);
  // The dead runner, if it wakes, cannot end what another ended.
  assert.equal(await fault(s.db, receipt, { holder: 'runner-that-died', now: sinceEpoch(s.now()), why: 'late' }), null);
});

test('jobs of one site are taken one at a time, oldest first; another site does not wait', async () => {
  const db = await migrate(standInD1());
  const add = (receipt, site, at) => db.prepare("INSERT INTO inbox_jobs (receipt, site, kind, body_key, body_sha, received, state, not_before) VALUES (?, ?, 'import', 'k', 's', ?, 'received', ?)").bind(receipt, site, at, at).run();
  await add('r_a1', 'site-a', 1);
  await add('r_a2', 'site-a', 2);
  await add('r_b1', 'site-b', 3);
  assert.equal((await claim(db, { now: 10, holder: 'one' })).receipt, 'r_a1');
  assert.equal((await claim(db, { now: 10, holder: 'two' })).receipt, 'r_b1', 'site-a is busy; site-b is not');
  assert.equal(await claim(db, { now: 10, holder: 'three' }), null);
});

test('an article from an account the site does not name is refused, and nothing goes out', async (t) => {
  const s = await setUp(t);
  const answer = await s.send([article({ account: 'yomli-9999' })]);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'done');
  assert.equal(job.result.articles[0].state, 'refused');
  assert.match(job.result.articles[0].why, /do not name that account/);
  assert.deepEqual(s.calls, []);
});

test('settings that no retry mends fail the job at once, with the reason; a fault that lasts fails it after five tries', async (t) => {
  const s = await setUp(t, { change: (site) => ({ ...site, yomli: { ...site.yomli, experts: [{ ...site.yomli.experts[0], person: 'nobody-of-this-site' }] } }) });
  const answer = await s.send([article()]);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'failed');
  assert.equal(job.tries, 1);
  assert.match(job.result.fault, /names the person "nobody-of-this-site"/);
  assert.deepEqual(s.calls, []);

  const t2 = await setUp(t, { goLiveFault: 99 });
  const two = await t2.send([article()]);
  for (let i = 1; i < MOST_TRIES; i++) { t2.tick(BACKOFF_SECONDS.at(-1)); await t2.timer(); }
  const failed = await jobOf(t2.db, two.body.receipt);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.tries, MOST_TRIES);
  const receipt = await receiptOf({ url: INBOX, site: t2.site, keyId: 'k1', secret: t2.secret, receipt: two.body.receipt, fetch: t2.yomliFetch, now: t2.now });
  assert.equal(receipt.body.state, 'failed');
  assert.match(receipt.body.fault, /503/);
});

test('a site that is still a draft keeps the article in its source and is not sent', async (t) => {
  const s = await setUp(t);
  fs.writeFileSync(path.join(s.sitesRoot, s.site, 'site.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(s.sitesRoot, s.site, 'site.json'), 'utf8')), draft: true }, null, 2));
  const answer = await s.send([article()]);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'done');
  assert.match(job.result.note, /still a draft/);
  // The receipt says the article waits, not that it is live.
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'held']], JSON.stringify(job.result));
  assert.match(job.result.articles[0].why, /^not live yet: the site is still a draft, so it was not sent/);
  assert.deepEqual(s.calls, []);
  assert.ok(fs.existsSync(path.join(s.sitesRoot, s.site, 'content', 'articles', `${SLUG}.md`)));
});

test('a receipt is told only to a signed request for its own site', async (t) => {
  const s = await setUp(t);
  const { body } = await s.send([article()]);
  const at = `${INBOX}/yomli/v1/sites/${s.site}/receipts/${body.receipt}`;
  assert.equal((await s.worker(new Request(at))).status, 401);
  await setSiteKeys(s.db, 'another-site', ['k1'], 0);
  const elsewhere = await receiptOf({ url: INBOX, site: 'another-site', keyId: 'k1', secret: await siteSecret(s.master, 'another-site', 'k1'), receipt: body.receipt, fetch: s.yomliFetch, now: s.now });
  assert.equal(elsewhere.status, 404);
});

test('the signature is HMAC-SHA256 of the documented text, and each site and key has a secret of its own', async () => {
  const master = 'm'.repeat(40);
  const secret = await siteSecret(master, 'site-a', 'k1');
  assert.equal(secret, crypto.createHmac('sha256', master).update('yomli-inbox v1|site-a|k1').digest('base64url'));
  assert.notEqual(secret, await siteSecret(master, 'site-b', 'k1'));
  assert.notEqual(secret, await siteSecret(master, 'site-a', 'k2'));
  const body = '{"articles":[]}';
  const headers = await signRequest({ secret, keyId: 'k1', method: 'POST', path: '/yomli/v1/sites/site-a/articles', body, timestamp: 1765094400, nonce: 'abcdefghijklmnop' });
  const text = `v1\n1765094400\nabcdefghijklmnop\nPOST\n/yomli/v1/sites/site-a/articles\n${crypto.createHash('sha256').update(body).digest('hex')}`;
  assert.equal(signedText({ timestamp: 1765094400, nonce: 'abcdefghijklmnop', method: 'post', path: '/yomli/v1/sites/site-a/articles', bodySha: await sha256Hex(body) }), text);
  assert.equal(headers['yomli-signature'], `v1=${crypto.createHmac('sha256', secret).update(text).digest('hex')}`);
  await assert.rejects(siteSecret('short', 'site-a', 'k1'), /at least 32/);
});

test('the runner\'s door takes a wake only with the internal secret, and wakes during a run make one more run', async () => {
  let runs = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const runner = { runDue: async () => { runs += 1; if (runs === 1) await gate; } };
  const secret = 's'.repeat(40);
  const waker = createWakeHandler({ runner, secret });
  assert.equal((await waker.handle(wakeRequest({ INTERNAL_SECRET: 'w'.repeat(40) }))).status, 404);
  assert.equal(await waker.handle(new Request('https://container.internal/other')), null);
  assert.equal((await waker.handle(wakeRequest({ INTERNAL_SECRET: secret }))).status, 202);
  await waker.handle(wakeRequest({ INTERNAL_SECRET: secret }));
  await waker.handle(wakeRequest({ INTERNAL_SECRET: secret }));
  release();
  await waker.idle();
  assert.equal(runs, 2, 'one run, and one more for the wakes that came during it');
});

test('one large or deeply nested hand-over costs one pass at the door and at the runner, and the next one goes through', async (t) => {
  const s = await setUp(t);
  const deep = 400000;
  const nested = `{"articles":[{"id":1,"account":"yomli-0001","title":"T","body":"b","faq":${'['.repeat(deep)}${']'.repeat(deep)}}]}`;
  assert.ok(nested.length < MAX_BYTES);
  const started = Date.now();
  const where = `/yomli/v1/sites/${s.site}/articles`;
  const headers = await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: where, body: nested, timestamp: sinceEpoch(s.now()), nonce: 'n-deeply-nested-0001' });
  const sent = await s.worker(new Request(`${INBOX}${where}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: nested }));
  const answer = { status: sent.status, body: await sent.json() };
  assert.equal(answer.status, 202);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'done');
  assert.equal(job.result.articles[0].state, 'refused');
  assert.ok(Date.now() - started < 20000, `${Date.now() - started} ms`);
  s.tick(5);
  assert.equal((await s.send([article()])).status, 202);
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 200);
});

test('a runner that dies after putting the version up and before the switch: the next runner makes it live', async (t) => {
  const s = await setUp(t);
  // Runner A puts the version up, and never comes back.
  const hangs = { publish: (site, build, o) => s.goLive.publish(site, build, o), makeLive: () => new Promise(() => {}) };
  const dying = createRunner({ db: s.db, files: s.files, sites: folderSites(s.sitesRoot), goLive: hangs, now: () => sinceEpoch(s.now()), holder: 'runner-a' });
  const ctx = standInCtx();
  const where = `/yomli/v1/sites/${s.site}/articles`;
  const body = JSON.stringify([article()]);
  const headers = await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: where, body, timestamp: sinceEpoch(s.now()), nonce: 'n-dies-mid-switch-01' });
  const answer = await inboxFetch(new Request(`${INBOX}${where}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), s.env, ctx, { toRunner: async () => new Response(null, { status: 202 }), now: s.now });
  const { receipt } = await answer.json();
  void dying.runOne();
  for (let i = 0; i < 400 && !s.calls.includes(`publish ${s.site}`); i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(s.calls, [`publish ${s.site}`], 'A put version 2 up');
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 404, 'and nothing switched');

  s.tick(LEASE_SECONDS + 1);
  await s.timer();
  const job = await jobOf(s.db, receipt);
  assert.equal(job.state, 'done');
  assert.equal(job.tries, 1, 'the stop counts as a try');
  assert.deepEqual(job.result.articles.map((a) => [a.id, a.state]), [['9001', 'unchanged']], 'A had written it already');
  assert.deepEqual(job.result.published, { version: 2 }, 'the same version, made live now');
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 200);
});

test('a later hand-over of a site waits for an earlier one that waits for a retry: an older version never comes last', async (t) => {
  const s = await setUp(t, { goLiveFault: 1 });
  const one = await s.send([article()]);
  assert.equal((await jobOf(s.db, one.body.receipt)).state, 'retry');
  s.tick(10);
  const two = await s.send([article({ title: 'What a smart meter will never tell you', updated_at: '2026-12-06 09:00:00' })]);
  assert.equal(two.status, 202);
  assert.equal((await jobOf(s.db, two.body.receipt)).state, 'received', 'it waits behind the first');
  s.tick(BACKOFF_SECONDS[0]);
  await s.timer();
  assert.equal((await jobOf(s.db, one.body.receipt)).state, 'done');
  assert.equal((await jobOf(s.db, two.body.receipt)).state, 'done');
  assert.match(await (await s.live(`/insights/${SLUG}/`)).text(), /<h1[^>]*>What a smart meter will never tell you<\/h1>/);
  assert.match(fs.readFileSync(path.join(s.sitesRoot, s.site, 'content', 'articles', `${SLUG}.md`), 'utf8'), /will never tell you/);
});

test('a runner slower than its lease, whose job another took, neither keeps the source nor sends', async (t) => {
  let other = null;
  const s = await setUp(t, {
    wrapSites: (sites, { db, tick, now }) => ({
      async checkout(site) {
        const out = await sites.checkout(site);
        // The import takes longer than the lease, and another runner takes the job meanwhile.
        tick(LEASE_SECONDS + 1);
        other = await claim(db, { now: now(), holder: 'runner-b' });
        return out;
      },
    }),
  });
  const answer = await s.send([article()]);
  assert.equal(other?.receipt, answer.body.receipt);
  const job = await jobOf(s.db, answer.body.receipt);
  assert.equal(job.state, 'working');
  assert.equal(job.holder, 'runner-b');
  assert.deepEqual(s.calls, []);
  assert.ok(!fs.existsSync(path.join(s.sitesRoot, s.site, 'content', 'articles', `${SLUG}.md`)), 'the source is as it was');
  assert.ok(s.logs.some((l) => /lease on .* ran out/.test(l)));
});

test('the door holds one site to a number of waiting hand-overs, and takes only articles with an id and an account', async (t) => {
  const s = await setUp(t);
  const pathOf = `/yomli/v1/sites/${s.site}/articles`;
  const post = async (body, nonce) => {
    const headers = await signRequest({ secret: s.secret, keyId: 'k1', method: 'POST', path: pathOf, body, timestamp: sinceEpoch(s.now()), nonce });
    const ctx = standInCtx();
    const r = await inboxFetch(new Request(`${INBOX}${pathOf}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), s.env, ctx, { toRunner: async () => new Response(null, { status: 202 }), now: s.now });
    await ctx.settled();
    return r;
  };
  assert.equal((await post('[{"title":"no id"}]', 'n-no-id-and-account')).status, 400);
  assert.equal((await post('[[1]]', 'n-a-list-not-object')).status, 400);
  for (let i = 0; i < MOST_WAITING; i++) assert.equal((await post(JSON.stringify([article({ id: 10000 + i })]), `n-waiting-${String(i).padStart(10, '0')}`)).status, 202);
  const over = await post(JSON.stringify([article({ id: 99999 })]), 'n-one-too-many-0001');
  assert.equal(over.status, 429);
  assert.equal((await s.jobs()).length, MOST_WAITING);
});

test('a site whose save stopped between its two renames is put back before the next job', async (t) => {
  const s = await setUp(t);
  const source = path.join(s.sitesRoot, s.site);
  fs.renameSync(source, `${source}.old-1-1`);
  assert.equal((await s.send([article()])).status, 202);
  assert.equal((await s.live(`/insights/${SLUG}/`)).status, 200);
  assert.ok(fs.existsSync(path.join(source, 'site.json')));
  assert.deepEqual(fs.readdirSync(s.sitesRoot), [s.site]);
});
