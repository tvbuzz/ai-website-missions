// Publishing through the go-live module, against its local stand-in for
// Cloudflare (publisher/test/fake-cloudflare.js). Nothing here reaches past
// this machine: the module's fetch refuses any host but 127.0.0.1, and the
// key is made up on every run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher, siteScript } from '../src/golive.js';
import { buildVersion } from '../src/jobs.js';
import { buildOnlyCheck } from '../src/build.js';
import { localSites } from '../src/store.js';
import { world, tool, tmp, rm, SAMPLE } from './helpers.js';
import { seedSite, goLive } from '../src/admin.js';
import { Auth } from '../src/auth.js';
import { memoryMailer } from '../src/mail.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ACCOUNT = crypto.randomBytes(16).toString('hex');

async function cloud() {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const make = (extra = {}) => ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, sleep: noWait, ...extra });
  return { fake, key, make };
}

const page = async (fake, url) => { const r = await fake.siteFetch(url); return { status: r.status, text: await r.text(), headers: r.headers }; };

test('the three acts go through the go-live module: a preview on its own address, live, and back byte for byte', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    const liveNorth = await w.server.publisher.liveUrl('north');
    const liveSouth = await w.server.publisher.liveUrl('south');
    // One Worker a site, named at random: no site's id is in an address.
    assert.match(liveNorth, /^https:\/\/aiws-[0-9a-f]{16}\.fake-team\.workers\.dev\/$/);
    assert.notEqual(liveNorth, liveSouth);
    assert.equal(liveNorth.includes('north') || liveSouth.includes('south'), false);
    const home = await page(fake, liveNorth);
    assert.equal(home.status, 200);
    assert.match(home.text, /Larkfield/);
    const bare = await fake.siteFetch(`${liveNorth}about`, { redirect: 'manual' });
    assert.ok(bare.status >= 300 && bare.status < 400 && new URL(bare.headers.get('location'), liveNorth).pathname === '/about/', 'an address without its slash is sent to the one with it');

    const before = await exported(w, 'north');
    // A change, previewed: its own address shows it, the live site does not.
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Seen first in a preview' })).isError, false);
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, false, preview.said);
    const address = preview.data.preview_address;
    assert.match(address, /^https:\/\/[0-9a-f]{8}-aiwp-[0-9a-f]{32}\.fake-team\.workers\.dev\/$/);
    assert.match((await page(fake, `${address}about/`)).text, /Seen first in a preview/);
    assert.doesNotMatch((await page(fake, `${liveNorth}about/`)).text, /Seen first in a preview/);
    assert.doesNotMatch((await page(fake, `${liveSouth}about/`)).text, /Seen first in a preview/);

    // Published: the live site has it.
    const published = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(published.isError, false, published.said);
    assert.equal(published.data.live_copy_address, liveNorth);
    assert.match((await page(fake, `${liveNorth}about/`)).text, /Seen first in a preview/);

    // Taken back: the live site is version 1 again, the very files it had.
    const back = await tool(w.server, w.north, 'undo', { to_version: 1, make_live: true });
    assert.equal(back.isError, false, back.said);
    assert.doesNotMatch((await page(fake, `${liveNorth}about/`)).text, /Seen first in a preview/);
    const dir = tmp('golive-export-');
    try {
      await w.server.publisher.exportLive('north', path.join(dir, 'now'));
      assert.deepEqual(listing(path.join(dir, 'now')), before);
    } finally { rm(dir); }

    // The other site was never touched.
    assert.match((await page(fake, liveSouth)).text, /Larkfield/);
    assert.equal((await w.server.publisher.hostingOf('south')).history.length, 1);
  } finally { await w.close(); await fake.close(); }
});

// What a person who knows a site's live copy can reach. The live copy's
// address names the live Worker; a preview's address names the preview
// Worker, whose name has 128 random bits of its own. The live Worker's own
// versions have no address, and the preview Worker serves nothing at its own.
test('a preview is not within reach of whoever knows the live copy: 128 random bits stand between them', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    const live = await w.server.publisher.liveUrl('north');
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Not public yet' })).isError, false);
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, false, preview.said);
    const hosting = await w.server.publisher.hostingOf('north');
    const liveName = new URL(live).hostname.split('.')[0];
    const shown = new URL(preview.data.preview_address).hostname.split('.')[0];
    assert.equal(liveName, hosting.worker);
    // The preview's address: 8 hex digits of Cloudflare's version id, then the
    // preview Worker's name, which holds 32 random hex digits and nothing of
    // the live Worker's.
    const m = /^([0-9a-f]{8})-aiwp-([0-9a-f]{32})$/.exec(shown);
    assert.ok(m, shown);
    assert.equal(`aiwp-${m[2]}`, hosting.previewWorker);
    assert.equal(hosting.previewWorker.includes(liveName.slice(5)), false);
    assert.match((await page(fake, `${preview.data.preview_address}about/`)).text, /Not public yet/);

    // Every version the live Worker holds, the unpublished one among them:
    // the address it would have on one Worker answers nothing.
    const held = fake.inspect(hosting.worker);
    assert.equal(held.previewsEnabled, false, 'version addresses are off on the live Worker');
    assert.ok(held.versions.length >= 2);
    for (const v of held.versions) {
      assert.equal((await fake.siteFetch(`https://${v.id.slice(0, 8)}-${liveName}.fake-team.workers.dev/about/`)).status, 404);
    }
    // The preview Worker: version addresses on, its own address off, and
    // nothing ever made live on it.
    const p = fake.inspect(hosting.previewWorker);
    assert.deepEqual([p.previewsEnabled, p.subdomainEnabled, p.deployments.length], [true, false, 0]);
    assert.equal((await fake.siteFetch(`https://${hosting.previewWorker}.fake-team.workers.dev/`)).status, 404);
    // The live site is unchanged, and other sites' Workers are other names.
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Not public yet/);
    const south = await w.server.publisher.hostingOf('south');
    assert.notEqual(south.previewWorker, hosting.previewWorker);

    // What goes live is the build that was previewed: the same files.
    const published = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(published.isError, false, published.said);
    const dirs = tmp('golive-same-');
    try {
      await w.server.publisher.exportVersion('north', 2, path.join(dirs, 'previewed'));
      await w.server.publisher.exportLive('north', path.join(dirs, 'live'));
      assert.deepEqual(listing(path.join(dirs, 'live')), listing(path.join(dirs, 'previewed')));
    } finally { rm(dirs); }
  } finally { await w.close(); await fake.close(); }
});

// The files of the live version, as the go-live module's record has them.
async function exported(w, site) {
  const dir = tmp('golive-before-');
  try { await w.server.publisher.exportLive(site, path.join(dir, 'x')); return listing(path.join(dir, 'x')); } finally { rm(dir); }
}
function listing(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => { const file = path.join(f.parentPath ?? f.path, f.name); return `${path.relative(dir, file)} ${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`; }).sort();
}

test('the form\'s script goes up with each version and runs at the host; with no lead store linked it says so', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    const live = await w.server.publisher.liveUrl('north');
    // The form's path is answered by the script, not by the files.
    // (The joined generator's form function answers a GET with whether this
    // browser has handed in a form before: here it has not.)
    const get = await fake.siteFetch(`${live}api/lead`, { headers: { accept: 'application/json' } });
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), { ok: true, known: false });
    const put = await fake.siteFetch(`${live}api/lead`, { method: 'PUT', headers: { accept: 'application/json' } });
    assert.equal(put.status, 405);
    assert.equal((await put.json()).error, 'method_not_allowed');
    const origin = new URL(live).origin;
    const sent = await fake.siteFetch(`${live}api/lead`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ name: 'A Person', email: 'person@example.test', message: 'Hello' }) });
    assert.equal(sent.status, 503);
    assert.equal((await sent.json()).error, 'not_configured', 'a lead is never dropped quietly');
    // Any other address is a file.
    assert.equal((await fake.siteFetch(`${live}contact/`)).status, 200);
  } finally { await w.close(); await fake.close(); }
});

// The joined generator writes its form function as one file with no imports,
// and site control sends that file up as it is. The settings the generator
// writes beside the build become the form's options in the go-live module,
// which sends them as plain settings of the version: the form function reads
// them from its env, as Cloudflare gives them.
test('the site\'s script is the build\'s own form function, and the build\'s settings for it are the form\'s options', async () => {
  const dir = tmp('golive-script-');
  try {
    const store = await (async () => { const s = await localSites(path.join(dir, 'data')); return { s, site: await s.sites.create({ id: 'x', account: 'a' }) }; })();
    await store.site.importFolder(SAMPLE, { by: { account: 'a', assistant: { name: 'test' } } });
    const built = await buildVersion(store.site, 1);
    assert.equal(built.ok, true, built.error);
    try {
      const script = siteScript(built.outDir);
      assert.deepEqual(script.paths, ['/api/lead']);
      assert.equal(script.source, fs.readFileSync(path.join(built.outDir, 'worker', 'lead-handler.js'), 'utf8'));
      assert.doesNotMatch(script.source, /^\s*import\s/m);
      assert.deepEqual(script.form, { path: '/api/lead', thanks: '/thanks/', campaignTags: 'after_yes' });
      const mod = await import(`data:text/javascript,${encodeURIComponent(script.source)}`);
      const assets = [];
      const env = { ASSETS: { fetch: async (r) => { assets.push(new URL(r.url).pathname); return new Response('a file'); } }, LEAD_PATH: '/api/lead', THANKS_PATH: '/thanks/', CAMPAIGN_TAGS: 'after_yes' };
      assert.equal(await (await mod.default.fetch(new Request('https://site.example/about/'), env)).text(), 'a file');
      assert.deepEqual(assets, ['/about/']);
      const r = await mod.default.fetch(new Request('https://site.example/api/lead', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example' }, body: JSON.stringify({ name: 'A Person', email: 'person@example.test' }) }), env);
      assert.equal(r.status, 503);

      // A setting of the build that this server does not know stops the build from going up:
      // a form that went up without it would act otherwise than the site was built to.
      const example = path.join(built.outDir, 'wrangler.example.jsonc');
      const kept = fs.readFileSync(example, 'utf8');
      fs.writeFileSync(example, kept.replace('"CAMPAIGN_TAGS": "after_yes"', '"CAMPAIGN_TAGS": "after_yes", "SOMETHING_NEW": "on"'));
      assert.throws(() => siteScript(built.outDir), /SOMETHING_NEW, which this server does not pass on/);
      fs.writeFileSync(example, kept.replace('"CAMPAIGN_TAGS": "after_yes"', '"CAMPAIGN_TAGS": "after_yes", "CAMPAIGN_FROM_ADDRESS": "on"'));
      assert.throws(() => siteScript(built.outDir), /reads campaign tags from the page's address otherwise/);
      fs.writeFileSync(example, kept.replace('"CAMPAIGN_TAGS": "after_yes"', '"CAMPAIGN_TAGS": "after_yes", "VISITOR_COOKIE": "on"'));
      assert.equal(siteScript(built.outDir).form.visitorCookie, true);
      // A build whose form goes to another host has no script of its own.
      fs.writeFileSync(example, kept.replace(/"run_worker_first": \[[^\]]*\]/, '"run_worker_first": []'));
      assert.equal(siteScript(built.outDir), null);
    } finally { rm(built.dir); }
    store.s.db.close();
  } finally { rm(dir); }
});

test('the go-live record lives in the file storage: a new server, with nothing on its disk, takes the site back', async () => {
  const { fake, make } = await cloud();
  const dataDir = tmp('golive-two-');
  const { db, bucket, sites } = await localSites(dataDir);
  const auth = new Auth({ db, issuer: 'http://localhost', resource: 'http://localhost/mcp', sites, mailer: memoryMailer() });
  try {
    const store = await seedSite({ sites, auth }, { id: 'north', account: 'acct-north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
    const first = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'first'), log: () => {} });
    for (const eyebrow of [null, 'Second']) {
      if (eyebrow) await store.commit({ base: store.head(), changes: [{ path: 'content/pages/about.md', data: store.readText(1, 'content/pages/about.md').replace(/^eyebrow:.*$/m, `eyebrow: ${eyebrow}`) }], by: { account: 'acct-north' }, summary: eyebrow });
      const built = await buildVersion(store, store.head());
      try { await first.preview('north', store.head(), built.outDir); } finally { rm(built.dir); }
      await first.makeLive('north', store.head());
    }
    const keys = (await bucket.list({ prefix: 'publisher/north/' })).objects.map((o) => o.key);
    assert.ok(keys.includes('publisher/north/record.json'));
    assert.ok(keys.some((k) => /^publisher\/north\/blobs\/[0-9a-f]{64}$/.test(k)));
    await first.close();

    // Another server: its own folder, the same database and storage.
    const second = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'second'), log: () => {} });
    const live = await second.liveUrl('north');
    assert.match((await page(fake, `${live}about/`)).text, /Second/);
    await second.takeBack('north', 1);
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Second/);
    assert.equal(await second.liveVersion('north'), 1);
    await second.close();
  } finally { db.close(); rm(dataDir); await fake.close(); }
});

// The crash window: the server asked Cloudflare to make version 2 live,
// Cloudflare did, and the process was killed before anything else ran. The
// note of the switch had reached the storage before the switch was asked for,
// so a server started after it finds the switch under way, asks Cloudflare
// what is live, and its record and the site's entry follow Cloudflare. The
// next act then goes from what is live, not from a record one step behind.
test('a server killed between the switch and its record: the next start finds the switch and follows what is live', async () => {
  const { fake, key, make } = await cloud();
  const dataDir = tmp('golive-crash-');
  const { db, bucket, sites } = await localSites(dataDir);
  const auth = new Auth({ db, issuer: 'http://localhost', resource: 'http://localhost/mcp', sites, mailer: memoryMailer() });
  try {
    const store = await seedSite({ sites, auth }, { id: 'north', account: 'acct-north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
    const first = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'first'), log: () => {} });
    for (const eyebrow of [null, 'Second']) {
      if (eyebrow) await store.commit({ base: store.head(), changes: [{ path: 'content/pages/about.md', data: store.readText(1, 'content/pages/about.md').replace(/^eyebrow:.*$/m, `eyebrow: ${eyebrow}`) }], by: { account: 'acct-north' }, summary: eyebrow });
      const built = await buildVersion(store, store.head());
      try { await first.preview('north', store.head(), built.outDir); } finally { rm(built.dir); }
    }
    await first.makeLive('north', 1);
    await first.close();
    const live = await first.liveUrl('north');
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Second/);

    // Another process makes version 2 live and is killed as the answer comes in.
    // (Run apart and waited for without blocking: the stand-in of Cloudflare answers from this process.)
    const dies = (own) => new Promise((resolve) => {
      const p = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/dies-after-switch.mjs', import.meta.url)), dataDir, path.join(dataDir, own), 'north', '2'], {
        env: { ...process.env, FAKE_API: fake.apiBase, FAKE_ACCOUNT: ACCOUNT, FAKE_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key },
      });
      let out = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
      const timer = setTimeout(() => p.kill('SIGTERM'), 120000);
      p.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, out }); });
    });
    const child = await dies('killed');
    assert.equal(child.signal, 'SIGKILL', `the process was to be killed at the switch: ${child.out}`);
    // Cloudflare made the switch: visitors get version 2.
    assert.match((await page(fake, `${live}about/`)).text, /Second/);
    // What is stored is one step behind, as the risk said: the site's entry
    // has version 1 live, and the stored record holds the note of the switch.
    const stored = JSON.parse(Buffer.from(await (await bucket.get('publisher/north/record.json')).arrayBuffer()).toString('utf8'));
    assert.equal(stored.pending?.to, 2, 'the note of the switch was stored before the switch was asked for');
    assert.equal((await sites.hosting('north')).live, 1);

    // The killed process still holds the site's lease; an act now waits for it.
    const second = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'second'), log: () => {} });
    await assert.rejects(() => second.makeLive('north', 2), /under way/);
    // A server started after it: recover() takes over a lease left by an
    // earlier run of this server, settles the switch from what Cloudflare
    // serves, and the stored record and the site's entry follow.
    assert.equal(await second.recover('north'), 2);
    assert.equal(await second.liveVersion('north'), 2);
    assert.deepEqual((await second.hostingOf('north')).history, [1, 2]);
    const after = JSON.parse(Buffer.from(await (await bucket.get('publisher/north/record.json')).arrayBuffer()).toString('utf8'));
    assert.equal(after.pending, undefined);
    assert.equal(after.history.at(-1).recovered, true);
    // And the next act goes from there: back to version 1, which was live before.
    await second.takeBack('north', 1);
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Second/);
    assert.equal(await second.liveVersion('north'), 1);
    await second.close();

  } finally { db.close(); rm(dataDir); await fake.close(); }
});

// The note of a switch must be in the storage before the switch is asked
// for: if the storage takes nothing just then, nothing is switched.
test('a switch whose note cannot be stored is not asked for', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Kept back' })).isError, false);
    assert.equal((await tool(w.server, w.north, 'preview')).isError, false);
    const live = await w.server.publisher.liveUrl('north');
    const { bucket } = w.server.publisher;
    const put = bucket.put.bind(bucket);
    bucket.put = async (key, value) => { if (key === 'publisher/north/record.json') throw new Error('the storage takes nothing just now'); return put(key, value); };
    const deploymentsBefore = fake.calls.filter((c) => c.method === 'POST' && /\/deployments$/.test(c.path)).length;
    const r = await tool(w.server, w.north, 'publish', { version: 2 });
    bucket.put = put;
    assert.equal(r.isError, true);
    assert.match(r.said, /could not be stored, so nothing was changed/);
    assert.equal(fake.calls.filter((c) => c.method === 'POST' && /\/deployments$/.test(c.path)).length, deploymentsBefore, 'no switch was asked for');
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Kept back/);
    assert.equal(await w.server.publisher.liveVersion('north'), 1);
    // With the storage back, the same publish goes through.
    const again = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(again.isError, false, again.said);
    assert.match((await page(fake, `${live}about/`)).text, /Kept back/);
  } finally { await w.close(); await fake.close(); }
});

// The look at ca5cc05 found this: the site's entry was written although the
// record that holds its build was not stored. After a restart the next
// preview took the same build number, and publishing the version that had
// been approved put the later draft live.
test('a preview whose record cannot be stored is not kept: after a restart, publishing the approved version never puts a later draft live', async () => {
  const { fake, make } = await cloud();
  const dataDir = tmp('golive-stale-');
  const { db, bucket, sites } = await localSites(dataDir);
  const auth = new Auth({ db, issuer: 'http://localhost', resource: 'http://localhost/mcp', sites, mailer: memoryMailer() });
  let failRecord = false;
  const flaky = new Proxy(bucket, { get(target, name) {
    if (name === 'put') return async (key, value) => { if (failRecord && key.endsWith('/record.json')) throw new Error('the storage did not answer'); return target.put(key, value); };
    const v = target[name];
    return typeof v === 'function' ? v.bind(target) : v;
  } });
  const edit = (store, eyebrow) => store.commit({ base: store.head(), changes: [{ path: 'content/pages/about.md', data: store.readText(1, 'content/pages/about.md').replace(/^eyebrow:.*$/m, `eyebrow: ${eyebrow}`) }], by: { account: 'acct-north' }, summary: eyebrow });
  const preview = async (pub, store) => { const built = await buildVersion(store, store.head()); try { return await pub.preview('north', store.head(), built.outDir); } finally { rm(built.dir); } };
  try {
    const store = await seedSite({ sites, auth }, { id: 'north', account: 'acct-north', email: 'north@example.test', from: SAMPLE, name: 'Larkfield north' });
    const A = make()({ sites, db, bucket: flaky, dataDir: path.join(dataDir, 'a'), log: () => {} });
    await preview(A, store); await A.makeLive('north', 1);
    await edit(store, 'Approved by the client'); // version 2
    failRecord = true;
    await assert.rejects(() => preview(A, store), /could not be stored, so this preview was not kept/);
    failRecord = false;
    assert.equal((await A.hostingOf('north')).versions[2], undefined, 'the site\'s entry names no build that the stored record lacks');
    await A.close(); // the server restarts
    const B = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'b'), log: () => {} });
    await assert.rejects(() => B.makeLive('north', 2), /no kept build of version 2/);
    await edit(store, 'Half-written draft'); // version 3
    await preview(B, store);
    const v3 = (await B.hostingOf('north')).versions[3];
    // Version 2 is previewed again, as the refusal said, and published.
    await store.commit({ base: store.head(), changes: [{ path: 'content/pages/about.md', data: store.readText(2, 'content/pages/about.md') }], by: { account: 'acct-north' }, summary: 'back to 2' });
    const built2 = await buildVersion(store, 2);
    try { await B.preview('north', 2, built2.outDir); } finally { rm(built2.dir); }
    const v2 = (await B.hostingOf('north')).versions[2];
    assert.notEqual(v2.n, v3.n);
    await B.makeLive('north', 2);
    const live = await B.liveUrl('north');
    const html = await (await fake.siteFetch(`${live}about/`)).text();
    assert.match(html, /Approved by the client/);
    assert.doesNotMatch(html, /Half-written draft/);
    // And the stored files of every build are the ones its record names.
    const dir = tmp('golive-stale-export-');
    try {
      const C = make()({ sites, db, bucket, dataDir: path.join(dataDir, 'c'), log: () => {} });
      await C.exportVersion('north', null, path.join(dir, 'live'));
      assert.match(fs.readFileSync(path.join(dir, 'live', 'about', 'index.html'), 'utf8'), /Approved by the client/);
      // Version 3 took the build number that the lost preview had used: the
      // stored files of that number are version 3's, not the lost ones.
      await C.makeLive('north', 3);
      assert.match(await (await fake.siteFetch(`${live}about/`)).text(), /Half-written draft/);
      await C.exportVersion('north', null, path.join(dir, 'three'));
      assert.match(fs.readFileSync(path.join(dir, 'three', 'about', 'index.html'), 'utf8'), /Half-written draft/);
      await C.close();
    } finally { rm(dir); }
    await B.close();
  } finally { db.close(); rm(dataDir); await fake.close(); }
});

// The same mend from the other side: each version keeps its build's digest,
// and a switch to a build number whose stored build is another is refused.
test('a version whose build number now holds another build is not made live', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Two' })).isError, false);
    assert.equal((await tool(w.server, w.north, 'preview')).isError, false);
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Three' })).isError, false);
    assert.equal((await tool(w.server, w.north, 'preview')).isError, false);
    const { sites } = w.server.publisher;
    const hosting = await w.server.publisher.hostingOf('north');
    assert.match(hosting.versions[2].d, /^[0-9a-f]{64}$/);
    // As if the entry and the record had come apart: version 2 names the build of version 3.
    hosting.versions[2] = { ...hosting.versions[2], n: hosting.versions[3].n };
    await sites.setHosting('north', hosting);
    const r = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(r.isError, true);
    assert.match(r.said, /not the one that was previewed/);
    const live = await w.server.publisher.liveUrl('north');
    assert.doesNotMatch((await page(fake, `${live}about/`)).text, /Three/);
  } finally { await w.close(); await fake.close(); }
});

// Found by the look at ca5cc05: a site whose first act failed after its
// Worker was made at Cloudflare could never publish, as the Worker's name had
// not been stored. The names are now written before the first call.
test('a site whose first act fails after its Worker is made goes live at the next try, on the same Worker', async () => {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  let failing = false;
  let made = false;
  const flaky = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init?.method || input.method || 'GET';
    if (failing && made && /assets-upload-session/.test(url)) throw new TypeError('fetch failed');
    const r = await localOnlyFetch(input, init);
    if ((method === 'PUT' && /\/workers\/scripts\/aiws-/.test(url) && !/\/(versions|deployments|subdomain|settings)/.test(url)) || (method === 'POST' && /\/workers\/workers$/.test(url))) made = true;
    return r;
  };
  const make = ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: flaky, sleep: noWait });
  const w = await world({ publisher: make, live: false });
  try {
    failing = true;
    await assert.rejects(() => goLive({ store: w.stores.north, publisher: w.server.publisher, check: buildOnlyCheck }));
    failing = false;
    assert.equal(made, true, 'the Worker was made before the failure');
    const named = await w.server.publisher.hostingOf('north');
    assert.match(named.worker, /^aiws-[0-9a-f]{16}$/);
    assert.match(named.previewWorker, /^aiwp-[0-9a-f]{32}$/);
    await goLive({ store: w.stores.north, publisher: w.server.publisher, check: buildOnlyCheck });
    const after = await w.server.publisher.hostingOf('north');
    assert.equal(after.worker, named.worker, 'the same Worker, found again by its stored name');
    assert.equal(after.live, 1);
    assert.match(await (await fake.siteFetch(await w.server.publisher.liveUrl('north'))).text(), /Larkfield/);
  } finally { await w.close(); await fake.close(); }
});

test('one act a site at a time over all servers: a held lease refuses the next, and lapses', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make({ leaseSeconds: 600 }) });
  try {
    const later = Math.floor(Date.now() / 1000) + 300;
    await w.server.db.prepare('INSERT INTO publish_locks (site, holder, until) VALUES (?, ?, ?)').bind('north', 'another-server', later).run();
    await assert.rejects(() => w.server.publisher.makeLive('north', 1), /under way/);
    // The other site is not held.
    assert.deepEqual(await w.server.publisher.makeLive('south', 1), { url: await w.server.publisher.liveUrl('south'), version: 1 });
    // A lease that ran out is taken over.
    await w.server.db.prepare('UPDATE publish_locks SET until = ? WHERE site = ?').bind(later - 1000, 'north').run();
    assert.equal((await w.server.publisher.makeLive('north', 1)).version, 1);
    assert.equal(w.server.db.prepare('SELECT * FROM publish_locks').allNow().results.length, 0, 'a lease is given back after the act');
  } finally { await w.close(); await fake.close(); }
});

test('a host that refuses is one plain refusal for the client, and the site\'s record does not move', async () => {
  const { fake, make } = await cloud();
  const w = await world({ publisher: make() });
  try {
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Never live' })).isError, false);
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, false);
    // From here on the host refuses every call: a key that was withdrawn.
    w.server.publisher.env = { CLOUDFLARE_API_TOKEN: madeUpKey() };
    const r = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(r.isError, true);
    assert.match(r.said, /could not be made live/);
    assert.doesNotMatch(r.said, /made-up|\/tmp|golive|record\.json/, 'no key, path or file name of the server is told');
    assert.equal(w.stores.north.live().version, 1);
    assert.equal(await w.server.publisher.liveVersion('north'), 1);
  } finally { await w.close(); await fake.close(); }
});
