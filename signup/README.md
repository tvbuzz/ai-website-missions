# Sign-up and payment

The product's first step: a visitor picks a plan, pays the setup fee on Stripe's own
payment page, and has an account with an empty site record and a sign-in link in the mail.

**State of this module.** It runs on one's own machine in Cloudflare's local runtime, with
a local database, against a stand-in for Stripe. It has never talked to Stripe, never been
deployed, and never sent a mail. No Stripe product, price, customer, payment page or
webhook endpoint was created for it, and no key was used. The prices are working figures,
not decisions.

## The way a client goes

```
sales page ──> sign-up form ──> Stripe's payment page ──> "thank you" page
  (ours)          (ours)          (Stripe's; we never        (ours)
                                   see a card number)
                                         │
                                         │  Stripe tells us: an event, signed
                                         ▼
                              account + empty site record     ──> mail with a sign-in link
                              (made once, from a paid page)            │
                                                                       ▼
                                                account page ──> Stripe's billing page
                                                   (ours)        (card, invoices, cancelling)
```

1. `GET /` shows the three plans from the settings file. `GET /sign-up` shows the sum.
2. `POST /sign-up` asks Stripe for **one** payment page in subscription mode. It holds the
   setup fee as a one-time line and the monthly (or yearly) lines as a subscription that
   starts later. The browser is sent to Stripe.
3. Stripe sends events to `POST /stripe/webhook`. The signature is checked, the event is
   claimed by its id, and the payment page is **read again from Stripe**. Only a page that
   Stripe reports as complete and paid makes an account.
4. The account's address is the one Stripe reports for the payment. A sign-in link goes
   to that address: no password, single use, 15 minutes.
5. `GET /account` shows the plan and what is due. `POST /account/billing` opens Stripe's
   own billing page for that client's customer record.

## Run it

Needs Node 22.13 or later. Nothing else: the local runtime comes with `npm ci`.

```
cd signup
npm ci
npm test          # 108 tests, about 10 seconds
npm run local     # the whole thing on http://127.0.0.1:8787, to click through by hand
npm run walk      # the same way in a real browser, with a picture of each step
                  # (needs Playwright and its Chromium, which this module does not install)
```

`npm run local` prints three addresses: the sales page, the stand-in mailbox where the
sign-in link arrives, and the stand-in for Stripe. Everything is forgotten when it stops.

One test checks the form of each request against Stripe's own published mock. It runs if
`stripe-mock` is installed (`go install github.com/stripe/stripe-mock@latest`, or set
`STRIPE_MOCK` to its path) and is reported as skipped if it is not.

## The settings file

[`settings.js`](settings.js) is the one file for everything the owner may change. The
sales page, the sign-up form and the request to Stripe are all made from it, so what a
client is shown and what a client is charged cannot differ. A file that does not add up
is refused when the Worker starts.

| In the file | Working value | Built? |
| --- | --- | --- |
| Tiers and prices | Setup $2,900 / $5,900 / $9,900; the site $199 / $399 / $799 a month; Yomli $99 a month for each expert | yes |
| Yearly payment | offered: the site fee for 10 months of 12, Yomli at 12 | yes |
| **Money rule 1.** Setup fee in full at sign-up | in full; a deposit is a setting, off | The deposit is charged if switched on. **Nothing collects the rest**: it is only recorded as still due. |
| **Money rule 2.** When the recurring fee starts | the day the site goes live, or 30 days after sign-up if the client stalls | yes |
| **Money rule 3.** When payments finally fail | editing stops at once, the site stays up 30 days, its content is kept 90 more | The dates are worked out and shown to the client. Stopping the editing and taking the site down belong to the modules that edit and publish: they ask `standingOf()`. |
| Sign-in link | 15 minutes, at most 3 open at a time, signed in for 14 days | yes |
| Terms and privacy pages | none | The pages show a marked gap. Real money is refused until both are set. |
| Tax | Stripe does not work out tax | one switch for Stripe Tax; untried |

A change reaches new sign-ups only. A client who already pays keeps their price.

## What it was built to

Stripe's documentation as read on 5 December 2026, API version `2026-11-18.endive`, which
is also the version that Stripe's own Node library (23.2.0) pins; a test compares the two.

| Choice | What Stripe's pages say |
| --- | --- |
| Stripe's hosted payment page, one session in `subscription` mode | One-time and recurring lines may be mixed in subscription mode: "Line items with one-time Prices will be on the initial invoice only." |
| Prices sent inline (`price_data`), not made in Stripe beforehand | So the settings file is the only place a price lives, and nothing has to exist in the Stripe account. |
| The recurring fee waits for go-live: a trial period of 30 days, ended early by `trial_end=now` | The Checkout page on free trials (`subscription_data.trial_period_days`) carries no "legacy" mark. The newer "trial offers" are in private preview with Checkout, and of them Stripe says "You can't modify the trial length after you create the subscription", which go-live must do. "To end a trial early, make an update subscription API call, setting the trial_end value to ... now". |
| The go-live call also sends `proration_behavior=always_invoice` and `off_session=true` | Under billing mode flexible, moving the billing date "doesn't automatically generate a new invoice" unless `proration_behavior` is `always_invoice`. Whether that holds for the end of a trial, Stripe's pages do not settle: a trial in its test area will. `off_session` "Defaults to false (on-session)", and the client is not at the screen when a site is published. |
| A go-live call that Stripe answered with an error is tried again under a new key | Stripe keeps the answer to a request under its idempotency key for 24 hours, "including 500 errors": the same key would get the same failure back all day. |
| The payment page stays open "about 24 hours": five minutes short of it | `expires_at` "can be anywhere from 30 minutes to 24 hours after Checkout Session creation", by Stripe's clock, not ours. |
| An event is a notice; the object is read again | "Stripe doesn't guarantee the delivery of events in the order that they're generated." "Don't use `created` to determine event order." And: "fetch the latest version of the resource from the API before acting on the data". |
| Each event acted on once | "guard against duplicated event receipts by logging the event IDs you've processed" |
| The account is made by the event **and** by the page the client lands on | Stripe's fulfilment guide asks for both, and says the function "might be called multiple times, possibly concurrently, for the same Checkout Session". |
| Signature: `Stripe-Signature`, `t=` and `v1=`, HMAC-SHA256 of `timestamp.body`, five minutes | "Our libraries have a default tolerance of 5 minutes". "To prevent downgrade attacks, ignore signature schemes other than v1." A tolerance of 0 "disables the recency check entirely", so it is refused here. |
| Access ends on `canceled` and `unpaid` | "When a subscription changes to canceled or unpaid, revoke access to your product". |
| Stripe's own billing page | A portal session for the signed-in client's customer id: "Make sure to authenticate customers on your site before creating sessions for them." |
| Snapshot events, not the newer thin events | Stripe recommends thin events for new integrations, but its subscription guides still use snapshot events, and I did not find the thin names for failed invoices. Since every event is only a notice here, moving later is small. |

Events acted on: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, `checkout.session.expired`; `invoice.paid`,
`invoice.payment_failed`, `invoice.payment_action_required`, `invoice.marked_uncollectible`
and `invoice.voided`; and every `customer.subscription.*` (created, updated, deleted).
Anything else is answered with success at once and set aside. That matters for
`invoice.created`: "If Stripe fails to receive a successful response to invoice.created,
we delay finalizing all invoices with automatic collection for up to 72 hours."

A timer every five minutes does what an event or a visit did not: it settles payment pages
that are still open (the one looked at longest ago first), sends a welcome mail that could
not be sent, starts the fee of a live site whose go-live call failed, and reads each
subscription again once a day.

## What keeps it right when things go wrong

| What happens | What stops the harm |
| --- | --- |
| The same event twice, or five times at once | a row per event id, claimed before any work; UNIQUE lines on the account's address, customer, payment page and subscription; the welcome mail claimed by one UPDATE |
| Events out of order | nothing is taken from the event but an id; the object is read from Stripe |
| A forged or stale signature | refused before anything is read or written; a signed event for the other mode (live or test) is refused too |
| A payment with no account | the event, the landing page and a timer every five minutes each settle a paid page by themselves; a failed reading answers 500, so Stripe sends the event again |
| An account with no payment | an account is made only from a page that Stripe reports complete **and** paid; a bank debit waits for the money |
| A client who pays twice | a client with an account gets a sign-in link, not a payment page; a second click within 30 seconds opens no second page; an old payment page is closed at Stripe before a new one opens; a second payment that still gets through makes no second account and is listed for a person in the `attention` table, with the second subscription, **which a person must cancel at Stripe**: nothing here cancels or refunds |
| A bank debit that fails, or never arrives | the address is freed to sign up again, at once when Stripe says it failed and after 14 days when Stripe says nothing; a person is told, since Stripe made a subscription beside the failed payment |
| A paid page that cannot become an account | listed for a person; the client is shown "you do not need to pay again", not a new payment page |
| The prices change while a sign-up form is open | the form carries the sum it showed; if the sum is no longer right the client sees the new one before Stripe is asked for anything |
| Stripe fails when a site is published | the site is live; the timer starts the fee, under a new key if Stripe had answered with an error |
| A client who cancelled while the site was built | going live starts no fee and a person is told |
| A sign-in link used twice, or by another address | one UPDATE redeems it; only its SHA-256 is kept; it is written only for an account, to the address that paid; opening it shows a button and uses nothing, since mail scanners open links |
| A client who closes the payment page | nothing exists yet; they can return to the same page; an abandoned page runs out after 24 hours |
| A real key on a trial set-up | three modes, `stand-in`, `sandbox`, `live`. A key of the wrong kind, an address for Stripe other than Stripe's own outside stand-in mode, an address of our own that is not https, or tools for one's own machine left on, shut every route to Stripe before any call is made: the pages, the timer and go-live alike. `live` is refused today. |
| A form sent from another site | a form is taken only from our own pages, by what the browser says of where it comes from; a body larger than a form or an event can be is cut off as it is read |

## The stand-in for Stripe, and Stripe's own mock

Two things play Stripe, for different purposes.

**The stand-in** ([`stand-in/stripe.js`](stand-in/stripe.js)) is written for this module
from Stripe's documentation. It answers the calls we make, serves a page in place of the
payment page and one in place of the billing page, and sends signed events. A test can
hold its events back, send them in any order, twice, forged or stale, and play Stripe
being down. All behaviour tests run against it.

**Stripe's published mock** (`stripe-mock`, v0.206.0 here) installs with `go install`. It
refuses a request that does not fit Stripe's published description of its API, so one
test sends it every request this module makes. It keeps no state and sends no events,
which is why it cannot replace the stand-in.

Stripe's Node library is a test dependency only: our signature check and the library's
are held against each other in both directions.

### What the stand-in cannot show

It was written from the documentation by the same hands that wrote the module. Where both
misread Stripe, the tests pass and the module is wrong. Only a trial in Stripe's test area
shows:

- whether Stripe accepts the session as built: inline prices with a one-time line, a
  trial, and `billing_mode` flexible together (the mock accepts its form, not its sense);
- **whether the go-live call bills at once.** The stand-in makes an invoice the moment
  `trial_end` is set to `now`, because I wrote it to. Stripe's pages do not say plainly
  that it does under billing mode flexible. This is the first thing to look at;
- what Stripe reports as the sum of a payment page whose recurring lines wait in a trial
  (the module records it and does not depend on it), and whether such a page reports
  `paid` as its pages say;
- what becomes of the subscription when a first payment by bank debit fails;
- which events Stripe really sends, and in which order, when `trial_end` is set to `now`,
  and whether closing a page by hand sends `checkout.session.expired`;
- whether a client can change the email address on Stripe's page. The module does not
  depend on the answer: the account follows the address Stripe reports;
- what Stripe's payment page and its mails look like, and what a declined card does;
- 3-D Secure, bank debits and every other way of paying, as they really behave;
- Stripe's retries of a failed payment, their timing, and what the account's own settings
  do when they end;
- the billing page: what a client can change there depends on a setting of the account;
- tax, currencies other than US dollars, refunds and disputes: none is built.

## What a trial in Stripe's test area needs

Nothing here has been tried against Stripe. A first trial is the owner's to open. It needs:

1. **A sandbox** in the Stripe account. Stripe: "For new integrations, use general
   sandboxes". Nothing in a sandbox touches live money or live customers.
2. **A restricted key of that sandbox** (it starts `rk_test_`), allowed to write Checkout
   Sessions, Billing Portal sessions and Subscriptions and to read Invoices. Stripe's
   pages name these permissions `checkout_session_write`, `customer_portal_write`,
   `subscription_write` and `invoice_read`.
3. **Somewhere to run the Worker** that Stripe can reach, or Stripe's command-line tool
   forwarding events to one's own machine (`stripe listen --forward-to`), which prints a
   signing secret of its own.
4. **A webhook endpoint in the sandbox** (Stripe calls it an event destination), pointed
   at `/stripe/webhook`, for snapshot events, API version `2026-11-18.endive`, for the
   events listed above. Its signing secret is the second secret.
5. **The billing page switched on** in the sandbox's settings: Stripe keeps that
   configuration separately for a sandbox and for live.
6. **One setting to choose**, under the subscription settings: what happens when all
   retries of a payment have failed. It must be "Cancel the subscription" or "Mark the
   subscription as unpaid". If it is left at "Leave the subscription past-due", or set
   to "Pause the subscription", money rule 3 never starts.
7. `STRIPE_MODE=sandbox`, `PUBLIC_ORIGIN` (https, with no path), and the two secrets, set
   as secrets of the deployment and written in no file. `STRIPE_API_BASE` and
   `STRIPE_PAGES_ORIGIN` must not be set. The module refuses a live key in sandbox mode.

Sandbox mode still has no real mailer: the sign-in link is read from the `outbox` table.

## Left to the owner

- **Every price and every line of the sales page.** They are working figures and
  working wording.
- **Legal text.** None was written. The pages show `[Terms: …]`, `[Privacy notice: …]` and
  a marked gap above the pay button. Real money is refused until both pages are named in
  the settings file.
- **A mail service.** None is chosen; only a stand-in exists.
- **The deposit.** If it is switched on, something must collect the rest at approval.
- **The trial above, and going live.** No deployment exists.

## Known limits

- **The sign-up form tells whether an address is a client's.** For a client's address it
  answers "we sent you a sign-in link" and mails one (at most three in 15 minutes); for
  any other it goes to payment. The sign-in form does not tell. Hiding it here would mean
  sending a paying client to pay again.
- **Someone who knows a buyer's address can get in their way before they pay.** One
  address has one open payment page: a stranger who signs up with it shares that page,
  and by choosing another plan closes it and opens another. They cannot pay less than the
  page shows, see anything, or get the account, which goes to the address that paid.
- **A client whose subscription ended cannot sign up again with the same address.** They
  are sent a sign-in link, and nothing here starts a new subscription for an account.
- Nothing limits how often a form can be sent, here or at sign-in, beyond three links for
  one account in 15 minutes. A rate limit belongs in front of the Worker.
- The sign-in form answers a little later for a client's address than for another, since
  only then is a mail written. Someone measuring could tell the two apart.
- A sign-in link carries its secret in its address for the 15 minutes it lasts. The page
  it opens asks browsers to pass no address on, and holds nothing from elsewhere.
- While a webhook secret is being replaced, the old one is accepted as long as it is set.
  It must be taken out when Stripe stops signing with it.
- Two readings of the same subscription that finish within the same second can be written
  in the wrong order. The timer reads every subscription again within a day.
- If the Worker dies between claiming the welcome mail and sending it, that mail is lost.
  The client can ask for a link on the sign-in page. A mail that failed to send is sent
  again by the timer.
- An event is handled while Stripe waits for the answer, not through a queue. Under load
  Stripe would time out and send again, which is safe but slow.
- A payment page on a custom domain of the Stripe account would be refused as "not
  Stripe's": only `checkout.stripe.com` and `billing.stripe.com` are let through.
- The `attention` table lists money that needs a person. Nothing shows it to anyone yet.
- A bank debit that is still on its way after 14 days is given up here, so that the
  address can sign up again. If the money then arrives, the account is still made.
- The local runtime that the tests use (`miniflare`) brings packages that `npm audit`
  flags. No version of it is free of them today. They are used by the tests only, and
  nothing of them is deployed.

## For the modules that come next

```js
import { wentLive, standingOf } from './src/app.js';

await wentLive(env, siteId);          // the site is live: the recurring fee starts today, once.
                                      // If Stripe fails, the timer tries again.
await standingOf(env, accountId);     // { state, may_edit, site_up, content_kept, site_down_at, … }
```

## Files

| | |
| --- | --- |
| `settings.js` | the one settings file |
| `src/settings.js` | checks it; works out a quote; the policy of money rule 3 |
| `src/checkout.js` | the request for Stripe's payment page |
| `src/stripe.js` | the seven calls to Stripe, over plain `fetch` |
| `src/signature.js` | the check of Stripe's signature |
| `src/accounts.js` | what a payment does; reading a subscription; go-live; the timer |
| `src/signin.js`, `src/mail.js` | the sign-in link; the stand-in mailer |
| `src/pages.js`, `src/app.js`, `src/worker.js` | the pages, the routes, the Worker |
| `migrations/0001_init.sql` | the tables |
| `stand-in/stripe.js` | the stand-in for Stripe |
| `bin/local.js`, `bin/walk.js` | run it by hand; walk it in a browser |
| `wrangler.example.jsonc` | a sketch of a deployment, never tried |
| `test/` | the tests |

The Worker has no dependency at run time. `miniflare` (Cloudflare's local runtime) and
`stripe` (for the signature comparison) are used by the tests only.
