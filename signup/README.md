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
   to that address: no password, single use, 15 minutes. The link is built from our own
   address as it is set (`PUBLIC_ORIGIN`), never from what a request says of itself. With
   that setting missing or not a plain address, no link is written at all: the module
   refuses, and says so on the page and in the log.
5. `GET /account` shows the plan and what is due. `POST /account/billing` opens Stripe's
   own billing page for that client's customer record.

## Run it

Needs Node 22.13 or later. Nothing else: the local runtime comes with `npm ci`.

```
cd signup
npm ci
npm test          # 261 tests, about half a minute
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
| **Money rule 2.** When the recurring fee starts | the day the site goes live, or the day the plan's days for changes are over, whichever comes first: Solo 30, Team 45, Firm 60 days after sign-up | yes. Each plan has **one** number, `days_for_changes`. The sales page, the sign-up form and the request to Stripe all read it, and a test fails if any of them says another. |
| **Money rule 3.** When payments finally fail | editing stops at once, the site stays up 30 days, its content is kept 90 more | The dates are worked out and shown to the client. Stopping the editing and taking the site down belong to the modules that edit and publish: they ask `standingOf()`. |
| Sign-in link | 15 minutes, at most 3 open at a time, signed in for 14 days | yes |
| How often a form may be sent | 20 times in 10 minutes from one network address. Using a sign-in link and signing out are not counted | yes, see "Known limits" |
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
| The recurring fee waits for go-live: a trial period as long as the plan's days for changes, ended early by `trial_end=now` | The Checkout page on free trials (`subscription_data.trial_period_days`) carries no "legacy" mark. The newer "trial offers" are in private preview with Checkout, and of them Stripe says "You can't modify the trial length after you create the subscription", which go-live must do. "To end a trial early, make an update subscription API call, setting the trial_end value to ... now". |
| The go-live call also sends `proration_behavior=always_invoice` and `off_session=true` | Under billing mode flexible, moving the billing date "doesn't automatically generate a new invoice" unless `proration_behavior` is `always_invoice`. Whether that holds for the end of a trial, Stripe's pages do not settle: a trial in its test area will. `off_session` "Defaults to false (on-session)", and the client is not at the screen when a site is published. |
| A go-live call that Stripe answered with an error or a refusal is tried again under a new key; one that got no answer at all, "too many requests" or "another request with this key is running" keeps its key | "Stripe saves the status code and body of the first request made with a given idempotency key after endpoint execution begins. Retries with the same key return the saved response, including `500` errors." So the same key would get the same failure back for a day. And: "If incoming parameters fail validation, or the request conflicts with another request that's executing concurrently, we don't save the idempotent result". A call with no answer may still be running at Stripe: the same key is what keeps it from running twice. The page does not name refusals (a key that lacks the permission, a request Stripe will not take); that they are kept too is read from the first sentence. Of a second call that comes while the first is still running, Stripe's list of errors says: 409, "The request conflicts with another request (perhaps due to using the same idempotent key)", and under `idempotency_key_in_use`: "This occurs if your integration is making duplicate requests simultaneously." |
| A card that fails when the fee starts is not a refused call, and the call is not tried again | "Update a subscription", `payment_behavior`: `allow_incomplete` "is the default behavior since 2019-03-14. Transition the subscription to `status=past_due` if payment fails. If you have payment retries configured, Stripe automatically retries the payment." Only `error_if_incomplete` would "return an HTTP `402` status code and don't update the subscription", and the module does not send it. So the fee has started and is overdue; the client is told on the account page, Stripe retries by its own settings, and no note is written. |
| Refunds and disputes are read again from Stripe, and only noted for a person | `charge.refunded`: "Occurs whenever a charge is refunded, including partial refunds." It carries the charge; the two dispute events carry the dispute. `amount_refunded` "can be less than the amount attribute on the charge if a partial refund was issued"; `refunded` is "Whether the charge has been fully refunded." Whether a dispute's note says "open" or "closed" follows the dispute's `status` as it is read (`won`, `lost` and `warning_closed` are closed), not the kind of the event that told of it. |
| A payment page is closed with the expire call, and a call that is refused is followed by a reading | "A Checkout Session can be expired when it is in one of these statuses: `open`". It "Returns an error if the Checkout Session has already expired or isn't in an expireable state." |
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
and `invoice.voided`; every `customer.subscription.*` (created, updated, deleted, paused,
resumed); and `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`.
Anything else is answered with success at once and set aside. That matters for
`invoice.created`: "If Stripe fails to receive a successful response to invoice.created,
we delay finalizing all invoices with automatic collection for up to 72 hours."

A timer every five minutes does what an event or a visit did not: it settles payment pages
that are still open (the one looked at longest ago first), sends a welcome mail that could
not be sent, starts the fee of a live site whose go-live call failed, reads each
subscription again once a day, closes the payment pages that could not be closed when
they should have been, reads again a refund or dispute that was told of before its
account existed, and says in the log, on every round, how many things wait for a person. With `ATTENTION_MAIL_TO` set, it also mails each new one, once, to that address.

## What keeps it right when things go wrong

| What happens | What stops the harm |
| --- | --- |
| The same event twice, or five times at once | a row per event id, claimed before any work; UNIQUE lines on the account's address, customer, payment page and subscription; the welcome mail claimed by one UPDATE |
| Events out of order | nothing is taken from the event but an id; the object is read from Stripe |
| A forged or stale signature | refused before anything is read or written; a signed event for the other mode (live or test) is refused too |
| A payment with no account | the event, the landing page and a timer every five minutes each settle a paid page by themselves; a failed reading answers 500, so Stripe sends the event again |
| An account with no payment | an account is made only from a page that Stripe reports complete **and** paid; a bank debit waits for the money |
| A client who pays twice | a client with an account, or whose address was typed on a sign-up that was paid, gets a sign-in link, not a payment page; a second click within 30 seconds opens no second page; an old payment page is closed at Stripe before a new one opens; when one page of a sign-up is paid, its other page is closed at once; when a payment makes an account, every other open page of that address, and of the address typed on its sign-up, is closed too (if that call was cut off: by the same payment settled again, a notice sent again or the page the client lands on, or else by the timer), and its back page and its "Back to the payment page" button say that a payment has arrived; no other client's page is closed; a second payment that still gets through makes no second account and is listed for a person, also when it was paid from another address than the one typed on its sign-up, or the first was, with the second subscription, **which a person must cancel at Stripe**: nothing here cancels or refunds |
| Two requests take over one half-made sign-up at the same moment | each must change the sign-up's turn number in one UPDATE that names the number it read: one wins, the others are answered "already in progress" and ask Stripe for nothing. A request that was slow and lost its turn meanwhile cannot record its page, and closes it. The 30 seconds count from when Stripe answered, not from when the request arrived |
| Two tabs change the plan at the same moment | both ask Stripe to close the old page, and Stripe lets one of them. The other reads the page before it does anything else. Closed: it goes on like a tab whose page ran out, the line that allows one open sign-up for an address lets one of the two open the new page, and the other is told "one moment". Paid meanwhile: it is sent to the thank-you page, and no second page opens. Still open, or Stripe cannot be read: no new page, and only then "payment cannot be opened just now" |
| A payment page that should be closed, and Stripe does not answer | it is written down (`pages_to_close`) and the timer closes it; if Stripe refuses because the page was paid meanwhile, it is settled like any paid page |
| Money that goes back: a refund or a dispute | the charge or dispute is read from Stripe and noted for a person, once for each new total. A dispute is noted as open or as closed by what Stripe says of it when it is read, so a notice that comes late says nothing false. A notice that comes before the account exists is kept (`money_back_waiting`: two ids of Stripe's, for three days) and noted by the timer once the account is made. Money back on a client's second payment, which has a customer of its own at Stripe and no account, is noted against the client's account, by the customer that the note about that payment names. A kept notice of a client of ours that Stripe has not let us read in three days becomes a note "look in Stripe"; only one for a customer who is ours by no record is let go, and the log counts it. **The account is not changed**: what a refund or a lost dispute does to an account is a rule the owner has not set |
| A bank debit that fails, or never arrives | the address is freed to sign up again, at once when Stripe says it failed and after 14 days when Stripe says nothing; a person is told, since Stripe made a subscription beside the failed payment |
| A paid page that cannot become an account | listed for a person; the client is shown "you do not need to pay again", not a new payment page |
| The prices change while a sign-up form is open | the form carries the sum it showed; if the sum is no longer right the client sees the new one before Stripe is asked for anything |
| Stripe fails when a site is published | the site is live; the timer starts the fee. No answer at all: the same key again, and Stripe is asked first whether the fee already runs. An error: a new key. A refusal (a key that lacks the permission, say): a new key, and a person is told. The note closes itself when the fee is found running, whichever reading finds it: the call itself, Stripe's notice, or the timer. If a person closes it and Stripe refuses once more, it is written again. A refusal because the fee started a moment before the call (the plan's days ran out between our question and our call) is found by reading Stripe once more, and leaves no note open. A card that fails is no refusal: see "What it was built to" |
| A client who cancelled while the site was built | going live starts no fee and a person is told |
| A sign-in link used twice, or by another address | one UPDATE redeems it; only its SHA-256 is kept; it is written only for an account, to the address that paid; opening it shows a button and uses nothing, since mail scanners open links |
| A client who closes the payment page | nothing exists yet; they can return to the same page; an abandoned page runs out after 24 hours. The page behind "Back, without paying" asks Stripe first: it says "Nothing was charged" only when Stripe reports the page open or closed unpaid, sends a client who did pay to the thank-you page, and claims nothing when Stripe cannot be asked. Its address names one sign-up, and a client can have had several, so a sign-up that was closed is answered by what stands for its address now: a payment on a newer sign-up is told as "a payment has arrived", a newer open page is the one that is asked about and led back to, and a bank payment that bounced or was given up after two weeks is told as "this payment has not arrived", not as "you left before paying". One given up after two weeks may still arrive, so no back page of that address offers a new payment, whichever sign-up the client comes back from, and not even a page already open: a client who paid again could pay twice. The sign-up form itself still opens a new page for the address, as before; if both payments arrive, the second is noted for a person. Only after the bank's own "no" is "Start again" offered |
| A real key on a trial set-up | three modes, `stand-in`, `sandbox`, `live`. A key of the wrong kind, an address for Stripe other than Stripe's own outside stand-in mode, an address of our own that is not https, or tools for one's own machine left on, shut every route to Stripe before any call is made: the pages, the timer and go-live alike. `live` is refused today. |
| The tools for one's own machine are switched on somewhere else | the page of mails, the page of notes and the "went live" button exist only in stand-in mode, with the stand-in mailer, the switch on **and** our own address (`PUBLIC_ORIGIN`) on this machine (`127.0.0.1`, `localhost`, `[::1]`). Anywhere else they are not there. They ask for no sign-in: the page of notes is for whoever runs the machine, there is no account for that person to sign in with, and a client's sign-in must never open it |
| Our own address is not set, or someone sends a request under another host name | `PUBLIC_ORIGIN` is needed in every mode, on one's own machine too. Links and return addresses are made from it alone. Without it sign-up and sign-in answer 503, the timer does nothing, and no sign-in link is written anywhere |
| One visitor sends forms without end | after 20 in 10 minutes from one network address, every form that can set something off (sign-up, asking for a sign-in link, the billing page) is answered "Too many tries" until the 10 minutes are over, and Stripe is asked for nothing. Using a sign-in link and signing out are neither counted nor held back: each is one look in our own database, and a client behind a busy office address must be able to use a link before it runs out. An IPv6 address is counted as the block one line is handed (its first half, a /64). Stripe's events are not counted. Only a fingerprint of the address is kept, for about 20 minutes |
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
- refunds and disputes: the stand-in sends the three events as Stripe's pages describe
  them. Which events Stripe really sends for a refund made in its dashboard, for a
  refund that fails later, and for a dispute through its stages, only a trial shows;
- whether Stripe keeps a refusal under its idempotency key, as its page on keys is read
  here, and how often a refused go-live should be tried again: today every five minutes,
  each time under a new key;
- **what Stripe answers when the card fails at go-live.** The stand-in plays what Stripe's
  page says: the call goes through and the subscription is past due. If Stripe refused
  the call instead (402), the module would take it for a refusal like any other: a note
  for a person, and a new try every five minutes;
- what Stripe answers to a second go-live call while the first, under the same key, is
  still running (the stand-in answers 409, as Stripe's list of errors has it), and what
  it answers when asked to end the trial of a subscription that is no longer in one (the
  stand-in refuses with 400; Stripe's page does not say). The module asks Stripe first
  and only then calls, and reads Stripe again after any refusal, so neither answer is
  relied on for more than a note;
- what Stripe answers when a page that was paid a moment ago is asked to close: its page
  says "an error", and the module then reads the page, whatever the error's number;
- whether Stripe takes an address whose domain is not in plain Latin letters in the form
  this module keeps it in (`xn--…`), and what its mails to such an address look like;
- tax and currencies other than US dollars: neither is built.

## What a trial in Stripe's test area needs

Nothing here has been tried against Stripe. A first trial is the owner's to open. It needs:

1. **A sandbox** in the Stripe account. Stripe: "For new integrations, use general
   sandboxes". Nothing in a sandbox touches live money or live customers.
2. **A restricted key of that sandbox** (it starts `rk_test_`), allowed to write Checkout
   Sessions, Billing Portal sessions and Subscriptions and to read Invoices, Charges and
   Disputes. Stripe's pages name the first four permissions `checkout_session_write`,
   `customer_portal_write`, `subscription_write` and `invoice_read`; for the last two its
   page on restricted keys shows "Disputes: Read" and does not spell out the name for
   charges. A key without them still works, but poorly: every refund or dispute on the
   Stripe account, of this product or of another, is then noted as "could not be read:
   look in Stripe".
3. **Somewhere to run the Worker** that Stripe can reach, or Stripe's command-line tool
   forwarding events to one's own machine (`stripe listen --forward-to`), which prints a
   signing secret of its own.
4. **A webhook endpoint in the sandbox** (Stripe calls it an event destination), pointed
   at `/stripe/webhook`, for snapshot events, API version `2026-11-18.endive`, for the
   events listed above, the three for refunds and disputes among them. Its signing secret
   is the second secret.
5. **The billing page switched on** in the sandbox's settings: Stripe keeps that
   configuration separately for a sandbox and for live.
6. **One setting to choose**, under the subscription settings: what happens when all
   retries of a payment have failed. It must be "Cancel the subscription" or "Mark the
   subscription as unpaid". If it is left at "Leave the subscription past-due", or set
   to "Pause the subscription", money rule 3 never starts.
7. `STRIPE_MODE=sandbox`, `PUBLIC_ORIGIN` (https, with no path), and the two secrets, set
   as secrets of the deployment and written in no file. `STRIPE_API_BASE` and
   `STRIPE_PAGES_ORIGIN` must not be set. The module refuses a live key in sandbox mode.
   `ATTENTION_MAIL_TO` may name the address of whoever looks after the money: it is of
   use only once a real mailer exists.

Sandbox mode still has no real mailer: the sign-in link is read from the `outbox` table.

## Left to the owner

- **Every price and every line of the sales page.** They are working figures and
  working wording.
- **Legal text.** None was written. The pages show `[Terms: …]`, `[Privacy notice: …]` and
  a marked gap above the pay button. Real money is refused until both pages are named in
  the settings file.
- **A mail service.** None is chosen; only a stand-in exists.
- **The deposit.** If it is switched on, something must collect the rest at approval.
- **What a second payment, a refund and a dispute do.** Today each is noted for a person
  and nothing else happens: no refund is made, no subscription cancelled, no account
  shut. Whether any of that should happen by itself is a rule about money.
- **Who looks at what waits for a person**, and how they hear of it: the log line and
  `needsAPerson()` exist, the mail needs a mailer, and no screen is built.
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
- The limit on forms counts by network address, as Cloudflare reports it. Many visitors
  behind one office address share one count, and someone with many addresses has many
  counts. Cloudflare's pages say the header "reflects the client's IP address" when a
  visitor reaches the Worker directly. If this Worker is ever called by another Worker,
  that no longer holds: from another zone every visitor arrives under one fixed address
  and shares one count, as they do where no address is reported at all. The limit must
  then be looked at again. The count starts anew every 10 minutes by the clock, so 40
  sends can fall around one such moment. An IPv6 address is counted as its first half,
  the block one line is usually handed; a sender who holds a larger block still has many
  counts. Using a sign-in link is not counted, so nothing here slows someone who guesses
  at links; a link's secret is 32 random bytes. It keeps one visitor from filling Stripe
  with payment pages; against a real flood, a rate limit in front of the Worker is still
  the right tool.
- **A request for a payment page that gets no answer leaves, perhaps, a page at Stripe
  that nobody knows.** The sign-up is marked failed and the client starts again under a
  new key. If Stripe did make the first page, its address reached nobody, so nobody can
  pay on it, and it runs out by itself within a day. It is not closed by us, since we
  never learned its id.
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
- The `attention` table lists what needs a person. It is counted in the log on every
  round of the timer, mailed once to `ATTENTION_MAIL_TO` if that is set, listed by
  `needsAPerson()` and, with the tools for one's own machine on, at `/dev/attention`. A
  note stays open until `dealtWith()` closes it; only "the fee could not be started"
  closes itself. That one also comes back: closed while Stripe still refuses, it is
  written again at the next try, five minutes later, and mailed again. It is mailed only
  once it is a minute old: it is written just before Stripe is read once more, and that
  reading closes it if the fee runs after all. There is no screen
  for the owner yet, and no real mailer.
- A notice of money that went back for a customer who has no account here is kept for
  three days (`money_back_waiting`): the id of the charge or dispute and the id of the
  customer, both Stripe's, and the kind of notice. That is also kept for other products
  on the same Stripe account, since the two cases cannot be told apart at that moment.
  After three days a row is let go only if no record of ours names its customer; one
  that does becomes a note for a person.
- The page behind "Back, without paying" tells whoever holds the address of an older
  sign-up that a payment for the same email address has arrived. The sign-up form already
  tells as much (the first limit above).
- An address whose domain is not in plain Latin letters is kept in the form mail servers
  use (`bücher.example` becomes `xn--bcher-kva.example`). The part before the @ is kept
  as typed, in small letters; letters outside plain Latin are let through there, and
  whether the mail service and Stripe take them is untried. An address whose domain ends
  in a number is refused, however the number is written (`a@1`, `a@127.0.0.1`): it names
  a network address, not a mail domain.
- A bank debit that is still on its way after 14 days is given up here, so that the
  address can sign up again. If the money then arrives, the account is still made, and a
  page that the client opened meanwhile is closed. A page that is already paid at Stripe,
  or completed with a bank payment of its own, cannot be closed: its money is a second
  payment, noted for a person. The client is known by the address that paid and by the
  one typed on the sign-up, so this holds also where the two differ. Whether Stripe's
  page lets a client change the typed address at all is untried here (it is expected not
  to); the stand-in can be made to.
- The local runtime that the tests use (`miniflare`) brings packages that `npm audit`
  flags. No version of it is free of them today. They are used by the tests only, and
  nothing of them is deployed.

## For the modules that come next

```js
import { wentLive, standingOf, needsAPerson, dealtWith } from './src/app.js';

await wentLive(env, siteId);          // the site is live: the recurring fee starts today, once.
                                      // If Stripe fails, the timer tries again.
await standingOf(env, accountId);     // { state, may_edit, site_up, content_kept, site_down_at, … }
await needsAPerson(env);              // what waits for a person: [{ id, kind, what, ref, detail, since }]
await dealtWith(env, noteId);         // a person has dealt with it: true the first time
await sitesToStart(env);              // paid sites no work has started on, of accounts not ended or ending, and with no open
                                      // note of money that went back (MONEY_BACK_NOTES): [{ site_id, account_id, email, company, tier }]
await siteStarted(env, siteId);       // work has started: the account page says "In progress"
```

The journey (`../journey/`) calls these: it opens a client's brief from `sitesToStart`,
calls `wentLive` the moment site control has put the approved site live, and asks
`standingOf` at each tick after, to pause the site's changes in site control while the
client may not edit.

## Files

| | |
| --- | --- |
| `settings.js` | the one settings file |
| `src/settings.js` | checks it; works out a quote; the policy of money rule 3 |
| `src/checkout.js` | the request for Stripe's payment page |
| `src/stripe.js` | the nine calls to Stripe, over plain `fetch` |
| `src/signature.js` | the check of Stripe's signature |
| `src/accounts.js` | what a payment does; reading a subscription; go-live; the timer |
| `src/signin.js`, `src/mail.js` | the sign-in link; the stand-in mailer |
| `src/pages.js`, `src/app.js`, `src/worker.js` | the pages, the routes, the Worker |
| `migrations/0001_init.sql`, `0002_notes_pages_forms.sql` | the tables. One file for each change, applied in the order of their names. A file is never edited once a database was made from it: a test holds the first to its fingerprint, and shows that a database made from it alone is brought up to date by the files after it |
| `stand-in/stripe.js` | the stand-in for Stripe |
| `bin/local.js`, `bin/walk.js` | run it by hand; walk it in a browser |
| `wrangler.example.jsonc` | a sketch of a deployment, never tried |
| `test/` | the tests. `races.test.js` and `door.js`: requests that cross each other, with a door that holds, fails or drops a call to Stripe. `probes.test.js` and `gaps.test.js`: the review's trials, and a test for each guard that had none. `second-look.test.js`: a test for each finding of the second review. `fourteen-lines.test.js`: a test for each of fourteen lines that the review of the mends could break with every test still passing. `guarded-lines.test.js`: the same for twenty-seven lines that the review of the follow-ups found unguarded, and a test for each of its three small mends |

The Worker has no dependency at run time. `miniflare` (Cloudflare's local runtime) and
`stripe` (for the signature comparison) are used by the tests only.
