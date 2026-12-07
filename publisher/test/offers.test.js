// A site's offers and the lead store's list of them (src/offers.js).
//
// The site's settings are the one list: the generator writes it into build.json,
// "publish" keeps it with the version, "store-token" gives it to a new site at the
// store, "live" stops while the store's list says otherwise, and "store-admin
// set-offers" puts the build's list in place of the store's.
//
// The whole path runs on the real parts, as store-token-whole-path.test.js does:
// a site built by the generator, the commands, and the lead store's own code on
// its database stand-in, reached through Cloudflare's call for a statement at the
// local fake. Nothing is deployed, no account is used, every value is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../src/cli.js';
import { offersOfBuild, storeOffersOf, compareOffers, sayOffers, OffersRefused } from '../src/index.js';
import { otherTitles } from '../src/offers.js';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { madeUpKey, localOnlyFetch } from './helpers.js';

let outside = null;
let whyNot = null;
try {
  const [generator, store] = await Promise.all([import('../../test/helpers.js'), import('../../lead-store/test/helpers.js')]);
  outside = { sample: generator.sample, built: generator.built, tmp: generator.tmp, makeStore: store.makeStore, ADMIN: store.ADMIN };
} catch (error) {
  whyNot = error;
}
const need = () =>
  assert.ok(outside, `This test needs the repository around the publisher, with the generator's libraries installed (npm install, at the top of the repository). They could not be loaded (${whyNot?.message}).`);

const ACCOUNT = '0'.repeat(32);
const STORE = 'lead-store';
const SITE = 'larkfield';
const WORKER = `site-${SITE}`;
const A = 'https://larkfield.example';
const FILE = 'https://larkfield.example/files/checklist.pdf';

const list = [
  { key: 'checklist', kind: 'download', title: 'The checklist', download: FILE },
  { key: 'letter', kind: 'newsletter', title: 'The letter' },
  { key: 'call', kind: 'enquiry', title: 'A call' },
];

test('the build\'s list is read as the generator writes it, and a list that is not is refused, never guessed', () => {
  assert.equal(offersOfBuild(undefined), null);
  assert.deepEqual(offersOfBuild([]), []);
  assert.deepEqual(offersOfBuild(list), list);
  // Only what the store is told is kept: a button or a page is the site's own business.
  assert.deepEqual(offersOfBuild([{ ...list[1], button: 'Go', page: '/x/' }]), [list[1]]);
  const refused = (raw, words) => assert.throws(() => offersOfBuild(raw), (error) => error instanceof OffersRefused && words.test(error.message) && /Build the site again\.$/.test(error.message));
  refused({}, /is not a list/);
  refused([null], /something other than an offer at place 1/);
  refused([{ ...list[1], key: 'k'.repeat(61) }], /a key that the lead store does not take at place 1/);
  refused([{ ...list[1], key: 'Letter' }], /a key that the lead store does not take/);
  refused([list[1], list[1]], /names the offer "letter" twice/);
  refused([{ ...list[1], kind: 'webinar' }], /a kind other than download, newsletter, enquiry/);
  refused([{ ...list[1], title: '' }], /no title, one of more than 150/);
  refused([{ ...list[1], title: 'T'.repeat(151) }], /no title, one of more than 150/);
  // A title the store would change, or count longer, is refused before anything is sent.
  for (const title of ['   ', '\t', ' The letter', 'The letter ', 'The\nletter', '\u2066\u2069', 'The \u202eletter', '🎁'.repeat(76)]) refused([{ ...list[1], title }], /which the lead store would take out/);
  assert.deepEqual(offersOfBuild([{ ...list[1], title: '🎁'.repeat(75) }])[0].title.length, 150);
  refused([{ ...list[1], download: FILE }], /which is no download, a download/);
  refused([{ ...list[0], download: 'http://larkfield.example/files/checklist.pdf' }], /not an https address the lead store takes/);
  refused([{ ...list[0], download: 'https://someone:secret@larkfield.example/c.pdf' }], /not an https address the lead store takes/);
  refused(Array.from({ length: 51 }, (_, i) => ({ key: `o-${i}`, kind: 'enquiry', title: `O ${i}` })), /holds 51 offers, and the lead store keeps at most 50/);
});

test('the two lists side by side: every offer on one side only, and every download that would not go out as the site says, each named', () => {
  const store = storeOffersOf(list);
  assert.deepEqual(store, { checklist: { title: 'The checklist', download_url: FILE }, letter: { title: 'The letter' }, call: { title: 'A call' } });
  assert.equal(compareOffers(list, store).same, true);
  // A title of other words changes nothing a visitor gets.
  assert.equal(compareOffers(list, { ...store, letter: { title: 'Another title' } }).same, true);
  // A download the settings name with no file of their own: any file at the store will do,
  // and none too, since the settings chose none (the build notes it). So the list that
  // store-token and set-offers give the store compares as the same.
  const noFile = [{ key: 'checklist', kind: 'download', title: 'The checklist' }];
  assert.equal(compareOffers(noFile, { checklist: store.checklist }).same, true);
  assert.equal(compareOffers(noFile, storeOffersOf(noFile)).same, true);
  // The store mails whatever its list holds, also an address its rule of today would not
  // take: such a file counts, as it stands.
  assert.deepEqual(compareOffers([list[1]], { letter: { title: 'The letter', download_url: 'http://larkfield.example/old.pdf' } }).unaskedDownload, ['letter']);
  assert.deepEqual(compareOffers([list[0]], { checklist: { title: 'The checklist', download_url: 'http://larkfield.example/files/checklist.pdf' } }).otherDownload, ['checklist']);
  assert.deepEqual(otherTitles(list, { ...store, letter: { title: 'Another title' } }), ['letter']);

  const diff = compareOffers(
    [...list, { key: 'guide', kind: 'download', title: 'The guide', download: 'https://larkfield.example/files/guide.pdf' }, { key: 'new-one', kind: 'enquiry', title: 'New' }],
    {
      checklist: { title: 'The checklist' },
      letter: { title: 'The letter', download_url: 'https://larkfield.example/files/letter.pdf' },
      call: { title: 'A call' },
      guide: { title: 'The guide', download_url: 'https://larkfield.example/files/old-guide.pdf' },
      gone: { title: 'An offer the site no longer has' },
    },
  );
  assert.deepEqual(diff, { siteOnly: ['new-one'], storeOnly: ['gone'], noDownload: ['checklist'], otherDownload: ['guide'], unaskedDownload: ['letter'], same: false });
  const words = sayOffers(diff);
  for (const said of [
    /The site names the offer "new-one" and the lead store has it not: a form that asks for it is kept with the offer as the sender's own word, and no download goes out\./,
    /The lead store has the offer "gone" for the site, and the site's settings name it not\./,
    /For the offer "checklist" the site's settings name a file, and the lead store has none: nothing is mailed to whoever asks\./,
    /For the offer "guide" the lead store mails another file than the site's settings name\./,
    /The offer "letter" is no download by the site's settings, and the lead store mails a file to whoever asks for it\./,
  ]) assert.match(words, said);
  // A store with no site at all lacks every offer.
  assert.deepEqual(compareOffers(list, null).siteOnly, ['checklist', 'letter', 'call']);
  assert.match(sayOffers(compareOffers(list, {})), /the offers "checklist", "letter", "call" and the lead store has them not/);
});

// A built site, its settings for this module, the store on its database at the
// fake, and the commands.
async function setUp(t) {
  need();
  const { sample, built, tmp, makeStore, ADMIN } = outside;
  const build = await built(sample);
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('offers');
  t.after(async () => {
    await fake.close();
    fs.rmSync(work, { recursive: true, force: true });
  });
  const kept = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const databaseId = 'cd'.repeat(16);
  fake.addDatabase(databaseId, kept.db);
  fake.addWorker(STORE, { handler: (request) => kept.store.fetch(request, kept.env, { waitUntil() {} }) });
  fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: databaseId }] });

  // A build folder of its own, so that its build.json can be changed.
  const copy = (name, change = null) => {
    const dir = path.join(work, name);
    fs.cpSync(build.out, dir, { recursive: true });
    if (change) {
      const file = path.join(dir, 'build.json');
      const said = JSON.parse(fs.readFileSync(file, 'utf8'));
      change(said);
      fs.writeFileSync(file, JSON.stringify(said));
    }
    return dir;
  };
  // The form function beside the settings, which name it from their own folder.
  fs.cpSync(path.join(build.out, 'worker'), path.join(work, 'worker'), { recursive: true });
  const settingsFile = path.join(work, 'go-live.settings.json');
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      site: SITE,
      workerName: WORKER,
      accountId: ACCOUNT,
      previews: true,
      compatibilityDate: '2026-07-01',
      handler: './worker/lead-handler.js',
      handlerPaths: [build.site.forms.action],
      leadStore: { service: STORE },
      htmlHandling: 'force-trailing-slash',
      notFoundHandling: '404-page',
      plan: 'paid',
    }),
  );
  const env = { CLOUDFLARE_API_TOKEN: key };
  const base = ['--settings', settingsFile, '--state', path.join(work, 'state'), '--api-base', fake.apiBase];
  const command = async (args, { more = {}, fetch = localOnlyFetch } = {}) => {
    const out = [];
    const err = [];
    const code = await run(args, { env: { ...env, ...more }, fetch, out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const storeOffers = () => {
    const rows = kept.db.peek('SELECT offers FROM sites WHERE id = ?1', SITE);
    return rows.length ? JSON.parse(rows[0].offers) : null;
  };
  const setStoreOffers = (offers) => kept.db.prepare('UPDATE sites SET offers = ?1 WHERE id = ?2').bind(JSON.stringify(offers), SITE).run();
  const record = () => JSON.parse(fs.readFileSync(path.join(work, 'state', SITE, 'record.json'), 'utf8'));
  const deployments = () => fake.inspect(WORKER).deployments.length;
  const storeSite = (more = {}) => {
    const file = path.join(work, `at-the-store-${Object.keys(more).length}.json`);
    fs.writeFileSync(file, JSON.stringify({ name: build.site.name, origin: A, notify_to: ['office@larkfield.example'], ...more }));
    return file;
  };
  return { build, fake, work, kept, copy, base, command, storeOffers, setStoreOffers, record, deployments, storeSite, ADMIN };
}

test('publish keeps the build\'s offers, store-token gives them to the new site, live stops while the store says otherwise, and set-offers puts them right', { timeout: 120000 }, async (t) => {
  const { build, fake, copy, base, command, storeOffers, setStoreOffers, record, deployments, storeSite, ADMIN } = await setUp(t);
  // What went to Cloudflare that changes something, a statement on the store's database aside.
  const writes = () => fake.calls.filter((call) => call.method !== 'GET' && !/\/d1\/database\/[^/]+\/query$/.test(call.path)).length;
  const ours = build.site.leadOffers.map((offer) => ({ key: offer.key, kind: offer.kind, title: offer.title, ...(offer.download ? { download: offer.download } : {}) }));
  const theirs = storeOffersOf(ours);
  const download = ours.find((offer) => offer.download);
  const plain = ours.find((offer) => offer.kind !== 'download');
  assert.ok(download && plain, 'the sample names a download and an offer that is none');

  // 1. publish keeps the list with the version.
  const one = copy('one');
  const first = await command(['publish', path.join(one, 'public'), ...base, '--message', 'First']);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(record().versions.at(-1).leadOffers, ours);

  // 2. Settings for the store that name other offers are refused, and nothing changes.
  const otherOffers = storeSite({ offers: { ...theirs, extra: { title: 'Not the site\'s' } } });
  const refused = await command(['store-token', ...base, '--store-site', otherOffers]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /name other offers than the build of version 1 does/);
  assert.match(refused.err, /The site was not added, and no token was made or sent to Cloudflare\./);
  assert.equal(storeOffers(), null, 'the store has no such site');
  assert.equal(fake.calls.filter((call) => call.method === 'PATCH').length, 0, 'and nothing was set at Cloudflare');

  // 3. With no offers in that file, the new site gets the build's.
  const set = await command(['store-token', ...base, '--store-site', storeSite()]);
  assert.equal(set.code, 0, set.err);
  assert.equal(JSON.parse(set.out).offers, 'same');
  assert.deepEqual(storeOffers(), theirs);

  // 4. The store's list drifts: one offer lost, one the site never had, a
  // download without its file. "live" names each, and switches nothing.
  const drifted = { ...theirs, [download.key]: { title: download.title }, 'old-offer': { title: 'An old offer' } };
  delete drifted[plain.key];
  setStoreOffers(drifted);
  const sentBefore = writes();
  const stopped = await command(['live', '1', ...base]);
  assert.equal(stopped.code, 1);
  assert.equal(writes(), sentBefore, 'the store\'s list is read before anything is made or sent');
  assert.match(stopped.err, /Version 1 of site "larkfield" was not made live: its offers and the lead store's list of the site's offers differ\./);
  assert.match(stopped.err, new RegExp(`The site names the offer "${plain.key}" and the lead store has it not`));
  assert.match(stopped.err, /The lead store has the offer "old-offer" for the site/);
  assert.match(stopped.err, new RegExp(`For the offer "${download.key}" the site's settings name a file, and the lead store has none`));
  assert.match(stopped.err, /Nothing was switched\. To put the build's list in place of the store's: "publisher store-admin set-offers larkfield <the build folder>"\./);
  assert.equal(deployments(), 0);
  assert.deepEqual(storeOffers(), drifted, 'live only reads the store');

  // 5. set-offers takes the settings of that site alone, and then puts the build's list in place.
  const adminArgs = ['--settings', base[1], '--api-base', base[5], '--json'];
  const callsBefore = fake.calls.length;
  const wrong = await command(['store-admin', 'set-offers', 'another-site', path.join(one, 'public'), ...adminArgs]);
  assert.equal(wrong.code, 1);
  assert.equal(fake.calls.length, callsBefore, 'nothing was sent');
  assert.match(wrong.err, /these are of site "larkfield", not "another-site"\. Nothing was sent\./);
  const put = await command(['store-admin', 'set-offers', SITE, path.join(one, 'public'), ...adminArgs]);
  assert.equal(put.code, 0, put.err);
  const answer = JSON.parse(put.out);
  assert.equal(answer.changed, true);
  assert.deepEqual(answer.offers, ours.map((offer) => offer.key));
  assert.deepEqual(answer.before, { siteOnly: [plain.key], storeOnly: ['old-offer'], noDownload: [download.key] });
  assert.deepEqual(storeOffers(), theirs);
  const again = await command(['store-admin', 'set-offers', SITE, path.join(one, 'public'), ...adminArgs]);
  assert.equal(again.code, 0, again.err);
  assert.equal(JSON.parse(again.out).changed, false);
  // A title that differs alone does not stop "live", and set-offers puts it right: the
  // store's notices name an offer by the store's own title.
  setStoreOffers({ ...theirs, [plain.key]: { title: 'An older title' } });
  const titled = await command(['store-admin', 'set-offers', SITE, path.join(one, 'public'), ...adminArgs]);
  assert.equal(titled.code, 0, titled.err);
  assert.deepEqual(JSON.parse(titled.out).before, { otherTitle: [plain.key] });
  assert.deepEqual(storeOffers(), theirs);
  // A draft's folder is no live form's list.
  const draftDir = copy('draft-folder', (said) => { said.draft = true; });
  const fromDraft = await command(['store-admin', 'set-offers', SITE, path.join(draftDir, 'public'), ...adminArgs]);
  assert.equal(fromDraft.code, 1);
  assert.match(fromDraft.err, /The folder holds a draft, which is never made live/);

  // 6. Now it goes live.
  const live = await command(['live', '1', ...base]);
  assert.equal(live.code, 0, live.err);
  assert.equal(JSON.parse(live.out).offers, 'same');
  assert.equal(deployments(), 1);

  // 7. A build whose offers differ in a title alone is a new version.
  const two = copy('two', (said) => { said.lead_offers[0].title = `${said.lead_offers[0].title}, revised`; });
  const second = await command(['publish', path.join(two, 'public'), ...base, '--message', 'Second']);
  assert.equal(second.code, 0, second.err);
  assert.equal(JSON.parse(second.out).version, 2);
  assert.notEqual(record().versions[1].digest, record().versions[0].digest);

  // 8. The store mails a file the settings do not name, and another than they name:
  // "live" stops; --offers-differ goes live and says what differs.
  setStoreOffers({ ...theirs, [plain.key]: { title: plain.title, download_url: 'https://larkfield.example/files/other.pdf' }, [download.key]: { title: download.title, download_url: 'https://larkfield.example/files/older.pdf' } });
  const stopped2 = await command(['live', '2', ...base]);
  assert.equal(stopped2.code, 1);
  assert.match(stopped2.err, new RegExp(`For the offer "${download.key}" the lead store mails another file`));
  assert.match(stopped2.err, new RegExp(`The offer "${plain.key}" is no download by the site's settings, and the lead store mails a file`));
  assert.equal(deployments(), 1);
  // "back" to a version that was never live shows visitors something new, as
  // "live" does, and stops the same way; it takes no word to go on.
  const backTo = await command(['back', '--to', '2', ...base]);
  assert.equal(backTo.code, 1);
  assert.match(backTo.err, /Version 2 of site "larkfield" was not made live: its offers and the lead store's list of the site's offers differ\./);
  assert.match(backTo.err, /"live 2 --offers-differ" goes live all the same\./);
  assert.equal(deployments(), 1);
  const anyway = await command(['live', '2', ...base, '--offers-differ']);
  assert.equal(anyway.code, 0, anyway.err);
  assert.deepEqual(JSON.parse(anyway.out).offers, { otherDownload: [download.key], unaskedDownload: [plain.key] });
  assert.match(anyway.err, /Version 2 goes live all the same, as --offers-differ says\./);
  assert.equal(deployments(), 2);
  // The way back to a version that was live does not wait on the store.
  const back = await command(['back', ...base]);
  assert.equal(back.code, 0, back.err);
  assert.equal(JSON.parse(back.out).offers, undefined);
  assert.equal(deployments(), 3);
  assert.equal((await command(['live', '2', ...base, '--offers-differ'])).code, 0);
  assert.equal(deployments(), 4);

  // 9. A store that cannot be read stops "live" too, unless told to go on.
  const three = copy('three', (said) => { said.lead_offers[0].title = `${said.lead_offers[0].title}, again`; });
  assert.equal((await command(['publish', path.join(three, 'public'), ...base])).code, 0);
  const closed = ['--store-url', 'http://127.0.0.1:9'];
  const unread = await command(['live', '3', ...base, ...closed], { more: { LEAD_STORE_ADMIN_TOKEN: ADMIN } });
  assert.equal(unread.code, 1);
  assert.match(unread.err, /Version 3 of site "larkfield" was not made live: the lead store's list of the site's offers could not be read/);
  assert.equal(deployments(), 4);
  const blind = await command(['live', '3', ...base, ...closed, '--offers-differ'], { more: { LEAD_STORE_ADMIN_TOKEN: ADMIN } });
  assert.equal(blind.code, 0, blind.err);
  assert.equal(JSON.parse(blind.out).offers, 'not compared');
  assert.equal(deployments(), 5);
});

test('a build.json whose list is not the generator\'s stops publish with nothing saved; one with no list is published and not compared', { timeout: 120000 }, async (t) => {
  const { copy, base, command, record, work, deployments } = await setUp(t);
  const bad = copy('bad', (said) => { said.lead_offers.push({ ...said.lead_offers[0] }); });
  const stopped = await command(['publish', path.join(bad, 'public'), ...base]);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /The list of offers in build\.json beside the folder \("lead_offers"\) names the offer "[a-z0-9-]+" twice, so the site's offers cannot be told and nothing was planned, saved or sent\. Build the site again\./);
  assert.equal(fs.existsSync(path.join(work, 'state', SITE, 'record.json')) && record().versions.length > 0, false);

  const none = copy('none', (said) => { delete said.lead_offers; });
  // dry-run says the same before anything is sent.
  const noted = await command(['dry-run', path.join(none, 'public'), '--settings', base[1]]);
  assert.equal(noted.code, 0, noted.err);
  assert.match(noted.out, /The build names no offers \(no list of them in build\.json beside the folder\), so "live" would compare nothing/);
  const good = copy('good');
  const listed = await command(['dry-run', path.join(good, 'public'), '--settings', base[1]]);
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /The build names \d+ offers \([a-z0-9-]+(, [a-z0-9-]+)+\)\. "live" reads the lead store's list of the site's offers and stops while the two differ\./);
  const badPlan = await command(['dry-run', path.join(bad, 'public'), '--settings', base[1]]);
  assert.equal(badPlan.code, 1);
  assert.match(badPlan.err, /names the offer "[a-z0-9-]+" twice/);
  const up = await command(['publish', path.join(none, 'public'), ...base]);
  assert.equal(up.code, 0, up.err);
  assert.equal(record().versions.at(-1).leadOffers, undefined);
  const live = await command(['live', '1', ...base, '--form-without-token']);
  assert.equal(live.code, 0, live.err);
  assert.equal(JSON.parse(live.out).offers, 'not compared');
  assert.match(live.err, /keeps no list of the site's offers/);
  assert.equal(deployments(), 1);
});

test('the flag says where it belongs before anything is sent', async () => {
  const calls = [];
  const fetch = async (...args) => { calls.push(args); throw new Error('nothing is sent'); };
  const err = [];
  const code = await run(['publish', 'somewhere', '--settings', 'x.json', '--state', 'st', '--real', '--offers-differ'], { env: {}, fetch, out: () => {}, err: (text) => err.push(text) });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /--offers-differ goes with "live" only/);
  assert.deepEqual(calls, []);
});
