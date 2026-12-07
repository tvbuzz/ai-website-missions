// A stand-in for Stripe, for one's own machine. It takes no money and talks to nobody.
//
// Written from Stripe's documentation as read on 5 December 2026 (API version
// 2026-11-18.endive), NOT from Stripe's behaviour: nobody has compared it with Stripe.
// It answers the calls this module makes, serves a page in place of Stripe's payment
// page and one in place of its billing page, and sends signed events to our receiver.
//
// What it copies from the documentation:
//   - the fields of a Checkout Session, a Subscription (period on its items), an Invoice
//     (subscription under `parent.subscription_details`) and an Event
//   - `status` and `payment_status` of a session; the statuses of a subscription
//   - idempotency keys: the same key and body give the first answer back, the same key
//     with another body is an error, and a call that arrives while another with its key
//     is still running is answered 409 and not kept ("the request conflicts with another
//     request that's executing concurrently")
//   - a card that fails when a trial is ended early: the call goes through and the
//     subscription is `past_due` (`payment_behavior`: `allow_incomplete` "is the default
//     behavior"; only `error_if_incomplete` would "return an HTTP 402 status code")
//   - the checks a session is refused for: no recurring line, mixed intervals, a trial
//     under one day, a lifetime outside 30 minutes to 24 hours (to the second), an
//     unknown field
//   - the signature header, with a `v0` entry and an unknown entry beside `v1`, as in
//     Stripe's own example
//   - the fields of a Charge and a Dispute that this module reads when money goes back
//     (customer, amount, amount_refunded, refunded; charge, amount, status, reason)
//
// What it cannot show is listed in the README under "What the stand-in cannot show".
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

export const STAND_IN_API_VERSION = '2026-11-18.endive';

const rid = (prefix) => `${prefix}_standin${randomBytes(9).toString('hex')}`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;

// a[b][0][c]=v  ->  { a: { b: [ { c: 'v' } ] } }
export function parseForm(text) {
  const root = {};
  for (const [rawKey, value] of new URLSearchParams(text)) {
    const path = rawKey.replace(/\]/g, '').split('[');
    let node = root;
    path.forEach((part, i) => {
      if (i === path.length - 1) node[part] = value;
      else node = node[part] ??= {};
    });
  }
  const arrays = (node) => {
    if (!node || typeof node !== 'object') return node;
    const keys = Object.keys(node);
    for (const key of keys) node[key] = arrays(node[key]);
    if (keys.length && keys.every((k, i) => k === String(i))) return keys.map((k) => node[k]);
    return node;
  };
  return arrays(root);
}

// The signature Stripe documents: HMAC-SHA256 of "<timestamp>.<body>", in hex.
export function signPayload(secret, body, timestamp) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

class Refused extends Error {
  constructor(status, message, type = 'invalid_request_error', code = null) {
    super(message);
    this.status = status;
    this.body = { error: { type, message, ...(code ? { code } : {}) } };
  }
}

const SESSION_FIELDS = new Set(['mode', 'line_items', 'subscription_data', 'customer_email', 'client_reference_id', 'metadata', 'success_url', 'cancel_url', 'expires_at', 'automatic_tax']);

export function createStandIn({ webhookUrl = null, webhookSecret, clock = () => Math.floor(Date.now() / 1000) } = {}) {
  const sessions = new Map();
  const subscriptions = new Map();
  const invoices = new Map();
  const customers = new Map();
  const charges = new Map();
  const disputes = new Map();
  const portals = new Map();
  const idempotency = new Map();
  const running = new Set();   // the idempotency keys of calls that are being run right now
  const state = {
    requests: [],        // every API call made to us
    events: [],          // every event made, in order
    deliveries: [],      // every POST to the receiver, with its answer
    hold: false,         // true: events are made but not sent, as if Stripe were slow
    failApi: null,       // a function (method, path) => status, to play Stripe being down
    failSaved: null,     // the same, but the failure is kept under the request's idempotency key,
                         // as Stripe keeps a 500 that came after its work began
    origin: null,
    webhookUrl,
  };

  // ---- objects ----

  function sessionView(s) {
    return {
      // `livemode` is false unless a test says this page stands on the real-money side.
      id: s.id, object: 'checkout.session', mode: 'subscription', livemode: s.livemode === true, ui_mode: 'hosted_page',
      status: s.status, payment_status: s.payment_status,
      amount_total: s.amount_total, currency: s.currency,
      client_reference_id: s.client_reference_id, metadata: s.metadata,
      customer: s.customer, customer_email: s.customer_email,
      customer_details: s.status === 'open' ? null : { email: s.paid_email, name: null },
      subscription: s.subscription, invoice: s.invoice,
      success_url: s.success_url, cancel_url: s.cancel_url,
      created: s.created, expires_at: s.expires_at,
      // "This value is only present when the session is active."
      url: s.status === 'open' ? `${state.origin}/c/pay/${s.id}` : null,
    };
  }

  function subscriptionView(sub) {
    return {
      id: sub.id, object: 'subscription', livemode: false, status: sub.status, customer: sub.customer,
      metadata: sub.metadata, billing_mode: { type: 'flexible' },
      trial_start: sub.trial_start, trial_end: sub.trial_end,
      cancel_at: sub.cancel_at, cancel_at_period_end: false, canceled_at: sub.canceled_at, ended_at: sub.ended_at,
      cancellation_details: { reason: sub.cancel_reason, comment: null, feedback: null },
      latest_invoice: sub.latest_invoice,
      items: { object: 'list', data: sub.items.map((item, i) => ({ id: `${sub.id}_item${i}`, object: 'subscription_item', quantity: item.quantity, current_period_start: sub.period_start, current_period_end: sub.period_end, price: { unit_amount: item.unit_amount, currency: sub.currency, recurring: { interval: sub.interval } } })) },
      created: sub.created, currency: sub.currency,
    };
  }

  function invoiceView(inv) {
    return {
      id: inv.id, object: 'invoice', livemode: false, status: inv.status, customer: inv.customer,
      billing_reason: inv.billing_reason, attempt_count: inv.attempt_count, next_payment_attempt: inv.next_payment_attempt,
      amount_due: inv.amount_due, amount_paid: inv.status === 'paid' ? inv.amount_due : 0, currency: inv.currency,
      hosted_invoice_url: `${state.origin}/i/${inv.id}`,
      parent: { type: 'subscription_details', quote_details: null, subscription_details: { subscription: inv.subscription, metadata: {} } },
      created: inv.created,
    };
  }

  function chargeView(ch) {
    return {
      // `livemode` is false unless a test says this money moved on the real-money side.
      id: ch.id, object: 'charge', livemode: ch.livemode === true, status: 'succeeded', paid: true, customer: ch.customer,
      amount: ch.amount, amount_refunded: ch.amount_refunded, refunded: ch.amount_refunded >= ch.amount, disputed: ch.disputed,
      currency: ch.currency, created: ch.created,
    };
  }

  function disputeView(d) {
    return { id: d.id, object: 'dispute', livemode: false, charge: d.charge, amount: d.amount, currency: d.currency, reason: d.reason, status: d.status, created: d.created };
  }

  // ---- events ----

  function makeEvent(type, object) {
    const event = {
      id: rid('evt'), object: 'event', api_version: STAND_IN_API_VERSION, created: clock(), livemode: false,
      pending_webhooks: 1, request: { id: null, idempotency_key: null }, type,
      data: { object: structuredClone(object) },
    };
    state.events.push(event);
    return event;
  }

  // Sends one event to the receiver, signed as Stripe signs. Options let a test send it
  // as a forger or a replayer would.
  async function deliver(event, { secret = webhookSecret, timestamp = clock(), header = null, body = null } = {}) {
    if (!state.webhookUrl) throw new Error('stand-in: no receiver address is set');
    const payload = body ?? JSON.stringify(event);
    const signature = header ?? `t=${timestamp},v1=${signPayload(secret, payload, timestamp)},v0=${'0'.repeat(64)},destination=we_standin`;
    const response = await fetch(state.webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': signature }, body: payload });
    const record = { event: event.id, type: event.type, status: response.status, text: await response.text() };
    state.deliveries.push(record);
    return record;
  }

  async function emit(type, object) {
    const event = makeEvent(type, object);
    if (!state.hold && state.webhookUrl) await deliver(event);
    return event;
  }

  // ---- what happens at Stripe ----

  function makeInvoice(sub, amount, reason, paid) {
    const inv = {
      id: rid('in'), status: paid ? 'paid' : 'open', customer: sub.customer, subscription: sub.id, billing_reason: reason,
      attempt_count: 1, next_payment_attempt: paid ? null : clock() + 3 * 86400, amount_due: amount, currency: sub.currency, created: clock(),
    };
    invoices.set(inv.id, inv);
    sub.latest_invoice = inv.id;
    return inv;
  }

  // The money that a paid invoice took, as Stripe's Charge. Only made when money moved.
  function makeCharge(inv) {
    if (!(inv.amount_due > 0)) return null;
    const ch = { id: rid('ch'), customer: inv.customer, invoice: inv.id, amount: inv.amount_due, amount_refunded: 0, disputed: false, currency: inv.currency, created: clock() };
    charges.set(ch.id, ch);
    inv.charge = ch.id;
    return ch;
  }

  const recurringTotal = (sub) => sub.items.reduce((sum, item) => sum + item.unit_amount * item.quantity, 0);
  const periodLength = (sub) => (sub.interval === 'year' ? 365 : 30) * 86400;

  // The client pays on the payment page. `email` is what they typed there; `paysBy`
  // 'card' settles at once, 'bank' leaves the payment unpaid until settleBank().
  async function pay(sessionId, { email = null, paysBy = 'card' } = {}) {
    const s = sessions.get(sessionId);
    if (!s) throw new Refused(404, 'No such checkout session', 'invalid_request_error', 'resource_missing');
    if (s.status !== 'open') throw new Refused(400, 'This session is not open.');
    if (clock() >= s.expires_at) { await expire(sessionId); throw new Refused(400, 'This session has expired.'); }
    const now = clock();
    s.paid_email = s.customer_email || email || 'someone@standin.example';
    const customer = { id: rid('cus'), email: s.paid_email };
    customers.set(customer.id, customer);
    const recurring = s.lines.filter((line) => line.recurring);
    const oneTime = s.lines.filter((line) => !line.recurring).reduce((sum, line) => sum + line.unit_amount * line.quantity, 0);
    const trialDays = s.subscription_data.trial_period_days ? Number(s.subscription_data.trial_period_days) : 0;
    const sub = {
      id: rid('sub'), status: trialDays ? 'trialing' : 'active', customer: customer.id, metadata: s.subscription_data.metadata || {},
      currency: s.currency, interval: recurring[0].recurring.interval,
      items: recurring.map((line) => ({ unit_amount: line.unit_amount, quantity: line.quantity })),
      trial_start: trialDays ? now : null, trial_end: trialDays ? now + trialDays * 86400 : null,
      period_start: now, period_end: 0, cancel_at: null, canceled_at: null, ended_at: null, cancel_reason: null,
      latest_invoice: null, created: now, card_fails: false,
    };
    sub.period_end = trialDays ? sub.trial_end : now + periodLength(sub);
    subscriptions.set(sub.id, sub);
    const settled = paysBy === 'card';
    const inv = makeInvoice(sub, oneTime + (trialDays ? 0 : recurringTotal(sub)), 'subscription_create', settled);
    if (!settled) { inv.attempt_count = 0; inv.next_payment_attempt = null; } else makeCharge(inv);
    Object.assign(s, { status: 'complete', payment_status: settled ? 'paid' : 'unpaid', customer: customer.id, subscription: sub.id, invoice: inv.id });
    await emit('customer.subscription.created', subscriptionView(sub));
    if (settled) await emit('invoice.paid', invoiceView(inv));
    await emit('checkout.session.completed', sessionView(s));
    return s;
  }

  // A bank debit arrives, or bounces, days after the payment page was completed.
  async function settleBank(sessionId, arrived = true) {
    const s = sessions.get(sessionId);
    const inv = invoices.get(s.invoice);
    if (arrived) {
      inv.status = 'paid'; inv.attempt_count = 1; s.payment_status = 'paid'; makeCharge(inv);
      await emit('invoice.paid', invoiceView(inv));
      await emit('checkout.session.async_payment_succeeded', sessionView(s));
    } else {
      inv.attempt_count = 1;
      await emit('checkout.session.async_payment_failed', sessionView(s));
    }
  }

  async function expire(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) throw new Refused(404, 'No such checkout session', 'invalid_request_error', 'resource_missing');
    if (s.status !== 'open') throw new Refused(400, 'Only Checkout Sessions with a status in ["open"] can be expired.');
    s.status = 'expired';
    await emit('checkout.session.expired', sessionView(s));
    return s;
  }

  // Money goes back. Someone on our side refunds the payment of a page, in part or in
  // full, from Stripe's dashboard; or the client's bank disputes it.
  function chargeOf(sessionId) {
    const s = sessions.get(sessionId);
    const ch = s && charges.get(invoices.get(s.invoice)?.charge);
    if (!ch) throw new Error('stand-in: this payment page took no money');
    return ch;
  }
  async function refund(sessionId, { amount = null } = {}) {
    const ch = chargeOf(sessionId);
    ch.amount_refunded = Math.min(ch.amount, ch.amount_refunded + (amount ?? ch.amount - ch.amount_refunded));
    await emit('charge.refunded', chargeView(ch));
    return chargeView(ch);
  }
  async function dispute(sessionId, { reason = 'fraudulent', amount = null } = {}) {
    const ch = chargeOf(sessionId);
    ch.disputed = true;
    const d = { id: rid('dp'), charge: ch.id, amount: amount ?? ch.amount, currency: ch.currency, reason, status: 'needs_response', created: clock() };
    disputes.set(d.id, d);
    await emit('charge.dispute.created', disputeView(d));
    return disputeView(d);
  }
  async function closeDispute(disputeId, status = 'lost') {
    const d = disputes.get(disputeId);
    d.status = status;
    await emit('charge.dispute.closed', disputeView(d));
    return disputeView(d);
  }

  // A period ends: Stripe makes the next invoice and tries the card.
  async function renew(subId) {
    const sub = subscriptions.get(subId);
    const now = clock();
    const wasTrial = sub.status === 'trialing';
    sub.period_start = now; sub.period_end = now + periodLength(sub);
    if (wasTrial) sub.trial_end = now;
    const inv = makeInvoice(sub, recurringTotal(sub), wasTrial ? 'subscription_update' : 'subscription_cycle', !sub.card_fails);
    sub.status = sub.card_fails ? 'past_due' : 'active';
    await emit('customer.subscription.updated', subscriptionView(sub));
    await emit(sub.card_fails ? 'invoice.payment_failed' : 'invoice.paid', invoiceView(inv));
    return inv;
  }

  // One of Stripe's retries of the open invoice.
  async function retry(subId) {
    const sub = subscriptions.get(subId);
    const inv = invoices.get(sub.latest_invoice);
    inv.attempt_count += 1;
    if (sub.card_fails) {
      inv.next_payment_attempt = clock() + 3 * 86400;
      await emit('invoice.payment_failed', invoiceView(inv));
    } else {
      inv.status = 'paid'; inv.next_payment_attempt = null; sub.status = 'active';
      await emit('invoice.paid', invoiceView(inv));
      await emit('customer.subscription.updated', subscriptionView(sub));
    }
    return inv;
  }

  // The retries are over. What then happens is a setting of the Stripe account:
  // 'unpaid', 'canceled' or 'past_due' (left as it is).
  async function retriesEnd(subId, outcome = 'unpaid') {
    const sub = subscriptions.get(subId);
    const inv = invoices.get(sub.latest_invoice);
    inv.next_payment_attempt = null;
    if (outcome === 'canceled') return cancel(subId, 'payment_failed');
    if (outcome === 'unpaid') sub.status = 'unpaid';
    await emit('customer.subscription.updated', subscriptionView(sub));
    return sub;
  }

  async function cancel(subId, reason = 'cancellation_requested') {
    const sub = subscriptions.get(subId);
    const now = clock();
    Object.assign(sub, { status: 'canceled', canceled_at: now, ended_at: now, cancel_reason: reason });
    await emit('customer.subscription.deleted', subscriptionView(sub));
    return sub;
  }

  // ---- the API ----

  function checkSession(p) {
    for (const key of Object.keys(p)) if (!SESSION_FIELDS.has(key)) throw new Refused(400, `Received unknown parameter: ${key}`, 'invalid_request_error', 'parameter_unknown');
    if (p.mode !== 'subscription') throw new Refused(400, 'This stand-in only knows mode=subscription.');
    if (!Array.isArray(p.line_items) || p.line_items.length === 0) throw new Refused(400, 'line_items is required in subscription mode.');
    const lines = p.line_items.map((item) => {
      const d = item.price_data;
      if (!d) throw new Refused(400, 'One of price or price_data is required (the stand-in knows price_data only).');
      if (!/^[a-z]{3}$/.test(d.currency || '')) throw new Refused(400, 'Invalid currency.');
      if (!/^\d+$/.test(String(d.unit_amount))) throw new Refused(400, 'Invalid integer: unit_amount');
      if (!d.product && !d.product_data?.name) throw new Refused(400, 'One of product or product_data is required.');
      if (!/^[1-9]\d*$/.test(String(item.quantity))) throw new Refused(400, 'Invalid integer: quantity');
      if (d.recurring && !['day', 'week', 'month', 'year'].includes(d.recurring.interval)) throw new Refused(400, 'Invalid recurring[interval].');
      return { name: d.product_data?.name || d.product, unit_amount: Number(d.unit_amount), quantity: Number(item.quantity), currency: d.currency, recurring: d.recurring ? { interval: d.recurring.interval } : null };
    });
    const recurring = lines.filter((line) => line.recurring);
    if (recurring.length === 0) throw new Refused(400, 'You must provide at least one recurring price in `subscription` mode when using prices.');
    // "You currently can't create mixed interval subscriptions on Checkout Sessions."
    if (new Set(recurring.map((line) => line.recurring.interval)).size > 1) throw new Refused(400, 'Checkout does not support multiple prices with different billing intervals.');
    if (new Set(lines.map((line) => line.currency)).size > 1) throw new Refused(400, 'All prices must use the same currency.');
    if (!/^https?:\/\//.test(p.success_url || '')) throw new Refused(400, 'success_url is required.');
    const data = p.subscription_data || {};
    if (data.trial_period_days !== undefined && !/^[1-9]\d*$/.test(String(data.trial_period_days))) throw new Refused(400, 'trial_period_days has to be at least 1.');
    if (Number(data.trial_period_days || 0) > 730) throw new Refused(400, 'The maximum free trial length is 2 years (730 days).');
    if (data.billing_mode && !['classic', 'flexible'].includes(data.billing_mode.type)) throw new Refused(400, 'Invalid billing_mode[type].');
    const now = clock();
    const expires = p.expires_at === undefined ? now + 86400 : Number(p.expires_at);
    if (!Number.isInteger(expires) || expires < now + 30 * 60 || expires > now + 86400) throw new Refused(400, 'expires_at can be anywhere from 30 minutes to 24 hours after Checkout Session creation.');
    return { lines, expires };
  }

  function api(method, path, form) {
    let m;
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      const { lines, expires } = checkSession(form);
      const s = {
        id: rid('cs_test'), status: 'open', payment_status: 'unpaid', lines, currency: lines[0].currency,
        amount_total: null, client_reference_id: form.client_reference_id ?? null, metadata: form.metadata || {},
        customer: null, customer_email: form.customer_email ?? null, paid_email: null, subscription: null, invoice: null,
        subscription_data: form.subscription_data || {}, success_url: form.success_url, cancel_url: form.cancel_url ?? null,
        created: clock(), expires_at: expires,
      };
      const trial = Number(s.subscription_data.trial_period_days || 0) > 0;
      s.amount_total = lines.filter((line) => !line.recurring || !trial).reduce((sum, line) => sum + line.unit_amount * line.quantity, 0);
      sessions.set(s.id, s);
      return sessionView(s);
    }
    if ((m = /^\/v1\/checkout\/sessions\/([A-Za-z0-9_]+)$/.exec(path)) && method === 'GET') {
      const s = sessions.get(m[1]);
      if (!s) throw new Refused(404, `No such checkout.session: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      return sessionView(s);
    }
    if ((m = /^\/v1\/checkout\/sessions\/([A-Za-z0-9_]+)\/expire$/.exec(path)) && method === 'POST') return expire(m[1]).then(sessionView);
    if ((m = /^\/v1\/subscriptions\/([A-Za-z0-9_]+)$/.exec(path))) {
      const sub = subscriptions.get(m[1]);
      if (!sub) throw new Refused(404, `No such subscription: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      if (method === 'GET') return subscriptionView(sub);
      if (method === 'POST') {
        for (const key of Object.keys(form)) if (!['trial_end', 'proration_behavior', 'off_session'].includes(key)) throw new Refused(400, `The stand-in knows only trial_end, proration_behavior and off_session here, not ${key}.`);
        if (form.trial_end !== 'now') throw new Refused(400, 'The stand-in knows only trial_end=now.');
        if (form.proration_behavior !== undefined && !['always_invoice', 'create_prorations', 'none'].includes(form.proration_behavior)) throw new Refused(400, 'Invalid proration_behavior.');
        if (form.off_session !== undefined && !['true', 'false'].includes(form.off_session)) throw new Refused(400, 'Invalid boolean: off_session');
        if (sub.status !== 'trialing') throw new Refused(400, 'This subscription is not in a trial.');
        // "immediately charge the customer using the new price, and reset the billing date"
        return renew(sub.id).then(() => subscriptionView(sub));
      }
    }
    if ((m = /^\/v1\/invoices\/([A-Za-z0-9_]+)$/.exec(path)) && method === 'GET') {
      const inv = invoices.get(m[1]);
      if (!inv) throw new Refused(404, `No such invoice: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      return invoiceView(inv);
    }
    if ((m = /^\/v1\/charges\/([A-Za-z0-9_]+)$/.exec(path)) && method === 'GET') {
      const ch = charges.get(m[1]);
      if (!ch) throw new Refused(404, `No such charge: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      return chargeView(ch);
    }
    if ((m = /^\/v1\/disputes\/([A-Za-z0-9_]+)$/.exec(path)) && method === 'GET') {
      const d = disputes.get(m[1]);
      if (!d) throw new Refused(404, `No such dispute: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      return disputeView(d);
    }
    if (method === 'POST' && path === '/v1/billing_portal/sessions') {
      for (const key of Object.keys(form)) if (!['customer', 'return_url'].includes(key)) throw new Refused(400, `Received unknown parameter: ${key}`, 'invalid_request_error', 'parameter_unknown');
      if (!customers.has(form.customer)) throw new Refused(400, `No such customer: '${form.customer}'`, 'invalid_request_error', 'resource_missing');
      const portal = { id: rid('bps'), customer: form.customer, return_url: form.return_url ?? null };
      portals.set(portal.id, portal);
      return { id: portal.id, object: 'billing_portal.session', customer: portal.customer, return_url: portal.return_url, livemode: false, url: `${state.origin}/p/session/${portal.id}` };
    }
    throw new Refused(404, `Unrecognized request URL (${method}: ${path}).`);
  }

  // ---- the pages a client sees in place of Stripe's ----

  const frame = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>body{font:17px/1.5 system-ui,sans-serif;margin:0;background:#f1edff;color:#1c1340}main{max-width:34rem;margin:2rem auto;background:#fff;border-radius:12px;padding:1.5rem 1.75rem}
.flag{background:#5b3fd6;color:#fff;padding:.5rem 1rem;text-align:center;font-weight:650}table{width:100%;border-collapse:collapse;margin:1rem 0}td{padding:.35rem 0;border-bottom:1px solid #e4defa}td:last-child{text-align:right}
button{font:inherit;font-weight:650;border:0;border-radius:8px;padding:.7rem 1.1rem;background:#5b3fd6;color:#fff;cursor:pointer;margin:.3rem .4rem .3rem 0}button.plain{background:#e4defa;color:#1c1340}input{font:inherit;padding:.5rem;width:100%;box-sizing:border-box}</style></head>
<body><div class="flag">STAND-IN for Stripe. No card is asked for and no money moves.</div><main>${body}</main></body></html>`;

  function payPage(s) {
    const trial = Number(s.subscription_data.trial_period_days || 0);
    const rows = s.lines.map((line) => `<tr><td>${esc(line.name)}${line.quantity > 1 ? ` × ${line.quantity}` : ''}</td><td>${usd(line.unit_amount * line.quantity)}${line.recurring ? ` a ${line.recurring.interval}${trial ? `, after ${trial} days at the latest` : ''}` : ''}</td></tr>`).join('');
    return frame('Payment page (stand-in)', `<h1>Pay ${usd(s.amount_total)} today</h1><table>${rows}</table>
<form method="post" action="/c/pay/${s.id}">
<p><label>Email<br><input name="email" type="email" value="${esc(s.customer_email || '')}"${s.customer_email ? ' readonly' : ''}></label></p>
<p><button name="pays_by" value="card">Pay with a card that works</button><button class="plain" name="pays_by" value="bank">Pay by bank debit (arrives later)</button></p></form>
${s.cancel_url ? `<p><a href="${esc(s.cancel_url)}">Back, without paying</a></p>` : ''}`);
  }

  function portalPage(portal) {
    const subs = [...subscriptions.values()].filter((sub) => sub.customer === portal.customer);
    const list = subs.map((sub) => `<tr><td>Subscription</td><td>${esc(sub.status)}</td></tr>`).join('');
    return frame('Billing page (stand-in)', `<h1>Billing</h1><p>In place of Stripe's own billing page: card, invoices, cancelling.</p><table>${list}</table>
<form method="post" action="/p/session/${portal.id}"><p><button name="do" value="cancel">Cancel the subscription</button></p></form>
${portal.return_url ? `<p><a href="${esc(portal.return_url)}">Back</a></p>` : ''}`);
  }

  // ---- the server ----

  async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stand-in');
    const send = (status, body, headers = {}) => { res.writeHead(status, headers); res.end(body); };
    const json = (status, body) => send(status, JSON.stringify(body), { 'content-type': 'application/json' });
    const page = (status, body) => send(status, body, { 'content-type': 'text/html; charset=utf-8' });
    try {
      const text = req.method === 'POST' ? await readBody(req) : '';
      let m;
      if (url.pathname.startsWith('/v1/')) {
        const record = { method: req.method, path: url.pathname, body: text, version: req.headers['stripe-version'] ?? null, idempotencyKey: req.headers['idempotency-key'] ?? null, authorized: /^Bearer \S+$/.test(req.headers.authorization || '') };
        state.requests.push(record);
        if (!record.authorized) return json(401, { error: { type: 'invalid_request_error', message: 'You did not provide an API key.' } });
        if (record.version !== STAND_IN_API_VERSION) return json(400, { error: { type: 'invalid_request_error', message: `The stand-in speaks ${STAND_IN_API_VERSION} only.` } });
        const down = state.failApi?.(req.method, url.pathname);
        if (down) return json(down, { error: { type: 'api_error', message: 'The stand-in is playing Stripe being down.' } });
        const key = record.idempotencyKey;
        if (req.method === 'POST' && key && idempotency.has(key)) {
          const first = idempotency.get(key);
          // "errors if they're not the same"
          if (first.body !== text) return json(400, { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } });
          return json(first.status, first.answer);
        }
        const broke = state.failSaved?.(req.method, url.pathname);
        if (broke) {
          const answer = { error: { type: 'api_error', message: 'The stand-in is playing a failure that Stripe keeps.' } };
          if (req.method === 'POST' && key) idempotency.set(key, { body: text, status: broke, answer });
          return json(broke, answer);
        }
        // A second call under a key whose first call has not finished: Stripe runs
        // neither twice nor answers from memory. "If ... the request conflicts with
        // another request that's executing concurrently, we don't save the idempotent
        // result". The status is the one Stripe's list of errors gives for a conflict.
        const keyed = req.method === 'POST' && key;
        if (keyed && running.has(key)) return json(409, { error: { type: 'idempotency_error', code: 'idempotency_key_in_use', message: 'Another request with this idempotency key is still running.' } });
        if (keyed) running.add(key);
        let status = 200;
        let answer;
        try {
          try { answer = await api(req.method, url.pathname, req.method === 'POST' ? parseForm(text) : {}); } catch (error) {
            if (!(error instanceof Refused)) throw error;
            status = error.status; answer = error.body;
          }
          // A request refused for its form is not kept: "we don't save the idempotent result".
          if (keyed && status !== 400) idempotency.set(key, { body: text, status, answer });
        } finally { if (keyed) running.delete(key); }
        return json(status, answer);
      }
      if ((m = /^\/c\/pay\/([A-Za-z0-9_]+)$/.exec(url.pathname))) {
        const s = sessions.get(m[1]);
        if (!s) return page(404, frame('Not found', '<h1>No such payment page</h1>'));
        if (req.method === 'GET') {
          if (s.status === 'open' && clock() >= s.expires_at) await expire(s.id);
          if (s.status !== 'open') return page(410, frame('Closed', `<h1>This payment page is ${s.status === 'complete' ? 'already paid' : 'closed'}</h1>`));
          return page(200, payPage(s));
        }
        const form = parseForm(text);
        try { await pay(s.id, { email: form.email || null, paysBy: form.pays_by === 'bank' ? 'bank' : 'card' }); } catch (error) {
          if (error instanceof Refused) return page(410, frame('Closed', `<h1>${esc(error.message)}</h1>`));
          throw error;
        }
        return send(303, '', { location: s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id) });
      }
      if ((m = /^\/p\/session\/([A-Za-z0-9_]+)$/.exec(url.pathname))) {
        const portal = portals.get(m[1]);
        if (!portal) return page(404, frame('Not found', '<h1>No such billing page</h1>'));
        if (req.method === 'POST') {
          for (const sub of subscriptions.values()) if (sub.customer === portal.customer && sub.status !== 'canceled') await cancel(sub.id);
        }
        return page(200, portalPage(portal));
      }
      return page(404, frame('Not found', '<h1>Not found</h1>'));
    } catch (error) {
      return json(500, { error: { type: 'api_error', message: `stand-in fault: ${error?.message}` } });
    }
  });

  return {
    state,
    sessions, subscriptions, invoices, customers, charges, disputes,
    async start(port = 0) {
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      state.origin = `http://127.0.0.1:${server.address().port}`;
      return state.origin;
    },
    stop: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
    setReceiver(address) { state.webhookUrl = address; },
    // Forgets everything, as a new Stripe account would.
    reset() {
      for (const map of [sessions, subscriptions, invoices, customers, charges, disputes, portals, idempotency, running]) map.clear();
      state.hold = false; state.failApi = null; state.failSaved = null;
      state.requests.length = 0; state.events.length = 0; state.deliveries.length = 0;
    },
    // What happens at Stripe, driven by a test or by the pages above.
    pay, settleBank, expire, renew, retry, retriesEnd, cancel, refund, dispute, closeDispute,
    cardFails(subId, fails = true) { subscriptions.get(subId).card_fails = fails; },
    // Events by hand.
    makeEvent, deliver,
    async deliverHeld(order = (events) => events) {
      const waiting = state.events.filter((event) => !state.deliveries.some((d) => d.event === event.id));
      const results = [];
      for (const event of order(waiting)) results.push(await deliver(event));
      return results;
    },
    view: { session: (id) => sessionView(sessions.get(id)), subscription: (id) => subscriptionView(subscriptions.get(id)), invoice: (id) => invoiceView(invoices.get(id)) },
  };
}
