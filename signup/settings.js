// The one settings file of sign-up and payment.
//
// Everything that the owner may change is here, and nowhere else: the tiers, the prices,
// Yomli's line, yearly payment, and the three money rules. The sales page, the sign-up
// form and the request to Stripe's payment page are all made from this file, so what a
// client is shown and what a client is charged cannot differ.
//
// Every figure is a WORKING figure, not a decided price. Amounts are whole US dollars.
//
// A change here reaches new sign-ups only. A client who already pays keeps the price they
// signed up at, until someone changes their subscription in Stripe.
//
// `src/settings.js` checks this file when the Worker starts and refuses a file that does
// not add up (a missing tier, a price that is not a whole number, a deposit above the fee).

export default {
  currency: 'usd',

  // ---------------------------------------------------------------------------------
  // The tiers. The order here is the order on the sales page.
  //   setup_fee      one payment, at sign-up
  //   site_monthly   the site, each month
  //   yomli_experts  how many experts publish from Yomli: the fewest a client of this
  //                  tier can choose, the number the form starts at, and the most
  //   includes       the lines shown on the sales page: a working draft of what each
  //                  tier holds, to be confirmed.
  // ---------------------------------------------------------------------------------
  tiers: {
    solo: {
      name: 'Solo',
      for_whom: 'An owner-led firm where one person decides.',
      setup_fee: 2900,
      site_monthly: 199,
      days_for_changes: 30,
      yomli_experts: { fewest: 0, starts_at: 0, most: 1 },
      includes: [
        'One person gives the brief',
        'Three design directions to choose from',
        'Changes on screen for {days_for_changes} days before you approve',
        'Up to 10 pages at launch',
        'One lead funnel',
        'Help by email',
      ],
    },
    team: {
      name: 'Team',
      for_whom: 'An established firm where several people have a say.',
      setup_fee: 5900,
      site_monthly: 399,
      days_for_changes: 45,
      yomli_experts: { fewest: 1, starts_at: 1, most: 4 },
      includes: [
        'Up to four people give the brief, with a summary of where they agree and differ',
        'Four design directions to choose from',
        'Changes on screen for {days_for_changes} days before you approve',
        'Up to 25 pages at launch',
        'Three lead funnels',
        'Priority email, and a review each quarter',
      ],
    },
    firm: {
      name: 'Firm',
      for_whom: 'A firm with several practice leads or product lines.',
      setup_fee: 9900,
      site_monthly: 799,
      days_for_changes: 60,
      yomli_experts: { fewest: 4, starts_at: 4, most: 8 },
      includes: [
        'Up to eight people give the brief, with the same summary',
        'Five design directions to choose from',
        'Changes on screen for {days_for_changes} days before you approve',
        'Up to 50 pages at launch',
        'Ten lead funnels',
        'A named contact, and a review each month',
      ],
    },
  },

  // The tier that the sales page marks as the usual choice.
  usual_tier: 'team',

  // What every tier holds, shown once under the three tiers.
  every_tier_includes: [
    'Your present site\'s content moved over, and its old addresses redirected',
    'Search and AI-search foundations, kept current from one shared core',
    'Running the site by talking to your own AI assistant, within fair use',
  ],

  // ---------------------------------------------------------------------------------
  // Yomli: weekday LinkedIn posts, and a weekly article that also publishes to the site.
  //   monthly_per_expert  the price of Yomli for one expert, each month.
  //   billed_here         true: Yomli is a second line on this subscription.
  //                       false: the form does not offer it, and Yomli bills it itself.
  // ---------------------------------------------------------------------------------
  yomli: {
    billed_here: true,
    monthly_per_expert: 99,
  },

  // ---------------------------------------------------------------------------------
  // Yearly payment. The site fee is charged for `site_months_charged` months of twelve,
  // so 10 means two months off. Yomli stays at twelve times its own monthly price.
  // ---------------------------------------------------------------------------------
  yearly: {
    offered: true,
    site_months_charged: 10,
  },

  // ---------------------------------------------------------------------------------
  // Money rule 1. Is the setup fee paid in full at sign-up?
  //   deposit.on = false   the whole setup fee is charged on the payment page. (Working choice.)
  //   deposit.on = true    only the deposit below is charged at sign-up. The rest is
  //                        recorded on the account as still due at approval.
  //                        NOT BUILT: nothing here charges that rest. Whoever builds the
  //                        approval step has to raise it, or it is never collected.
  // The deposit figures are placeholders until the deposit is switched on.
  // ---------------------------------------------------------------------------------
  setup_fee: {
    deposit: {
      on: false,
      amounts: { solo: 750, team: 1500, firm: 2500 },
    },
  },

  // ---------------------------------------------------------------------------------
  // Money rule 2. When does the monthly (or yearly) fee start?
  //   starts = 'when_site_goes_live'   nothing recurring is charged at sign-up. The first
  //                                    charge is made the day the site goes live, or at
  //                                    the end of the tier's own days for changes
  //                                    (`days_for_changes` of the tier, above) if the
  //                                    site is not live by then, whichever is first.
  //                                    (Working choice.)
  //   starts = 'at_sign_up'            the first month is charged with the setup fee.
  // The latest day is not written here: it is each tier's `days_for_changes`, so that
  // what the sales page promises and what Stripe is asked for are one number.
  // ---------------------------------------------------------------------------------
  subscription: {
    starts: 'when_site_goes_live',
  },

  // ---------------------------------------------------------------------------------
  // Money rule 3. What happens when payments finally fail, or the subscription ends?
  // While Stripe is still retrying a failed payment, nothing changes for the client but
  // a notice. Once Stripe gives up (the subscription is "unpaid" or "canceled"):
  //   editing_stops_after_days       0 = at once. (Working choice.)
  //   site_stays_up_days             the live site stays as it is for this long, then is
  //                                  due to be replaced by a holding page. (Working: 30.)
  //   content_kept_days_after_that   the content is kept this much longer, for a return
  //                                  or an export. (From the plan: 90.)
  // This module only records the dates and answers "may this client edit?" and "should
  // this site be up?". It takes no site down and deletes nothing.
  // ---------------------------------------------------------------------------------
  when_payments_finally_fail: {
    editing_stops_after_days: 0,
    site_stays_up_days: 30,
    content_kept_days_after_that: 90,
  },

  // ---------------------------------------------------------------------------------
  // Sign-in by a link sent to the client's email. No password exists.
  // ---------------------------------------------------------------------------------
  sign_in: {
    link_valid_minutes: 15,
    // At most this many links for one account inside the time a link is valid.
    links_at_most: 3,
    // How long a browser stays signed in.
    stays_signed_in_days: 14,
  },

  // ---------------------------------------------------------------------------------
  // How often one visitor may send a form (sign-up, sign-in, the billing button). Each
  // sign-up asks Stripe for a payment page, so a form that can be sent without end is a
  // way to flood the Stripe account. Counted for each network address; a visitor over
  // the limit is asked to wait. A limit in front of the Worker can be added on top.
  // ---------------------------------------------------------------------------------
  forms: {
    sends_at_most: 20,
    within_minutes: 10,
  },

  // How long Stripe's payment page stays open for one sign-up. Stripe allows from 30
  // minutes to 24 hours.
  payment_page: {
    open_for_minutes: 24 * 60,
  },

  // ---------------------------------------------------------------------------------
  // Left to the owner. Nothing legal is written in this module.
  //   terms_url, privacy_url   the addresses of the owner's own pages. While one is null
  //                            the sign-up form shows a marked gap in its place, and the
  //                            Worker refuses to open a payment page against live Stripe.
  //   stripe_collects_tax      Stripe can work out sales tax for a fee. Whether to, and
  //                            under which tax category, is a question for an accountant.
  // ---------------------------------------------------------------------------------
  legal: {
    terms_url: null,
    privacy_url: null,
  },
  tax: {
    stripe_collects_tax: false,
  },

  // The name a client sees on the pages and in the mail. A placeholder: the product has
  // no name yet.
  product_name: 'AI-ready website',
};
