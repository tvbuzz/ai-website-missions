// The one part of a site that is not static: it takes a lead form.
//
// A portable handler: a standard Request goes in, a standard Response comes
// out. It runs unchanged in a Cloudflare Worker (see worker.js), in Node 22,
// or anywhere else with the Fetch API. It holds no secret; what it needs comes
// in through `env`, which the host fills from its own secret store:
//
//   LEAD_STORE_URL    where accepted leads are posted, as JSON (required)
//   LEAD_STORE_TOKEN  sent to the store as a bearer token (optional)
//   ALLOWED_ORIGIN    the site's origin, if it differs from the request's own
//   THANKS_PATH       where a plain form post is sent after success
//
// Never deployed. Run only by the local tests and the check command.

const MAX_BODY = 16 * 1024;
const MIN_FILL_MS = 1500;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const SAFE_PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,300}$/;
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

const text = (v, max) => String(v ?? '').replace(CONTROL, '').trim().slice(0, max);

function respond(wantsJson, status, body, extra = {}) {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra };
  if (wantsJson) return new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' } });
  if (body.ok) return new Response(null, { status: 303, headers: { ...headers, location: body.thanks } });
  const safe = String(body.message).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not sent</title><p>${safe}</p><p><a href="/">Back to the site</a></p></html>`;
  return new Response(page, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

export function validateLead(input) {
  const fields = {};
  const name = text(input.name, 101);
  const email = text(input.email, 255).toLowerCase();
  const message = text(String(input.message ?? '').replace(/\r\n/g, '\n'), 5001);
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
  const url = new URL(request.url);
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const wantsJson = type === 'application/json' || (request.headers.get('accept') || '').includes('application/json');
  const fail = (status, error, message, extra) => respond(wantsJson, status, { ok: false, error, message }, extra);

  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'This address only takes a form.', { allow: 'POST' });

  // Only the site's own pages may post here.
  if (request.headers.get('origin') !== (env.ALLOWED_ORIGIN || url.origin)) return fail(403, 'forbidden_origin', 'This form can only be sent from the site itself.');

  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return fail(413, 'too_large', 'That is too much text for this form.');
  let input;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY) return fail(413, 'too_large', 'That is too much text for this form.');
    if (type === 'application/json') input = JSON.parse(body);
    else if (type === 'application/x-www-form-urlencoded') input = Object.fromEntries(new URLSearchParams(body));
    else return fail(415, 'unsupported_type', 'This form was sent in a way we cannot read.');
  } catch {
    return fail(400, 'bad_request', 'This form was sent in a way we cannot read.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'bad_request', 'This form was sent in a way we cannot read.');

  const thanks = SAFE_PATH.test(String(input.thanks ?? '')) ? input.thanks : (env.THANKS_PATH || '/');

  // The trap: a field people never see. A filled one gets an answer that looks like success, and nothing is kept.
  if (String(input.website ?? '').trim() !== '') return respond(wantsJson, 200, { ok: true, thanks });

  // A form filled faster than a person can type. The sender is told, so a real person can try again.
  if (input.elapsed_ms !== undefined && !(Number(input.elapsed_ms) >= MIN_FILL_MS)) return fail(422, 'too_fast', 'That was quick. Please send the form once more.');

  const checked = validateLead(input);
  if (!checked.ok) {
    return respond(wantsJson, 422, { ok: false, error: 'invalid', message: Object.values(checked.fields).join(' '), fields: checked.fields });
  }

  // A lead is never dropped quietly: with nowhere to put it, the visitor is told to write instead.
  if (!env.LEAD_STORE_URL) return fail(503, 'not_configured', 'We could not take your details just now. Please write to us directly.');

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
  } catch {
    return fail(502, 'not_delivered', 'We could not take your details just now. Please try again, or write to us directly.');
  }
  return respond(wantsJson, 200, { ok: true, thanks });
}
