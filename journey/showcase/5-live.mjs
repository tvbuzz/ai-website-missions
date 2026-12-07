// Step 5: going live, an expert article arriving, and a change made by conversation.
//
// Site control in its hosted shape on this machine, as mcp-server/test/inbox.test.js sets it up:
// the front (front/front.js) served in Node, the site-control server behind it, and the
// publisher's stand-in for Cloudflare (publisher/test/fake-cloudflare.js), a real HTTP server on
// 127.0.0.1. Nothing reaches Cloudflare, Yomli or any assistant: the approved Fennick & Rye site
// is set up and made live on the stand-in; an invented article is handed over the way Yomli
// hands one over (inbox/src/send.js, signed with a key made here); the owner signs in to site
// control in Chromium; and the assistant's side of the conversation is a script. Every tool
// call in it is real and every answer is the server's own; no model is called.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openBrowser, shot, serveHandler, writeJson, readJson, WORK, root } from './lib.js';
import { CLIENT } from './client.js';
import { handleFront } from '../../front/front.js';
import { startServer } from '../../mcp-server/src/server.js';
import { hostedOptions } from '../../mcp-server/src/hosted.js';
import { localDatabase } from '../../mcp-server/src/db.js';
import { folderBucket } from '../../mcp-server/src/bucket.js';
import { memoryMailer } from '../../mcp-server/src/mail.js';
import { seedSite, goLive } from '../../mcp-server/src/admin.js';
import { buildOnlyCheck } from '../../mcp-server/src/build.js';
import { readSite } from '../../mcp-server/src/content.js';
import { connectYomli } from '../../mcp-server/src/inbox.js';
import { siteSecret } from '../../inbox/src/sign.js';
import { handOver, receiptOf } from '../../inbox/src/send.js';
import { startFakeCloudflare } from '../../publisher/test/fake-cloudflare.js';
import { madeUpKey, localOnlyFetch, noWait } from '../../publisher/test/helpers.js';
import { tool, pkce, webHost } from '../../mcp-server/test/helpers.js';

const work = path.join(WORK, 'fennick');
const approved = path.join(work, 'site');
const dir = path.join(WORK, 'site-control');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const SITE = 'fennick-and-rye';
const secret = () => crypto.randomBytes(24).toString('base64url');

// ---- the hosted world on this machine ---------------------------------------------------
const key = madeUpKey();
const account = crypto.randomBytes(16).toString('hex');
const fake = await startFakeCloudflare({ apiToken: key, accountId: account });
const env = {
  FRONT_SECRET: secret(), INTERNAL_SECRET: secret(), INBOX_MASTER_SECRET: crypto.randomBytes(32).toString('base64url'),
  DB: await localDatabase(path.join(dir, 'd1.db')), FILES: folderBucket(path.join(dir, 'r2')),
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
let serverUrl = null;
const toServer = (r) => fetch(new URL(new URL(r.url).pathname + new URL(r.url).search, serverUrl), { method: r.method, headers: r.headers, body: r.body, redirect: 'manual', duplex: 'half' });
const front = await serveHandler((request) => handleFront(request, env, { toServer, toChecker: null, ctx }));
const mailer = memoryMailer();
const options = await hostedOptions({
  PUBLIC_URL: front.origin, FRONT_SECRET: env.FRONT_SECRET, INTERNAL_URL: front.origin, INTERNAL_SECRET: env.INTERNAL_SECRET,
  CLOUDFLARE_ACCOUNT_ID: account, WORKERS_SUBDOMAIN: fake.subdomain, CLOUDFLARE_API_TOKEN: key,
}, { mailer, apiBase: fake.apiBase, publisherFetch: localOnlyFetch, sleep: noWait });
const server = await startServer({ dataDir: path.join(dir, 'container'), ...options, check: buildOnlyCheck, host: '127.0.0.1', log: () => {} });
serverUrl = `http://127.0.0.1:${server.port}`;
const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); await server.inbox.idle(); };

// The stand-in's edge, served on this machine so that Chromium can open the live site and a
// preview: requests to this host are answered with what the stand-in serves at `base`.
let base = null;
const edge = await serveHandler(async (request) => {
  const u = new URL(request.url);
  return fake.siteFetch(`${base}${u.pathname.replace(/^\//, '')}${u.search}`);
});
const show = (address) => { base = address.endsWith('/') ? address : `${address}/`; return edge.origin; };

const { browser, page, problems } = await openBrowser();
const transcript = [];
const said = (who, text) => transcript.push({ who, text });
const call = async (token, name, args = {}) => {
  const r = await tool(server, token, name, args);
  transcript.push({ who: 'tool', tool: name, args, isError: r.isError, said: r.said, data: r.data });
  if (r.isError) throw new Error(`${name}: ${r.said}`);
  return r;
};
try {
  // ---- 1. the approved site goes live -----------------------------------------------------
  // When the studio connects the expert-article service, it names the expert in the site's
  // settings (the read-me's "Articles from Yomli"); no tool does that yet, so these lines are
  // written here by hand, into a copy of the approved site: the head baker as a person of the
  // site, a topic for bread, and her Yomli account as the site's one expert.
  const seed = path.join(dir, 'seed');
  fs.cpSync(approved, seed, { recursive: true });
  const settings = readJson(path.join(seed, 'site.json'));
  settings.people = [...(settings.people || []), { id: 'ines-hollowell', name: 'Ines Hollowell', job_title: 'Head baker', bio: 'Ines runs the bakery at Fennick & Rye and starts the dough at five every morning.' }];
  settings.topics = [...(settings.topics || []), { slug: 'bread', name: 'Bread', description: 'How our bread is made, and when to find it on the counter.' }];
  settings.yomli = { publish: 'on_arrival', experts: [{ account: 'yomli-fennick', person: 'ines-hollowell', topics: ['bread'] }] };
  writeJson(path.join(seed, 'site.json'), settings);
  const store = await seedSite(server, { id: SITE, account: 'acct-fennick', accountName: CLIENT.company, email: CLIENT.email, from: seed, name: CLIENT.company, timezone: 'Europe/London' });
  const v1 = await goLive({ store, publisher: server.publisher, check: buildOnlyCheck });
  const liveUrl = await server.publisher.liveUrl(SITE);
  console.log(`live: version ${v1} at the stand-in's ${liveUrl}`);
  await page.goto(show(liveUrl));
  await shot(page, '30-live-home.png', { full: true, maxHeight: 3200, step: 'go-live', how: 'The approved version set up in site control and made live by the go-live module on the stand-in for Cloudflare; the live address served on this machine.' });
  await page.goto(`${edge.origin}/menu/`);
  await shot(page, '31-live-menu.png', { full: true, maxHeight: 2400, step: 'go-live', how: 'The live menu page, from the stand-in.' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(edge.origin);
  await shot(page, '32-live-phone.png', { step: 'go-live', how: 'The live home page at a phone\'s width.' });
  await page.setViewportSize({ width: 1280, height: 800 });

  // What the go-live build made, read back from the live address.
  const files = ['index.html', 'menu/', 'bakery/', 'private-dining/', 'visit/', 'journal/', 'journal/winter-leeks/', 'feed.xml', 'feed.json', 'sitemap.xml', 'llms.txt', 'robots.txt'];
  const got = [];
  for (const f of files) {
    const r = await fake.siteFetch(`${liveUrl}${f === 'index.html' ? '' : f}`);
    const text = await r.text();
    got.push({ file: f, status: r.status, type: (r.headers.get('content-type') || '').split(';')[0], bytes: Buffer.byteLength(text), text });
  }
  const home = got[0].text;
  const ld = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  // The scorecard's own table: this site's build beside provalytics.com, the yardstick the owner
  // named (bin/scorecard.js, run before this step; provalytics.com was read live, read only).
  const scoreMd = path.join(work, 'score-vs.md');
  // The picture's caption speaks of these scores: without them the step stops (README, "Scores").
  if (!fs.existsSync(scoreMd)) throw new Error(`no scorecard at ${scoreMd}: run bin/scorecard.js first (README, "Scores")`);
  const score = fs.readFileSync(scoreMd, 'utf8').split('\n').filter((l) => /^\| (Fennick|provalytics)/.test(l)).map((l) => l.split('|').slice(1, 7).map((c) => c.trim()));
  if (score.length !== 2) throw new Error(`the scorecard has ${score.length} rows for the two sites`);
  writeJson(path.join(WORK, 'go-live.json'), { liveVersion: v1, files: got.map(({ text, ...rest }) => rest), ld, score });
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const llms = got.find((g) => g.file === 'llms.txt').text;
  const feed = got.find((g) => g.file === 'feed.xml').text;
  const ldShort = ld.map((j) => { try { return JSON.stringify(JSON.parse(j), null, 1); } catch { return j; } }).join('\n').split('\n').slice(0, 34).join('\n');
  await page.setContent(`<!doctype html><meta charset="utf-8"><title>What going live made</title>
<style>body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f4f1ec;color:#222}main{max-width:1180px;margin:0 auto;padding:28px}
h1{font-size:22px;margin:0 0 4px}p.note{margin:0 0 18px;color:#555}.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}
section{background:#fff;border:1px solid #ddd;border-radius:8px;padding:14px 16px}h2{font-size:15px;margin:0 0 8px}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{text-align:left;padding:3px 6px;border-bottom:1px solid #eee}
pre{font:12px/1.35 ui-monospace,monospace;white-space:pre-wrap;margin:0;max-height:330px;overflow:hidden;background:#fafafa;padding:8px;border-radius:4px}</style>
<main><h1>What going live made, read back from the live address</h1>
<p class="note">A page I drew to show the real files the go-live build put up on the stand-in for Cloudflare on this machine. Every line below is copied from those files.</p>
<div class="grid"><section><h2>Pages and files, as the live address answers</h2><table><tr><th>Address</th><th>Answer</th><th>Kind</th><th>Size</th></tr>
${got.map((g) => `<tr><td>/${g.file === 'index.html' ? '' : esc(g.file)}</td><td>${g.status}</td><td>${esc(g.type)}</td><td>${(g.bytes / 1024).toFixed(1)} KB</td></tr>`).join('')}</table>
${score ? `<h2 style="margin-top:14px">The scorecard, out of 100: this build beside provalytics.com (read live, every page)</h2><table><tr>${['Site', 'Speed', 'Schema', 'Feeds', 'Links', 'Page basics'].map((k) => `<th>${k}</th>`).join('')}</tr>${score.map((row) => `<tr>${row.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table>` : ''}</section>
<section><h2>For search engines: the home page's structured data (start)</h2><pre>${esc(ldShort)}</pre></section>
<section><h2>For AI assistants: llms.txt (start)</h2><pre>${esc(llms.split('\n').slice(0, 22).join('\n'))}</pre></section>
<section><h2>For feed readers: feed.xml (start)</h2><pre>${esc(feed.slice(0, 1500))}</pre></section></div></main>`);
  await shot(page, '33-build-output.png', { full: true, step: 'go-live', how: 'A page drawn by the showcase from the files the live address serves: their answers and sizes, and the first lines of the structured data, llms.txt and feed.xml, copied as they are.' });

  // ---- 2. an expert article arrives from Yomli ---------------------------------------------
  await connectYomli(server, SITE, ['k1']);
  const yomliSecret = await siteSecret(env.INBOX_MASTER_SECRET, SITE, 'k1');
  const article = {
    id: 7101, account: 'yomli-fennick', author_name: 'Ines Hollowell',
    title: 'Why our sourdough takes two days',
    dek: 'A loaf that is mixed on Monday is sold on Wednesday morning. The wait is what gives it its taste and its crust.',
    teaser: 'Time is the one ingredient we cannot buy.',
    why_it_matters: 'People ask why the bread costs more than the supermarket\'s. The answer is the hours, and they are worth explaining.',
    body_format: 'html',
    body: '<h1>Why our sourdough takes two days</h1><p>Every loaf on our counter was started two days before you bought it. On the first morning we feed the starter, mix the flour from the mill at Ashby Cross with water and salt, and leave the dough alone. On the second day we shape it and let it rest overnight in the cold room. It goes into the oven at five the next morning.</p><h2>What the wait does</h2><p>A slow, cold rest lets the starter work on the flour. The bread gets a deeper, slightly sour taste, a chewy crumb and a crust that stays crisp for a day. It also keeps longer: a sourdough loaf is still good for toast four days later.</p><h2>Why we do not hurry it</h2><p>We could bake the same day with yeast from a packet. The bread would look the same on the shelf, and it would taste of very little. <strong>The two days are the recipe.</strong></p><blockquote><p>We sell what the oven gives us. When it is gone, it is gone.</p></blockquote><p>The counter opens at eight, Tuesday to Sunday. Sourdough and rye loaves can be kept for you if you phone the day before.</p>',
    faq: JSON.stringify([{ question: 'Can I order a loaf for the next day?', answer: 'Yes. Phone the bakery the day before and we will keep one for you until noon.' }, { question: 'Is your sourdough made with yeast?', answer: 'No. It is raised only with our own starter, flour, water and salt.' }]),
    sources: JSON.stringify([]),
    slug: 'why-our-sourdough-takes-two-days', topics: ['Bread', 'Seasons'],
    written_for: '2026-12-07', live_at: '2026-12-07 08:00:00', updated_at: '2026-12-07 07:30:00',
  };
  const sent = await handOver({ url: front.origin, site: SITE, keyId: 'k1', secret: yomliSecret, articles: [article] });
  await settle();
  const receipt = await receiptOf({ url: front.origin, site: SITE, keyId: 'k1', secret: yomliSecret, receipt: sent.body.receipt });
  console.log(`hand-over: ${sent.status}; receipt: ${receipt.body.state}`, JSON.stringify(receipt.body.articles));
  writeJson(path.join(WORK, 'yomli.json'), { handOverStatus: sent.status, receipt: receipt.body });
  const post = readSite(store, store.head()).posts.find((p) => p.slug === article.slug);
  if (!post) throw new Error('the article is not in the site');
  await page.goto(`${show(liveUrl)}${post.path}`);
  await shot(page, '34-article-live.png', { full: true, maxHeight: 3000, step: 'yomli', how: 'An invented article handed in by this script, in the form Yomli is to send (nothing on Yomli\'s side sends articles yet), signed with a key made on this machine; the site\'s inbox wrote it into the site, built it and made it live with nobody running a command.' });
  await page.goto(`${edge.origin}/journal/`);
  await shot(page, '35-journal.png', { full: true, maxHeight: 2200, step: 'yomli', how: 'The journal on the live site, with the new article beside the one the site went live with, and its new topic.' });
  await page.setContent(`<!doctype html><meta charset="utf-8"><title>The receipt Yomli reads back</title>
<style>body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f4f1ec;color:#222}main{max-width:900px;margin:0 auto;padding:28px}h1{font-size:22px;margin:0 0 4px}
p.note{margin:0 0 16px;color:#555}pre{font:13px/1.4 ui-monospace,monospace;white-space:pre-wrap;background:#fff;border:1px solid #ddd;border-radius:8px;padding:14px}</style>
<main><h1>The receipt the expert-article service reads back</h1><p class="note">A page I drew to show the site's real answer, word for word, when the sender asks what became of its hand-over. Here the sender was a script on this machine: nothing on Yomli's side sends articles yet.</p>
<pre>${esc(JSON.stringify(receipt.body, null, 2))}</pre></main>`);
  await shot(page, '36-receipt.png', { full: true, step: 'yomli', how: 'The receipt the site gives back to the sender, as receiptOf read it through the front; drawn by the showcase, copied word for word.' });

  // ---- 3. the owner connects their assistant to site control ------------------------------
  const assistant = await webHost({ '/callback': { type: 'text/html', body: '<!doctype html><title>Back in the assistant</title><p style="font:16px system-ui;padding:2rem">Connected. You can close this tab and go back to the conversation.</p>' } });
  const callback = `${assistant.origin}/callback`;
  const client = await (await fetch(`${server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'your assistant', redirect_uris: [callback] }) })).json();
  const { verifier, challenge } = pkce();
  const auth = new URL(`${server.url}/authorize`);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, state: 'showcase', scope: 'site:read site:write site:publish', code_challenge: challenge, code_challenge_method: 'S256', resource: server.mcpUrl })) auth.searchParams.set(k, v);
  await page.goto(auth.href);
  await page.fill('input[name=email]', CLIENT.email);
  await shot(page, '37-connect-email.png', { step: 'site-control', how: 'Site control\'s sign-in page, reached through the front, as the assistant opens it when the owner adds the site to it.' });
  await page.click('button[type=submit]');
  const mailed = mailer.lastCode(CLIENT.email);
  await page.fill('input[name=code]', mailed);
  // The code was mailed to the owner (here, the server's mailer on this machine); it is blurred in the picture.
  await page.addStyleTag({ content: 'input[name=code]{filter:blur(6px)}' });
  await shot(page, '38-connect-code.png', { step: 'site-control', how: 'The code page; the code came from the mailer on this machine and is blurred in the picture.' });
  await page.click('button[type=submit]');
  await shot(page, '39-connect-allow.png', { step: 'site-control', how: 'The consent page: the owner\'s own site, and what the assistant may do.' });
  await page.click('button[value=allow]');
  await page.waitForURL(`${callback}?**`);
  const returned = new URL(page.url());
  const tokens = await (await fetch(`${server.url}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: returned.searchParams.get('code'), client_id: client.client_id, redirect_uri: callback, code_verifier: verifier, resource: server.mcpUrl }) })).json();
  if (!tokens.access_token) throw new Error(`no token: ${JSON.stringify(tokens)}`);
  const T = tokens.access_token;
  await page.goto('about:blank');

  // ---- 4. "swap that photo": a photo from the owner's phone onto the home page -----------
  said('owner', 'Morning! I\'ve got a photo of this morning\'s sourdough on my phone. Can you put it at the top of the bakery page?');
  await call(T, 'get_site');
  const bakery = await call(T, 'get_page', { path: '/bakery/' });
  if (typeof bakery.data.body !== 'string') throw new Error(`get_page gave no body: ${Object.keys(bakery.data)}`);
  const link = await call(T, 'request_upload', { what: 'The photo of this morning\'s sourdough for the bakery page' });
  said('assistant', 'Yes. Open this link on your phone, choose the photo and press "Send the photo". Tell me when it is sent.');
  // The photo: a picture drawn on this machine stands in for the owner's own photo.
  const photo = path.join(WORK, 'sourdough.jpg');
  const draw = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
  await draw.setContent(`<!doctype html><style>html,body{margin:0;width:1200px;height:800px;overflow:hidden}
body{background:radial-gradient(ellipse at 30% 20%,#efe4d0 0,#d8c3a0 45%,#8a6a45 100%)}
.board{position:absolute;left:120px;top:380px;width:960px;height:340px;border-radius:40px;background:repeating-linear-gradient(90deg,#9b6b3d 0 18px,#a87444 18px 40px,#93633a 40px 64px);box-shadow:0 30px 60px rgba(60,35,10,.45)}
.loaf{position:absolute;left:300px;top:220px;width:600px;height:330px;border-radius:50%;background:radial-gradient(ellipse at 40% 30%,#e8b878 0,#c98a45 35%,#9a5a24 70%,#6b3a14 100%);box-shadow:inset -30px -40px 60px rgba(60,25,5,.55),0 25px 40px rgba(40,20,5,.5)}
.cut{position:absolute;height:26px;border-radius:50%;background:linear-gradient(#f3dcb0,#e2bd82);box-shadow:inset 0 6px 8px rgba(120,70,20,.5)}
.flour{position:absolute;inset:0;background:radial-gradient(circle at 45% 35%,rgba(255,255,255,.55) 0 2px,transparent 3px) 0 0/23px 19px,radial-gradient(circle at 60% 50%,rgba(255,255,255,.35) 0 1.5px,transparent 2.5px) 0 0/17px 29px;border-radius:50%;opacity:.7}
.rye{position:absolute;left:820px;top:300px;width:260px;height:190px;border-radius:30% 30% 25% 25%;background:radial-gradient(ellipse at 40% 30%,#8a5a35,#5a3418 70%,#3d220f);box-shadow:0 20px 30px rgba(30,15,5,.5)}
.wheat{position:absolute;left:150px;top:300px;width:8px;height:260px;background:#c9a15a;transform:rotate(-25deg);border-radius:4px}</style>
<div class="board"></div><div class="wheat"></div><div class="rye"></div><div class="loaf"><div class="flour"></div>
<div class="cut" style="left:120px;top:110px;width:360px;transform:rotate(-8deg)"></div><div class="cut" style="left:140px;top:170px;width:320px;transform:rotate(-8deg)"></div></div>`);
  await draw.screenshot({ path: photo, type: 'jpeg', quality: 88 });
  await draw.close();
  await page.goto(link.data.upload_address);
  await shot(page, '40-upload-page.png', { step: 'site-control', how: 'The one-time upload page that request_upload made, opened in Chromium.' });
  await page.setInputFiles('input[type=file]', photo);
  await page.click('button[type=submit]');
  await shot(page, '41-upload-received.png', { step: 'site-control', how: 'The page after the photo was sent. The photo is a picture drawn on this machine, standing in for the owner\'s own.' });
  said('owner', 'Sent.');
  const swapped = await call(T, 'swap_image', { from_upload: link.data.upload_id, description: 'This morning\'s sourdough and rye loaves on the bakery\'s wooden board' });
  const image = swapped.data.image;
  await call(T, 'edit_page', { path: '/bakery/', body: `![This morning\'s sourdough and rye loaves on the bakery\'s wooden board](${image})\n\n${bakery.data.body}` });
  const prev1 = await call(T, 'preview');
  said('assistant', `The photo is at the top of the bakery page in a draft that visitors cannot see yet. Here is the preview: ${prev1.data.preview_address} Shall I put it live?`);
  await page.goto(`${show(prev1.data.preview_address)}/bakery/`);
  await page.evaluate(() => window.scrollTo(0, 420));
  await shot(page, '42-preview-photo.png', { step: 'site-control', how: 'The preview the assistant gets back, from the stand-in: the draft with the new photo, not yet live.' });
  said('owner', 'Lovely. Yes, put it live.');
  await call(T, 'publish', { version: prev1.data.version });
  said('assistant', 'Done: the photo is on the live bakery page.');
  await page.goto(`${show(liveUrl)}/bakery/`);
  await shot(page, '43-live-photo.png', { full: true, maxHeight: 2200, step: 'site-control', how: 'The live bakery page after publish, from the stand-in.' });

  // ---- 5. "write up this blog idea and post it today" --------------------------------------
  said('owner', 'One more. Write up this blog idea and post it today: the blood oranges are in from Sicily, so the Friday tasting menu has a blood orange tart until they run out, about three weeks.');
  // The post says only what the owner said, and what the site already says about booking.
  const draftPost = {
    title: 'Blood oranges are in',
    description: 'The blood oranges are in from Sicily, and the Friday tasting menu has a blood orange tart until they run out, in about three weeks.',
    body: 'The blood oranges are in from Sicily.\n\nThe Friday tasting menu now has a blood orange tart. It stays on the menu until the oranges run out, in about three weeks.\n\n## Booking\n\nThe tasting menu is served on Fridays. Book a table online, or phone us on 01632 960 418.',
    topics: ['Seasons'],
  };
  const savedPost = await call(T, 'save_post', draftPost);
  console.log('save_post:', JSON.stringify(savedPost.data).slice(0, 400));
  const prev2 = await call(T, 'preview');
  said('assistant', `I wrote it up as "Blood oranges are in" and it is in the draft. Preview: ${prev2.data.preview_address} Shall I post it now?`);
  said('owner', 'Perfect, post it.');
  await call(T, 'publish', { version: prev2.data.version });
  const newPost = readSite(store, store.head()).posts.find((p) => p.slug === savedPost.data.slug || p.title === draftPost.title) || { path: savedPost.data.path };
  said('assistant', 'Posted. It is live on the journal now.');
  await page.goto(`${show(liveUrl)}${newPost.path}`);
  await shot(page, '44-post-live.png', { full: true, maxHeight: 2400, step: 'site-control', how: 'The post the assistant wrote and published, on the live site from the stand-in.' });
  said('owner', 'What has changed on the site this week?');
  await call(T, 'get_history');
  said('assistant', 'Four changes: the site went live, the article on sourdough arrived from the expert-article service, your photo went on the bakery page, and today\'s post on blood oranges.');

  writeJson(path.join(WORK, 'site-control-transcript.json'), transcript);
  writeJson(path.join(WORK, 'site-control.json'), { liveUrl, versions: store.head(), live: store.live() });
  console.log(`done: version ${store.live().version} live; ${transcript.length} transcript entries`);
  if (problems.length) console.log('page errors:', problems);
  await assistant.close();
} finally {
  await browser.close();
  await server.close(); await front.close(); await edge.close(); await fake.close(); env.DB.close();
}
