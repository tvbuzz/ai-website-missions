// The one part of a site that is not static: it takes a lead form.
//
// One file with no imports, on purpose: it is also the site's whole Worker
// script (the default export at the end), and a script goes up as one module.
// handleLead is portable: a standard Request goes in, a standard Response comes
// out. It runs unchanged in a Cloudflare Worker, in Node 22, or anywhere else
// with the Fetch API and Web Crypto.
//
// It holds no secret. What it needs comes in through `env`, which the host
// fills from its own secret store, never from a page or from this repository:
//
//   LEAD_STORE        the lead store, as a service binding (its fetch is used), or
//   LEAD_STORE_URL    the address accepted leads are posted to, as JSON. One of the two is required
//   LEAD_STORE_TOKEN  this site's write token for the store, sent as a bearer token.
//                     The store reads the site from the token alone, so a site can
//                     only ever add to its own leads. It also keys the visitor cookie
//                     and the sender's fingerprint, so without it neither exists.
//                     With LEAD_STORE bound and no token, a form is answered "write
//                     to us directly" at once, and the store is not asked
//   LEAD_LIMITER      optional: a Cloudflare rate limit binding, a first fence against bursts
//   ALLOWED_ORIGIN    the site's origin, when this handler runs on another host
//                     than the pages; it then answers the browser's cross-origin
//                     checks for that one origin and sends people back to it
//   THANKS_PATH       where a plain form post is sent after success
//   LEAD_PATH         the form's address on the site (default /api/lead)
//   VISITOR_COOKIE    "on" to set the cookie that recognises a returning visitor. It is
//                     off unless a site asks for it, so that a site as it comes sets no
//                     cookie of this kind. While it is off, a cookie that a browser
//                     still holds from before is never read, and is taken away with the
//                     next answer that browser gets from here. While it is on, the cookie
//                     goes by the visitor's choice, as said below
//   CAMPAIGN_FROM_ADDRESS  "on" to read campaign tags from the address of the page a form
//                     was sent from, when the form itself says nothing of them (a plain
//                     post, with scripts off). Off unless a site's settings say that it
//                     serves only places with no consent rule: the function cannot know
//                     whether a visitor accepted in the site's consent gate, so on a site as
//                     it comes it takes only the tags that the page's own script sent
//   CAMPAIGN_TAGS     the site's way with campaign tags, as its build chose it (campaign.js):
//                     "none", "after_yes" or "unasked". Only "none" changes anything here:
//                     a site built to keep no campaign tags has no page that sends them, so
//                     a campaign field in a post, or a tag in a plain post's own fields, is
//                     dropped before the lead goes to the store, whoever sent it. No setting,
//                     or any other word, keeps them as before: a site with a consent gate
//                     takes the page's tags after a yes, and the function cannot know of it
//
// The form's address answers three methods:
//   POST    takes a form (JSON from the page's script, or a plain form post)
//   GET     says whether this browser has handed in a form before: { known }
//   DELETE  forgets this browser (so does a plain post with a field "forget"). The page asks
//           for it at "Not you?", and also when the visitor says no: at a click on Decline,
//           and on the next page with a form after Global Privacy Control was turned on
//           (returning.js), so that a cookie goes at once and not with the next form
//
// A visitor's no holds for all that a form keeps about them, on every site. A form tells the
// function of the visitor's choice in its field "consent" (choice.js, lead-form.js), and the
// browser may say "do not sell or share" for itself (the header Sec-GPC):
//   "no", or Sec-GPC   the lead carries no campaign tag, by whichever way one came: sent by
//                      the page, or standing in the address of the page the form was sent
//                      from. No cookie is set, and one that the browser still holds is taken
//                      away
//   "yes"              the cookie is set, where the site asked for it
//   "unasked"          the form of a site that does not wait for a yes, from a visitor who
//                      has not chosen: the cookie is set, where the site asked for it
//   nothing else       the form of a site that waits for the visitor's yes, before one: no
//                      cookie is set, and one that the browser still holds is taken away.
//                      So also for a post that names no choice at all
// With scripts off a form says only what it came with, so there the function can go by the
// browser's header alone.
//
// What brought the visitor (the campaign tags, the first page of the visit and the host of the
// site whose link led there) goes with the lead only where it may: the lead carries a word for
// it, source_basis, "recorded", "withheld" or "off", worked out below, and with any word but
// "recorded" it carries none of the three. The page and the offer of the form itself are part
// of the enquiry and go with every lead.
//
// Never deployed. Run only by the local tests, the check command and the lead store's trials.

// A plain form post writes one letter of many scripts as nine bytes, so the 5,000 letters a
// message may have can come to 45 KB before they are read.
const MAX_BODY = 64 * 1024;
const STORE_WAIT_MS = 8000;
const MIN_FILL_MS = 1500;
// The same rule as the lead store's (lead-store/src/util.js), kept the same by a test: a form
// that passes here and is refused there could never be sent, however often it was tried.
// The first part may hold letters of any script, but no blank, no control or unseen mark and
// nothing else that shows as nothing: the address would not be what it looks like.
const EMAIL = /^[^\s@<>",;:\\()[\]\p{C}\p{Default_Ignorable_Code_Point}\u2800]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/u;
// What is taken off either end of a pasted address, as a blank is: the same as the lead
// store's, kept the same by a test. Inside an address such a mark is refused.
const EMAIL_EDGES = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]+|[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]+$/gu;
// Every control character but the line feed; carriage returns become line feeds first.
// With them go the characters that turn the direction of the text around, which can make
// a line read as something it is not.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const SAFE_PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,300}$/;
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
// The host of the site whose link brought a visitor: the same rule as the lead store's
// (lead-store/src/validate.js, REFERRER_HOST), kept the same by a test.
const REFERRER_HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
// The trap field's name and the visitor cookie's name: copies of the two in names.js, kept
// the same by a test. They are not exported: this file is a Worker's entry file, and the
// runtime refuses one that exports a string. The cookie holds a random number and its
// signature, nothing of the person.
const TRAP_FIELD = 'hold_blank';
const VISITOR_COOKIE = '__Host-lv';
// The field by which a form tells of the visitor's choice, and the word of a form whose site
// does not wait for a yes: copies of the two in choice.js, kept the same by a test.
const CHOICE_FIELD = 'consent';
const UNASKED = 'unasked';
const VISITOR_DAYS = 180;
const STORE_PATH = 'https://lead-store/v1/leads';

const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim().slice(0, max);

// Reads a body up to a limit in bytes, and stops reading there, whatever the request said its length was.
async function readBody(request, max) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

// The headers file of the static site does not reach an answer that a script writes,
// so every answer from here carries its own.
const OWN_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };

function respond(wantsJson, status, body, extra = {}, home = '') {
  const headers = new Headers({ ...OWN_HEADERS });
  for (const [k, v] of Object.entries(extra)) {
    if (Array.isArray(v)) for (const one of v) headers.append(k, one);
    else if (v !== undefined && v !== null) headers.set(k, v);
  }
  if (wantsJson) { headers.set('content-type', 'application/json; charset=utf-8'); return new Response(JSON.stringify(body), { status, headers }); }
  if (body.ok) { headers.set('location', home + (body.thanks || '/')); return new Response(null, { status: 303, headers }); }
  const safe = String(body.message).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not sent</title><p>${safe}</p><p><a href="${home}/">Back to the site</a></p></html>`;
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return new Response(page, { status, headers });
}

export function validateLead(input) {
  const fields = {};
  const name = text(input.name, 101);
  // The address is read as it was typed, with only what shows as nothing taken off its ends
  // (a blank, or an unseen mark that a paste brought along): such a mark inside it is refused
  // by the rule, never taken out.
  const email = String(input.email ?? '').replace(EMAIL_EDGES, '').slice(0, 255).toLowerCase();
  const message = text(input.message, 5001);
  if (!name) fields.name = 'Please give your name.';
  else if (name.length > 100 || /https?:\/\/|\n/i.test(name)) fields.name = 'That name does not look right.';
  if (!email) fields.email = 'Please give your email address.';
  else if (email.length > 254 || !EMAIL.test(email)) fields.email = 'That email address does not look right.';
  if (message.length > 5000) fields.message = 'Please keep the message under 5,000 characters.';
  const offers = (Array.isArray(input.offers) ? input.offers : String(input.offers ?? '').split(',')).map((o) => String(o).trim()).filter(Boolean);
  if (offers.length > 10 || offers.some((o) => !/^[a-z0-9-]{1,60}$/.test(o))) fields.offers = 'Unknown offer.';
  const page = SAFE_PATH.test(String(input.page ?? '')) ? String(input.page) : '/';
  const campaign = {};
  const given = input.campaign && typeof input.campaign === 'object' ? input.campaign : input;
  for (const k of CAMPAIGN) if (given[k]) campaign[k] = text(given[k], 100);
  // What brought the visitor, beside the tags: the page's script sends them with the tags, in
  // the same object and under the same rule (campaign.js). The first page of the visit, as a
  // path of this site, and the host alone of the site whose link led there.
  const visit = input.campaign && typeof input.campaign === 'object' ? input.campaign : {};
  const landing = SAFE_PATH.test(String(visit.landing ?? '')) ? String(visit.landing) : '';
  const from = String(visit.from ?? '').toLowerCase();
  const referrer = REFERRER_HOST.test(from) ? from : '';
  return { ok: !Object.keys(fields).length, fields, lead: { name, email, message, offers, page, campaign, landing, referrer } };
}

// --- Signing, for the visitor cookie and the sender's fingerprint -------------------------

const utf8 = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sign(key, purpose, value) {
  const k = await crypto.subtle.importKey('raw', utf8.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8.encode(`${purpose}\n${value}`)));
  return b64url(mac.slice(0, 16));
}
// Compares in the same time whether the first or the last character differs.
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// One sender is one IPv4 address, or one IPv6 network of the usual home size (the first 64 bits):
// a single IPv6 subscriber holds billions of addresses, and each would count as a new sender.
export function senderNetwork(ip) {
  const raw = String(ip || '').trim().toLowerCase();
  if (!raw) return '';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(raw);
  if (mapped) return mapped[1];
  if (!raw.includes(':')) return raw.slice(0, 45);
  const [head, tail = ''] = raw.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = raw.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':').slice(0, 45);
}

// The sender, as the lead store may know it: a keyed fingerprint of the network address.
// The address itself never leaves this function and is kept nowhere. Only someone who holds
// this site's token could try addresses against a fingerprint, and the store keeps no token.
async function senderKey(request, key) {
  const network = senderNetwork(request.headers.get('cf-connecting-ip'));
  if (!key || !network) return '';
  return sign(key, 'sender', network);
}

function cookieValue(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return '';
}
// The visitor's number from the cookie, if this site signed it; otherwise nothing.
async function knownVisitor(request, key) {
  if (!key) return '';
  const [id, mac] = cookieValue(request, VISITOR_COOKIE).split('.');
  if (!id || !mac || !/^[A-Za-z0-9_-]{16,32}$/.test(id)) return '';
  return same(mac, await sign(key, 'visitor', id)) ? id : '';
}
const setVisitor = async (id, key) => `${VISITOR_COOKIE}=${id}.${await sign(key, 'visitor', id)}; Path=/; Max-Age=${VISITOR_DAYS * 86400}; Secure; HttpOnly; SameSite=Lax`;
const clearVisitor = `${VISITOR_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;

export async function handleLead(request, env = {}, deps = {}) {
  const send = deps.fetch || (env.LEAD_STORE ? (url, init) => env.LEAD_STORE.fetch(url, init) : fetch);
  const storeUrl = env.LEAD_STORE_URL || (env.LEAD_STORE ? STORE_PATH : '');
  const log = deps.log || ((line) => console.error(line));
  const key = env.LEAD_STORE_TOKEN || '';
  const url = new URL(request.url);
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const wantsJson = type === 'application/json' || (request.headers.get('accept') || '').includes('application/json');

  // The pages' own origin. When the handler runs on another host, the browser must be told that
  // this one origin may call it, and people are sent back there, not to this host.
  const siteOrigin = env.ALLOWED_ORIGIN || url.origin;
  const away = siteOrigin !== url.origin;
  const cors = away ? { 'access-control-allow-origin': siteOrigin, vary: 'origin' } : {};
  const home = away ? siteOrigin : '';
  // The cookie is off unless the site asked for it. Only the word "on" switches it on: no
  // setting, an empty one, or any other word leaves it off.
  const askedFor = String(env.VISITOR_COOKIE || '').trim().toLowerCase() === 'on';
  // Off on a site that had it on before: a browser may still hold a cookie, for up to 180
  // days. Nothing reads it any more. Every answer that is built below for a request that
  // carries one, whatever was asked, tells the browser to drop it; so also on another host
  // than the pages, where this function never set one. Two answers are not built from the
  // request and say nothing of cookies: the answer to a browser's cross-origin check, which
  // carries no cookie, and the script's last word when this function itself fails (a 500).
  const leftOver = !askedFor && cookieValue(request, VISITOR_COOKIE) ? { 'set-cookie': clearVisitor } : {};
  const answer = (status, body, extra = {}, asJson = wantsJson) => respond(asJson, status, body, { ...cors, ...leftOver, ...extra }, home);
  const fail = (status, error, message, extra) => answer(status, { ok: false, error, message }, extra);
  const fromSite = request.headers.get('origin') === siteOrigin;
  // The cookie is the site's own, so it exists only where the site asked for it, and the
  // handler runs on the site's host and has a key to sign with.
  const cookies = askedFor && !away && Boolean(key);
  // A browser that says "do not sell or share" (Global Privacy Control) is not recognised
  // and not remembered, a cookie it still holds from before is taken away with its next form,
  // and no campaign tag is kept with a form that it sends.
  const optedOut = request.headers.get('sec-gpc') === '1';

  if (request.method === 'OPTIONS' && away) {
    if (!fromSite) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type, accept', 'access-control-max-age': '86400' } });
  }

  // Has this browser handed in a form before? Says yes or no, and nothing about the person.
  if (request.method === 'GET' || request.method === 'HEAD') {
    const known = cookies && !optedOut ? Boolean(await knownVisitor(request, key)) : false;
    return answer(200, { ok: true, known }, { vary: 'cookie' }, true);
  }
  if (request.method === 'DELETE') {
    if (!fromSite) return fail(403, 'forbidden_origin', 'This can only be asked from the site itself.');
    return answer(200, { ok: true, known: false }, cookies ? { 'set-cookie': clearVisitor } : {}, true);
  }
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'This address only takes a form.', { allow: 'GET, POST, DELETE' });

  // Only the site's own pages may post here.
  if (!fromSite) return fail(403, 'forbidden_origin', 'This form can only be sent from the site itself.');

  // A first fence against a burst from one sender, where the host offers one. It counts every
  // post, also the ones refused below. If the fence itself fails, the form goes on: the lead
  // store keeps the limit that counts.
  const sender = await senderKey(request, key);
  if (env.LEAD_LIMITER && sender) {
    try {
      const { success } = await env.LEAD_LIMITER.limit({ key: sender });
      if (!success) return fail(429, 'rate_limited', 'This form was sent several times in a short while. Please wait a minute and try again, or write to us directly.', { 'retry-after': '60' });
    } catch { /* the fence is down: go on */ }
  }

  let input;
  try {
    const body = await readBody(request, MAX_BODY);
    if (body === null) return fail(413, 'too_large', 'That is too much text for this form.');
    if (type === 'application/json') input = JSON.parse(body);
    else if (type === 'application/x-www-form-urlencoded') input = Object.fromEntries(new URLSearchParams(body));
    else return fail(415, 'unsupported_type', 'This form was sent in a way we cannot read.');
  } catch {
    return fail(400, 'bad_request', 'This form was sent in a way we cannot read.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'bad_request', 'This form was sent in a way we cannot read.');

  // "Not you?" with scripts off: a plain post with a field named "forget" forgets this browser.
  if (input.forget !== undefined) {
    const back = typeof input.page === 'string' && SAFE_PATH.test(input.page) ? input.page : '/';
    return answer(200, { ok: true, known: false, thanks: back }, cookies ? { 'set-cookie': clearVisitor } : {});
  }

  const thanks = typeof input.thanks === 'string' && SAFE_PATH.test(input.thanks) ? input.thanks : (env.THANKS_PATH || '/');

  // The trap: a field people never see. A filled one gets an answer that looks like success, and nothing is kept.
  if (String(input[TRAP_FIELD] ?? '').trim() !== '') return answer(200, { ok: true, thanks });

  // A form filled faster than a person can type. The sender is told, so a real person can try again.
  if (input.elapsed_ms !== undefined && !(Number(input.elapsed_ms) >= MIN_FILL_MS)) return fail(422, 'too_fast', 'That was quick. Please send the form once more.');

  const checked = validateLead(input);
  if (!checked.ok) {
    return answer(422, { ok: false, error: 'invalid', message: Object.values(checked.fields).join(' '), fields: checked.fields });
  }

  // The visitor's choice, as the form tells it, and the browser's own signal. Either no holds
  // for everything below: the campaign tags and the cookie.
  const told = typeof input[CHOICE_FIELD] === 'string' ? input[CHOICE_FIELD] : '';
  const saidNo = optedOut || told === 'no';

  // A site built to keep no campaign tags keeps none, whoever sent the post. Only the word
  // "none" drops them: a site with a consent gate takes the page's tags after a yes.
  const keepsNone = String(env.CAMPAIGN_TAGS || '').trim().toLowerCase() === 'none';
  // Whether what brought the visitor may go with the lead (the store's word source_basis, its
  // sources.js): the tags, the landing page and the referring host, all three by one rule.
  //   off        a site that keeps none of them
  //   withheld   a no: the visitor declined, or the browser sends Global Privacy Control; or
  //              the page's script said that it kept nothing ("source": "withheld")
  //   recorded   a form that carries the field for the visitor's choice: on a site that waits
  //              for a yes (CAMPAIGN_TAGS=after_yes), the yes alone; on any other, the yes or
  //              the word its forms come with ("unasked"). A form without that field (a site
  //              with a gate that does not greet returning visitors) has only its page's script
  //              to say it, which keeps and sends nothing before a yes: its word "recorded".
  //              On a site whose settings say no consent rule applies (unasked, or no setting:
  //              an older build), a post with no such field is recorded unless its page said
  //              it kept nothing; a no or the privacy signal still withholds it
  //   withheld   any other post: on a site that waits for a yes, one before a yes, a plain post
  //              with no word, one that names no choice
  const waitsForYes = String(env.CAMPAIGN_TAGS || '').trim().toLowerCase() === 'after_yes';
  const carriesChoice = Object.prototype.hasOwnProperty.call(input, CHOICE_FIELD);
  const allows = carriesChoice ? told === 'yes' || (!waitsForYes && told === UNASKED) : waitsForYes ? input.source === 'recorded' : input.source !== 'withheld';
  const pageKeptNothing = input.source === 'withheld';
  const basis = keepsNone ? 'off' : saidNo || pageKeptNothing || !allows ? 'withheld' : 'recorded';
  checked.lead.source_basis = basis;
  // After a no the lead carries no campaign tag, whatever the form sent; nor on such a site;
  // nor where the page's script said that it kept nothing. The landing page and the host go too.
  if (basis !== 'recorded') { checked.lead.campaign = {}; checked.lead.landing = ''; checked.lead.referrer = ''; }
  // A plain form carries no campaign tags of its own. If the page it was sent from still has
  // them in its address, they are read from there: the browser names that page to its own site.
  // Only on a site that asked for it. Only the word "on" switches it on, as for the cookie.
  // Never after a no, nor on a site that keeps none. And only where the form says nothing of campaign tags: the page's script
  // always says what it found, and when it found none, or was told to send none, the address
  // of its page is not read behind its back.
  const fromAddress = String(env.CAMPAIGN_FROM_ADDRESS || '').trim().toLowerCase() === 'on';
  if (fromAddress && basis === 'recorded' && !saidNo && !keepsNone && input.campaign === undefined && !Object.keys(checked.lead.campaign).length) {
    try {
      const from = new URL(request.headers.get('referer') || '');
      if (from.origin === siteOrigin) for (const k of CAMPAIGN) { const v = text(from.searchParams.get(k), 100); if (v) checked.lead.campaign[k] = v; }
    } catch { /* no page was named, or not as an address */ }
  }

  // A lead is never dropped quietly: with nowhere to put it, the visitor is told to write instead.
  if (!storeUrl) {
    log('lead not kept: no lead store is set (LEAD_STORE or LEAD_STORE_URL)');
    return fail(503, 'not_configured', 'We could not take your details just now. Please write to us directly.');
  }
  // The same when the store is bound and this site's token for it is not set: a site that was
  // published before its token was put in place. The store takes nothing without the token, so
  // it is not asked, and the visitor is not told to try again, which could not work.
  if (env.LEAD_STORE && !key) {
    log('lead not kept: the lead store is bound, and this site\'s token for it is not set (LEAD_STORE_TOKEN)');
    return fail(503, 'not_configured', 'We could not take your details just now. Please write to us directly.');
  }

  // The cookie, where the site asked for it: only for a visitor who said yes, or whose form
  // comes from a site that does not wait for a yes and who did not say no. Anyone else is not
  // recognised and not remembered, and a cookie that their browser still holds is taken away.
  const remember = cookies && !saidNo && (told === 'yes' || told === UNASKED);
  const returning = remember ? await knownVisitor(request, key) : '';
  const visitor = returning || (remember ? b64url(crypto.getRandomValues(new Uint8Array(16))) : '');
  const forgetOld = cookies && !remember && cookieValue(request, VISITOR_COOKIE) ? { 'set-cookie': clearVisitor } : {};

  const lead = {
    id: crypto.randomUUID(),
    received_at: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    site: url.host,
    ...checked.lead,
    ...(sender ? { sender } : {}),
    ...(visitor ? { visitor } : {}),
  };
  const post = () => send(storeUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(lead),
    // The token goes to the store's own address and nowhere a redirect might point.
    redirect: 'manual',
    // A store that does not answer must not keep the visitor waiting.
    signal: AbortSignal.timeout(deps.storeWaitMs || STORE_WAIT_MS),
  });
  try {
    let res;
    // One more try when the store could not be reached or stumbled. The lead keeps its id,
    // and the store keeps one lead for one id, so a second arrival changes nothing.
    try { res = await post(); if (res.status >= 500) throw new Error(`store answered ${res.status}`); } catch { res = await post(); }
    if (res.status === 429) {
      // The store keeps the limit on how often one sender may send. The visitor is told, and nothing is kept.
      const wait = Math.min(86400, Math.max(1, Number(res.headers.get('retry-after')) || 600));
      // The store says whether it was this sender or the whole site that reached a limit.
      const told = await res.json().catch(() => ({}));
      const words = told?.scope === 'site'
        ? 'This form has taken a great many entries in the last hour and is resting. Please try again later, or write to us directly.'
        : 'This form was sent several times in a short while. Please try again later, or write to us directly.';
      return fail(429, 'rate_limited', words, { 'retry-after': String(wait) });
    }
    if (res.status === 422) {
      // The store checks every entry again and found this one at fault. Trying again as it is
      // cannot work, so the visitor is told to look at it; the fields' own words stay in the store.
      log(`lead refused by the store as not valid (lead ${lead.id}, page ${lead.page}, site ${lead.site})`);
      return fail(422, 'invalid', 'We could not take this entry as it is. Please check your details and send the form once more, or write to us directly.');
    }
    if (!res.ok) throw new Error(`store answered ${res.status}`);
  } catch (e) {
    // The visitor is told; the host's log is told too, or a store that is down loses leads unseen.
    // The line names the lead's id, the page and the reason, and nothing of the person.
    // An address in the reason is left out: it may be the store's own, which the log's readers need not hold.
    log(`lead not delivered: ${String(e?.message || e).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(an address)').slice(0, 120)} (lead ${lead.id}, page ${lead.page}, site ${lead.site})`);
    return fail(502, 'not_delivered', 'We could not take your details just now. Please try again, or write to us directly.');
  }
  // Only now, after a form was handed in and kept, is the browser given the cookie.
  return answer(200, { ok: true, thanks }, remember && visitor ? { 'set-cookie': await setVisitor(visitor, key) } : forgetOld);
}

// The site's Worker script. It takes the form's address and hands every other request back
// to the static files: once a site has a script, an address that matches no file can reach
// the script, and only the files know the site's not-found page and its redirects.
export default {
  async fetch(request, env = {}) {
    const { pathname } = new URL(request.url);
    if (pathname === (env.LEAD_PATH || '/api/lead')) {
      try {
        return await handleLead(request, env);
      } catch (e) {
        console.error(`lead form failed: ${String(e?.message || e).slice(0, 120)}`);
        return new Response(JSON.stringify({ ok: false, error: 'failed', message: 'We could not take your details just now. Please write to us directly.' }), { status: 500, headers: { ...OWN_HEADERS, 'content-type': 'application/json; charset=utf-8' } });
      }
    }
    if (!env.ASSETS) return new Response('Not found', { status: 404, headers: { ...OWN_HEADERS, 'content-type': 'text/plain; charset=utf-8' } });
    return env.ASSETS.fetch(request);
  },
};
