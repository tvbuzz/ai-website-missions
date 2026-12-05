// The few calls this module makes to Stripe, over plain fetch. No library, so the Worker
// has no dependency, and nothing here is bundled.
//
// Written to Stripe's API reference as read on 5 December 2026, version 2026-11-18.endive,
// which is also the version Stripe's own Node library pins (a test compares the two).
// Tried against a stand-in only (stand-in/stripe.js) and, for the shape of each request,
// against Stripe's published mock where it is installed. Never against Stripe.

export const STRIPE_API_VERSION = '2026-11-18.endive';
export const STRIPE_API_BASE = 'https://api.stripe.com';

export class StripeError extends Error {
  constructor(message, { status = 0, code = null, type = null } = {}) {
    super(message);
    this.name = 'StripeError';
    this.status = status;
    this.code = code;
    this.type = type;
  }
}

// Stripe takes form fields, with nesting written as a[b][0][c]=value.
export function formEncode(params) {
  const pairs = [];
  const walk = (value, key) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${key}[${i}]`));
    else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, key ? `${key}[${k}]` : k);
    else pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  };
  walk(params, '');
  return pairs.join('&');
}

const ID = /^[A-Za-z0-9_]{1,255}$/;
function idOf(value, what) {
  if (typeof value !== 'string' || !ID.test(value)) throw new StripeError(`not a Stripe ${what} id`, { status: 400 });
  return value;
}

export function stripeClient({ base = STRIPE_API_BASE, key, fetch: doFetch = (...a) => fetch(...a), timeoutMs = 15000 }) {
  if (!key) throw new StripeError('no Stripe key is set');
  const root = String(base).replace(/\/+$/, '');

  async function call(method, path, params, { idempotencyKey } = {}) {
    const headers = { authorization: `Bearer ${key}`, 'stripe-version': STRIPE_API_VERSION };
    let body;
    if (method === 'POST') {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = formEncode(params || {});
      // Stripe: "all POST requests accept idempotency keys". A retried request with the
      // same key gets the first answer back, so a retry never makes a second object.
      if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    }
    let response;
    try {
      // 'manual': the API never redirects, and a redirect is then an answer that is not ok.
      // (The Workers runtime knows no redirect: 'error'.)
      response = await doFetch(`${root}${path}`, { method, headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    } catch (error) {
      throw new StripeError(`Stripe could not be reached: ${error?.name || 'error'}`, { status: 0 });
    }
    let data = null;
    try { data = await response.json(); } catch { /* not JSON */ }
    if (!response.ok || !data) {
      // Stripe's message can name a customer's details. Keep only its kind.
      throw new StripeError(`Stripe answered ${response.status}`, { status: response.status, code: data?.error?.code ?? null, type: data?.error?.type ?? null });
    }
    return data;
  }

  // Each is async, so that an id that is no id comes back as a refusal and not as a throw.
  return {
    createCheckoutSession: async (params, idempotencyKey) => call('POST', '/v1/checkout/sessions', params, { idempotencyKey }),
    getCheckoutSession: async (id) => call('GET', `/v1/checkout/sessions/${idOf(id, 'session')}`),
    expireCheckoutSession: async (id) => call('POST', `/v1/checkout/sessions/${idOf(id, 'session')}/expire`, {}),
    getSubscription: async (id) => call('GET', `/v1/subscriptions/${idOf(id, 'subscription')}`),
    updateSubscription: async (id, params, idempotencyKey) => call('POST', `/v1/subscriptions/${idOf(id, 'subscription')}`, params, { idempotencyKey }),
    getInvoice: async (id) => call('GET', `/v1/invoices/${idOf(id, 'invoice')}`),
    // Read only, for money that went back: a refund, or a payment that a client's bank disputes.
    getCharge: async (id) => call('GET', `/v1/charges/${idOf(id, 'charge')}`),
    getDispute: async (id) => call('GET', `/v1/disputes/${idOf(id, 'dispute')}`),
    createPortalSession: async (params) => call('POST', '/v1/billing_portal/sessions', params),
  };
}
