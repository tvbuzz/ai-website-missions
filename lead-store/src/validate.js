// Everything that arrives is checked here again, whoever sent it. The site's function
// checks a form before it passes a lead on, but a write token that leaked would let
// anyone post straight to the store, so the store trusts no caller's checking.
import { clean, oneLine, isEmail, tidyEmail, isObject } from './util.js';

const SAFE_PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,300}$/;
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
const OFFER_KEY = /^[a-z0-9-]{1,60}$/;
// The host of the site whose link brought a visitor: a host alone, lower case, no port.
export const REFERRER_HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
// What brought a lead may be kept, as the form function says (sources.js).
export const SOURCE_BASES = ['recorded', 'withheld', 'off'];
export const SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const LEAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const DEFAULT_LIMITS = Object.freeze({
  per_sender_10_minutes: 5,
  per_sender_day: 20,
  per_site_hour: 200,
  downloads_per_address_day: 3,
});
export const DEFAULT_RETENTION_DAYS = 365;
export const MAX_RETENTION_DAYS = 1095;

export function checkLead(input) {
  const errors = {};
  if (!isObject(input)) return { ok: false, errors: { body: 'A lead is one JSON object.' } };
  const id = String(input.id ?? '').toLowerCase();
  if (!LEAD_ID.test(id)) errors.id = 'A lead needs an id in UUID form.';
  const name = clean(input.name, 101);
  if (!name) errors.name = 'A name is needed.';
  else if (name.length > 100 || /https?:\/\/|\n/i.test(name)) errors.name = 'That name does not look right.';
  // The address is read as it was typed, with only what shows as nothing taken off its ends
  // (a blank, or an unseen mark that a paste brought along): such a mark inside it is refused
  // by the rule, never taken out.
  const email = tidyEmail(input.email);
  if (!isEmail(email)) errors.email = 'That email address does not look right.';
  const message = clean(input.message, 5001);
  if (message.length > 5000) errors.message = 'The message is too long.';
  const offers = Array.isArray(input.offers) ? input.offers.map((o) => String(o)) : [];
  if (offers.length > 10 || offers.some((o) => !OFFER_KEY.test(o))) errors.offers = 'Unknown offer.';
  const page = SAFE_PATH.test(String(input.page ?? '')) ? String(input.page) : '/';
  const campaign = {};
  if (isObject(input.campaign)) for (const k of CAMPAIGN) { const v = oneLine(input.campaign[k], 100); if (v) campaign[k] = v; }
  const host = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$/.test(String(input.site ?? '')) ? String(input.site) : '';
  const sender = /^[A-Za-z0-9_-]{8,64}$/.test(String(input.sender ?? '')) ? String(input.sender) : '';
  const visitor = /^[A-Za-z0-9_-]{16,32}$/.test(String(input.visitor ?? '')) ? String(input.visitor) : '';
  // What brought the lead: the page the visitor landed on and the host of the site that sent
  // them there, beside the campaign tags. The form function says whether any of it could be
  // kept (source_basis). Where it says it could not, nothing of it is kept here either, whatever
  // came with it: a leaked write token is no visitor's yes. A form function from before the word
  // says nothing, and what it sent is kept as before.
  const source_basis = SOURCE_BASES.includes(input.source_basis) ? input.source_basis : '';
  let landing = SAFE_PATH.test(String(input.landing ?? '')) ? String(input.landing) : '';
  const named = String(input.referrer ?? '').toLowerCase();
  let referrer = REFERRER_HOST.test(named) ? named : '';
  if (source_basis === 'withheld' || source_basis === 'off') { for (const k of Object.keys(campaign)) delete campaign[k]; landing = ''; referrer = ''; }
  return { ok: !Object.keys(errors).length, errors, lead: { id, name, email, message, offers: [...new Set(offers)], page, campaign, host, sender, visitor, landing, referrer, source_basis } };
}

const intBetween = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

// A site's offers, by key: { title, download_url? }. The one rule for them, whether they come
// with a whole site's settings (checkSite) or alone (direct.js, setOffers).
export function checkOffers(offersIn) {
  const offers = {};
  let error = '';
  if (!isObject(offersIn) || Object.keys(offersIn).length > 50) return { offers, error: 'offers is an object with at most fifty offers.' };
  for (const [key, o] of Object.entries(offersIn)) {
    const title = isObject(o) ? oneLine(o.title, 151) : '';
    let download = '';
    if (isObject(o) && o.download_url !== undefined && o.download_url !== null && o.download_url !== '') {
      try { const u = new URL(String(o.download_url)); if (u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 500) download = u.href; } catch { /* named below */ }
      if (!download) error = `The download of "${key}" must be an https address.`;
    }
    if (!OFFER_KEY.test(key) || !title || title.length > 150) error = error || `Offer "${key}" needs a key in small letters, digits and hyphens, and a title of at most 150 characters.`;
    offers[key] = download ? { title, download_url: download } : { title };
  }
  return { offers, error };
}

// A site's settings, as our own backend sets them. Nothing here comes from a visitor.
export function checkSite(input, before = null) {
  const errors = {};
  if (!isObject(input)) return { ok: false, errors: { body: 'The settings are one JSON object.' } };
  const pick = (k, fallback) => (input[k] !== undefined ? input[k] : (before ? before[k] : fallback));

  const name = oneLine(pick('name', ''), 101);
  if (!name || name.length > 100 || /[<>"]/.test(name)) errors.name = 'A site needs a name of at most 100 characters, without < > or ".';

  let origin = '';
  try {
    const u = new URL(String(pick('origin', '')));
    if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('not a plain https origin');
    origin = u.origin;
  } catch { errors.origin = 'The origin is the site\'s address, like https://www.example.com, and nothing after it.'; }

  const notifyTo = pick('notify_to', []);
  const notify = Array.isArray(notifyTo) ? notifyTo.map((a) => String(a).trim().toLowerCase()) : null;
  if (!notify || notify.length > 5 || notify.some((a) => !isEmail(a))) errors.notify_to = 'notify_to is a list of at most five email addresses.';

  const checkedOffers = checkOffers(pick('offers', {}));
  const offers = checkedOffers.offers;
  if (checkedOffers.error) errors.offers = checkedOffers.error;

  const retention = pick('retention_days', DEFAULT_RETENTION_DAYS);
  if (!intBetween(retention, 1, MAX_RETENTION_DAYS)) errors.retention_days = `retention_days is a whole number from 1 to ${MAX_RETENTION_DAYS}.`;

  const limitsIn = pick('limits', {});
  const limits = {};
  if (!isObject(limitsIn)) errors.limits = 'limits is an object.';
  else {
    for (const [k, v] of Object.entries(limitsIn)) {
      if (!(k in DEFAULT_LIMITS) || !intBetween(v, 1, 100000)) errors.limits = `limits may set ${Object.keys(DEFAULT_LIMITS).join(', ')}, each to a whole number from 1.`;
      else limits[k] = v;
    }
  }

  // Where a client has a CRM: the adapter's name and its plain settings. A key or password
  // is never kept here; an adapter reads its secret from the Worker's own secret store.
  const crmIn = pick('crm', null);
  let crm = null;
  if (crmIn !== null) {
    const settings = isObject(crmIn) && crmIn.settings !== undefined ? crmIn.settings : {};
    if (!isObject(crmIn) || !/^[a-z0-9-]{1,40}$/.test(String(crmIn.adapter ?? '')) || !isObject(settings) || JSON.stringify(settings).length > 2000) errors.crm = 'crm is null, or { adapter, settings } with a short adapter name and small settings.';
    else if (/"[^"]*(token|secret|password|passwd|api[-_]?key|authorization|credential)[^"]*"\s*:/i.test(JSON.stringify(settings))) errors.crm = 'crm.settings must hold no key or password. An adapter reads its secret from the Worker\'s secret store, by a name.';
    else crm = { adapter: crmIn.adapter, settings };
  }

  return { ok: !Object.keys(errors).length, errors, site: { name, origin, notify_to: notify || [], offers, retention_days: retention, limits, crm } };
}
