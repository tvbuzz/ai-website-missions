// A new site, from its first publish to a form that keeps an enquiry, with no
// step by hand, on the real parts.
//
// The other tests of the step use stand-ins of this module's own. Here three
// parts of the repository meet, each as it is: a site built by the generator
// (its pages and its form function), this module with its step "store-token",
// and the lead store (lead-store/), whose own code answers both the step (its
// admin interface, reached here over an address on this machine) and the
// site's form (over the link that this module names). Cloudflare is the local
// fake. Nothing is deployed, no account is used, and every person and value
// is made up.
//
// So this one file needs the repository around the module: the generator's
// test helpers, and the lead store's.
//
// Everything is done through the commands, as a run with no person would do
// it: publish, store-token, live. Nobody sets a secret, at the fake or
// anywhere. It is done twice: once with the store's admin interface on this
// machine (--store-url), and once the way a store on Cloudflare is reached,
// through its own database with Cloudflare's key, while its admin interface
// has no address and answers nobody.
//
// The store's token for the site is in two places only: the store's answer
// that shows it once, and the one call that sets it at Cloudflare. The test
// takes it from the store's own answers and then searches everything that the
// commands printed, wrote and sent for it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { run } from '../src/cli.js';
import { startFakeCloudflare } from './fake-cloudflare.js';
import { madeUpKey, localOnlyFetch } from './helpers.js';
import { tracesOf, holds } from './with-store-token.js';

// The parts outside this module. Without them the test fails and says why:
// it is not left out.
let outside = null;
let whyNot = null;
try {
  const [generator, names, store] = await Promise.all([import('../../test/helpers.js'), import('../../core/foundation/forms/names.js'), import('../../lead-store/test/helpers.js')]);
  outside = { sample: generator.sample, built: generator.built, tmp: generator.tmp, TRAP_FIELD: names.TRAP_FIELD, makeStore: store.makeStore, ADMIN: store.ADMIN };
} catch (error) {
  whyNot = error;
}
const need = () =>
  assert.ok(
    outside,
    `This test needs the repository around the publisher, with the generator's libraries installed (npm install, at the top of the repository): the generator builds its site and the lead store's own code answers. They could not be loaded (${whyNot?.message}), so the step is untried on the real parts.`,
  );

const ACCOUNT = '0'.repeat(32);
const STORE = 'lead-store';
const SITE = 'larkfield';
const WORKER = `site-${SITE}`;
const A = 'https://larkfield.example';
const WRITE_TO_US = { ok: false, error: 'not_configured', message: 'We could not take your details just now. Please write to us directly.' };

// The lead store's own code behind an address on this machine, for the step's
// calls to its admin interface. Every answer is kept as it went out.
async function storeOnThisMachine(t, kept) {
  const answers = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const body = Buffer.concat(chunks);
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => ['authorization', 'content-type'].includes(name)));
      const answer = await kept.store.fetch(new Request(`https://${STORE}${request.url}`, { method: request.method, headers, body: body.length ? body : undefined }), kept.env, { waitUntil() {} });
      const text = await answer.text();
      answers.push({ line: `${request.method} ${request.url} ${answer.status}`, text });
      response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
      response.end(text);
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  return { url: `http://127.0.0.1:${server.address().port}`, answers, lines: () => answers.map((answer) => answer.line) };
}

// The form as the built page serves it, and what a browser sends for it.
function formOf(html) {
  const form = /<form[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/.exec(html)[0];
  return {
    action: /action="([^"]+)"/.exec(form)[1],
    hidden: Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]])),
  };
}
const plainPost = (origin, action, fields, ip) => [
  `${origin}${action}`,
  {
    method: 'POST',
    redirect: 'manual',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded', referer: `${origin}/contact/`, 'cf-connecting-ip': ip },
    body: new URLSearchParams(fields).toString(),
  },
];
const asJson = (origin, action, fields) => [`${origin}${action}`, { method: 'POST', headers: { origin, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(fields) }];

test('publish, store-token, live: a built site keeps an enquiry in the lead store, nobody set anything by hand, and the token is in nothing that was printed, written or sent elsewhere', { timeout: 120000 }, async (t) => {
  need();
  const { sample, built, tmp, TRAP_FIELD, makeStore, ADMIN } = outside;
  const build = await built(sample);
  const draft = await built(sample, { direction: 'd1', draft: true });
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('store-token');
  t.after(async () => {
    await fake.close();
    fs.rmSync(work, { recursive: true, force: true });
  });

  // The lead store itself, on its database stand-in: behind the Worker
  // "lead-store" of the account, for the site's form, and behind an address
  // on this machine, for the step.
  const kept = await makeStore();
  const reached = [];
  fake.addWorker(STORE, {
    handler: (request) => {
      reached.push(`${request.method} ${new URL(request.url).pathname}`);
      return kept.store.fetch(request, kept.env, { waitUntil() {} });
    },
  });
  const admin = await storeOnThisMachine(t, kept);
  const leads = async () => (await kept.db.prepare('SELECT site_id, name, email, page, host FROM leads ORDER BY received_at, name').all()).results;
  const tokens = async () => (await kept.admin('GET', `/sites/${SITE}/tokens`)).data?.tokens ?? null;
  const inUse = async () => (await tokens()).filter((token) => token.revoked_at === null);

  // The build, with this module's settings beside it, and what the store is
  // told of the site.
  const dir = path.join(work, 'build');
  fs.cpSync(build.out, dir, { recursive: true });
  const settingsFile = path.join(dir, 'go-live.settings.json');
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
  const storeSite = path.join(work, 'at-the-store.json');
  fs.writeFileSync(storeSite, JSON.stringify({ name: build.site.name, origin: A, notify_to: ['office@larkfield.example'] }));
  const draftDir = path.join(work, 'draft');
  fs.cpSync(draft.out, draftDir, { recursive: true });

  // The commands, in-process. Everything they print and send is kept.
  const printed = [];
  const wire = [];
  const env = { CLOUDFLARE_API_TOKEN: key, LEAD_STORE_ADMIN_TOKEN: ADMIN };
  const base = ['--settings', settingsFile, '--state', path.join(work, 'state'), '--api-base', fake.apiBase];
  const command = async (args, { fetch = localOnlyFetch } = {}) => {
    const out = [];
    const err = [];
    const watched = async (input, init = {}) => {
      const entry = { method: init.method ?? 'GET', url: String(input), headers: JSON.stringify(init.headers ?? {}), body: init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'), answer: '' };
      wire.push(entry);
      const response = await fetch(input, init);
      entry.answer = await response.clone().text();
      return response;
    };
    const code = await run(args, { env, fetch: watched, out: (text) => out.push(text), err: (text) => err.push(text) });
    printed.push(...out, ...err);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  // 1. The first publish. The form tells a visitor to write, "live" stops,
  // and the store knows nothing of the site.
  const one = await command(['publish', path.join(dir, 'public'), ...base, '--message', 'First']);
  assert.equal(one.code, 0, one.err);
  const preview = JSON.parse(one.out).previewUrl;
  const form = formOf(await (await fake.siteFetch(`${preview}/contact/`)).text());
  const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };
  const early = await fake.siteFetch(...asJson(preview, form.action, { ...mira, ...form.hidden, [TRAP_FIELD]: '' }));
  assert.equal(early.status, 503);
  assert.deepEqual(await early.json(), WRITE_TO_US);
  fake.attachDomain(new URL(A).host, WORKER);
  const stopped = await command(['live', '1', ...base]);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /Version 1 was not made live: its form could keep no enquiry/);
  assert.equal(await tokens(), null);
  assert.deepEqual(reached, []);

  // 2. The step, cut off once: the store makes a token, and its answer is
  // lost on the way.
  let cuts = 1;
  const cutting = async (input, init = {}) => {
    const response = await localOnlyFetch(input, init);
    if (cuts > 0 && init.method === 'POST' && String(input).endsWith(`/sites/${SITE}/tokens`)) {
      cuts -= 1;
      await response.arrayBuffer();
      throw new TypeError('fetch failed', { cause: new Error('the connection was lost (a test cut it)') });
    }
    return response;
  };
  const cut = await command(['store-token', ...base, '--store-url', admin.url, '--store-site', storeSite], { fetch: cutting });
  assert.equal(cut.code, 1);
  assert.match(cut.err, /Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\./);
  assert.equal((await inUse()).length, 1, 'a token that nobody holds is valid at the store');

  // 3. The step, whole. It first withdraws that token, at the store's own
  // code, then sets a new one.
  const set = await command(['store-token', ...base, '--store-url', admin.url, '--store-site', storeSite]);
  assert.equal(set.code, 0, set.err);
  const result = JSON.parse(set.out);
  assert.deepEqual({ ...result, tokenId: null, cloudflareVersionId: null }, { site: SITE, worker: WORKER, leadStore: STORE, storeSite: 'there already', offers: 'same', token: 'set', changed: true, tokenId: null, cloudflareVersionId: null, shownByCloudflare: true, nextLive: 1 });
  assert.match(set.err, /^An earlier run of this step was cut off while the lead store made a token\. That token reached nobody, so it was withdrawn at the store \([0-9a-f]{12}\)\./);
  // The store, asked through its own admin interface: the site as it was
  // given, and one write token in use, the one that the step names.
  const site = (await kept.admin('GET', `/sites/${SITE}`)).data.site;
  assert.equal(site.name, build.site.name);
  assert.equal(site.origin, A);
  assert.deepEqual(site.notify_to, ['office@larkfield.example']);
  // The file named no offers: the site came to the store with its own, as
  // its build names them, its download's file among them.
  assert.deepEqual(site.offers, Object.fromEntries(build.site.leadOffers.map((offer) => [offer.key, offer.download ? { title: offer.title, download_url: offer.download } : { title: offer.title }])));
  assert.ok(Object.values(site.offers).some((offer) => offer.download_url));
  const listed = await tokens();
  assert.equal(listed.length, 2);
  for (const token of listed) {
    assert.equal(token.scope, 'write');
    assert.match(token.label, /^go-live [0-9a-f]{16}$/);
  }
  assert.deepEqual((await inUse()).map((token) => token.id), [result.tokenId]);
  const withdrawn = listed.find((token) => token.revoked_at !== null).id;
  assert.deepEqual(admin.lines(), [
    `GET /v1/admin/sites/${SITE} 404`,
    `PUT /v1/admin/sites/${SITE} 201`,
    `GET /v1/admin/sites/${SITE}/tokens 200`,
    `POST /v1/admin/sites/${SITE}/tokens 201`,
    `GET /v1/admin/sites/${SITE}/tokens 200`,
    `DELETE /v1/admin/sites/${SITE}/tokens/${withdrawn} 200`,
    `GET /v1/admin/sites/${SITE} 200`,
    `GET /v1/admin/sites/${SITE} 200`,
    `GET /v1/admin/sites/${SITE}/tokens 200`,
    `POST /v1/admin/sites/${SITE}/tokens 201`,
  ]);
  // Nothing is live yet, and nothing was set at the fake but by the step's
  // own call.
  assert.equal(fake.inspect(WORKER).deployments.length, 0);
  assert.equal(fake.calls.filter((call) => call.method === 'PATCH').length, 1);

  // 4. "live" picks the token up as it does today, and the form keeps an
  // enquiry, sent as a browser sends it with scripts off.
  const live = await command(['live', '1', ...base, '--store-url', admin.url]);
  assert.equal(live.code, 0, live.err);
  assert.deepEqual(JSON.parse(live.out).leadStore, { service: STORE, token: 'carried' });
  assert.equal(JSON.parse(live.out).offers, 'same');
  const liveForm = formOf(await (await fake.siteFetch(`${A}/contact/`)).text());
  const sent = await fake.siteFetch(...plainPost(A, liveForm.action, { ...mira, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.10'));
  assert.equal(sent.status, 303, await sent.text());
  assert.deepEqual(await leads(), [{ site_id: SITE, name: 'Mira Okafor', email: 'mira.okafor@visitor.example', page: '/contact/', host: 'larkfield.example' }]);
  assert.deepEqual(reached, ['POST /v1/leads']);

  // 5. A draft that the generator built, first published now that the token
  // is set. An enquiry from its own address is not among the real ones: the
  // visitor is told to write, and the store is not reached.
  const up = await command(['publish', path.join(draftDir, 'public'), ...base, '--draft-for-preview']);
  assert.equal(up.code, 0, up.err);
  const drafted = JSON.parse(up.out);
  assert.equal(drafted.draft, true);
  assert.deepEqual(drafted.leadStore, { service: STORE, token: 'carried', linked: false });
  const draftForm = formOf(await (await fake.siteFetch(`${drafted.previewUrl}/contact/`)).text());
  const reviewer = { name: 'A Reviewer', email: 'reviewer@visitor.example', message: 'Trying the form on the draft.' };
  const fromDraft = await fake.siteFetch(...asJson(drafted.previewUrl, draftForm.action, { ...reviewer, ...draftForm.hidden, [TRAP_FIELD]: '' }));
  assert.equal(fromDraft.status, 503);
  assert.deepEqual(await fromDraft.json(), WRITE_TO_US);
  assert.equal((await leads()).length, 1, 'nothing from the draft is among the real enquiries');
  assert.deepEqual(reached, ['POST /v1/leads'], 'and the store was not asked');

  // 6. Said again, the step changes nothing, and the live form goes on
  // keeping what it is sent.
  const again = await command(['store-token', ...base, '--store-url', admin.url]);
  assert.equal(again.code, 0, again.err);
  assert.equal(JSON.parse(again.out).token, 'already set');
  assert.deepEqual((await inUse()).map((token) => token.id), [result.tokenId]);
  const ilse = { name: 'Ilse van Dam', email: 'ilse@visitor.example', message: 'A question about the survey.' };
  assert.equal((await fake.siteFetch(...plainPost(A, liveForm.action, { ...ilse, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.12'))).status, 303);
  assert.deepEqual((await leads()).map((lead) => lead.name).sort(), ['Ilse van Dam', 'Mira Okafor']);

  // 7. The search. The two tokens that the store showed are taken from its
  // own answers.
  const shown = admin.answers.filter((answer) => /^POST .*\/tokens 201$/.test(answer.line)).map((answer) => JSON.parse(answer.text).token);
  assert.equal(shown.length, 2);
  for (const token of shown) {
    assert.match(token, /^ls_w_[A-Za-z0-9_-]{40,}$/);
    assert.ok(tracesOf(token).length > 30);
  }
  const files = fs.readdirSync(work, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  assert.ok(files.some((file) => file.endsWith(path.join('state', SITE, 'record.json'))));
  assert.ok(printed.length > 5 && wire.length > 20 && files.length > 20);
  let inTheCall = 0;
  let inTheAnswer = 0;
  for (const token of shown) {
    for (const text of printed) assert.equal(holds(text, token), false, 'a token was printed');
    for (const file of files) assert.equal(holds(fs.readFileSync(file).toString('latin1'), token), false, `a token is in ${file}`);
    for (const entry of wire) {
      const where = `${entry.method} ${entry.url}`;
      assert.equal(holds(`${entry.url}\n${entry.headers}`, token), false, `a token is in the address or a header of ${where}`);
      const sets = entry.method === 'PATCH' && entry.url.endsWith('/versions/latest');
      const shows = entry.method === 'POST' && entry.url.endsWith(`/sites/${SITE}/tokens`);
      if (sets) inTheCall += holds(entry.body, token) ? 1 : 0;
      else assert.equal(holds(entry.body, token), false, `a token is in the body of ${where}`);
      if (shows) inTheAnswer += holds(entry.answer, token) ? 1 : 0;
      else assert.equal(holds(entry.answer, token), false, `a token is in the answer to ${where}`);
    }
  }
  assert.equal(inTheCall, 1, 'one token went to Cloudflare, in one call; the other went nowhere');
  assert.equal(inTheAnswer, 1, 'and the answer that was lost on the way never reached the commands');
  // Neither key is in anything printed or written, and neither went to the
  // other service.
  for (const [secret, home] of [[key, fake.apiBase], [ADMIN, admin.url]]) {
    for (const text of printed) assert.equal(holds(text, secret), false);
    for (const file of files) assert.equal(holds(fs.readFileSync(file).toString('latin1'), secret), false, file);
    for (const entry of wire) {
      assert.equal(holds(`${entry.url}\n${entry.body}\n${entry.answer}`, secret), false);
      if (new URL(entry.url).host !== new URL(home).host) assert.equal(holds(entry.headers, secret), false, `a key went to the other service: ${entry.url}`);
    }
  }
});

// The same new site, the way a store on Cloudflare is reached: with no
// address for its admin interface, and no admin token at all. The store runs
// with its admin interface closed (ADMIN_TOKEN_SHA256 unset), and the step
// writes its database through Cloudflare's call for a statement, with
// Cloudflare's key alone. The store's own code answers the site's form over
// the link, and reads the token that the step wrote.
test('the way a store on Cloudflare is reached: publish, store-token with no address and no admin token, live, and a built site keeps an enquiry at the store\'s own code', { timeout: 120000 }, async (t) => {
  need();
  const { sample, built, tmp, TRAP_FIELD, makeStore, ADMIN } = outside;
  const build = await built(sample);
  const key = madeUpKey();
  const fake = await startFakeCloudflare({ apiToken: key, accountId: ACCOUNT });
  const work = tmp('store-token-database');
  t.after(async () => {
    await fake.close();
    fs.rmSync(work, { recursive: true, force: true });
  });

  // The store, its database, and its Worker, whose live version reads that
  // database as "DB".
  const kept = await makeStore({ env: { ADMIN_TOKEN_SHA256: undefined } });
  const databaseId = 'ab'.repeat(16);
  fake.addDatabase(databaseId, kept.db);
  const reached = [];
  fake.addWorker(STORE, {
    handler: (request) => {
      reached.push(`${request.method} ${new URL(request.url).pathname}`);
      return kept.store.fetch(request, kept.env, { waitUntil() {} });
    },
  });
  fake.deployVersion(STORE, { bindings: [{ type: 'd1', name: 'DB', database_id: databaseId }] });
  const tokens = () => kept.db.peek('SELECT substr(hash, 1, 12) AS id, scope, label, revoked_at FROM tokens WHERE site_id = ?1 ORDER BY created_at, hash', SITE);
  const inUse = () => tokens().filter((token) => token.revoked_at === null).map((token) => token.id);
  const leads = () => kept.db.peek('SELECT site_id, name, email, page, host FROM leads ORDER BY received_at, name');
  // Its admin interface answers nobody.
  assert.equal((await kept.call(ADMIN, 'GET', '/v1/admin/sites')).status, 401);

  const dir = path.join(work, 'build');
  fs.cpSync(build.out, dir, { recursive: true });
  const settingsFile = path.join(dir, 'go-live.settings.json');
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
  const storeSite = path.join(work, 'at-the-store.json');
  fs.writeFileSync(storeSite, JSON.stringify({ name: build.site.name, origin: A, notify_to: ['office@larkfield.example'] }));

  // Cloudflare's key, and nothing else.
  const printed = [];
  const wire = [];
  const env = { CLOUDFLARE_API_TOKEN: key };
  const base = ['--settings', settingsFile, '--state', path.join(work, 'state'), '--api-base', fake.apiBase];
  const command = async (args, { fetch = localOnlyFetch } = {}) => {
    const out = [];
    const err = [];
    const watched = async (input, init = {}) => {
      const entry = { method: init.method ?? 'GET', url: String(input), headers: JSON.stringify(init.headers ?? {}), body: init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'), answer: '' };
      wire.push(entry);
      const response = await fetch(input, init);
      entry.answer = await response.clone().text();
      return response;
    };
    const code = await run(args, { env, fetch: watched, out: (text) => out.push(text), err: (text) => err.push(text) });
    printed.push(...out, ...err);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const isQuery = (input, init) => init.method === 'POST' && /\/d1\/database\/[^/]+\/query$/.test(new URL(String(input)).pathname);

  // 1. The first publish: the form tells a visitor to write, and "live" stops.
  const one = await command(['publish', path.join(dir, 'public'), ...base, '--message', 'First']);
  assert.equal(one.code, 0, one.err);
  fake.attachDomain(new URL(A).host, WORKER);
  const stopped = await command(['live', '1', ...base]);
  assert.equal(stopped.code, 1);
  assert.deepEqual(tokens(), []);

  // 2. The step, cut off once: the statement that adds the token runs, and
  // its answer is lost on the way.
  let cuts = 1;
  const cutting = async (input, init = {}) => {
    const response = await localOnlyFetch(input, init);
    if (cuts > 0 && isQuery(input, init) && JSON.parse(Buffer.from(init.body).toString('utf8')).sql.trim().startsWith('INSERT INTO tokens')) {
      cuts -= 1;
      await response.arrayBuffer();
      throw new TypeError('fetch failed', { cause: new Error('the connection was lost (a test cut it)') });
    }
    return response;
  };
  const cut = await command(['store-token', ...base, '--store-site', storeSite], { fetch: cutting });
  assert.equal(cut.code, 1);
  assert.match(cut.err, /Whether the store made a token is not known\. None reached this step, so none was sent to Cloudflare\./);
  assert.equal(inUse().length, 1, 'a token that nobody holds is valid at the store');

  // 3. The step, whole: it withdraws that token in the database, then sets a
  // new one.
  const set = await command(['store-token', ...base, '--store-site', storeSite]);
  assert.equal(set.code, 0, set.err);
  const result = JSON.parse(set.out);
  assert.deepEqual({ ...result, tokenId: null, cloudflareVersionId: null }, { site: SITE, worker: WORKER, leadStore: STORE, storeSite: 'there already', offers: 'same', token: 'set', changed: true, tokenId: null, cloudflareVersionId: null, shownByCloudflare: true, nextLive: 1 });
  assert.match(set.err, /^An earlier run of this step was cut off while the lead store made a token\. That token reached nobody, so it was withdrawn at the store \([0-9a-f]{12}\)\./);
  assert.deepEqual(kept.db.peek('SELECT name, origin, notify_to FROM sites WHERE id = ?1', SITE), [{ name: build.site.name, origin: A, notify_to: JSON.stringify(['office@larkfield.example']) }]);
  assert.equal(tokens().length, 2);
  for (const token of tokens()) {
    assert.equal(token.scope, 'write');
    assert.match(token.label, /^go-live [0-9a-f]{16}$/);
  }
  assert.deepEqual(inUse(), [result.tokenId]);
  // The store's Worker was never asked anything by the step: only its
  // database, through Cloudflare.
  assert.deepEqual(reached, []);

  // 4. "live" picks the token up, and the form keeps an enquiry, sent as a
  // browser sends it with scripts off, at the store's own code.
  const live = await command(['live', '1', ...base]);
  assert.equal(live.code, 0, live.err);
  assert.deepEqual(JSON.parse(live.out).leadStore, { service: STORE, token: 'carried' });
  const liveForm = formOf(await (await fake.siteFetch(`${A}/contact/`)).text());
  const mira = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?' };
  const sent = await fake.siteFetch(...plainPost(A, liveForm.action, { ...mira, ...liveForm.hidden, [TRAP_FIELD]: '' }, '203.0.113.10'));
  assert.equal(sent.status, 303, await sent.text());
  assert.deepEqual(leads(), [{ site_id: SITE, name: 'Mira Okafor', email: 'mira.okafor@visitor.example', page: '/contact/', host: 'larkfield.example' }]);
  assert.deepEqual(reached, ['POST /v1/leads']);

  // 5. Said again, it changes nothing and writes nothing.
  const writes = () => wire.filter((entry) => isQuery(entry.url, entry) && !/^SELECT/.test(JSON.parse(entry.body).sql.trim())).length;
  const before = writes();
  const again = await command(['store-token', ...base]);
  assert.equal(again.code, 0, again.err);
  assert.equal(JSON.parse(again.out).token, 'already set');
  assert.equal(writes(), before);

  // 6. The search. The token Cloudflare holds is taken from the fake: it is
  // in the one call that set it, and in nothing else. Only its hash went to
  // the database. The other token was made on this side, lost with the
  // answer, and is in nothing at all: its hash is in the store.
  const version = fake.inspect(WORKER).versions.find((entry) => entry.id === result.cloudflareVersionId);
  const token = version.bindings.find((binding) => binding.name === 'LEAD_STORE_TOKEN').text;
  assert.match(token, /^ls_w_[A-Za-z0-9_-]{43}$/);
  assert.equal(createHash('sha256').update(token).digest('hex').slice(0, 12), result.tokenId);
  const files = fs.readdirSync(work, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  let inTheCall = 0;
  for (const text of printed) assert.equal(holds(text, token), false, 'the token was printed');
  for (const file of files) assert.equal(holds(fs.readFileSync(file).toString('latin1'), token), false, `the token is in ${file}`);
  for (const entry of wire) {
    const where = `${entry.method} ${entry.url}`;
    assert.equal(holds(`${entry.url}\n${entry.headers}\n${entry.answer}`, token), false, `the token is in the address, a header or the answer of ${where}`);
    if (entry.method === 'PATCH' && entry.url.endsWith('/versions/latest')) inTheCall += holds(entry.body, token) ? 1 : 0;
    else assert.equal(holds(entry.body, token), false, `the token is in the body of ${where}`);
  }
  assert.equal(inTheCall, 1);
  for (const text of [...printed, ...files.map((file) => fs.readFileSync(file).toString('latin1'))]) assert.equal(holds(text, key), false);
  for (const entry of wire) {
    assert.equal(new URL(entry.url).origin, new URL(fake.apiBase).origin);
    assert.equal(holds(`${entry.url}\n${entry.body}\n${entry.answer}`, key), false);
  }
});
