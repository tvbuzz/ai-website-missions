// A form sent on a site that site control published reaches the lead store.
//
// Every part as it is: site control's server, the joined generator's sample
// site (case studies in a folder of their own included), the go-live module
// (publisher/) behind golive.js, and the lead store (lead-store/) on its
// database stand-in. Cloudflare is the go-live module's local stand-in
// (publisher/test/fake-cloudflare.js): the lead store is a Worker of the
// account there, its database bound as DB, as the store's read-me deploys it.
// Nothing reaches past this machine, the key is made up on every run, and
// every person and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { makeStore } from '../../lead-store/test/helpers.js';
import { TRAP_FIELD } from '../../core/foundation/forms/names.js';
import { GoLivePublisher } from '../src/golive.js';
import { world, tool } from './helpers.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');
const STORE = 'lead-store';

// The account at the stand-in, with the lead store on it, live, its database bound as DB.
async function cloud({ storeOnAccount = true, storeHasDatabase = true } = {}) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const kept = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  // Every statement the store's database is given, by anyone, in order.
  const statements = [];
  const prepare = kept.db.prepare.bind(kept.db);
  kept.db.prepare = (sql) => { statements.push(String(sql)); return prepare(sql); };
  const reached = [];
  if (storeOnAccount) {
    const databaseId = crypto.randomBytes(16).toString('hex');
    fake.addDatabase(databaseId, kept.db);
    fake.addWorker(STORE, { handler: (request) => { reached.push(`${request.method} ${new URL(request.url).pathname}`); return kept.store.fetch(request, kept.env, { waitUntil() {} }); } });
    const bindings = [{ type: 'd1', name: 'DB', database_id: databaseId }, { type: 'plain_text', name: 'MAIL_FROM', text: 'notices@mail.agency.example' }];
    fake.deployVersion(STORE, { bindings: storeHasDatabase ? bindings : bindings.slice(1), live: true });
    // The store as it should have been deployed, for a test that mends it.
    fake.mendStore = () => fake.deployVersion(STORE, { bindings, live: true });
  }
  const said = [];
  const make = (extra = {}) => ({ sites, db, bucket, dataDir }) => new GoLivePublisher({ sites, db, bucket, dataDir, log: (entry) => { said.push(entry); if (process.env.SAY) console.error(JSON.stringify(entry).slice(0, 400)); }, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, sleep: noWait, leadStore: STORE, ...extra });
  const leads = async () => (await kept.db.prepare('SELECT site_id, name, email, page FROM leads ORDER BY received_at, name').all()).results;
  const storeSites = async () => (await kept.db.prepare('SELECT id, name, origin, notify_to FROM sites ORDER BY id').all()).results;
  return { fake, key, kept, statements, reached, said, make, leads, storeSites };
}

// The form as the built page serves it: its address and its hidden fields.
function formOf(html) {
  const form = /<form[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/.exec(html)[0];
  return {
    action: /action="([^"]+)"/.exec(form)[1],
    hidden: Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]])),
  };
}
// What a browser sends for that form with scripts off.
const plainPost = (live, action, fields, ip) => {
  const origin = new URL(live).origin;
  return [new URL(action, live).href, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded', referer: `${origin}/contact/`, 'cf-connecting-ip': ip },
    body: new URLSearchParams(fields).toString(),
  }];
};

test('a form sent on a site that site control published reaches the lead store, for that site alone', { timeout: 300000 }, async () => {
  const { fake, key, kept, statements, reached, said, make, leads, storeSites } = await cloud();
  // Two sites, each seeded from the joined sample, each previewed and published once.
  let w = null;
  try {
    w = await world({ publisher: make() });
    const north = await w.server.publisher.liveUrl('north');
    const south = await w.server.publisher.liveUrl('south');

    // The first publish set each site's token: the store has each site, under its
    // own id, with the name and address of its settings, and its client's sign-in
    // address as the one it tells of each enquiry.
    const inStore = await storeSites();
    assert.deepEqual(inStore.map((s) => [s.id, s.origin, JSON.parse(s.notify_to)]), [['north', 'https://larkfield.example', ['north@example.test']], ['south', 'https://larkfield.example', ['south@example.test']]]);
    assert.ok(inStore.every((s) => s.name.length > 0));

    // What went live on each live Worker: the build's own form function, linked to the
    // store, with its token and its options, as Cloudflare binds them.
    const hosting = await w.server.publisher.hostingOf('north');
    const state = fake.inspect(hosting.worker);
    const liveVersion = state.versions.find((v) => v.id === state.liveVersionId);
    // The options are the build's own record of them (build.json, "form"), each
    // one it names: the visitor cookie too, which the sample leaves off.
    assert.deepEqual(liveVersion.bindings.map((b) => [b.type, b.name]).sort(), [['assets', 'ASSETS'], ['plain_text', 'CAMPAIGN_TAGS'], ['plain_text', 'LEAD_PATH'], ['plain_text', 'THANKS_PATH'], ['plain_text', 'VISITOR_COOKIE'], ['secret_text', 'LEAD_STORE_TOKEN'], ['service', 'LEAD_STORE']]);
    assert.equal(liveVersion.bindings.find((b) => b.name === 'VISITOR_COOKIE').text, 'off');
    assert.deepEqual(liveVersion.config.run_worker_first, ['/api/lead']);
    // The preview Worker is not linked: a preview's form keeps nothing.
    const previewState = fake.inspect(hosting.previewWorker);
    for (const v of previewState.versions) assert.equal(v.bindings.some((b) => b.type === 'service' || b.name === 'LEAD_STORE_TOKEN'), false);

    // An enquiry from the live site's own contact form, as a browser sends it with scripts off.
    const form = formOf(await (await fake.siteFetch(`${north}contact/`)).text());
    assert.equal(form.action, '/api/lead');
    const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };
    const sent = await fake.siteFetch(...plainPost(north, form.action, { ...mira, ...form.hidden, [TRAP_FIELD]: '' }, '203.0.113.10'));
    assert.equal(sent.status, 303, await sent.text());
    assert.equal(sent.headers.get('location'), form.hidden.thanks);
    assert.equal((await fake.siteFetch(new URL(form.hidden.thanks, north).href)).status, 200, 'and the thank-you page is there');
    assert.deepEqual(await leads(), [{ site_id: 'north', name: 'Mira Okafor', email: 'mira.okafor@visitor.example', page: '/contact/' }]);
    assert.deepEqual(reached, ['POST /v1/leads']);

    // The other site's form keeps its own, under its own site.
    const formSouth = formOf(await (await fake.siteFetch(`${south}contact/`)).text());
    const tomas = { name: 'Tomas Lindqvist', email: 'tomas@visitor.example', message: 'Do you take on small jobs?' };
    assert.equal((await fake.siteFetch(...plainPost(south, formSouth.action, { ...tomas, ...formSouth.hidden, [TRAP_FIELD]: '' }, '203.0.113.11'))).status, 303);
    assert.deepEqual((await leads()).map((l) => [l.site_id, l.name]), [['north', 'Mira Okafor'], ['south', 'Tomas Lindqvist']]);

    // A change by conversation, to a case study in a folder of its own: previewed,
    // published, and the form of the new version keeps what it is sent at once.
    // The token is carried over by Cloudflare; the store is not asked for
    // another. Going live reads the store's list of the site's offers, and
    // writes nothing there.
    const statementsBefore = statements.length;
    const edit = await tool(w.server, w.north, 'edit_page', { path: '/case-studies/business-park-heating/', title: 'A business park that stopped heating empty units' });
    assert.equal(edit.isError, false, edit.said);
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, false, preview.said);
    const published = await tool(w.server, w.north, 'publish', { version: preview.data.version });
    assert.equal(published.isError, false, published.said);
    assert.match(await (await fake.siteFetch(`${north}case-studies/business-park-heating/`)).text(), /A business park that stopped heating empty units/);
    const second = statements.slice(statementsBefore);
    assert.ok(second.length >= 1, 'going live read the store\'s offers');
    assert.deepEqual(second.filter((sql) => !/^\s*SELECT\b/i.test(sql)), [], 'the second publish wrote nothing to the store\'s database');
    const ilse = { name: 'Ilse van Dam', email: 'ilse@visitor.example', message: 'A question about the survey.' };
    assert.equal((await fake.siteFetch(...plainPost(north, form.action, { ...ilse, ...form.hidden, [TRAP_FIELD]: '' }, '203.0.113.12'))).status, 303);
    // And taken back to the version before, the form still keeps what it is given.
    const back = await tool(w.server, w.north, 'undo', { to_version: 1, make_live: true });
    assert.equal(back.isError, false, back.said);
    assert.doesNotMatch(await (await fake.siteFetch(`${north}case-studies/business-park-heating/`)).text(), /stopped heating empty units/);
    const jonas = { name: 'Jonas Weber', email: 'jonas@visitor.example', message: 'Please call me back.' };
    assert.equal((await fake.siteFetch(...plainPost(north, form.action, { ...jonas, ...form.hidden, [TRAP_FIELD]: '' }, '203.0.113.13'))).status, 303);
    assert.deepEqual((await leads()).filter((l) => l.site_id === 'north').map((l) => l.name).sort(), ['Ilse van Dam', 'Jonas Weber', 'Mira Okafor']);

    // The site came to the store with the offers its build names. A client may
    // change an offer's words by conversation; its key and its file stay, so
    // going live finds the two lists the same and goes ahead, and the store's
    // list then has the new words.
    const offersAt = async (site) => JSON.parse((await kept.db.prepare('SELECT offers FROM sites WHERE id = ?').bind(site).first()).offers);
    assert.deepEqual(Object.keys(await offersAt('north')).sort(), ['audit-checklist', 'briefing', 'survey-call']);
    const reworded = await tool(w.server, w.north, 'update_settings', { lead_offers: [{ key: 'survey-call', title: 'Ask for a site survey this month' }] });
    assert.equal(reworded.isError, false, reworded.said);
    const preview3 = await tool(w.server, w.north, 'preview');
    assert.equal(preview3.isError, false, preview3.said);
    const published3 = await tool(w.server, w.north, 'publish', { version: preview3.data.version });
    assert.equal(published3.isError, false, published3.said);
    assert.equal((await offersAt('north'))['survey-call'].title, 'Ask for a site survey this month');
    assert.deepEqual(Object.keys(await offersAt('south')).sort(), ['audit-checklist', 'briefing', 'survey-call']);
    assert.notEqual((await offersAt('south'))['survey-call'].title, 'Ask for a site survey this month', 'the other site\'s list is its own');

    // The tokens went from the step to Cloudflare in one call each, and are in nothing
    // the server wrote: not its log, its database or its file storage. Nor is the key.
    const tokens = [];
    for (const site of ['north', 'south']) {
      const h = await w.server.publisher.hostingOf(site);
      const v = fake.inspect(h.worker).versions.flatMap((x) => x.bindings).find((b) => b.name === 'LEAD_STORE_TOKEN' && b.type === 'secret_text');
      assert.ok(v?.text, `site ${site} has its token at Cloudflare`);
      tokens.push(v.text);
    }
    assert.notEqual(tokens[0], tokens[1]);
    const stored = [];
    for (const o of (await w.server.bucket.list({ prefix: '' })).objects) stored.push(Buffer.from(await (await w.server.bucket.get(o.key)).arrayBuffer()).toString('latin1'));
    const rows = JSON.stringify((await w.server.db.prepare('SELECT * FROM sites').all()).results);
    for (const secret of [...tokens, key]) {
      assert.equal(JSON.stringify(said).includes(secret), false, 'not in the log');
      assert.equal(rows.includes(secret), false, 'not in the database');
      assert.equal(stored.some((text) => text.includes(secret)), false, 'not in the file storage');
    }
    assert.ok(said.some((e) => /the lead store's token: set; the site in the store: added/.test(e.publisher)), JSON.stringify(said.slice(-5)));
    // The lead store's own Worker was looked at and never changed.
    assert.deepEqual(fake.inspect(STORE).versions.length, 1);
  } finally { await w?.close(); await fake.close(); }
});

test('with no lead store on the account, nothing of a site goes up with a form linked to nowhere, and the client is told', { timeout: 300000 }, async () => {
  const { fake, said, make } = await cloud({ storeOnAccount: false });
  let w = null;
  try {
    w = await world({ publisher: make(), live: false });
    // The go-live module looks for the store before it saves a build that names it:
    // the preview is refused, in words for the client, and nothing is live.
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, true);
    assert.match(preview.said, /could not be put up for a preview: The place where the site's enquiries are kept is not set up on the host, so nothing was put up/);
    const hosting = await w.server.publisher.hostingOf('north');
    assert.equal(hosting.live, null, 'nothing is live');
    assert.throws(() => fake.inspect(hosting.worker), /does not exist/, 'the live Worker was not even made');
    assert.ok(said.some((e) => e.level === 'error' && /has no Worker of that name/.test(e.publisher)), 'the studio sees why in the log');
    // Nothing can be published, since nothing was previewed.
    const published = await tool(w.server, w.north, 'publish', { version: 1 });
    assert.equal(published.isError, true);
  } finally { await w?.close(); await fake.close(); }
});

test('a token that cannot be set keeps the site from going live, and the next publish, once the store is put right, sets it', { timeout: 300000 }, async () => {
  const { fake, said, make, leads } = await cloud({ storeHasDatabase: false });
  let w = null;
  try {
    w = await world({ publisher: make(), live: false });
    // The store's Worker is there, so the build goes up; its database is not bound, so
    // the token cannot be set, and the switch stops: nothing is live with a form that
    // would take enquiries and keep none.
    const preview = await tool(w.server, w.north, 'preview');
    assert.equal(preview.isError, false, preview.said);
    const refused = await tool(w.server, w.north, 'publish', { version: preview.data.version });
    assert.equal(refused.isError, true);
    assert.match(refused.said, /not linked to the place its enquiries are kept yet, so the site was not made live/);
    const hosting = await w.server.publisher.hostingOf('north');
    assert.equal(hosting.live, null);
    assert.equal(fake.inspect(hosting.worker).deployments.length, 0);
    assert.ok(said.some((e) => e.level === 'error' && /the lead store's token could not be set/.test(e.publisher)), JSON.stringify(said.filter((e) => e.level === 'error')));

    // The studio puts the store right. The next publish sets the token and goes live,
    // and the form keeps what it is sent.
    fake.mendStore();
    const published = await tool(w.server, w.north, 'publish', { version: preview.data.version });
    assert.equal(published.isError, false, published.said);
    const live = await w.server.publisher.liveUrl('north');
    const form = formOf(await (await fake.siteFetch(`${live}contact/`)).text());
    const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };
    assert.equal((await fake.siteFetch(...plainPost(live, form.action, { ...mira, ...form.hidden, [TRAP_FIELD]: '' }, '203.0.113.10'))).status, 303);
    assert.deepEqual((await leads()).map((l) => [l.site_id, l.name]), [['north', 'Mira Okafor']]);
  } finally { await w?.close(); await fake.close(); }
});

test('a store whose list of offers no longer agrees with the site stops a publish, in words the client can pass on, until it is put right', { timeout: 300000 }, async () => {
  const { fake, kept, said, make } = await cloud();
  let w = null;
  try {
    w = await world({ publisher: make(), live: false });
    const first = await tool(w.server, w.north, 'preview');
    assert.equal((await tool(w.server, w.north, 'publish', { version: first.data.version })).isError, false);
    // Someone takes an offer out of the store's list by hand.
    const offersAt = async () => JSON.parse((await kept.db.prepare('SELECT offers FROM sites WHERE id = ?').bind('north').first()).offers);
    const all = await offersAt();
    const { briefing: _gone, ...fewer } = all;
    await kept.db.prepare('UPDATE sites SET offers = ? WHERE id = ?').bind(JSON.stringify(fewer), 'north').run();
    // The next change cannot go live: a form's "briefing" would bring nothing.
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Since 2009' })).isError, false);
    const next = await tool(w.server, w.north, 'preview');
    assert.equal(next.isError, false, next.said);
    const refused = await tool(w.server, w.north, 'publish', { version: next.data.version });
    assert.equal(refused.isError, true);
    assert.match(refused.said, /do not agree, so the site was not changed/);
    assert.doesNotMatch(refused.said, /store-admin|offers-differ|Cloudflare/);
    assert.equal((await w.server.publisher.hostingOf('north')).live, first.data.version);
    assert.ok(said.some((e) => e.level === 'error' && /briefing/.test(e.publisher)), 'the studio sees which offer');
    // The studio puts the store's list back; the same version then goes live.
    await kept.db.prepare('UPDATE sites SET offers = ? WHERE id = ?').bind(JSON.stringify(all), 'north').run();
    const published = await tool(w.server, w.north, 'publish', { version: next.data.version });
    assert.equal(published.isError, false, published.said);
    assert.equal((await w.server.publisher.hostingOf('north')).live, next.data.version);
  } finally { await w?.close(); await fake.close(); }
});
