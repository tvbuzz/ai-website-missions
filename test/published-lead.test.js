// A site that is published through the go-live module keeps its enquiries.
//
// Three parts of this repository meet here, each as it is: a site built by the
// generator (its pages, and its form function, the one file worker/lead-handler.js),
// the go-live module (publisher/), which sends the build up through its own upload
// path, and the lead store (lead-store/). Cloudflare is the go-live module's local
// stand-in, and in the second test Cloudflare's own local runtime as well. Nothing is
// deployed, no account is used, and every person here is made up.
//
// The store's token never passes through the go-live module: it is set at the stand-in
// the way a person sets a secret at Cloudflare, and Cloudflare carries it from one
// version to the next.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { root, sample, minimal, built, tmp } from './helpers.js';
import { TRAP_FIELD } from '../core/foundation/forms/names.js';
import { handleLead } from '../core/foundation/forms/lead-handler.js';
import { makeStore } from '../lead-store/test/helpers.js';
import { checkSettings, connectPublisher, storeOffersOf } from '../publisher/src/index.js';
import { LEAD_STORE_BINDING, LEAD_STORE_TOKEN_BINDING } from '../publisher/src/lead-store-link.js';
import { startFakeCloudflare } from '../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../publisher/test/helpers.js';

let Miniflare = null;
try { ({ Miniflare } = await import('miniflare')); } catch { /* told below */ }
const leftOut = process.env.SKIP_RUNTIME_TESTS === '1';
const skip = leftOut ? 'left out on purpose (SKIP_RUNTIME_TESTS=1)' : false;
const need = () => assert.ok(Miniflare, 'Cloudflare\'s local runtime is not installed, so a published site\'s form is untried in it. Install it for a run (npm install --no-save miniflare@4), or set SKIP_RUNTIME_TESTS=1 to leave this test out on purpose.');

const ACCOUNT = '0'.repeat(32);
const STORE = 'lead-store';
const A = 'https://larkfield.example';
const B = 'https://tidewater.example';
// A date that Cloudflare's local runtime, as installed for a run, knows: the same one as in lead-capture.test.js.
const DATE = '2026-07-01';

// The go-live module's settings for a built site: the script is the build's own form
// function, taken first for the form's address alone, and the lead store is named.
const settingsFor = (build, site, more = {}) => checkSettings({
  site,
  workerName: `site-${site}`,
  accountId: ACCOUNT,
  previews: true,
  compatibilityDate: DATE,
  handler: './worker/lead-handler.js',
  handlerPaths: [build.site.forms.action],
  leadStore: { service: STORE },
  htmlHandling: 'force-trailing-slash',
  notFoundHandling: '404-page',
  plan: 'paid',
  ...more,
}, { baseDir: build.out, env: {} });

// A stand-in Cloudflare with nothing on the account, and a way to connect a site's publisher to it.
async function cloudflare(t) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('published');
  t.after(async () => { await fake.close(); fs.rmSync(work, { recursive: true, force: true }); });
  const said = [];
  const connect = (settings) => connectPublisher({
    settings,
    stateDir: path.join(work, `state-${settings.site}`),
    apiBase: fake.apiBase,
    env: { CLOUDFLARE_API_TOKEN: key },
    fetch: localOnlyFetch,
    log: (line) => said.push(line),
    sleep: noWait,
  });
  return { fake, key, work, said, connect };
}

// The form as the built page serves it: its address and its hidden fields, read from the page.
function formOf(html) {
  const form = /<form[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/.exec(html)[0];
  return {
    action: /action="([^"]+)"/.exec(form)[1],
    hidden: Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]])),
  };
}
// What a browser sends for that form with scripts off.
const plainPost = (origin, action, fields, ip) => [`${origin}${action}`, {
  method: 'POST',
  redirect: 'manual',
  headers: { origin, 'content-type': 'application/x-www-form-urlencoded', referer: `${origin}/contact/`, 'cf-connecting-ip': ip },
  body: new URLSearchParams(fields).toString(),
}];

test('the names the go-live module gives the link and the token are the names the form function reads', () => {
  const source = fs.readFileSync(path.join(root, 'core', 'foundation', 'forms', 'lead-handler.js'), 'utf8');
  assert.equal(LEAD_STORE_BINDING, 'LEAD_STORE');
  assert.equal(LEAD_STORE_TOKEN_BINDING, 'LEAD_STORE_TOKEN');
  assert.ok(source.includes(`env.${LEAD_STORE_BINDING}.fetch(`), 'the form function reaches the store through env.LEAD_STORE');
  assert.ok(new RegExp(`env\\.${LEAD_STORE_TOKEN_BINDING}\\b`).test(source), 'and reads its token from env.LEAD_STORE_TOKEN');
});

test('with the store linked and no token set, the form tells the visitor to write, at once, and the store is not asked', async () => {
  const asked = [];
  const said = [];
  const post = (env, deps = {}) => handleLead(new Request(`${A}/api/lead`, {
    method: 'POST',
    headers: { origin: A, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Hello', [TRAP_FIELD]: '' }),
  }), env, { log: (line) => said.push(line), ...deps });
  const linked = { fetch: async (url, init) => { asked.push([String(url), init.headers.authorization ?? null]); return Response.json({ ok: true }, { status: 201 }); } };

  const res = await post({ LEAD_STORE: linked });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { ok: false, error: 'not_configured', message: 'We could not take your details just now. Please write to us directly.' });
  assert.deepEqual(asked, [], 'the store takes nothing without the token, so it is not asked');
  assert.deepEqual(said, ['lead not kept: the lead store is bound, and this site\'s token for it is not set (LEAD_STORE_TOKEN)']);
  assert.equal(res.headers.get('set-cookie'), null);
  // A form that would have been refused anyway is refused as before: the answer gives nothing away about the token.
  const bad = await handleLead(new Request(`${A}/api/lead`, { method: 'POST', headers: { origin: A, 'content-type': 'application/json' }, body: JSON.stringify({ name: '', email: 'x' }) }), { LEAD_STORE: linked }, { log: () => {} });
  assert.equal(bad.status, 422);

  // With the token it is asked, with the token.
  const kept = await post({ LEAD_STORE: linked, LEAD_STORE_TOKEN: 'made-up-token-for-this-test' });
  assert.equal(kept.status, 200);
  assert.deepEqual(asked, [['https://lead-store/v1/leads', 'Bearer made-up-token-for-this-test']]);
  // A store reached by its address is asked as before, token or not: that store may be another's.
  const byAddress = [];
  const away = await post({ LEAD_STORE_URL: 'https://store.agency.example/v1/leads' }, { fetch: async (url, init) => { byAddress.push([String(url), init.headers.authorization ?? null]); return Response.json({ ok: true }, { status: 201 }); } });
  assert.equal(away.status, 200);
  assert.deepEqual(byAddress, [['https://store.agency.example/v1/leads', null]]);
});

test('a built site published through the go-live module keeps an enquiry in the lead store, for that site alone', { timeout: 120000 }, async (t) => {
  const a = await built(sample);
  const b = await built(minimal);
  const { fake, key, work, said, connect } = await cloudflare(t);

  // The lead store itself, on its database stand-in, behind the Worker "lead-store" of the account.
  const kept = await makeStore();
  const reached = [];
  fake.addWorker(STORE, {
    handler: (request) => { reached.push(`${request.method} ${new URL(request.url).pathname}`); return kept.store.fetch(request, kept.env, { waitUntil() {} }); },
  });
  const leads = async () => (await kept.db.prepare('SELECT site_id, name, email, page, host FROM leads ORDER BY received_at, name').all()).results;
  // Its database, which "live" reads the site's offers from with Cloudflare's key.
  const databaseId = 'ef'.repeat(16);
  fake.addDatabase(databaseId, kept.db);
  fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: databaseId }] });

  const settingsA = await settingsFor(a, 'larkfield');
  const settingsB = await settingsFor(b, 'tidewater');
  const siteA = connect(settingsA);
  const siteB = connect(settingsB);
  const returned = [];

  // The first publish. There is no version before it, so no token to carry: the version
  // goes up with the link alone, and says so.
  const one = await siteA.publish(a.pub, { message: 'First' });
  returned.push(one);
  assert.equal(one.version, 1);
  assert.deepEqual(one.leadStore, { service: STORE, token: 'not set' });
  const uploaded = fake.inspect(settingsA.workerName).versions;
  assert.equal(uploaded.length, 1);
  // What went up beside the files: the link to the lead store, and the form's options as the
  // site's own settings give them, read from the build. This fails when the link is missing.
  assert.deepEqual(uploaded[0].bindings, [
    { type: 'assets', name: 'ASSETS' },
    { type: 'service', name: 'LEAD_STORE', service: STORE },
    { type: 'plain_text', name: 'LEAD_PATH', text: '/api/lead' },
    { type: 'plain_text', name: 'THANKS_PATH', text: '/thanks/' },
    { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'off' },
    { type: 'plain_text', name: 'CAMPAIGN_TAGS', text: 'after_yes' },
  ]);
  assert.deepEqual(uploaded[0].config, { html_handling: 'force-trailing-slash', not_found_handling: '404-page', run_worker_first: ['/api/lead'] });
  assert.equal(uploaded[0].moduleSource, fs.readFileSync(path.join(a.out, 'worker', 'lead-handler.js'), 'utf8'), 'the script is the build\'s own form function');

  // Seen at the version's own address, before anything is live: the contact page is there,
  // and its form tells the visitor to write. Nothing is kept, and the store is not asked.
  const preview = one.previewUrl;
  const page = await fake.siteFetch(`${preview}/contact/`);
  assert.equal(page.status, 200);
  const form = formOf(await page.text());
  assert.equal(form.action, '/api/lead');
  const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };
  const early = await fake.siteFetch(`${preview}${form.action}`, {
    method: 'POST',
    headers: { origin: preview, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ...mira, ...form.hidden, [TRAP_FIELD]: '' }),
  });
  assert.equal(early.status, 503);
  assert.deepEqual(await early.json(), { ok: false, error: 'not_configured', message: 'We could not take your details just now. Please write to us directly.' });
  assert.deepEqual(await leads(), []);
  assert.deepEqual(reached, []);
  // And it does not go live like that unless somebody says so.
  fake.attachDomain(new URL(A).host, settingsA.workerName);
  await assert.rejects(siteA.makeLive(1), /Version 1 was not made live: its form could keep no enquiry/);
  assert.equal(fake.inspect(settingsA.workerName).deployments.length, 0);

  // The site is made known to the store, which hands out its write token. The token is set
  // at Cloudflare as the Worker's secret, as a person does it with Cloudflare's own tool. The
  // go-live module is given nothing.
  // The store is told the site's offers as its build names them, as "store-token" tells it.
  const larkfield = await kept.addSite('larkfield', { name: a.site.name, origin: A, notify_to: ['office@larkfield.example'], offers: storeOffersOf(a.manifest.lead_offers) });
  fake.setSecret(settingsA.workerName, 'LEAD_STORE_TOKEN', larkfield.write);

  // "live" sends the same copy once more, Cloudflare carries the token into it, and it goes live.
  const live = await siteA.makeLive(1);
  returned.push(live);
  assert.equal(live.live, true);
  assert.equal(live.reuploaded, true);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  assert.equal((await siteA.verify(1, { baseUrl: A, fetch: fake.siteFetch })).ok, true, 'every file of the build is served, byte for byte');

  // An enquiry from the live site's own contact form, as a browser sends it with scripts off.
  const livePage = await fake.siteFetch(`${A}/contact/`);
  const liveForm = formOf(await livePage.text());
  const sent = await fake.siteFetch(...plainPost(A, liveForm.action, { ...mira, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.10'));
  assert.equal(sent.status, 303, await sent.text());
  assert.equal(sent.headers.get('location'), liveForm.hidden.thanks);
  assert.equal((await fake.siteFetch(`${A}${liveForm.hidden.thanks}`)).status, 200, 'and the thank-you page is there');
  assert.deepEqual(await leads(), [{ site_id: 'larkfield', name: 'Mira Okafor', email: 'mira.okafor@visitor.example', page: '/contact/', host: 'larkfield.example' }]);
  assert.deepEqual(reached, ['POST /v1/leads']);

  // A second site on the same account and the same store. Before its own token is set it
  // keeps nothing, whatever the first site has; with its own token, its enquiries are its own.
  returned.push(await siteB.publish(b.pub));
  fake.attachDomain(new URL(B).host, settingsB.workerName);
  await siteB.makeLive(1, { withoutToken: true });
  const formB = formOf(await (await fake.siteFetch(`${B}/contact/`)).text());
  const tomas = { name: 'Tomas Lindqvist', email: 'tomas@visitor.example', message: 'Do you take on small jobs?' };
  const unkept = await fake.siteFetch(...plainPost(B, formB.action, { ...tomas, ...formB.hidden, [TRAP_FIELD]: '' }, '203.0.113.11'));
  assert.equal(unkept.status, 503);
  assert.equal((await leads()).length, 1);
  const tidewater = await kept.addSite('tidewater', { name: b.site.name, origin: B, notify_to: ['hello@tidewater.example'] });
  fake.setSecret(settingsB.workerName, 'LEAD_STORE_TOKEN', tidewater.write);
  returned.push(await siteB.makeLive(1));
  const keptB = await fake.siteFetch(...plainPost(B, formB.action, { ...tomas, ...formB.hidden, [TRAP_FIELD]: '' }, '203.0.113.11'));
  assert.equal(keptB.status, 303, await keptB.text());
  assert.deepEqual((await leads()).map((lead) => [lead.site_id, lead.name]), [['larkfield', 'Mira Okafor'], ['tidewater', 'Tomas Lindqvist']]);
  // Each client sees its own enquiries through the store, and not the other's.
  const listA = await kept.call(larkfield.manage, 'GET', '/v1/leads');
  const listB = await kept.call(tidewater.manage, 'GET', '/v1/leads');
  assert.deepEqual(listA.data.leads.map((lead) => lead.name), ['Mira Okafor']);
  assert.deepEqual(listB.data.leads.map((lead) => lead.name), ['Tomas Lindqvist']);

  // The next version of the first site: the token is carried over at once, with nothing set again.
  const changed = path.join(work, 'second-build');
  fs.cpSync(a.pub, changed, { recursive: true });
  fs.appendFileSync(path.join(changed, 'robots.txt'), '\n# a second build\n');
  const two = await siteA.publish(changed, { message: 'Second' });
  returned.push(two);
  assert.equal(two.version, 2);
  assert.deepEqual(two.leadStore, { service: STORE, token: 'carried' });
  returned.push(await siteA.makeLive(2));
  const ilse = { name: 'Ilse van Dam', email: 'ilse@visitor.example', message: 'A question about the survey.' };
  assert.equal((await fake.siteFetch(...plainPost(A, liveForm.action, { ...ilse, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.12'))).status, 303);
  // And taken back to the first version, the form still keeps what it is given.
  returned.push(await siteA.takeBack());
  const jonas = { name: 'Jonas Weber', email: 'jonas@visitor.example', message: 'Please call me back.' };
  assert.equal((await fake.siteFetch(...plainPost(A, liveForm.action, { ...jonas, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.13'))).status, 303);
  assert.deepEqual((await leads()).filter((lead) => lead.site_id === 'larkfield').map((lead) => lead.name).sort(), ['Ilse van Dam', 'Jonas Weber', 'Mira Okafor']);
  assert.equal((await leads()).filter((lead) => lead.site_id === 'tidewater').length, 1);

  // The tokens went from the store to Cloudflare and never through the go-live module: they
  // are in nothing it returned, said or wrote down. Nor is the account's key.
  const written = fs.readdirSync(work, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.parentPath.includes('state-')).map((entry) => path.join(entry.parentPath, entry.name));
  assert.ok(written.length > 10);
  for (const secret of [larkfield.write, tidewater.write, key]) {
    assert.equal(JSON.stringify([returned, said]).includes(secret), false);
    for (const file of written) assert.equal(fs.readFileSync(file).includes(Buffer.from(secret)), false, file);
  }
  // The lead store's own Worker was looked at and never changed: its one version is the one
  // this test deployed, which reads the store's database.
  assert.deepEqual(fake.inspect(STORE).versions.map((version) => version.bindings), [[{ type: 'd1', name: 'DB', database_id: databaseId }]]);
  assert.ok(fake.calls.filter((call) => call.path.endsWith(`/workers/${STORE}`)).every((call) => call.method === 'GET'));
});

test('what the go-live module uploaded, run in Cloudflare\'s local runtime, keeps an enquiry in the lead store', { skip, timeout: 240000 }, async (t) => {
  need();
  const a = await built(sample);
  const { fake, work, connect } = await cloudflare(t);
  fake.addWorker(STORE);
  const settings = await settingsFor(a, 'larkfield');
  const site = connect(settings);
  const one = await site.publish(a.pub);
  assert.deepEqual(one.leadStore, { service: STORE, token: 'not set' });

  // A version, as the stand-in holds it after the upload, turned into the local runtime's
  // own terms and nothing added: its script, its files with their settings, and exactly the
  // bindings the upload named. A link the upload did not name is not there.
  let round = 0;
  const siteWorker = (version) => {
    const dir = path.join(work, `uploaded-${round += 1}`);
    for (const [address, file] of version.files) {
      fs.mkdirSync(path.dirname(path.join(dir, address)), { recursive: true });
      fs.writeFileSync(path.join(dir, address), file.bytes);
    }
    const worker = { name: settings.workerName, modules: true, compatibilityDate: version.compatibility_date, script: version.moduleSource, serviceBindings: {}, bindings: {} };
    for (const binding of version.bindings) {
      if (binding.type === 'assets') {
        worker.assets = {
          directory: dir,
          binding: binding.name,
          routerConfig: { has_user_worker: true, static_routing: { user_worker: version.config.run_worker_first } },
          assetConfig: { html_handling: version.config.html_handling, not_found_handling: version.config.not_found_handling },
        };
      } else if (binding.type === 'service') worker.serviceBindings[binding.name] = binding.service;
      else if (binding.type === 'secret_text') worker.bindings[binding.name] = binding.text;
      else assert.fail(`a binding of a kind this test does not know: ${binding.type}`);
    }
    return worker;
  };
  const ADMIN = `trial-admin-${randomUUID()}`;
  const options = (version) => ({
    workers: [
      siteWorker(version),
      {
        name: STORE,
        modules: true,
        modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
        modulesRoot: path.join(root, 'lead-store'),
        scriptPath: path.join(root, 'lead-store', 'src', 'worker.js'),
        compatibilityDate: DATE,
        d1Databases: { DB: 'lead-store-trial' },
        bindings: { ADMIN_TOKEN_SHA256: createHash('sha256').update(ADMIN).digest('hex'), MAIL_FROM: 'notices@mail.agency.example' },
        serviceBindings: { MAIL_STANDIN: async () => Response.json({ id: 'kept' }) },
      },
    ],
  });

  // First the version of the first publish, which has the link and no token.
  const first = fake.inspect(settings.workerName).versions[0];
  const mf = new Miniflare(options(first));
  t.after(() => mf.dispose());
  const d1 = () => mf.getD1Database('DB', STORE);
  const rows = async () => (await (await d1()).prepare('SELECT site_id, name, page FROM leads').all()).results;
  const admin = async (method, address, body) => {
    const res = await (await mf.getWorker(STORE)).fetch(`https://lead-store/v1/admin${address}`, { method, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const schema = fs.readdirSync(path.join(root, 'lead-store', 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(root, 'lead-store', 'migrations', f), 'utf8')).join('\n');
  for (const one_ of schema.replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await (await d1()).prepare(one_).run();
  assert.equal((await admin('PUT', '/sites/larkfield', { name: a.site.name, origin: A, notify_to: ['office@larkfield.example'] })).status, 201);
  const token = (await admin('POST', '/sites/larkfield/tokens', { scope: 'write' })).data.token;

  const contact = async () => formOf(await (await mf.dispatchFetch(`${A}/contact/`)).text());
  const send = async (fields, ip) => mf.dispatchFetch(...plainPost(A, '/api/lead', fields, ip));
  const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };

  const before = await contact();
  assert.equal(before.action, '/api/lead');
  const early = await send({ ...mira, ...before.hidden, [TRAP_FIELD]: '' }, '203.0.113.10');
  assert.equal(early.status, 503, 'with the link and no token, the visitor is told to write');
  await early.text();
  assert.deepEqual(await rows(), []);

  // The token is set at Cloudflare, not given to the go-live module, and "live" sends the
  // copy again so that it carries it.
  fake.setSecret(settings.workerName, 'LEAD_STORE_TOKEN', token);
  // The store here runs in Cloudflare's local runtime, and the stand-in's Worker of that name
  // has no database the go-live module could read the site's offers from: they are held to
  // the store's list in publisher/test/offers.test.js, and not compared here.
  const live = await site.makeLive(1, { offersDiffer: true });
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  const state = fake.inspect(settings.workerName);
  const liveVersion = state.versions.find((version) => version.id === state.liveVersionId);
  assert.equal(liveVersion.id, live.cloudflareVersionId, 'what is live is the go-live module\'s own upload');
  assert.deepEqual(liveVersion.bindings.map((binding) => [binding.type, binding.name]), [['assets', 'ASSETS'], ['service', 'LEAD_STORE'], ['secret_text', 'LEAD_STORE_TOKEN']]);

  await mf.setOptions(options(liveVersion));
  const now = await contact();
  const kept = await send({ ...mira, ...now.hidden, [TRAP_FIELD]: '' }, '203.0.113.10');
  assert.equal(kept.status, 303, await kept.text());
  assert.equal(kept.headers.get('location'), now.hidden.thanks);
  assert.deepEqual(await rows(), [{ site_id: 'larkfield', name: 'Mira Okafor', page: '/contact/' }]);
  // The pages are served as the build has them, from the files that went up.
  const home = await mf.dispatchFetch(`${A}/`);
  assert.equal(await home.text(), fs.readFileSync(path.join(a.pub, 'index.html'), 'utf8'));
  assert.equal((await mf.dispatchFetch(`${A}/no-such-page/`)).status, 404);
});
