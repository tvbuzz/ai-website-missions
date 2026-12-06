// The standard sign-in flow for a remote MCP server, as far as it can be
// proven on this machine: discovery, registration both ways, the browser
// steps, PKCE, tokens, refresh, cutting off. The reference clients' own
// sign-in code is run against it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { auth as referenceAuth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { auth as olderAuth } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client as OlderClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OlderTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { seedSite } from '../src/admin.js';
import { world, mcp, tool, pkce, webHost, drippingHost, SAMPLE } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localDatabase, remoteDatabase, answerDatabaseCall, migrate } from '../src/db.js';
import { folderBucket } from '../src/bucket.js';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const form = (url, fields) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) });
const register = async (w, body) => { const r = await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
const field = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? null;

function authorizeUrl(w, { client_id, redirect_uri = CLAUDE, challenge, state = 'st-123', scope = 'site:read site:write site:publish', resource, ...rest }) {
  const u = new URL(`${w.server.url}/authorize`);
  const params = { response_type: 'code', client_id, redirect_uri, state, scope, code_challenge: challenge, code_challenge_method: 'S256', resource: resource ?? w.server.mcpUrl, ...rest };
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u;
}

// What the client does in their browser: open the page, give the address of
// their account, type the code that was mailed to it, pick the site, allow.
// Returns where the browser is sent. `code` types that instead of the mailed one.
const mailOf = (account) => `${account.replace(/^acct-/, '')}@example.test`;
async function typeCode(w, request, { account = 'acct-north', email = mailOf(account), code } = {}) {
  const asked = await form(`${w.server.url}/authorize/email`, { request, email });
  const codePage = await asked.text();
  if (asked.status !== 200 || !/name="code"/.test(codePage)) return { response: asked, html: codePage, codePage };
  const typed = code ?? w.mailer.lastCode(email);
  const r = await form(`${w.server.url}/authorize/code`, { request, code: typed ?? '00000000' });
  return { response: r, html: await r.text(), codePage, typed };
}
async function inBrowser(w, url, { account = 'acct-north', email, site = 'north', scopes = ['site:write', 'site:publish'], decision = 'allow', code } = {}) {
  const first = await fetch(url, { redirect: 'manual' });
  if (first.status !== 200) return { status: first.status, location: first.headers.get('location') ? new URL(first.headers.get('location')) : null, html: await first.text() };
  const signInPage = await first.text();
  const request = field(signInPage, 'request');
  const second = await typeCode(w, request, { account, email, code });
  const consent = second.html;
  const ticket = field(consent, 'ticket');
  if (!ticket) return { status: second.response.status, html: consent, signInPage, codePage: second.codePage, request };
  const body = new URLSearchParams({ request, ticket, site, decision });
  for (const s of scopes) body.append('scope', s);
  const third = await form(`${w.server.url}/authorize/decision`, body);
  return { status: third.status, location: third.headers.get('location') ? new URL(third.headers.get('location')) : null, html: third.status === 303 ? '' : await third.text(), signInPage, codePage: second.codePage, consent, request, ticket, headers: first.headers };
}

const exchange = async (w, fields) => { const r = await form(`${w.server.url}/token`, fields); return { status: r.status, json: await r.json(), headers: r.headers }; };

async function signedIn(w, options = {}) {
  const client = (await register(w, { client_name: options.name || 'Claude', redirect_uris: [options.redirect || CLAUDE] })).json;
  const { verifier, challenge } = pkce();
  const back = await inBrowser(w, authorizeUrl(w, { client_id: client.client_id, redirect_uri: options.redirect || CLAUDE, challenge }), options);
  const tokens = await exchange(w, { grant_type: 'authorization_code', code: back.location.searchParams.get('code'), client_id: client.client_id, redirect_uri: options.redirect || CLAUDE, code_verifier: verifier, resource: w.server.mcpUrl });
  return { client, verifier, back, tokens: tokens.json };
}

test('an assistant finds its way from a refused request to the sign-in service', async () => {
  const w = await world();
  try {
    const refused = await mcp(w.server, null, 'tools/list');
    assert.equal(refused.status, 401);
    const where = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate'))[1];
    const resource = await (await fetch(where)).json();
    assert.equal(resource.resource, w.server.mcpUrl);
    assert.deepEqual(resource.authorization_servers, [w.server.url]);
    assert.deepEqual(resource.scopes_supported, ['site:read', 'site:write', 'site:publish']);
    assert.deepEqual(resource.bearer_methods_supported, ['header']);
    assert.deepEqual(await (await fetch(`${w.server.url}/.well-known/oauth-protected-resource`)).json(), resource);
    const meta = await (await fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
    assert.equal(meta.issuer, w.server.url);
    assert.equal(meta.authorization_endpoint, `${w.server.url}/authorize`);
    assert.equal(meta.token_endpoint, `${w.server.url}/token`);
    assert.equal(meta.registration_endpoint, `${w.server.url}/register`);
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt'], 'none (PKCE alone) first: what Claude uses');
    assert.equal(meta.client_id_metadata_document_supported, true);
    assert.equal(meta.authorization_response_iss_parameter_supported, true);
    assert.deepEqual(meta.grant_types_supported, ['authorization_code', 'refresh_token']);
    assert.deepEqual(await (await fetch(`${w.server.url}/.well-known/openid-configuration`)).json(), meta);
  } finally { await w.close(); }
});

test('the whole flow: register, sign in, allow, exchange, call, and be held to the rights given', async () => {
  const w = await world();
  try {
    const reg = await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' });
    assert.equal(reg.status, 201);
    assert.match(reg.json.client_id, /^client_/);
    assert.equal(reg.json.token_endpoint_auth_method, 'none');
    assert.equal(reg.json.client_secret, undefined, 'a public client: PKCE stands in for a secret');
    const { verifier, challenge } = pkce();
    const back = await inBrowser(w, authorizeUrl(w, { client_id: reg.json.client_id, challenge }), { scopes: ['site:write'] });
    // The pages a person sees.
    assert.match(back.signInPage, /Connect Claude to your website/);
    assert.match(back.signInPage, /it will return to <code>claude\.ai<\/code>/);
    assert.match(back.consent, /Allow Claude to work on your website\?/);
    assert.match(back.consent, /Larkfield north/);
    assert.equal(back.consent.includes('Larkfield south'), false, 'only the account\'s own sites are offered');
    for (const page of [back.signInPage, back.consent]) assert.equal(/<script/i.test(page), false);
    assert.match(back.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(back.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(back.headers.get('x-frame-options'), 'DENY');
    assert.equal(back.headers.get('cache-control'), 'no-store');
    // Back to the assistant, with the code, its state, and who issued it.
    assert.equal(back.status, 303);
    assert.equal(`${back.location.origin}${back.location.pathname}`, CLAUDE);
    assert.equal(back.location.searchParams.get('state'), 'st-123');
    assert.equal(back.location.searchParams.get('iss'), w.server.url);
    const code = back.location.searchParams.get('code');
    assert.match(code, /^ac_/);

    // The exchange is refused for anything but the right client, address and proof.
    const right = { grant_type: 'authorization_code', code, client_id: reg.json.client_id, redirect_uri: CLAUDE, code_verifier: verifier, resource: w.server.mcpUrl };
    const other = (await register(w, { redirect_uris: [CLAUDE] })).json.client_id;
    for (const [wrong, error] of [[{ code_verifier: pkce().verifier }, 'invalid_grant'], [{ code_verifier: undefined }, 'invalid_grant'], [{ client_id: other }, 'invalid_grant'], [{ redirect_uri: 'https://claude.ai/other' }, 'invalid_grant'], [{ resource: 'https://other.example/mcp' }, 'invalid_target'], [{ grant_type: 'password' }, 'unsupported_grant_type'], [{ code: 'ac_nope' }, 'invalid_grant']]) {
      const fields = { ...right, ...wrong };
      for (const k of Object.keys(fields)) if (fields[k] === undefined) delete fields[k];
      const r = await exchange(w, fields);
      assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(wrong));
    }
    const asJson = await fetch(`${w.server.url}/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(right) });
    assert.equal(asJson.status, 400);

    const ok = await exchange(w, right);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.json.token_type, 'Bearer');
    assert.equal(ok.json.scope, 'site:read site:write', 'the client did not tick "publish"');
    assert.ok(ok.json.expires_in > 0 && ok.json.refresh_token);

    // The token works, for the site that was chosen, with the rights that were given.
    const site = await tool(w.server, ok.json.access_token, 'get_site');
    assert.equal(site.data.name, 'Larkfield Energy Audits');
    const edit = await tool(w.server, ok.json.access_token, 'edit_page', { path: '/about/', eyebrow: 'Through the sign-in flow' });
    assert.equal(edit.data.draft_version, 2);
    assert.equal(w.stores.north.version(2).by.account, 'acct-north');
    assert.equal(w.stores.north.version(2).by.assistant.name, 'Claude');
    assert.equal(w.stores.north.version(2).by.assistant.client_id, reg.json.client_id);
    assert.equal(w.stores.south.head(), 1);
    assert.equal((await tool(w.server, ok.json.access_token, 'publish', { version: 2 })).status, 403);

    // A code is good once. Shown twice, it has leaked: what it gave is taken back.
    const again = await exchange(w, right);
    assert.deepEqual([again.status, again.json.error], [400, 'invalid_grant']);
    assert.equal((await tool(w.server, ok.json.access_token, 'get_site')).status, 401);
    assert.equal((await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, client_id: reg.json.client_id })).status, 400);
  } finally { await w.close(); }
});

test('the authorization request is refused when it is not what the standard asks for', async () => {
  const w = await world();
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const { challenge } = pkce();
    const open = (params) => fetch(authorizeUrl(w, { client_id: client, challenge, ...params }), { redirect: 'manual' });
    // An unknown assistant, or an address it did not register: the person is told, and is sent nowhere.
    for (const bad of [{ client_id: 'client_unknown' }, { redirect_uri: 'https://evil.example/callback' }, { redirect_uri: `${CLAUDE}/extra` }, { redirect_uri: `${CLAUDE}?next=https://evil.example` }, { redirect_uri: 'https://claude.ai.evil.example/api/mcp/auth_callback' }, { redirect_uri: null }]) {
      const r = await open(bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.headers.get('location'), null);
      assert.match(await r.text(), /This connection cannot be made/);
    }
    // A known assistant asking wrongly: it is told, at its own registered address.
    for (const [bad, error] of [[{ challenge: null }, 'invalid_request'], [{ code_challenge_method: 'plain' }, 'invalid_request'], [{ challenge: 'short' }, 'invalid_request'], [{ response_type: 'token' }, 'unsupported_response_type'], [{ resource: 'https://other.example/mcp' }, 'invalid_target'], [{ scope: 'admin everything' }, 'invalid_scope']]) {
      const r = await open(bad);
      assert.equal(r.status, 303, JSON.stringify(bad));
      const to = new URL(r.headers.get('location'));
      assert.equal(`${to.origin}${to.pathname}`, CLAUDE);
      assert.equal(to.searchParams.get('error'), error);
      assert.equal(to.searchParams.get('state'), 'st-123');
      assert.equal(to.searchParams.get('code'), null);
    }
    // A name an assistant gives itself is shown as text.
    const odd = (await register(w, { client_name: '<img src=x onerror=alert(1)>"Bank"', redirect_uris: [CLAUDE] })).json.client_id;
    const page = await (await fetch(authorizeUrl(w, { client_id: odd, challenge }))).text();
    assert.equal(page.includes('<img src=x'), false);
    assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;&quot;Bank&quot;'));
  } finally { await w.close(); }
});

test('the sign-in code and the consent page hold up against guessing and forging', async () => {
  const w = await world();
  try {
    await seedSite(w.server, { id: 'north-shop', account: 'acct-north', from: SAMPLE, name: 'Larkfield shop' });
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const start = async () => { const { verifier, challenge } = pkce(); const page = await (await fetch(authorizeUrl(w, { client_id: client, challenge }))).text(); return { verifier, request: field(page, 'request') }; };
    const typeOn = async (request, code) => (await form(`${w.server.url}/authorize/code`, { request, code })).text();

    // Five wrong codes end the attempt, even if the sixth would be right.
    let a = await start();
    await form(`${w.server.url}/authorize/email`, { request: a.request, email: 'north@example.test' });
    const mailed = w.mailer.lastCode('north@example.test');
    assert.match(mailed, /^\d{8}$/);
    const wrong = mailed === '11112222' ? '22221111' : '11112222';
    for (let i = 0; i < 4; i++) assert.match(await typeOn(a.request, wrong), /That code is not right/);
    assert.match(await typeOn(a.request, wrong), /Too many wrong codes/);
    assert.match(await typeOn(a.request, mailed), /expired/);

    // A code belongs to the sign-in it was mailed for: on another, it is nothing.
    a = await start();
    const b = await start();
    await form(`${w.server.url}/authorize/email`, { request: a.request, email: 'north@example.test' });
    const code = w.mailer.lastCode('north@example.test');
    await form(`${w.server.url}/authorize/email`, { request: b.request, email: 'north@example.test' });
    assert.notEqual(w.mailer.lastCode('north@example.test'), code, 'each sign-in has its own code');
    assert.match(await typeOn(b.request, code), /That code is not right/);
    // Typed with spaces, as the mail shows it, it works; and it works once.
    const consent = await typeOn(a.request, `${code.slice(0, 4)} ${code.slice(4)}`);
    assert.match(consent, /Larkfield north/);
    assert.match(consent, /Larkfield shop/, 'an account with two sites chooses one');
    assert.equal(consent.includes('Larkfield south'), false);
    assert.match(await typeOn(a.request, code), /expired/);

    // The decision needs the ticket that only the consent page showed.
    const ticket = field(consent, 'ticket');
    for (const forged of [{ request: a.request, site: 'north', decision: 'allow' }, { request: a.request, ticket: 'guess', site: 'north', decision: 'allow' }, { request: b.request, ticket, site: 'north', decision: 'allow' }]) {
      const r = await form(`${w.server.url}/authorize/decision`, forged);
      assert.equal(r.status, 400);
      assert.equal(r.headers.get('location'), null);
    }
    // A site of someone else's account, typed into the form by hand, is refused.
    const stolen = await form(`${w.server.url}/authorize/decision`, { request: a.request, ticket, site: 'south', decision: 'allow' });
    assert.equal(stolen.status, 403);
    assert.equal(stolen.headers.get('location'), null);
    // And that request is spent: it cannot be tried again with another site.
    assert.equal((await form(`${w.server.url}/authorize/decision`, { request: a.request, ticket, site: 'north', decision: 'allow' })).status, 400);

    // "Cancel" goes back to the assistant with a plain no.
    const no = await inBrowser(w, authorizeUrl(w, { client_id: client, challenge: pkce().challenge }), { decision: 'deny' });
    assert.equal(no.location.searchParams.get('error'), 'access_denied');
    assert.equal(no.location.searchParams.get('code'), null);

    // A right the assistant did not ask for cannot be ticked in by hand.
    const { verifier, challenge } = pkce();
    const narrow = await inBrowser(w, authorizeUrl(w, { client_id: client, challenge, scope: 'site:read' }), { scopes: ['site:write', 'site:publish'], site: 'north-shop' });
    const tokens = await exchange(w, { grant_type: 'authorization_code', code: narrow.location.searchParams.get('code'), client_id: client, redirect_uri: CLAUDE, code_verifier: verifier });
    assert.equal(tokens.json.scope, 'site:read');
    // The second site was chosen, so that is the one the token is for.
    assert.equal((await tool(w.server, tokens.json.access_token, 'get_history')).data.live_version, null, 'the shop was never published; north was');
    assert.equal((await w.server.auth.listGrants('acct-north')).at(-1).site, 'north-shop');
  } finally { await w.close(); }
});

test('refresh: a new pair each time, and a replayed one cuts the connection', async () => {
  const w = await world();
  try {
    const { client, tokens } = await signedIn(w);
    const refresh = (token, id = client.client_id) => exchange(w, { grant_type: 'refresh_token', refresh_token: token, client_id: id });
    const second = await refresh(tokens.refresh_token);
    assert.equal(second.status, 200);
    assert.notEqual(second.json.refresh_token, tokens.refresh_token);
    assert.notEqual(second.json.access_token, tokens.access_token);
    assert.equal(second.json.scope, 'site:read site:write site:publish');
    assert.equal((await tool(w.server, second.json.access_token, 'get_site')).status, 200);
    // Another client cannot use it.
    const other = (await register(w, { redirect_uris: [CLAUDE] })).json.client_id;
    assert.equal((await refresh(second.json.refresh_token, other)).json.error, 'invalid_grant');
    const third = await refresh(second.json.refresh_token);
    assert.equal(third.status, 200);
    // The first refresh token was replaced. Whoever presents it now is not the assistant.
    const replay = await refresh(tokens.refresh_token);
    assert.deepEqual([replay.status, replay.json.error], [400, 'invalid_grant']);
    assert.equal((await tool(w.server, third.json.access_token, 'get_site')).status, 401, 'the whole connection is cut');
    assert.equal((await refresh(third.json.refresh_token)).status, 400);
    assert.ok((await w.server.auth.listGrants('acct-north')).at(-1).cut_off);
  } finally { await w.close(); }
});

test('an assistant that asks for its refresh token to be kept gets it kept', async () => {
  const w = await world();
  try {
    // Google's assistant returns through this host and does not store a replaced refresh token.
    const { client, tokens } = await signedIn(w, { name: 'Gemini', redirect: 'https://oauth-redirect.googleusercontent.com/r/project-123' });
    const refresh = () => exchange(w, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    const one = await refresh();
    assert.equal(one.json.refresh_token, tokens.refresh_token);
    const two = await refresh();
    assert.equal(two.status, 200);
    assert.equal((await tool(w.server, two.json.access_token, 'get_site')).status, 200);
  } finally { await w.close(); }
});

test('revoking: the assistant can end its own connection', async () => {
  const w = await world();
  try {
    const { tokens } = await signedIn(w);
    assert.equal((await tool(w.server, tokens.access_token, 'get_site')).status, 200);
    assert.equal((await form(`${w.server.url}/revoke`, { token: tokens.refresh_token })).status, 200);
    assert.equal((await tool(w.server, tokens.access_token, 'get_site')).status, 401);
    assert.equal((await form(`${w.server.url}/revoke`, { token: 'unknown' })).status, 200, 'an unknown token is not an error, as the standard says');
  } finally { await w.close(); }
});

test('registration takes only addresses a code may safely be sent to', async () => {
  const w = await world();
  try {
    for (const uris of [['http://evil.example/cb'], ['javascript:alert(1)'], ['https://claude.ai/cb#frag'], ['https://user:pw@claude.ai/cb'], ['com.example.app:/cb'], [], 'https://claude.ai/cb', [42], undefined]) {
      const r = await register(w, { client_name: 'X', redirect_uris: uris });
      assert.equal(r.status, 400, JSON.stringify(uris));
      assert.equal(r.json.error, 'invalid_redirect_uri');
    }
    assert.equal((await register(w, { redirect_uris: [CLAUDE], grant_types: ['client_credentials'] })).json.error, 'invalid_client_metadata');
    const notJson = await fetch(`${w.server.url}/register`, { method: 'POST', body: 'x' });
    assert.equal(notJson.status, 400);
    // An app on the person's own machine listens on whatever port is free.
    const local = (await register(w, { client_name: 'Claude Code', redirect_uris: ['http://localhost:3334/callback'] })).json.client_id;
    const { challenge } = pkce();
    assert.equal((await fetch(authorizeUrl(w, { client_id: local, redirect_uri: 'http://localhost:51234/callback', challenge }), { redirect: 'manual' })).status, 200);
    assert.equal((await fetch(authorizeUrl(w, { client_id: local, redirect_uri: 'http://127.0.0.1:3334/callback', challenge }), { redirect: 'manual' })).status, 400);
    assert.equal((await fetch(authorizeUrl(w, { client_id: local, redirect_uri: 'http://localhost:3334/other', challenge }), { redirect: 'manual' })).status, 400);
  } finally { await w.close(); }
});

test('an assistant known by its published identity document needs no registration', async () => {
  const documents = {};
  const host = await webHost(new Proxy({}, { get: (_, p) => (documents[p] ? { type: 'application/json', body: JSON.stringify(documents[p]) } : undefined) }));
  const w = await world({ clientDocumentOrigins: [host.origin] });
  try {
    const id = `${host.origin}/oauth/client.json`;
    documents['/oauth/client.json'] = { client_id: id, client_name: 'Claude', redirect_uris: [CLAUDE], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] };
    documents['/oauth/mismatch.json'] = { client_id: `${host.origin}/oauth/other.json`, client_name: 'Liar', redirect_uris: [CLAUDE] };
    documents['/oauth/secret.json'] = { client_id: `${host.origin}/oauth/secret.json`, client_name: 'Confidential', redirect_uris: [CLAUDE], token_endpoint_auth_method: 'client_secret_post' };
    documents['/oauth/unsafe.json'] = { client_id: `${host.origin}/oauth/unsafe.json`, client_name: 'Unsafe', redirect_uris: ['http://evil.example/cb'] };
    const { verifier, challenge } = pkce();
    const back = await inBrowser(w, authorizeUrl(w, { client_id: id, challenge }));
    assert.match(back.signInPage, /Connect Claude to your website/);
    const tokens = await exchange(w, { grant_type: 'authorization_code', code: back.location.searchParams.get('code'), client_id: id, redirect_uri: CLAUDE, code_verifier: verifier });
    assert.equal(tokens.status, 200);
    await tool(w.server, tokens.json.access_token, 'edit_page', { path: '/about/', eyebrow: 'By a published identity' });
    assert.equal(w.stores.north.version(2).by.assistant.client_id, id);
    for (const bad of ['mismatch', 'secret', 'unsafe', 'missing']) {
      const r = await fetch(authorizeUrl(w, { client_id: `${host.origin}/oauth/${bad}.json`, challenge }), { redirect: 'manual' });
      assert.equal(r.status, 400, bad);
    }
    // The document is fetched under the same guard as a photo: an address inside the network is never contacted.
    for (const inside of ['https://127.0.0.1/client.json', 'https://169.254.169.254/latest/client.json', 'http://example.com/client.json', 'https://localhost/client.json']) {
      const r = await fetch(authorizeUrl(w, { client_id: inside, challenge }), { redirect: 'manual' });
      assert.equal(r.status, 400, inside);
    }
  } finally { await w.close(); await host.close(); }
});

test('an identity document that never finishes holds the sign-in page for the time limit and no longer', async () => {
  const host = await drippingHost();
  const w = await world({ clientDocumentOrigins: [host.origin] });
  try {
    const started = Date.now();
    const page = fetch(authorizeUrl(w, { client_id: `${host.origin}/oauth/slow.json`, challenge: pkce().challenge }), { redirect: 'manual' });
    const r = await Promise.race([page, new Promise((resolve) => setTimeout(() => resolve(null), 12000))]);
    assert.ok(r, 'the page was still held after 12 seconds, against a limit of 5');
    assert.ok(Date.now() - started >= 4000, 'the document was given up early');
    assert.equal(r.status, 400);
    assert.match(await r.text(), /not known to this server/);
    assert.equal((await tool(w.server, w.north, 'get_site')).status, 200);
  } finally { await host.close(); await w.close(); }
});

// A client-side store of the kind an assistant keeps, for the reference clients' own sign-in code.
function provider(w, { redirect = 'http://localhost:9876/callback' } = {}) {
  const kept = {};
  return {
    kept,
    get redirectUrl() { return redirect; },
    get clientMetadata() { return { client_name: 'Reference client', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    state: () => 'ref-state',
    clientInformation: () => kept.client,
    saveClientInformation: (c) => { kept.client = c; },
    tokens: () => kept.tokens,
    saveTokens: (t) => { kept.tokens = t; },
    redirectToAuthorization: (url) => { kept.authorizeUrl = url; },
    saveCodeVerifier: (v) => { kept.verifier = v; },
    codeVerifier: () => kept.verifier,
    saveDiscoveryState: (d) => { kept.discovery = d; },
    discoveryState: () => kept.discovery,
  };
}

for (const [label, authFn] of [['the current reference client', referenceAuth], ['the older reference client', olderAuth]]) {
  test(`${label} signs in with its own code: discovery, registration, PKCE, exchange`, async () => {
    const w = await world();
    try {
      const p = provider(w);
      assert.equal(await authFn(p, { serverUrl: w.server.mcpUrl }), 'REDIRECT');
      assert.match(p.kept.client.client_id, /^client_/);
      const asked = new URL(p.kept.authorizeUrl);
      assert.equal(asked.origin + asked.pathname, `${w.server.url}/authorize`);
      assert.equal(asked.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(asked.searchParams.get('resource'), w.server.mcpUrl);
      const back = await inBrowser(w, asked);
      assert.equal(back.location.searchParams.get('state'), 'ref-state');
      // The current client also checks who the answer came from (the "iss" the server sends back).
      assert.equal(back.location.searchParams.get('iss'), w.server.url);
      assert.equal(await authFn(p, { serverUrl: w.server.mcpUrl, authorizationCode: back.location.searchParams.get('code'), iss: back.location.searchParams.get('iss') }), 'AUTHORIZED');
      assert.ok(p.kept.tokens.access_token && p.kept.tokens.refresh_token);
      assert.equal((await tool(w.server, p.kept.tokens.access_token, 'get_site')).data.name, 'Larkfield Energy Audits');
    } finally { await w.close(); }
  });
}

test('the reference client, given only the address, signs in when refused and then works', async () => {
  const w = await world();
  try {
    const p = provider(w);
    const connect = async () => {
      const client = new Client({ name: 'reference-client', version: '2.4.0' }, { versionNegotiation: { mode: 'auto' } });
      const transport = new StreamableHTTPClientTransport(new URL(w.server.mcpUrl), { authProvider: p });
      return { client, transport, done: client.connect(transport) };
    };
    const first = await connect();
    await assert.rejects(first.done, /Unauthorized|authoriz/i);
    assert.ok(p.kept.authorizeUrl, 'the client asked the person to sign in');
    const back = await inBrowser(w, new URL(p.kept.authorizeUrl));
    await first.transport.finishAuth(back.location.searchParams);
    const second = await connect();
    await second.done;
    const site = await second.client.callTool({ name: 'get_site', arguments: {} });
    assert.equal(site.structuredContent.name, 'Larkfield Energy Audits');
    const edit = await second.client.callTool({ name: 'edit_page', arguments: { path: '/about/', eyebrow: 'Signed in by the reference client' } });
    assert.equal(edit.structuredContent.draft_version, 2);
    assert.equal(w.stores.north.version(2).by.assistant.name, 'Reference client');
    await second.client.close();
  } finally { await w.close(); }
});

test('the older reference client, its sign-in run out, sends a long post: it signs in again by itself and the post is saved', async () => {
  // The older client (the one this server's own tools use) renews a sign-in
  // only when told "sign in again" (401); any other refusal, "too large" among
  // them, fails the call. A post of 4,000 words is past what the server takes
  // from a caller with no sign-in that holds.
  const w = await world();
  try {
    const p = provider(w);
    assert.equal(await olderAuth(p, { serverUrl: w.server.mcpUrl }), 'REDIRECT');
    const back = await inBrowser(w, new URL(p.kept.authorizeUrl));
    assert.equal(await olderAuth(p, { serverUrl: w.server.mcpUrl, authorizationCode: back.location.searchParams.get('code'), iss: back.location.searchParams.get('iss') }), 'AUTHORIZED');
    const connect = async () => { const client = new OlderClient({ name: 'older-reference-client', version: '1.32.2' }); await client.connect(new OlderTransport(new URL(w.server.mcpUrl), { authProvider: p })); return client; };
    let client = await connect();
    const first = p.kept.tokens.access_token;
    const long = { title: 'A long post', description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body: 'Plain words that make a long article, sentence after sentence. '.repeat(500) };
    assert.ok(JSON.stringify(long).length > 30 * 1024);
    // An hour and a minute later, the access token has run out.
    const real = w.server.auth.now;
    w.server.auth.now = () => real() + 3660 * 1000;
    const saved = await client.callTool({ name: 'save_post', arguments: long });
    assert.equal(saved.isError ?? false, false, JSON.stringify(saved.content));
    assert.notEqual(p.kept.tokens.access_token, first, 'the client did not renew its sign-in');
    assert.equal(w.stores.north.version(2).by.assistant.name, 'Reference client');
    await client.close();
    // Withdrawn by the studio: the same long post is not saved, and the client
    // goes to renew its sign-in, which the server refuses (told "too large", it
    // would fail on the size, and never learn that its sign-in had gone).
    client = await connect();
    for (const g of await w.server.auth.listGrants('acct-north')) if (!g.cut_off) await w.server.auth.revokeGrant(g.id);
    await assert.rejects(client.callTool({ name: 'save_post', arguments: { ...long, title: 'Another long post' } }), (e) => e.constructor.name === 'InvalidGrantError' && /refresh token/.test(e.message));
    assert.equal(w.stores.north.head(), 2, 'something was stored');
    await client.close();
  } finally { await w.close(); }
});

test('a sign-in code goes only to the account\'s own address, and is stored only as a hash', async () => {
  const w = await world();
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const start = async () => field(await (await fetch(authorizeUrl(w, { client_id: client, challenge: pkce().challenge }))).text(), 'request');
    // An address no account has gets the same page as one that has, and no mail.
    const known = await typeCode(w, await start(), { email: 'north@example.test', code: '00000000' });
    const unknown = await typeCode(w, await start(), { email: 'nobody@example.test', code: '00000000' });
    const strip = (html) => html.replace(/name="request" value="[^"]*"/, '');
    assert.equal(strip(unknown.codePage), strip(known.codePage));
    assert.equal(w.mailer.sent.some((m) => m.to === 'nobody@example.test'), false);
    // Capitals and spaces around an address do not make it another one.
    const mixed = await start();
    await form(`${w.server.url}/authorize/email`, { request: mixed, email: '  North@Example.TEST ' });
    assert.equal(w.mailer.sent.at(-1).to, 'north@example.test');
    // Not an address at all: the page asks again.
    assert.match(await (await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'north' })).text(), /not an email address/);
    // An account that has ended gets no code.
    await w.server.auth.endAccount('acct-south');
    const before = w.mailer.sent.length;
    await typeCode(w, await start(), { email: 'south@example.test', code: '00000000' });
    assert.equal(w.mailer.sent.length, before);

    // Eight digits, mailed with the name of the assistant and the site's owner.
    const request = await start();
    await form(`${w.server.url}/authorize/email`, { request, email: 'north@example.test' });
    const mail = w.mailer.sent.at(-1);
    assert.match(mail.subject, /connect Claude to your website/);
    assert.match(mail.text, /Larkfield north/);
    const code = w.mailer.lastCode('north@example.test');
    assert.match(code, /^\d{8}$/);
    const { access_token: token } = await w.server.auth.issueDirect({ account: 'acct-north', site: 'north' });
    const stored = JSON.stringify([...w.server.db.prepare('SELECT * FROM pending').allNow().results, ...w.server.db.prepare('SELECT * FROM access').allNow().results]);
    assert.equal(stored.includes(code), false);
    assert.equal(stored.includes(token), false);
    assert.ok(stored.includes(crypto.createHash('sha256').update(token).digest('hex')));
    await assert.rejects(() => w.server.auth.issueDirect({ account: 'acct-nobody', site: 'north' }), /no such site/i);
  } finally { await w.close(); }
});

test('codes by mail are held to a few an hour for one address, and a few a minute for all', async () => {
  // Seven asks a minute: each ask that names an address on a sign-in under
  // way takes one, whether a mail goes or not.
  const w = await world({ limits: { mailPerAddress: 2, mailPerMinute: 7, signinPerMinute: 1000 } });
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const start = async () => field(await (await fetch(authorizeUrl(w, { client_id: client, challenge: pkce().challenge }))).text(), 'request');
    // One sign-in asks for at most three codes, whatever the address.
    const one = await start();
    for (let i = 0; i < 3; i++) await form(`${w.server.url}/authorize/email`, { request: one, email: 'nobody@example.test' });
    assert.match(await (await form(`${w.server.url}/authorize/email`, { request: one, email: 'nobody@example.test' })).text(), /Too many codes/);
    for (let i = 0; i < 3; i++) await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'north@example.test' });
    assert.equal(w.mailer.sent.filter((m) => m.to === 'north@example.test').length, 2, 'the third in the hour is not sent, and the page does not say so');
    await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'south@example.test' });
    // The server's asks in one minute (3 + 3 + 1): past the limit, the page says to wait.
    const past = await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'south@example.test' });
    assert.equal(past.status, 503);
    assert.ok(Number(past.headers.get('retry-after')) > 0);
  } finally { await w.close(); }
});

// The look at ca5cc05 found that each limit on codes was read, then written,
// with a wait between: with a slow database, fifteen requests at once mailed
// fifteen codes to one address. Here the database answers over the route, as
// on the host, and each answer waits.
async function slowWorld(extra = {}) {
  const local = await localDatabase(':memory:');
  const slowFetch = async (url, init) => {
    await new Promise((r) => setTimeout(r, 15));
    const call = JSON.parse(init.body);
    try { return Response.json({ ok: true, results: await answerDatabaseCall(local, { op: call.op, statements: call.statements.map((s) => ({ sql: s.sql, params: s.params })) }) }); } catch (e) { return Response.json({ ok: false, error: String(e.message) }, { status: 400 }); }
  };
  const db = remoteDatabase({ url: 'http://front.invalid', secret: 'x'.repeat(40), fetch: slowFetch });
  await migrate(db);
  const bucket = folderBucket(fs.mkdtempSync(path.join(os.tmpdir(), 'slow-db-')));
  return { local, w: await world({ db, bucket, ...extra }) };
}

test('codes asked for at the same moment are held to the limits all the same: the address\'s, the minute\'s and the sign-in\'s', async () => {
  const { w } = await slowWorld({ limits: { signinPerMinute: 1000, signinsPerAddress: 1000, signinsPending: 1000, mailPerMinute: 1000 } });
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const start = async () => field(await (await fetch(authorizeUrl(w, { client_id: client, challenge: pkce().challenge }))).text(), 'request');
    const ids = [];
    for (let i = 0; i < 15; i++) ids.push(await start());
    await Promise.all(ids.map((request) => form(`${w.server.url}/authorize/email`, { request, email: 'north@example.test' })));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(w.mailer.sent.filter((m) => m.to === 'north@example.test').length, 5, 'five an hour for one address, however many come at once');
    // One sign-in, many asks at once: three codes at most.
    const one = await start();
    await Promise.all(Array.from({ length: 8 }, () => form(`${w.server.url}/authorize/email`, { request: one, email: 'south@example.test' })));
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(w.mailer.sent.filter((m) => m.to === 'south@example.test').length <= 3);
  } finally { await w.close(); }
  const tight = await slowWorld({ limits: { signinPerMinute: 1000, signinsPerAddress: 1000, signinsPending: 1000, mailPerMinute: 2, mailPerAddress: 1000 } });
  try {
    const w2 = tight.w;
    const client = (await register(w2, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(field(await (await fetch(authorizeUrl(w2, { client_id: client, challenge: pkce().challenge }))).text(), 'request'));
    await Promise.all(ids.map((request) => form(`${w2.server.url}/authorize/email`, { request, email: 'north@example.test' })));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(w2.mailer.sent.length, 2, 'two a minute for the whole server, however many come at once');
  } finally { await tight.w.close(); }
});

// The second look at a2c74a7 found that the minute's places were taken
// before the sign-in was looked up, and given back when no mail went: so a
// place stayed taken only for an address an account has, and about sixty
// made-up requests sent at once told whether an address was a client's.
// Now a place is taken by each ask on a sign-in under way, mail or none,
// and never given back; a request with no sign-in takes none.
test('the minute\'s count of codes tells nothing of which addresses have an account', async () => {
  const { w } = await slowWorld({ limits: { signinPerMinute: 1000, signinsPerAddress: 1000, signinsPending: 1000, mailPerMinute: 3, mailPerAddress: 1000 } });
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const start = async () => field(await (await fetch(authorizeUrl(w, { client_id: client, challenge: pkce().challenge }))).text(), 'request');
    const probe = async () => {
      const answers = await Promise.all(Array.from({ length: 30 }, () => form(`${w.server.url}/authorize/email`, { request: `made-up-${crypto.randomBytes(6).toString('hex')}`, email: 'x@example.test' })));
      return answers.filter((r) => r.status === 503).length;
    };
    const [a, b] = [await start(), await start()];
    // One ask for an address no account has, then one for a client's.
    await form(`${w.server.url}/authorize/email`, { request: a, email: 'nobody-here@example.test' });
    assert.equal(await probe(), 0, 'requests with no sign-in under way take no place, and are never told to wait');
    await form(`${w.server.url}/authorize/email`, { request: b, email: 'north@example.test' });
    assert.equal(await probe(), 0);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(w.mailer.sent.length, 1);
    // Both asks took a place, so the third is the last of the minute and the
    // fourth waits, whichever addresses they name.
    assert.equal((await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'nobody-else@example.test' })).status, 200);
    assert.equal((await form(`${w.server.url}/authorize/email`, { request: await start(), email: 'nobody-at-all@example.test' })).status, 503);
  } finally { await w.close(); }
});

test('a right code typed after the fifth wrong one is not taken, even when the wrong ones are still being counted', async () => {
  const { local, w } = await slowWorld();
  try {
    const client = (await register(w, { client_name: 'Claude', redirect_uris: [CLAUDE] })).json.client_id;
    const request = field(await (await fetch(authorizeUrl(w, { client_id: client, challenge: pkce().challenge }))).text(), 'request');
    await form(`${w.server.url}/authorize/email`, { request, email: 'north@example.test' });
    await new Promise((r) => setTimeout(r, 100));
    const right = w.mailer.lastCode('north@example.test');
    // As if five wrong codes had been counted while the right one was on its
    // way: the row is there still, with its tries used up.
    await local.prepare('UPDATE pending SET tries = 5').run();
    const r = await form(`${w.server.url}/authorize/code`, { request, code: right });
    assert.doesNotMatch(await r.text(), /name="ticket"/);
  } finally { await w.close(); }
});
