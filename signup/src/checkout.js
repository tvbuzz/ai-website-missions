// Turns one sign-up into the request for Stripe's hosted payment page.
//
// Built to these pages of Stripe, read on 5 December 2026:
//   - "Create a Checkout Session" (API reference, 2026-11-18.endive): mode `subscription`;
//     "Line items with one-time Prices will be on the initial invoice only."
//   - "Configure free trials" for Checkout (payments/checkout/free-trials), which carries
//     no legacy mark: a subscription-wide trial with `subscription_data.trial_period_days`.
//     Stripe's Billing-side trial page IS marked legacy and points to "trial offers", but
//     trial offers with Checkout are in private preview, and their length cannot be
//     changed once the subscription exists. We need to end the wait early, on the day the
//     site goes live, so the trial period is what fits today.
//   - "Using trial periods on subscriptions": with a one-time price beside a trial, "the
//     customer pays the one-time amount upfront, while the recurring subscription billing
//     begins after the trial period ends".
//
// Prices are sent inline (`price_data`), made from the settings file. So no product or
// price has to exist in Stripe, and the page can never charge another amount than the
// one our own pages showed.

export const PRODUCT_MARK = 'ai-website-signup';

export function checkoutParams({ signup, quote, settings, origin }) {
  const interval = quote.billing === 'yearly' ? 'year' : 'month';
  const name = settings.product_name;

  const lineItems = [{
    quantity: 1,
    price_data: {
      currency: quote.currency,
      unit_amount: quote.setup_now_cents,
      product_data: { name: quote.setup_later_cents > 0 ? `${name}: ${quote.tier_name} setup, deposit` : `${name}: ${quote.tier_name} setup` },
    },
  }, {
    quantity: 1,
    price_data: {
      currency: quote.currency,
      unit_amount: quote.site_cents,
      recurring: { interval },
      product_data: { name: `${name}: ${quote.tier_name} site` },
    },
  }];
  if (quote.yomli_experts > 0) {
    lineItems.push({
      quantity: quote.yomli_experts,
      price_data: {
        currency: quote.currency,
        unit_amount: quote.yomli_each_cents,
        recurring: { interval },
        product_data: { name: 'Yomli, for each expert' },
      },
    });
  }

  // The same marks go on the session and on the subscription, so that an event about
  // either can be told from the events of the other products on the same Stripe account.
  const marks = { product: PRODUCT_MARK, signup: signup.id, tier: quote.tier, billing: quote.billing };

  const subscriptionData = { metadata: marks, billing_mode: { type: 'flexible' } };
  if (quote.recurring_waits) subscriptionData.trial_period_days = quote.latest_days;

  const params = {
    mode: 'subscription',
    line_items: lineItems,
    subscription_data: subscriptionData,
    customer_email: signup.email,
    client_reference_id: signup.id,
    metadata: marks,
    success_url: `${origin}/sign-up/done?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/sign-up/back?signup=${encodeURIComponent(signup.id)}`,
    // Stripe takes a time "from 30 minutes to 24 hours after Checkout Session creation",
    // by its own clock. Five minutes are kept clear of each end, since our clock and
    // Stripe's need not agree and the request itself takes time.
    expires_at: signup.attempt_at + Math.min(Math.max(settings.payment_page_seconds, 35 * 60), 86400 - 300),
  };
  if (settings.stripe_collects_tax) params.automatic_tax = { enabled: true };
  return params;
}
