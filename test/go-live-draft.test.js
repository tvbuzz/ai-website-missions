// A draft that the generator builds is a draft to the go-live module.
//
// Two parts of this repository meet here, each as it is: the generator (core/), which
// marks a draft in build.json and with a strip in every page, and the go-live module
// (publisher/), which reads both and refuses to publish such a build or make it live.
// The go-live module's own tests make the two marks by hand. This file builds a real
// draft, so that a change to how the generator marks one cannot pass the go-live module
// by without a test failing here. Cloudflare is the go-live module's local stand-in:
// nothing is deployed, and no account is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sample, built, tmp } from './helpers.js';
import { checkSettings, connectPublisher, planPublish, readBuild, readBuildJson, carriesDraftStrip, DraftRefused } from '../publisher/src/index.js';
import { run } from '../publisher/src/cli.js';
import { startFakeCloudflare } from '../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../publisher/test/helpers.js';

const ACCOUNT = '0'.repeat(32);
const settingsFor = (build, site) => checkSettings({
  site,
  workerName: `site-${site}`,
  accountId: ACCOUNT,
  previews: true,
  compatibilityDate: '2026-07-01',
  handler: './worker/lead-handler.js',
  handlerPaths: [build.site.forms.action],
  htmlHandling: 'force-trailing-slash',
  notFoundHandling: '404-page',
  plan: 'paid',
}, { baseDir: build.out, env: {} });

async function goLive(t, build, site = 'draft-trial') {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('go-live-draft');
  t.after(async () => { await fake.close(); fs.rmSync(work, { recursive: true, force: true }); });
  const settings = await settingsFor(build, site);
  const said = [];
  const publisher = connectPublisher({ settings, stateDir: path.join(work, 'state'), apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, log: (line) => said.push(line), sleep: noWait });
  return { fake, key, work, settings, said, publisher };
}
const asDraft = (pattern) => (error) => {
  assert.ok(error instanceof DraftRefused, `a refusal that names a draft, and not "${error.message}"`);
  assert.match(error.message, pattern);
  return true;
};

test('the generator\'s two marks of a draft are the two the go-live module reads', async () => {
  const draft = await built(sample, { direction: 'd1', draft: true });
  const final = await built(sample, { direction: 'd1' });

  // build.json lies beside the folder of pages, and says true or false.
  assert.equal(path.dirname(draft.pub), draft.out);
  assert.ok(fs.existsSync(path.join(draft.out, 'build.json')));
  // It names the site's offers too, as its settings do, for the go-live module to hold
  // the lead store's list to (publisher/src/offers.js).
  const offers = draft.manifest.lead_offers;
  assert.ok(offers.length > 0);
  // And the form's options, as its settings give them, for the go-live module to send
  // (publisher/src/form-options.js).
  const form = draft.manifest.form;
  assert.deepEqual(form, { path: '/api/lead', thanks: '/thanks/', visitor_cookie: false, campaign_tags: 'after_yes' });
  assert.deepEqual(await readBuildJson(draft.pub), { word: 'draft', path: path.join(draft.out, 'build.json'), offers, form });
  assert.deepEqual(await readBuildJson(final.pub), { word: 'final', path: path.join(final.out, 'build.json'), offers, form });

  // Every page of a draft carries the strip the go-live module looks for, and no page of
  // a build to publish does.
  const pages = (build) => build.manifest.pages.map((p) => `/${p.file}`).sort();
  const read = await readBuild(draft.pub);
  assert.deepEqual(read.draftPages, pages(draft), 'every page of the draft, and nothing else');
  assert.equal(read.pageCount, draft.manifest.pages.length);
  for (const p of draft.pages) assert.equal(carriesDraftStrip(p.html), true, p.path);
  const clean = await readBuild(final.pub);
  assert.deepEqual(clean.draftPages, []);
  assert.equal(clean.pageCount, final.manifest.pages.length);
  // The drawings, the feed and the sitemap are read as XML, and carry no strip
  // in either build; the _headers file the generator writes sets nothing that
  // could change how a browser reads a file. So neither build has a file that
  // the go-live module cannot vouch for.
  for (const build of [read, clean]) {
    assert.ok(build.files.some((file) => file.path.endsWith('.svg')) && build.files.some((file) => file.path === '/feed.xml'));
    assert.ok(build.special._headers.includes('Content-Security-Policy'));
    assert.deepEqual([build.draftDocuments, build.unread], [[], []]);
  }
});

test('a draft built by the generator is refused by the practice run, by publish and by go-live; a build to publish goes through', async (t) => {
  const draft = await built(sample, { direction: 'd1', draft: true });
  const final = await built(sample, { direction: 'd1' });
  const { fake, settings, publisher, said } = await goLive(t, draft);
  const pageCount = draft.manifest.pages.length;
  const marks = new RegExp(`What marks it: build\\.json beside the folder says "draft": true; all ${pageCount} of its pages carry the draft strip`);

  // The practice run.
  await assert.rejects(planPublish({ buildDir: draft.pub, settings }), asDraft(marks));
  // Publish.
  await assert.rejects(publisher.publish(draft.pub), asDraft(marks));
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await publisher.listVersions(), []);

  // Asked for as a preview, it goes up, and stays a draft.
  const up = await publisher.publish(draft.pub, { draftForPreview: true });
  assert.equal(up.draft, true);
  assert.ok(said.some((line) => /^Version 1 is a draft, sent to be looked at and for nothing else/.test(line)));
  const home = await (await fake.siteFetch(`${up.previewUrl}/`)).text();
  assert.equal(carriesDraftStrip(home), true, 'the preview shows the draft strip');
  const before = fake.calls.length;
  await assert.rejects(publisher.makeLive(1), asDraft(/^Version 1 of site "draft-trial" is a draft, and a draft is never made live/));
  assert.equal(fake.calls.length, before);

  // The same site built to publish is a version of its own, and goes live.
  const two = await publisher.publish(final.pub);
  assert.equal(two.version, 2);
  assert.equal('draft' in two, false);
  await publisher.makeLive(2);
  assert.equal(fake.inspect(settings.workerName).liveVersionId, two.cloudflareVersionId);
  await assert.rejects(publisher.takeBack({ to: 1 }), asDraft(/^Version 1 of site "draft-trial" is a draft/));
  assert.equal(fake.inspect(settings.workerName).liveVersionId, two.cloudflareVersionId);
});

test('a draft whose build.json is lost, or was changed to say no, is a draft still: its pages say so', async (t) => {
  const draft = await built(sample, { direction: 'd1', draft: true });
  // Copies of the draft's output, since other tests read the one that was built.
  const lost = tmp('draft-lost');
  const changed = tmp('draft-changed');
  t.after(() => { for (const dir of [lost, changed]) fs.rmSync(dir, { recursive: true, force: true }); });
  fs.cpSync(draft.out, lost, { recursive: true });
  fs.rmSync(path.join(lost, 'build.json'));
  fs.cpSync(draft.out, changed, { recursive: true });
  const record = JSON.parse(fs.readFileSync(path.join(changed, 'build.json'), 'utf8'));
  fs.writeFileSync(path.join(changed, 'build.json'), `${JSON.stringify({ ...record, draft: false, draft_notice: undefined }, null, 2)}\n`);

  const { fake, settings, publisher, key } = await goLive(t, draft);
  const pageCount = draft.manifest.pages.length;
  for (const [dir, pattern] of [
    [lost, new RegExp(`What marks it: all ${pageCount} of its pages carry the draft strip`)],
    [changed, /build\.json beside the folder says "draft": false all the same, so that file was changed by hand or belongs to another build/],
  ]) {
    const pub = path.join(dir, 'public');
    await assert.rejects(planPublish({ buildDir: pub, settings }), asDraft(pattern));
    await assert.rejects(publisher.publish(pub), asDraft(pattern));
  }
  assert.equal(fake.calls.length, 0);

  // And through the command line.
  const settingsFile = path.join(lost, 'go-live.settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ site: 'draft-trial', workerName: 'site-draft-trial', accountId: ACCOUNT, compatibilityDate: '2026-07-01', handler: './worker/lead-handler.js', handlerPaths: [draft.site.forms.action] }));
  const out = [];
  const err = [];
  const code = await run(['dry-run', path.join(lost, 'public'), '--settings', settingsFile], {
    env: { CLOUDFLARE_API_TOKEN: key },
    fetch: async () => { throw new Error('The practice run opened a connection'); },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  assert.equal(code, 1);
  assert.deepEqual(out, []);
  assert.match(err.join('\n'), /^publisher: This build of site "draft-trial" is a draft, and a draft is not published: nothing is planned/);
});
