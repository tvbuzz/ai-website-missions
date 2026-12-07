// One invented client, carried through the whole product: a paid sign-up against the stand-in
// for Stripe, an account, a brief built by chatting with their own assistant, several versions,
// the decision-maker's approval on the review screen, going live through the go-live module
// against the stand-in for Cloudflare, the monthly fee starting at that moment, and a first
// change made by conversation through site control.
//
// Between the parts nobody types a command: the client acts (pays, answers, approves, asks for
// a change), and the journey's conductor, run as a timer would run it, hands each part's record
// to the next. Nothing here leaves this machine: Stripe, Cloudflare and every mail are
// stand-ins, and every person, company and answer is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import worker from '../../signup/src/worker.js';
import { standingOf, needsAPerson, dealtWith } from '../../signup/src/app.js';
import { seedSite } from '../../mcp-server/src/admin.js';
import { contrast } from '../../core/theme/colour.js';
import { createStandIn } from '../../signup/stand-in/stripe.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { openStore as openBriefStore } from '../../brief-chat/src/store.js';
import { createApp as createBriefApp } from '../../brief-chat/src/app.js';
import { runScript, fakeClock, BASE as BRIEF_BASE } from '../../brief-chat/test/helpers.js';
import { createReviewStore } from '../../review/src/app.js';
import { startServer } from '../../mcp-server/src/server.js';
import { GoLivePublisher } from '../../mcp-server/src/golive.js';
import { buildOnlyCheck } from '../../mcp-server/src/build.js';
import { memoryMailer } from '../../mcp-server/src/mail.js';
import { tool, pkce } from '../../mcp-server/test/helpers.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { createConductor, ACCOUNT_HOLDER } from '../src/conductor.js';
import { setHold, probeCore } from '../../mcp-server/src/rollout.js';
import { CLIENT, CONVERSATIONS, WORDS } from './brackenridge.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `journey-${name}-`));
const schemaOf = (folder) => fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');

// ---- the sign-up Worker, served on this machine on the stand-in database --------------------
async function serveWorker(env) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = `http://${req.headers.host}${req.url}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const answer = await worker.fetch(new Request(url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), env);
    const out = {};
    answer.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
    const cookies = answer.headers.getSetCookie();
    if (cookies.length) out['set-cookie'] = cookies;
    res.writeHead(answer.status, out);
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// A browser with no screen, as the client's: it keeps the sign-up's cookies, sends forms the way
// a browser does from our own page, and follows nothing by itself.
function browserFor(origin) {
  const jar = new Map();
  const send = async (method, address, form) => {
    const url = address.startsWith('http') ? address : `${origin}${address}`;
    const target = new URL(url);
    const headers = {};
    if (target.origin === origin) { headers['cf-connecting-ip'] = '203.0.113.7'; if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; '); }
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; headers.origin = target.origin; body = new URLSearchParams(form).toString(); }
    const res = await fetch(url, { method, headers, body, redirect: 'manual' });
    if (target.origin === origin) for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const eq = pair.indexOf('='); jar.set(pair.slice(0, eq), pair.slice(eq + 1)); }
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  };
  return { get: (a) => send('GET', a), post: (a, f = {}) => send('POST', a, f) };
}
// The stylesheet text of a built page: the page itself and the stylesheets it links, read from
// its folder (a version of a round), or the page's own text (from the live site).
function cssOf(folderOrHtml) {
  if (!fs.existsSync(folderOrHtml)) return folderOrHtml;
  const html = fs.readFileSync(path.join(folderOrHtml, 'index.html'), 'utf8');
  const linked = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"/g)].map((m) => m[1]);
  const files = linked.map((href) => { const rel = href.replace(/^(\.\.\/)+|^\//, ''); for (const base of [folderOrHtml, path.join(folderOrHtml, '..', '..')]) { const f = path.join(base, rel); if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8'); } return ''; });
  return [html, ...files].join('\n');
}
const hiddenFields = (text, action) => {
  const form = new RegExp(`<form method="post" action="${action}">([\\s\\S]*?)</form>`).exec(text);
  return Object.fromEntries([...(form ? form[1] : '').matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
};

// ---- site control's sign-in, as the client's assistant walks it -------------------------------
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
// A must-have no site built here can have: a live feed from another site.
const INSTAGRAM = 'Our Instagram feed on the home page.';
const form = (url, fields) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) });
const field = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? null;
async function signInToSiteControl(server, mailer, email, wantSite = null) {
  const reg = await (await fetch(`${server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLAUDE] }) })).json();
  const { verifier, challenge } = pkce();
  const u = new URL(`${server.url}/authorize`);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: CLAUDE, state: 'st', scope: 'site:read site:write site:publish', code_challenge: challenge, code_challenge_method: 'S256', resource: server.mcpUrl })) u.searchParams.set(k, v);
  const request = field(await (await fetch(u, { redirect: 'manual' })).text(), 'request');
  await form(`${server.url}/authorize/email`, { request, email });
  const consent = await (await form(`${server.url}/authorize/code`, { request, code: mailer.lastCode(email) })).text();
  const ticket = field(consent, 'ticket');
  const site = wantSite && consent.includes(`name="site" value="${wantSite}"`) ? wantSite : field(consent, 'site') ?? /name="site" value="([^"]+)"/.exec(consent)?.[1];
  assert.ok(ticket && site, 'the code mailed to the address that paid opens the consent page, with the client\'s site on it');
  const body = new URLSearchParams({ request, ticket, site, decision: 'allow' });
  for (const s of ['site:write', 'site:publish']) body.append('scope', s);
  const back = await form(`${server.url}/authorize/decision`, body);
  const code = new URL(back.headers.get('location')).searchParams.get('code');
  const tokens = await (await form(`${server.url}/token`, { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: CLAUDE, code_verifier: verifier, resource: server.mcpUrl })).json();
  assert.ok(tokens.access_token, JSON.stringify(tokens));
  return { token: tokens.access_token, site };
}

// The whole journey. With stripeDownAtGoLive, Stripe does not answer at the moment the site goes
// live: the site goes live all the same, and the sign-up module's own timer starts the fee.
// With mailDownAtFirstTick, no mail can be sent during the first tick: the brief's code is kept
// in the client's record and sent at the next tick, and no second brief is opened.
//
// The variants for the gaps the first run found:
// - paymentsLapse: after the first change the client's payments fail for good. Site control
//   then refuses every change, with the reason, while the client can still read their site and
//   the live site stays up; once the payment is settled, changes work again.
// - brandColour: the client keeps a brand colour on which neither white nor near-black words
//   reach 4.5 to 1. The builder keeps it exactly and gives buttons the nearest readable shade:
//   the client does not stop before the first round.
// - answerLostAtRound1: the tick stops right after the review store opened round 1, before its
//   answer was kept. The next tick gets the same round, by its key, not a second one.
// - moneyBack ('refund' or 'dispute'): the setup fee goes back before any work starts. No
//   brief is opened until a person closes the note about it.
// - addressHasSiteControlAccount: the address that pays already has an account in site
//   control. The site goes under that account at going live, in place of stopping there.
// - heldAtGoLive: the studio holds back the shared core this server builds with (the core
//   roll-out's switch) when the approved site is about to go live. It waits, its fee does not
//   start, and it goes live once the hold is lifted.
// - cannotBuild: the owner's must-haves also hold "Our Instagram feed on the home page", which no
//   site built here can have. At approval they choose a link to their Instagram page in its
//   place; the journey hands that choice to the team (its log, and the approval on the record),
//   and the brief keeps the must-have in the owner's words.
async function journey(t, { cannotBuild = false, stripeDownAtGoLive = false, mailDownAtFirstTick = false, paymentsLapse = false, brandColour = null, answerLostAtRound1 = false, moneyBack = null, addressHasSiteControlAccount = false, heldAtGoLive = false, signupCompany = CLIENT.company } = {}) {
  const stop = [];
  try {
    // ---- the world: every outside service is a stand-in on this machine ---------------------
    const webhookSecret = `standin-signing-${crypto.randomBytes(18).toString('hex')}`;
    const stripe = createStandIn({ webhookSecret });
    const stripeOrigin = await stripe.start();
    stop.push(() => stripe.stop());
    const signupDb = d1Standin();
    await signupDb.exec(schemaOf(path.join(root, 'signup', 'migrations')));
    const signupEnv = { DB: signupDb, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: stripeOrigin, STRIPE_PAGES_ORIGIN: stripeOrigin, STRIPE_SECRET_KEY: `standin-not-a-key-${crypto.randomBytes(6).toString('hex')}`, STRIPE_WEBHOOK_SECRET: webhookSecret, MAILER: 'stand-in' };
    const signup = await serveWorker(signupEnv);
    stop.push(() => signup.close());
    signupEnv.PUBLIC_ORIGIN = signup.origin;
    stripe.setReceiver(`${signup.origin}/stripe/webhook`);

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
    // The conductor's way to the store. With answerLostAtRound1, the first round the store
    // opens is opened, and then the tick stops before it has the answer.
    let loseAnOpening = answerLostAtRound1;
    const conductorReviewFetch = async (request) => {
      const res = await reviewFetch(request);
      if (loseAnOpening && new URL(request.url).pathname === '/v1/rounds' && res.status === 201) { loseAnOpening = false; throw new Error('the tick stopped right after the store opened the round'); }
      return res;
    };
    const roundsInStore = async () => (await reviewDb.prepare('SELECT COUNT(*) AS n FROM rounds').first()).n;

    const cfAccount = crypto.randomBytes(16).toString('hex');
    const cfKey = madeUpKey();
    const cloudflare = await startFakeCloudflare({ apiToken: cfKey, accountId: cfAccount });
    stop.push(() => cloudflare.close());
    const scMailer = memoryMailer();
    const scData = tmp('site-control');
    const siteControl = await startServer({
      dataDir: scData, check: buildOnlyCheck, mailer: scMailer,
      publisher: ({ sites, db, bucket, dataDir, log }) => new GoLivePublisher({ sites, db, bucket, dataDir, log, accountId: cfAccount, subdomain: cloudflare.subdomain, apiBase: cloudflare.apiBase, env: { CLOUDFLARE_API_TOKEN: cfKey }, fetch: localOnlyFetch, sleep: noWait }),
    });
    stop.push(() => siteControl.close());
    if (addressHasSiteControlAccount) {
      // A site the studio set up earlier for the same address, under an account of its own.
      await seedSite(siteControl, { id: 'brackenridge-earlier', account: 'acct-studio-earlier', accountName: 'Brackenridge (set up by the studio)', email: CLIENT.email, from: path.join(root, 'sites', 'sample'), name: 'Brackenridge, the earlier site' });
    }

    // What would be mailed to the client, by the conductor: no mail service is chosen yet.
    const inbox = [];
    const logged = [];
    let mailDown = mailDownAtFirstTick;
    const conductor = createConductor({
      dataDir: tmp('journey'),
      signup: { env: signupEnv },
      brief: { store: briefStore, address: `${BRIEF_BASE}/mcp`, today: () => briefClock.today(), testData: true },
      review: { fetch: conductorReviewFetch, adminToken, address: REVIEW },
      siteControl: { server: siteControl, check: buildOnlyCheck },
      // The studio's words: a writer hands them in once the brief is ready. Here they are ready
      // at once; a conductor asked before then waits.
      words: async (rec, brief) => (brief?.status === 'ready' ? WORDS : null),
      mail: async (m) => { if (mailDown) throw new Error('the mail service did not answer'); inbox.push(m); },
      log: (entry) => logged.push(entry),
    });
    const mailTo = (subject) => inbox.filter((m) => m.to === CLIENT.email && subject.test(m.subject)).at(-1);

    // ---- 1. sign-up: the client picks a plan and pays on the stand-in's payment page ---------
    const client = browserFor(signup.origin);
    const formPage = await client.get(`/sign-up?tier=${CLIENT.tier}&billing=monthly`);
    assert.equal(formPage.status, 200);
    const started = await client.post('/sign-up', { email: CLIENT.email, company: signupCompany, ...hiddenFields(formPage.text, '/sign-up') });
    assert.equal(started.status, 303, started.text.slice(0, 300));
    assert.ok(started.location.startsWith(stripeOrigin), 'the client is sent to the payment page, which is the stand-in\'s');
    const paid = await client.post(started.location, { email: '', pays_by: 'card' });
    assert.equal(paid.status, 303);
    const landing = await client.get(paid.location);
    assert.equal(landing.status, 200);

    const account = await signupDb.prepare('SELECT * FROM accounts WHERE email = ?').bind(CLIENT.email).first();
    assert.ok(account, 'paying made an account');
    assert.equal(account.company, signupCompany);
    const signupSite = await signupDb.prepare('SELECT * FROM sites WHERE account_id = ?').bind(account.id).first();
    assert.equal(signupSite.state, 'empty');
    // The setup fee was taken; the monthly fee waits in a trial until the site goes live.
    const subAtSignUp = stripe.view.subscription(account.stripe_subscription_id);
    assert.equal(subAtSignUp.status, 'trialing', 'the monthly fee has not started at sign-up');
    const setupInvoice = stripe.view.invoice(subAtSignUp.latest_invoice);
    assert.equal(setupInvoice.status, 'paid');
    assert.equal(account.paid_at_signup_cents, 290000, 'the Solo setup fee, $2,900');

    // The welcome mail's sign-in link opens the account page: the site is not started yet.
    const welcome = await signupDb.prepare('SELECT body FROM outbox WHERE to_address = ? ORDER BY id DESC LIMIT 1').bind(CLIENT.email).first();
    const link = /https?:\/\/\S+\/sign-in\/link\?t=([A-Za-z0-9_-]+)/.exec(welcome.body);
    assert.ok(link, 'the welcome mail holds a sign-in link');
    assert.equal((await client.post('/sign-in/link', { t: link[1] })).status, 303);
    const accountPage = async () => (await client.get('/account')).text;
    assert.match(await accountPage(), /Not started yet\. Your brief is the next step\./);
    assert.match(await accountPage(), /Starts the day your site goes live/);

    if (moneyBack) {
      // ---- the setup fee goes back before any work starts: no brief until a person decides --
      const sessionId = new URL(started.location).pathname.split('/').pop();
      if (moneyBack === 'refund') await stripe.refund(sessionId); else await stripe.dispute(sessionId);
      await conductor.tick();
      assert.equal(conductor.records().length, 0, `no brief is opened for an account whose money went back (${moneyBack})`);
      assert.equal(inbox.length, 0, 'and nothing is mailed');
      assert.match(await accountPage(), /Not started yet/);
      const note = (await needsAPerson(signupEnv)).find((n) => n.kind === (moneyBack === 'refund' ? 'money_refunded' : 'payment_disputed'));
      assert.ok(note, 'a person is told');
      assert.match(note.what, /If work on the site has not started, it waits until this note is closed\./);
      await conductor.tick();
      assert.equal(conductor.records().length, 0, 'a second tick opens nothing either');
      // A person decides the work goes on, and closes the note: the brief opens at the next tick.
      assert.equal(await dealtWith(signupEnv, note.id), true);
      await conductor.tick();
      assert.equal(conductor.records().length, 1);
      assert.ok(mailTo(/Your brief/), 'the brief opens once a person closed the note');
      assert.match(await accountPage(), /In progress\./);
      t.diagnostic(`money back (${moneyBack}): no brief until the note was closed, then the brief opened`);
      return;
    }

    // ---- seam 1: the conductor's timer finds the paid account and opens its brief -----------
    await conductor.tick();
    if (mailDownAtFirstTick) {
      assert.equal(inbox.length, 0, 'the mail service was down');
      const first = conductor.records()[0];
      assert.equal(first.outbox.length, 1, 'the mail waits in the record');
      assert.match(await accountPage(), /Not started yet/, 'the site is marked started only once its brief is opened and mailed');
      mailDown = false;
      await conductor.tick();
      assert.equal(conductor.records().length, 1);
      assert.equal(conductor.records()[0].outbox.length, 0, 'and went at the next tick');
      assert.equal(conductor.records()[0].intake, first.intake, 'for the same brief: no second one was opened');
    }
    const briefMail = mailTo(/Your brief/);
    assert.ok(briefMail, 'the address that paid is told how to give the brief');
    const code = /type this code: (bc_[A-Za-z0-9_-]+)/.exec(briefMail.text)?.[1];
    assert.ok(code, briefMail.text);
    assert.match(await accountPage(), /In progress\./, 'the account page now says the site is in progress');
    let rec = conductor.records()[0];
    assert.equal(rec.state, 'brief');
    assert.equal(briefStore.read(rec.intake).people[0].role, ACCOUNT_HOLDER, 'the account holder is the brief\'s decision-maker');
    // A second tick opens nothing twice.
    await conductor.tick();
    assert.equal(inbox.filter((m) => /Your brief/.test(m.subject)).length, 1);

    // ---- 2. the brief, by chat: the client's own assistant, signed in with the mailed code ---
    let conversations = brandColour ? JSON.parse(JSON.stringify(CONVERSATIONS).replaceAll('#A3421A', brandColour)) : CONVERSATIONS;
    if (cannotBuild) {
      conversations = structuredClone(conversations);
      const q13 = conversations[0].turns.find((x) => x[0] === 'answer' && x[1].question === 13)[1];
      q13.said = q13.said.replace('Must have a way to book a repair.', 'Must have a way to book a repair, and our Instagram feed on the home page.');
      q13.reading.must_haves.push({ text: INSTAGRAM, kind: 'feature' });
    }
    await runScript({ INTAKE: {}, CONVERSATIONS: conversations }, { srv: briefServer, existing: { intake: rec.intake, codes: { owner: code } } });

    // ---- seams 2 and 3: the ready brief becomes a site folder and round 1 of the review -----
    await conductor.tick();
    if (answerLostAtRound1) {
      const stopped = conductor.records()[0];
      assert.equal(await roundsInStore(), 1, 'the store opened round 1');
      assert.equal(stopped.rounds.length, 0, 'and the record did not keep its answer');
      assert.match(stopped.problem?.what ?? '', /the tick stopped right after the store opened the round/);
      assert.equal(stopped.opening?.n, 1, 'the round\'s key was written down before the store was asked');
      assert.equal(mailTo(/round 1/), undefined, 'no round-1 mail went: its links were lost with the answer');
      await conductor.tick();
      assert.equal(await roundsInStore(), 1, 'the next tick found the same round by its key: no second round');
      assert.equal(conductor.records()[0].rounds[0].asked_again, true);
      assert.equal(conductor.records()[0].opening, undefined);
    }
    rec = conductor.records()[0];
    assert.equal(rec.state, 'review', `the record: ${JSON.stringify(rec.history)}`);
    const brief = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'brief.json'), 'utf8'));
    assert.equal(brief.company.name, CLIENT.company, 'the site folder carries the brief the client gave, untouched');
    assert.ok(brief.directions.length >= 2, 'the brief carries several directions');
    const round = rec.rounds[0];
    assert.deepEqual(round.versions, brief.directions.map((d) => d.id), 'round 1 shows every direction as a version');
    for (const v of round.versions) assert.ok(fs.existsSync(path.join(round.folder, 'public', 'v', v, 'index.html')), `version ${v} is built`);
    const reviewMail = mailTo(/round 1/);
    assert.ok(reviewMail, 'the client is sent their review link');
    assert.equal(inbox.filter((m) => /round 1/.test(m.subject)).length, 1, 'once');
    if (brandColour) {
      // Every version was built with the brand colour exactly, and buttons in a readable shade of it.
      const brief7 = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'brief.json'), 'utf8'));
      assert.deepEqual(brief7.taste.colour.brand_colours.value.colours, [brandColour], 'the brief kept the colour the client gave');
      for (const v of round.versions) {
        const css = cssOf(path.join(round.folder, 'public', 'v', v));
        assert.ok(css.includes(`--primary:${brandColour}`), `version ${v} keeps ${brandColour} as its main colour`);
        const btn = /--btn-bg:(#[0-9a-f]{6})/i.exec(css)?.[1];
        const ink = /--btn-ink:(#[0-9a-f]{6})/i.exec(css)?.[1];
        assert.ok(btn && ink, `version ${v} gives its buttons a shade of their own`);
        assert.ok(contrast(btn, ink) >= 4.5, `version ${v}: the words on a button read (${contrast(btn, ink).toFixed(2)} to 1)`);
      }
    }
    const myLink = /\(decides\): \S+#t=(\S+)/.exec(reviewMail.text)?.[1];
    assert.ok(myLink, reviewMail.text);

    // ---- 3. the review screen: round 1, the decision-maker chooses a version and asks for a change
    // These are the calls the review screen makes for the person, from their own link.
    const as = (link) => async (method, what, body) => {
      const r = await reviewFetch(new Request(`${REVIEW}/api/review/${what}`, { method, headers: { authorization: `Bearer ${link}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
      const text = await r.text();
      return { status: r.status, data: text ? JSON.parse(text) : null };
    };
    let asMe = as(myLink);
    const chosen = round.versions[1] ?? round.versions[0];
    const r1 = JSON.parse(fs.readFileSync(path.join(round.folder, 'round.json'), 'utf8'));
    const homeParts = r1.versions.find((v) => v.id === chosen).pages.find((p) => p.path === '/').parts;
    assert.ok(homeParts.indexOf('offers') >= 0 && homeParts.indexOf('offers') < homeParts.indexOf('cta_band'), `the home page's parts: ${homeParts}`);
    for (const v of round.versions) assert.equal((await asMe('PUT', 'score', { version: v, score: v === chosen ? 5 : 3, works: '', turn_down: '' })).status, 200);
    assert.equal((await asMe('PUT', 'mark', { version: chosen, page: '/', part: 'cta_band', verdict: 'change', aspect: 'layout', way: 'move_up', comment: 'Booking a repair should come first.' })).status, 200);
    assert.equal((await asMe('POST', 'hand-in', {})).status, 200);
    // Nothing moves on while the round is open: a tick now changes nothing.
    await conductor.tick();
    assert.equal(conductor.records()[0].state, 'review');
    assert.equal(conductor.records()[0].rounds.length, 1);
    assert.equal(conductor.records()[0].problem, undefined, 'and stops on no fault: the round is only not decided yet');
    assert.equal((await asMe('PUT', 'base', { version: chosen })).status, 200);
    const lines = (await asMe('GET', 'state')).data.decide.lines;
    assert.ok(lines.length >= 1, 'the change asked for is a line to answer');
    for (const l of lines) assert.equal((await asMe('PUT', 'answer', { line: l.key, answer: 'accept' })).status, 200, l.key);
    assert.equal((await asMe('POST', 'send', {})).status, 200);

    // ---- seam 3: the round's outcome goes into the brief, and round 2 opens by itself ----------
    await conductor.tick();
    rec = conductor.records()[0];
    assert.equal(rec.state, 'review', 'a round that ends in changes is not an approval: nothing goes live');
    assert.equal(rec.rounds.length, 2);
    assert.equal(rec.site_control, undefined, 'site control has no site for this client yet');
    assert.equal(stripe.view.subscription(account.stripe_subscription_id).status, 'trialing');
    const newest = `${chosen}-r1`;
    // Since review rounds can change structure, later rounds also show the other first directions,
    // to compare and to take a set from, never to choose.
    assert.deepEqual(rec.rounds[1].versions, [newest, chosen, ...rec.rounds[0].versions.filter((v) => v !== chosen)], 'round 2 shows the new version beside the one before, then the other first directions');
    const r2Built = fs.readFileSync(path.join(rec.rounds[1].folder, 'public', 'v', newest, 'index.html'), 'utf8');
    const at = (html, part) => html.indexOf(`data-section="${part}"`);
    assert.ok(at(r2Built, 'cta_band') >= 0 && at(r2Built, 'cta_band') < at(r2Built, 'offers'), 'the booking band now comes before the offers in the new version');
    const r2Before = fs.readFileSync(path.join(rec.rounds[1].folder, 'public', 'v', chosen, 'index.html'), 'utf8');
    assert.ok(at(r2Before, 'offers') < at(r2Before, 'cta_band'), 'and not in the version before it');
    const round2Mail = mailTo(/round 2/);
    assert.ok(round2Mail, 'the client is sent the link to round 2');
    asMe = as(/\(decides\): \S+#t=(\S+)/.exec(round2Mail.text)[1]);

    // ---- round 2: the decision-maker looks at both widths, ticks, and approves ----------------
    assert.equal((await asMe('PUT', 'score', { version: newest, score: 5, works: 'Shorter, and still ours', turn_down: '' })).status, 200);
    await asMe('POST', 'view', { version: newest, width: 'desktop' });
    await asMe('POST', 'view', { version: newest, width: 'phone' });
    assert.equal((await asMe('POST', 'hand-in', {})).status, 200);
    // What only a person can check, as the round lists it for this version: the screen shows each to tick.
    const r2 = JSON.parse(fs.readFileSync(path.join(rec.rounds[1].folder, 'round.json'), 'utf8'));
    const toTick = r2.versions.find((v) => v.id === newest).checks.human;
    assert.ok(toTick.length >= 1, 'the brief\'s must-have that no machine can check waits for the decision-maker\'s tick');
    for (const h of toTick) assert.equal((await asMe('PUT', 'tick', { version: newest, rule: h.id })).status, 200);
    if (cannotBuild) {
      // The feed is named as something we can't build, not as a box to tick; approval waits for the choice.
      assert.ok(!toTick.some((h) => h.text === INSTAGRAM), 'the feed is no box to tick');
      const feed = (await asMe('GET', 'state')).data.decide.approve[newest].cannot?.find((r) => r.text === INSTAGRAM);
      assert.ok(feed, 'the round names the feed as a must-have we can\'t build');
      assert.match((await asMe('GET', 'state')).data.decide.approve[newest].why.join(' '), /something we can't build/);
      const link = feed.choices.find((c) => c.id === 'link');
      assert.match(link.text, /link to your Instagram page/);
      assert.equal((await asMe('PUT', 'cannot', { rule: feed.id, choice: 'link' })).status, 200);
    }
    // The facts only the company can give, asked for again beside approval: the workshop said in
    // the chat that it has no pages elsewhere and no articles, so the decision-maker answers each
    // that there is none, and approval stops waiting on them.
    const facts = (await asMe('GET', 'state')).data.decide.schema_facts.list;
    assert.deepEqual(facts.map((f) => f.fact).sort(), ['articles_writer', 'profiles']);
    assert.match((await asMe('GET', 'state')).data.decide.approve[newest].why.join(' '), /"your company's pages elsewhere"/);
    for (const f of facts) assert.equal((await asMe('PUT', 'schema-fact', { fact: f.id, answer: 'none' })).status, 200);
    const { statement, why } = (await asMe('GET', 'state')).data.decide.approve[newest];
    assert.deepEqual(why, [], `what still holds approval back: ${why.join(' ')}`);
    const approved = await asMe('POST', 'approve', { version: newest, statement });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    // The monthly fee is still waiting: approval is not going live.
    assert.equal(stripe.view.subscription(account.stripe_subscription_id).status, 'trialing');

    // ---- seams 3 and 4: the approval goes into the brief; the site goes live; the fee starts -
    const before = stripe.view.subscription(account.stripe_subscription_id);
    if (stripeDownAtGoLive) stripe.state.failApi = () => 503;
    if (heldAtGoLive) {
      // The studio holds back the shared core this server builds with (the core roll-out's
      // switch): the approved site is not made live on it, and its fee does not start.
      await setHold(siteControl.db, { on: true, why: 'the journey test holds the core', core: await probeCore() });
      await conductor.tick();
      rec = conductor.records()[0];
      assert.equal(rec.state, 'going_live', `the record: ${JSON.stringify(rec.history)}`);
      assert.match(rec.problem?.what || '', /held back the shared core/);
      assert.equal((await siteControl.sites.open(rec.site_control.site)).live(), null, 'nothing went live on the held core');
      assert.equal(stripe.view.subscription(account.stripe_subscription_id).status, 'trialing', 'and the fee has not started');
      // The studio lifts the hold; the next tick makes the site live, as it would have.
      await setHold(siteControl.db, { on: false, by: 'the journey test' });
    }
    await conductor.tick();
    if (stripeDownAtGoLive) {
      rec = conductor.records()[0];
      assert.equal(rec.state, 'live', 'the site goes live whatever Stripe answers');
      assert.equal(rec.fee.result, 'left_to_the_signup_timer');
      assert.equal(stripe.view.subscription(account.stripe_subscription_id).status, 'trialing', 'Stripe was not reached: the fee has not started yet');
      assert.equal((await signupDb.prepare('SELECT state FROM sites WHERE account_id = ?').bind(account.id).first()).state, 'live', 'but the sign-up module knows the site is live');
      // Stripe answers again; the sign-up module's timer, as it runs every five minutes, starts the fee.
      stripe.state.failApi = null;
      await worker.scheduled({ cron: '*/5 * * * *' }, signupEnv);
      const started = stripe.view.subscription(account.stripe_subscription_id);
      assert.equal(started.status, 'active', 'the timer started the fee');
      await worker.scheduled({ cron: '*/5 * * * *' }, signupEnv);
      assert.equal(stripe.view.subscription(account.stripe_subscription_id).latest_invoice, started.latest_invoice, 'and the next round of the timer starts nothing more');
    }
    rec = conductor.records()[0];
    assert.equal(rec.state, 'live', `the record: ${JSON.stringify(rec.history)}`);
    const approvedBrief = JSON.parse(fs.readFileSync(path.join(rec.site_dir, 'brief.json'), 'utf8'));
    assert.equal(approvedBrief.approval.state, 'approved');
    assert.equal(approvedBrief.approval.approved_version, newest);
    assert.equal(approvedBrief.approval.statement, statement);
    if (cannotBuild) {
      // The brief keeps the must-have as the owner said it; the approval's words say what they chose.
      assert.ok(approvedBrief.must_haves.some((r) => r.text === INSTAGRAM), 'the must-have stays in the brief');
      assert.match(statement, /"Our Instagram feed on the home page\." \(in its place: a link to your Instagram page/);
      // The journey hands the team the choice: on the approval it carries, and in its log.
      const chosen = rec.approved.cannot_build;
      assert.equal(chosen.length, 1);
      assert.equal(chosen[0].text, INSTAGRAM);
      assert.equal(chosen[0].choice, 'link');
      assert.match(chosen[0].instead, /^A link to your Instagram page/);
      assert.match(rec.approved.left_for_team[0], /^"Our Instagram feed on the home page\." can't be built .*in its place: a link to your Instagram page.*Add it to the site$/);
      const told = logged.filter((e) => e.journey === 'choices left for the team');
      assert.equal(told.length, 1, 'told once');
      assert.deepEqual(told[0].left, rec.approved.left_for_team);
      assert.equal(told[0].site, rec.site);
    } else assert.equal(rec.approved.cannot_build, undefined, 'a brief with nothing we can\'t build carries no choice');

    // Live through the go-live module, on the stand-in for Cloudflare: one Worker for this site.
    assert.match(rec.live_address, /^https:\/\/aiws-[0-9a-f]{16}\.[a-z0-9-]+\.workers\.dev\/$/);
    const home = await cloudflare.siteFetch(rec.live_address);
    assert.equal(home.status, 200);
    const homeText = await home.text();
    assert.match(homeText, /Your bike, fixed properly/);
    assert.doesNotMatch(homeText, /class="draft-strip/, 'the live site is no draft');
    assert.doesNotMatch(homeText, /noindex/, 'and it is open to search engines');
    const atLive = (part) => homeText.indexOf(`data-section="${part}"`);
    assert.ok(atLive('cta_band') >= 0 && atLive('cta_band') < atLive('offers'), 'the approved version is the one live: the booking band comes before the offers');

    // The fee started at going live, and not before: the trial ended and the first month was billed.
    if (!stripeDownAtGoLive) assert.equal(rec.fee.result, 'fee_started');
    const after = stripe.view.subscription(account.stripe_subscription_id);
    assert.equal(after.status, 'active');
    assert.notEqual(after.latest_invoice, before.latest_invoice, 'a new invoice: the first month');
    const firstMonth = stripe.view.invoice(after.latest_invoice);
    assert.equal(firstMonth.status, 'paid');
    assert.equal(firstMonth.amount_paid, 19900, 'the Solo site fee, $199 a month');
    assert.ok(after.trial_end <= Math.floor(Date.now() / 1000) + 5, 'the trial ended today, the day the site went live');
    const liveSite = await signupDb.prepare('SELECT * FROM sites WHERE id = ?').bind(signupSite.id).first();
    assert.equal(liveSite.state, 'live');
    assert.ok(liveSite.went_live_at);
    assert.match(await accountPage(), /Live\./);
    assert.match(await accountPage(), /Running\. Next payment on/);
    const liveMail = mailTo(/Your site is live/);
    assert.ok(liveMail && liveMail.text.includes(rec.live_address) && liveMail.text.includes(siteControl.mcpUrl), 'the client is told where the site is and where to connect their assistant');
    // A tick after going live does nothing more: no second fee, no second site, no fault.
    await conductor.tick();
    assert.equal(stripe.view.subscription(account.stripe_subscription_id).latest_invoice, after.latest_invoice);
    if (addressHasSiteControlAccount) {
      assert.equal(rec.site_control.account, 'acct-studio-earlier', 'the new site went under the account that has the address');
      assert.deepEqual((await siteControl.sites.ids()).sort(), ['brackenridge-earlier', rec.site_control.site].sort(), 'beside the earlier site, with no second account');
    } else assert.deepEqual(await siteControl.sites.ids(), [rec.site_control.site], 'one site in site control');
    rec = conductor.records()[0];
    assert.equal(rec.problem, undefined, `no step stopped: ${JSON.stringify(rec.problem)}`);
    assert.equal(rec.fee.settled, true, 'sign-up gave a settled answer on the fee');
    assert.deepEqual(rec.outbox, [], 'every mail went');

    // ---- 5. the first change, by conversation through site control ----------------------------
    // The client's assistant signs in with a code mailed to the address that paid, then asks for
    // the change and, since the client said to put it live, publishes it after a passing preview.
    const { token, site } = await signInToSiteControl(siteControl, scMailer, CLIENT.email, rec.site_control.site);
    assert.equal(site, rec.site_control.site, 'the sign-in opens the client\'s own site');
    const glance = await tool(siteControl, token, 'get_site');
    assert.equal(glance.isError, false, glance.said);
    const edit = await tool(siteControl, token, 'edit_page', { path: '/', headline: 'Bikes fixed properly, priced first' });
    assert.equal(edit.isError, false, edit.said);
    const preview = await tool(siteControl, token, 'preview');
    assert.equal(preview.isError, false, preview.said);
    assert.match(await (await cloudflare.siteFetch(preview.data.preview_address)).text(), /Bikes fixed properly, priced first/);
    assert.doesNotMatch(await (await cloudflare.siteFetch(rec.live_address)).text(), /Bikes fixed properly, priced first/, 'not live before publish');
    const published = await tool(siteControl, token, 'publish', { version: preview.data.version });
    assert.equal(published.isError, false, published.said);
    assert.equal(published.data.live_copy_address, rec.live_address);
    assert.match(await (await cloudflare.siteFetch(rec.live_address)).text(), /Bikes fixed properly, priced first/);
    const history = await tool(siteControl, token, 'get_history');
    assert.equal(history.isError, false, history.said);

    // Publishing a change does not start the fee again.
    assert.equal(stripe.view.subscription(account.stripe_subscription_id).latest_invoice, after.latest_invoice);
    if (brandColour) assert.ok(cssOf(await cloudflare.siteFetch(rec.live_address).then((r) => r.text())).includes(`--primary:${brandColour}`), 'the live site keeps the brand colour');

    if (paymentsLapse) {
      // ---- 6. the client's payments fail for good: changes stop, the site stays up -----------
      const subId = account.stripe_subscription_id;
      const live = async () => cloudflare.siteFetch(rec.live_address);
      stripe.cardFails(subId, true);
      await stripe.renew(subId);
      await conductor.tick();
      assert.equal((await standingOf(signupEnv, account.id)).state, 'payment_failing');
      const whileRetrying = await tool(siteControl, token, 'edit_page', { path: '/', headline: 'Still ours while Stripe retries' });
      assert.equal(whileRetrying.isError, false, `a payment that Stripe still retries stops nothing: ${whileRetrying.said}`);
      await stripe.retriesEnd(subId, 'unpaid');
      const standing = await standingOf(signupEnv, account.id);
      assert.equal(standing.may_edit, false, 'sign-up: payments finally failed, editing stops');
      assert.equal(standing.site_up, true);
      // Before the next tick, site control does not know yet; at the tick, the conductor tells it.
      await conductor.tick();
      rec = conductor.records()[0];
      assert.equal(rec.editing.state, 'paused');
      assert.equal(rec.problem, undefined, JSON.stringify(rec.problem));
      const refused = await tool(siteControl, token, 'edit_page', { path: '/', headline: 'Changed while unpaid' });
      assert.equal(refused.isError, true, 'a change is refused');
      assert.match(refused.said, /^Nothing was changed: Changes to this site are paused, because the payments for it stopped\. The site stays up as it is until \d{1,2} [A-Z][a-z]+ \d{4}\. Once the payment is settled, changes work again/);
      for (const [name, args] of [['preview', {}], ['publish', { version: preview.data.version }], ['undo', { to_version: 1, make_live: true }]]) {
        const r = await tool(siteControl, token, name, args);
        assert.equal(r.isError, true, `${name} is refused too: ${r.said}`);
      }
      const read = await tool(siteControl, token, 'get_site');
      assert.equal(read.isError, false, 'the client can still read their site');
      assert.match(read.data.changes_paused.why, /payments for it stopped/);
      const liveNow = await live();
      assert.equal(liveNow.status, 200, 'the live site stays up');
      assert.match(await liveNow.text(), /Bikes fixed properly, priced first/, 'as it was');
      // The client settles the payment: Stripe's next try goes through.
      stripe.cardFails(subId, false);
      await stripe.retry(subId);
      assert.equal((await standingOf(signupEnv, account.id)).may_edit, true);
      await conductor.tick();
      rec = conductor.records()[0];
      assert.equal(rec.editing.state, 'open');
      const again = await tool(siteControl, token, 'edit_page', { path: '/', headline: 'Back to changing it ourselves' });
      assert.equal(again.isError, false, `changes work again: ${again.said}`);
      assert.equal((await tool(siteControl, token, 'get_site')).data.changes_paused, undefined);
      t.diagnostic('payments lapsed: changes paused with the site up and readable; settled: changes work again');
    }
    t.diagnostic(`journey: ${rec.history.map((h) => h.state).join(' -> ')}; round 1 chose ${chosen} of ${round.versions.join(', ')} and moved the booking band up; round 2 approved ${newest}; live at ${rec.live_address}`);
  } finally {
    for (const s of stop.reverse()) await s();
  }
}

test('an invented client goes from a paid sign-up to a live site and a first change by conversation, with no command typed between the parts', { timeout: 15 * 60 * 1000 }, (t) => journey(t));

test('a must-have no site here can have is named at approval; the decision-maker chooses a link in its place, and the journey hands that choice to the team', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { cannotBuild: true }));

test('when Stripe does not answer at going live, the site goes live and the sign-up module\'s timer starts the fee, once', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { stripeDownAtGoLive: true }));

test('when the studio holds the shared core at going live, the site waits and its fee does not start; once the hold is lifted, it goes live', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { heldAtGoLive: true }));

test('when the mail service is down at the first tick, the brief\'s code is sent at the next tick, and no second brief is opened', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { mailDownAtFirstTick: true }));

test('when the client\'s payments fail for good, site control refuses every change with the reason while the client can read the site and it stays up; once settled, changes work again', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { paymentsLapse: true }));

test('a brand colour on which no text reads is kept exactly, buttons take the nearest readable shade, and the client does not stop before the first round', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { brandColour: '#CC5500' }));

test('when a tick stops right after the review store opened a round, the next tick gets that round by its key, not a second one', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { answerLostAtRound1: true }));

test('a setup fee refunded before work starts opens no brief until a person closes the note about it', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { moneyBack: 'refund' }));

test('a payment disputed before work starts opens no brief until a person closes the note about it', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { moneyBack: 'dispute' }));

test('an address that already has a site-control account takes the new site under that account at going live, and signs in once to it', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { addressHasSiteControlAccount: true }));

// A company whose name, as typed at sign-up, is written in letters that have no plain a-z
// form (Danish Ø and æ here; equally ß, Ł, Cyrillic, Greek, Chinese or Japanese) is carried
// like any other: the tick opens its brief and mails it, and the client goes the whole way.
// (At the fifth join the brief's id kept those letters, the brief store refused it, and the
// client never got a brief.) The brief itself carries the name the client gives in it.
test('a paying client whose company name has letters outside a-z gets their brief and goes the whole way', { timeout: 15 * 60 * 1000 }, (t) => journey(t, { signupCompany: 'Øresund Cykelværksted' }));
