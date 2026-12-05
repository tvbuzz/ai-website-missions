// Reads the one settings file, refuses one that does not add up, and works out what a
// client pays. Every amount leaves this file in cents, as Stripe counts.
import raw from '../settings.js';

const DAY = 86400;

export class SettingsError extends Error {}

function whole(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new SettingsError(`settings: ${name} must be a whole number from ${min} to ${max}, and is ${JSON.stringify(value)}`);
  }
  return value;
}

function yesNo(value, name) {
  if (typeof value !== 'boolean') throw new SettingsError(`settings: ${name} must be true or false`);
  return value;
}

function webAddress(value, name) {
  if (value === null) return null;
  let url;
  try { url = new URL(value); } catch { throw new SettingsError(`settings: ${name} must be null or a web address`); }
  if (url.protocol !== 'https:') throw new SettingsError(`settings: ${name} must start with https://`);
  return url.href;
}

// A line of the settings file with its {words} filled in. An unknown {word} is a slip
// of the hand, and is refused rather than printed on the sales page.
function fillIn(line, values, name) {
  return line.replace(/\{([^{}]*)\}/g, (_, word) => {
    if (!Object.hasOwn(values, word)) throw new SettingsError(`settings: ${name} has {${word}}, which is not a value this file knows`);
    return String(values[word]);
  });
}

// Checks a settings object and returns it in the form the rest of the module uses.
export function checkSettings(s) {
  if (!s || typeof s !== 'object') throw new SettingsError('settings: the file must export one object');
  if (!/^[a-z]{3}$/.test(s.currency || '')) throw new SettingsError('settings: currency must be three small letters, like usd');

  const tierIds = Object.keys(s.tiers || {});
  if (tierIds.length === 0) throw new SettingsError('settings: at least one tier is needed');
  const tiers = {};
  for (const id of tierIds) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(id)) throw new SettingsError(`settings: the tier key "${id}" must be small letters, digits or _`);
    const t = s.tiers[id];
    if (typeof t.name !== 'string' || !t.name.trim()) throw new SettingsError(`settings: tier ${id} needs a name`);
    const experts = t.yomli_experts || {};
    const fewest = whole(experts.fewest, `tiers.${id}.yomli_experts.fewest`, { max: 99 });
    const most = whole(experts.most, `tiers.${id}.yomli_experts.most`, { min: fewest, max: 99 });
    const startsAt = whole(experts.starts_at, `tiers.${id}.yomli_experts.starts_at`, { min: fewest, max: most });
    // The tier's days for changes are also the latest day on which the recurring fee
    // starts. Stripe: a trial given as a point in time "has to be at least 48 hours in
    // the future", and "the maximum free trial length is 2 years (730 days)".
    const daysForChanges = whole(t.days_for_changes, `tiers.${id}.days_for_changes`, { min: 2, max: 730 });
    tiers[id] = {
      id,
      name: t.name.trim(),
      for_whom: String(t.for_whom || ''),
      setup_fee_cents: whole(t.setup_fee, `tiers.${id}.setup_fee`, { min: 1, max: 999999 }) * 100,
      site_monthly_cents: whole(t.site_monthly, `tiers.${id}.site_monthly`, { min: 1, max: 999999 }) * 100,
      yomli_experts: { fewest, starts_at: startsAt, most },
      days_for_changes: daysForChanges,
      includes: (Array.isArray(t.includes) ? t.includes : []).map((line) => fillIn(String(line), { days_for_changes: daysForChanges }, `tiers.${id}.includes`)),
    };
  }
  if (!tiers[s.usual_tier]) throw new SettingsError('settings: usual_tier must name one of the tiers');

  const yomli = {
    billed_here: yesNo(s.yomli?.billed_here, 'yomli.billed_here'),
    monthly_per_expert_cents: whole(s.yomli?.monthly_per_expert, 'yomli.monthly_per_expert', { min: 1, max: 99999 }) * 100,
  };
  const yearly = {
    offered: yesNo(s.yearly?.offered, 'yearly.offered'),
    site_months_charged: whole(s.yearly?.site_months_charged, 'yearly.site_months_charged', { min: 1, max: 12 }),
  };

  const depositOn = yesNo(s.setup_fee?.deposit?.on, 'setup_fee.deposit.on');
  const depositCents = {};
  for (const id of tierIds) {
    const amount = s.setup_fee?.deposit?.amounts?.[id];
    if (depositOn || amount !== undefined) {
      const cents = whole(amount, `setup_fee.deposit.amounts.${id}`, { min: 1, max: 999999 }) * 100;
      if (cents >= tiers[id].setup_fee_cents) throw new SettingsError(`settings: the deposit of tier ${id} must be less than its setup fee`);
      depositCents[id] = cents;
    }
  }

  const starts = s.subscription?.starts;
  if (starts !== 'when_site_goes_live' && starts !== 'at_sign_up') {
    throw new SettingsError('settings: subscription.starts must be "when_site_goes_live" or "at_sign_up"');
  }
  // One number for every tier is how the sales page (45 and 60 days of changes) and the
  // billing (30 days for all) once disagreed. A file that still carries it is refused,
  // so that nobody sets it and believes it counts.
  if (s.subscription && 'at_the_latest_days_after_sign_up' in s.subscription) {
    throw new SettingsError('settings: subscription.at_the_latest_days_after_sign_up is no longer read: the latest day is each tier\'s days_for_changes');
  }

  const fail = s.when_payments_finally_fail || {};
  const policy = {
    editing_stops_after_days: whole(fail.editing_stops_after_days, 'when_payments_finally_fail.editing_stops_after_days', { max: 3650 }),
    site_stays_up_days: whole(fail.site_stays_up_days, 'when_payments_finally_fail.site_stays_up_days', { max: 3650 }),
    content_kept_days_after_that: whole(fail.content_kept_days_after_that, 'when_payments_finally_fail.content_kept_days_after_that', { max: 3650 }),
  };
  if (policy.editing_stops_after_days > policy.site_stays_up_days) {
    throw new SettingsError('settings: editing cannot stop later than the site comes down');
  }

  const signIn = {
    link_valid_seconds: whole(s.sign_in?.link_valid_minutes, 'sign_in.link_valid_minutes', { min: 1, max: 60 }) * 60,
    links_at_most: whole(s.sign_in?.links_at_most, 'sign_in.links_at_most', { min: 1, max: 20 }),
    stays_signed_in_seconds: whole(s.sign_in?.stays_signed_in_days, 'sign_in.stays_signed_in_days', { min: 1, max: 90 }) * DAY,
  };
  // Stripe: a payment page "can be anywhere from 30 minutes to 24 hours" open.
  const pageSeconds = whole(s.payment_page?.open_for_minutes, 'payment_page.open_for_minutes', { min: 30, max: 24 * 60 }) * 60;
  const forms = {
    sends_at_most: whole(s.forms?.sends_at_most, 'forms.sends_at_most', { min: 1, max: 10000 }),
    within_seconds: whole(s.forms?.within_minutes, 'forms.within_minutes', { min: 1, max: 24 * 60 }) * 60,
  };

  return Object.freeze({
    currency: s.currency,
    product_name: String(s.product_name || 'Website'),
    tiers,
    tier_order: tierIds,
    usual_tier: s.usual_tier,
    every_tier_includes: Array.isArray(s.every_tier_includes) ? s.every_tier_includes.map(String) : [],
    yomli,
    yearly,
    deposit: { on: depositOn, cents: depositCents },
    subscription: { starts },
    policy,
    sign_in: signIn,
    payment_page_seconds: pageSeconds,
    forms,
    legal: {
      terms_url: webAddress(s.legal?.terms_url ?? null, 'legal.terms_url'),
      privacy_url: webAddress(s.legal?.privacy_url ?? null, 'legal.privacy_url'),
    },
    stripe_collects_tax: yesNo(s.tax?.stripe_collects_tax, 'tax.stripe_collects_tax'),
  });
}

export const settings = checkSettings(raw);

// What a client's choice comes to. `choice` is what the form sent; nothing in it is
// trusted. Returns { ok: false, problem } or { ok: true, quote }.
export function quoteFor(choice, s = settings) {
  const tier = Object.hasOwn(s.tiers, choice.tier) ? s.tiers[choice.tier] : null;
  if (!tier) return { ok: false, problem: 'Choose one of the plans.' };
  const billing = choice.billing === 'yearly' ? 'yearly' : choice.billing === 'monthly' ? 'monthly' : null;
  if (!billing) return { ok: false, problem: 'Choose monthly or yearly payment.' };
  if (billing === 'yearly' && !s.yearly.offered) return { ok: false, problem: 'Yearly payment is not offered.' };

  let experts = 0;
  if (s.yomli.billed_here) {
    experts = Number(choice.yomli_experts);
    if (!Number.isInteger(experts)) experts = tier.yomli_experts.starts_at;
    if (experts < tier.yomli_experts.fewest || experts > tier.yomli_experts.most) {
      return { ok: false, problem: `${tier.name} takes from ${tier.yomli_experts.fewest} to ${tier.yomli_experts.most} Yomli experts.` };
    }
  }

  const months = billing === 'yearly' ? 12 : 1;
  const siteCents = billing === 'yearly' ? tier.site_monthly_cents * s.yearly.site_months_charged : tier.site_monthly_cents;
  const yomliEachCents = s.yomli.monthly_per_expert_cents * months;
  const recurringCents = siteCents + yomliEachCents * experts;
  const setupNowCents = s.deposit.on ? s.deposit.cents[tier.id] : tier.setup_fee_cents;
  const setupLaterCents = tier.setup_fee_cents - setupNowCents;
  const recurringWaits = s.subscription.starts === 'when_site_goes_live';

  return {
    ok: true,
    quote: {
      tier: tier.id,
      tier_name: tier.name,
      billing,
      currency: s.currency,
      yomli_experts: experts,
      setup_fee_cents: tier.setup_fee_cents,
      setup_now_cents: setupNowCents,
      setup_later_cents: setupLaterCents,
      site_cents: siteCents,
      yomli_each_cents: yomliEachCents,
      recurring_cents: recurringCents,
      recurring_waits: recurringWaits,
      // The latest day the recurring fee starts: the end of this tier's days for changes.
      latest_days: tier.days_for_changes,
      due_today_cents: setupNowCents + (recurringWaits ? 0 : recurringCents),
    },
  };
}

// Money for a page: "$5,900" or "$5,900.50".
export function money(cents, currency = settings.currency) {
  const amount = cents / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: currency.toUpperCase(),
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2,
  }).format(amount);
}

// The policy of money rule 3, as a pure sum. `account` holds what Stripe last told us.
// Answers what this client may do now. It changes nothing.
export function standing(account, nowSeconds, s = settings) {
  const status = account.subscription_status;
  const notice = account.payment_notice ? safeJson(account.payment_notice) : null;
  if (!account.ended_at) {
    return { state: notice ? 'payment_failing' : 'good', may_edit: true, site_up: true, notice, status };
  }
  const editingStops = account.ended_at + s.policy.editing_stops_after_days * DAY;
  const siteDown = account.ended_at + s.policy.site_stays_up_days * DAY;
  const contentGone = siteDown + s.policy.content_kept_days_after_that * DAY;
  return {
    state: 'ended',
    reason: account.ended_reason || null,
    may_edit: nowSeconds < editingStops,
    site_up: nowSeconds < siteDown,
    content_kept: nowSeconds < contentGone,
    editing_stops_at: editingStops,
    site_down_at: siteDown,
    content_kept_until: contentGone,
    notice,
    status,
  };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}
