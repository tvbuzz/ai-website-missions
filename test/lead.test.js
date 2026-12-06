// The lead endpoint: the one part of a site that is not static. These tests
// run the handler in Node; nothing is deployed and no outside address is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleLead, validateLead, buildSite } from '../core/index.js';
import { senderNetwork } from '../core/foundation/forms/lead-handler.js';
import * as handlerFile from '../core/foundation/forms/lead-handler.js';
import { TRAP_FIELD, VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import { CHOICE_FIELD, UNASKED } from '../core/foundation/forms/choice.js';
import worker from '../core/foundation/forms/worker.js';
import { sample, built, copyOf, tmp } from './helpers.js';
import { startServer } from '../check/server.js';
import { SECRET_MARKS } from '../check/score.js';

const ORIGIN = 'https://site.example';
// The form of a site that does not wait for a visitor's yes, from a visitor who has made no
// choice: it carries the word that such a form comes with. What the function does with each
// other word is tried further down ("a visitor's no holds").
const good = { name: 'Ada Reader', email: 'Ada@Example.org', message: 'Hello', page: '/contact/', thanks: '/thanks/', [TRAP_FIELD]: '', elapsed_ms: 4000, [CHOICE_FIELD]: UNASKED };

// A log line names a lead by its random id, whose hex digits spell "ada" by chance about one run in 200.
// The id must be there, whole; it is then read past, so that a search for the person's name looks at the rest.
const LEAD_ID = /\(lead [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12},/;
function withoutLeadId(line) {
  assert.match(line, LEAD_ID, 'the log line names the lead by its id');
  return line.replace(LEAD_ID, '(lead,');
}

function store({ status = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return new Response('{}', { status }); };
  return { calls, fetch };
}
// A site as it comes: a store, its token, and no word about the visitor cookie, which is then off.
const plainEnv = { LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
// A site that asked for the visitor cookie. Most tests run so: it is the case with one more
// thing that a form's answer may carry, so "no cookie here" is a claim and not a given.
const env = { ...plainEnv, VISITOR_COOKIE: 'on' };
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
  // Asking is not a way in either: it says whether this browser sent a form before, and no more.
  const get = await handleLead(new Request(`${ORIGIN}/api/lead`), env, { fetch: s.fetch });
  assert.equal(get.status, 200);
  assert.deepEqual(await get.json(), { ok: true, known: false });
  const put = await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'PUT', headers: { origin: ORIGIN } }), env, { fetch: s.fetch });
  assert.equal(put.status, 405);
  assert.equal(put.headers.get('allow'), 'GET, POST, DELETE');
  assert.equal(s.calls.length, 0);
});

// One address for each kind of letter that shows as nothing, by its number in Unicode: blanks,
// the braille blank and the fillers, zero-width and turning marks, the soft hyphen, selectors
// and tags, control characters, half a pair, and a letter of private use.
const SHOWS_AS_NOTHING = [0x20, 0x09, 0x0a, 0xa0, 0x2003, 0x3000, 0x2800, 0x3164, 0x115f, 0x1160, 0xffa0, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0xad, 0x34f, 0x180e,
  0x200e, 0x200f, 0x61c, 0x202a, 0x202e, 0x2066, 0x2069, 0xfe0f, 0xe0061, 0xe0100, 0x1d173, 0x00, 0x1b, 0x7f, 0x85, 0x2028, 0xd83d, 0xe000];
const withUnseen = SHOWS_AS_NOTHING.map((code) => [`U+${code.toString(16).toUpperCase().padStart(4, '0')}`, `mira${String.fromCodePoint(code)}okafor@visitor.example`]);
// Ordinary addresses, also in other scripts, with a mark above a letter and with a face.
const ORDINARY = ['mira.okafor@visitor.example', "o'brien@visitor.example", 'first+tag@visitor.example', 'josé@visitor.example', 'jose\u0301@visitor.example',
  'мира@visitor.example', '美良@visitor.example', 'مريم@visitor.example', 'मीरा@visitor.example', 'ミラ@visitor.example', 'μίρα@visitor.example', 'mira\u{1f600}@visitor.example'];

test('an address with a blank, a letter that shows as nothing or an unseen mark is refused; nothing is delivered', async () => {
  const s = store();
  for (const [code, address] of withUnseen) {
    assert.equal(validateLead({ name: 'Ada', email: address }).fields.email, 'That email address does not look right.', code);
    // As JSON from the form's script, and as a plain form post. (Half a pair cannot come by
    // a plain post: a browser sends the sign for "no such letter" in its place, which shows.)
    const posts = code === 'U+D83D' ? [json({ ...good, email: address })] : [json({ ...good, email: address }), form({ ...good, email: address })];
    for (const request of posts) {
      const res = await handleLead(request, env, { fetch: s.fetch });
      assert.equal(res.status, 422, code);
    }
  }
  // The answer is the usual one for a field that does not look right, and names the field.
  const res = await handleLead(json({ ...good, email: 'ada\u2800reader@visitor.example' }), env, { fetch: s.fetch });
  assert.deepEqual((await res.json()).fields, { email: 'That email address does not look right.' });
  // The smallest cases of the report.
  const blank = '\u2800';
  for (const address of [`a${blank.repeat(30)}asked${blank}for${blank}a${blank}refit@x.example`, 'a\u200bb@x.example', 'a\u200fb@x.example']) {
    assert.ok(validateLead({ name: 'Ada', email: address }).fields.email, JSON.stringify(address));
  }
  // It is refused, not mended: a control character is taken out of a name, never out of an address.
  assert.ok(validateLead({ name: 'Ada', email: 'a\u0000da@visitor.example' }).fields.email);
  assert.ok(validateLead({ name: 'Ada', email: 'a\u202eda@visitor.example' }).fields.email);
  assert.equal(s.calls.length, 0, 'the store was never called');

  // Ordinary addresses pass as before, also with letters of other scripts, and go on as typed.
  for (const address of ORDINARY) {
    const checked = validateLead({ name: 'Ada', email: address });
    assert.equal(checked.fields.email, undefined, address);
    assert.equal(checked.lead.email, address);
    const ok = await handleLead(json({ ...good, email: address }), env, { fetch: s.fetch });
    assert.equal(ok.status, 200, address);
  }
  assert.deepEqual(s.calls.map((c) => c.body.email), ORDINARY);
  // Blanks around an address are no part of it; in small letters, as before.
  assert.equal(validateLead({ name: 'Ada', email: ' Ada@Visitor.example\r\n' }).lead.email, 'ada@visitor.example');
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
  assert.equal((await handleLead(json({ ...good, message: 'x'.repeat(70000) }), env, { fetch: s.fetch })).status, 413);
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
  const lines = [];
  const res = await handleLead(json(good), env, { fetch: failing.fetch, log: (l) => lines.push(l) });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).ok, false);
  assert.equal(res.headers.get('set-cookie'), null, 'no cookie for a form that was not kept');
  assert.equal(lines.length, 1);
  assert.ok(!/ada|example\.org|Hello/i.test(withoutLeadId(lines[0])), 'the log line holds nothing of the person');
  const down = await handleLead(json(good), env, { fetch: async () => { throw new Error('network down at https://store.example/leads'); }, log: (l) => lines.push(l) });
  assert.equal(down.status, 502);
  assert.ok(!lines[1].includes('store.example'), 'nor the store\'s address');
  const refused = store({ status: 401 });
  assert.equal((await handleLead(json(good), env, { fetch: refused.fetch, log: () => {} })).status, 502);
  assert.equal(refused.calls.length, 1, 'a refusal is not tried again');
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
  assert.ok(sent < 80, `the handler stopped reading early (it took ${sent} KB of 400)`);

  // 22,000 three-byte characters are 66 KB, though only 22,000 characters long.
  const wide = await handleLead(json({ ...good, message: '€'.repeat(22000) }), env, { fetch: s.fetch });
  assert.equal(wide.status, 413);
  // A length that is not a number does not switch the limit off.
  const lying = new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'content-length': 'abc' }, body: JSON.stringify({ ...good, message: 'x'.repeat(70000) }) });
  assert.equal((await handleLead(lying, env, { fetch: s.fetch })).status, 413);
  assert.equal(s.calls.length, 0);
});

test('no control character reaches the store: a carriage return cannot start a new header line', async () => {
  assert.ok(validateLead({ name: 'Ann\rBcc: x@y.example', email: 'a@b.co' }).fields.name, 'a name with a line break is refused');
  assert.ok(validateLead({ name: 'Ann\u2028Bcc', email: 'a@b.co' }).lead.name === 'AnnBcc');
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

// --- What the lead store asks of the form's function -------------------------------------

test('a store that stumbles is tried once more, with the same lead, so it is kept once', async () => {
  const calls = [];
  const flaky = async (url, init) => { calls.push(JSON.parse(init.body)); return new Response('{}', { status: calls.length === 1 ? 503 : 201 }); };
  const res = await handleLead(json(good), env, { fetch: flaky });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].id, calls[1].id);
  assert.match(calls[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

  let tries = 0;
  const cut = async () => { tries += 1; if (tries === 1) throw new Error('connection reset'); return new Response('{}', { status: 201 }); };
  assert.equal((await handleLead(json(good), env, { fetch: cut })).status, 200);
  assert.equal(tries, 2);
});

test('the store\'s limit on one sender reaches the visitor as "try again later", and nothing else changes', async () => {
  const full = async () => new Response('{}', { status: 429, headers: { 'retry-after': '420' } });
  const res = await handleLead(json(good), env, { fetch: full });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '420');
  assert.equal((await res.json()).error, 'rate_limited');
  assert.equal(res.headers.get('set-cookie'), null);
  const plain = await handleLead(form({ name: 'Ada', email: 'ada@example.org' }), env, { fetch: full });
  assert.equal(plain.status, 429);
  assert.match(await plain.text(), /several times/);
});

test('the sender reaches the store as a keyed fingerprint, never as a network address', async () => {
  const s = store();
  const from = (ip) => handleLead(json(good, { 'cf-connecting-ip': ip }), env, { fetch: s.fetch });
  await from('203.0.113.7');
  await from('203.0.113.7');
  await from('203.0.113.8');
  await from('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  await from('2001:db8:1:2::1');
  await from('2001:db8:1:3::1');
  const senders = s.calls.map((c) => c.body.sender);
  assert.match(senders[0], /^[A-Za-z0-9_-]{22}$/);
  assert.equal(senders[0], senders[1], 'one address is one sender');
  assert.notEqual(senders[0], senders[2]);
  assert.equal(senders[3], senders[4], 'one IPv6 home network is one sender, whatever the last 64 bits');
  assert.notEqual(senders[4], senders[5]);
  for (const c of s.calls) assert.ok(!/203\.0\.113|2001:db8/.test(JSON.stringify(c.body)), 'no address in what is passed on');
  // Another site's key gives another fingerprint for the same address: two sites cannot be joined by it.
  const other = store();
  await handleLead(json(good, { 'cf-connecting-ip': '203.0.113.7' }), { ...env, LEAD_STORE_TOKEN: 'another-site-token-not-a-secret' }, { fetch: other.fetch });
  assert.notEqual(other.calls[0].body.sender, senders[0]);
  // With no address known there is no sender, and the store counts such leads together.
  const none = store();
  await handleLead(json(good), env, { fetch: none.fetch });
  assert.ok(!('sender' in none.calls[0].body));

  assert.equal(senderNetwork('203.0.113.7'), '203.0.113.7');
  assert.equal(senderNetwork('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(senderNetwork('2001:0db8:0001:0002:aaaa::1'), '2001:db8:1:2');
  assert.equal(senderNetwork('2001:db8::1'), '2001:db8:0:0');
  assert.equal(senderNetwork('::1'), '0:0:0:0');
  assert.equal(senderNetwork(''), '');
});

test('where the host offers a rate limit, a burst from one sender is stopped before the form is even read', async () => {
  const s = store();
  const keys = [];
  const limiter = (success) => ({ limit: async ({ key }) => { keys.push(key); return { success }; } });
  const headers = { 'cf-connecting-ip': '203.0.113.7' };
  const res = await handleLead(json(good, headers), { ...env, LEAD_LIMITER: limiter(false) }, { fetch: s.fetch });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.equal(s.calls.length, 0);
  assert.ok(keys[0] && !keys[0].includes('203.0.113'), 'the limit is keyed by the fingerprint, not the address');
  assert.equal((await handleLead(json(good, headers), { ...env, LEAD_LIMITER: limiter(true) }, { fetch: s.fetch })).status, 200);
  // A limit that is itself broken does not take the form down: the store keeps the limit that counts.
  const broken = { limit: async () => { throw new Error('limiter down'); } };
  assert.equal((await handleLead(json(good, headers), { ...env, LEAD_LIMITER: broken }, { fetch: s.fetch })).status, 200);
  assert.equal(s.calls.length, 2);
  // A stranger's post is turned away before it can use up the sender's allowance.
  const before = keys.length;
  await handleLead(json(good, { ...headers, origin: 'https://elsewhere.example' }), { ...env, LEAD_LIMITER: limiter(true) }, { fetch: s.fetch });
  assert.equal(keys.length, before);
});

test('the store can be a service binding: the lead goes through it, not over the public internet', async () => {
  const seen = [];
  const binding = { fetch: async (url, init) => { seen.push({ url, auth: init.headers.authorization }); return new Response('{}', { status: 201 }); } };
  const res = await handleLead(json(good), { LEAD_STORE: binding, LEAD_STORE_TOKEN: env.LEAD_STORE_TOKEN });
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [{ url: 'https://lead-store/v1/leads', auth: `Bearer ${env.LEAD_STORE_TOKEN}` }]);
});

// --- The cookie that recognises a returning visitor ---------------------------------------

const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

test('the visitor cookie is set only after a form was handed in and kept', async () => {
  const s = store();
  const ok = await handleLead(json(good), env, { fetch: s.fetch });
  const set = ok.headers.get('set-cookie');
  assert.match(set, new RegExp(`^${VISITOR_COOKIE}=[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{22}; Path=/; Max-Age=15552000; Secure; HttpOnly; SameSite=Lax$`));
  assert.ok(VISITOR_COOKIE.startsWith('__Host-'), 'tied to this one host, over https');
  assert.equal(s.calls[0].body.visitor, cookieOf(ok).split('=')[1].split('.')[0], 'the store gets the number, not the signature');
  // The cookie's number is random, so its letters can spell "ada" by chance (about one in 6,000): look for
  // the person's own words instead, and see that the same person handing in the same form gets another number.
  assert.ok(!/ada reader|ada@|example\.org|hello/i.test(set) && !set.includes(env.LEAD_STORE_TOKEN), 'nothing of the person, and no key');
  const again = await handleLead(json(good), env, { fetch: store().fetch });
  assert.notEqual(cookieOf(again), cookieOf(ok), 'the number is not made from what the person sent');

  // Nothing before that: not for a look, a refused form, a filled trap or a lead that was not kept.
  const look = await handleLead(new Request(`${ORIGIN}/api/lead`), env, { fetch: s.fetch });
  const invalid = await handleLead(json({ ...good, email: 'nope' }), env, { fetch: s.fetch });
  const trapped = await handleLead(json({ ...good, [TRAP_FIELD]: 'x' }), env, { fetch: s.fetch });
  const lost = await handleLead(json(good), env, { fetch: store({ status: 500 }).fetch, log: () => {} });
  const stranger = await handleLead(json(good, { origin: 'https://elsewhere.example' }), env, { fetch: s.fetch });
  for (const res of [look, invalid, trapped, lost, stranger]) assert.equal(res.headers.get('set-cookie'), null);

  // A plain post with scripts off gets it too, on the way to the thank-you page, where the
  // form comes from a site that does not wait for a yes.
  const plain = await handleLead(form({ name: 'Ada', email: 'ada@example.org', thanks: '/thanks/', [CHOICE_FIELD]: UNASKED }), env, { fetch: s.fetch });
  assert.equal(plain.status, 303);
  assert.ok(plain.headers.get('set-cookie').startsWith(`${VISITOR_COOKIE}=`));
});

test('a returning visitor is recognised by the cookie this site signed, and by no other', async () => {
  const s = store();
  const first = await handleLead(json(good), env, { fetch: s.fetch });
  const cookie = cookieOf(first);
  const known = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie: `other=1; ${cookie}` } }), env);
  assert.deepEqual(await known.json(), { ok: true, known: true });
  assert.equal(known.headers.get('cache-control'), 'no-store');
  assert.equal(known.headers.get('vary'), 'cookie');

  // The second form carries the same number, so the store can tell the client "this one came back".
  const again = await handleLead(json({ ...good, message: 'A second question' }, { cookie }), env, { fetch: s.fetch });
  assert.equal(s.calls[1].body.visitor, s.calls[0].body.visitor);
  assert.equal(cookieOf(again), cookie, 'and the cookie is renewed as it was');

  // A made-up or altered cookie counts for nothing, and neither does another site's.
  const [id, mac] = cookie.split('=')[1].split('.');
  for (const forged of [`${VISITOR_COOKIE}=${id}.${'A'.repeat(22)}`, `${VISITOR_COOKIE}=${'B'.repeat(22)}.${mac}`, `${VISITOR_COOKIE}=${id}`, `${VISITOR_COOKIE}=`, `${VISITOR_COOKIE}=<script>.x`]) {
    const res = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie: forged } }), env);
    assert.equal((await res.json()).known, false, forged);
  }
  const elsewhere = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie } }), { ...env, LEAD_STORE_TOKEN: 'another-site-token-not-a-secret' });
  assert.equal((await elsewhere.json()).known, false);
  const forgedPost = await handleLead(json(good, { cookie: `${VISITOR_COOKIE}=${'B'.repeat(22)}.${mac}` }), env, { fetch: s.fetch });
  assert.notEqual(s.calls.at(-1).body.visitor, 'B'.repeat(22), 'a forged number is not passed on as a returning visitor');
  assert.equal(forgedPost.status, 200);
});

test('no cookie where it is switched off, where the browser asks not to be tracked, or where there is no key', async () => {
  const s = store();
  const off = await handleLead(json(good), { ...env, VISITOR_COOKIE: 'off' }, { fetch: s.fetch });
  const gpc = await handleLead(json(good, { 'sec-gpc': '1' }), env, { fetch: s.fetch });
  const keyless = await handleLead(json(good), { LEAD_STORE_URL: env.LEAD_STORE_URL, VISITOR_COOKIE: 'on' }, { fetch: s.fetch });
  const away = await handleLead(new Request('https://api.example/lead', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(good) }), { ...env, ALLOWED_ORIGIN: ORIGIN }, { fetch: s.fetch });
  for (const res of [off, gpc, keyless, away]) { assert.equal(res.status, 200); assert.equal(res.headers.get('set-cookie'), null); }
  for (const c of s.calls) assert.ok(!('visitor' in c.body));
  assert.equal(s.calls.length, 4, 'the lead itself is still kept each time');
});

test('a site as it comes sets no cookie: it is off unless the site asked for it, and only the word "on" asks', async () => {
  const s = store();
  const cookie = cookieOf(await handleLead(json(good), env, { fetch: s.fetch }));
  // No setting at all is what a site gets that nobody asked the cookie for; the rest are words that are not "on".
  for (const setting of [undefined, '', 'off', 'yes', 'true', '1', 'on, off', 'enabled', 'no']) {
    const site = setting === undefined ? plainEnv : { ...plainEnv, VISITOR_COOKIE: setting };
    const sent = await handleLead(json(good), site, { fetch: s.fetch });
    assert.equal(sent.status, 200, String(setting));
    assert.deepEqual(sent.headers.getSetCookie(), [], `no cookie with the setting ${JSON.stringify(setting)}`);
    assert.ok(!('visitor' in s.calls.at(-1).body), 'and no visitor number goes to the store');
    const plain = await handleLead(form({ name: 'Ada', email: 'ada@example.org', thanks: '/thanks/' }), site, { fetch: s.fetch });
    assert.equal(plain.status, 303);
    assert.deepEqual(plain.headers.getSetCookie(), []);
    // A browser that holds a cookie from a time when it was on is not known.
    const look = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie } }), site);
    assert.deepEqual(await look.json(), { ok: true, known: false }, String(setting));
  }
  // The store reached by a service binding, with nothing but the binding and the token: what a
  // site gets from the go-live module when its settings name no form options.
  const binding = { fetch: async () => new Response('{}', { status: 201 }) };
  const published = await handleLead(json(good), { LEAD_STORE: binding, LEAD_STORE_TOKEN: plainEnv.LEAD_STORE_TOKEN });
  assert.equal(published.status, 200);
  assert.deepEqual(published.headers.getSetCookie(), []);
  // Asked for, in any case of the letters, it is set with a form that was kept.
  for (const setting of ['on', 'ON', ' On ']) {
    const sent = await handleLead(json(good), { ...plainEnv, VISITOR_COOKIE: setting }, { fetch: s.fetch });
    assert.ok(cookieOf(sent).startsWith(`${VISITOR_COOKIE}=`), setting);
    assert.ok(s.calls.at(-1).body.visitor);
  }
});

test('a site asks for the cookie in its settings, and the build writes that down; the sample does not ask', async () => {
  const sketch = (b) => JSON.parse(fs.readFileSync(path.join(b.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\/\/.*$/gm, ''));
  const asIs = await built(sample);
  assert.ok(!('VISITOR_COOKIE' in sketch(asIs).vars), 'a site that says nothing gets no setting, and so no cookie');
  assert.ok(!asIs.warnings.some((w) => /cookie/i.test(w)));
  const asking = copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = true; }));
  const withCookie = await buildSite({ siteDir: asking, outDir: tmp('cookie'), quiet: true });
  assert.equal(sketch(withCookie).vars.VISITOR_COOKIE, 'on');
  assert.ok(withCookie.warnings.some((w) => /forms\.visitor_cookie/.test(w) && /only for a visitor who accepted in the consent gate; one who has made no choice gets neither/.test(w) && /what its privacy page says of the cookie, is its owner's to settle/.test(w)), 'and the build says what the site then does');
  assert.ok(!withCookie.warnings.some((w) => /\blaw\b|has to\b/.test(w)), 'in words that state what the code does, and no rule of law');
  const refusing = copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = false; }));
  assert.ok(!('VISITOR_COOKIE' in sketch(await buildSite({ siteDir: refusing, outDir: tmp('cookie'), quiet: true })).vars));
  // Only yes or no: a word is refused, by the field's name.
  const worded = copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = 'on'; }));
  await assert.rejects(buildSite({ siteDir: worded, outDir: tmp('cookie'), quiet: true }), /site\.json\/forms\/visitor_cookie: must be boolean/);
  // A form on another host never gets the cookie: asking for it there is said to do nothing.
  const elsewhere = copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = true; site.forms.action = 'https://forms.example/lead'; }));
  const away = await buildSite({ siteDir: elsewhere, outDir: tmp('cookie'), quiet: true });
  assert.ok(away.warnings.some((w) => /forms\.visitor_cookie/.test(w) && /another host/.test(w) && /does nothing/.test(w)));
  assert.ok(!away.warnings.some((w) => /privacy page/.test(w)), 'and no statement is asked for a cookie that cannot exist');
  assert.ok(!('VISITOR_COOKIE' in sketch(away).vars), 'nor is the setting written where it would do nothing');
  assert.deepEqual([sketch(away).vars.LEAD_PATH, sketch(away).assets.run_worker_first], ['', []]);
  // The site's own address written the long way is the site itself, not another host: the
  // cookie is set there, so the build asks for the statement, and the script answers at that path.
  const origin = JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8')).origin;
  const longWay = copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = true; site.forms.action = `${origin}/api/enquiry`; }));
  const own = await buildSite({ siteDir: longWay, outDir: tmp('cookie'), quiet: true });
  assert.ok(own.warnings.some((w) => /forms\.visitor_cookie/.test(w) && /privacy page/.test(w)) && !own.warnings.some((w) => /another host/.test(w)));
  assert.deepEqual([sketch(own).vars.VISITOR_COOKIE, sketch(own).vars.LEAD_PATH, sketch(own).assets.run_worker_first], ['on', '/api/enquiry', ['/api/enquiry']]);

  // What the build wrote is what a served site does: the local server gives the function the
  // setting from the sketch, as a host would. The sample's form sets no cookie, the asking site's does.
  const send = async (b) => {
    const server = await startServer({ dir: b.out });
    try {
      const res = await fetch(`${server.url}/api/lead`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(good) });
      assert.equal(res.status, 200, await res.clone().text());
      return res.headers.get('set-cookie');
    } finally { await server.close(); }
  };
  assert.equal(await send(asIs), null);
  assert.match(await send(withCookie), new RegExp(`^${VISITOR_COOKIE}=[A-Za-z0-9_-]+\\.`));
});

test('a visitor\'s no holds for the cookie: none after a decline or with Global Privacy Control, and none before a yes where the form\'s site waits for one', async () => {
  const s = store();
  const send = (choice, headers = {}) => handleLead(json(choice === undefined ? (({ [CHOICE_FIELD]: _, ...rest }) => rest)(good) : { ...good, [CHOICE_FIELD]: choice }, headers), env, { fetch: s.fetch });
  // The two words that give a cookie: a yes, and the word of a form whose site asks nobody.
  for (const word of ['yes', UNASKED]) {
    const res = await send(word);
    assert.ok(cookieOf(res).startsWith(`${VISITOR_COOKIE}=`), `"${word}" sets the cookie`);
    assert.ok(s.calls.at(-1).body.visitor, 'and the lead carries the visitor\'s number');
  }
  // Every other word gives none: a no, the empty field of a form whose site waits for a yes,
  // no field at all, and anything that is not one of the two words.
  for (const word of ['no', '', undefined, 'YES', 'true', 'maybe', 1, true, null, ['yes'], { yes: true }]) {
    const res = await send(word);
    assert.equal(res.status, 200, `${JSON.stringify(word)}: the form itself is kept`);
    assert.equal(res.headers.get('set-cookie'), null, `${JSON.stringify(word)} sets no cookie`);
    assert.ok(!('visitor' in s.calls.at(-1).body), `${JSON.stringify(word)}: the lead carries no visitor number`);
  }
  // The browser's own signal holds against a yes that the form tells of.
  for (const word of ['yes', UNASKED]) {
    const res = await send(word, { 'sec-gpc': '1' });
    assert.equal(res.headers.get('set-cookie'), null, `"${word}" with Global Privacy Control`);
    assert.ok(!('visitor' in s.calls.at(-1).body));
  }
  // The word never reaches the lead store.
  for (const c of s.calls) assert.ok(!(CHOICE_FIELD in c.body));
  // The same with scripts off: a plain form says only what it came with.
  const plain = { name: 'Ada', email: 'ada@example.org', thanks: '/thanks/' };
  const waits = await handleLead(form({ ...plain, [CHOICE_FIELD]: '' }), env, { fetch: s.fetch });
  assert.deepEqual([waits.status, waits.headers.get('set-cookie')], [303, null], 'the form of a site that waits for a yes, sent with scripts off');
  const signal = await handleLead(form({ ...plain, [CHOICE_FIELD]: UNASKED }, { 'sec-gpc': '1' }), env, { fetch: s.fetch });
  assert.deepEqual([signal.status, signal.headers.get('set-cookie')], [303, null], 'the form of a site that does not wait, from a browser that sends the signal');
});

test('a visitor\'s no holds for the cookie that the browser still holds: the next form takes it away and is not tied to the one before', async () => {
  const s = store();
  const first = await handleLead(json({ ...good, [CHOICE_FIELD]: 'yes' }), env, { fetch: s.fetch });
  const cookie = cookieOf(first);
  assert.ok(cookie.startsWith(`${VISITOR_COOKIE}=`) && s.calls[0].body.visitor);
  const cleared = new RegExp(`^${VISITOR_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax$`);
  // The visitor has declined since, or the choice is gone on a site that waits for it.
  for (const word of ['no', '']) {
    const res = await handleLead(json({ ...good, [CHOICE_FIELD]: word }, { cookie }), env, { fetch: s.fetch });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('set-cookie'), cleared, `"${word}": the browser is told to drop the cookie`);
    assert.ok(!('visitor' in s.calls.at(-1).body), `"${word}": the old number is not passed on`);
  }
  // While the yes stands, the same browser is the same visitor.
  const again = await handleLead(json({ ...good, [CHOICE_FIELD]: 'yes' }, { cookie }), env, { fetch: s.fetch });
  assert.equal(s.calls.at(-1).body.visitor, s.calls[0].body.visitor);
  assert.equal(cookieOf(again), cookie);
  // On a site that never asked for the cookie the word changes nothing: none is set.
  const off = await handleLead(json({ ...good, [CHOICE_FIELD]: 'yes' }), plainEnv, { fetch: s.fetch });
  assert.equal(off.headers.get('set-cookie'), null);
});

test('a visitor\'s no holds for campaign tags: none reaches the store after a decline or with Global Privacy Control, by whichever way one came', async () => {
  const tagged = `${ORIGIN}/contact/?utm_source=newsletter&utm_campaign=spring`;
  const plain = { name: 'Ada Reader', email: 'ada@example.org', page: '/contact/' };
  const sent = { utm_source: 'own', utm_medium: 'email' };
  // On every kind of site: one that reads the posting page's address, and one that does not.
  for (const site of [{ ...env, CAMPAIGN_FROM_ADDRESS: 'on' }, env, plainEnv]) {
    const s = store();
    const no = [
      // The form says no: with scripts on, and as a plain post that fell back from a script.
      json({ ...good, [CHOICE_FIELD]: 'no', campaign: sent }, { referer: tagged }),
      json({ ...good, [CHOICE_FIELD]: 'no' }, { referer: tagged }),
      json({ ...good, [CHOICE_FIELD]: 'no', utm_source: 'flat' }, { referer: tagged }),
      form({ ...plain, [CHOICE_FIELD]: 'no' }, { referer: tagged }),
      form({ ...plain, [CHOICE_FIELD]: 'no', utm_source: 'flat' }, { referer: tagged }),
      // The browser says no for itself: with scripts off that is all the function can go by.
      form({ ...plain, [CHOICE_FIELD]: UNASKED }, { referer: tagged, 'sec-gpc': '1' }),
      form(plain, { referer: tagged, 'sec-gpc': '1' }),
      json({ ...good, campaign: sent }, { referer: tagged, 'sec-gpc': '1' }),
      json({ ...good, [CHOICE_FIELD]: 'yes', campaign: sent }, { referer: tagged, 'sec-gpc': '1' }),
    ];
    for (const request of no) assert.ok([200, 303].includes((await handleLead(request, site, { fetch: s.fetch })).status));
    assert.equal(s.calls.length, no.length, 'every form was kept');
    for (const [i, c] of s.calls.entries()) assert.deepEqual(c.body.campaign, {}, `form ${i + 1} of a visitor who said no carries a campaign tag`);
  }
  // Without a no, on the site that reads the address: the tags arrive as before.
  const t = store();
  const asked = { ...env, CAMPAIGN_FROM_ADDRESS: 'on' };
  await handleLead(form({ ...plain, [CHOICE_FIELD]: UNASKED }, { referer: tagged }), asked, { fetch: t.fetch });
  await handleLead(form({ ...plain, [CHOICE_FIELD]: UNASKED }, { referer: tagged, 'sec-gpc': '0' }), asked, { fetch: t.fetch });
  await handleLead(json({ ...good, [CHOICE_FIELD]: 'yes', campaign: sent }, { referer: tagged }), asked, { fetch: t.fetch });
  assert.deepEqual(t.calls.map((c) => c.body.campaign), [{ utm_source: 'newsletter', utm_campaign: 'spring' }, { utm_source: 'newsletter', utm_campaign: 'spring' }, sent]);
});

test('the address of the posting page is read only where the form says nothing of campaign tags: a page\'s script that found none, or was told to send none, is not gone behind', async () => {
  const tagged = `${ORIGIN}/contact/?utm_source=earlier-visitor`;
  const asked = { ...env, CAMPAIGN_FROM_ADDRESS: 'on' };
  const s = store();
  // The page's script always names what it found. After "Not you?" it found none on purpose,
  // though the address of its page still carries the earlier visitor's tags.
  await handleLead(json({ ...good, campaign: {} }, { referer: tagged }), asked, { fetch: s.fetch });
  // The same form fallen back to a plain post: the script left an empty field in it.
  await handleLead(form({ name: 'Ada Reader', email: 'ada@example.org', campaign: '' }, { referer: tagged }), asked, { fetch: s.fetch });
  for (const c of s.calls) assert.deepEqual(c.body.campaign, {});
  // A plain form with no such field, with scripts off: read from the address, as before.
  await handleLead(form({ name: 'Ada Reader', email: 'ada@example.org' }, { referer: tagged }), asked, { fetch: s.fetch });
  assert.deepEqual(s.calls.at(-1).body.campaign, { utm_source: 'earlier-visitor' });
});

test('a site built to keep no campaign tags keeps none, whoever sent the post: a campaign field, or a tag among a plain post\'s fields, reaches the store with none; only the word "none" does it', async () => {
  const tagged = `${ORIGIN}/contact/?utm_source=newsletter&utm_campaign=spring`;
  const plain = { name: 'Ada Reader', email: 'ada@example.org', page: '/contact/' };
  const sent = { utm_source: 'hand-made', utm_medium: 'email' };
  const posts = () => [
    json({ ...good, campaign: sent }, { referer: tagged }),
    json({ ...good, [CHOICE_FIELD]: 'yes', campaign: sent }),
    json({ ...good, utm_source: 'flat', utm_term: 'top-level' }),
    form({ ...plain, utm_source: 'flat', utm_campaign: 'plain-post' }, { referer: tagged }),
  ];
  // The site's way as its build names it, also written loosely; and with the address read as well, should both be set.
  for (const way of ['none', ' None ', 'NONE']) {
    for (const site of [{ ...env, CAMPAIGN_TAGS: way }, { ...plainEnv, CAMPAIGN_TAGS: way }, { ...env, CAMPAIGN_TAGS: way, CAMPAIGN_FROM_ADDRESS: 'on' }]) {
      const s = store();
      for (const request of posts()) assert.ok([200, 303].includes((await handleLead(request, site, { fetch: s.fetch })).status));
      assert.equal(s.calls.length, 4, 'every form was kept');
      for (const [i, c] of s.calls.entries()) assert.deepEqual(c.body.campaign, {}, `post ${i + 1} to a site that keeps no campaign tags carried one into the store (${JSON.stringify(way)})`);
    }
  }
  // Every other way, or none named: the tags arrive as before. A site with a consent gate
  // (after_yes) takes the page's tags after a yes alone, not with a post that names no choice
  // (lead-sources.test.js).
  for (const way of ['unasked', '', undefined, 'off']) {
    const s = store();
    const site = way === undefined ? env : { ...env, CAMPAIGN_TAGS: way };
    for (const request of posts()) await handleLead(request, site, { fetch: s.fetch });
    assert.deepEqual(s.calls.map((c) => c.body.campaign), [sent, sent, { utm_source: 'flat', utm_term: 'top-level' }, { utm_source: 'flat', utm_campaign: 'plain-post' }], `the way ${JSON.stringify(way)}`);
  }
  const waits = store();
  for (const request of posts()) await handleLead(request, { ...env, CAMPAIGN_TAGS: 'after_yes' }, { fetch: waits.fetch });
  assert.deepEqual(waits.calls.map((c) => c.body.campaign), [{}, sent, {}, {}], 'the way "after_yes": the yes alone');
});

test('an older cookie is taken away with every kind of answer the function builds, also on another host than the pages', async () => {
  const s = store();
  const cookie = cookieOf(await handleLead(json(good), env, { fetch: s.fetch }));
  const cleared = `${VISITOR_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
  const at = (init) => new Request(`${ORIGIN}/api/lead`, init);
  const post = (body, headers = {}) => ({ method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, ...headers }, body });
  const cases = {
    'a method it does not take': [at({ method: 'PUT', headers: { cookie } }), 405],
    'a look with HEAD': [at({ method: 'HEAD', headers: { cookie } }), 200],
    'a form from a stranger\'s site': [at(post(JSON.stringify(good), { origin: 'https://elsewhere.example' })), 403],
    'forgetting asked from a stranger\'s site': [at({ method: 'DELETE', headers: { cookie, origin: 'https://elsewhere.example' } }), 403],
    'a body of a kind it does not read': [at(post('hello', { 'content-type': 'text/plain' })), 415],
    'a body that is not JSON': [at(post('{')), 400],
    'a body that is JSON and no form': [at(post('[]')), 400],
    'the trap filled in': [at(post(JSON.stringify({ ...good, [TRAP_FIELD]: 'http://spam.example' }))), 200],
    'a form filled in too fast': [at(post(JSON.stringify({ ...good, elapsed_ms: 100 }))), 422],
    'a form with a field at fault': [at(post(JSON.stringify({ ...good, email: 'nobody' }))), 422],
    'a body that is too large': [at(post(JSON.stringify({ ...good, message: 'm'.repeat(70000) }))), 413],
  };
  for (const [what, [request, status]] of Object.entries(cases)) {
    const res = await handleLead(request, plainEnv, { fetch: s.fetch });
    assert.equal(res.status, status, what);
    assert.equal(res.headers.get('set-cookie'), cleared, what);
  }
  // What the store answers is passed on with the cookie taken away too: too many forms, a
  // form the store refuses, a store that fails.
  for (const [status, passed] of [[429, 429], [422, 422], [500, 502]]) {
    const res = await handleLead(at(post(JSON.stringify(good))), plainEnv, { fetch: store({ status }).fetch, log: () => {} });
    assert.deepEqual([res.status, res.headers.get('set-cookie')], [passed, cleared], `the store says ${status}`);
  }
  // With no store to pass a form on to, and through the site's own script.
  const noStore = await handleLead(at(post(JSON.stringify(good))), {});
  assert.deepEqual([noStore.status, noStore.headers.get('set-cookie')], [503, cleared]);
  // With the store bound and this site's token for it not set: the store is not asked.
  const bound = { fetch: async () => { throw new Error('the store was asked'); } };
  const noToken = await handleLead(at(post(JSON.stringify(good))), { LEAD_STORE: bound });
  assert.deepEqual([noToken.status, (await noToken.json()).error, noToken.headers.get('set-cookie')], [503, 'not_configured', cleared]);
  // Too many forms in a short while, said by the host's own fence before the form is read.
  const fenced = await handleLead(at(post(JSON.stringify(good), { 'cf-connecting-ip': '203.0.113.9' })), { ...plainEnv, LEAD_LIMITER: { limit: async () => ({ success: false }) } }, { fetch: s.fetch });
  assert.deepEqual([fenced.status, (await fenced.json()).error, fenced.headers.get('set-cookie')], [429, 'rate_limited', cleared]);
  const throughScript = await worker.fetch(new Request(`${ORIGIN}/api/lead`, { headers: { cookie } }), plainEnv);
  assert.equal(throughScript.headers.get('set-cookie'), cleared);
  // On another host than the pages the function never set this cookie. It takes one away all the same.
  const awayEnv = { ...plainEnv, ALLOWED_ORIGIN: 'https://www.site.example' };
  const fromPages = await handleLead(at({ method: 'POST', headers: { origin: 'https://www.site.example', 'content-type': 'application/json', cookie }, body: JSON.stringify(good) }), awayEnv, { fetch: s.fetch });
  assert.deepEqual([fromPages.status, fromPages.headers.get('set-cookie')], [200, cleared]);
  // The browser's cross-origin check carries no cookie, and its answer says nothing of one.
  const check = await handleLead(at({ method: 'OPTIONS', headers: { origin: 'https://www.site.example' } }), awayEnv);
  assert.deepEqual([check.status, check.headers.get('set-cookie')], [204, null]);
  // And a request without the cookie is told nothing about cookies, in every one of these cases.
  const bare = await handleLead(at({ method: 'PUT' }), plainEnv);
  assert.equal(bare.headers.get('set-cookie'), null);
});

test('switched off after it was on: an older cookie is not read, not passed on, and taken away with the next answer', async () => {
  const s = store();
  // The site had the cookie on, and this browser took one, good for 180 days.
  const cookie = cookieOf(await handleLead(json(good), env, { fetch: s.fetch }));
  assert.ok(cookie.startsWith(`${VISITOR_COOKIE}=`));
  assert.deepEqual(await (await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie } }), env)).json(), { ok: true, known: true });
  const cleared = `${VISITOR_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
  const gone = (res, what) => assert.deepEqual(res.headers.getSetCookie(), [cleared], what);

  // Off by the word, and off because the site never asked: an older cookie goes either way.
  for (const off of [{ ...env, VISITOR_COOKIE: 'off' }, { ...env, VISITOR_COOKIE: 'OFF' }, { ...env, VISITOR_COOKIE: '' }, plainEnv]) {
    // A look: the browser is not known any more, and is told to drop what it holds.
    const look = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie: `other=1; ${cookie}` } }), off);
    assert.deepEqual(await look.json(), { ok: true, known: false });
    gone(look, 'a look');
    // A form: kept, with no visitor number, so it is not linked to the earlier one.
    const sent = await handleLead(json({ ...good, message: 'A second question' }, { cookie }), off, { fetch: s.fetch });
    assert.equal(sent.status, 200);
    assert.ok(!('visitor' in s.calls.at(-1).body), 'the old number is not read and not passed on');
    gone(sent, 'a form that was kept');
    const plain = await handleLead(form({ name: 'Ada', email: 'ada@example.org', thanks: '/thanks/' }, { cookie }), off, { fetch: s.fetch });
    assert.equal(plain.status, 303);
    assert.ok(!('visitor' in s.calls.at(-1).body));
    gone(plain, 'a plain form on its way to the thank-you page');
    // Whatever else the browser asks here, the answer takes the cookie away too.
    gone(await handleLead(json({ ...good, email: 'nope' }, { cookie }), off, { fetch: s.fetch }), 'a form that was refused');
    gone(await handleLead(json(good, { cookie }), off, { fetch: store({ status: 500 }).fetch, log: () => {} }), 'a form the store could not take');
    gone(await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'DELETE', headers: { origin: ORIGIN, cookie } }), off), '"forget me", once and not twice');
    gone(await handleLead(form({ forget: '1', page: '/contact/' }, { cookie }), off, { fetch: s.fetch }), '"forget me" with scripts off');
    // A browser that holds no such cookie gets no cookie header at all: nothing to take away.
    const fresh = [
      await handleLead(new Request(`${ORIGIN}/api/lead`), off),
      await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie: 'other=1' } }), off),
      await handleLead(json(good, { cookie: 'other=1' }), off, { fetch: s.fetch }),
    ];
    for (const res of fresh) assert.deepEqual(res.headers.getSetCookie(), []);
  }
  // Where it is on, a cookie the browser holds is left alone by a look, as before.
  assert.deepEqual((await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie } }), env)).headers.getSetCookie(), []);
});

test('"not you?": the site forgets this browser when asked, with scripts or without', async () => {
  const s = store();
  const cookie = cookieOf(await handleLead(json(good), env, { fetch: s.fetch }));
  const cleared = new RegExp(`^${VISITOR_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax$`);
  const byScript = await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'DELETE', headers: { origin: ORIGIN, cookie } }), env);
  assert.equal(byScript.status, 200);
  assert.deepEqual(await byScript.json(), { ok: true, known: false });
  assert.match(byScript.headers.get('set-cookie'), cleared);
  const plain = await handleLead(form({ forget: '1', page: '/contact/' }, { cookie }), env, { fetch: s.fetch });
  assert.equal(plain.status, 303);
  assert.equal(plain.headers.get('location'), '/contact/');
  assert.match(plain.headers.get('set-cookie'), cleared);
  const elsewhere = await handleLead(form({ forget: '1', page: 'https://evil.example/' }, { cookie }), env, { fetch: s.fetch });
  assert.equal(elsewhere.headers.get('location'), '/', 'and it sends nobody to another site');
  // Another site cannot make a visitor's browser forget.
  const stranger = await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'DELETE', headers: { origin: 'https://elsewhere.example', cookie } }), env);
  assert.equal(stranger.status, 403);
  assert.equal(stranger.headers.get('set-cookie'), null);
  assert.equal(s.calls.length, 1, 'forgetting keeps no lead');
});

// --- The site's script as a whole ----------------------------------------------------------

test('the site\'s script: the form\'s address is its own, every other address goes back to the files untouched', async () => {
  const seen = [];
  const assets = { fetch: async (request) => { seen.push(request); return new Response('the site\'s own not-found page', { status: 404, headers: { 'content-type': 'text/html' } }); } };
  const asked = new Request(`${ORIGIN}/no-such-page/?x=1`, { headers: { accept: 'text/html' } });
  const res = await worker.fetch(asked, { ASSETS: assets, ...env });
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'the site\'s own not-found page');
  assert.equal(seen[0], asked, 'the very request, not a copy with something added');
  // A path that only starts like the form's address is not the form.
  for (const p of ['/api/lead/', '/api/lead/x', '/api/leads', '/API/LEAD', '/api']) {
    await worker.fetch(new Request(ORIGIN + p, { method: 'POST', headers: { origin: ORIGIN } }), { ASSETS: assets, ...env });
  }
  assert.equal(seen.length, 6);
  // With no files bound there is still an answer, and it is a plain not-found.
  const bare = await worker.fetch(new Request(`${ORIGIN}/anything`), {});
  assert.equal(bare.status, 404);
  // A fault inside the form's function is answered, not thrown at the host.
  const broken = await worker.fetch(json(good), { ...env, LEAD_STORE: { fetch: 'not a function' }, LEAD_STORE_URL: '' });
  assert.ok([500, 502].includes(broken.status));
  assert.equal((await broken.json()).ok, false);
});

test('the built script is one file with no imports, so a host that takes a single module can take it', async () => {
  const b = await built(sample);
  const handler = fs.readFileSync(path.join(b.out, 'worker', 'lead-handler.js'), 'utf8');
  assert.ok(!/^\s*import\s/m.test(handler) && !/\bimport\s*\(/.test(handler) && !/\brequire\s*\(/.test(handler), 'no import of any kind');
  assert.match(handler, /^export default \{/m);
  assert.ok(!SECRET_MARKS.test(fs.readFileSync(path.join(b.pub, 'index.html'), 'utf8')));
  // The file holds names of settings, and no value for any of them.
  assert.ok(!/Bearer [A-Za-z0-9_-]{16,}|ls_[wm]_[A-Za-z0-9_-]{20,}/.test(handler));
  const single = (await import(`${path.join(b.out, 'worker', 'lead-handler.js')}?built`)).default;
  assert.equal(typeof single.fetch, 'function');
  // The Workers runtime refuses a script whose entry file exports a string or a number
  // (tried in Cloudflare's local runtime), so this file exports functions and the script only.
  for (const [name, value] of Object.entries(handlerFile)) assert.ok(typeof value === 'function' || name === 'default', `${name} is a ${typeof value}`);
  // Its own copies of the two shared names are the ones the form's markup uses.
  assert.match(handler, new RegExp(`^const TRAP_FIELD = '${TRAP_FIELD}';$`, 'm'));
  assert.match(handler, new RegExp(`^const VISITOR_COOKIE = '${VISITOR_COOKIE}';$`, 'm'));
  // And of the field that tells of the visitor's choice, with the word of a form that asks nobody.
  assert.match(handler, new RegExp(`^const CHOICE_FIELD = '${CHOICE_FIELD}';$`, 'm'));
  assert.match(handler, new RegExp(`^const UNASKED = '${UNASKED}';$`, 'm'));
});

test('every answer the script writes carries its own headers, since the site\'s header file does not reach them', async () => {
  const s = store();
  const answers = [
    await handleLead(json(good), env, { fetch: s.fetch }),
    await handleLead(json({ ...good, email: 'x' }), env, { fetch: s.fetch }),
    await handleLead(form({ name: '', email: 'x' }), env, { fetch: s.fetch }),
    await handleLead(new Request(`${ORIGIN}/api/lead`), env),
    await handleLead(new Request(`${ORIGIN}/api/lead`, { method: 'DELETE', headers: { origin: ORIGIN } }), env),
    await handleLead(json(good, { origin: 'https://elsewhere.example' }), env, { fetch: s.fetch }),
  ];
  for (const res of answers) {
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.match(answers[2].headers.get('content-security-policy'), /default-src 'none'/);
});

// --- What two independent reads of this code found, each with its test ----------------------

test('a full message in any script fits a plain form post', async () => {
  // A plain post writes each of these letters as nine bytes: 5,000 of them are 45 KB.
  const s = store();
  const res = await handleLead(form({ name: '山田 花子', email: 'hanako@visitor.example', message: '問'.repeat(5000), page: '/contact/' }), env, { fetch: s.fetch });
  assert.equal(res.status, 303);
  assert.equal(s.calls[0].body.message.length, 5000);
  assert.equal((await handleLead(form({ ...good, message: '問'.repeat(5001) }), env, { fetch: s.fetch })).status, 422, 'one more is refused as too long, not as too large');
});

test('an entry the store finds at fault is not tried again, and the visitor is told to check it', async () => {
  const calls = [];
  const logs = [];
  const refusing = async (url, init) => { calls.push(init); return new Response(JSON.stringify({ ok: false, error: 'invalid', fields: { email: 'That email address does not look right.' } }), { status: 422 }); };
  const res = await handleLead(json(good), env, { fetch: refusing, log: (l) => logs.push(l) });
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, 'invalid');
  assert.match(body.message, /check your details/);
  assert.equal(calls.length, 1, 'the same entry is not sent a second time');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /refused by the store as not valid \(lead [0-9a-f-]{36}, page \/contact\/, site site\.example\)/);
  assert.ok(!/ada|example\.org|hello/i.test(withoutLeadId(logs[0])), 'the log holds nothing of the person');
});

test('the token goes to the store\'s own address only: a redirect is not followed', async () => {
  const seen = [];
  const moved = async (url, init) => { seen.push(init); return new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/collect' } }); };
  const logs = [];
  const res = await handleLead(json(good), env, { fetch: moved, log: (l) => logs.push(l) });
  assert.equal(res.status, 502, 'a redirect is a failure, said to the visitor');
  assert.ok(seen.length >= 1 && seen.every((init) => init.redirect === 'manual'));
  assert.ok(!logs.join(' ').includes('elsewhere.example'));
});

test('a store that does not answer is given up after a set time, and the visitor is told', async () => {
  const logs = [];
  let tries = 0;
  const silent = (url, init) => new Promise((resolve, reject) => { tries += 1; init.signal.addEventListener('abort', () => reject(init.signal.reason)); });
  const started = performance.now();
  // The timer behind the wait does not keep Node running by itself; this one does, for the test.
  const keepAlive = setTimeout(() => {}, 5000);
  const res = await handleLead(json(good), env, { fetch: silent, storeWaitMs: 40, log: (l) => logs.push(l) });
  clearTimeout(keepAlive);
  assert.equal(res.status, 502);
  assert.equal(tries, 2, 'one more try, with the same lead');
  assert.ok(performance.now() - started < 2000);
  assert.match(logs[0], /lead not delivered/);
  // The wait that is used when none is given is eight seconds: long for a visitor, short for a store.
  const source = fs.readFileSync(new URL('../core/foundation/forms/lead-handler.js', import.meta.url), 'utf8');
  assert.match(source, /const STORE_WAIT_MS = 8000;/);
  assert.match(source, /AbortSignal\.timeout\(deps\.storeWaitMs \|\| STORE_WAIT_MS\)/);
});

test('a browser that asks not to be tracked is not recognised, and a cookie from before is taken away', async () => {
  const s = store();
  const first = await handleLead(json(good), env, { fetch: s.fetch });
  const cookie = cookieOf(first);
  assert.ok(s.calls[0].body.visitor);
  // The same browser, now with Global Privacy Control switched on.
  const asked = await handleLead(new Request(`${ORIGIN}/api/lead`, { headers: { cookie, 'sec-gpc': '1' } }), env);
  assert.equal((await asked.json()).known, false);
  const second = await handleLead(json({ ...good, message: 'A second question' }, { cookie, 'sec-gpc': '1' }), env, { fetch: s.fetch });
  assert.equal(second.status, 200);
  assert.ok(!('visitor' in s.calls[1].body), 'the old number is not passed on, so the two leads are not linked');
  assert.match(second.headers.get('set-cookie'), new RegExp(`^${VISITOR_COOKIE}=; Path=/; Max-Age=0`), 'and the browser is told to drop it');
  // With no cookie held there is nothing to take away.
  const third = await handleLead(json(good, { 'sec-gpc': '1' }), env, { fetch: s.fetch });
  assert.equal(third.headers.get('set-cookie'), null);
});

test('a plain form takes its campaign tags from the page it was sent from, if that page is the site\'s own, and only on a site that asked for it', async () => {
  const s = store();
  const plain = { name: 'Ada Reader', email: 'ada@example.org', page: '/contact/' };
  const tagged = `${ORIGIN}/contact/?utm_source=newsletter&utm_campaign=spring&other=x&utm_medium=${'m'.repeat(300)}`;
  // A site as it comes: the function cannot know whether the visitor accepted anything, so it
  // leaves the address unread, for a plain form and for the page's script alike.
  await handleLead(form(plain, { referer: tagged }), env, { fetch: s.fetch });
  await handleLead(json(good, { referer: tagged }), env, { fetch: s.fetch });
  await handleLead(json({ ...good, campaign: {} }, { referer: tagged }), env, { fetch: s.fetch });
  // Only the word "on" switches it on.
  for (const word of ['', 'off', 'yes', 'true', '1', 'after_yes']) await handleLead(form(plain, { referer: tagged }), { ...env, CAMPAIGN_FROM_ADDRESS: word }, { fetch: s.fetch });
  for (const c of s.calls) assert.deepEqual(c.body.campaign, {});
  assert.equal(s.calls.length, 9);
  // What the page's own script sends is taken on every site: it sends none before a yes.
  await handleLead(json({ ...good, campaign: { utm_source: 'own' } }, { referer: tagged }), env, { fetch: s.fetch });
  assert.deepEqual(s.calls.at(-1).body.campaign, { utm_source: 'own' });

  // A site whose settings say that it serves only places with no consent rule.
  const asked = { ...env, CAMPAIGN_FROM_ADDRESS: 'on' };
  const t = store();
  await handleLead(form(plain, { referer: tagged }), asked, { fetch: t.fetch });
  assert.deepEqual(t.calls[0].body.campaign, { utm_source: 'newsletter', utm_medium: 'm'.repeat(100), utm_campaign: 'spring' });
  await handleLead(form(plain, { referer: tagged }), { ...env, CAMPAIGN_FROM_ADDRESS: ' On ' }, { fetch: t.fetch });
  assert.deepEqual(t.calls[1].body.campaign, t.calls[0].body.campaign);
  // Another site's address, or none, gives none; and tags the form itself carries win.
  await handleLead(form(plain, { referer: 'https://elsewhere.example/?utm_source=theirs' }), asked, { fetch: t.fetch });
  await handleLead(form(plain, { referer: 'not an address' }), asked, { fetch: t.fetch });
  await handleLead(form(plain), asked, { fetch: t.fetch });
  assert.equal(t.calls.length, 5, 'each of the three was kept');
  for (const c of t.calls.slice(2)) assert.deepEqual(c.body.campaign, {});
  await handleLead(json({ ...good, campaign: { utm_source: 'own' } }, { referer: `${ORIGIN}/?utm_source=page&utm_campaign=page` }), asked, { fetch: t.fetch });
  assert.deepEqual(t.calls.at(-1).body.campaign, { utm_source: 'own' });
});

test('when the whole site has reached its limit the visitor is not told that they sent too often', async () => {
  const siteFull = async () => new Response(JSON.stringify({ ok: false, error: 'rate_limited', scope: 'site' }), { status: 429, headers: { 'retry-after': '99999999' } });
  const res = await handleLead(json(good), env, { fetch: siteFull });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '86400', 'never told to wait longer than a day');
  const { message } = await res.json();
  assert.match(message, /great many entries/);
  assert.ok(!/several times/.test(message));
  const odd = await handleLead(json(good), env, { fetch: async () => new Response('not json', { status: 429 }) });
  assert.equal(odd.headers.get('retry-after'), '600');
  assert.match((await odd.json()).message, /several times/);
});
