// The form's plain options: a site's settings name them, every version goes up
// with them, and the real form function, published through the module, does
// what they say. And the stop for a build whose form the published site would
// not answer.
//
// The script here is the form function itself (core/foundation/forms/
// lead-handler.js, copied beside the settings as a build does), the store a
// stand-in that knows each site by its token (with-store.js), and Cloudflare
// the local fake. Every name, address and value is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { localOnlyFetch, madeUpKey, noWait, ROOT, filesUnder } from './helpers.js';
import { standInStore } from './with-store.js';
import { checkSettings, connectPublisher, planPublish, buildDigest, readBuild, FormRefused, postTargetsOf } from '../src/index.js';
import { shapeOf, versionBody } from '../src/upload.js';
import { formBindings, LEAD_PATH, THANKS_PATH, ALLOWED_ORIGIN, VISITOR_COOKIE, LEAD_LIMITER, CAMPAIGN_TAGS, CAMPAIGN_FROM_ADDRESS, DEFAULT_LEAD_PATH } from '../src/form-options.js';
import { run } from '../src/cli.js';

const HANDLER_SOURCE = join(ROOT, '..', 'core', 'foundation', 'forms', 'lead-handler.js');
const ACCOUNT = '0'.repeat(32);
const SITE = 'form-options-site';
const WORKER = 'site-form-options';
const STORE = 'lead-store';
const ORIGIN = 'https://www.example.com';
const COOKIE = '__Host-lv';

const page = (title, body = '', head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body><h1>${title}</h1>${body}</body></html>\n`;
const contactForm = (action) =>
  `<form class="lead-form" method="post" action="${action}" data-lead-form><input name="name"><input name="email"><input type="hidden" name="hold_blank" value=""><button type="submit">Send</button></form>`;

// A small built site: a home page, a contact page with the form, a thank-you
// page and a not-found page. action: where the contact form posts.
async function siteWithForm(work, name, { action = '/api/enquiry', extra = {} } = {}) {
  const dir = join(work, name);
  const files = {
    'index.html': page('Home', '<p><a href="/contact/">Contact</a></p>'),
    'contact/index.html': page('Contact', contactForm(action)),
    'thanks/index.html': page('Thank you'),
    '404.html': page('Not found'),
    ...extra,
  };
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue;
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

// The settings of the site, with the form function as its script.
async function settingsOf(work, more = {}) {
  await copyFile(HANDLER_SOURCE, join(work, 'lead-handler.js'));
  const raw = {
    site: SITE,
    workerName: WORKER,
    accountId: ACCOUNT,
    previews: true,
    compatibilityDate: '2026-07-01',
    handler: './lead-handler.js',
    handlerPaths: ['/api/enquiry'],
    leadStore: { service: STORE },
    htmlHandling: 'auto-trailing-slash',
    notFoundHandling: '404-page',
    plan: 'paid',
    ...more,
  };
  for (const name of Object.keys(raw)) if (raw[name] === undefined) delete raw[name];
  return checkSettings(raw, { baseDir: work, env: {} });
}

async function setUpSite(t, more = {}) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = await mkdtemp(join(tmpdir(), 'form-options-'));
  t.after(async () => {
    await fake.close();
    await rm(work, { recursive: true, force: true });
  });
  const store = standInStore();
  fake.addWorker(STORE, { handler: store.handler });
  const logs = [];
  const connect = (settings) =>
    connectPublisher({ settings, stateDir: join(work, 'state'), apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, log: (line) => logs.push(line), sleep: noWait });
  const settings = await settingsOf(work, more);
  // The site's token for the store, set at Cloudflare as a person or the
  // store-token step sets it: the publisher is given nothing.
  const giveToken = () => fake.setSecret(WORKER, 'LEAD_STORE_TOKEN', store.issue(SITE));
  return { fake, work, store, logs, connect, settings, publisher: connect(settings), giveToken, key };
}

// What a browser sends: the form as JSON from the page's script, or as a plain post.
const asJson = (path, fields, headers = {}) => [
  `${ORIGIN}${path}`,
  { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', accept: 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers }, body: JSON.stringify(fields) },
];
const plainPost = (path, fields) => [
  `${ORIGIN}${path}`,
  { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.8' }, body: new URLSearchParams(fields).toString() },
];
// "consent": the visitor's yes, as the page's script sends it on a site with a
// consent gate. The form function sets the cookie after a yes only.
const visitor = { name: 'A Visitor', email: 'visitor@example.com', message: 'Hello', hold_blank: '', consent: 'yes' };

test('the names sent are the names the form function reads', async () => {
  const source = await readFile(HANDLER_SOURCE, 'utf8');
  for (const name of [LEAD_PATH, THANKS_PATH, ALLOWED_ORIGIN, VISITOR_COOKIE, LEAD_LIMITER, CAMPAIGN_TAGS, CAMPAIGN_FROM_ADDRESS]) {
    assert.match(source, new RegExp(`env\\.${name}\\b`), name);
  }
  assert.ok(source.includes(`env.LEAD_PATH || '${DEFAULT_LEAD_PATH}'`), 'and the default address is the one the gate holds builds to');
});

// The core's form function reads CAMPAIGN_TAGS, and the settings take the
// option; a site's own script that never reads it has the option refused.
// "unasked" also sends CAMPAIGN_FROM_ADDRESS, as the build's sketch has it.
test('the campaign tags\' way goes up by the names the form function reads', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'form-options-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  assert.deepEqual((await settingsOf(work, { form: { campaignTags: 'none' } })).form, { campaignTags: 'none' });
  await writeFile(join(work, 'blind.js'), 'export default { async fetch() { return new Response(\'ok\'); } };\n');
  await assert.rejects(
    settingsOf(work, { handler: './blind.js', handlerPaths: ['/api/lead'], leadStore: undefined, form: { campaignTags: 'none' } }),
    /"form\.campaignTags" is given, and the site's script never reads CAMPAIGN_TAGS: the option would do nothing/,
  );
  // A script of the site's own that reads it.
  await writeFile(join(work, 'tags.js'), 'export default { async fetch(request, env) { return new Response(String(env.CAMPAIGN_TAGS)); } };\n');
  const tagsSettings = (form) => settingsOf(work, { handler: './tags.js', handlerPaths: ['/api/lead'], leadStore: undefined, form });
  for (const way of ['none', 'after_yes', 'unasked']) {
    const settings = await tagsSettings({ campaignTags: way, visitorCookie: undefined });
    assert.deepEqual(formBindings(settings.form), [
      { type: 'plain_text', name: 'CAMPAIGN_TAGS', text: way },
      ...(way === 'unasked' ? [{ type: 'plain_text', name: 'CAMPAIGN_FROM_ADDRESS', text: 'on' }] : []),
    ]);
  }
  for (const bad of ['None', 'off', '', true, null]) {
    await assert.rejects(tagsSettings({ campaignTags: bad }), /"form\.campaignTags" must be the site's way with campaign tags, as its build chose it: "none", "after_yes", "unasked"/);
  }
  // In the digest, and after the other plain options in the body.
  const all = await tagsSettings({ campaignTags: 'none' });
  const files = [{ path: '/index.html', sha256: 'a'.repeat(64), size: 1 }];
  const digest = (settings) => buildDigest({ files, workerSource: 'x', shape: shapeOf(settings) });
  assert.notEqual(digest(all), digest(await tagsSettings({ campaignTags: 'unasked' })));
  assert.notEqual(digest(all), digest(await tagsSettings(undefined)));
  assert.deepEqual(
    versionBody({ shape: shapeOf(all), special: {}, workerSource: all.worker.source, completionToken: 'c', message: 'm', tag: 'build-1', carryToken: false, draft: false }).bindings.at(-1),
    { type: 'plain_text', name: 'CAMPAIGN_TAGS', text: 'none' },
  );
});

test('each version goes up with the form\'s options, as plain text and a rate limit, beside the files and the store', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'form-options-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const settings = await settingsOf(work, {
    form: { visitorCookie: false, rateLimit: { period: 60, namespaceId: '1001', limit: 5 }, thanks: '/thanks/', path: '/api/enquiry', allowedOrigin: ORIGIN },
  });
  const body = (draft) => versionBody({ shape: shapeOf(settings), special: {}, workerSource: settings.worker.source, completionToken: 'c', message: 'm', tag: 'build-1', carryToken: true, draft });
  const options = [
    { type: 'plain_text', name: 'LEAD_PATH', text: '/api/enquiry' },
    { type: 'plain_text', name: 'THANKS_PATH', text: '/thanks/' },
    { type: 'plain_text', name: 'ALLOWED_ORIGIN', text: ORIGIN },
    { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'off' },
    { type: 'ratelimit', name: 'LEAD_LIMITER', namespace_id: '1001', simple: { limit: 5, period: 60 } },
  ];
  assert.deepEqual(body(false).bindings, [
    { type: 'assets', name: 'ASSETS' },
    { type: 'service', name: 'LEAD_STORE', service: STORE },
    { type: 'inherit', name: 'LEAD_STORE_TOKEN', version_id: 'latest' },
    ...options,
  ]);
  // A draft has the same options and still no link to the store.
  assert.deepEqual(body(true).bindings, [{ type: 'assets', name: 'ASSETS' }, { type: 'inherit', name: 'LEAD_STORE_TOKEN', version_id: 'latest' }, ...options]);
  assert.deepEqual(formBindings({ visitorCookie: true }), [{ type: 'plain_text', name: 'VISITOR_COOKIE', text: 'on' }]);

  // A site that names no options goes up exactly as before, and its shape and
  // digest are what they were.
  const plain = await settingsOf(work);
  assert.equal(plain.form, null);
  assert.equal('form' in shapeOf(plain), false);
  assert.equal(formBindings(plain.form).length, 0);
  const files = [{ path: '/index.html', sha256: 'a'.repeat(64), size: 1 }];
  const digest = (shape) => buildDigest({ files, workerSource: 'x', shape });
  assert.equal(digest(shapeOf(plain)), digest({ ...shapeOf(plain) }));
  // Options are part of what a version is, in any order the settings write them.
  assert.notEqual(digest(shapeOf(settings)), digest(shapeOf(plain)));
  const reordered = await settingsOf(work, { form: { path: '/api/enquiry', allowedOrigin: ORIGIN, thanks: '/thanks/', rateLimit: { limit: 5, namespaceId: '1001', period: 60 }, visitorCookie: false } });
  assert.equal(digest(shapeOf(reordered)), digest(shapeOf(settings)));
  const cookieOn = await settingsOf(work, { form: { ...reordered.form, visitorCookie: true } });
  assert.notEqual(digest(shapeOf(cookieOn)), digest(shapeOf(settings)));
});

test('a site published with its form at another address and the cookie on answers there and sets the cookie; switched off, it sets none and takes the old one away', async (t) => {
  const { fake, work, store, publisher, connect, giveToken, settings } = await setUpSite(t, { form: { path: '/api/enquiry', visitorCookie: true, thanks: '/thanks/' } });
  const site = await siteWithForm(work, 'site');
  const one = await publisher.publish(site);
  fake.attachDomain(new URL(ORIGIN).host, WORKER);
  giveToken();
  const live = await publisher.makeLive(one.version);
  assert.equal(live.live, true);
  assert.deepEqual(live.leadStore, { service: STORE, token: 'carried' });
  const uploaded = fake.inspect(WORKER).versions.at(-1);
  assert.deepEqual(
    uploaded.bindings.filter((binding) => binding.type === 'plain_text'),
    [
      { type: 'plain_text', name: 'LEAD_PATH', text: '/api/enquiry' },
      { type: 'plain_text', name: 'THANKS_PATH', text: '/thanks/' },
      { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'on' },
    ],
  );

  // The form's own address answers, keeps the enquiry and gives the cookie.
  const sent = await fake.siteFetch(...asJson('/api/enquiry', visitor));
  assert.equal(sent.status, 200, await sent.clone().text());
  assert.deepEqual(await sent.json(), { ok: true, thanks: '/thanks/' });
  const cookie = sent.headers.get('set-cookie');
  assert.match(cookie ?? '', new RegExp(`^${COOKIE}=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+; Path=/; Max-Age=15552000; Secure; HttpOnly; SameSite=Lax$`));
  assert.equal(store.of(SITE).length, 1);
  // The browser is known by it at the form's address.
  const pair = cookie.split(';')[0];
  assert.deepEqual(await (await fake.siteFetch(`${ORIGIN}/api/enquiry`, { headers: { cookie: pair } })).json(), { ok: true, known: true });
  // A plain post with no page of its own to go back to goes to the thank-you page of the settings.
  const plain = await fake.siteFetch(...plainPost('/api/enquiry', { name: 'B Visitor', email: 'b@example.com', hold_blank: '' }));
  assert.equal(plain.status, 303);
  assert.equal(plain.headers.get('location'), '/thanks/');
  assert.equal(store.of(SITE).length, 2);
  // The function's default address is no form now: the files answer there.
  const old = await fake.siteFetch(...asJson('/api/lead', visitor));
  assert.equal(old.status, 404);
  assert.equal(store.of(SITE).length, 2);

  // The client wants the cookie off. Same build, new settings: a new version.
  const off = await settingsOf(work, { form: { path: '/api/enquiry', visitorCookie: false, thanks: '/thanks/' } });
  const offPublisher = connect(off);
  const two = await offPublisher.publish(site);
  assert.equal(two.version, 2, 'a change of option is a new version');
  assert.equal((await offPublisher.makeLive(2)).live, true);
  assert.deepEqual(fake.inspect(WORKER).versions.at(-1).bindings.find((binding) => binding.name === 'VISITOR_COOKIE'), { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'off' });
  const quiet = await fake.siteFetch(...asJson('/api/enquiry', { ...visitor, email: 'c@example.com' }));
  assert.equal(quiet.status, 200);
  assert.equal(quiet.headers.get('set-cookie'), null, 'no cookie is set');
  assert.equal(store.of(SITE).length, 3);
  // A browser that still holds the cookie from before is not known, and is told to drop it.
  const before = await fake.siteFetch(`${ORIGIN}/api/enquiry`, { headers: { cookie: pair } });
  assert.deepEqual(await before.json(), { ok: true, known: false });
  assert.equal(before.headers.get('set-cookie'), `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);

  // Back to version 1, whose copy Cloudflare no longer holds: it goes up
  // again with the options it was saved with, not those of today's settings.
  fake.forgetVersion(WORKER, uploaded.id);
  const back = await offPublisher.makeLive(1);
  assert.equal(back.live, true);
  assert.equal(back.reuploaded, true);
  assert.deepEqual(fake.inspect(WORKER).versions.at(-1).bindings.find((binding) => binding.name === 'VISITOR_COOKIE'), { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'on' });
  const again = await fake.siteFetch(...asJson('/api/enquiry', { ...visitor, email: 'd@example.com' }));
  assert.match(again.headers.get('set-cookie') ?? '', new RegExp(`^${COOKIE}=[A-Za-z0-9_-]+\\.`));
  assert.ok(settings.form.visitorCookie);
});

test('the campaign tags\' way reaches the form function of a published site: "unasked" reads a plain post\'s page, "none" keeps no tag', async (t) => {
  const { fake, work, store, publisher, connect, giveToken } = await setUpSite(t, { form: { campaignTags: 'unasked' }, handlerPaths: ['/api/lead'] });
  const site = await siteWithForm(work, 'site', { action: '/api/lead' });
  const one = await publisher.publish(site);
  fake.attachDomain(new URL(ORIGIN).host, WORKER);
  giveToken();
  await publisher.makeLive(one.version);
  assert.deepEqual(
    fake.inspect(WORKER).versions.at(-1).bindings.filter((binding) => binding.type === 'plain_text'),
    [{ type: 'plain_text', name: 'CAMPAIGN_TAGS', text: 'unasked' }, { type: 'plain_text', name: 'CAMPAIGN_FROM_ADDRESS', text: 'on' }],
  );
  // With scripts off a form carries no tags of its own: the function reads them from the page the browser names.
  const [url, init] = plainPost('/api/lead', { name: 'P Visitor', email: 'p@example.com', hold_blank: '' });
  const plain = await fake.siteFetch(url, { ...init, headers: { ...init.headers, referer: `${ORIGIN}/contact/?utm_source=news&utm_campaign=spring` } });
  assert.equal(plain.status, 303);
  assert.deepEqual(store.of(SITE).at(-1).campaign, { utm_source: 'news', utm_campaign: 'spring' });

  // The same build with the way "none": a new version, and no tag is kept, however it came.
  const none = connect(await settingsOf(work, { form: { campaignTags: 'none' }, handlerPaths: ['/api/lead'] }));
  const two = await none.publish(site);
  assert.equal(two.version, 2, 'a change of way is a new version');
  await none.makeLive(2);
  assert.deepEqual(
    fake.inspect(WORKER).versions.at(-1).bindings.filter((binding) => binding.type === 'plain_text'),
    [{ type: 'plain_text', name: 'CAMPAIGN_TAGS', text: 'none' }],
  );
  const sent = await fake.siteFetch(...asJson('/api/lead', { ...visitor, email: 'q@example.com', campaign: { utm_source: 'news' } }));
  assert.equal(sent.status, 200, await sent.clone().text());
  assert.deepEqual(store.of(SITE).at(-1).campaign, {});
  const plainNone = await fake.siteFetch(url, { ...init, headers: { ...init.headers, referer: `${ORIGIN}/contact/?utm_source=news` }, body: new URLSearchParams({ name: 'R Visitor', email: 'r@example.com', hold_blank: '', utm_source: 'typed' }).toString() });
  assert.equal(plainNone.status, 303);
  assert.deepEqual(store.of(SITE).at(-1).campaign, {});
});

// A build laid out as the generator lays it out: <name>/build.json beside
// <name>/public/, the form's options recorded in build.json as the site's own
// settings give them.
async function generatorBuild(work, name, form, { action = '/api/enquiry' } = {}) {
  const pub = await siteWithForm(join(work, name), 'public', { action });
  await writeFile(join(work, name, 'build.json'), `${JSON.stringify({ core: { name: 'made-up-core', version: '0.0.0' }, draft: false, form, pages: [] })}\n`);
  return pub;
}

test('a build that records the form\'s options goes up with them, the go-live settings naming none, and the published function does what they say', async (t) => {
  const { fake, work, store, publisher, giveToken, settings, logs } = await setUpSite(t);
  assert.equal(settings.form, null);
  const pub = await generatorBuild(work, 'gen', { path: '/api/enquiry', thanks: '/thanks/', visitor_cookie: true, campaign_tags: 'none' });
  const one = await publisher.publish(pub);
  fake.attachDomain(new URL(ORIGIN).host, WORKER);
  giveToken();
  assert.equal((await publisher.makeLive(one.version)).live, true);
  assert.deepEqual(
    fake.inspect(WORKER).versions.at(-1).bindings.filter((binding) => binding.type === 'plain_text'),
    [
      { type: 'plain_text', name: 'LEAD_PATH', text: '/api/enquiry' },
      { type: 'plain_text', name: 'THANKS_PATH', text: '/thanks/' },
      { type: 'plain_text', name: 'VISITOR_COOKIE', text: 'on' },
      { type: 'plain_text', name: 'CAMPAIGN_TAGS', text: 'none' },
    ],
  );
  assert.equal(logs.some((line) => /records no form options/.test(line)), false);
  // The form's own address answers, keeps the enquiry and gives the cookie, as the site's
  // settings ask, and keeps no campaign tag.
  const sent = await fake.siteFetch(...asJson('/api/enquiry', { ...visitor, campaign: { utm_source: 'made-up-source' } }));
  assert.equal(sent.status, 200, await sent.clone().text());
  assert.match(sent.headers.get('set-cookie') ?? '', new RegExp(`^${COOKIE}=`));
  assert.equal(store.of(SITE).length, 1);
  assert.deepEqual(store.of(SITE)[0].campaign, {});
});

test('a go-live setting that says otherwise than the build\'s record of the form\'s options is refused, before anything is saved or sent', async (t) => {
  const { fake, work, connect } = await setUpSite(t);
  const pub = await generatorBuild(work, 'gen', { path: '/api/enquiry', thanks: '/thanks/', visitor_cookie: false, campaign_tags: 'after_yes' });
  for (const [form, words] of [
    [{ visitorCookie: true }, /"form\.visitorCookie": true, and the site's own settings, as this build records them \(build\.json beside the folder, "form"\), say false/],
    [{ path: '/api/lead' }, /"form\.path": "\/api\/lead", .* say "\/api\/enquiry"/],
    [{ campaignTags: 'none' }, /"form\.campaignTags": "none", .* say "after_yes"/],
    [{ thanks: '/' }, /"form\.thanks": "\/", .* say "\/thanks\/"/],
  ]) {
    const settings = await settingsOf(work, { form });
    await assert.rejects(connect(settings).publish(pub), /So nothing was saved and nothing was sent\.$/);
    await assert.rejects(connect(settings).publish(pub), words);
    await assert.rejects(planPublish({ buildDir: pub, settings }), words);
  }
  assert.equal(fake.calls.length, 0, 'nothing was asked of Cloudflare');
});

test('the rate limit and the allowed origin reach the form function', async (t) => {
  const pages = 'https://pages.example.org';
  const { fake, work, store, publisher, giveToken } = await setUpSite(t, {
    form: { allowedOrigin: pages, rateLimit: { namespaceId: '1001', limit: 2, period: 60 } },
    handlerPaths: ['/api/lead'],
  });
  // The pages are elsewhere; this build holds no form of its own.
  const site = await siteWithForm(work, 'site', { extra: { 'contact/index.html': page('Contact') } });
  const one = await publisher.publish(site);
  fake.attachDomain(new URL(ORIGIN).host, WORKER);
  giveToken();
  await publisher.makeLive(one.version);

  const from = (n) => [`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: pages, 'content-type': 'application/json', accept: 'application/json', 'cf-connecting-ip': '198.51.100.4' }, body: JSON.stringify({ ...visitor, email: `v${n}@example.com` }) }];
  // The browser's cross-origin check is answered for the pages' origin.
  const check = await fake.siteFetch(`${ORIGIN}/api/lead`, { method: 'OPTIONS', headers: { origin: pages } });
  assert.equal(check.status, 204);
  assert.equal(check.headers.get('access-control-allow-origin'), pages);
  // Posts from there are taken, two of them; the third from the same sender meets the fence.
  assert.equal((await fake.siteFetch(...from(1))).status, 200);
  assert.equal((await fake.siteFetch(...from(2))).status, 200);
  const third = await fake.siteFetch(...from(3));
  assert.equal(third.status, 429);
  assert.equal((await third.json()).error, 'rate_limited');
  assert.equal(store.of(SITE).length, 2);
  assert.equal(fake.rateCalls.length, 3);
  assert.ok(fake.rateCalls.every((call) => call.namespace === '1001'));
  // A post from the site's own host is not the pages' origin, and is refused.
  assert.equal((await fake.siteFetch(...asJson('/api/lead', visitor, { 'cf-connecting-ip': '198.51.100.9' }))).status, 403);
});

test('a build whose form posts where the published site would not answer is refused in plain words, before anything is saved or sent', async (t) => {
  const { fake, work, publisher, connect, logs } = await setUpSite(t);
  const site = await siteWithForm(work, 'site');
  // The settings name no form address: the form function answers at /api/lead alone.
  const refusal = await publisher.publish(site).then(() => null, (error) => error);
  assert.ok(refusal instanceof FormRefused, String(refusal));
  assert.equal(
    refusal.message,
    `A form of this build of site "${SITE}" posts to "/api/enquiry" (on /contact/index.html), and the published site would not answer there: ` +
      'the form function answers at "/api/lead" alone when the settings name no other. Say "form": { "path": "/api/enquiry" } in the settings, and keep "/api/enquiry" among the "handlerPaths". ' +
      'So nothing was saved and nothing was sent.',
  );
  assert.equal(fake.calls.length, 0, 'Cloudflare was asked nothing');
  assert.deepEqual(await readdir(join(work, 'state')).catch(() => []), [], 'no record was written');
  assert.deepEqual(logs, []);
  // The dry run stops the same way.
  await assert.rejects(planPublish({ buildDir: site, settings: await settingsOf(work) }), (error) => error instanceof FormRefused && error.message.includes('nothing is planned, and a real publish would save and send nothing'));

  // Another address in the settings than the build's.
  const elsewhere = await settingsOf(work, { form: { path: '/api/other' }, handlerPaths: ['/api/*'] });
  await assert.rejects(connect(elsewhere).publish(site), /posts to "\/api\/enquiry" .* the form function answers at "\/api\/other" alone, the "form\.path" of the settings\. Set "form\.path" to "\/api\/enquiry", or build the site with its form at "\/api\/other"\./);

  // A site with no script of its own.
  const builtIn = await settingsOf(work, { handler: undefined, handlerPaths: undefined, leadStore: undefined });
  await assert.rejects(connect(builtIn).publish(site), /posts to "\/api\/enquiry" .*the settings name no "handler", so the site goes up with the built-in script/);

  // A file of the build answers at the form's address, and the script does not run first there.
  const shadowed = await siteWithForm(work, 'shadowed', { extra: { 'api/enquiry/index.html': page('A page') } });
  const notFirst = await settingsOf(work, { form: { path: '/api/enquiry' }, handlerPaths: ['/api/other'] });
  await assert.rejects(connect(notFirst).publish(shadowed), /a file of the build answers at that address, and the script runs first only for \["\/api\/other"\]\. Add "\/api\/enquiry" to "handlerPaths"/);
  // A rule of _redirects, or a single-page fallback, answers there, and the script does not run first.
  const redirected = await siteWithForm(work, 'redirected', { extra: { _redirects: '/api/:name /contact/ 302\n' } });
  await assert.rejects(connect(notFirst).publish(redirected), /a rule of the build's _redirects answers at that address/);
  const slashRule = await siteWithForm(work, 'slash-rule', { extra: { _redirects: '# moved\n/api/enquiry/ /contact/ 301\n' } });
  await assert.rejects(planPublish({ buildDir: slashRule, settings: notFirst }), /a rule of the build's _redirects answers at that address/);
  const single = await settingsOf(work, { form: { path: '/api/enquiry' }, handlerPaths: ['/api/other'], notFoundHandling: 'single-page-application' });
  await assert.rejects(connect(single).publish(site), /serve the site as a single-page application/);
  await assert.rejects(planPublish({ buildDir: site, settings: single }), (error) => error instanceof FormRefused && /single-page application/.test(error.message));
  // An allowed origin that the pages holding the form do not name as their address: every post would be refused.
  const pinned = await settingsOf(work, { form: { path: '/api/enquiry', allowedOrigin: 'https://pages.example.net' } });
  await assert.rejects(connect(pinned).publish(site), /"form\.allowedOrigin" says the pages are at https:\/\/pages\.example\.net, and the form function refuses a post from any other origin; the build's own pages hold this form, and \/contact\/index\.html does not name https:\/\/pages\.example\.net as its address/);
  const named = await siteWithForm(work, 'named', { extra: { 'contact/index.html': page('Contact', contactForm('/api/enquiry'), '<link rel="canonical" href="https://pages.example.net/contact/">') } });
  // A trailing "/" on the form's address is one the function can be given.
  const slashed = await siteWithForm(work, 'slashed', { action: '/api/enquiry/' });
  const slashSettings = await settingsOf(work, { form: { path: '/api/enquiry/' }, handlerPaths: ['/api/*'] });
  // Neither of these two is refused (the dry run says so without a store).
  await planPublish({ buildDir: named, settings: pinned });
  await planPublish({ buildDir: slashed, settings: slashSettings });
  // Run first there, it goes.
  const first = await settingsOf(work, { form: { path: '/api/enquiry' }, handlerPaths: ['/api/enquiry'] });
  assert.equal((await connect(first).publish(shadowed)).version, 1);
  assert.equal(fake.calls.length > 0, true);
});

test('the command line refuses such a build with the same words', async (t) => {
  const { work } = await setUpSite(t);
  const site = await siteWithForm(work, 'site');
  const settingsFile = join(work, 'settings.json');
  await writeFile(settingsFile, JSON.stringify({ site: SITE, workerName: WORKER, accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './lead-handler.js', handlerPaths: ['/api/enquiry'] }));
  const out = [];
  const err = [];
  const code = await run(['dry-run', site, '--settings', settingsFile], { out: (line) => out.push(line), err: (line) => err.push(line), env: {} });
  assert.notEqual(code, 0);
  assert.match(err.join('\n'), /posts to "\/api\/enquiry" \(on \/contact\/index\.html\), and the published site would not answer there/);
});

test('which addresses count as a form\'s: posts on the site\'s own host, read as a browser reads the page', () => {
  const read = (html, path = '/contact/index.html', handling = 'auto-trailing-slash') => postTargetsOf(Buffer.from(html, 'latin1'), path, handling);
  const at = (...args) => read(...args).paths;
  assert.deepEqual(at(page('x', contactForm('/api/enquiry'))), ['/api/enquiry']);
  // Method: only a post. A search form is no form for the script.
  assert.deepEqual(at('<form action="/search"><input name="q"></form><form method="GET" action="/x"></form><form method="dialog"></form>'), []);
  assert.deepEqual(at('<FORM METHOD=Post ACTION=/api/enquiry></FORM>'), ['/api/enquiry']);
  assert.deepEqual(at('<form method="p&#111;st" action="/api/enquiry"></form>'), ['/api/enquiry']);
  // A browser does not trim the method: " post " is no method it knows, so GET.
  assert.deepEqual(at('<form method=" post " action="/api/enquiry"></form>'), []);
  // Not a form: in a comment, a script's text, a text area, an end tag.
  assert.deepEqual(at('<!-- <form method="post" action="/a"> --><script>var f = \'<form method="post" action="/b">\';</script><textarea><form method="post" action="/c"></textarea></form method="post" action="/d">'), []);
  // A template's form is not in the page, but its script often puts it there: it counts.
  assert.deepEqual(at('<template><form method="post" action="/e"></form></template>'), ['/e']);
  // Relative addresses, against the page's own address or its base.
  assert.deepEqual(at('<form method="post" action="send"></form>'), ['/contact/send']);
  assert.deepEqual(at('<form method="post" action="send"></form>', '/contact.html', 'auto-trailing-slash'), ['/send']);
  assert.deepEqual(at('<base href="/api/"><form method="post" action="lead"></form>'), ['/api/lead']);
  // No address, or an empty one: the page itself.
  assert.deepEqual(at('<form method="post"></form>'), ['/contact/']);
  assert.deepEqual(at('<form method="post" action=""></form>', '/contact/index.html', 'drop-trailing-slash'), ['/contact']);
  // Character references, and the query, which the function does not look at.
  assert.deepEqual(at('<form method="post" action="&#x2F;api&#47;enquiry?from=contact&amp;x=1"></form>'), ['/api/enquiry']);
  // A name without its ";" is read only for the old few, and not before "=".
  assert.deepEqual(at('<form method="post" action="/a&sol1"></form>'), ['/a&sol1']);
  assert.deepEqual(at('<form method="post" action="/a&amp1"></form>'), ['/a&amp1']);
  assert.deepEqual(at('<form method="post" action="/a&amp/b"></form>'), ['/a&/b']);
  assert.deepEqual(at('<form method="post" action="/a&amp=b"></form>'), ['/a&amp=b']);
  // Another host is that host's to answer; the page's own host, written in full, is the site's.
  assert.deepEqual(at('<form method="post" action="https://forms.agency.example/in"></form>'), []);
  assert.deepEqual(read('<link rel="canonical" href="https://www.example.com/contact/"><form method="post" action="https://www.example.com/api/enquiry"></form>'), { paths: ['/api/enquiry'], canonical: ORIGIN });
  // The host, not the origin: http:// or another port on that host is still the site.
  assert.deepEqual(at('<link rel="canonical" href="https://www.example.com/contact/"><form method="post" action="http://www.example.com/api/enquiry"></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<form method="post" action="mailto:office@example.com"></form>'), []);
  // An address a browser cannot read sends nothing.
  assert.deepEqual(at('<form method="post" action="https://exa mple.com:99999/x"></form>'), []);
  // Submit controls send their form: by formmethod, else the form's method, to formaction, else the form's action.
  assert.deepEqual(at('<form action="/search"><button formaction="/api/enquiry" formmethod="post">Go</button><button formaction="/find" formmethod="get">Find</button></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<form action="/api/enquiry"><button formmethod="post">Go</button></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<form action="/api/enquiry"><input type="image" src="go.png" formmethod="POST"></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<form method="post" action="/a"><button formaction="/b">Go</button></form>'), ['/a', '/b']);
  assert.deepEqual(at('<form action="/search"><button formaction="/api/enquiry">Go</button></form>'), []);
  assert.deepEqual(at('<form method="post" action="/a"><input type="submit" formaction="/b" formmethod="get"></form>'), ['/a']);
  // Not a submit control, or outside any form: sends nothing.
  assert.deepEqual(at('<button formmethod="post" formaction="/z">Go</button><form action="/s"><button type="button" formmethod="post" formaction="/x">Go</button><input type="text" formmethod="post" formaction="/y"></form>'), []);
  assert.deepEqual(at('<form action="/s"><button type="reset" formmethod="post">Go</button><button type="nonsense" formmethod="post">Go</button></form>'), ['/s']);
  // A form inside an open form is passed over by a browser: its controls belong to the first. The
  // generous reading, which knows no end tags, takes the second for the form: both count.
  assert.deepEqual(at('<form action="/s"><form method="post" action="/x"><button formmethod="post">Go</button></form>').sort(), ['/s', '/x']);
  // A form's end tag ends it; a template's form is no open form for what follows.
  assert.deepEqual(at('<form action="/a"></form><form action="/b"><button formmethod="post">Go</button></form>'), ['/b']);
  assert.deepEqual(at('<template><form action="/t"></template><form action="/b"><button formmethod="post">Go</button></form>'), ['/b']);
  // An end tag or a template that only one way of reading the page sees hides nothing: with scripts
  // on, the <noscript> below is text and the button sends the search form by POST.
  assert.deepEqual(at('<form action="/search"><noscript></form></noscript><button formmethod="post" formaction="/api/enquiry">Go</button></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<math></math><script>t = \'<template>\';</script><form method="post" action="/api/enquiry"></form>'), ['/api/enquiry']);
  // A <base> in a template is none; one in a <noscript> counts with scripts off, and not with them on: both are read.
  assert.deepEqual(at('<template><base href="/api/"></template><form method="post" action="lead"></form>'), ['/contact/lead']);
  assert.deepEqual(at('<noscript><base href="/api/"></noscript><form method="post" action="lead"></form>').sort(), ['/api/lead', '/contact/lead']);
  assert.deepEqual(at('<noscript><base href="/old/"></noscript><base href="/api/"><form method="post" action="lead"></form>').sort(), ['/api/lead', '/old/lead']);
  // A canonical address in a template names no host of the site's.
  assert.deepEqual(read('<template><link rel="canonical" href="https://www.example.com/"></template><form method="post" action="https://www.example.com/api/enquiry"></form>'), { paths: [], canonical: null });
  // Stripped at the ends as a browser strips: the space and the controls, not a no-break space. An
  // action of only spaces is not empty: it reads as the base, here the page.
  assert.deepEqual(at('<form method="post" action=" /api/enquiry\t"></form>'), ['/api/enquiry']);
  assert.deepEqual(at('<form method="post" action="/api/enquiry&#160;"></form>'), ['/api/enquiry%C2%A0']);
  assert.deepEqual(at('<base href="/api/"><form method="post" action=" "></form>'), ['/api/']);
  // Numbers with leading zeros, and the number nothing.
  assert.deepEqual(at('<form method="post" action="&#x000002f;api&#0000047;lead&#0;"></form>'), ['/api/lead%EF%BF%BD']);
  // A tag that the page's end cuts off still counts.
  assert.deepEqual(at('<form method="post" action="/api/enq'), ['/api/enq']);
  // The canonical address of a page with no form of its own, and one on the page's own made-up host, is none.
  assert.equal(read('<link rel="canonical" href="/contact/"><form method="post" action="/api/enquiry"></form>').canonical, null);
});

test('the settings for the form\'s options are held to what the form function takes', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'form-options-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const bad = async (form, pattern, more = {}) => assert.rejects(settingsOf(work, { form, ...more }), pattern);
  await bad('on', /"form" must be an object/);
  await bad({ cookie: true }, /unknown field "form\.cookie"/);
  await bad({ path: 'api/lead' }, /"form\.path" must be the form's address/);
  await bad({ path: '/' }, /"form\.path" must be the form's address/);
  await bad({ path: '/api/../lead' }, /"form\.path" must be the form's address/);
  await bad({ path: '/api/lead?x=1' }, /"form\.path" must be the form's address/);
  await bad({ thanks: 'https://elsewhere.example/' }, /"form\.thanks" must be a page of the site/);
  await bad({ thanks: '//elsewhere.example/' }, /"form\.thanks" must be a page of the site/);
  await bad({ allowedOrigin: 'https://www.example.com/' }, /"form\.allowedOrigin" must be the origin/);
  await bad({ allowedOrigin: 'http://www.example.com' }, /"form\.allowedOrigin" must be the origin/);
  await bad({ visitorCookie: 'off' }, /"form\.visitorCookie" must be true or false/);
  await bad({ rateLimit: { namespaceId: 1001, limit: 5, period: 60 } }, /namespaceId" must be the rate limit's namespace/);
  await bad({ rateLimit: { namespaceId: '1001', limit: 0, period: 60 } }, /"form\.rateLimit\.limit" must be a whole number/);
  await bad({ rateLimit: { namespaceId: '1001', limit: 5, period: 30 } }, /"form\.rateLimit\.period" must be 10 or 60/);
  await bad({ rateLimit: { namespaceId: '1001', limit: 5, period: 60, mitigationTimeout: 60 } }, /unknown field "form\.rateLimit\.mitigationTimeout"/);
  await bad({ visitorCookie: true }, /"form" needs a "handler"/, { handler: undefined, handlerPaths: undefined, leadStore: undefined });
  // A script that reads none of them: the option would do nothing.
  await writeFile(join(work, 'other.js'), 'export default { async fetch(request, env) { return env.ASSETS.fetch(request); } };\n');
  await bad({ visitorCookie: true }, /"form\.visitorCookie" is given, and the site's script never reads VISITOR_COOKIE: the option would do nothing/, { handler: './other.js', leadStore: undefined });
  // And what is right is kept as it was given.
  const good = await settingsOf(work, { form: { path: '/api/enquiry', thanks: '/thanks/', allowedOrigin: ORIGIN, visitorCookie: false, rateLimit: { namespaceId: '1001', limit: 5, period: 10 } } });
  assert.deepEqual(good.form, { path: '/api/enquiry', thanks: '/thanks/', allowedOrigin: ORIGIN, visitorCookie: false, rateLimit: { namespaceId: '1001', limit: 5, period: 10 } });
});

test('a build with no form, a form to another host, or a site whose script is not the form function is published as before', async (t) => {
  const { work, connect, fake } = await setUpSite(t);
  const quiet = await siteWithForm(work, 'quiet', { extra: { 'contact/index.html': page('Contact', '<form action="/search"><input name="q"></form>') } });
  const away = await siteWithForm(work, 'away', { action: 'https://forms.agency.example/in' });
  assert.equal((await connect(await settingsOf(work)).publish(quiet)).version, 1);
  assert.equal((await connect(await settingsOf(work)).publish(away)).version, 2);
  // Another script, which takes forms under its own paths and reads no LEAD_PATH.
  await writeFile(join(work, 'own.js'), 'export default { async fetch(request, env) { return new URL(request.url).pathname.startsWith("/api/forms/") ? new Response("ok") : env.ASSETS.fetch(request); } };\n');
  const own = await siteWithForm(work, 'own', { action: '/api/forms/contact' });
  const ownSettings = await settingsOf(work, { handler: './own.js', handlerPaths: ['/api/forms/*'], leadStore: undefined });
  assert.equal((await connect(ownSettings).publish(own)).version, 3);
  assert.ok(fake.calls.length > 0);
  // readBuild names the forms it found, with their pages.
  assert.deepEqual([...(await readBuild(own)).posts], [['/api/forms/contact', ['/contact/index.html']]]);
  assert.deepEqual(await filesUnder(own), ['404.html', 'contact/index.html', 'index.html', 'thanks/index.html']);
});
