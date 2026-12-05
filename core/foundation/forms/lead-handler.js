// The one part of a site that is not static: it takes a lead form.
//
// A portable handler: a standard Request goes in, a standard Response comes
// out. It runs unchanged in a Cloudflare Worker (see worker.js), in Node 22,
// or anywhere else with the Fetch API. It holds no secret; what it needs comes
// in through `env`, which the host fills from its own secret store:
//
//   LEAD_STORE_URL    where accepted leads are posted, as JSON (required)
//   LEAD_STORE_TOKEN  sent to the store as a bearer token (optional)
//   ALLOWED_ORIGIN    the site's origin, when this handler runs on another host
//                     than the pages; it then answers the browser's cross-origin
//                     checks for that one origin and sends people back to it
//   THANKS_PATH       where a plain form post is sent after success
//
// Never deployed. Run only by the local tests and the check command.

const MAX_BODY = 16 * 1024;
const MIN_FILL_MS = 1500;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
// Every control character but the line feed; carriage returns become line feeds first.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
const SAFE_PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,300}$/;
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
// The trap field's name. Neither it nor its label is a word a browser fills in by itself
// ("website", "company", "address", "url"): a filled trap drops the lead without a word,
// so a browser's autofill must never be what fills it.
export const TRAP_FIELD = 'hold_blank';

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

function respond(wantsJson, status, body, extra = {}, home = '') {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra };
  if (wantsJson) return new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' } });
  if (body.ok) return new Response(null, { status: 303, headers: { ...headers, location: home + body.thanks } });
  const safe = String(body.message).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not sent</title><p>${safe}</p><p><a href="${home}/">Back to the site</a></p></html>`;
  return new Response(page, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

export function validateLead(input) {
  const fields = {};
  const name = text(input.name, 101);
  const email = text(input.email, 255).toLowerCase();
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
  return { ok: !Object.keys(fields).length, fields, lead: { name, email, message, offers, page, campaign } };
}

export async function handleLead(request, env = {}, deps = {}) {
  const send = deps.fetch || fetch;
  const log = deps.log || ((line) => console.error(line));
  const url = new URL(request.url);
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const wantsJson = type === 'application/json' || (request.headers.get('accept') || '').includes('application/json');

  // The pages' own origin. When the handler runs on another host, the browser must be told that
  // this one origin may call it, and people are sent back there, not to this host.
  const siteOrigin = env.ALLOWED_ORIGIN || url.origin;
  const away = siteOrigin !== url.origin;
  const cors = away ? { 'access-control-allow-origin': siteOrigin, vary: 'origin' } : {};
  const home = away ? siteOrigin : '';
  const answer = (status, body, extra = {}) => respond(wantsJson, status, body, { ...cors, ...extra }, home);
  const fail = (status, error, message, extra) => answer(status, { ok: false, error, message }, extra);
  const fromSite = request.headers.get('origin') === siteOrigin;

  if (request.method === 'OPTIONS' && away) {
    if (!fromSite) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type, accept', 'access-control-max-age': '86400' } });
  }
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'This address only takes a form.', { allow: 'POST' });

  // Only the site's own pages may post here.
  if (!fromSite) return fail(403, 'forbidden_origin', 'This form can only be sent from the site itself.');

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

  const thanks = typeof input.thanks === 'string' && SAFE_PATH.test(input.thanks) ? input.thanks : (env.THANKS_PATH || '/');

  // The trap: a field people never see. A filled one gets an answer that looks like success, and nothing is kept.
  if (String(input[TRAP_FIELD] ?? '').trim() !== '') return answer(200, { ok: true, thanks });

  // A form filled faster than a person can type. The sender is told, so a real person can try again.
  if (input.elapsed_ms !== undefined && !(Number(input.elapsed_ms) >= MIN_FILL_MS)) return fail(422, 'too_fast', 'That was quick. Please send the form once more.');

  const checked = validateLead(input);
  if (!checked.ok) {
    return answer(422, { ok: false, error: 'invalid', message: Object.values(checked.fields).join(' '), fields: checked.fields });
  }

  // A lead is never dropped quietly: with nowhere to put it, the visitor is told to write instead.
  if (!env.LEAD_STORE_URL) {
    log('lead not kept: no lead store is set (LEAD_STORE_URL)');
    return fail(503, 'not_configured', 'We could not take your details just now. Please write to us directly.');
  }

  const lead = {
    id: crypto.randomUUID(),
    received_at: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    site: url.host,
    ...checked.lead,
  };
  try {
    const res = await send(env.LEAD_STORE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(env.LEAD_STORE_TOKEN ? { authorization: `Bearer ${env.LEAD_STORE_TOKEN}` } : {}) },
      body: JSON.stringify(lead),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`store answered ${res.status}`);
  } catch (e) {
    // The visitor is told; the host's log is told too, or a store that is down loses leads unseen.
    // The line names the lead's id, the page and the reason, and nothing of the person.
    // An address in the reason is left out: it may be the store's own, which the log's readers need not hold.
    log(`lead not delivered: ${String(e?.message || e).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(an address)').slice(0, 120)} (lead ${lead.id}, page ${lead.page}, site ${lead.site})`);
    return fail(502, 'not_delivered', 'We could not take your details just now. Please try again, or write to us directly.');
  }
  return answer(200, { ok: true, thanks });
}
