// What a payment does: it makes the account and its empty site record, once, and keeps
// what we know of the subscription in step with Stripe.
//
// Two rules carry this file.
//
// 1. An event is a notice, never the truth. Stripe: "Stripe doesn't guarantee the
//    delivery of events in the order that they're generated", and of an event's copy of
//    an object: "fetch the latest version of the resource from the API before acting on
//    the data". So every function here reads the object from Stripe again and writes
//    what Stripe says now. Events may then come twice, late or in any order.
//
// 2. An account is made from nothing but a payment page that Stripe itself reports as
//    complete and paid. Stripe's guide to fulfilment: the function "might be called
//    multiple times, possibly concurrently, for the same Checkout Session", so the
//    database's own UNIQUE lines, not a check made beforehand, are what keeps it to one.
import { PRODUCT_MARK } from './checkout.js';
import { cleanEmail, cleanLine, newId } from './util.js';
import { sendWelcome } from './signin.js';

const idOf = (value) => (typeof value === 'string' ? value : value && typeof value.id === 'string' ? value.id : null);

// The statuses in which Stripe says to take access away: "When a subscription changes to
// canceled or unpaid, revoke access to your product"; `paused`: "Suspend access";
// `incomplete_expired` is "final and irreversible".
const ENDED = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused']);

async function attention(ctx, kind, ref, detail) {
  await ctx.db.prepare('INSERT INTO attention (kind, ref, detail, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, ref) DO NOTHING')
    .bind(kind, ref, JSON.stringify(detail), ctx.now()).run();
  ctx.log({ needs_a_person: kind, ref });
}

// Reads one payment page from Stripe and does what its state calls for. Safe to call
// any number of times, from an event, from the page the client lands on, and from the
// timer. `hint` is the kind of event that led here, if any.
export async function settleSession(ctx, sessionId, hint = null) {
  const session = await ctx.stripe.getCheckoutSession(sessionId);
  if (session?.metadata?.product !== PRODUCT_MARK) return { result: 'not_ours' };
  if (session.livemode !== ctx.live) {
    await attention(ctx, 'wrong_mode', session.id, { livemode: session.livemode === true });
    return { result: 'wrong_mode' };
  }
  const signupId = typeof session.client_reference_id === 'string' ? session.client_reference_id : null;

  const made = await ctx.db.prepare('SELECT * FROM accounts WHERE stripe_session_id = ?').bind(session.id).first();
  if (made) {
    await sendWelcome(ctx, made);
    return { result: 'already', account: made };
  }

  if (session.status === 'expired') {
    await markSignup(ctx, session.id, 'expired');
    return { result: 'expired' };
  }
  if (session.status !== 'complete') return { result: 'open', url: session.url || null };
  if (session.payment_status !== 'paid') {
    // Complete, but the money has not arrived: a bank debit that takes days. Stripe
    // sends checkout.session.async_payment_succeeded or _failed later.
    if (hint === 'checkout.session.async_payment_failed') await markSignup(ctx, session.id, 'failed');
    return { result: 'not_paid' };
  }

  const email = cleanEmail(session.customer_details?.email);
  const customer = idOf(session.customer);
  const subscription = idOf(session.subscription);
  if (!email || !customer || !subscription) {
    await attention(ctx, 'paid_but_unusable', session.id, { has_email: Boolean(email), has_customer: Boolean(customer), has_subscription: Boolean(subscription) });
    return { result: 'unusable' };
  }

  // A client who already has an account has paid a second time. No second account, no
  // second site and no mail: a person decides what happens to the money.
  const sameClient = await ctx.db.prepare('SELECT id FROM accounts WHERE email = ? OR stripe_customer_id = ?').bind(email, customer).first();
  if (sameClient) {
    await attention(ctx, 'second_payment', session.id, { account: sameClient.id, amount_cents: session.amount_total ?? null });
    await markSignup(ctx, session.id, 'paid');
    return { result: 'second_payment' };
  }

  const signup = signupId ? await ctx.db.prepare('SELECT * FROM signups WHERE id = ?').bind(signupId).first() : null;
  const quote = signup ? safeJson(signup.quote) : null;
  const tier = cleanLine(session.metadata.tier || signup?.tier || '', 40);
  const billing = session.metadata.billing === 'yearly' ? 'yearly' : 'monthly';
  const paid = Number.isInteger(session.amount_total) ? session.amount_total : 0;
  const account = {
    id: newId('acct'),
    email,
    company: signup?.company || '',
    stripe_customer_id: customer,
    stripe_session_id: session.id,
    stripe_subscription_id: subscription,
    tier,
    billing,
    yomli_experts: signup?.yomli_experts ?? 0,
    paid_at_signup_cents: paid,
    setup_still_due_cents: quote?.setup_later_cents ?? 0,
    created_at: ctx.now(),
  };
  const site = { id: newId('site'), account_id: account.id, created_at: account.created_at };

  try {
    // One transaction: the account, its empty site record and the sign-up's new state
    // are all written, or none is.
    await ctx.db.batch([
      ctx.db.prepare(`INSERT INTO accounts (id, email, company, stripe_customer_id, stripe_session_id, stripe_subscription_id,
          tier, billing, yomli_experts, paid_at_signup_cents, setup_still_due_cents, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(account.id, account.email, account.company, account.stripe_customer_id, account.stripe_session_id, account.stripe_subscription_id,
          account.tier, account.billing, account.yomli_experts, account.paid_at_signup_cents, account.setup_still_due_cents, account.created_at),
      ctx.db.prepare("INSERT INTO sites (id, account_id, state, created_at) VALUES (?, ?, 'empty', ?)").bind(site.id, site.account_id, site.created_at),
      ctx.db.prepare("UPDATE signups SET state = 'paid', account_id = ?, updated_at = ? WHERE stripe_session_id = ?").bind(account.id, account.created_at, session.id),
    ]);
  } catch (error) {
    // Another delivery of the same payment got there first, or the same client paid on
    // two pages at once. Read what is there now and answer from that.
    const winner = await ctx.db.prepare('SELECT * FROM accounts WHERE stripe_session_id = ?').bind(session.id).first();
    if (winner) return { result: 'already', account: winner };
    const other = await ctx.db.prepare('SELECT id FROM accounts WHERE email = ? OR stripe_customer_id = ?').bind(email, customer).first();
    if (other) {
      await attention(ctx, 'second_payment', session.id, { account: other.id, amount_cents: paid });
      return { result: 'second_payment' };
    }
    throw error;
  }

  if (!signup) await attention(ctx, 'paid_without_signup', session.id, { account: account.id });
  if (quote && paid < quote.due_today_cents) {
    await attention(ctx, 'paid_less_than_quoted', session.id, { account: account.id, paid_cents: paid, quoted_cents: quote.due_today_cents });
  }

  await readSubscription(ctx, subscription);
  const fresh = await ctx.db.prepare('SELECT * FROM accounts WHERE id = ?').bind(account.id).first();
  await sendWelcome(ctx, fresh);
  return { result: 'made', account: fresh };
}

async function markSignup(ctx, sessionId, state) {
  // Never moves a sign-up back from "paid".
  await ctx.db.prepare("UPDATE signups SET state = ?, updated_at = ? WHERE stripe_session_id = ? AND state IN ('new', 'open')")
    .bind(state, ctx.now(), sessionId).run();
}

// Reads one subscription from Stripe and writes what it says onto its account.
export async function readSubscription(ctx, subscriptionId) {
  const account = await ctx.db.prepare('SELECT id, subscription_read_at FROM accounts WHERE stripe_subscription_id = ?').bind(subscriptionId).first();
  // No account: another product's subscription on the same Stripe account, or ours
  // before its payment page was settled. In the second case the account reads its
  // subscription the moment it is made, so nothing is lost by passing over this notice.
  if (!account) return { result: 'no_account' };

  const askedAt = ctx.now();
  const sub = await ctx.stripe.getSubscription(subscriptionId);
  const invoiceId = idOf(sub.latest_invoice);
  const invoice = invoiceId ? await ctx.stripe.getInvoice(invoiceId) : null;

  const status = cleanLine(String(sub.status || ''), 40);
  // Since 2025 the period sits on each item: "Subscription items track their respective
  // billing periods directly".
  const ends = (sub.items?.data || []).map((item) => item.current_period_end).filter(Number.isInteger);
  const periodEnd = ends.length ? Math.max(...ends) : null;

  let notice = null;
  if (invoice && invoice.status === 'open' && (invoice.attempt_count > 0 || status === 'past_due')) {
    notice = JSON.stringify({
      invoice: invoice.id,
      amount_due_cents: Number.isInteger(invoice.amount_due) ? invoice.amount_due : null,
      next_try_at: Number.isInteger(invoice.next_payment_attempt) ? invoice.next_payment_attempt : null,
      tries: Number.isInteger(invoice.attempt_count) ? invoice.attempt_count : null,
    });
  } else if (status === 'past_due') {
    notice = JSON.stringify({ invoice: invoiceId, amount_due_cents: null, next_try_at: null, tries: null });
  }

  const ended = ENDED.has(status);
  const endedAt = ended ? (Number.isInteger(sub.ended_at) ? sub.ended_at : askedAt) : null;
  const reason = ended ? cleanLine(String(sub.cancellation_details?.reason || status), 60) : null;

  // The clock of money rule 3 starts once and is not restarted by a later notice. It is
  // cleared only if Stripe says the subscription is in good standing again.
  // `subscription_read_at <= ?` keeps a slow, older reading from overwriting a newer one.
  const written = await ctx.db.prepare(`UPDATE accounts SET
        subscription_status = ?, subscription_read_at = ?, period_end = ?, trial_end = ?, cancel_at = ?, payment_notice = ?,
        ended_at = CASE WHEN ? = 1 THEN COALESCE(ended_at, ?) ELSE NULL END,
        ended_reason = CASE WHEN ? = 1 THEN COALESCE(ended_reason, ?) ELSE NULL END
      WHERE id = ? AND subscription_read_at <= ?`)
    .bind(status, askedAt, periodEnd, Number.isInteger(sub.trial_end) ? sub.trial_end : null, Number.isInteger(sub.cancel_at) ? sub.cancel_at : null, notice,
      ended ? 1 : 0, endedAt, ended ? 1 : 0, reason, account.id, askedAt).run();
  return { result: written.meta.changes === 1 ? 'read' : 'newer_reading_kept', status };
}

// One event from Stripe, already proven to be Stripe's. Returns a short word for the log.
export async function handleEvent(ctx, event) {
  const object = event?.data?.object || {};
  const type = String(event.type || '');

  if (type.startsWith('checkout.session.')) {
    // The mark is set when we make the page and cannot change, so the event's own copy
    // is enough to pass over the payment pages of other products without a call.
    if (object?.metadata?.product !== PRODUCT_MARK) return 'not ours';
    const id = idOf(object);
    if (!id) return 'no id';
    return `session: ${(await settleSession(ctx, id, type)).result}`;
  }

  if (type.startsWith('invoice.')) {
    // Since API version 2025-03-31 the subscription sits under `parent`.
    const subscription = idOf(object?.parent?.subscription_details?.subscription) || idOf(object?.subscription);
    if (!subscription) return 'no subscription on it';
    return `subscription: ${(await readSubscription(ctx, subscription)).result}`;
  }

  if (type.startsWith('customer.subscription.')) {
    const id = idOf(object);
    if (!id) return 'no id';
    return `subscription: ${(await readSubscription(ctx, id)).result}`;
  }

  return 'not a kind we act on';
}

// The site went live: the monthly fee starts today. Called by whoever publishes the
// site; nothing in this module calls it but a tool for the local walk-through.
// Stripe: "To end a trial early, make an update subscription API call, setting the
// trial_end value to ... now"; Stripe then makes the first invoice and charges it.
export async function siteWentLive(ctx, siteId) {
  const site = await ctx.db.prepare('SELECT * FROM sites WHERE id = ?').bind(siteId).first();
  if (!site) return { result: 'no_site' };
  const account = await ctx.db.prepare('SELECT * FROM accounts WHERE id = ?').bind(site.account_id).first();
  if (!account) return { result: 'no_account' };

  await ctx.db.prepare("UPDATE sites SET state = 'live', went_live_at = COALESCE(went_live_at, ?) WHERE id = ?").bind(ctx.now(), site.id).run();
  if (!account.stripe_subscription_id) return { result: 'no_subscription' };

  // Ask Stripe, not our copy, whether the fee is still waiting.
  const sub = await ctx.stripe.getSubscription(account.stripe_subscription_id);
  if (sub.status !== 'trialing') {
    await readSubscription(ctx, account.stripe_subscription_id);
    return { result: 'fee_already_running', status: sub.status };
  }
  // The key makes a repeated call, after a timeout say, start the fee once.
  await ctx.stripe.updateSubscription(account.stripe_subscription_id, { trial_end: 'now' }, `site-live:${site.id}`);
  await readSubscription(ctx, account.stripe_subscription_id);
  return { result: 'fee_started' };
}

// The timer's work: settle payment pages whose event never came, and read again any
// subscription we have not heard about for a day. This is what mends a lost event.
export async function reconcile(ctx, { pageAfterSeconds = 300, subscriptionAfterSeconds = 86400, limit = 25 } = {}) {
  const now = ctx.now();
  const counts = { pages: 0, subscriptions: 0, failed: 0 };

  const pages = await ctx.db.prepare("SELECT stripe_session_id FROM signups WHERE state = 'open' AND stripe_session_id IS NOT NULL AND attempt_at < ? ORDER BY attempt_at LIMIT ?")
    .bind(now - pageAfterSeconds, limit).all();
  for (const row of pages.results) {
    try { await settleSession(ctx, row.stripe_session_id); counts.pages += 1; } catch (error) { counts.failed += 1; ctx.log({ reconcile: 'page', failed: error?.name || 'error', status: error?.status ?? null }); }
  }

  const subs = await ctx.db.prepare(`SELECT stripe_subscription_id FROM accounts
      WHERE stripe_subscription_id IS NOT NULL AND subscription_read_at < ? AND (subscription_status IS NULL OR subscription_status != 'canceled')
      ORDER BY subscription_read_at LIMIT ?`).bind(now - subscriptionAfterSeconds, limit).all();
  for (const row of subs.results) {
    try { await readSubscription(ctx, row.stripe_subscription_id); counts.subscriptions += 1; } catch (error) { counts.failed += 1; ctx.log({ reconcile: 'subscription', failed: error?.name || 'error', status: error?.status ?? null }); }
  }

  // Tidy what has no use left. A used or expired link is worthless; an event's id is
  // kept 90 days, well past the 30 days in which Stripe can send an event again.
  await ctx.db.batch([
    ctx.db.prepare('DELETE FROM signin_links WHERE expires_at < ?').bind(now - 86400),
    ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    ctx.db.prepare("DELETE FROM stripe_events WHERE state = 'done' AND finished_at < ?").bind(now - 90 * 86400),
  ]);
  return counts;
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}
