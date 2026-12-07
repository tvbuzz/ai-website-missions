// Site control's sign-in (src/auth.js) and the brief interview's
// (../../brief-chat/src/signin.js) were two copies of one OAuth server. The
// fourth join made what they share one module, src/oauth.js: a rule mended
// there is mended in both, and neither file keeps a copy of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth } from '../src/auth.js';
import { SignIn } from '../../brief-chat/src/signin.js';
import * as oauth from '../src/oauth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const code = (...parts) => fs.readFileSync(path.join(here, ...parts), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('both sign-ins take what they share from the one module, and neither keeps a copy of it', () => {
  const shared = ['validRedirect', 'redirectMatches', 'formSource', 'keepsRefreshToken', 'OAuthError', 'readText', 'readForm', 'canonical', 'label', 'esc', 'sha', 'same', 'random'];
  for (const file of [['..', 'src', 'auth.js'], ['..', '..', 'brief-chat', 'src', 'signin.js']]) {
    const text = code(...file);
    assert.match(text, /from '(\.\/|\.\.\/\.\.\/mcp-server\/src\/)oauth\.js'/, `${file.at(-1)} imports the shared sign-in`);
    for (const name of shared) assert.doesNotMatch(text, new RegExp(`(function|class|const)\\s+${name}\\b`), `${file.at(-1)} defines no ${name} of its own`);
    // The code's checks and the pages' frame are the shared ones too.
    assert.doesNotMatch(text, /code_verifier\)\.digest/, `${file.at(-1)} checks no PKCE verifier itself`);
    assert.doesNotMatch(text, /content-security-policy/, `${file.at(-1)} writes no page frame of its own`);
  }
  for (const name of shared) assert.ok(oauth[name], `the shared module has ${name}`);
});

test('the two servers answer by the same rules: metadata, the challenge, a registration refused', async () => {
  const issuer = 'https://control.example';
  const auth = new Auth({ db: {}, sites: {}, issuer });
  const brief = new SignIn({ store: {}, intakes: {}, issuer: 'https://brief.example' });
  const a = auth.authorizationServerMetadata();
  const b = brief.authorizationServerMetadata();
  const without = (m, ...keys) => Object.fromEntries(Object.entries(m).filter(([k]) => !keys.includes(k)));
  // The same server, bar its address, its scopes, and what only site control takes from
  // ChatGPT and Gemini: client documents, and clients that prove themselves.
  const own = ['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint', 'scopes_supported'];
  const controlOnly = ['client_id_metadata_document_supported', 'token_endpoint_auth_methods_supported', 'token_endpoint_auth_signing_alg_values_supported'];
  assert.deepEqual(without(a, ...own, ...controlOnly), without(b, ...own, ...controlOnly));
  assert.deepEqual(a.token_endpoint_auth_methods_supported, ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt']);
  assert.deepEqual(b.token_endpoint_auth_methods_supported, ['none']);
  assert.equal(b.token_endpoint_auth_signing_alg_values_supported, undefined);
  assert.deepEqual(a.code_challenge_methods_supported, ['S256']);
  assert.equal(a.client_id_metadata_document_supported, true);
  assert.equal(b.client_id_metadata_document_supported, undefined);
  assert.deepEqual(b.scopes_supported, ['brief', 'offline_access']);
  assert.equal(auth.challenge({ error: 'invalid_token' }), `Bearer error="invalid_token", resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", scope="site:read site:write site:publish"`);
  assert.equal(brief.challenge({ error: 'invalid_token' }), 'Bearer error="invalid_token", resource_metadata="https://brief.example/.well-known/oauth-protected-resource/mcp", scope="brief"');

  // A registration that names a redirect address no server may send a code to is refused, by both, in the same words.
  const register = (server) => server.registration(new Request('https://x.example/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Someone', redirect_uris: ['http://attacker.example/cb'] }) }));
  const [ra, rb] = await Promise.all([register(auth), register(brief)]);
  assert.equal(ra.status, 400);
  assert.equal(rb.status, 400);
  assert.deepEqual(await ra.json(), await rb.json());
  // And a token request that is no form, the same.
  const token = (server) => server.token(new Request('https://x.example/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  const [ta, tb] = await Promise.all([token(auth), token(brief)]);
  assert.deepEqual([ta.status, await ta.json()], [tb.status, await tb.json()]);
});
