// One invented client who already has a site, carried from naming it in the brief to a live
// site that answers on both of its host names. Their old site is the invented one the old-site
// module is measured against, served on this machine; a stand-in for the network sends both of
// its host names there, the bare one with a 301 to www, as old sites often do.
//
// The client names the old site in their first answer. The conductor reads it once, puts what
// it says into the site folder as words nobody at the client has said yet, carries its pages,
// and maps every old address to a permanent redirect. Round 1 lists each fact with the page it
// came from. The decision-maker confirms most, corrects the phone number and drops the
// company's registered name, and approves. The approved site goes live through the go-live
// module against the stand-in for Cloudflare, routed on www and on the bare host, and every
// old address on either host leads to its new page.
//
// The sign-up is not walked here (the one-client journey walks it): the paid account is written
// into the stand-in sign-up database as payment leaves it. Stripe is not set up in this test, so
// the monthly fee is left to sign-up, as the record says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { openStore as openBriefStore } from '../../brief-chat/src/store.js';
import { createApp as createBriefApp } from '../../brief-chat/src/app.js';
import { runScript, fakeClock, BASE as BRIEF_BASE } from '../../brief-chat/test/helpers.js';
import { createReviewStore } from '../../review/src/app.js';
import { startServer } from '../../mcp-server/src/server.js';
import { GoLivePublisher } from '../../mcp-server/src/golive.js';
import { buildOnlyCheck } from '../../mcp-server/src/build.js';
import { memoryMailer } from '../../mcp-server/src/mail.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { serveLegacySite } from '../../old-site/test/fixtures/legacy-site.js';
import { crawlSite } from '../../old-site/src/crawl.js';
import { MARK } from '../../old-site/src/facts.js';
import { SITE_INDEX } from '../../old-site/src/into-site.js';
import { createConductor } from '../src/conductor.js';
import { CLIENT, CONVERSATIONS, WORDS, OLD_SITE } from './pellow-brook.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `journey-${name}-`));
const schemaOf = (folder) => fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');
const WWW = 'www.pellowbrook-surveyors.example.com';
const BARE = 'pellowbrook-surveyors.example.com';

// The network, as the old-site reader sees it in this test: the old site's two host names lead
// to the invented old site on this machine, the bare one by a 301 to www; nothing else answers.
function standInNetwork(local) {
  const target = new URL(local);
  return (url, { readBody = (type) => /html|xml|text\/plain/.test(type) } = {}) => {
    const u = new URL(url);
    if (u.hostname === BARE) return Promise.resolve({ status: 301, location: `https://${WWW}${u.pathname}${u.search}`, type: '', ms: 0 });
    if (u.hostname !== WWW) return Promise.resolve({ error: 'this test reads no other site' });
    return new Promise((resolve) => {
      const req = http.request({ host: target.hostname, port: target.port, path: `${u.pathname}${u.search}`, method: 'GET', headers: { host: WWW } }, (res) => {
        const type = String(res.headers['content-type'] || '').toLowerCase();
        const out = { status: res.statusCode, headers: res.headers, type, length: Number(res.headers['content-length']) || null, location: res.headers.location || null, ms: 0 };
        if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); res.on('end', () => resolve(out)); return; }
        if (!readBody(type)) { res.resume(); res.on('end', () => resolve(out)); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ ...out, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', (e) => resolve({ error: e.message }));
      req.end();
    });
  };
}

test('a client names their old site in the brief, confirms or corrects its facts on the review screen, and goes live on both host names with every old address redirected', { timeout: 15 * 60 * 1000 }, async (t) => {
  const stop = [];
  try {
    // ---- the world: every outside service is a stand-in on this machine -----------------------
    const old = await serveLegacySite();
    stop.push(() => old.close());
    let reads = 0;
    const network = standInNetwork(old.url);

    const signupDb = d1Standin();
    await signupDb.exec(schemaOf(path.join(root, 'signup', 'migrations')));
    const signupEnv = { DB: signupDb };
    // The paid account and its empty site, as the sign-up Worker leaves them after payment.
    const now = Math.floor(Date.now() / 1000);
    await signupDb.prepare(`INSERT INTO accounts (id, email, company, stripe_customer_id, stripe_session_id, stripe_subscription_id, tier, billing, subscription_status, created_at)
      VALUES ('acct_pellow', ?1, ?2, 'cus_standin_pellow', 'cs_standin_pellow', 'sub_standin_pellow', 'solo', 'monthly', 'trialing', ?3)`).bind(CLIENT.email, CLIENT.company, now).run();
    await signupDb.prepare("INSERT INTO sites (id, account_id, state, created_at) VALUES ('site_pellow', 'acct_pellow', 'empty', ?1)").bind(now).run();

    const briefClock = fakeClock('2026-12-07');
    const briefStore = openBriefStore(tmp('brief'));
    const briefApp = createBriefApp({ store: briefStore, base: BRIEF_BASE, clock: briefClock, now: () => Date.now(), callsPerMinute: 1000 });
    const briefServer = { handle: briefApp.handle, store: briefStore, clock: briefClock };

    const adminToken = `journey-admin-${crypto.randomBytes(12).toString('hex')}`;
    const reviewDb = d1Standin();
    await reviewDb.exec(schemaOf(path.join(root, 'review', 'migrations')));
    const reviewEnv = { DB: reviewDb, ADMIN_TOKEN_SHA256: crypto.createHash('sha256').update(adminToken).digest('hex') };
    const reviewStore = createReviewStore({ log: () => {} });
    const reviewFetch = (request) => reviewStore.fetch(request, reviewEnv);
    const REVIEW = 'https://review.example';

    const cfAccount = crypto.randomBytes(16).toString('hex');
    const cfKey = madeUpKey();
    const cloudflare = await startFakeCloudflare({ apiToken: cfKey, accountId: cfAccount });
    stop.push(() => cloudflare.close());
    const siteControl = await startServer({
      dataDir: tmp('site-control'), check: buildOnlyCheck, mailer: memoryMailer(),
      publisher: ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: cfAccount, subdomain: cloudflare.subdomain, apiBase: cloudflare.apiBase, env: { CLOUDFLARE_API_TOKEN: cfKey }, fetch: localOnlyFetch, sleep: noWait }),
    });
    stop.push(() => siteControl.close());

    const inbox = [];
    const journeyLog = [];
    const conductor = createConductor({
      dataDir: tmp('journey'),
      signup: { env: signupEnv },
      brief: { store: briefStore, address: `${BRIEF_BASE}/mcp`, today: () => briefClock.today(), testData: true },
      review: { fetch: reviewFetch, adminToken, address: REVIEW },
      siteControl: { server: siteControl, check: buildOnlyCheck },
      words: async (rec, brief) => (brief?.status === 'ready' ? WORDS : null),
      mail: async (m) => { inbox.push(m); },
      // The old-site module's reader, on the stand-in network; the client keeps every page.
      oldSite: { read: async (address) => { reads += 1; return crawlSite({ start: address, delayMs: 0, fetcher: network }); }, keep: 'all' },
      log: (l) => journeyLog.push(l),
    });
    const mailTo = (subject) => inbox.filter((m) => m.to === CLIENT.email && subject.test(m.subject)).at(-1);

    // ---- seam 1: the paid account opens its brief ----------------------------------------------
    await conductor.tick();
    const code = /type this code: (bc_[A-Za-z0-9_-]+)/.exec(mailTo(/Your brief/)?.text ?? '')?.[1];
    assert.ok(code, 'the address that paid is told how to give the brief');
    let rec = conductor.records()[0];

    // ---- the brief, by chat: the first answer names the old site ------------------------------
    await runScript({ INTAKE: {}, CONVERSATIONS }, { srv: briefServer, existing: { intake: rec.intake, codes: { owner: code } } });

    // ---- seam 2: the old site is read once, folded into the site folder, and round 1 opens ----
    await conductor.tick();
    rec = conductor.records()[0];
    assert.equal(rec.state, 'review', `the record: ${JSON.stringify({ history: rec.history, problem: rec.problem })}`);
    assert.equal(reads, 1, 'the old site was read once');
    assert.equal(rec.old_site.read, true);
    assert.equal(rec.old_site.address, OLD_SITE);
    assert.deepEqual([...rec.old_site.hosts].sort(), [BARE, WWW]);
    const brief = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'brief.json'), 'utf8'));
    const settings = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'site.json'), 'utf8'));
    assert.equal(brief.company.current_site, OLD_SITE, 'the brief keeps the address the client gave');
    // What the client said stays theirs; what they left empty is filled from the old site, and waits.
    assert.equal(brief.company.one_liner, 'Building surveys for homes in Marlwick and the Vale.');
    assert.equal(brief.buying.contact.email, CLIENT.email, 'the address the client gave, not the old site\'s');
    assert.equal(brief.company.since, '1998');
    assert.equal(brief.buying.contact.phone, '+441632960418');
    const waiting = settings.unconfirmed.filter((e) => e.id.startsWith('old-site-'));
    assert.ok(waiting.length >= 5, `facts from the old site wait: ${waiting.map((e) => e.field)}`);
    for (const e of waiting) {
      assert.ok(e.source.startsWith(`https://${WWW}/`), `${e.field} names the old page it came from: ${e.source}`);
      assert.ok(e.note.startsWith(MARK));
    }
    assert.ok(settings.redirects.length >= 15 && settings.redirects.every((r) => r.status === 301), 'every old address has a permanent redirect');
    assert.equal(rec.old_site.rules.length, settings.redirects.length);
    assert.ok(rec.old_site.pages >= 2, 'the client keeps the old pages, at their old addresses');

    // Round 1 lists every one of them, with its page, for the decision-maker to answer.
    const round = rec.rounds[0];
    const r1 = JSON.parse(fs.readFileSync(path.join(round.folder, 'round.json'), 'utf8'));
    const facts = r1.facts;
    const fromOld = facts.filter((f) => f.kind === 'old_site_fact');
    assert.equal(fromOld.length, waiting.length, 'each fact from the old site is a line to answer');
    for (const f of fromOld) assert.ok(f.source.startsWith(`https://${WWW}/`) && f.field && f.may.includes('confirm') && f.may.includes('drop'), JSON.stringify(f));
    // A fact that is words can be corrected; one with parts (a person: a name and a job) is confirmed or dropped.
    assert.ok(fromOld.find((f) => f.field === '/buying/contact/phone').may.includes('correct'));
    assert.ok(!fromOld.find((f) => f.field === '/company/person').may.includes('correct'));
    const proofFromOld = facts.filter((f) => /^os-p/.test(f.proof ?? f.id ?? ''));
    const roundMail = mailTo(/round 1/);
    assert.match(roundMail.text, /We read your old site \(https:\/\/www\.pellowbrook-surveyors\.example\.com\/\)/);
    assert.match(roundMail.text, /Facts to confirm/);

    // A draft shows the facts, marked; the carried pages are reached from the site index.
    for (const v of round.versions) {
      const index = fs.readFileSync(path.join(round.folder, 'public', 'v', v, SITE_INDEX.slice(1), 'index.html'), 'utf8');
      assert.match(index, /href="[^"]*how-it-works\//, `version ${v}'s site index links a carried page`);
    }

    // ---- the review screen: the decision-maker answers each fact, and approves ------------------
    const myLink = /\(decides\): \S+#t=(\S+)/.exec(roundMail.text)?.[1];
    const asMe = async (method, what, body) => {
      const r = await reviewFetch(new Request(`${REVIEW}/api/review/${what}`, { method, headers: { authorization: `Bearer ${myLink}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
      const text = await r.text();
      return { status: r.status, data: text ? JSON.parse(text) : null };
    };
    const chosen = round.versions[0];
    for (const v of round.versions) assert.equal((await asMe('PUT', 'score', { version: v, score: v === chosen ? 5 : 3, works: '', turn_down: '' })).status, 200);
    await asMe('POST', 'view', { version: chosen, width: 'desktop' });
    await asMe('POST', 'view', { version: chosen, width: 'phone' });
    assert.equal((await asMe('POST', 'hand-in', {})).status, 200);
    const byField = (field) => fromOld.find((f) => f.field === field);
    const NEW_PHONE = '01632 960 775';
    const phone = byField('/buying/contact/phone');
    const legal = byField('/company/legal_name');
    assert.ok(phone && legal, `the phone number and the registered name are among the facts: ${fromOld.map((f) => f.field)}`);
    // A correction must be a change, and an address must read as one.
    assert.equal((await asMe('PUT', 'fact', { fact: phone.id, answer: 'correct', words: phone.says })).status, 422);
    assert.equal((await asMe('PUT', 'fact', { fact: phone.id, answer: 'correct', words: NEW_PHONE })).status, 200);
    assert.equal((await asMe('PUT', 'fact', { fact: legal.id, answer: 'drop' })).status, 200);
    let { why } = (await asMe('GET', 'state')).data.decide.approve[chosen];
    assert.ok(why.some((w) => /Facts to confirm/.test(w)), `approval waits while facts are open: ${why.join(' ')}`);
    for (const f of facts) if (f !== phone && f !== legal) assert.equal((await asMe('PUT', 'fact', { fact: f.id, answer: 'confirm' })).status, 200, f.id);
    for (const h of r1.versions.find((v) => v.id === chosen).checks.human) assert.equal((await asMe('PUT', 'tick', { version: chosen, rule: h.id })).status, 200);
    // The facts only the company can give, asked again beside approval: the practice said in the
    // chat that it has none of them, so the decision-maker answers each that there is none.
    for (const f of (await asMe('GET', 'state')).data.decide.schema_facts.list) assert.equal((await asMe('PUT', 'schema-fact', { fact: f.id, answer: 'none' })).status, 200, f.id);
    const state = (await asMe('GET', 'state')).data.decide.approve[chosen];
    ({ why } = state);
    assert.deepEqual(why, [], `what still holds approval back: ${why.join(' ')}`);
    assert.equal((await asMe('POST', 'approve', { version: chosen, statement: state.statement })).status, 200);

    // ---- seams 3 and 4: the answers go into the brief; the site goes live on both host names ---
    await conductor.tick();
    rec = conductor.records()[0];
    assert.equal(rec.state, 'live', `the record: ${JSON.stringify({ history: rec.history, problem: rec.problem })}`);
    assert.equal(reads, 1, 'the old site was not read again');
    const approved = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'brief.json'), 'utf8'));
    const after = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'site.json'), 'utf8'));
    assert.equal(approved.approval.state, 'approved');
    assert.equal(approved.buying.contact.phone, NEW_PHONE, 'the corrected phone number is the brief\'s');
    assert.equal(approved.company.legal_name, undefined, 'the dropped name is gone');
    assert.equal(approved.company.since, '1998', 'a confirmed fact stays');
    for (const p of approved.proof.filter((x) => x.id.startsWith('os-p'))) assert.equal(p.may_show, 'yes', `${p.id} was confirmed`);
    assert.ok(proofFromOld.length === 0 || approved.proof.some((x) => x.id.startsWith('os-p')));
    // Nothing from the old site waits any more; what was corrected or dropped is held, so that no
    // page can still say it.
    const still = (after.unconfirmed || []).filter((e) => e.field);
    assert.deepEqual(still, [], `nothing waits: ${JSON.stringify(still)}`);
    const held = (after.unconfirmed || []).filter((e) => /^old-site-.*-old-r1$/.test(e.id));
    assert.equal(held.length, 2, JSON.stringify(after.unconfirmed));
    assert.ok(held.some((e) => e.words.some((w) => /1632\s*960\s*418/.test(w))), 'the old phone number is held');
    // Mapped again on the approved site before it went live: the same rules.
    assert.equal(after.redirects.length, settings.redirects.length);

    // Live through the go-live module, routed on both host names. The new site's own host (its
    // origin, www here) is canonical; the bare one sends every address on to the same path there.
    assert.deepEqual([...rec.hosts.attached].sort(), [BARE, WWW]);
    assert.equal(rec.hosts.canonical, WWW);
    assert.deepEqual(rec.hosts.redirects, [{ from: BARE, to: WWW }]);
    const worker = (await siteControl.publisher.hostingOf(rec.site_control.site)).worker;
    assert.deepEqual(cloudflare.hostsOf(worker).sort(), [BARE, WWW], 'the stand-in for Cloudflare routes both host names to the site\'s Worker');
    assert.match(mailTo(/Your site is live/).text, /Its own address is www\.pellowbrook-surveyors\.example\.com\. pellowbrook-surveyors\.example\.com sends every visitor on to the same page there\. The addresses of your old site lead to their new pages there/);
    const OLD_TO_NEW = [['/how-it-works.html', '/how-it-works/'], ['/prices.html', '/contact/'], ['/news/2019/03/damp-myths.html', '/articles/damp-myths/'], ['/team.php', '/about/']];
    const home = await cloudflare.siteFetch(`https://${WWW}/`);
    assert.equal(home.status, 200, 'the canonical host serves the new site');
    const homeText = await home.text();
    assert.match(homeText, /Know the house before you buy it/);
    assert.doesNotMatch(homeText, /class="draft-strip/);
    for (const [from, to] of OLD_TO_NEW) {
      const moved = await cloudflare.siteFetch(`https://${WWW}${from}`, { redirect: 'manual' });
      assert.equal(moved.status, 301, `${WWW}${from} answers 301`);
      assert.equal(moved.headers.get('location'), to, `${WWW}${from} leads to ${to}`);
      // The bare host sends the same old address to the canonical host first, then on.
      const hop = await cloudflare.siteFetch(`https://${BARE}${from}`, { redirect: 'manual' });
      assert.equal(hop.status, 301, `${BARE}${from} answers 301`);
      assert.equal(hop.headers.get('location'), `https://${WWW}${from}`, `${BARE}${from} leads to the same path on ${WWW}`);
      for (const host of [WWW, BARE]) {
        const there = await cloudflare.siteFetch(`https://${host}${from}`);
        assert.equal(there.status, 200, `${host}${from}, followed, reaches a page`);
      }
    }
    const bareHome = await cloudflare.siteFetch(`https://${BARE}/`, { redirect: 'manual' });
    assert.equal(bareHome.headers.get('location'), `https://${WWW}/`);
    const contact = await (await cloudflare.siteFetch(`https://${WWW}/contact/`)).text();
    assert.ok(contact.includes(NEW_PHONE) || contact.includes(NEW_PHONE.replace(/\s/g, '')), 'the live contact page has the corrected phone number');
    assert.doesNotMatch(contact, /1632\s*960\s*?418/, 'and not the old one');
    assert.equal(rec.problem, undefined, JSON.stringify(rec.problem));
    // A tick after going live routes nothing twice and stops on nothing.
    await conductor.tick();
    assert.deepEqual(cloudflare.hostsOf(worker).sort(), [BARE, WWW]);
    assert.equal(conductor.records()[0].problem, undefined);
    t.diagnostic(`old site: ${fromOld.length} facts and ${proofFromOld.length} lines of proof answered, ${rec.old_site.pages} pages kept, ${after.redirects.length} redirects; live on ${rec.hosts.attached.join(' and ')}`);
  } finally {
    for (const s of stop.reverse()) await s();
  }
});
