// A site's form options are written once: in the site's own settings (site.json), which the
// generator builds from. The generator records them in build.json beside the build ("form"),
// and the go-live module (publisher/) reads them from there, as it reads the site's offers.
// Its own settings may not say otherwise: a differing "form.path", "form.thanks",
// "form.visitorCookie" or "form.campaignTags" there is refused before anything is saved or
// sent. Two options are the go-live settings' alone: "allowedOrigin" and "rateLimit".
//
// This file builds real sites and publishes them to the go-live module's local stand-in for
// Cloudflare: nothing is deployed, and no account is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { sample, copyOf, tmp } from './helpers.js';
import { checkSettings, connectPublisher, planPublish, formOfBuild, FormOptionsRefused } from '../publisher/src/index.js';
import { run } from '../publisher/src/cli.js';
import { startFakeCloudflare } from '../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../publisher/test/helpers.js';

const ACCOUNT = '0'.repeat(32);

// A site whose own settings ask for everything that differs from the form function's
// defaults: its form at /api/contact, the cookie that recognises a returning visitor, and
// campaign tags kept unasked.
const asked = () => copyOf(sample, (edit) => edit('site.json', (site) => {
  site.forms.action = '/api/contact';
  site.forms.visitor_cookie = true;
  site.serves = { ...(site.serves || {}), only_places_without_consent_rule: true };
}));
const buildOf = (dir, name = 'form-build') => buildSite({ siteDir: dir, outDir: tmp(name), quiet: true });

// The go-live settings for a built site: the build's own form function, run first for the
// form's address. form: any form options the go-live settings say.
const settingsFor = (build, { form, handler = './worker/lead-handler.js', site = 'form-trial' } = {}) => checkSettings({
  site,
  workerName: `site-${site}`,
  accountId: ACCOUNT,
  previews: true,
  compatibilityDate: '2026-07-01',
  handler,
  handlerPaths: [build.site.forms.action],
  htmlHandling: 'force-trailing-slash',
  notFoundHandling: '404-page',
  plan: 'paid',
  ...(form ? { form } : {}),
}, { baseDir: build.out, env: {} });

async function goLive(t, settings) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('form-go-live');
  t.after(async () => { await fake.close(); fs.rmSync(work, { recursive: true, force: true }); });
  const said = [];
  const publisher = connectPublisher({ settings, stateDir: path.join(work, 'state'), apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, log: (line) => said.push(line), sleep: noWait });
  return { fake, key, work, said, publisher, versions: () => {
    // No Worker at all is no version at all: a refusal comes before the Worker is made.
    try { return fake.inspect(settings.workerName).versions; } catch (error) { if (error.code === 10007) return []; throw error; }
  } };
}

const textBindings = (version) => Object.fromEntries(version.bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text]));

test('the build records the form\'s options as the site\'s own settings give them', async () => {
  const b = await buildOf(asked());
  assert.deepEqual(b.manifest.form, { path: '/api/contact', thanks: '/thanks/', visitor_cookie: true, campaign_tags: 'unasked' });
  // The same as the sketch of the deploy settings says, which the build writes beside it.
  const vars = JSON.parse(fs.readFileSync(path.join(b.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars;
  assert.deepEqual(vars, { LEAD_PATH: '/api/contact', THANKS_PATH: '/thanks/', CAMPAIGN_TAGS: 'unasked', VISITOR_COOKIE: 'on', CAMPAIGN_FROM_ADDRESS: 'on' });
  // A form that goes to another host has no address on this one, and asks for no cookie here.
  const away = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.action = 'https://forms.example.com/lead'; site.forms.visitor_cookie = true; })));
  assert.deepEqual(away.manifest.form, { path: null, thanks: '/thanks/', visitor_cookie: false, campaign_tags: 'after_yes' });
  // Another thank-you page, a full address on the site's own host, and a site with no
  // analytics tags, which keeps no campaign tags: each as its settings say.
  const other = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => {
    site.forms.thanks = '/contact/';
    site.forms.action = `${site.origin}/api/enquiry`;
    delete site.analytics;
  })));
  assert.deepEqual(other.manifest.form, { path: '/api/enquiry', thanks: '/contact/', visitor_cookie: false, campaign_tags: 'none' });
});

test('a version goes up with the form\'s options of the site\'s own settings, though the go-live settings name none', async (t) => {
  const b = await buildOf(asked());
  const settings = await settingsFor(b);
  assert.equal(settings.form, null, 'the go-live settings say nothing of the form');
  const { publisher, versions, work } = await goLive(t, settings);
  const one = await publisher.publish(b.pub, { message: 'First' });
  assert.equal(one.version, 1);
  const [version] = versions();
  // Before, this build was refused: its form is at /api/contact, and the go-live settings
  // named no path. And the cookie and the campaign tags' way went up only if said twice.
  assert.deepEqual(textBindings(version), { LEAD_PATH: '/api/contact', THANKS_PATH: '/thanks/', VISITOR_COOKIE: 'on', CAMPAIGN_TAGS: 'unasked', CAMPAIGN_FROM_ADDRESS: 'on' });
  // The dry run plans the same.
  const plan = await planPublish({ buildDir: b.pub, settings });
  const create = plan.calls.find((call) => call.step === 'create a version');
  assert.ok(create, plan.calls.map((call) => call.step).join(', '));
  assert.deepEqual(textBindings({ bindings: create.body.bindings }), textBindings(version));
  // And a dry run against the record knows the version for the same: its digest counts the
  // options read from the build, as the publish's did.
  const again = await planPublish({ buildDir: b.pub, settings, stateDir: path.join(work, 'state') });
  assert.equal(again.unchanged, true);
  assert.equal(again.version, 1);
});

test('a go-live setting that differs from the site\'s own is refused, before anything is saved or sent', async (t) => {
  const b = await buildOf(asked());
  const cases = [
    [{ visitorCookie: false }, /"form\.visitorCookie": false, and the site's own settings, as this build records them \(build\.json beside the folder, "form"\), say true/],
    [{ campaignTags: 'after_yes' }, /"form\.campaignTags": "after_yes", .* say "unasked"/],
    [{ path: '/api/lead' }, /"form\.path": "\/api\/lead", .* say "\/api\/contact"/],
    [{ thanks: '/' }, /"form\.thanks": "\/", .* say "\/thanks\/"/],
  ];
  for (const [form, words] of cases) {
    const settings = await settingsFor(b, { form });
    const { publisher, fake, work, versions } = await goLive(t, settings);
    await assert.rejects(publisher.publish(b.pub, { message: 'Second statement' }), (error) => {
      assert.ok(error instanceof FormOptionsRefused, error.message);
      assert.match(error.message, words);
      assert.match(error.message, /The site's own settings are the one statement of the form's options: take "form\.\w+" out of the go-live settings, or change the site's settings and build again\. So nothing was saved and nothing was sent\.$/);
      return true;
    }, JSON.stringify(form));
    assert.equal(versions().length, 0, 'nothing went up');
    assert.equal(fake.calls.length, 0, 'nothing was asked of Cloudflare');
    assert.equal(fs.existsSync(path.join(work, 'state', settings.site)), false, 'nothing was saved');
    // The dry run plans nothing, with the same words.
    await assert.rejects(planPublish({ buildDir: b.pub, settings }), (error) => error instanceof FormOptionsRefused && words.test(error.message) && /So nothing is planned, and a real publish would save and send nothing\.$/.test(error.message));
  }
  // A path where the site's form goes to another host is a second statement too.
  const away = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.action = 'https://forms.example.com/lead'; })));
  const settings = await checkSettings({ site: 'away', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: ['/api/lead'], form: { path: '/api/lead' } }, { baseDir: away.out, env: {} });
  const { publisher } = await goLive(t, settings);
  await assert.rejects(publisher.publish(away.pub), /say that its form goes to another host/);
});

test('a go-live setting that says the same is taken, and the log says that it can go; the go-live settings\' own two go up beside', async (t) => {
  const b = await buildOf(asked());
  const settings = await settingsFor(b, { form: { path: '/api/contact', visitorCookie: true, allowedOrigin: b.site.origin, rateLimit: { namespaceId: '1001', limit: 5, period: 60 } } });
  const { publisher, said, versions } = await goLive(t, settings);
  const plan = await planPublish({ buildDir: b.pub, settings });
  assert.ok(plan.notes.includes('"form.path", "form.visitorCookie" in the go-live settings say what the site\'s own settings say. The options are read from the build (build.json, "form"), so those lines can go.'), plan.notes.join('\n'));
  await publisher.publish(b.pub);
  assert.ok(said.includes('"form.path", "form.visitorCookie" in the go-live settings say what the site\'s own settings say. The options are read from the build (build.json, "form"), so those lines can go.'), said.join('\n'));
  const [version] = versions();
  assert.deepEqual(textBindings(version), { LEAD_PATH: '/api/contact', THANKS_PATH: '/thanks/', ALLOWED_ORIGIN: b.site.origin, VISITOR_COOKIE: 'on', CAMPAIGN_TAGS: 'unasked', CAMPAIGN_FROM_ADDRESS: 'on' });
  assert.deepEqual(version.bindings.find((binding) => binding.type === 'ratelimit'), { type: 'ratelimit', name: 'LEAD_LIMITER', namespace_id: '1001', simple: { limit: 5, period: 60 } });
});

test('a change to the site\'s own settings is a new version, with no change to the go-live settings', async (t) => {
  const dir = asked();
  const b = await buildOf(dir, 'form-first');
  const settings = await settingsFor(b);
  const { publisher, versions } = await goLive(t, settings);
  await publisher.publish(b.pub);
  // The same build again is the same version.
  assert.equal((await publisher.publish(b.pub)).unchanged, true);
  // The cookie off in site.json, built again into the same folder: a new version, with it off.
  const site = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8'));
  site.forms.visitor_cookie = false;
  fs.writeFileSync(path.join(dir, 'site.json'), JSON.stringify(site, null, 2));
  await buildSite({ siteDir: dir, outDir: b.out, quiet: true });
  const two = await publisher.publish(b.pub);
  assert.equal(two.version, 2);
  assert.equal(textBindings(versions()[1]).VISITOR_COOKIE, 'off');
});

test('a script of the site\'s own that would not do what the site\'s settings ask is refused', async (t) => {
  const b = await buildOf(asked());
  // A script that reads none of the form's options, though it takes the form.
  fs.writeFileSync(path.join(b.out, 'own-handler.js'), 'export default { async fetch(request, env) { return new Response("kept"); } };\n');
  const settings = await settingsFor(b, { handler: './own-handler.js' });
  const { publisher, versions } = await goLive(t, settings);
  await assert.rejects(publisher.publish(b.pub), (error) => error instanceof FormOptionsRefused && /ask for the cookie that recognises a returning visitor .* and the site's script never reads VISITOR_COOKIE: the cookie would never be set/.test(error.message));
  assert.equal(versions().length, 0);
  // Without the cookie, its way with campaign tags is the next thing it would not do.
  const noCookie = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.action = '/api/contact'; site.serves = { only_places_without_consent_rule: true }; })));
  fs.writeFileSync(path.join(noCookie.out, 'own-handler.js'), 'export default { async fetch(request, env) { return new Response("kept"); } };\n');
  await assert.rejects(publisher.publish(noCookie.pub), /give its way with campaign tags as "unasked" .* never reads CAMPAIGN_TAGS/);
  // A site as it comes asks for nothing such a script would not do: it goes up, with no options.
  const plain = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.action = '/api/contact'; })));
  fs.writeFileSync(path.join(plain.out, 'own-handler.js'), 'export default { async fetch(request, env) { return new Response("kept"); } };\n');
  const second = await goLive(t, await settingsFor(plain, { handler: './own-handler.js', site: 'own-script' }));
  await second.publisher.publish(plain.pub);
  assert.deepEqual(textBindings(second.versions()[0]), {});
});

test('a build.json whose form options are not what the generator writes is refused, and nothing is guessed', async (t) => {
  const b = await buildOf(asked());
  const manifest = JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8'));
  const broken = [
    [{ ...manifest.form, visitor_cookie: 'on' }, /say neither true nor false for "visitor_cookie"/],
    [{ ...manifest.form, campaign_tags: 'always' }, /give a way with campaign tags other than/],
    [{ ...manifest.form, path: '/api/../lead' }, /give the form an address that the form function cannot be given/],
    [{ ...manifest.form, thanks: '//elsewhere.example/' }, /give a thank-you page that is not a page of the site/],
    [{ ...manifest.form, extra: true }, /name "extra", which the generator does not write/],
    [(({ thanks, ...rest }) => rest)(manifest.form), /do not say "thanks"/],
    ['on', /are not an object/],
  ];
  for (const [form, words] of broken) assert.throws(() => formOfBuild(form), (error) => error instanceof FormOptionsRefused && words.test(error.message) && /Build the site again\.$/.test(error.message));
  // Through a publish: refused, nothing saved or sent.
  fs.writeFileSync(path.join(b.out, 'build.json'), JSON.stringify({ ...manifest, form: { ...manifest.form, visitor_cookie: 'on' } }));
  const settings = await settingsFor(b);
  const { publisher, versions } = await goLive(t, settings);
  await assert.rejects(publisher.publish(b.pub), /The form's options in build\.json beside the folder \("form"\) say neither true nor false for "visitor_cookie", so how the site's form is answered cannot be told, and nothing was saved and nothing was sent\. Build the site again\./);
  assert.equal(versions().length, 0);
  await assert.rejects(planPublish({ buildDir: b.pub, settings }), /say neither true nor false for "visitor_cookie", so how the site's form is answered cannot be told, and nothing is planned, and a real publish would save and send nothing\. Build the site again\./);
  // A build.json from before the options were recorded: the go-live settings' alone, as before,
  // and the log says so. Here that is the default path, which this build's form is not at.
  const { form, ...older } = manifest;
  fs.writeFileSync(path.join(b.out, 'build.json'), JSON.stringify(older));
  const again = await goLive(t, await settingsFor(b, { site: 'older-build', form: { path: '/api/contact' } }));
  await again.publisher.publish(b.pub);
  assert.ok(again.said.some((line) => /records no form options \(a build from before they were recorded\), so the form's options are the go-live settings' alone/.test(line)), again.said.join('\n'));
  assert.deepEqual(textBindings(again.versions()[0]), { LEAD_PATH: '/api/contact' });
});

test('the command line refuses a second statement in the go-live settings file, in the same words', async (t) => {
  const b = await buildOf(asked());
  const file = path.join(b.out, 'go-live.settings.json');
  fs.writeFileSync(file, JSON.stringify({ site: 'cli-trial', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: ['/api/contact'], form: { campaignTags: 'none' } }));
  const out = [];
  const err = [];
  const code = await run(['dry-run', b.pub, '--settings', file], { env: {}, fetch: async () => { throw new Error('The practice run opened a connection'); }, out: (line) => out.push(line), err: (line) => err.push(line) });
  assert.notEqual(code, 0);
  assert.match(err.join('\n'), /"form\.campaignTags": "none", .* say "unasked"/);
});

test('a page of the build whose form posts elsewhere than the address the build records is refused, naming the site\'s own settings', async (t) => {
  const b = await buildOf(asked());
  const contact = path.join(b.pub, 'contact', 'index.html');
  fs.writeFileSync(contact, fs.readFileSync(contact, 'utf8').replaceAll('action="/api/contact"', 'action="/api/other"'));
  const settings = await checkSettings({ site: 'other-path', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: ['/api/contact', '/api/other'] }, { baseDir: b.out, env: {} });
  const { publisher, versions } = await goLive(t, settings);
  await assert.rejects(publisher.publish(b.pub), /posts to "\/api\/other" \(on \/contact\/index\.html\), and the published site would not answer there: the form function answers at "\/api\/contact" alone, the form's address that the site's own settings give, as this build records them \(build\.json beside the folder, "form"\)\. Build the site again, from its own settings\. So nothing was saved and nothing was sent\./);
  assert.equal(versions().length, 0);
});

test('a site whose own settings send the form to another host goes up with none of the four options, and nothing is refused for them', async (t) => {
  // Its way with campaign tags is unasked: the sketch names no reading of the page's address
  // for a form that goes elsewhere, and the module sends none of the options at all.
  const away = await buildOf(copyOf(sample, (edit) => edit('site.json', (site) => {
    site.forms.action = 'https://forms.example.com/lead';
    site.serves = { only_places_without_consent_rule: true };
  })));
  assert.deepEqual(away.manifest.form, { path: null, thanks: '/thanks/', visitor_cookie: false, campaign_tags: 'unasked' });
  // With the build's form function, run first for an address of its own.
  const settings = await checkSettings({ site: 'away-function', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: ['/api/lead'] }, { baseDir: away.out, env: {} });
  const one = await goLive(t, settings);
  await one.publisher.publish(away.pub);
  assert.deepEqual(textBindings(one.versions()[0]), {});
  // With a script of the site's own that reads none of them: before the change it went up,
  // and it still does.
  fs.writeFileSync(path.join(away.out, 'own-handler.js'), 'export default { async fetch(request, env) { return env.ASSETS.fetch(request); } };\n');
  const own = await checkSettings({ site: 'away-own', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './own-handler.js', handlerPaths: ['/go/*'] }, { baseDir: away.out, env: {} });
  const two = await goLive(t, own);
  await two.publisher.publish(away.pub);
  assert.deepEqual(textBindings(two.versions()[0]), {});
  // But a second statement of a path is still one, and nothing goes up for it.
  const pathed = await checkSettings({ site: 'away-pathed', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: ['/api/lead'], form: { path: '/api/lead' } }, { baseDir: away.out, env: {} });
  const three = await goLive(t, pathed);
  await assert.rejects(three.publisher.publish(away.pub), (error) => error instanceof FormOptionsRefused && /say that its form goes to another host/.test(error.message));
  assert.equal(three.versions().length, 0);
  assert.equal(three.fake.calls.length, 0);
  await assert.rejects(planPublish({ buildDir: away.pub, settings: pathed }), /say that its form goes to another host/);
});
