// The settings file: that the working prices add up to the sums they were set from,
// that a file which does not add up is refused, and that each of the three money rules
// turns with one setting.
import test from 'node:test';
import assert from 'node:assert/strict';
import raw from '../settings.js';
import { checkSettings, quoteFor, standing, money, SettingsError } from '../src/settings.js';
import { checkoutParams } from '../src/checkout.js';
import { salesPage, signUpPage } from '../src/pages.js';

const DAY = 86400;
const copy = () => structuredClone(raw);
const settings = checkSettings(raw);
const quote = (choice, s = settings) => {
  const q = quoteFor(choice, s);
  assert.equal(q.ok, true, q.problem);
  return q.quote;
};

test('the working prices are the ones on the table', () => {
  // Setup, the site each month, and the month in all.
  const solo = quote({ tier: 'solo', billing: 'monthly', yomli_experts: 1 });
  const team = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  const firm = quote({ tier: 'firm', billing: 'monthly', yomli_experts: 4 });
  assert.deepEqual([solo.setup_fee_cents, team.setup_fee_cents, firm.setup_fee_cents], [290000, 590000, 990000]);
  assert.deepEqual([solo.site_cents, team.site_cents, firm.site_cents], [19900, 39900, 79900]);
  assert.deepEqual([solo.recurring_cents, team.recurring_cents, firm.recurring_cents], [29800, 49800, 119500]);
  assert.equal(settings.yomli.monthly_per_expert_cents, 9900);
});

test('a first year costs what the table says, monthly and yearly', () => {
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

test('money rule 2: the fee waits for go-live, at the latest until the plan\'s days for changes are over, or starts at sign-up with one setting', () => {
  const waits = quote({ tier: 'team', billing: 'monthly', yomli_experts: 1 });
  assert.equal(waits.recurring_waits, true);
  assert.equal(waits.latest_days, 45);
  const signup = { id: 'su_x', email: 'a@b.example', attempt_at: 1_800_000_000 };
  const asked = checkoutParams({ signup, quote: waits, settings, origin: 'https://app.example' });
  assert.equal(asked.subscription_data.trial_period_days, 45);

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
  broken((s) => { s.tiers.team.days_for_changes = 1; }, /days_for_changes/);
  broken((s) => { s.tiers.firm.days_for_changes = 731; }, /days_for_changes/);
  broken((s) => { delete s.tiers.solo.days_for_changes; }, /days_for_changes/);
  broken((s) => { s.tiers.solo.days_for_changes = '30'; }, /days_for_changes/);
  // The one number for every plan is gone. A file that still sets it is refused, so that
  // nobody sets it and believes it counts.
  broken((s) => { s.subscription.at_the_latest_days_after_sign_up = 30; }, /no longer read/);
  broken((s) => { s.tiers.team.includes.push('Changes for {days} days'); }, /\{days\}/);
  broken((s) => { s.forms.sends_at_most = 0; }, /forms/);
  broken((s) => { delete s.forms; }, /forms/);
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

// ---- one number for a plan's days ---------------------------------------------------------------
//
// The sales page once promised Team 45 and Firm 60 days of changes while the fee started
// after 30 days for every plan. Each plan now has one number, `days_for_changes`, and the
// sales page and the billing both read it. These tests fail if they ever part again.

function whatEachPlaceSays(s) {
  const said = {};
  const sales = String(salesPage({ settings: s }));
  const note = /the fee starts then: ([^<]+) days after you sign up/.exec(sales);
  assert.ok(note, 'the sales page says when the fee starts at the latest');
  const inNote = Object.fromEntries(note[1].split(', ').map((part) => { const at = part.lastIndexOf(' '); return [part.slice(0, at), Number(part.slice(at + 1))]; }));
  for (const id of s.tier_order) {
    const tier = s.tiers[id];
    const card = new RegExp(`<h3>${tier.name}</h3>[\\s\\S]*?</li>\\s*(?=<li class="tier|</ul>)`).exec(sales);
    assert.ok(card, `the sales page has a card for ${tier.name}`);
    const onCard = [...card[0].matchAll(/Changes on screen for (\d+) days/g)].map((m) => Number(m[1]));
    const choice = { tier: id, billing: 'monthly', yomli_experts: tier.yomli_experts.starts_at };
    const q = quote(choice, s);
    const form = String(signUpPage({ settings: s }, { choice, quote: q }));
    const onForm = /If your site is not live (\d+) days after you sign up/.exec(form);
    const asked = checkoutParams({ signup: { id: 'su_x', email: 'a@b.example', attempt_at: 1_800_000_000 }, quote: q, settings: s, origin: 'https://app.example' });
    said[id] = {
      settings: tier.days_for_changes,
      sales_card: onCard,
      sales_note: inNote[tier.name],
      sign_up_form: onForm ? Number(onForm[1]) : null,
      quote: q.latest_days,
      stripe_is_asked: asked.subscription_data.trial_period_days,
    };
  }
  return said;
}

test('a plan\'s days for changes: the sales page, the sign-up form and what Stripe is asked say the same number', () => {
  const said = whatEachPlaceSays(settings);
  assert.deepEqual(Object.fromEntries(Object.entries(said).map(([id, v]) => [id, v.settings])), { solo: 30, team: 45, firm: 60 }, 'the working windows');
  for (const [id, v] of Object.entries(said)) {
    assert.deepEqual(v, { settings: v.settings, sales_card: [v.settings], sales_note: v.settings, sign_up_form: v.settings, quote: v.settings, stripe_is_asked: v.settings }, id);
  }
});

test('a plan\'s days for changes: changed in the one place, every place follows', () => {
  const changed = copy();
  changed.tiers.solo.days_for_changes = 14;
  changed.tiers.team.days_for_changes = 50;
  changed.tiers.firm.days_for_changes = 90;
  const said = whatEachPlaceSays(checkSettings(changed));
  for (const [id, days] of [['solo', 14], ['team', 50], ['firm', 90]]) {
    assert.deepEqual(said[id], { settings: days, sales_card: [days], sales_note: days, sign_up_form: days, quote: days, stripe_is_asked: days }, id);
  }
});

test('a plan\'s days for changes: no line of the settings file types a number of days by hand', () => {
  // A line like "Changes on screen for 45 days" is how the two came apart. Every line a
  // client reads takes the number from {days_for_changes}, or names no days at all.
  const lines = [...raw.every_tier_includes];
  for (const tier of Object.values(raw.tiers)) lines.push(tier.for_whom, ...tier.includes);
  for (const line of lines) assert.equal(/\d+\s*(?:-\s*)?(?:days?|weeks?|months?)\b/i.test(line), false, `"${line}" types a length of time by hand`);
  for (const [id, tier] of Object.entries(raw.tiers)) {
    assert.equal(tier.includes.filter((line) => line.includes('{days_for_changes}')).length, 1, `${id} says its days for changes once, from the setting`);
  }
  // And the checked settings carry no second number that could be read in its place.
  assert.deepEqual(Object.keys(settings.subscription), ['starts']);
});

test('a plan\'s days for changes: with the fee set to start at sign-up, no page speaks of a latest day and Stripe is asked for no wait', () => {
  const changed = copy();
  changed.subscription.starts = 'at_sign_up';
  const s = checkSettings(changed);
  const sales = String(salesPage({ settings: s }));
  assert.match(sales, /The monthly fee starts when you sign up\./);
  assert.equal(/days after you sign up/.test(sales), false);
  const choice = { tier: 'firm', billing: 'monthly', yomli_experts: 4 };
  assert.equal(/days after you sign up/.test(String(signUpPage({ settings: s }, { choice, quote: quote(choice, s) }))), false);
});
