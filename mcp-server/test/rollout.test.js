// The core roll-out (src/rollout.js): a newer shared core rebuilt, checked and
// made live on sites that are already live, with no person; a site that
// fails stays on its last good version and is named; one switch holds every
// site on its last good core.
//
// The newer core is a copy of the repository's with one change of the
// foundation and one stricter rule (next-core.js). The sites go live through
// the go-live module against its local stand-in for Cloudflare, as in
// golive.test.js; the check here is the build alone, as in every test around
// the check (rollout-browser.test.js runs the generator's full check).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { GoLivePublisher } from '../src/golive.js';
import { startServer } from '../src/server.js';
import { seedSite, goLive } from '../src/admin.js';
import { waitingFacts, statedByProof } from '../../core/foundation/unconfirmed.js';
import { buildOnlyCheck } from '../src/build.js';
import { memoryMailer } from '../src/mail.js';
import { createRequire } from 'node:module';
import { coreRollout, probeCore, compareBuilds, rolloutReport, readHold, setHold, scoreBuilds, waitingFor, statedEntries, STOPPED_ITSELF, HOW } from '../src/rollout.js';
import { inSiteLine } from '../src/tools.js';
import { hostedOptions } from '../src/hosted.js';
import { world, tool, tmp, rm, SAMPLE } from './helpers.js';
import { nextCore, siteWithNoTelephone } from './next-core.js';

const ACCOUNT = crypto.randomBytes(16).toString('hex');
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* the browser test is skipped below */ }
const noBrowser = chromium ? false : 'Playwright with Chromium is not installed here';

function listing(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => { const file = path.join(f.parentPath ?? f.path, f.name); return `${path.relative(dir, file)} ${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`; }).sort();
}
async function served(publisher, site) {
  const dir = tmp('rollout-served-');
  try { await publisher.exportLive(site, path.join(dir, 'x')); return listing(path.join(dir, 'x')); } finally { rm(dir); }
}

// Three sites, each live as version 1 on the repository's core, through the
// go-live module: alder and birch are the sample; cedar gives no telephone.
async function threeLiveSites({ rollout }) {
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const dataDir = tmp('rollout-');
  const server = await startServer({
    dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout,
    publisher: ({ sites, db, bucket, dataDir: d, log }) => new GoLivePublisher({ sites, db, bucket, dataDir: d, log, accountId: ACCOUNT, subdomain: fake.subdomain, apiBase: fake.apiBase, env: { CLOUDFLARE_API_TOKEN: key }, fetch: localOnlyFetch, siteFetch: fake.siteFetch, sleep: noWait }),
  });
  const noPhone = siteWithNoTelephone(SAMPLE);
  for (const [id, from] of [['alder', SAMPLE], ['birch', SAMPLE], ['cedar', noPhone]]) {
    const store = await seedSite(server, { id, account: `acct-${id}`, accountName: `Larkfield ${id}`, email: `${id}@example.test`, from, name: `Larkfield ${id}` });
    await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  }
  rm(noPhone);
  const token = async (site) => (await server.auth.issueDirect({ account: `acct-${site}`, site })).access_token;
  const home = async (site) => (await (await fake.siteFetch(await server.publisher.liveUrl(site))).text());
  return { fake, server, token, home, close: async () => { await server.close(); await fake.close(); rm(dataDir); } };
}

test('a newer core goes live on three published sites with no person; the one whose check fails stays as it was and is named; the one switch holds them all on the last good core', async () => {
  const next = nextCore();
  const core = await probeCore(next.coreDir);
  const ours = await probeCore();
  assert.notEqual(core.digest, ours.digest, 'the next core is another core');
  const w = await threeLiveSites({ rollout: { core, check: next.buildCheck } });
  try {
    const { server, home } = w;
    const before = {};
    for (const id of ['alder', 'birch', 'cedar']) {
      before[id] = await served(server.publisher, id);
      assert.doesNotMatch(await home(id), /copyrightHolder/, `${id} is live without the new practice`);
      assert.equal((await server.sites.open(id)).preview(1).core.digest, ours.digest, `${id}'s live build records the core it was built on`);
    }

    // One pass, as the server's timer starts it: nobody touches a site.
    const { run } = await server.rollout.run();
    assert.ok(run.finished, 'the run reached every site');
    assert.deepEqual(run.waves.map((wave) => wave.sites.length), [1, 1, 1], 'one site first, then the next wave, then the rest');
    assert.deepEqual(Object.fromEntries(Object.entries(run.sites).map(([id, s]) => [id, s.outcome])), { alder: 'live', birch: 'live', cedar: 'failed' });

    for (const id of ['alder', 'birch']) {
      assert.match(await home(id), /"copyrightHolder":\{"@id":"https:\/\/larkfield\.example\/#org"\}/, `${id} serves the new practice`);
      const store = await server.sites.open(id);
      // Its version log: a version of its own, by the roll-out, with the live content unchanged.
      assert.equal(store.head(), 2);
      const v = store.version(2);
      assert.equal(v.by.assistant.name, 'core roll-out');
      assert.equal(v.restores, 1);
      assert.equal(v.details.core.digest, core.digest);
      assert.equal(store.same(1, 2), true, 'the client\'s content is exactly what it was');
      assert.equal(store.live().version, 2);
      assert.equal(store.live().how, HOW.rolled);
      assert.equal(store.preview(2).core.digest, core.digest);
      // The client and their assistant see it in the history.
      const history = await tool(server, await w.token(id), 'get_history');
      assert.equal(history.isError, false, history.said);
      assert.match(history.said, /core roll-out/);
      assert.match(history.said, /Rebuilt on the shared core/);
    }

    // cedar: its new build did not pass, so it serves what it served, byte for byte, and is named with the reason.
    assert.deepEqual(await served(server.publisher, 'cedar'), before.cedar);
    assert.match(run.sites.cedar.reason, /did not pass its check/);
    assert.match(run.sites.cedar.problems.join(' '), /telephone/);
    const cedar = await server.sites.open('cedar');
    assert.equal(cedar.head(), 1, 'nothing was written into its history');
    assert.equal(cedar.events().at(-1).outcome, 'failed');
    const report = rolloutReport(await server.rollout.status());
    assert.match(report, /## 1 failed, and stays on its last good version\n\n- \*\*cedar\*\* \(wave \d\): the new build did not pass its check/);
    assert.match(report, /## 2 made live on the new core/);

    // The switch: every site the roll-out moved goes back to the build it served before.
    const held = await server.rollout.hold({ why: 'a test turned it on' });
    assert.deepEqual(held.back.map((b) => b.site).sort(), ['alder', 'birch']);
    for (const id of ['alder', 'birch', 'cedar']) assert.deepEqual(await served(server.publisher, id), before[id], `${id} serves its last good build`);
    for (const id of ['alder', 'birch']) {
      const store = await server.sites.open(id);
      assert.deepEqual([store.live().version, store.live().how], [1, HOW.back]);
      assert.equal(store.head(), 2, 'the history keeps the roll-out, and the step back is in the live log');
    }
    // While it is on, a pass moves nothing.
    const quiet = await server.rollout.run();
    assert.equal(quiet.held, true);
    assert.deepEqual(quiet.back, []);
    for (const id of ['alder', 'birch']) assert.deepEqual(await served(server.publisher, id), before[id]);
    assert.equal((await readHold(server.db)).on, true);

    // Off again: the next pass rolls the core out afresh.
    await server.rollout.release();
    const again = await server.rollout.run();
    assert.deepEqual(Object.fromEntries(Object.entries(again.run.sites).map(([id, s]) => [id, s.outcome])), { alder: 'live', birch: 'live', cedar: 'failed' });
    for (const id of ['alder', 'birch']) assert.match(await home(id), /copyrightHolder/);
    // A later pass finds every site settled and builds nothing.
    const settled = await server.rollout.run();
    assert.equal(settled.run.id, again.run.id);
  } finally { await w.close(); next.close(); }
});

test('a client\'s draft that was ahead of the live site is put back on top exactly; the client can take the roll-out back, and the roll-out leaves that site be', async () => {
  const next = nextCore();
  const w = await world({ rollout: { core: () => probeCore(next.coreDir), check: next.buildCheck } });
  try {
    const { server } = w;
    assert.equal((await tool(server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Not yet public' })).isError, false);
    const north = await server.sites.open('north');
    assert.equal(north.head(), 2);

    const { run } = await server.rollout.run();
    assert.deepEqual([run.sites.north.outcome, run.sites.south.outcome], ['live', 'live']);
    const store = await server.sites.open('north');
    // 3: the live content on the new core, made live; 4: the draft, put back as it was.
    assert.equal(store.head(), 4);
    assert.equal(store.same(3, 1), true);
    assert.equal(store.same(4, 2), true);
    assert.equal(store.version(4).details.draft_put_back, true);
    assert.equal(store.live().version, 3);
    const liveAbout = fs.readFileSync(path.join(server.publisher.folderForLive('north'), 'about', 'index.html'), 'utf8');
    assert.doesNotMatch(liveAbout, /Not yet public/, 'the draft stays a draft');
    assert.match(fs.readFileSync(path.join(server.publisher.folderForLive('north'), 'index.html'), 'utf8'), /copyrightHolder/);

    // The client takes it back, as any version is taken back.
    const back = await tool(server, w.north, 'undo', { to_version: 1, make_live: true });
    assert.equal(back.isError, false, back.said);
    assert.doesNotMatch(fs.readFileSync(path.join(server.publisher.folderForLive('north'), 'index.html'), 'utf8'), /copyrightHolder/);
    // and gets the draft back with a second undo.
    assert.equal((await tool(server, w.north, 'undo', { to_version: 4 })).isError, false);
    const now = await server.sites.open('north');
    assert.equal(now.same(now.head(), 2), true, 'the draft is the client\'s again');

    // A new run leaves north on the core the client went back to; south, rolled already, is not built again.
    await server.rollout.release();
    const again = await server.rollout.run();
    assert.equal(again.run.sites.north.outcome, 'skipped');
    assert.match(again.run.sites.north.reason, /client took a core roll-out back/);
    assert.equal(again.run.order.includes('south'), false, 'south is on this core already');
    assert.doesNotMatch(fs.readFileSync(path.join(server.publisher.folderForLive('north'), 'index.html'), 'utf8'), /copyrightHolder/);

    // south had no draft of its own: its roll-out version has the content of version 1, and taking it back is one undo.
    const southBack = await tool(server, w.south, 'undo', { to_version: 1, make_live: true });
    assert.equal(southBack.isError, false, southBack.said);
    assert.doesNotMatch(fs.readFileSync(path.join(server.publisher.folderForLive('south'), 'index.html'), 'utf8'), /copyrightHolder/);
    assert.equal((await server.sites.open('south')).live().how, 'take_back');
  } finally { await w.close(); next.close(); }
});

test('too many failures stop the run, and stopping turns the hold on; such a hold lapses only with another core', async () => {
  const w = await world();
  try {
    const { server } = w;
    let built = 0;
    const failing = async () => { built += 1; return { ran: true, passed: false, kind: 'build-only', summary: 'The check found 1 problem.', problems: ['a rule of the new core does not hold'], dir: null, outDir: null, manifest: null }; };
    const bad = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check: failing, core: { version: '9.0.0-bad', digest: 'badbadbadbad' }, inSiteLine });
    const first = await bad.run();
    assert.match(first.stopped, /every site of the first wave failed/);
    assert.equal(built, 1, 'the second site was never built');
    const hold = await readHold(server.db);
    assert.deepEqual([hold.on, hold.by, hold.core.digest], [true, STOPPED_ITSELF, 'badbadbadbad']);
    assert.equal((await bad.run()).held, true, 'a pass on the same core does nothing while the hold is on');
    assert.equal(built, 1);
    for (const id of ['north', 'south']) assert.equal((await server.sites.open(id)).head(), 1);

    // A server that builds with another core: the roll-out's own hold no longer applies.
    let checked = 0;
    const fixed = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check: async (store, n) => { checked += 1; return failing(store, n); }, core: { version: '9.0.1', digest: 'goodgoodgood' }, inSiteLine, policy: { stopIfFirstWaveFails: false, stopAfterFailures: 10 } });
    const after = await fixed.run();
    assert.equal(after.held, undefined);
    assert.equal(checked, 2);
    assert.equal((await readHold(server.db)).on, false);

    // A person's hold lasts, whatever core.
    await setHold(server.db, { on: true, by: 'a person', why: 'a test', core: { version: '9.0.1', digest: 'goodgoodgood' } });
    const other = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check: failing, core: { version: '9.0.2', digest: 'othercore123' }, inSiteLine });
    assert.equal((await other.run()).held, true);
  } finally { await w.close(); }
});

test('a change a visitor would see is held back for the client\'s own publish, and named', async () => {
  const w = await world();
  try {
    const { server } = w;
    const target = { version: '9.1.0', digest: 'visiblechang' };
    // The build of the repository's core, with one sentence changed on the about page, as a newer core's template might.
    const check = async (store, n) => {
      const r = await buildOnlyCheck(store, n);
      const about = path.join(r.outDir, 'public', 'about', 'index.html');
      fs.writeFileSync(about, fs.readFileSync(about, 'utf8').replace('</main>', '<p>A line the new core adds.</p></main>'));
      r.manifest.core = target;
      return r;
    };
    const rollout = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check, core: target, inSiteLine });
    const { run } = await rollout.run();
    assert.equal(run.sites.north.outcome, 'held');
    assert.match(run.sites.north.reason, /changes what a visitor sees \(about\/index\.html\)/);
    assert.equal((await server.sites.open('north')).head(), 1);
    assert.match(rolloutReport(await rollout.status()), /held back: a visitor would see the change/);
  } finally { await w.close(); }
});

test('by default the build\'s own gate keeps a waiting fact off the page; holdWaitingSites keeps back every site that lists one', async () => {
  const w = await world();
  try {
    const { server } = w;
    const check = async () => { throw new Error('nothing is built'); };
    const strict = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check, core: { version: '9.2.0', digest: 'waitingfacts' }, inSiteLine, policy: { holdWaitingSites: true } });
    const { run } = await strict.run();
    for (const id of ['north', 'south']) {
      assert.equal(run.sites[id].outcome, 'skipped');
      assert.match(run.sites[id].reason, /facts wait for its client: proof line p7, proof line p9/);
    }
    assert.equal(run.total, 0);
  } finally { await w.close(); }
});

// Every example below is made up. A copy of the sample whose proof lines are
// all cleared, and whose settings list `unconfirmed`: the brief's p1 is the
// client's own "Surveying commercial buildings since 2012", cleared to show.
function sampleWith(unconfirmed) {
  const dir = tmp('rollout-stated-');
  fs.cpSync(SAMPLE, dir, { recursive: true });
  const brief = JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
  for (const p of brief.proof) if (p.may_show !== 'no') p.may_show = 'yes';
  fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
  const settings = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8'));
  settings.unconfirmed = unconfirmed;
  fs.writeFileSync(path.join(dir, 'site.json'), `${JSON.stringify(settings, null, 2)}\n`);
  return dir;
}
const SINCE_STATED = Object.freeze({ id: 'old-site-since', field: '/company/since', source: 'https://old.larkfield.example/about/', words: ['2012'] });
const SINCE_OPEN = Object.freeze({ id: 'old-site-since', field: '/company/since', source: 'https://old.larkfield.example/about/', words: ['2009'] });

test('waitingFor goes by the core\'s rule, read in a process of its own: an entry the client\'s cleared line states whole waits for nobody; anything else still waits', async () => {
  const brief = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'brief.json'), 'utf8'));
  for (const p of brief.proof) if (p.may_show !== 'no') p.may_show = 'yes';
  const said = async (unconfirmed, b = brief) => waitingFor(b, { unconfirmed }, await statedEntries(b, { unconfirmed }));
  // The year the client's own cleared line gives in the same sense ("since 2012"): nothing waits,
  // and the core's own rule says the same of it.
  assert.deepEqual(await said([SINCE_STATED]), []);
  assert.deepEqual(statedByProof(waitingFacts(brief, { unconfirmed: [SINCE_STATED] }).facts.find((f) => f.id === SINCE_STATED.id)), ['p1']);
  // A year no cleared line gives waits.
  assert.deepEqual(await said([SINCE_OPEN]), ['"old-site-since" in the settings\' list of what is unconfirmed']);
  // The same digits in another place, or with no place named (old words a review held back), wait.
  assert.equal((await said([{ ...SINCE_STATED, field: '/company/team_size' }])).length, 1);
  const { field, ...noPlace } = SINCE_STATED;
  assert.equal((await said([noPlace])).length, 1);
  // Words beside the year still wait: only a fact stated whole waits for nobody.
  assert.equal((await said([{ ...SINCE_STATED, words: ['Founded in 2012 by two surveyors'] }])).length, 1);
  // The same digits in another sense in the cleared line ("Winner, 2012 ...") wait.
  const award = { ...brief, proof: brief.proof.map((p) => (p.id === 'p1' ? { ...p, text: 'Winner, 2012 regional energy award' } : p)) };
  assert.equal((await said([SINCE_STATED], award)).length, 1);
  // The line no longer cleared: the year waits again, and so does the line.
  const reopened = { ...brief, proof: brief.proof.map((p) => (p.id === 'p1' ? { ...p, may_show: 'confirm_first' } : p)) };
  assert.deepEqual(await said([SINCE_STATED], reopened), ['proof line p1', '"old-site-since" in the settings\' list of what is unconfirmed']);
  // Beside a stated entry, an open one is still named, and only that one.
  assert.deepEqual(await said([SINCE_STATED, { ...SINCE_OPEN, id: 'old-site-team', field: '/company/team_size' }]), ['"old-site-team" in the settings\' list of what is unconfirmed']);
  // Two entries with one name: the core reads no such list, so neither is freed by the other.
  assert.equal((await said([SINCE_STATED, { ...SINCE_OPEN, field: '/company/team_size' }])).length, 2);
  // Settings the core cannot read (an entry with no words) hold, as before: every entry waits.
  assert.equal((await said([SINCE_STATED, { id: 'broken' }])).length, 2);
  // A brief or settings that could not be read at all.
  assert.deepEqual(waitingFor({}, { unconfirmed: [SINCE_STATED] }, await statedEntries({}, { unconfirmed: [SINCE_STATED] })), ['"old-site-since" in the settings\' list of what is unconfirmed']);
  assert.deepEqual(waitingFor(undefined, undefined, await statedEntries(undefined, undefined)), []);
  // Without the core's answer (no such entry is asked about, or the process fails), every entry waits.
  assert.equal(waitingFor(brief, { unconfirmed: [SINCE_STATED] }).length, 1);
  assert.deepEqual(await statedEntries(brief, { unconfirmed: [SINCE_STATED] }, { timeoutMs: 1 }), new Set());
});

test('holdWaitingSites holds no site whose only open fact the client\'s own cleared line states, and still holds one with a fact truly open', async () => {
  const w = await world({ live: false });
  const dirs = [];
  try {
    const { server } = w;
    for (const [id, unconfirmed] of [['stated', [SINCE_STATED]], ['open', [SINCE_OPEN]], ['both', [SINCE_STATED, { ...SINCE_OPEN, id: 'old-site-founded-again' }]]]) {
      const from = sampleWith(unconfirmed);
      dirs.push(from);
      const store = await seedSite(server, { id, account: `acct-${id}`, accountName: `Larkfield ${id}`, email: `${id}@example.test`, from, name: `Larkfield ${id}` });
      const live = await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
      assert.ok(live, `${id} went live`);
    }
    const check = async () => ({ ran: false, summary: 'nothing is built in this test' });
    const strict = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check, core: { version: '9.2.0', digest: 'statedfacts' }, inSiteLine, policy: { holdWaitingSites: true, stopIfFirstWaveFails: false, stopAfterFailures: 99 } });
    const { run } = await strict.run();
    // Not held: it is in the run, and was tried.
    assert.deepEqual(run.order, ['stated']);
    assert.equal(run.total, 1);
    assert.equal(run.sites.stated.outcome, 'failed');
    assert.match(run.sites.stated.reason, /the check could not run: nothing is built in this test/);
    // Held, each by what truly waits.
    assert.equal(run.sites.open.outcome, 'skipped');
    assert.equal(run.sites.open.reason, 'facts wait for its client: "old-site-since" in the settings\' list of what is unconfirmed');
    assert.equal(run.sites.both.outcome, 'skipped');
    assert.equal(run.sites.both.reason, 'facts wait for its client: "old-site-founded-again" in the settings\' list of what is unconfirmed');
    // The same sites with the hold off: all three are tried.
    const loose = coreRollout({ sites: server.sites, db: server.db, publisher: server.publisher, check, core: { version: '9.3.0', digest: 'statedfacts-loose' }, inSiteLine, policy: { stopIfFirstWaveFails: false, stopAfterFailures: 99 } });
    const again = await loose.run();
    assert.deepEqual([...again.run.order].sort(), ['both', 'open', 'stated']);
  } finally {
    for (const d of dirs) rm(d);
    await w.close();
  }
});

test('what a visitor sees is told apart from what only programs read', () => {
  const dir = tmp('compare-');
  try {
    const write = (side, p, text) => { fs.mkdirSync(path.dirname(path.join(dir, side, p)), { recursive: true }); fs.writeFileSync(path.join(dir, side, p), text); };
    const page = (ld, meta, body) => `<!doctype html><html><head><title>T</title><meta name="description" content="${meta}"><script type="application/ld+json">${ld}</script></head><body>${body}</body></html>`;
    write('a', 'index.html', page('{"a":1}', 'one', '<p>Hello</p>'));
    write('b', 'index.html', page('{"a":2}', 'two', '<p>Hello</p>'));
    write('a', 'about/index.html', page('{}', 'x', '<p>Us</p>'));
    write('b', 'about/index.html', page('{}', 'x', '<p>Us, now</p>'));
    write('a', 'sitemap.xml', '<urlset/>');
    write('b', 'sitemap.xml', '<urlset></urlset>');
    write('b', 'new/index.html', page('{}', 'x', '<p>New</p>'));
    write('a', 'same.css', 'p{}');
    write('b', 'same.css', 'p{}');
    const d = compareBuilds(path.join(dir, 'a'), path.join(dir, 'b'));
    assert.equal(d.same, false);
    assert.deepEqual(d.foundation, ['index.html', 'sitemap.xml']);
    assert.deepEqual(d.visible, ['about/index.html', 'new/index.html']);
  } finally { rm(dir); }
});

test('the hosted settings: CORE_ROLLOUT turns the roll-out on, or holds it, and a wrong value stops the start', async () => {
  const env = { PUBLIC_URL: 'https://control.example', FRONT_SECRET: 'f'.repeat(32), INTERNAL_URL: 'http://127.0.0.1:9', INTERNAL_SECRET: 'i'.repeat(32), CLOUDFLARE_ACCOUNT_ID: ACCOUNT, WORKERS_SUBDOMAIN: 'fake-team', MAIL_URL: 'http://127.0.0.1:9', MAIL_KEY: 'k', MAIL_FROM: 'a@example.test' };
  // The database route, answering every statement of the schema with nothing.
  const fetch = async () => new Response(JSON.stringify({ ok: true, results: [{ success: true, results: [], meta: { changes: 0 } }] }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(hostedOptions({ ...env, CORE_ROLLOUT: 'yes' }, { fetch, mailer: memoryMailer() }), /CORE_ROLLOUT must be "on", "hold" or "off"/);
  await assert.rejects(hostedOptions({ ...env, CORE_ROLLOUT: 'on', CORE_ROLLOUT_MINUTES: '1' }, { fetch, mailer: memoryMailer() }), /CORE_ROLLOUT_MINUTES/);
  assert.equal((await hostedOptions(env, { fetch, mailer: memoryMailer() })).rollout, undefined, 'off unless it is asked for');
  assert.deepEqual((await hostedOptions({ ...env, CORE_ROLLOUT: 'on', CORE_ROLLOUT_MINUTES: '30' }, { fetch, mailer: memoryMailer() })).rollout, { everyMs: 30 * 60000, setting: 'on' });
  assert.deepEqual((await hostedOptions({ ...env, CORE_ROLLOUT: 'hold' }, { fetch, mailer: memoryMailer() })).rollout, { everyMs: 60 * 60000, setting: 'hold' });

  // "hold" at a start turns the switch on; "on" at the next turns off the hold the setting made, and no other.
  const dataDir = tmp('rollout-setting-');
  try {
    const one = await startServer({ dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout: { setting: 'hold', core: { version: '1', digest: 'aaaaaaaaaaaa' } } });
    assert.equal((await readHold(one.db)).on, true);
    await one.close();
    const two = await startServer({ dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout: { setting: 'on', core: { version: '1', digest: 'aaaaaaaaaaaa' } } });
    assert.equal((await readHold(two.db)).on, false);
    await setHold(two.db, { on: true, by: 'a person' });
    await two.close();
    const three = await startServer({ dataDir, check: buildOnlyCheck, mailer: memoryMailer(), rollout: { setting: 'on', core: { version: '1', digest: 'aaaaaaaaaaaa' } } });
    assert.equal((await readHold(three.db)).on, true, 'a person\'s hold stays');
    await three.close();
  } finally { rm(dataDir); }
});

// The same, with what a publish runs where it is hosted: the generator's full
// check in a browser (bin/check.js of the newer core), and the scorecard's
// schema, feeds, links and page basics on the build that is live and the new one.
test('with the generator\'s full check in a browser and the scorecard: rebuilt, checked, scored and live on two sites, the third named, and the switch takes them back', { skip: noBrowser, timeout: 600000 }, async () => {
  const next = nextCore();
  const core = await probeCore(next.coreDir);
  const w = await threeLiveSites({ rollout: { core, check: next.fullCheck, score: scoreBuilds } });
  try {
    const { server, home } = w;
    const before = {};
    for (const id of ['alder', 'birch', 'cedar']) before[id] = await served(server.publisher, id);
    const { run } = await server.rollout.run();
    assert.ok(run.finished);
    assert.deepEqual(Object.fromEntries(Object.entries(run.sites).map(([id, s]) => [id, s.outcome])), { alder: 'live', birch: 'live', cedar: 'failed' });
    for (const id of ['alder', 'birch']) {
      const s = run.sites[id];
      for (const part of ['schema', 'feeds', 'links', 'basics']) {
        assert.equal(typeof s.scores.new[part], 'number', `${id}: the scorecard read ${part}`);
        assert.ok(s.scores.new[part] >= s.scores.old[part], `${id}: ${part} scores no lower (${s.scores.old[part]} to ${s.scores.new[part]})`);
      }
      assert.match(await home(id), /copyrightHolder/);
      const store = await server.sites.open(id);
      assert.equal(store.preview(store.live().version).check.kind, 'full', 'the browser check passed this build');
    }
    assert.match(run.sites.cedar.problems.join(' '), /telephone/);
    assert.deepEqual(await served(server.publisher, 'cedar'), before.cedar);

    await server.rollout.hold({ why: 'a test turned it on' });
    for (const id of ['alder', 'birch', 'cedar']) assert.deepEqual(await served(server.publisher, id), before[id]);
  } finally { await w.close(); next.close(); }
});
