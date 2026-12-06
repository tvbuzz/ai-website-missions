// Each assistant's way in, played by a scripted client on this machine:
// ChatGPT (by its published identity document with a signed assertion, and by
// registering), the Gemini app (by registering, and with a client ID and secret
// typed in), Gemini Enterprise (a client ID and secret, HTTP Basic), and the
// Gemini CLI (registering, a return address on a free local port). Each one
// finds the sign-in from the server's address, signs in with the mailed code,
// gets a token, calls a tool, refreshes its token, and calls again.
//
// What each client sends is as its maker's documentation describes it (see
// docs/assistant-trial.md, "What each assistant asks of the server"). Where
// that documentation is silent (what ChatGPT's identity document holds, what
// the Gemini app sends when it registers), the test takes the form the
// standards give, and says so. Where the official MCP client library can
// play the client, it does: its sign-in code (auth), and its client and
// transport for the tool calls.
//
// Claude's way in is in auth.test.js and is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { auth as referenceAuth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createPrivateKeyJwtAuth } from '@modelcontextprotocol/sdk/client/auth-extensions.js';
import { Client as OlderClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OlderTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { world, tool, pkce } from './helpers.js';
import { ASSERTION_TYPE } from '../src/client-auth.js';
import { localDatabase, remoteDatabase, answerDatabaseCall, migrate } from '../src/db.js';
import { folderBucket } from '../src/bucket.js';

const CHATGPT_RETURN = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CHATGPT_DOCUMENT = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_KEYS = 'https://chatgpt.com/oauth/jwks.json';
const GEMINI_APP_RETURN = 'https://oauth-redirect.googleusercontent.com/r/site-control-trial';
const GEMINI_ENTERPRISE_RETURN = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

const form = (url, fields, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) });
const field = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? null;
const basic = (id, secret) => ({ authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}` });
const later = (w, seconds) => { const real = w.server.auth.now; w.server.auth.now = () => real() + seconds * 1000; return () => { w.server.auth.now = real; }; };

// The person's part, in the browser the assistant opened: the address of their
// account, the code from the mail, their site, Allow. Returns where the browser
// is sent back to, and the consent page.
async function inBrowser(w, url, { site = 'north', scopes = ['site:write', 'site:publish'] } = {}) {
  const first = await fetch(url, { redirect: 'manual' });
  assert.equal(first.status, 200, `the sign-in page did not open: ${first.status} ${await first.clone().text()}`);
  const request = field(await first.text(), 'request');
  const email = 'north@example.test';
  assert.equal((await form(`${w.server.url}/authorize/email`, { request, email })).status, 200);
  const consent = await (await form(`${w.server.url}/authorize/code`, { request, code: w.mailer.lastCode(email) })).text();
  const ticket = field(consent, 'ticket');
  assert.ok(ticket, 'the mailed code did not lead to the consent page');
  const body = new URLSearchParams({ request, ticket, site, decision: 'allow' });
  for (const s of scopes) body.append('scope', s);
  const back = await form(`${w.server.url}/authorize/decision`, body);
  assert.equal(back.status, 303);
  return { location: new URL(back.headers.get('location')), consent };
}

// What an assistant keeps between steps, for the library's sign-in code.
function keeper({ redirect, metadata, documentUrl, information, addClientAuthentication }) {
  const kept = { client: information };
  return {
    kept,
    get redirectUrl() { return redirect; },
    get clientMetadata() { return metadata; },
    ...(documentUrl ? { clientMetadataUrl: documentUrl } : {}),
    ...(addClientAuthentication ? { addClientAuthentication } : {}),
    state: () => 'assistant-state',
    clientInformation: () => kept.client,
    saveClientInformation: (c) => { kept.client = c; },
    tokens: () => kept.tokens,
    saveTokens: (t) => { kept.tokens = t; },
    redirectToAuthorization: (u) => { kept.authorizeUrl = u; },
    saveCodeVerifier: (v) => { kept.verifier = v; },
    codeVerifier: () => kept.verifier,
    saveDiscoveryState: (d) => { kept.discovery = d; },
    discoveryState: () => kept.discovery,
  };
}

// The library's whole sign-in: discovery, the client's way of being known,
// the browser, the exchange. Returns the authorize address it asked for.
async function signIn(w, provider, browserOptions) {
  assert.equal(await referenceAuth(provider, { serverUrl: w.server.mcpUrl }), 'REDIRECT');
  const asked = new URL(provider.kept.authorizeUrl);
  const { location, consent } = await inBrowser(w, asked, browserOptions);
  assert.equal(location.searchParams.get('iss'), w.server.url);
  assert.equal(location.searchParams.get('state'), 'assistant-state');
  assert.equal(await referenceAuth(provider, { serverUrl: w.server.mcpUrl, authorizationCode: location.searchParams.get('code'), iss: location.searchParams.get('iss') }), 'AUTHORIZED');
  assert.ok(provider.kept.tokens.access_token && provider.kept.tokens.refresh_token);
  return { asked, location, consent };
}

// A tool call through the library's current client, signed in by `provider`.
async function call(w, provider, name, args = {}) {
  const client = new Client({ name: 'assistant', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(w.server.mcpUrl), { authProvider: provider }));
  try { return await client.callTool({ name, arguments: args }); } finally { await client.close(); }
}

// A tool call as the Gemini products make it: Streamable HTTP, the protocol of
// 2025 (initialize), no newer than 2025-11-25, a bearer token in a header.
async function call2025(w, token, name, args = {}) {
  const client = new OlderClient({ name: 'Google', version: '1.0.0' });
  const transport = new OlderTransport(new URL(w.server.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${token}`, 'user-agent': 'Google' } } });
  await client.connect(transport);
  try {
    assert.equal(transport.protocolVersion, '2025-11-25', 'the newest version Google takes');
    return await client.callTool({ name, arguments: args });
  } finally { await client.close(); }
}

const exchange = async (w, fields, headers) => { const r = await form(`${w.server.url}/token`, fields, headers); return { status: r.status, json: await r.json(), headers: r.headers }; };

// ---- ChatGPT --------------------------------------------------------------------------

// OpenAI's page on authentication for apps: ChatGPT prefers to be known by its
// identity document, https://chatgpt.com/oauth/client.json, and proves itself
// with none (PKCE alone) or private_key_jwt, its keys at /oauth/jwks.json. The
// document itself could not be read from here, so its contents below are the
// standard's form with the addresses OpenAI's page gives, made up for the test;
// the key is the test's own.
function chatgptDocuments({ alg = 'ES256' } = {}) {
  const pair = alg === 'ES256' ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'chatgpt-test-1', use: 'sig', alg };
  const documents = {
    [CHATGPT_DOCUMENT]: { client_id: CHATGPT_DOCUMENT, client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt', jwks_uri: CHATGPT_KEYS },
    [CHATGPT_KEYS]: { keys: [jwk] },
  };
  const fetched = [];
  const fetchDocument = async (url) => { fetched.push(url); if (!documents[url]) throw new Error('not found'); return structuredClone(documents[url]); };
  return { documents, fetched, fetchDocument, privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), pair, jwk };
}

// An assertion made by hand, for the refusals: claims and signing key as given.
function assertion({ privateKey, alg = 'ES256', kid = 'chatgpt-test-1', claims }) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${enc({ alg, typ: 'JWT', kid })}.${enc(claims)}`;
  const sig = crypto.sign('sha256', Buffer.from(data), alg === 'ES256' ? { key: privateKey, dsaEncoding: 'ieee-p1363' } : privateKey);
  return `${data}.${sig.toString('base64url')}`;
}

test('ChatGPT, known by its identity document, proves itself with a signed assertion: sign in, call, refresh, call', async () => {
  const docs = chatgptDocuments();
  const w = await world({ fetchDocument: docs.fetchDocument });
  try {
    const meta = await (await fetch(`${w.server.url}/.well-known/oauth-authorization-server`)).json();
    assert.equal(meta.client_id_metadata_document_supported, true);
    assert.ok(meta.token_endpoint_auth_methods_supported.includes('private_key_jwt'));
    assert.ok(meta.token_endpoint_auth_signing_alg_values_supported.includes('ES256'));
    assert.equal(meta.authorization_response_iss_parameter_supported, true, 'so ChatGPT returns to its fixed address');

    const provider = keeper({
      redirect: CHATGPT_RETURN, documentUrl: CHATGPT_DOCUMENT,
      metadata: { client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt' },
      addClientAuthentication: createPrivateKeyJwtAuth({ issuer: CHATGPT_DOCUMENT, subject: CHATGPT_DOCUMENT, privateKey: docs.privateKey, alg: 'ES256' }),
    });
    const { asked, consent } = await signIn(w, provider);
    assert.equal(asked.searchParams.get('client_id'), CHATGPT_DOCUMENT, 'no registration: the document is its identity');
    assert.equal(asked.searchParams.get('resource'), w.server.mcpUrl);
    assert.match(consent, /Allow ChatGPT to work on your website\?/);
    assert.deepEqual(docs.fetched, [CHATGPT_DOCUMENT, CHATGPT_KEYS], 'the document at sign-in, its keys at the exchange');

    const site = await call(w, provider, 'get_site');
    assert.equal(site.structuredContent.name, 'Larkfield Energy Audits');
    const edit = await call(w, provider, 'edit_page', { path: '/about/', eyebrow: 'Changed from ChatGPT' });
    assert.equal(edit.structuredContent.draft_version, 2);
    assert.equal(w.stores.north.version(2).by.assistant.client_id, CHATGPT_DOCUMENT);

    // The access token has gone (the server's clock is left alone here: the
    // library signs its assertion by the real one). Told "sign in again", the
    // library refreshes, proving itself again with a new assertion.
    const first = provider.kept.tokens;
    await w.server.db.prepare('DELETE FROM access').run();
    const again = await call(w, provider, 'get_site');
    assert.equal(again.structuredContent.name, 'Larkfield Energy Audits');
    assert.notEqual(provider.kept.tokens.access_token, first.access_token);
    assert.equal(provider.kept.tokens.refresh_token, first.refresh_token, 'a client that proves itself keeps its refresh token');
  } finally { await w.close(); }
});

test('ChatGPT\'s assertion is refused when it is missing, copied, made out to another server, too long-lived or signed by another key', async () => {
  const docs = chatgptDocuments();
  const w = await world({ fetchDocument: docs.fetchDocument });
  try {
    const { verifier, challenge } = pkce();
    const u = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: CHATGPT_DOCUMENT, redirect_uri: CHATGPT_RETURN, state: 's', code_challenge: challenge, code_challenge_method: 'S256', resource: w.server.mcpUrl, scope: 'site:read site:write' })) u.searchParams.set(k, v);
    const { location } = await inBrowser(w, u);
    const code = location.searchParams.get('code');
    const now = Math.floor(Date.now() / 1000);
    const claims = (over = {}) => ({ iss: CHATGPT_DOCUMENT, sub: CHATGPT_DOCUMENT, aud: `${w.server.url}/token`, iat: now, exp: now + 300, jti: crypto.randomUUID(), ...over });
    const base = { grant_type: 'authorization_code', code, client_id: CHATGPT_DOCUMENT, redirect_uri: CHATGPT_RETURN, code_verifier: verifier, resource: w.server.mcpUrl };
    const tryWith = (extra) => exchange(w, { ...base, ...extra });
    const signed = (c, key = docs.privateKey) => ({ client_assertion_type: ASSERTION_TYPE, client_assertion: assertion({ privateKey: key, claims: c }) });
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    for (const [what, extra] of [
      ['no assertion', {}],
      ['the wrong type', { ...signed(claims()), client_assertion_type: 'urn:other' }],
      ['another server', signed(claims({ aud: 'https://other.example/token' }))],
      ['from another client', signed(claims({ iss: 'https://evil.example/client.json', sub: 'https://evil.example/client.json' }))],
      ['run out', signed(claims({ exp: now - 600 }))],
      ['a day long', signed(claims({ exp: now + 86400 }))],
      ['no jti', signed(claims({ jti: undefined }))],
      ['another key', signed(claims(), other)],
      ['a secret instead', { client_secret: 'guess' }],
    ]) {
      const r = await tryWith(extra);
      assert.deepEqual([r.status, r.json.error], [401, 'invalid_client'], what);
    }
    // Made out to this server and another besides: one of them could have asked for it.
    const two = await tryWith(signed(claims({ aud: [w.server.url, 'https://other.example'] })));
    assert.deepEqual([two.status, two.json.error], [401, 'invalid_client']);
    // An unsigned token ("alg": "none") is no assertion.
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = await tryWith({ client_assertion_type: ASSERTION_TYPE, client_assertion: `${enc({ alg: 'none' })}.${enc(claims())}.` });
    assert.deepEqual([none.status, none.json.error], [401, 'invalid_client']);
    // The code still holds after those refusals: the right assertion gets the tokens.
    const right = signed(claims());
    const ok = await tryWith(right);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    // The same assertion shown again is refused, whatever it comes with.
    const copied = await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, client_id: CHATGPT_DOCUMENT, ...right });
    assert.deepEqual([copied.status, copied.json.error], [401, 'invalid_client']);
    // A refresh without the assertion is refused; with a fresh one it works.
    assert.equal((await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, client_id: CHATGPT_DOCUMENT })).status, 401);
    const fresh = await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, ...signed(claims()) });
    assert.equal(fresh.status, 200, 'the client named by the assertion alone');
    assert.equal((await tool(w.server, fresh.json.access_token, 'get_site')).status, 200);
  } finally { await w.close(); }
});

test('ChatGPT\'s new key is read when an assertion no longer matches the one kept', async () => {
  const docs = chatgptDocuments({ alg: 'RS256' });
  const w = await world({ fetchDocument: docs.fetchDocument });
  try {
    const provider = keeper({ redirect: CHATGPT_RETURN, documentUrl: CHATGPT_DOCUMENT, metadata: { client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN] }, addClientAuthentication: createPrivateKeyJwtAuth({ issuer: CHATGPT_DOCUMENT, subject: CHATGPT_DOCUMENT, privateKey: docs.privateKey, alg: 'RS256' }) });
    await signIn(w, provider);
    // ChatGPT changes its key. Ten minutes on, its next refresh is signed by the new one.
    const next = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    docs.documents[CHATGPT_KEYS] = { keys: [{ ...next.publicKey.export({ format: 'jwk' }), kid: 'chatgpt-test-2', use: 'sig', alg: 'RS256' }] };
    const back = later(w, 600);
    const r = await exchange(w, { grant_type: 'refresh_token', refresh_token: provider.kept.tokens.refresh_token, client_id: CHATGPT_DOCUMENT, client_assertion_type: ASSERTION_TYPE, client_assertion: assertion({ privateKey: next.privateKey, alg: 'RS256', kid: 'chatgpt-test-2', claims: { iss: CHATGPT_DOCUMENT, sub: CHATGPT_DOCUMENT, aud: w.server.url, exp: Math.floor(w.server.auth.now() / 1000) + 120, jti: 'k2-1' } }) });
    back();
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(docs.fetched.filter((u) => u === CHATGPT_KEYS).length, 2);
  } finally { await w.close(); }
});

test('ChatGPT by registration, the other way its builder may choose: a public client, its refresh token replaced each time', async () => {
  const w = await world();
  try {
    const provider = keeper({ redirect: CHATGPT_RETURN, metadata: { client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } });
    // ChatGPT asks for the OpenID scopes a server offers; this one offers none,
    // and a client that asks for them alone is offered every right.
    const { asked, consent } = await signIn(w, provider);
    assert.match(provider.kept.client.client_id, /^client_/);
    assert.equal(provider.kept.client.client_secret, undefined);
    assert.equal(asked.searchParams.get('code_challenge_method'), 'S256');
    assert.match(consent, /Publish: make a checked draft public/);
    assert.equal((await call(w, provider, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    const first = provider.kept.tokens;
    const back = later(w, 3660);
    await call(w, provider, 'get_site');
    back();
    assert.notEqual(provider.kept.tokens.refresh_token, first.refresh_token, 'a public client\'s refresh token is replaced, as the specification asks');
    // OpenID scopes alone are taken as no scope; a made-up right alone is not.
    const { challenge } = pkce();
    const page = (scope) => { const u = new URL(`${w.server.url}/authorize`); for (const [k, v] of Object.entries({ response_type: 'code', client_id: provider.kept.client.client_id, redirect_uri: CHATGPT_RETURN, code_challenge: challenge, code_challenge_method: 'S256', scope })) u.searchParams.set(k, v); return fetch(u, { redirect: 'manual' }); };
    assert.equal((await page('openid email profile')).status, 200);
    const refused = await page('admin');
    assert.equal(refused.status, 303);
    assert.equal(new URL(refused.headers.get('location')).searchParams.get('error'), 'invalid_scope');
  } finally { await w.close(); }
});

// ---- the Gemini app (connected apps) ------------------------------------------------------

test('the Gemini app finds the sign-in by every address Google tries, registers, and keeps its refresh token', async () => {
  const w = await world();
  try {
    // Google's guide: it tries the authorization server's metadata at
    // /.well-known/oauth-authorization-server, then openid-configuration,
    // with path variants, and takes the first that answers at all.
    const meta = await (await fetch(`${w.server.url}/.well-known/oauth-authorization-server`)).json();
    for (const p of ['/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration/mcp', '/mcp/.well-known/openid-configuration', '/.well-known/openid-configuration']) {
      const r = await fetch(`${w.server.url}${p}`);
      assert.equal(r.status, 200, p);
      assert.deepEqual(await r.json(), meta, p);
    }
    assert.deepEqual(meta.response_types_supported, ['code']);
    assert.ok(meta.registration_endpoint && meta.authorization_endpoint && meta.token_endpoint && meta.revocation_endpoint);
    const prm = await (await fetch(`${w.server.url}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prm.resource, w.server.mcpUrl, 'the token\'s audience is the exact address');

    // What the Gemini app sends when it registers is not documented; this is
    // the standard's form, asking for a secret, as a server-side client may.
    const provider = keeper({ redirect: GEMINI_APP_RETURN, metadata: { client_name: 'Gemini', redirect_uris: [GEMINI_APP_RETURN], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic' } });
    await signIn(w, provider);
    assert.match(provider.kept.client.client_secret, /^cs_/);
    assert.equal(provider.kept.client.token_endpoint_auth_method, 'client_secret_basic');
    const first = provider.kept.tokens;
    const site = await call2025(w, first.access_token, 'get_site');
    assert.equal(site.structuredContent.name, 'Larkfield Energy Audits');

    // Google: "avoid rotating the Refresh Token". The same one comes back, twice, with a later end.
    const refresh = () => exchange(w, { grant_type: 'refresh_token', refresh_token: first.refresh_token }, basic(provider.kept.client.client_id, provider.kept.client.client_secret));
    const one = await refresh();
    const two = await refresh();
    assert.deepEqual([one.status, two.status], [200, 200]);
    assert.equal(one.json.refresh_token, first.refresh_token);
    assert.equal(two.json.refresh_token, first.refresh_token);
    assert.equal((await call2025(w, two.json.access_token, 'get_history')).isError ?? false, false);
    // The secret is needed: without it, or with another, no token.
    const without = await exchange(w, { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: provider.kept.client.client_id });
    assert.deepEqual([without.status, without.json.error], [401, 'invalid_client']);
    const wrong = await exchange(w, { grant_type: 'refresh_token', refresh_token: first.refresh_token }, basic(provider.kept.client.client_id, 'cs_wrong'));
    assert.deepEqual([wrong.status, wrong.json.error], [401, 'invalid_client']);
    assert.match(wrong.headers.get('www-authenticate'), /^Basic/);

    // Disconnecting in the app calls the revocation endpoint.
    assert.equal((await form(`${w.server.url}/revoke`, { token: first.refresh_token }, basic(provider.kept.client.client_id, provider.kept.client.client_secret))).status, 200);
    assert.equal((await tool(w.server, two.json.access_token, 'get_site')).status, 401);
  } finally { await w.close(); }
});

test('the Gemini app with a client ID and secret typed in, from a client the studio made', async () => {
  const w = await world();
  try {
    const made = await w.server.auth.registerStatic({ name: 'Gemini', redirect_uris: [GEMINI_APP_RETURN, 'https://oauth-redirect.googleusercontent.com/a/site-control-trial'], method: 'client_secret_post' });
    assert.match(made.client_secret, /^cs_/);
    // No registration: the library uses the ID and secret it was given, and the
    // method the server lists first for a client with a secret (Basic); the
    // server takes the secret either way.
    const provider = keeper({ redirect: GEMINI_APP_RETURN, metadata: { client_name: 'Gemini', redirect_uris: [GEMINI_APP_RETURN] }, information: { client_id: made.client_id, client_secret: made.client_secret } });
    await signIn(w, provider);
    assert.equal(provider.kept.client.client_id, made.client_id);
    assert.equal((await call2025(w, provider.kept.tokens.access_token, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    const r = await exchange(w, { grant_type: 'refresh_token', refresh_token: provider.kept.tokens.refresh_token, client_id: made.client_id, client_secret: made.client_secret });
    assert.equal(r.status, 200);
    assert.equal(r.json.refresh_token, provider.kept.tokens.refresh_token);
    // A day on, the studio's client is still there though it was used once only.
    const back = later(w, 2 * 86400);
    await w.server.auth.register({ client_name: 'Someone else', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
    assert.ok(await w.server.auth.client(made.client_id));
    back();
  } finally { await w.close(); }
});

// ---- Gemini Enterprise ---------------------------------------------------------------------

test('Gemini Enterprise: a client ID and secret by HTTP Basic, PKCE ticked, offline_access, its own return address', async () => {
  const w = await world();
  try {
    const made = await w.server.auth.registerStatic({ name: 'Gemini Enterprise', redirect_uris: [GEMINI_ENTERPRISE_RETURN] });
    // Google's set-up page: the scopes are typed in, space-separated; a refresh
    // token is asked for by offline_access, or access_type=offline&prompt=consent.
    const { verifier, challenge } = pkce();
    const u = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: made.client_id, redirect_uri: GEMINI_ENTERPRISE_RETURN, state: 'ge-1', scope: 'site:read site:write site:publish offline_access', access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    const { location, consent } = await inBrowser(w, u);
    assert.match(consent, /Allow Gemini Enterprise to work on your website\?/);
    assert.equal(`${location.origin}${location.pathname}`, GEMINI_ENTERPRISE_RETURN);
    const code = location.searchParams.get('code');
    const fields = { grant_type: 'authorization_code', code, redirect_uri: GEMINI_ENTERPRISE_RETURN, code_verifier: verifier };
    const wrong = await exchange(w, fields, basic(made.client_id, 'cs_not-it'));
    assert.deepEqual([wrong.status, wrong.json.error], [401, 'invalid_client']);
    const ok = await exchange(w, fields, basic(made.client_id, made.client_secret));
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.scope, 'site:read site:write site:publish');
    assert.ok(ok.json.refresh_token);
    assert.equal((await call2025(w, ok.json.access_token, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    const back = later(w, 3660);
    assert.equal((await tool(w.server, ok.json.access_token, 'get_site')).status, 401, 'run out');
    const renewed = await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token }, basic(made.client_id, made.client_secret));
    back();
    assert.equal(renewed.status, 200);
    assert.equal(renewed.json.refresh_token, ok.json.refresh_token, 'Google\'s return address: kept');
    assert.equal((await call2025(w, renewed.json.access_token, 'get_history')).isError ?? false, false);
    // Basic and the form together, or the id named two ways, is not one client.
    assert.equal((await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, client_secret: made.client_secret }, basic(made.client_id, made.client_secret))).status, 400);
    assert.equal((await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token, client_id: 'client_other' }, basic(made.client_id, made.client_secret))).status, 400);
  } finally { await w.close(); }
});

// ---- the Gemini CLI ---------------------------------------------------------------------------

test('the Gemini CLI: discovery from the refusal, registration as a public client, a free local port, refresh', async () => {
  const w = await world();
  try {
    // Its code reads resource_metadata from the 401, holds the resource to the
    // server's address exactly, and the endpoints to the issuer's origin.
    const refused = await fetch(w.server.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gemini-cli', version: '1' } } }) });
    assert.equal(refused.status, 401);
    const prm = await (await fetch(/resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate'))[1])).json();
    assert.equal(prm.resource, w.server.mcpUrl);
    const meta = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
    for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) assert.equal(new URL(meta[k]).origin, new URL(meta.issuer).origin, k);

    const port = 40000 + crypto.randomInt(20000);
    const redirect = `http://localhost:${port}/oauth/callback`;
    const provider = keeper({ redirect, metadata: { client_name: 'Gemini CLI MCP Client', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' } });
    const { asked } = await signIn(w, provider);
    assert.equal(asked.searchParams.get('redirect_uri'), redirect);
    assert.equal(asked.searchParams.get('resource'), w.server.mcpUrl);
    assert.equal(provider.kept.client.client_secret, undefined);
    assert.equal((await call(w, provider, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    const first = provider.kept.tokens;
    const back = later(w, 3660);
    await call(w, provider, 'get_site');
    back();
    assert.notEqual(provider.kept.tokens.access_token, first.access_token);
  } finally { await w.close(); }
});

// ---- on the hosted database -------------------------------------------------------------------

// Where site control is hosted, every statement goes to D1 through the front's
// database route, which takes only the server's own kinds of statement. Here
// a stand-in front answers that route on this machine. The studio makes Gemini
// Enterprise's client with the command line, as on the host; Gemini Enterprise
// and ChatGPT then sign in, and every statement of theirs passes the route.
test('on the hosted database: the studio\'s client by the command line, then Gemini Enterprise and ChatGPT sign in', async () => {
  const local = await localDatabase(':memory:');
  const secret = 'f'.repeat(48);
  const refused = [];
  const front = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (req.url !== '/_internal/db' || req.headers.authorization !== `Bearer ${secret}`) { res.writeHead(404).end(); return; }
    const call = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    try { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, results: await answerDatabaseCall(local, call) })); } catch (e) { refused.push(String(e.message)); res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: String(e.message) })); }
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const frontUrl = `http://127.0.0.1:${front.address().port}`;
  const db = remoteDatabase({ url: frontUrl, secret });
  await migrate(db);
  const docs = chatgptDocuments();
  const bucketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hosted-db-'));
  const w = await world({ db, bucket: folderBucket(bucketDir), fetchDocument: docs.fetchDocument });
  try {
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'token.js');
    const out = await new Promise((resolve, reject) => execFile(process.execPath, [bin, 'client', '--hosted', '--url', 'https://site-control.example', '--name', 'Gemini Enterprise', '--redirect', GEMINI_ENTERPRISE_RETURN], { env: { ...process.env, INTERNAL_URL: frontUrl, INTERNAL_SECRET: secret } }, (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(stdout))));
    const made = JSON.parse(out);
    assert.match(made.client_secret, /^cs_/);

    const { verifier, challenge } = pkce();
    const u = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: made.client_id, redirect_uri: GEMINI_ENTERPRISE_RETURN, state: 'ge', scope: 'site:read site:write offline_access', code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    const { location } = await inBrowser(w, u);
    const ok = await exchange(w, { grant_type: 'authorization_code', code: location.searchParams.get('code'), redirect_uri: GEMINI_ENTERPRISE_RETURN, code_verifier: verifier }, basic(made.client_id, made.client_secret));
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal((await call2025(w, ok.json.access_token, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    const renewed = await exchange(w, { grant_type: 'refresh_token', refresh_token: ok.json.refresh_token }, basic(made.client_id, made.client_secret));
    assert.equal(renewed.json.refresh_token, ok.json.refresh_token);

    const provider = keeper({ redirect: CHATGPT_RETURN, documentUrl: CHATGPT_DOCUMENT, metadata: { client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN] }, addClientAuthentication: createPrivateKeyJwtAuth({ issuer: CHATGPT_DOCUMENT, subject: CHATGPT_DOCUMENT, privateKey: docs.privateKey, alg: 'ES256' }) });
    await signIn(w, provider);
    assert.equal((await call(w, provider, 'get_site')).structuredContent.name, 'Larkfield Energy Audits');
    await w.server.db.prepare('DELETE FROM access').run();
    assert.equal((await call(w, provider, 'get_history')).isError ?? false, false);
    // The sweep of spent assertions and orphaned client records runs on the route too.
    const back = later(w, 2 * 86400);
    await w.server.auth.register({ client_name: 'Someone else', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
    const { challenge: c2 } = pkce();
    const u2 = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: made.client_id, redirect_uri: GEMINI_ENTERPRISE_RETURN, code_challenge: c2, code_challenge_method: 'S256' })) u2.searchParams.set(k, v);
    assert.equal((await fetch(u2, { redirect: 'manual' })).status, 200);
    back();
    assert.deepEqual(refused, [], 'every statement passed the front\'s route');
  } finally { await w.close(); await new Promise((r) => front.close(r)); fs.rmSync(bucketDir, { recursive: true, force: true }); }
});

test('a client is held to its own way of proving itself: a record let go is not a public client, a public client sends no proof, and a changed identity document counts at the next refresh', async () => {
  const docs = chatgptDocuments();
  // ChatGPT's keys given in the document itself this time, not at an address.
  docs.documents[CHATGPT_DOCUMENT] = { ...docs.documents[CHATGPT_DOCUMENT], jwks: { keys: [docs.jwk] } };
  delete docs.documents[CHATGPT_DOCUMENT].jwks_uri;
  const w = await world({ fetchDocument: docs.fetchDocument });
  try {
    // A client that registered with a secret, its record let go between sign-in and exchange.
    const reg = await (await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Confidential', redirect_uris: [GEMINI_APP_RETURN], token_endpoint_auth_method: 'client_secret_post' }) })).json();
    const { verifier, challenge } = pkce();
    const u = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: GEMINI_APP_RETURN, code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    const { location } = await inBrowser(w, u);
    await w.server.db.prepare('DELETE FROM clients WHERE client_id = ?').bind(reg.client_id).run();
    await w.server.db.prepare('DELETE FROM client_auth WHERE client_id = ?').bind(reg.client_id).run();
    const gone = await exchange(w, { grant_type: 'authorization_code', code: location.searchParams.get('code'), client_id: reg.client_id, redirect_uri: GEMINI_APP_RETURN, code_verifier: verifier });
    assert.deepEqual([gone.status, gone.json.error], [401, 'invalid_client'], 'not taken as a public client');

    // A public client that sends a secret or an assertion is told it is wrong.
    const pub = await (await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Public', redirect_uris: [CHATGPT_RETURN] }) })).json();
    for (const extra of [{ client_secret: 'made-up' }, { client_assertion_type: ASSERTION_TYPE, client_assertion: 'a.b.c' }]) {
      const r = await exchange(w, { grant_type: 'refresh_token', refresh_token: 'rt_none', client_id: pub.client_id, ...extra });
      assert.deepEqual([r.status, r.json.error], [401, 'invalid_client'], JSON.stringify(extra));
    }
    // Basic that cannot be read: 401, and the answer says Basic.
    const unreadable = await exchange(w, { grant_type: 'refresh_token', refresh_token: 'rt_none' }, { authorization: 'Basic !!!' });
    assert.equal(unreadable.status, 401);
    assert.match(unreadable.headers.get('www-authenticate') || '', /^Basic/);

    // ChatGPT signs in with keys inline; then drops that key from its document.
    const provider = keeper({ redirect: CHATGPT_RETURN, documentUrl: CHATGPT_DOCUMENT, metadata: { client_name: 'ChatGPT', redirect_uris: [CHATGPT_RETURN] }, addClientAuthentication: createPrivateKeyJwtAuth({ issuer: CHATGPT_DOCUMENT, subject: CHATGPT_DOCUMENT, privateKey: docs.privateKey, alg: 'ES256' }) });
    await signIn(w, provider);
    const next = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    docs.documents[CHATGPT_DOCUMENT].jwks = { keys: [{ ...next.publicKey.export({ format: 'jwk' }), kid: 'chatgpt-test-2', use: 'sig', alg: 'ES256' }] };
    const signedNow = (key, kid) => ({ client_assertion_type: ASSERTION_TYPE, client_assertion: assertion({ privateKey: key, kid, claims: { iss: CHATGPT_DOCUMENT, sub: CHATGPT_DOCUMENT, aud: w.server.url, exp: Math.floor(w.server.auth.now() / 1000) + 120, jti: crypto.randomUUID() } }) });
    // Within the hour the document is not read again, and the old key still holds.
    const within = await exchange(w, { grant_type: 'refresh_token', refresh_token: provider.kept.tokens.refresh_token, ...signedNow(docs.privateKey, 'chatgpt-test-1') });
    assert.equal(within.status, 200, JSON.stringify(within.json));
    // Past it, at the next refresh, the document is read again: the dropped key no longer holds, the new one does.
    const back = later(w, 3700);
    try {
      const old = await exchange(w, { grant_type: 'refresh_token', refresh_token: provider.kept.tokens.refresh_token, ...signedNow(docs.privateKey, 'chatgpt-test-1') });
      assert.deepEqual([old.status, old.json.error], [401, 'invalid_client']);
      const fresh = await exchange(w, { grant_type: 'refresh_token', refresh_token: provider.kept.tokens.refresh_token, ...signedNow(next.privateKey, 'chatgpt-test-2') });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
    } finally { back(); }
  } finally { await w.close(); }
});
