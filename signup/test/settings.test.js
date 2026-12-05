// The settings file: that the working prices add up to the pricing proposal's own sums,
// that a file which does not add up is refused, and that each of the three money rules
// turns with one setting.
import test from 'node:test';
import assert from 'node:assert/strict';
import raw from '../settings.js';
import { checkSettings, quoteFor, standing, money, SettingsError } from '../src/settings.js';
import { checkoutParams } from '../src/checkout.js';

const DAY = 86400;
const copy = () => structuredClone(raw);
const settings = checkSettings(raw);
const quote = (choice, s = settings) => {
  const q = quoteFor(choice, s);
  assert.equal(q.ok, true, q.problem);
  return q.quote;
};

test('the working prices are the pricing proposal\'s', () => {
  // The table of 4 December 2026: setup, the site each month, and the month in all.
  const solo = quote({ tier: 'solo', billing: 'monthly', yomli_experts: 1 });
  const team = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  const firm = quote({ tier: 'firm', billing: 'monthly', yomli_experts: 4 });
  assert.deepEqual([solo.setup_fee_cents, team.setup_fee_cents, firm.setup_fee_cents], [290000, 590000, 990000]);
  assert.deepEqual([solo.site_cents, team.site_cents, firm.site_cents], [19900, 39900, 79900]);
  assert.deepEqual([solo.recurring_cents, team.recurring_cents, firm.recurring_cents], [29800, 49800, 119500]);
  assert.equal(settings.yomli.monthly_per_expert_cents, 9900);
});

test('a first year costs what the proposal says, monthly and yearly', () => {
  const firstYear = (tier, experts, billing) => {
    const q = quote({ tier, billing, yomli_experts: experts });
    return q.setup_fee_cents + q.recurring_cents * (billing === 'yearly' ? 1 : 12);
  };
  assert.deepEqual([firstYear('solo', 1, 'monthly'), firstYear('team', 1, 'monthly'), firstYear('firm', 4, 'monthly')], [647600, 1187600, 2424000]);
  // Yearly: two months off the site fee, Yomli at twelve times its own price.
  assert.deepEqual([firstYear('solo', 1, 'yearly'), firstYear('team', 1, 'yearly'), firstYear('firm', 4, 'yearly')], [607800, 1107800, 2264200]);
});

test('Solo may leave Yomli out; Team and Firm may not go under their number', () => {
  assert.equal(quote({ tier: 'solo', billing: 'monthly', yomli_experts: 0 }).recurring_cents, 19900);
  assert.equal(quoteFor({ tier: 'team', billing: 'monthly', yomli_experts: 0 }).ok, false);
  assert.equal(quoteFor({ tier: 'firm', billing: 'monthly', yomli_experts: 3 }).ok, false);
  assert.equal(quoteFor({ tier: 'solo', billing: 'monthly', yomli_experts: 2 }).ok, false);
});

test('a choice that is not on the list is refused, not guessed', () => {
  assert.equal(quoteFor({ tier: 'platinum', billing: 'monthly' }).ok, false);
  assert.equal(quoteFor({ tier: '__proto__', billing: 'monthly' }).ok, false);
  assert.equal(quoteFor({ tier: 'team', billing: 'weekly' }).ok, false);
});

test('money rule 1: the setup fee in full by default, a deposit with one setting', () => {
  const full = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  assert.equal(full.setup_now_cents, 590000);
  assert.equal(full.setup_later_cents, 0);
  assert.equal(full.due_today_cents, 590000);

  const changed = copy();
  changed.setup_fee.deposit.on = true;
  const deposit = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 }, checkSettings(changed));
  assert.equal(deposit.setup_now_cents, 150000);
  assert.equal(deposit.setup_later_cents, 440000);
  assert.equal(deposit.due_today_cents, 150000);
});

test('money rule 2: the fee waits for go-live with a cap of 30 days, or starts at sign-up with one setting', () => {
  const waits = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  assert.equal(waits.recurring_waits, true);
  assert.equal(waits.latest_days, 30);
  const signup = { id: 'su_x', email: 'a@b.example', attempt_at: 1_800_000_000 };
  const asked = checkoutParams({ signup, quote: waits, settings, origin: 'https://app.example' });
  assert.equal(asked.subscription_data.trial_period_days, 30);

  const changed = copy();
  changed.subscription.starts = 'at_sign_up';
  const s = checkSettings(changed);
  const atOnce = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 }, s);
  assert.equal(atOnce.recurring_waits, false);
  assert.equal(atOnce.due_today_cents, 590000 + 49800);
  assert.equal('trial_period_days' in checkoutParams({ signup, quote: atOnce, settings: s, origin: 'https://app.example' }).subscription_data, false);
});

test('money rule 3: editing stops first, the site stays up 30 days, the content 90 more', () => {
  const ended = 1_800_000_000;
  const account = { subscription_status: 'unpaid', ended_at: ended, ended_reason: 'unpaid', payment_notice: null };
  const dayOne = standing(account, ended + 60);
  assert.deepEqual([dayOne.state, dayOne.may_edit, dayOne.site_up, dayOne.content_kept], ['ended', false, true, true]);
  assert.equal(dayOne.site_down_at, ended + 30 * DAY);
  assert.equal(dayOne.content_kept_until, ended + 120 * DAY);
  const day29 = standing(account, ended + 29 * DAY);
  assert.deepEqual([day29.may_edit, day29.site_up], [false, true]);
  const day31 = standing(account, ended + 31 * DAY);
  assert.deepEqual([day31.may_edit, day31.site_up, day31.content_kept], [false, false, true]);
  const day121 = standing(account, ended + 121 * DAY);
  assert.deepEqual([day121.site_up, day121.content_kept], [false, false]);

  // Turned: the site stays 45 days, editing 7.
  const changed = copy();
  changed.when_payments_finally_fail = { editing_stops_after_days: 7, site_stays_up_days: 45, content_kept_days_after_that: 10 };
  const s = checkSettings(changed);
  assert.equal(standing(account, ended + 5 * DAY, s).may_edit, true);
  assert.equal(standing(account, ended + 40 * DAY, s).site_up, true);
  assert.equal(standing(account, ended + 46 * DAY, s).site_up, false);
});

test('while Stripe is still retrying, nothing changes for the client but a notice', () => {
  const failing = standing({ subscription_status: 'past_due', ended_at: null, payment_notice: JSON.stringify({ invoice: 'in_x', next_try_at: 5 }) }, 1);
  assert.deepEqual([failing.state, failing.may_edit, failing.site_up], ['payment_failing', true, true]);
  const good = standing({ subscription_status: 'active', ended_at: null, payment_notice: null }, 1);
  assert.deepEqual([good.state, good.may_edit, good.site_up], ['good', true, true]);
});

test('a settings file that does not add up is refused', () => {
  const broken = (change, pattern) => {
    const s = copy();
    change(s);
    assert.throws(() => checkSettings(s), (error) => error instanceof SettingsError && pattern.test(error.message), String(pattern));
  };
  broken((s) => { s.tiers.team.setup_fee = 5900.5; }, /setup_fee/);
  broken((s) => { s.tiers.team.site_monthly = '399'; }, /site_monthly/);
  broken((s) => { s.tiers.team.site_monthly = -1; }, /site_monthly/);
  broken((s) => { s.usual_tier = 'gold'; }, /usual_tier/);
  broken((s) => { s.tiers = {}; }, /tier/);
  broken((s) => { s.yomli.monthly_per_expert = 0; }, /yomli/);
  broken((s) => { s.yearly.site_months_charged = 13; }, /site_months_charged/);
  broken((s) => { s.setup_fee.deposit.on = true; s.setup_fee.deposit.amounts.team = 5900; }, /deposit/);
  broken((s) => { s.setup_fee.deposit.on = true; delete s.setup_fee.deposit.amounts.firm; }, /deposit/);
  broken((s) => { s.subscription.starts = 'whenever'; }, /subscription\.starts/);
  // Stripe's own limits: a trial of at least two days and at most 730.
  broken((s) => { s.subscription.at_the_latest_days_after_sign_up = 1; }, /at_the_latest/);
  broken((s) => { s.subscription.at_the_latest_days_after_sign_up = 731; }, /at_the_latest/);
  broken((s) => { s.when_payments_finally_fail.editing_stops_after_days = 31; }, /editing/);
  broken((s) => { s.payment_page.open_for_minutes = 10; }, /payment_page/);
  broken((s) => { s.legal.terms_url = 'http://plain.example/terms'; }, /https/);
  broken((s) => { s.tiers.team.yomli_experts.starts_at = 9; }, /starts_at/);
});

test('money is written the way a page shows it', () => {
  assert.equal(money(590000), '$5,900');
  assert.equal(money(9900), '$99');
  assert.equal(money(1050), '$10.50');
});
