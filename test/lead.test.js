// The lead endpoint: the one part of a site that is not static. These tests
// run the handler in Node; nothing is deployed and no outside address is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleLead, validateLead } from '../core/index.js';
import { TRAP_FIELD } from '../core/foundation/forms/lead-handler.js';
import worker from '../core/foundation/forms/worker.js';
import { sample, built } from './helpers.js';
import { SECRET_MARKS } from '../check/score.js';

const ORIGIN = 'https://site.example';
const good = { name: 'Ada Reader', email: 'Ada@Example.org', message: 'Hello', page: '/contact/', thanks: '/thanks/', [TRAP_FIELD]: '', elapsed_ms: 4000 };

function store({ status = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return new Response('{}', { status }); };
  return { calls, fetch };
}
const env = { LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
const json = (body, headers = {}) => new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const form = (body, headers = {}) => new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });

test('a good lead is delivered once, cleaned, with the token in a header and not in the body', async () => {
  const s = store();
  const res = await handleLead(json({ ...good, offers: ['audit-checklist'], campaign: { utm_source: 'news', other: 'x' } }), env, { fetch: s.fetch, now: () => Date.UTC(2026, 0, 2) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, thanks: '/thanks/' });
  assert.equal(s.calls.length, 1);
  const { url, headers, body } = s.calls[0];
  assert.equal(url, env.LEAD_STORE_URL);
  assert.equal(headers.authorization, `Bearer ${env.LEAD_STORE_TOKEN}`);
  assert.equal(body.email, 'ada@example.org');
  assert.equal(body.received_at, '2026-01-02T00:00:00.000Z');
  assert.equal(body.site, 'site.example');
  assert.deepEqual(body.offers, ['audit-checklist']);
  assert.deepEqual(body.campaign, { utm_source: 'news' });
  assert.ok(!JSON.stringify(body).includes(env.LEAD_STORE_TOKEN));
  assert.ok(!(TRAP_FIELD in body) && !('website' in body) && !('elapsed_ms' in body));
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('a plain form post, with scripts off, is sent on to the thank-you page', async () => {
  const s = store();
  const res = await handleLead(form({ name: 'Ada', email: 'ada@example.org', thanks: '/thanks/' }), env, { fetch: s.fetch });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/thanks/');
  assert.equal(s.calls.length, 1);
});

test('the thank-you address cannot send a visitor to another site', async () => {
  for (const thanks of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)']) {
    const res = await handleLead(form({ name: 'Ada', email: 'ada@example.org', thanks }), { ...env, THANKS_PATH: '/thanks/' }, { fetch: store().fetch });
    assert.equal(res.headers.get('location'), '/thanks/', thanks);
  }
});

test('the bot trap: a filled hidden field looks like success and nothing is kept', async () => {
  const s = store();
  const res = await handleLead(json({ ...good, [TRAP_FIELD]: 'https://spam.example' }), env, { fetch: s.fetch });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(s.calls.length, 0);
});

test('a form filled faster than a person can type is refused, and said so', async () => {
  const s = store();
  const res = await handleLead(json({ ...good, elapsed_ms: 300 }), env, { fetch: s.fetch });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error, 'too_fast');
  assert.equal(s.calls.length, 0);
});

test('only the site itself may post', async () => {
  const s = store();
  for (const headers of [{ origin: 'https://elsewhere.example' }, { origin: 'null' }]) {
    const res = await handleLead(json(good, headers), env, { fetch: s.fetch });
    assert.equal(res.status, 403);
  }
  const none = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(good) });
  assert.equal((await handleLead(none, env, { fetch: s.fetch })).status, 403);
  assert.equal(s.calls.length, 0);
  const get = await handleLead(new Request(`${ORIGIN}/api/lead`), env, { fetch: s.fetch });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
});

test('validation: each bad field is named; nothing is delivered', async () => {
  const s = store();
  const res = await handleLead(json({ ...good, name: '', email: 'not-an-address' }), env, { fetch: s.fetch });
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.deepEqual(Object.keys(body.fields).sort(), ['email', 'name']);
  assert.equal(s.calls.length, 0);

  assert.ok(validateLead({ name: 'Buy now https://spam.example', email: 'a@b.co' }).fields.name);
  assert.ok(validateLead({ name: 'A', email: 'a@b.co', message: 'x'.repeat(5001) }).fields.message);
  assert.ok(validateLead({ name: 'A', email: 'a@b.co', offers: ['<script>'] }).fields.offers);
  assert.equal(validateLead({ name: 'A', email: 'a@b.co', page: 'https://evil.example/' }).lead.page, '/');
  assert.equal(validateLead({ name: 'A\u0000da', email: 'a@b.co' }).lead.name, 'Ada');
});

test('too much text, an unreadable body and an unknown type are refused', async () => {
  const s = store();
  assert.equal((await handleLead(json({ ...good, message: 'x'.repeat(20000) }), env, { fetch: s.fetch })).status, 413);
  const broken = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{not json' });
  assert.equal((await handleLead(broken, env, { fetch: s.fetch })).status, 400);
  const list = await handleLead(json([good]), env, { fetch: s.fetch });
  assert.equal(list.status, 400);
  const text = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: 'name=x' });
  assert.equal((await handleLead(text, env, { fetch: s.fetch })).status, 415);
  assert.equal(s.calls.length, 0);
});

test('a lead is never dropped quietly: with no store, or a store that fails, the visitor is told', async () => {
  const none = await handleLead(json(good), {}, { fetch: store().fetch });
  assert.equal(none.status, 503);
  const failing = store({ status: 500 });
  const res = await handleLead(json(good), env, { fetch: failing.fetch });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).ok, false);
  const down = await handleLead(json(good), env, { fetch: async () => { throw new Error('network down'); } });
  assert.equal(down.status, 502);
});

test('an error page for a plain post escapes what it shows and runs no script', async () => {
  const res = await handleLead(form({ name: '', email: 'x' }), env, { fetch: store().fetch });
  assert.equal(res.status, 422);
  const page = await res.text();
  assert.ok(!/<script|javascript:/i.test(page));
  assert.match(res.headers.get('content-type'), /text\/html/);
});

test('the Worker wrapper sends the form address to the handler and everything else to the static files', async () => {
  const assets = { fetch: async (request) => new Response(`static ${new URL(request.url).pathname}`) };
  const page = await worker.fetch(new Request(`${ORIGIN}/about/`), { ASSETS: assets });
  assert.equal(await page.text(), 'static /about/');
  const lead = await worker.fetch(json(good), { ASSETS: assets });
  assert.equal(lead.status, 503, 'the handler answered: no store is set in this test');
  const moved = await worker.fetch(new Request(`${ORIGIN}/api/lead`), { ASSETS: assets, LEAD_PATH: '/enquire' });
  assert.equal(await moved.text(), 'static /api/lead');
});

test('no served file of a built site holds a key, a token or the store\'s address', async () => {
  const b = await built(sample);
  for (const f of fs.readdirSync(b.pub, { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || !/\.(html|js|json|txt|xml|css)$|^_/.test(f.name)) continue;
    const text = fs.readFileSync(path.join(f.parentPath, f.name), 'utf8');
    assert.ok(!SECRET_MARKS.test(text), `${f.name} mentions the store or a token`);
  }
  // The form in the page posts to the address set in site.json, and carries the trap field.
  const contact = fs.readFileSync(path.join(b.pub, 'contact/index.html'), 'utf8');
  assert.match(contact, /<form[^>]*action="\/api\/lead"[^>]*method="post"|<form[^>]*method="post"[^>]*action="\/api\/lead"/);
  assert.match(contact, new RegExp(`<input[^>]*name="${TRAP_FIELD}"[^>]*tabindex="-1"`));
});

test('the size limit counts bytes as they arrive, whatever the request claims', async () => {
  const s = store();
  // No length stated, sent in pieces: reading stops at the limit.
  let sent = 0;
  const stream = new ReadableStream({
    pull(controller) { sent += 1; if (sent > 400) controller.close(); else controller.enqueue(new TextEncoder().encode('x'.repeat(1024))); },
  });
  const chunked = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: stream, duplex: 'half' });
  assert.equal((await handleLead(chunked, env, { fetch: s.fetch })).status, 413);
  assert.ok(sent < 40, `the handler stopped reading early (it took ${sent} KB of 400)`);

  // 6,000 three-byte characters are 18 KB, though only 6,000 characters long.
  const wide = await handleLead(json({ ...good, message: '€'.repeat(6000) }), env, { fetch: s.fetch });
  assert.equal(wide.status, 413);
  // A length that is not a number does not switch the limit off.
  const lying = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'content-length': 'abc' }, body: JSON.stringify({ ...good, message: 'x'.repeat(20000) }) });
  assert.equal((await handleLead(lying, env, { fetch: s.fetch })).status, 413);
  assert.equal(s.calls.length, 0);
});

test('no control character reaches the store: a carriage return cannot start a new header line', async () => {
  assert.ok(validateLead({ name: 'Ann\rBcc: x@y.example', email: 'a@b.co' }).fields.name, 'a name with a line break is refused');
  assert.ok(validateLead({ name: 'Ann Bcc', email: 'a@b.co' }).lead.name === 'AnnBcc');
  assert.equal(validateLead({ name: 'Ann', email: 'a@b.co', message: 'one\r\ntwo\rthree\u0085four\tfive' }).lead.message, 'one\ntwo\nthreefourfive');
  assert.ok(validateLead({ name: 'Ann', email: 'a@b.co\r\nBcc: x@y.example' }).fields.email);
});

test('the handler on another host than the pages: the browser\'s checks are answered for that one site, and people go back to it', async () => {
  const API = 'https://api.example';
  const away = { ...env, ALLOWED_ORIGIN: ORIGIN, THANKS_PATH: '/thanks/' };
  const s = store();
  const pre = await handleLead(new Request(`${API}/lead`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } }), away, { fetch: s.fetch });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(pre.headers.get('access-control-allow-headers'), /content-type/);
  const stranger = await handleLead(new Request(`${API}/lead`, { method: 'OPTIONS', headers: { origin: 'https://elsewhere.example' } }), away, { fetch: s.fetch });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.headers.get('access-control-allow-origin'), null);

  const post = (body, type) => new Request(`${API}/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': type }, body });
  const byScript = await handleLead(post(JSON.stringify(good), 'application/json'), away, { fetch: s.fetch });
  assert.equal(byScript.status, 200);
  assert.equal(byScript.headers.get('access-control-allow-origin'), ORIGIN, 'the page may read the answer');
  const plain = await handleLead(post(new URLSearchParams({ name: 'Ada', email: 'ada@example.org', thanks: '/thanks/' }).toString(), 'application/x-www-form-urlencoded'), away, { fetch: s.fetch });
  assert.equal(plain.status, 303);
  assert.equal(plain.headers.get('location'), `${ORIGIN}/thanks/`, 'back to the site, not to the handler\'s host');
  const refused = await handleLead(post(new URLSearchParams({ name: '', email: 'x' }).toString(), 'application/x-www-form-urlencoded'), away, { fetch: s.fetch });
  assert.ok((await refused.text()).includes(`<a href="${ORIGIN}/">`));
  assert.equal(s.calls.length, 2);

  // On the site's own host there is nothing cross-origin to allow, and OPTIONS is not a way in.
  const same = await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'OPTIONS', headers: { origin: ORIGIN } }), env, { fetch: s.fetch });
  assert.equal(same.status, 405);
  assert.equal((await handleLead(json(good), env, { fetch: s.fetch })).headers.get('access-control-allow-origin'), null);
});
