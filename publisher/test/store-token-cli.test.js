// The command "store-token" with --store-url (a store on this machine), and
// the two parts under it: the calls to the lead store's admin interface, and
// the two calls to Cloudflare that the step added (set a secret, list a
// Worker's versions) with the fake's side of them. The way with no
// --store-url, through the store's own database, is in
// store-token-database.test.js.
//
// Everything is on this machine, and every name and value is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callLines, localOnlyFetch, noWait, madeUpKey, SAMPLE_SITE } from './helpers.js';
import { WITH_STORE } from './with-store.js';
import { setUpStep, cutWhere, withResult, cloudflareSays, holds, isSetSecret, isVersionList, isMint, AT_STORE, SITE, STORE, NAME } from './with-store-token.js';
import { madeUpAdminToken } from './fake-lead-store.js';
import { run } from '../src/cli.js';
import { createLeadStoreAdmin, LeadStoreError, adminMayGoTo, ADMIN_TOKEN_VARIABLE, createCloudflareClient, createFetchTransport, CloudflareError } from '../src/index.js';
import { storeCertainlyRefused, readAdminToken } from '../src/lead-store-admin.js';

const noNetwork = async () => {
  throw new Error('This command opened a connection');
};

// The command line, in-process. What it prints is kept for the search.
function commandLine(ctx, { fetch = localOnlyFetch } = {}) {
  return async (args, { env = ctx.env } = {}) => {
    const out = [];
    const err = [];
    // The same watched connection as the step's own tests use.
    const code = await run(args, { env, fetch: ctx.watch(fetch), out: (text) => out.push(text), err: (text) => err.push(text) });
    ctx.said.printed.push(out.join('\n'), err.join('\n'));
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
}

test('the commands alone: publish, store-token, live, and a form that keeps an enquiry', async (t) => {
  const ctx = await setUpStep(t);
  const { fake, store, stateDir, work, submit, attachDomain, searched } = ctx;
  const cli = commandLine(ctx);
  const siteFile = join(work, 'at-store.json');
  await writeFile(siteFile, JSON.stringify(AT_STORE));
  const base = ['--settings', WITH_STORE, '--state', stateDir, '--api-base', fake.apiBase];

  assert.equal((await cli(['publish', SAMPLE_SITE, ...base])).code, 0);
  attachDomain();
  const stopped = await cli(['live', '1', ...base]);
  assert.equal(stopped.code, 1);
  assert.match(stopped.err, /the command "store-token" does that with no person/);

  const set = await cli(['store-token', ...base, '--store-url', store.url, '--store-site', siteFile]);
  assert.equal(set.code, 0, set.err);
  const result = JSON.parse(set.out);
  assert.deepEqual({ ...result, tokenId: null, cloudflareVersionId: null }, { site: SITE, worker: NAME, leadStore: STORE, storeSite: 'added', token: 'set', changed: true, tokenId: null, cloudflareVersionId: null, shownByCloudflare: true, nextLive: 1 });
  assert.deepEqual(store.inUse(SITE), [result.tokenId]);
  assert.match(set.err, /^Added site "sample-site" to the lead store\.\nThe lead store's token for site "sample-site" is set at Cloudflare, as the secret LEAD_STORE_TOKEN of the Worker "site-sample-site", in a new version that is not live\./);

  const live = await cli(['live', '1', ...base]);
  assert.equal(live.code, 0, live.err);
  assert.deepEqual(JSON.parse(live.out).leadStore, { service: STORE, token: 'carried' });
  assert.equal((await submit()).status, 200);
  assert.equal(store.leadsOf(SITE).length, 1);

  // Said again, it changes nothing.
  const again = await cli(['store-token', ...base, '--store-url', store.url]);
  assert.equal(again.code, 0);
  assert.equal(JSON.parse(again.out).token, 'already set');
  assert.equal(store.given().length, 1);
  const looked = await searched();
  assert.ok(looked.texts > 10);
});

test('a refusal on the command line shows neither the token nor either key, also when the request is printed back', async (t) => {
  const ctx = await setUpStep(t);
  const { fake, store, stateDir, work, searched } = ctx;
  const siteFile = join(work, 'at-store.json');
  await writeFile(siteFile, JSON.stringify(AT_STORE));
  const base = ['--settings', WITH_STORE, '--state', stateDir, '--api-base', fake.apiBase, '--store-url', store.url, '--store-site', siteFile];
  await ctx.publisher.publish(SAMPLE_SITE);

  // Cloudflare refuses the secret and quotes the whole request, its headers too.
  const echo = cutWhere(isSetSecret, async (_send, _input, init) => cloudflareSays(400, 10021, `Bad request: ${JSON.stringify(init.headers)} ${Buffer.from(init.body).toString('utf8')}`), { times: 1 });
  const refused = await commandLine(ctx, { fetch: echo.fetch })(['store-token', ...base]);
  assert.equal(refused.code, 1);
  assert.equal(refused.out, '');
  const [added, stop] = refused.err.split('\n');
  assert.equal(added, 'Added site "sample-site" to the lead store.');
  assert.match(stop, /^publisher: Cloudflare refused "set the Worker's secret" \(HTTP 400\): 10021: Bad request: \{"authorization":"Bearer \[hidden\]","content-type":"application\/merge-patch\+json"\} \{"env":\{"LEAD_STORE_TOKEN":\{"type":"secret_text","text":"\[hidden\]"\}\}/);
  assert.match(stop, /Cloudflare did not take the token, so it was withdrawn at the lead store again/);
  assert.equal(refused.err.split('\n').length, 2);
  const [token] = store.given();
  assert.equal(holds(refused.err, token), false);
  assert.equal(holds(refused.err, ctx.key), false);
  assert.deepEqual(store.inUse(SITE), []);

  // The store refuses, and quotes the admin token it was shown.
  const loud = cutWhere(isMint, async (_send, _input, init) => Response.json({ ok: false, error: 'failed', message: `no: ${JSON.stringify(init.headers)}` }, { status: 500 }), { times: 1 });
  const failed = await commandLine(ctx, { fetch: loud.fetch })(['store-token', ...base]);
  assert.equal(failed.code, 1);
  assert.match(failed.err, /^publisher: The lead store refused "have the lead store make a write token" \(HTTP 500\): failed\. Whether the store made a token is not known\./);
  assert.equal(holds(failed.err, store.adminToken), false);

  // An admin token pasted with a line break is used without it, and neither form is shown.
  const pasted = { ...ctx.env, [ADMIN_TOKEN_VARIABLE]: ` ${store.adminToken}\n` };
  const fine = await commandLine(ctx)(['store-token', ...base], { env: pasted });
  assert.equal(fine.code, 0, fine.err);
  assert.equal(store.inUse(SITE).length, 1);
  await searched();
});

test('what "store-token" is refused for before anything is sent', async (t) => {
  const ctx = await setUpStep(t);
  const { fake, store, stateDir, work } = ctx;
  await ctx.publisher.publish(SAMPLE_SITE);
  const from = fake.calls.length;
  const siteFile = join(work, 'at-store.json');
  await writeFile(siteFile, JSON.stringify(AT_STORE));
  const base = ['--settings', WITH_STORE, '--state', stateDir];
  const local = [...base, '--api-base', fake.apiBase];
  const one = async (args, pattern, env = ctx.env) => {
    const out = [];
    const err = [];
    const code = await run(args, { env, fetch: noNetwork, out: (text) => out.push(text), err: (text) => err.push(text) });
    assert.equal(code, 1, args.join(' '));
    assert.equal(out.join(''), '');
    assert.equal(err.length, 1);
    assert.match(err[0], pattern);
    assert.equal(holds(err[0], store.adminToken), false);
    assert.equal(holds(err[0], ctx.key), false);
  };

  // It calls Cloudflare, so it needs the word, the key, and the record's folder.
  await one(['store-token', ...base, '--store-url', store.url], /This command calls Cloudflare\. Add --real to mean it/);
  await one(['store-token', '--settings', WITH_STORE, '--store-url', store.url, '--real'], /--state <dir> is needed/);
  await one(['store-token', ...local, '--store-url', store.url], /CLOUDFLARE_API_TOKEN is not set, so nothing was sent and nothing was saved/, { [ADMIN_TOKEN_VARIABLE]: store.adminToken });
  // The store's address, and where the admin token may go: to a store on
  // this machine, and nowhere else. A store on Cloudflare has no address for
  // it, an https one included (store-token-database.test.js has the way
  // with no --store-url).
  for (const address of ['https://store.example', 'https://store.example:8443/base', 'https://127.0.0.1:8787', 'http://store.example', 'http://10.0.0.5:8787', 'http://localhost.:8787', 'https://someone:pass@store.example', 'http://someone:pass@127.0.0.1:8787', 'http://127.0.0.1:8787/?token=x', 'ftp://store.example', 'store.example', `http://127.0.0.1:8787/#${store.adminToken}`, 'https://api.cloudflare.com/client/v4', fake.apiBase, new URL(fake.apiBase).origin]) {
    await one(
      ['store-token', ...local, '--store-url', address],
      /^publisher: --store-url names a lead store run on this machine \(http:\/\/127\.0\.0\.1, localhost or \[::1\], with no name, password or query in it, and not where this run's calls to Cloudflare go\), and nothing else: the admin token goes nowhere but there\. A store on Cloudflare has no address for its admin interface: leave --store-url out, and the step reaches the store through its own database, with Cloudflare's key\.$/,
    );
  }
  // The admin token: from its variable, and of the store's shape.
  await one(['store-token', ...local, '--store-url', store.url], /LEAD_STORE_ADMIN_TOKEN is not set, so nothing was sent and nothing was saved/, { CLOUDFLARE_API_TOKEN: ctx.key });
  await one(['store-token', ...local, '--store-url', store.url], /LEAD_STORE_ADMIN_TOKEN is not set/, { CLOUDFLARE_API_TOKEN: ctx.key, [ADMIN_TOKEN_VARIABLE]: '  ' });
  await one(['store-token', ...local, '--store-url', store.url], /The value of LEAD_STORE_ADMIN_TOKEN is not of the shape the lead store reads/, { CLOUDFLARE_API_TOKEN: ctx.key, [ADMIN_TOKEN_VARIABLE]: 'two words, and not a token' });
  // The site's settings for the store: a file of JSON, one object, no key in it.
  await one(['store-token', ...local, '--store-url', store.url, '--store-site', join(work, 'no-such-file.json')], /Could not read the site's settings for the lead store/);
  // What was typed is repeated in a refusal, and a token is sometimes typed where it does not belong.
  await one(['store-token', ...local, '--store-url', store.url, '--store-site', join(work, `${store.adminToken}.json`)], /Could not read the site's settings for the lead store ".*\[hidden\]\.json"/);
  await writeFile(join(work, 'broken.json'), '{ "name": ');
  await one(['store-token', ...local, '--store-url', store.url, '--store-site', join(work, 'broken.json')], /Could not read the site's settings for the lead store/);
  await writeFile(join(work, 'list.json'), '[1]');
  await one(['store-token', ...local, '--store-url', store.url, '--store-site', join(work, 'list.json')], /must be one JSON object/);
  // The store's flags belong to this command alone.
  // "live", and "back" to a version that was never live, read the store's
  // offers of the site, and take --store-url for a store on this machine;
  // they add no site.
  for (const command of [['publish', SAMPLE_SITE], ['live', '1'], ['back'], ['status'], ['list'], ['dry-run', SAMPLE_SITE], ['preview', '1'], ['verify', '1'], ['export', '1', join(work, 'out')]]) {
    if (command[0] !== 'live' && command[0] !== 'back') await one([...command, ...local, '--store-url', store.url], /--store-url goes with "store-token", "live" and "back" only: no other command reaches a lead store run on this machine\./);
    await one([...command, ...local, '--store-site', siteFile], /--store-site goes with "store-token" only: no other command adds a site to the lead store\./);
  }
  assert.deepEqual(store.calls, []);
  assert.equal(fake.calls.length, from);
  assert.equal((await ctx.noted()), null);
});

test('the help names the command, and the dry run points to it', async () => {
  const out = [];
  assert.equal(await run(['help'], { out: (text) => out.push(text), err: () => {}, fetch: noNetwork }), 0);
  assert.match(out.join('\n'), /publisher store-token --settings <file> --state <dir> \[--store-site <file>\] \[--store-url <address>\] --real/);
  assert.match(out.join('\n'), /The store is reached through its own database, the one its live\s+version reads, with Cloudflare's key and no other: its admin interface\s+has no address\./);
  assert.match(out.join('\n'), /--store-url names a store run on this machine instead\s+\(an address on this machine and nowhere else\); its admin token is then\s+read from the environment variable LEAD_STORE_ADMIN_TOKEN\./);
  const plan = [];
  assert.equal(await run(['dry-run', SAMPLE_SITE, '--settings', WITH_STORE], { out: (text) => plan.push(text), err: () => {}, fetch: noNetwork }), 0);
  assert.match(plan.join('\n'), /The command "store-token" sets it with no person, after the first publish; the readme says how to do it by hand\./);
});

// ---- The calls to the lead store ------------------------------------------

test('where the admin token may go: a store on this machine, and nowhere else', () => {
  for (const yes of ['http://127.0.0.1:8787', 'http://127.0.0.1:8787/', 'http://localhost:1', 'http://LOCALHOST:8787/admin', 'http://[::1]:9', 'http://127.0.0.1']) assert.equal(adminMayGoTo(yes), true, yes);
  // An https address is refused, whoever it names: the store on Cloudflare
  // has no address for its admin interface, and gets none.
  for (const no of ['https://store.example', 'https://store.example/', 'https://store.example:8443/base', 'https://127.0.0.1:8787', 'https://localhost:8787', 'http://store.example', 'http://127.0.0.2:8787', 'http://[::ffff:127.0.0.1]:8787', 'http://localhost.:8787', 'http://10.1.2.3', 'http://a:b@127.0.0.1:8787', 'http://a@localhost:8787', 'http://127.0.0.1:8787/?x=1', 'http://127.0.0.1:8787/#x', 'https://a:b@store.example', 'ws://127.0.0.1', 'file:///etc/hosts', '', 'store', null, undefined]) {
    assert.equal(adminMayGoTo(no), false, String(no));
  }
  // Never Cloudflare's own interface, and never the address that this run's
  // calls to Cloudflare go to: the address most easily pasted in its place.
  for (const no of ['https://api.cloudflare.com', 'https://api.cloudflare.com/client/v4', 'https://API.Cloudflare.com./client/v4', 'https://eu.api.cloudflare.com/client/v4']) assert.equal(adminMayGoTo(no), false, no);
  assert.equal(adminMayGoTo('http://127.0.0.1:8787', { not: ['http://127.0.0.1:8787/client/v4'] }), false);
  assert.equal(adminMayGoTo('http://127.0.0.1:8787', { not: ['http://127.0.0.1:8788/client/v4', 'not an address', undefined] }), true);
  // The names of this machine are one place.
  for (const alias of ['http://localhost:8787', 'http://[::1]:8787', 'http://LOCALHOST:8787/admin']) assert.equal(adminMayGoTo(alias, { not: ['http://127.0.0.1:8787/client/v4'] }), false, alias);
  assert.equal(adminMayGoTo('http://localhost:8788', { not: ['http://127.0.0.1:8787/client/v4'] }), true);
  // So are its other addresses, a name with a dot at its end, and an address
  // with the port of its kind written out or left out.
  for (const other of ['http://127.0.0.2:8787/client/v4', 'http://127.1.2.3:8787', 'http://[::ffff:127.0.0.1]:8787', 'http://localhost.:8787']) assert.equal(adminMayGoTo('http://127.0.0.1:8787', { not: [other] }), false, other);
  assert.equal(adminMayGoTo('http://127.0.0.1', { not: ['http://localhost:80/client/v4'] }), false);
  assert.equal(adminMayGoTo('http://localhost:80', { not: ['http://127.0.0.1/client/v4'] }), false);
  assert.equal(adminMayGoTo('http://127.0.0.1:8787', { not: ['https://localhost:8787/client/v4'] }), false);
  assert.equal(adminMayGoTo('http://127.0.0.1', { not: ['http://127.0.0.1:8787/client/v4'] }), true);
  assert.equal(adminMayGoTo('http://127.0.0.1', { not: ['https://127.0.0.1/client/v4'] }), true);
});

test('the mark of a store\'s address: one for every way of writing the same place, another for another place, and no address in it', () => {
  const markOf = (baseUrl) => createLeadStoreAdmin({ baseUrl, env: {} }).mark;
  const mark = markOf('https://store.example/admin');
  assert.match(mark, /^[0-9a-f]{12}$/);
  // A note in a site's record keeps this mark, and is settled only where
  // the mark is the same: a change to how it is made strands every note
  // that was written before. Twelve characters of the SHA-256 of the kind
  // of address, the host in small letters with its port, and the path.
  assert.equal(mark, 'e89cf31e3692');
  assert.equal(markOf('http://localhost:8787'), '37eb619cab3e');
  for (const same of ['https://store.example/admin/', 'https://STORE.Example/admin', 'https://store.example:443/admin', 'https://store.example./admin//']) assert.equal(markOf(same), mark, same);
  for (const other of ['https://store.example', 'https://store.example/Admin', 'https://store.example:8443/admin', 'http://store.example/admin', 'https://other.example/admin', 'https://store.example.org/admin']) assert.notEqual(markOf(other), mark, other);
  // The names of this machine are one place here as in adminMayGoTo.
  const local = markOf('http://127.0.0.1:8787');
  for (const same of ['http://localhost:8787', 'http://[::1]:8787/', 'http://LOCALHOST:8787']) assert.equal(markOf(same), local, same);
  assert.notEqual(markOf('http://127.0.0.1:8788'), local);
  // No address is a mark of none, and a note then keeps none.
  for (const none of ['', 'store.example', undefined, null]) assert.equal(markOf(none), null, String(none));
});

test('the store\'s client sends nothing to an address the admin token may not go to, and nothing without the token', async () => {
  const sent = [];
  const fetch = async (...args) => {
    sent.push(args);
    return Response.json({ ok: true });
  };
  const token = madeUpAdminToken();
  const refusal = /^"[^"]+" was addressed to a lead store at an address that is not on this machine, that holds a name, a password or a query, or that is where this run's calls to Cloudflare go, so nothing was sent\. The admin token goes to a store on this machine only, like "http:\/\/127\.0\.0\.1:8787": a store on Cloudflare is reached through its own database, with no --store-url\.$/;
  for (const baseUrl of ['https://store.example', 'https://store.example:8443/admin', 'http://store.example', 'https://user:pw@store.example', 'http://user:pw@127.0.0.1:8787', undefined]) {
    const client = createLeadStoreAdmin({ baseUrl, env: { [ADMIN_TOKEN_VARIABLE]: token }, fetch });
    for (const call of [() => client.getSite(SITE), () => client.putSite(SITE, AT_STORE), () => client.listTokens(SITE), () => client.mintWriteToken(SITE, 'x'), () => client.revokeToken(SITE, '0123456789ab')]) {
      await assert.rejects(call(), (error) => error instanceof LeadStoreError && refusal.test(error.message) && !holds(error.message, token));
    }
  }
  // Not to Cloudflare, whatever the address given for the store says.
  for (const [baseUrl, notAt] of [['https://api.cloudflare.com/client/v4', []], ['http://127.0.0.1:8787', ['http://127.0.0.1:8787/client/v4']], ['http://localhost:8787', ['http://127.0.0.1:8787/client/v4']]]) {
    const client = createLeadStoreAdmin({ baseUrl, notAt, env: { [ADMIN_TOKEN_VARIABLE]: token }, fetch });
    await assert.rejects(client.getSite(SITE), (error) => error instanceof LeadStoreError && refusal.test(error.message) && !holds(error.message, token));
  }
  const keyless = createLeadStoreAdmin({ baseUrl: 'http://127.0.0.1:8787', env: {}, fetch });
  await assert.rejects(keyless.getSite(SITE), /LEAD_STORE_ADMIN_TOKEN is not set, so nothing was sent to the lead store/);
  assert.equal(readAdminToken({}), null);
  assert.throws(() => readAdminToken({ [ADMIN_TOKEN_VARIABLE]: 'short' }), /not of the shape the lead store reads/);
  const fine = createLeadStoreAdmin({ baseUrl: 'http://127.0.0.1:8787', env: { [ADMIN_TOKEN_VARIABLE]: token }, fetch });
  await assert.rejects(fine.revokeToken(SITE, '../sites'), /A token is withdrawn by its id, twelve hexadecimal characters/);
  assert.deepEqual(sent, []);
});

test('the store\'s client: one header, no following of a redirect, and what each answer is read as', async (t) => {
  const token = madeUpAdminToken();
  const seen = [];
  let answer = () => ({ status: 200, body: { ok: true } });
  const server = createServer((request, response) => {
    seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization, type: request.headers['content-type'] ?? null });
    const { status, body, headers = {} } = answer(request);
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const url = `http://127.0.0.1:${server.address().port}`;
  // A trailing slash on the address is cut; the token is read at each call.
  const env = { [ADMIN_TOKEN_VARIABLE]: token };
  const client = createLeadStoreAdmin({ baseUrl: `${url}/`, env, fetch: localOnlyFetch });

  answer = () => ({ status: 200, body: { ok: true, site: { id: SITE, name: 'x' } } });
  assert.deepEqual(await client.getSite(SITE), { there: true });
  assert.deepEqual(seen.at(-1), { method: 'GET', url: `/v1/admin/sites/${SITE}`, authorization: `Bearer ${token}`, type: null });
  answer = () => ({ status: 404, body: { ok: false, error: 'not_found', message: 'No such site.' } });
  assert.equal(await client.getSite(SITE), null);
  assert.equal(await client.listTokens(SITE), null);
  assert.equal(await client.revokeToken(SITE, '0123456789ab'), false);
  assert.deepEqual(seen.at(-1), { method: 'DELETE', url: `/v1/admin/sites/${SITE}/tokens/0123456789ab`, authorization: `Bearer ${token}`, type: null });
  // An answer that is not what the call is for is not read as a yes.
  answer = () => ({ status: 200, body: { ok: true } });
  await assert.rejects(client.getSite(SITE), /its answer is not a site/);
  await assert.rejects(client.listTokens(SITE), /its answer holds no list/);
  // What the store did is then not known: that is no refusal, and the
  // answer may be from whatever stands in front of the store, so it carries
  // no status and no word of the store's.
  await assert.rejects(client.mintWriteToken(SITE, 'x'), (error) => error.status === null && error.code === null && !storeCertainlyRefused(error));
  answer = () => ({ status: 200, body: { ok: true, tokens: [{ scope: 'write' }] } });
  await assert.rejects(client.listTokens(SITE), /holds an entry with no id/);
  answer = () => ({ status: 200, body: 'not json' });
  await assert.rejects(client.putSite(SITE, AT_STORE), /does not say that it was kept/);
  assert.equal(seen.at(-1).type, 'application/json');
  // A redirect would carry the admin token to another address: not followed.
  answer = () => ({ status: 307, body: '', headers: { location: `${url}/elsewhere` } });
  const before = seen.length;
  await assert.rejects(client.getSite(SITE), (error) => /^Could not reach the lead store for "look the site up at the lead store"/.test(error.message) && error.status === null && !holds(error.message, token));
  assert.equal(seen.length, before + 1, 'the redirect was not followed');
  // A refusal: the store's short word and sentence, with the token blanked
  // if the store quotes it; a certain refusal is told from an open one.
  answer = (request) => ({ status: 403, body: { ok: false, error: 'forbidden', message: `not with ${request.headers.authorization}` } });
  await assert.rejects(client.putSite(SITE, AT_STORE), (error) => {
    assert.equal(error.message, 'The lead store refused "add the site to the lead store" (HTTP 403): forbidden. not with Bearer [hidden]');
    assert.deepEqual([error.status, error.code, error.step, storeCertainlyRefused(error)], [403, 'forbidden', 'add the site to the lead store', true]);
    return true;
  });
  for (const status of [408, 500, 502]) {
    answer = () => ({ status, body: { ok: false, error: 'Not A Word', message: 'x' } });
    await assert.rejects(client.listTokens(SITE), (error) => error.status === status && error.code === null && !storeCertainlyRefused(error));
  }
  // The call that asks for a token repeats nothing of its answer, refused or not.
  answer = () => ({ status: 422, body: { ok: false, error: 'invalid', message: 'a made-up sentence that must not be repeated', token: 'ls_w_made-up-and-not-a-token-0123456789' } });
  await assert.rejects(client.mintWriteToken(SITE, 'x'), (error) => error.message === 'The lead store refused "have the lead store make a write token" (HTTP 422): invalid' && storeCertainlyRefused(error));
  assert.equal(storeCertainlyRefused(new Error('x')), false);
  // The token is read at the moment of the call.
  env[ADMIN_TOKEN_VARIABLE] = madeUpAdminToken();
  answer = () => ({ status: 404, body: {} });
  await client.getSite(SITE);
  assert.equal(seen.at(-1).authorization, `Bearer ${env[ADMIN_TOKEN_VARIABLE]}`);
});

// ---- The two calls to Cloudflare, and the fake's side of them -------------

test('set a secret, list the versions: the calls as they are sent, and what the fake does with them', async (t) => {
  const ctx = await setUpStep(t);
  const { fake, key } = ctx;
  await ctx.publisher.publish(SAMPLE_SITE);
  const id = fake.inspect(NAME).id;
  const sent = [];
  const fetch = async (input, init) => {
    sent.push({ method: init.method, url: String(input), headers: init.headers, body: init.body === undefined ? null : Buffer.from(init.body).toString('utf8') });
    return localOnlyFetch(input, init);
  };
  const client = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch, sleep: noWait }) });
  const value = `made-up-secret-${madeUpKey()}`;

  const made = await client.setSecret(id, { name: 'LEAD_STORE_TOKEN', text: value, message: 'a made-up message', tag: 'store-token-test' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'PATCH');
  assert.equal(sent[0].url, `${fake.apiBase}/accounts/${ctx.settings.accountId}/workers/workers/${id}/versions/latest`);
  assert.equal(sent[0].headers['Content-Type'] ?? sent[0].headers['content-type'], 'application/merge-patch+json');
  assert.deepEqual(JSON.parse(sent[0].body), { env: { LEAD_STORE_TOKEN: { type: 'secret_text', text: value } }, annotations: { 'workers/message': 'a made-up message', 'workers/tag': 'store-token-test' } });
  // The answer as the client hands it on: the id, the number, and the
  // bindings by name and type. Never a value.
  assert.deepEqual(made, { id: ctx.versions()[1].id, number: 2, bindings: [{ name: 'ASSETS', type: 'assets' }, { name: 'LEAD_STORE', type: 'service' }, { name: 'LEAD_STORE_TOKEN', type: 'secret_text' }] });
  assert.equal(holds(JSON.stringify(made), value), false);
  // The new version: a copy of the latest with the secret, and not live.
  assert.equal(ctx.versions()[1].bindings.find((binding) => binding.name === 'LEAD_STORE_TOKEN').text, value);
  assert.equal(fake.inspect(NAME).deployments.length, 0);
  // By name, too, as Cloudflare's own tool addresses it.
  await client.setSecret(NAME, { name: 'LEAD_STORE_TOKEN', text: value, message: '', tag: 'store-token-test-2' });
  assert.equal(ctx.versions().length, 3);

  // The list, in pages, every page read. Each version cut down to id, number and tag.
  sent.length = 0;
  const listed = await client.listVersions(id, { perPage: 2 });
  assert.deepEqual(sent.map((call) => call.url.slice(call.url.indexOf('/versions'))), ['/versions?page=1&per_page=2', '/versions?page=2&per_page=2', '/versions?page=3&per_page=2']);
  assert.deepEqual(listed, [
    { id: ctx.versions()[2].id, number: 3, tag: 'store-token-test-2' },
    { id: ctx.versions()[1].id, number: 2, tag: 'store-token-test' },
    { id: ctx.versions()[0].id, number: 1, tag: 'build-1' },
  ]);
  assert.equal((await client.listVersions(id)).length, 3);
  await assert.rejects(client.listVersions(id, { perPage: 1, maxPages: 2 }), (error) => error instanceof CloudflareError && /did not end within 2 pages, more than this reads; nothing was changed/.test(error.message));
  // A Cloudflare that takes no notice of the page asked for and answers the
  // whole list each time: a page that repeats what was read is the end.
  const deaf = cutWhere(isVersionList, async (_send, input) => localOnlyFetch(String(input).replace(/\?.*$/, '?page=1&per_page=100'), { method: 'GET', headers: { authorization: `Bearer ${key}` } }));
  const same = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch: deaf.fetch, sleep: noWait }) });
  assert.deepEqual(await same.listVersions(id, { perPage: 2 }), listed);
  assert.equal(deaf.hits(), 2);
  assert.equal(holds(JSON.stringify(listed), value), false);
  // The same, with a version whose id cannot be read: it is known again by
  // its number and tag, so the list still ends at the page that repeats.
  const idGone = cutWhere(isVersionList, withResult((list) => list.map((version, i) => (i === 0 ? { ...version, id: 7 } : version))), { inner: deaf.fetch });
  const blurred = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch: idGone.fetch, sleep: noWait }) });
  assert.deepEqual(await blurred.listVersions(id, { perPage: 2 }), [{ ...listed[0], id: null }, listed[1], listed[2]]);
  assert.equal(idGone.hits(), 2);

  // A refusal that quotes the request does not show the value, and the call
  // is never sent a second time by itself.
  const echo = cutWhere(isSetSecret, async (_send, _input, init) => cloudflareSays(500, 10000, `Internal error near ${Buffer.from(init.body).toString('utf8')}`));
  const flaky = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch: echo.fetch, sleep: noWait }) });
  await assert.rejects(flaky.setSecret(id, { name: 'LEAD_STORE_TOKEN', text: value, message: '', tag: 'x' }), (error) => error instanceof CloudflareError && error.status === 500 && !holds(`${error.message}\n${error.stack}\n${JSON.stringify(error)}`, value) && /"text":"\[hidden\]"/.test(error.message));
  assert.equal(echo.hits(), 1);
  // An answer with no id for the new version is not taken for a yes.
  const noId = cutWhere(isSetSecret, async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const odd = createCloudflareClient({ accountId: ctx.settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env: { CLOUDFLARE_API_TOKEN: key }, fetch: noId.fetch, sleep: noWait }) });
  await assert.rejects(odd.setSecret(id, { name: 'LEAD_STORE_TOKEN', text: value, message: '', tag: 'x' }), /Cloudflare took the secret but returned no id for the new version/);
});

test('the fake\'s side of a secret: what it refuses', async (t) => {
  const ctx = await setUpStep(t);
  const { fake, key, settings } = ctx;
  const at = (worker, rest = '/versions/latest') => `${fake.apiBase}/accounts/${settings.accountId}/workers/workers/${worker}${rest}`;
  const call = async (url, { method = 'PATCH', type = 'application/merge-patch+json', body, auth = key } = {}) => {
    const response = await localOnlyFetch(url, { method, headers: { authorization: `Bearer ${auth}`, ...(type ? { 'content-type': type } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const json = await response.json();
    return [response.status, json.errors?.[0]?.code ?? null, json.result];
  };
  const secret = { env: { A_SECRET: { type: 'secret_text', text: 'a-made-up-value' } } };

  // No such Worker; a Worker with no version yet.
  assert.deepEqual((await call(at('no-such-worker'), { body: secret })).slice(0, 1), [404]);
  fake.addWorker('empty-worker');
  assert.deepEqual((await call(at('empty-worker'), { body: secret })).slice(0, 2), [400, 10222]);

  await ctx.publisher.publish(SAMPLE_SITE);
  const id = fake.inspect(NAME).id;
  // The key is needed, as for every call.
  assert.equal((await call(at(id), { body: secret, auth: madeUpKey() }))[0], 403);
  // The type the tool sends, and a body of env and annotations alone.
  assert.deepEqual((await call(at(id), { body: secret, type: 'application/json' })).slice(0, 2), [415, 10021]);
  assert.deepEqual((await call(at(id), { body: '{' })).slice(0, 2), [400, 10021]);
  for (const body of [
    {},
    { env: {} },
    { env: [] },
    { ...secret, bindings: [] },
    { env: { 'not a name': { type: 'secret_text', text: 'x' } } },
    { env: { A_SECRET: { type: 'plain_text', text: 'x' } } },
    { env: { A_SECRET: { type: 'secret_text', text: '' } } },
    { env: { A_SECRET: { type: 'secret_text', text: 'x', more: 1 } } },
    { env: { A_SECRET: 'x' } },
    { ...secret, annotations: { 'workers/other': 'x' } },
    { ...secret, annotations: { 'workers/tag': 'x'.repeat(101) } },
  ]) {
    assert.deepEqual((await call(at(id), { body })).slice(0, 2), [400, 10021], JSON.stringify(body));
  }
  assert.equal(ctx.versions().length, 1, 'a refused call makes no version');

  // Taken: a new version from the latest, every other binding as it was,
  // the value in no answer. null takes a secret out again.
  const [status, , result] = await call(at(NAME), { body: { ...secret, annotations: { 'workers/tag': 'a-tag' } } });
  assert.equal(status, 200);
  assert.deepEqual(result.bindings, [{ type: 'assets', name: 'ASSETS' }, { type: 'service', name: 'LEAD_STORE', service: STORE }, { type: 'secret_text', name: 'A_SECRET' }]);
  assert.deepEqual(result.annotations, { 'workers/tag': 'a-tag', 'workers/triggered_by': 'secret' });
  assert.equal(result.number, 2);
  const [, , without] = await call(at(id), { body: { env: { A_SECRET: null } } });
  assert.deepEqual(without.bindings, [{ type: 'assets', name: 'ASSETS' }, { type: 'service', name: 'LEAD_STORE', service: STORE }]);
  assert.equal(fake.inspect(NAME).deployments.length, 0);

  // The list: newest first, in pages, and no value in it.
  const list = async (query) => call(at(id, `/versions${query}`), { method: 'GET', type: null });
  assert.deepEqual((await list(''))[2].map((version) => version.number), [3, 2, 1]);
  assert.deepEqual((await list('?page=2&per_page=2'))[2].map((version) => version.number), [1]);
  assert.deepEqual((await list('?page=9&per_page=2'))[2], []);
  assert.equal(JSON.stringify((await list(''))[2]).includes('a-made-up-value'), false);
  for (const query of ['?page=0', '?per_page=101', '?per_page=x']) assert.deepEqual((await list(query)).slice(0, 2), [400, 10021], query);
  assert.equal(await readFile(join(ctx.stateDir, SITE, 'record.json'), 'utf8').then((text) => text.includes('a-made-up-value')), false);
});
