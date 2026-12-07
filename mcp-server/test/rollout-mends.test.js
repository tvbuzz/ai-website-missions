// The core roll-out (src/rollout.js), five cases that a separate check found
// open in its first form, each written to fail on that form:
//
//   1. the hold: a client's publish built on the held core is refused while
//      the hold is on, and a site its client published on that core before
//      the hold is named, not taken back;
//   2. two servers: a client's edit and preview on another server, made
//      between the roll-out's reading of the site and its first write, keep
//      their own build: the client's publish serves the client's words;
//   3. the look after a wave reads the site as the host serves it, not the
//      go-live module's own record;
//   4. header rules, robots.txt and a page's robots tag are changes the
//      client sees to, not the foundation's;
//   5. a host that refuses the switch to live leaves the client's history
//      saying so, not only "Rebuilt on the shared core".
//
// The sites go live through the go-live module against its stand-in for
// Cloudflare, or through the stand-in publisher, as in rollout.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher } from '../src/golive.js';
import { PublishError } from '../src/publisher.js';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { buildOnlyCheck, cleanup } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { probeCore, compareBuilds, readHold } from '../src/rollout.js';
import { world, tool, tmp, rm, SAMPLE } from './helpers.js';
import { nextCore, siteWithNoTelephone } from './next-core.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');

// alder, birch (the sample) and cedar (no telephone), each live as version 1
// through the go-live module. siteFetch: given the stand-in, the fetch the
// publisher reads the served sites with.
async function liveSites({ rollout, ids = ['alder', 'birch', 'cedar'], siteFetch = (fake) => fake.siteFetch }) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const dataDir = tmp('rollout-mends-');
  const server = await startServer({
    dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout,
    publisher: ({ sites, db, bucket, dataDir: d, log }) => new GoLivePublisher({ sites, db, bucket, dataDir: d, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, siteFetch: siteFetch(fake), sleep: noWait }),
  });
  const noPhone = siteWithNoTelephone(SAMPLE);
  for (const id of ids) {
    const store = await seedSite(server, { id, account: `acct-${id}`, accountName: `Larkfield ${id}`, email: `${id}@example.test`, from: id === 'cedar' ? noPhone : SAMPLE, name: `Larkfield ${id}` });
    await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  }
  rm(noPhone);
  const token = async (site) => (await server.auth.issueDirect({ account: `acct-${site}`, site })).access_token;
  const home = async (site) => (await (await fake.siteFetch(await server.publisher.liveUrl(site))).text());
  return { fake, server, token, home, close: async () => { await server.close(); await fake.close(); rm(dataDir); } };
}

const liveIndex = (server, id) => fs.readFileSync(path.join(server.publisher.folderForLive(id), 'index.html'), 'utf8');

test('the hold: a publish built on the held core is refused while it is on; a site its client published on that core before is named, not taken back', async () => {
  const next = nextCore({ stricter: false });
  const core = await probeCore(next.coreDir);
  const w = await world({ rollout: { core, check: next.buildCheck } });
  try {
    const { server } = w;
    // From here on, every build of this server is on the newer core: the one that will be held.
    server.env.check = next.buildCheck;
    const { run } = await server.rollout.run();
    assert.deepEqual([run.sites.north.outcome, run.sites.south.outcome], ['live', 'live']);

    // south's client changes and publishes before anyone holds the core: live on it by their own word.
    assert.equal((await tool(server, w.south, 'edit_page', { path: '/about/', eyebrow: 'South, published' })).isError, false);
    const southPreview = await tool(server, w.south, 'preview');
    assert.equal(southPreview.data.check.passed, true, southPreview.said);
    const southPublish = await tool(server, w.south, 'publish', { version: southPreview.data.version });
    assert.equal(southPublish.isError, false, southPublish.said);

    // The hold: north, which the roll-out moved, goes back; south stays as its client published it, and is named.
    const held = await server.rollout.hold({ why: 'a test holds the newer core' });
    assert.deepEqual(held.back.map((b) => b.site), ['north']);
    assert.deepEqual((held.stayed || []).map((s) => s.site), ['south'], 'the site its client published on the held core is named');
    assert.doesNotMatch(liveIndex(server, 'north'), /copyrightHolder/);
    assert.match(liveIndex(server, 'south'), /copyrightHolder/, 'south is not taken back: that would undo its client\'s own words');

    // north's client changes, previews and asks to publish while the hold is on: refused, and the live site is unchanged.
    assert.equal((await tool(server, w.north, 'edit_page', { path: '/about/', eyebrow: 'North, waiting' })).isError, false);
    const p = await tool(server, w.north, 'preview');
    assert.equal(p.data.check.passed, true, p.said);
    const refused = await tool(server, w.north, 'publish', { version: p.data.version });
    assert.equal(refused.isError, true, 'a publish built on the held core does not go live');
    assert.match(refused.said, /held/);
    assert.doesNotMatch(liveIndex(server, 'north'), /copyrightHolder/);
    assert.equal((await server.sites.open('north')).live().how, 'core_back');
    // Nor straight back to the roll-out's build by undo.
    const undo = await tool(server, w.north, 'undo', { to_version: 2, make_live: true });
    assert.equal(undo.isError, true, 'undo does not put a build of the held core back live');
    assert.match(undo.said, /held/);
    assert.doesNotMatch(liveIndex(server, 'north'), /copyrightHolder/);

    // Released: the same publish goes through.
    await server.rollout.release();
    const v = (await tool(server, w.north, 'preview')).data.version;
    const ok = await tool(server, w.north, 'publish', { version: v });
    assert.equal(ok.isError, false, ok.said);
    assert.match(fs.readFileSync(path.join(server.publisher.folderForLive('north'), 'about', 'index.html'), 'utf8'), /North, waiting/);
  } finally { await w.close(); next.close(); }
});

test('two servers: a client\'s edit and preview made on another server while the roll-out works keep their own build, and their publish serves their words', async () => {
  const next = nextCore({ stricter: false });
  const core = await probeCore(next.coreDir);
  const w = await liveSites({ rollout: { core, check: next.buildCheck }, ids: ['alder'] });
  try {
    const { server } = w;
    const pub = server.publisher;
    const realPreview = pub.preview.bind(pub);
    // "Server B", the client's: an edit, built and put up for a preview, as the
    // preview tool does on another server. Run once, at the roll-out's first
    // write after it read the site, whichever that is: its upload or its version.
    let clientVersion = null;
    const clientFirst = async () => {
      if (clientVersion != null) return;
      clientVersion = 0;
      const s = await server.sites.open('alder');
      const base = s.head();
      const text = s.readText(base, 'content/home.md').replace('Find out where your building', 'Find out where your premises');
      assert.notEqual(text, s.readText(base, 'content/home.md'), 'the client\'s edit changes the home page');
      const made = await s.commit({ base, changes: [{ path: 'content/home.md', data: text }], by: { account: 'acct-alder', assistant: { name: 'server B' } }, tool: 'write', summary: 'the client\'s edit' });
      clientVersion = made.version;
      const r = await buildOnlyCheck(s, clientVersion);
      try {
        const { url } = await realPreview('alder', clientVersion, r.outDir);
        await s.recordPreview(clientVersion, { by: { account: 'acct-alder' }, preview_address: url, core: r.manifest.core, check: { ran: true, passed: true, kind: r.kind, summary: r.summary, problems: [] }, pages: r.manifest.pages.map((x) => ({ path: x.path, sha: x.sha })) });
      } finally { cleanup(r.dir); }
    };
    pub.preview = async (site, n, dir) => { await clientFirst(); return realPreview(site, n, dir); };
    const store = await server.sites.open('alder');
    const realCommit = store.commit.bind(store);
    store.commit = async (args) => { if (args.by?.assistant?.name === 'core roll-out') await clientFirst(); return realCommit(args); };

    const { run } = await server.rollout.run();
    pub.preview = realPreview;
    store.commit = realCommit;
    assert.ok(clientVersion > 1, 'the client\'s edit was made during the roll-out');
    assert.notEqual(run.sites.alder.outcome, 'live', 'the roll-out does not go live over the client\'s edit');

    // The client publishes the version they previewed: their words are what visitors get.
    const published = await tool(server, await w.token('alder'), 'publish', { version: clientVersion });
    assert.equal(published.isError, false, published.said);
    const html = await w.home('alder');
    assert.match(html, /your premises/, 'the live site shows the client\'s edit');
    assert.match((await server.sites.open('alder')).readText(clientVersion, 'content/home.md'), /premises/);
  } finally { await w.close(); next.close(); }
});

test('the look after a wave reads each moved site as the host serves it; one the host serves otherwise is taken back', async () => {
  const next = nextCore();
  const core = await probeCore(next.coreDir);
  let birchWorker = null;
  // The host serves birch's home page with a line that is in no build, once it serves the new core.
  const tampering = (fake) => async (input, init) => {
    const res = await fake.siteFetch(input, init);
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (!birchWorker || !url.host.startsWith(`${birchWorker}.`) || url.pathname !== '/') return res;
    const text = await res.text();
    return new Response(/copyrightHolder/.test(text) ? text.replace('</body>', '<p>Planted by the host</p></body>') : text, { status: res.status, headers: res.headers });
  };
  const w = await liveSites({ rollout: { core, check: next.buildCheck }, siteFetch: tampering });
  try {
    const { server } = w;
    birchWorker = (await server.publisher.hostingOf('birch')).worker;
    const { run } = await server.rollout.run();
    assert.deepEqual(Object.fromEntries(Object.entries(run.sites).map(([id, s]) => [id, s.outcome])), { alder: 'live', birch: 'taken_back', cedar: 'failed' });
    assert.match(run.sites.birch.reason, /host/);
    assert.doesNotMatch(await w.home('birch'), /copyrightHolder/, 'birch serves its last good build again');
    assert.match(await w.home('alder'), /copyrightHolder/);
  } finally { await w.close(); next.close(); }
});

test('header rules, robots.txt and a page\'s robots tag are changes the client sees to, not the foundation\'s', () => {
  const dir = tmp('compare-robots-');
  try {
    const write = (side, p, text) => { fs.mkdirSync(path.dirname(path.join(dir, side, p)), { recursive: true }); fs.writeFileSync(path.join(dir, side, p), text); };
    const page = (robots) => `<!doctype html><html><head><title>T</title><meta name="description" content="d"><meta name="robots" content="${robots}"></head><body><p>Hello</p></body></html>`;
    write('a', 'index.html', page('index, follow'));
    write('b', 'index.html', page('noindex'));
    write('a', '_headers', "/*\n  Content-Security-Policy: default-src 'self'\n");
    write('b', '_headers', "/*\n  Content-Security-Policy: default-src 'none'\n");
    write('a', 'robots.txt', 'User-agent: *\nAllow: /\n');
    write('b', 'robots.txt', 'User-agent: *\nDisallow: /\n');
    write('a', 'sitemap.xml', '<urlset/>');
    write('b', 'sitemap.xml', '<urlset></urlset>');
    const d = compareBuilds(path.join(dir, 'a'), path.join(dir, 'b'));
    assert.deepEqual(d.visible, ['_headers', 'index.html', 'robots.txt']);
    assert.deepEqual(d.foundation, ['sitemap.xml']);
  } finally { rm(dir); }
});

test('a host that refuses the switch to live leaves the client\'s history saying the update did not go live', async () => {
  const next = nextCore({ stricter: false });
  const core = await probeCore(next.coreDir);
  const w = await world({ rollout: { core, check: next.buildCheck } });
  try {
    const { server } = w;
    const realMakeLive = server.publisher.makeLive.bind(server.publisher);
    server.publisher.makeLive = async (site, n, o) => { if (site === 'north') throw new PublishError('The host did not take the request just now. Try again in a few minutes'); return realMakeLive(site, n, o); };
    const { run } = await server.rollout.run();
    server.publisher.makeLive = realMakeLive;
    assert.equal(run.sites.north.outcome, 'failed');
    assert.match(run.sites.north.reason, /host refused/);
    const north = await server.sites.open('north');
    assert.equal(north.live().version, 1, 'the live site is as it was');
    const last = north.version(north.head());
    assert.match(last.summary, /did not go live/, 'the newest entry of the history says the update did not go live');
    assert.equal(north.same(north.head(), 1), true, 'the draft is the live content, unchanged');
    const history = await tool(server, w.north, 'get_history');
    assert.match(history.said, /did not go live/);
    // The hold the stopped run turned on is about the newer core.
    assert.equal((await readHold(server.db)).on, true);
  } finally { await w.close(); next.close(); }
});
