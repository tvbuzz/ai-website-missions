// Lead capture from end to end, on this machine, in Cloudflare's own local runtime
// (workerd, through the miniflare package): a built sample site with its files and its
// script, the lead store with a real local D1 database, and a stand-in for the mailer.
// Nothing is deployed, no account is used, and no mail is sent. Every person is made up.
//
//   site "larkfield"   the sample site: its built files, and its built script (the one
//                      file worker/lead-handler.js), bound to the store by a service binding
//   site "tidewater"   the second sample site's built script, with its own token
//   "lead-store"       lead-store/src/worker.js with D1, and MAIL_STANDIN bound to a
//                      function in this test that keeps each mail in a list
//
// The runtime is not a dependency. Where it is missing these tests fail, by name: a run
// that left them out would call tried what nothing tried. For a run:
//   npm install --no-save miniflare@4
// To leave them out on purpose: SKIP_RUNTIME_TESTS=1. The run then lists them as skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { root, sample, minimal, built, copyOf, browserTests } from './helpers.js';
import { TRAP_FIELD, VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import { d1Standin } from '../lead-store/test/d1-standin.js';

let Miniflare = null;
try { ({ Miniflare } = await import('miniflare')); } catch { /* told below */ }
const leftOut = process.env.SKIP_RUNTIME_TESTS === '1';
const skip = leftOut ? 'left out on purpose (SKIP_RUNTIME_TESTS=1)' : false;
const need = () => assert.ok(Miniflare, 'Cloudflare\'s local runtime is not installed, so lead capture is untried from end to end. Install it for a run (npm install --no-save miniflare@4), or set SKIP_RUNTIME_TESTS=1 to leave these tests out on purpose.');

const DATE = '2026-07-01';
// Not secrets: made up for one run, and gone with it.
const ADMIN = `trial-admin-${randomUUID()}`;
const A = 'https://larkfield.example';
const B = 'https://tidewater.example';
const schema = fs.readdirSync(path.join(root, 'lead-store', 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(root, 'lead-store', 'migrations', f), 'utf8')).join('\n');
const statements = (sql) => sql.replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
const until = async (check, what, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('lead capture, end to end in Cloudflare\'s local runtime', { skip, timeout: 240000 }, async (t) => {
  need();
  // The first site's settings say that it serves only places with no consent rule, so it keeps
  // campaign tags unasked, and its lead carries them from the form to the notice. The second
  // says nothing, like any site as it comes, and keeps none.
  const a = await built(copyOf(sample, (edit) => edit('site.json', (site) => { site.serves = { only_places_without_consent_rule: true }; })));
  const b = await built(minimal);
  const mails = [];
  let mailDown = false;
  let mailRefuses = false;
  // How a site's files are set up: as the go-live module does it, with the form's address
  // listed as the one path the script takes first (run_worker_first: ["/api/lead"]).
  const files = (dir, listed) => ({
    directory: dir,
    binding: 'ASSETS',
    routerConfig: { has_user_worker: true, ...(listed ? { static_routing: { user_worker: ['/api/lead'] } } : {}) },
    assetConfig: { html_handling: 'force-trailing-slash', not_found_handling: '404-page' },
  });
  const script = (b_) => fs.readFileSync(path.join(b_.out, 'worker', 'lead-handler.js'), 'utf8');
  // The plain settings that a build wrote down for its site's script, as a host would be given them.
  const sketchVars = (b_) => JSON.parse(fs.readFileSync(path.join(b_.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars;
  assert.equal(sketchVars(a).CAMPAIGN_FROM_ADDRESS, 'on', 'the first site\'s build asks its script to read tags from the posting page\'s address');
  assert.ok(!('CAMPAIGN_FROM_ADDRESS' in sketchVars(b)), 'the second site\'s does not');
  const options = (tokens) => ({
    workers: [
      // First, so that an address with no route of its own reaches it through Cloudflare's own file router.
      // This site asked for the cookie that recognises a returning visitor; the second did not, like any site as it comes.
      { name: 'site-larkfield', modules: true, compatibilityDate: DATE, script: script(a), assets: files(a.pub, true), serviceBindings: { LEAD_STORE: 'lead-store' }, bindings: { LEAD_STORE_TOKEN: tokens.a, LEAD_PATH: '/api/lead', THANKS_PATH: '/thanks/', VISITOR_COOKIE: 'on', CAMPAIGN_FROM_ADDRESS: sketchVars(a).CAMPAIGN_FROM_ADDRESS } },
      // The local runtime serves one site's files per instance, so the second site runs as its script alone.
      { name: 'site-tidewater', routes: ['tidewater.example/*'], modules: true, compatibilityDate: DATE, script: script(b), serviceBindings: { LEAD_STORE: 'lead-store' }, bindings: { LEAD_STORE_TOKEN: tokens.b } },
      {
        name: 'lead-store',
        modules: true,
        modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
        modulesRoot: path.join(root, 'lead-store'),
        scriptPath: path.join(root, 'lead-store', 'src', 'worker.js'),
        compatibilityDate: DATE,
        d1Databases: { DB: 'lead-store-trial' },
        bindings: { ADMIN_TOKEN_SHA256: createHash('sha256').update(ADMIN).digest('hex'), MAIL_FROM: 'notices@mail.agency.example' },
        serviceBindings: {
          MAIL_STANDIN: async (request) => {
            if (mailDown) return new Response('down', { status: 503 });
            if (mailRefuses) return new Response('refused', { status: 400 });
            mails.push(await request.json());
            return Response.json({ id: `kept-${mails.length}` });
          },
        },
      },
    ],
  });

  const mf = new Miniflare(options({ a: 'not-yet-a-token-aaaaaaaaaaaa', b: 'not-yet-a-token-bbbbbbbbbbbb' }));
  t.after(() => mf.dispose());
  const d1 = () => mf.getD1Database('DB', 'lead-store');
  const rows = async (sql, ...values) => (await (await d1()).prepare(sql).bind(...values).all()).results;
  const store = async (token, method, address, body) => {
    const res = await (await mf.getWorker('lead-store')).fetch(`https://lead-store${address}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const textBody = await res.text();
    let data = null;
    try { data = JSON.parse(textBody); } catch { /* an export */ }
    return { status: res.status, text: textBody, data, headers: res.headers };
  };
  const admin = (method, address, body) => store(ADMIN, method, `/v1/admin${address}`, body);

  // The tables, then two sites and their tokens, made through the store's own admin interface.
  for (const one of statements(schema)) await (await d1()).prepare(one).run();
  const madeA = await admin('PUT', '/sites/larkfield', {
    name: a.site.name,
    origin: A,
    notify_to: ['office@larkfield.example'],
    offers: { 'audit-checklist': { title: 'The pre-survey checklist', download_url: `${A}/downloads/pre-survey-checklist.pdf` }, 'survey-call': { title: 'A survey call' } },
  });
  assert.equal(madeA.status, 201, madeA.text);
  assert.equal((await admin('PUT', '/sites/tidewater', { name: b.site.name, origin: B, notify_to: ['hello@tidewater.example'] })).status, 201);
  const token = async (site, scope) => (await admin('POST', `/sites/${site}/tokens`, { scope })).data.token;
  const tokens = { a: await token('larkfield', 'write'), b: await token('tidewater', 'write') };
  const manage = { a: await token('larkfield', 'manage'), b: await token('tidewater', 'manage') };
  // The sites' scripts get their tokens the way a host gives a secret: as a binding, at start.
  await mf.setOptions(options(tokens));
  const base = String(await mf.ready).replace(/\/$/, '');

  const get = (origin, address, headers = {}) => mf.dispatchFetch(origin + address, { headers, redirect: 'manual' });
  const postJson = (origin, body, headers = {}) => mf.dispatchFetch(`${origin}/api/lead`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body) });
  const postForm = (origin, body, headers = {}) => mf.dispatchFetch(`${origin}/api/lead`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });
  const from = (ip) => ({ 'cf-connecting-ip': ip });
  const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };

  let firstLead = null;
  let firstCookie = '';

  await t.test('an enquiry sent from the built sample site\'s own form, with scripts off, is kept under that site', async () => {
    // The form as the built page serves it: its address and its hidden fields are read from the page.
    const page = await get(A, '/contact/');
    assert.equal(page.status, 200);
    const html = await page.text();
    const form = /<form[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/.exec(html)[0];
    assert.equal(/action="([^"]+)"/.exec(form)[1], '/api/lead');
    const hidden = Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
    assert.equal(hidden.page, '/contact/');
    // This site does not wait for a visitor's yes, and its form says so to the function.
    assert.equal(hidden.consent, 'unasked');
    assert.ok(new RegExp(`name="${TRAP_FIELD}"`).test(form));

    // Exactly what a browser sends for this form with scripts off: its fields, and the address
    // of the page it stood on, which still carries the campaign tags the visitor arrived with.
    const res = await postForm(A, { ...mira, ...hidden, [TRAP_FIELD]: '' }, { ...from('203.0.113.10'), referer: `${A}/contact/?utm_source=spring-letter&utm_campaign=retrofit` });
    assert.equal(res.status, 303, await res.text());
    assert.equal(res.headers.get('location'), hidden.thanks);
    assert.equal((await get(A, hidden.thanks)).status, 200, 'and the thank-you page is there');
    firstCookie = (res.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(firstCookie.startsWith(`${VISITOR_COOKIE}=`), 'the cookie comes with the form that was kept');

    const kept = await rows('SELECT * FROM leads');
    assert.equal(kept.length, 1);
    [firstLead] = kept;
    assert.equal(firstLead.site_id, 'larkfield');
    assert.equal(firstLead.name, 'Mira Okafor');
    assert.equal(firstLead.email, 'mira.okafor@visitor.example');
    assert.equal(firstLead.page, '/contact/', 'with the page it came from');
    assert.deepEqual(JSON.parse(firstLead.campaign), { utm_source: 'spring-letter', utm_campaign: 'retrofit' }, 'and the campaign tags');
    assert.equal(firstLead.host, 'larkfield.example');
    assert.ok(Math.abs(firstLead.received_at - Date.now() / 1000) < 60);
    assert.equal(firstLead.expires_at - firstLead.received_at, 365 * 86400);
  });

  await t.test('the notice reaches the stand-in mailer, addressed to the client, with the visitor as the reply address', async () => {
    const notice = await until(() => mails.find((m) => m.to === 'office@larkfield.example'), 'the notice');
    assert.equal(notice.from, 'notices@mail.agency.example');
    assert.equal(notice.replyTo, 'mira.okafor@visitor.example');
    assert.equal(notice.subject, `New enquiry from your website: ${a.site.name}`);
    for (const part of ['Mira Okafor', 'Could you look at our office building in March?', `${A}/contact/`, 'utm_source=spring-letter', firstLead.id]) assert.ok(notice.text.includes(part), part);
    assert.ok(notice.text.split('\n').includes('> Campaign:  utm_source=spring-letter, utm_campaign=retrofit'), 'the tags are marked as the visitor\'s, like the message');
    await until(async () => (await rows("SELECT status FROM deliveries WHERE kind = 'notice'"))[0]?.status === 'sent', 'the notice to be marked as sent');
    assert.equal(mails.length, 1, 'one lead, one mail: the contact form offers no download');
  });

  await t.test('the page\'s script sends JSON: an offer with a download also brings the visitor their download', async () => {
    // With it comes an offer key the site does not have, as anyone can post one.
    const res = await postJson(A, { name: 'Tomas Lindqvist', email: 'tomas@visitor.example', message: '', offers: ['audit-checklist', 'made-up-offer'], page: '/audit-checklist/', thanks: '/thanks/', [TRAP_FIELD]: '', elapsed_ms: 5200, campaign: { utm_source: 'partner' } }, from('203.0.113.11'));
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { ok: true, thanks: '/thanks/' });
    const download = await until(() => mails.find((m) => m.to === 'tomas@visitor.example'), 'the download mail');
    assert.ok(download.text.includes(`${A}/downloads/pre-survey-checklist.pdf`));
    await until(() => mails.filter((m) => m.to === 'office@larkfield.example').length === 2, 'the second notice');
    const second = mails.filter((m) => m.to === 'office@larkfield.example')[1].text.split('\n');
    assert.ok(second.includes('Asked for: The pre-survey checklist'), 'the site\'s own offer, by its own title');
    assert.ok(second.includes('> Named as an offer, and not one of this site\'s: made-up-offer'), 'the other is shown as the sender\'s');
    const [row] = await rows('SELECT offers, offers_unlisted FROM leads WHERE email = ?1', 'tomas@visitor.example');
    assert.deepEqual([JSON.parse(row.offers), JSON.parse(row.offers_unlisted)], [['audit-checklist'], ['made-up-offer']]);
    assert.equal(mails.filter((m) => m.to === 'tomas@visitor.example').length, 1, 'and it brings no mail of its own');
  });

  await t.test('a second site cannot read it: not with its manage token, not with its write token, not by naming the site', async () => {
    const mine = await store(manage.a, 'GET', '/v1/leads');
    assert.equal(mine.data.leads.length, 2);
    const theirs = await store(manage.b, 'GET', '/v1/leads');
    assert.deepEqual(theirs.data, { ok: true, leads: [], next: null });
    assert.equal((await store(manage.b, 'GET', `/v1/leads/${firstLead.id}`)).status, 404);
    assert.equal((await store(manage.b, 'DELETE', `/v1/leads/${firstLead.id}`)).status, 404);
    assert.ok(!(await store(manage.b, 'GET', '/v1/leads/export')).text.includes('visitor.example'));
    assert.ok(!(await store(manage.b, 'GET', '/v1/leads/export?format=json&site=larkfield')).text.includes('visitor.example'));
    assert.deepEqual((await store(manage.b, 'POST', '/v1/leads/erase', { email: 'mira.okafor@visitor.example' })).data, { ok: true, deleted: 0 });
    for (const t2 of [tokens.b, tokens.a]) assert.equal((await store(t2, 'GET', '/v1/leads')).status, 403, 'a write token reads nothing, not even its own site');
    assert.equal((await store(manage.b, 'GET', '/v1/admin/sites/larkfield/leads')).status, 403);
    assert.equal((await store('', 'GET', '/v1/leads')).status, 401);
    assert.equal((await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'larkfield'))[0].n, 2, 'and nothing was deleted');

    // A lead that comes in through the second site's own script lands under that site alone.
    // The page it was sent from carries campaign tags in its address. This site says nothing of
    // whom it serves, so its script leaves that address unread and the lead carries none.
    const res = await postJson(B, { name: 'Ilse van Dam', email: 'ilse@visitor.example', message: 'Do you take on sole traders?', page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, { ...from('203.0.113.12'), referer: `${B}/contact/?utm_source=spring-letter&utm_campaign=retrofit` });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await rows('SELECT campaign FROM leads WHERE site_id = ?1', 'tidewater'))[0].campaign, '{}', 'a site as it comes takes no campaign tag from the posting page\'s address');
    assert.equal(res.headers.get('set-cookie'), null, 'this site never asked for the cookie, so its form sets none');
    assert.equal((await rows('SELECT visitor FROM leads WHERE site_id = ?1', 'tidewater'))[0].visitor, '', 'and its lead carries no visitor number');
    assert.deepEqual((await store(manage.b, 'GET', '/v1/leads')).data.leads.map((l) => l.name), ['Ilse van Dam']);
    assert.ok(!(await store(manage.a, 'GET', '/v1/leads/export')).text.includes('Ilse'));
    await until(() => mails.find((m) => m.to === 'hello@tidewater.example'), 'the second site\'s own notice');
    assert.ok(mails.filter((m) => m.to === 'office@larkfield.example').every((m) => !m.text.includes('Ilse')));
  });

  await t.test('a flood from one sender is refused: five are kept, the rest are told to wait, and no mail goes out for them', async () => {
    const before = (await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'larkfield'))[0].n;
    const statuses = [];
    let waitHeader = '';
    for (let i = 0; i < 12; i += 1) {
      const res = await postJson(A, { name: 'Flood Sender', email: `flood${i}@visitor.example`, message: `Message number ${i}`, page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, from('203.0.113.99'));
      statuses.push(res.status);
      if (res.status === 429) { waitHeader = res.headers.get('retry-after'); assert.equal((await res.json()).error, 'rate_limited'); assert.equal(res.headers.get('set-cookie'), null); }
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
    assert.ok(Number(waitHeader) > 0 && Number(waitHeader) <= 600, `told when to come back (${waitHeader} s)`);
    assert.equal((await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'larkfield'))[0].n, before + 5);
    // With scripts off the refusal is a small page, not a blank one.
    const plain = await postForm(A, { name: 'Flood Sender', email: 'flood-plain@visitor.example', page: '/contact/', [TRAP_FIELD]: '' }, from('203.0.113.99'));
    assert.equal(plain.status, 429);
    assert.match(await plain.text(), /several times/);
    // Another visitor is not held up, and the store never saw a network address.
    assert.equal((await postJson(A, { name: 'Next Visitor', email: 'next@visitor.example', message: 'Just me', page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, from('203.0.113.100'))).status, 200);
    const everything = JSON.stringify([await rows('SELECT * FROM sends'), await rows('SELECT * FROM leads')]);
    assert.ok(!everything.includes('203.0.113'), 'no address in the database, only a keyed fingerprint');
    await until(() => mails.filter((m) => m.text.includes('Flood Sender')).length === 5, 'five notices for the five that were kept');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(mails.filter((m) => m.text.includes('Flood Sender')).length, 5);
  });

  await t.test('an address that matches no file still gets the site\'s own not-found page', async () => {
    for (const address of ['/no-such-page/', '/no-such-page', '/insights/not-an-article/', '/api/', '/api/leads', '/worker/lead-handler.js', '/wrangler.example.jsonc', '/build.json']) {
      const res = await get(A, address, { accept: 'text/html' });
      const body = await res.text();
      assert.equal(res.status, 404, address);
      assert.match(body, new RegExp(`<title>Page not found \\| ${a.site.name}`), address);
      assert.ok(res.headers.get('content-security-policy'), `${address}: served by the files, with the site's own headers`);
    }
    // Real pages are untouched by the script being there.
    const home = await get(A, '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), new RegExp(a.site.name));
    assert.equal((await get(A, '/contact')).status, 307, 'the trailing-slash rule is the files\' own');
  });

  await t.test('with no path listed for the script, a miss reaches the script and it hands the request back to the files', async () => {
    // The other way a host can be set up: files first, the script for whatever matches no file.
    // Then the script itself must give the not-found page back, and it does. Tried with the second site's files.
    const seen = [];
    const wrapped = `${script(b).replace('export default {', 'const site = {')}\nexport default { async fetch(request, env) { const res = await site.fetch(request, env); const out = new Response(res.body, res); out.headers.set('x-through-script', '1'); return out; } };`;
    const alone = new Miniflare({ modules: true, compatibilityDate: DATE, script: wrapped, assets: files(b.pub, false), bindings: { LEAD_PATH: '/api/lead' } });
    try {
      for (const address of ['/no-such-page/', '/deep/er/still/', '/api/leads']) {
        const res = await alone.dispatchFetch(B + address, { redirect: 'manual' });
        seen.push([address, res.status, res.headers.get('x-through-script')]);
        assert.match(await res.text(), new RegExp(`<title>Page not found \\| ${b.site.name}`), address);
      }
      assert.deepEqual(seen, [['/no-such-page/', 404, '1'], ['/deep/er/still/', 404, '1'], ['/api/leads', 404, '1']]);
      const home = await alone.dispatchFetch(`${B}/`);
      assert.equal(home.status, 200);
      assert.equal(home.headers.get('x-through-script'), null, 'a page that exists never wakes the script');
      // No store is bound here: a visitor's form is not dropped quietly, they are told.
      const res = await alone.dispatchFetch(`${B}/api/lead`, { method: 'POST', headers: { origin: B, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ilse van Dam', email: 'ilse@visitor.example', [TRAP_FIELD]: '' }) });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error, 'not_configured');
    } finally {
      await alone.dispose();
    }
  });

  await t.test('a returning visitor is recognised by the cookie, and the client is told on their second enquiry', async () => {
    const known = await get(A, '/api/lead', { cookie: firstCookie });
    assert.deepEqual(await known.json(), { ok: true, known: true });
    assert.deepEqual(await (await get(A, '/api/lead')).json(), { ok: true, known: false });
    assert.deepEqual(await (await get(A, '/api/lead', { cookie: `${firstCookie.slice(0, -3)}AAA` })).json(), { ok: true, known: false });
    // The page's script tells the function of the visitor's choice with every form: on this site, that nobody was asked.
    const res = await postJson(A, { ...mira, message: 'One more thing: we also have a warehouse.', page: '/energy-audit/', [TRAP_FIELD]: '', elapsed_ms: 9000, consent: 'unasked' }, { ...from('203.0.113.10'), cookie: firstCookie });
    assert.equal(res.status, 200);
    const notice = await until(() => mails.find((m) => m.text.includes('we also have a warehouse')), 'the second notice');
    assert.match(notice.text, /Returning: this browser has sent a form on the site before/);
    // The site that never asked does not know a browser by a cookie of that name, and takes it away.
    const elsewhere = await get(B, '/api/lead', { cookie: firstCookie });
    assert.match(elsewhere.headers.get('set-cookie'), new RegExp(`^${VISITOR_COOKIE}=; Path=/; Max-Age=0`));
    assert.deepEqual(await elsewhere.json(), { ok: true, known: false });
    assert.equal((await get(B, '/api/lead')).headers.get('set-cookie'), null);
    // Forgetting: the cookie is cleared on request.
    const forget = await mf.dispatchFetch(`${A}/api/lead`, { method: 'DELETE', headers: { origin: A, cookie: firstCookie } });
    assert.match(forget.headers.get('set-cookie'), new RegExp(`^${VISITOR_COOKIE}=; Path=/; Max-Age=0`));
  });

  await t.test('what the form refuses never reaches the store: the trap, a stranger\'s site, a bad address', async () => {
    const before = (await rows('SELECT count(*) AS n FROM leads'))[0].n;
    const trap = await postJson(A, { ...mira, message: 'spam', [TRAP_FIELD]: 'https://spam.example', elapsed_ms: 4000 }, from('203.0.113.20'));
    assert.equal(trap.status, 200, 'answered as if it worked');
    assert.equal((await postJson(A, { ...mira, [TRAP_FIELD]: '' }, { ...from('203.0.113.20'), origin: 'https://elsewhere.example' })).status, 403);
    assert.equal((await postJson(A, { ...mira, email: 'not-an-address', [TRAP_FIELD]: '' }, from('203.0.113.20'))).status, 422);
    assert.equal((await postJson(A, { ...mira, [TRAP_FIELD]: '', elapsed_ms: 200 }, from('203.0.113.20'))).status, 422);
    assert.equal((await rows('SELECT count(*) AS n FROM leads'))[0].n, before);
  });

  await t.test('the secret that ties a site to the store is in no page, no file and no table', async () => {
    const pages = ['/', '/contact/', '/thanks/', '/audit-checklist/', '/assets/site.js', '/robots.txt', '/sitemap.xml', '/llms.txt'];
    for (const address of pages) {
      const res = await get(A, address);
      const body = await res.text();
      for (const secret of [tokens.a, tokens.b, manage.a, manage.b, ADMIN]) assert.ok(!body.includes(secret), address);
      assert.ok(!/LEAD_STORE|ls_[wm]_[A-Za-z0-9_-]{20,}/.test(body), `${address} names the store or holds something shaped like a token`);
    }
    for (const dir of [a.out, b.out, path.join(root, 'lead-store'), path.join(root, 'core')]) {
      for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (!f.isFile() || f.parentPath.includes('node_modules')) continue;
        const body = fs.readFileSync(path.join(f.parentPath, f.name), 'utf8');
        assert.ok(!/ls_[wm]_[A-Za-z0-9_-]{43}/.test(body), `${path.join(f.parentPath, f.name)} holds a token`);
      }
    }
    const tables = JSON.stringify([await rows('SELECT * FROM tokens'), await rows('SELECT * FROM sites'), await rows('SELECT * FROM leads'), await rows('SELECT * FROM deliveries')]);
    for (const secret of [tokens.a, tokens.b, manage.a, manage.b, ADMIN]) assert.ok(!tables.includes(secret));
    // The form's answers do not echo it either, also when the store is the one refusing.
    const refused = await postJson(A, { ...mira, message: 'x'.repeat(100), [TRAP_FIELD]: '' }, from('203.0.113.99'));
    assert.ok(!(await refused.text()).includes(tokens.a));
  });

  await t.test('a mail provider that is down: the form still succeeds, and the timer sends the notice later', async () => {
    mailDown = true;
    const res = await postJson(A, { name: 'Noor Haddad', email: 'noor@visitor.example', message: 'Sent while the mailer was down', page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, from('203.0.113.30'));
    assert.equal(res.status, 200);
    const waiting = await until(async () => (await rows("SELECT * FROM deliveries WHERE status = 'waiting'"))[0], 'the notice to be set aside');
    assert.equal(waiting.attempts, 1);
    assert.ok(waiting.next_try_at > Date.now() / 1000, 'to be tried again in a minute');
    assert.ok(!mails.some((m) => m.text.includes('Noor Haddad')));
    mailDown = false;
    // The timer fires; it is not yet time, so nothing goes. Then the minute is over (moved by hand here).
    await (await mf.getWorker('lead-store')).scheduled({ cron: '*/5 * * * *' });
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!mails.some((m) => m.text.includes('Noor Haddad')));
    await (await d1()).prepare("UPDATE deliveries SET next_try_at = 0 WHERE status = 'waiting'").run();
    await (await mf.getWorker('lead-store')).scheduled({ cron: '*/5 * * * *' });
    await until(() => mails.some((m) => m.text.includes('Noor Haddad')), 'the late notice');
    await until(async () => (await rows("SELECT count(*) AS n FROM deliveries WHERE status <> 'sent'"))[0].n === 0, 'every delivery to be sent');
  });

  await t.test('a notice the provider refuses for good: the lead is on the list of those nobody was told of, until it is marked as seen', async () => {
    assert.equal((await store(manage.a, 'GET', '/v1/leads/unannounced')).data.count, 0, 'every notice so far went out');
    mailRefuses = true;
    const res = await postJson(A, { name: 'Odile Brandt', email: 'odile@visitor.example', message: 'Sent while the provider refused the client\'s address', page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, from('203.0.113.40'));
    assert.equal(res.status, 200, 'the visitor\'s form still succeeds');
    const failed = await until(async () => (await rows("SELECT * FROM deliveries WHERE status = 'failed'"))[0], 'the notice to be given up');
    mailRefuses = false;
    assert.equal(failed.attempts, 1);
    assert.ok(!mails.some((m) => m.text.includes('Odile Brandt')));
    const list = (await store(manage.a, 'GET', '/v1/leads/unannounced')).data;
    assert.deepEqual([list.count, list.leads.map((l) => [l.name, l.why, l.announced_at])], [1, [['Odile Brandt', 'failed', null]]]);
    assert.equal((await store(manage.a, 'GET', '/v1/site')).data.site.unannounced, 1);
    assert.equal((await store(manage.b, 'GET', '/v1/leads/unannounced')).data.count, 0, 'the other site sees none of it');
    const overview = (await admin('GET', '/unannounced')).data;
    assert.deepEqual([overview.total, overview.sites.map((x) => [x.id, x.count])], [1, [['larkfield', 1]]]);
    assert.equal((await admin('GET', '/health')).data.unannounced, 1);
    // The timer's run counts it too, on the runtime's own D1.
    assert.equal((await admin('POST', '/maintain')).data.unannounced, 1);
    // The other site cannot mark it; its own site can, and then the list is empty.
    assert.deepEqual((await store(manage.b, 'POST', '/v1/leads/seen', { ids: [list.leads[0].id] })).data, { ok: true, marked: 0, notices_withdrawn: 0 });
    assert.deepEqual((await store(manage.a, 'POST', '/v1/leads/seen', { ids: [list.leads[0].id] })).data, { ok: true, marked: 1, notices_withdrawn: 1 });
    assert.equal((await store(manage.a, 'GET', '/v1/leads/unannounced')).data.count, 0);
    assert.equal((await admin('GET', '/unannounced')).data.total, 0);
    // Every lead whose notice went out says when.
    const told = await rows("SELECT count(*) AS n FROM leads AS l WHERE l.announced_at IS NULL AND EXISTS (SELECT 1 FROM deliveries AS d WHERE d.site_id = l.site_id AND d.lead_id = l.id AND d.kind = 'notice' AND d.status = 'sent')");
    assert.equal(told[0].n, 0);
  });

  await t.test('the client\'s address changes while a notice waits: the notice goes to the new address and none to the old', async () => {
    mailDown = true;
    const res = await postJson(A, { name: 'Pia Lindqvist', email: 'pia@visitor.example', message: 'Sent just before the office changed its address', page: '/contact/', [TRAP_FIELD]: '', elapsed_ms: 4000 }, from('203.0.113.50'));
    assert.equal(res.status, 200);
    await until(async () => (await rows("SELECT * FROM deliveries WHERE status = 'waiting' AND target = 'office@larkfield.example'"))[0], 'the notice to be set aside');
    mailDown = false;
    const changed = await admin('PUT', '/sites/larkfield', { notify_to: ['frontdesk@larkfield.example'] });
    assert.equal(changed.status, 200, changed.text);
    // In one step with the change, on the runtime's own D1: the waiting notice is in line for the
    // new address, and the one that was given up earlier, for a lead since marked as seen, is gone.
    const open = await rows("SELECT target, status FROM deliveries WHERE site_id = 'larkfield' AND kind = 'notice' AND status <> 'sent'");
    assert.deepEqual(open, [{ target: 'frontdesk@larkfield.example', status: 'waiting' }]);
    await (await mf.getWorker('lead-store')).scheduled({ cron: '*/5 * * * *' });
    const late = await until(() => mails.find((m) => m.text.includes('Pia Lindqvist')), 'the notice at the new address');
    assert.equal(late.to, 'frontdesk@larkfield.example');
    assert.ok(!mails.some((m) => m.to === 'office@larkfield.example' && m.text.includes('Pia Lindqvist')));
    // Nothing that was already sent to the old address is sent again to the new one.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(mails.filter((m) => m.to === 'frontdesk@larkfield.example').length, 1);
    await until(async () => (await rows("SELECT count(*) AS n FROM deliveries WHERE site_id = 'larkfield' AND status NOT IN ('sent', 'skipped')"))[0].n === 0, 'every delivery of the site to be settled');
  });

  await t.test('the client exports and deletes through the runtime, and old leads expire on the timer', async () => {
    const csv = await store(manage.a, 'GET', '/v1/leads/export');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /^text\/csv/);
    const lines = csv.text.trim().split('\r\n');
    const count = (await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'larkfield'))[0].n;
    assert.equal(lines.length, count + 1);
    assert.ok(csv.text.includes('mira.okafor@visitor.example') && !csv.text.includes('ilse@visitor.example'));
    assert.deepEqual((await store(manage.a, 'POST', '/v1/leads/erase', { email: 'mira.okafor@visitor.example' })).data, { ok: true, deleted: 2 });
    assert.ok(!(await store(manage.a, 'GET', '/v1/leads/export?format=json')).text.includes('mira.okafor'));
    // Everything of the first site is made a year and a day old; the timer deletes it and nothing else.
    await (await d1()).prepare('UPDATE leads SET expires_at = ?1 WHERE site_id = ?2').bind(Math.floor(Date.now() / 1000) - 86400, 'larkfield').run();
    await (await mf.getWorker('lead-store')).scheduled({ cron: '17 3 * * *' });
    await until(async () => (await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'larkfield'))[0].n === 0, 'the old leads to be deleted');
    assert.equal((await rows('SELECT count(*) AS n FROM deliveries WHERE site_id = ?1', 'larkfield'))[0].n, 0);
    assert.equal((await rows('SELECT count(*) AS n FROM leads WHERE site_id = ?1', 'tidewater'))[0].n, 1);
  });

  await t.test('the stand-in database of the other tests agrees with the runtime\'s D1 where the store leans on it', async () => {
    const real = await d1();
    const standin = d1Standin();
    const trial = async (db) => {
      const out = [];
      await db.prepare('CREATE TABLE IF NOT EXISTS trial (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, n INTEGER)').run();
      await db.prepare('DELETE FROM trial').run();
      out.push((await db.prepare('INSERT INTO trial (name, n) VALUES (?1, ?2)').bind('a', true).run()).meta.changes);
      out.push((await db.prepare('INSERT INTO trial (name, n) SELECT ?1, ?2 WHERE (SELECT count(*) FROM trial WHERE n = ?2) < ?3').bind('b', 1, 1).run()).meta.changes);
      out.push((await db.prepare('INSERT INTO trial (name, n) SELECT ?1, ?2 WHERE (SELECT count(*) FROM trial WHERE n = ?2) < ?3').bind('c', 1, 5).run()).meta.changes);
      out.push((await db.prepare('UPDATE trial SET n = n + 1 WHERE name = ?1 AND n = ?2').bind('a', 7).run()).meta.changes);
      out.push((await db.prepare('SELECT name FROM trial ORDER BY name').all()).results);
      out.push(await db.prepare('SELECT n FROM trial WHERE name = ?1').bind('a').first('n'));
      out.push(await db.prepare('SELECT n FROM trial WHERE name = ?1').bind('zzz').first());
      out.push(await db.prepare('SELECT name, n FROM trial ORDER BY name').raw());
      const batch = await db.batch([db.prepare('INSERT INTO trial (name) VALUES (?1)').bind('d'), db.prepare('DELETE FROM trial WHERE name = ?1').bind('nobody')]);
      out.push(batch.map((r) => r.meta.changes));
      // One transaction: the second statement fails, so the first is undone.
      out.push(await db.batch([db.prepare('INSERT INTO trial (name) VALUES (?1)').bind('e'), db.prepare('INSERT INTO trial (name) VALUES (?1)').bind('a')]).then(() => 'kept', () => 'refused'));
      out.push((await db.prepare('SELECT count(*) AS n FROM trial WHERE name = ?1').bind('e').first('n')));
      out.push(await db.prepare('BEGIN').run().then(() => 'ran', () => 'refused'));
      out.push((() => { try { db.prepare('SELECT ?1').bind(undefined); return 'bound'; } catch (e) { return /D1_TYPE_ERROR/.test(e.message) ? 'D1_TYPE_ERROR' : e.message; } })());
      // Too few or too many values for a statement are refused, not filled with nothing.
      const said = (e) => (/Wrong number of parameter bindings/.test(e.message) ? 'wrong number' : e.message);
      out.push(await db.prepare('SELECT ?1 AS a, ?2 AS b').bind(1).all().then(() => 'ran', said));
      out.push(await db.prepare('SELECT ?1 AS a').bind(1, 2).all().then(() => 'ran', said));
      // The same statement can be run a second time: a write that failed is tried once more.
      const again = db.prepare('UPDATE trial SET n = 9 WHERE name = ?1').bind('a');
      out.push([(await again.run()).meta.changes, (await again.run()).meta.changes]);
      // Several reads in one batch come back in order, each with its own rows.
      out.push((await db.batch([db.prepare('SELECT name FROM trial WHERE name = ?1').bind('a'), db.prepare('SELECT name FROM trial WHERE name = ?1').bind('nobody')])).map((r) => r.results));
      // A row value in a list, as the expiry uses it.
      out.push((await db.prepare("DELETE FROM trial WHERE (name, n) IN (SELECT name, n FROM trial WHERE name = ?1)").bind('a').run()).meta.changes);
      return out;
    };
    const fromRuntime = await trial(real);
    assert.deepEqual(await trial(standin), fromRuntime);
    assert.deepEqual(fromRuntime.slice(0, 4), [1, 0, 1, 0], 'a guarded insert reports whether it inserted: the limit on senders rests on this');
    await real.prepare('DROP TABLE trial').run();
  });

  const browser = browserTests();
  await t.test('a real browser: the built page\'s form, filled in by hand and sent by the page\'s own script', { skip: browser.skip }, async () => {
    browser.need();
    const chrome = await browser.chromium.launch();
    try {
      const context = await chrome.newContext({ viewport: { width: 1366, height: 900 } });
      const page = await context.newPage();
      const refused = [];
      page.on('console', (m) => { if (m.type() === 'error') refused.push(m.text()); });
      await page.goto(`${base}/contact/?utm_source=trial&utm_campaign=local-runtime`);
      const form = page.locator('form[data-lead-form]').first();
      await form.locator('input[name="name"]').fill('Bea Castellanos');
      await form.locator('input[name="email"]').fill('bea@visitor.example');
      await form.locator('textarea[name="message"]').fill('Sent from a real browser, through the local runtime.');
      await page.waitForTimeout(1700);
      await form.locator('button[type="submit"]').click();
      const status = form.locator('[data-form-status]');
      await status.waitFor({ state: 'visible', timeout: 8000 });
      assert.equal(await status.textContent(), await form.getAttribute('data-success'), 'the visitor sees the thank-you, not an error');
      assert.deepEqual(refused, [], 'the page\'s security policy let the form\'s own script work');

      const kept = await until(async () => (await rows('SELECT * FROM leads WHERE email = ?1', 'bea@visitor.example'))[0], 'the browser\'s lead');
      assert.equal(kept.site_id, 'larkfield');
      assert.equal(kept.page, '/contact/');
      assert.equal(JSON.parse(kept.campaign).utm_source, 'trial');
      await until(() => mails.some((m) => m.text.includes('Bea Castellanos')), 'its notice');
      // The cookie is the browser's now, out of the page's reach, and the site knows the visitor again.
      const cookie = (await context.cookies()).find((c) => c.name === VISITOR_COOKIE);
      assert.ok(cookie, 'the browser took the cookie');
      assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax' && cookie.path === '/');
      assert.equal(await page.evaluate(() => document.cookie.includes('__Host-lv')), false, 'no script on the page can read it');
      assert.deepEqual(await page.evaluate(() => fetch('/api/lead').then((r) => r.json())), { ok: true, known: true });
    } finally {
      await chrome.close();
    }
  });
});
