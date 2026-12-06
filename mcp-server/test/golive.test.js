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
import { GoLivePublisher, bundleHandler } from '../src/golive.js';
import { buildVersion } from '../src/jobs.js';
import { localSites } from '../src/store.js';
import { world, tool, tmp, rm, SAMPLE } from './helpers.js';
import { seedSite } from '../src/admin.js';
import { Auth } from '../src/auth.js';
import { memoryMailer } from '../src/mail.js';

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
    assert.match(address, /^https:\/\/[0-9a-f]{8}-aiws-[0-9a-f]{16}\.fake-team\.workers\.dev\/$/);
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
    const get = await fake.siteFetch(`${live}api/lead`, { headers: { accept: 'application/json' } });
    assert.equal(get.status, 405);
    assert.equal((await get.json()).error, 'method_not_allowed');
    const origin = new URL(live).origin;
    const sent = await fake.siteFetch(`${live}api/lead`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ name: 'A Person', email: 'person@example.test', message: 'Hello' }) });
    assert.equal(sent.status, 503);
    assert.equal((await sent.json()).error, 'not_configured', 'a lead is never dropped quietly');
    // Any other address is a file.
    assert.equal((await fake.siteFetch(`${live}contact/`)).status, 200);
  } finally { await w.close(); await fake.close(); }
});

test('the joined script has no import, and runs as the two files do', async () => {
  const dir = tmp('golive-bundle-');
  try {
    const store = await (async () => { const s = await localSites(path.join(dir, 'data')); return { s, site: await s.sites.create({ id: 'x', account: 'a' }) }; })();
    await store.site.importFolder(SAMPLE, { by: { account: 'a', assistant: { name: 'test' } } });
    const built = await buildVersion(store.site, 1);
    assert.equal(built.ok, true, built.error);
    try {
      const bundle = bundleHandler(built.outDir);
      assert.deepEqual(bundle.paths, ['/api/lead']);
      assert.doesNotMatch(bundle.source, /^\s*import\s/m);
      assert.equal(bundle.source.match(/\bexport\s+default\b/g).length, 1);
      const mod = await import(`data:text/javascript,${encodeURIComponent(bundle.source)}`);
      const assets = [];
      const env = { ASSETS: { fetch: async (r) => { assets.push(new URL(r.url).pathname); return new Response('a file'); } } };
      assert.equal(await (await mod.default.fetch(new Request('https://site.example/about/'), env)).text(), 'a file');
      assert.deepEqual(assets, ['/about/']);
      const r = await mod.default.fetch(new Request('https://site.example/api/lead', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example' }, body: JSON.stringify({ name: 'A Person', email: 'person@example.test' }) }), env);
      assert.equal(r.status, 503);
      // A value of the Worker's own goes before the generator's default.
      const told = [];
      const env2 = { ...env, LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 't' };
      const fetchBefore = globalThis.fetch;
      globalThis.fetch = async (url) => { told.push(String(url)); return new Response('{}', { status: 200 }); };
      try { await mod.default.fetch(new Request('https://site.example/api/lead', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example' }, body: JSON.stringify({ name: 'A Person', email: 'person@example.test' }) }), env2); } finally { globalThis.fetch = fetchBefore; }
      assert.deepEqual(told, ['https://store.example/leads']);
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
