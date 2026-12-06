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
import { attentionMail } from './mail.js';

const idOf = (value) => (typeof value === 'string' ? value : value && typeof value.id === 'string' ? value.id : null);

// The statuses in which access ends. Stripe: "When a subscription changes to canceled or
// unpaid, revoke access to your product". `incomplete_expired` is a terminal status, and
// `paused` is one of the four things a Stripe account can be set to do when every retry
// has failed; both are treated the same way here.
const ENDED = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused']);

// The statuses in which the recurring fee has started: paid, or billed and overdue.
const FEE_RUNS = new Set(['active', 'past_due']);

// How long a completed page may wait for its money before a person is told.
const NEVER_ARRIVED_SECONDS = 14 * 86400;

// What each kind of note says to the person who reads it. No kind is acted on by the
// module itself: none of them refunds, cancels or shuts an account. Those rules are the
// owner's to set.
export const NOTE_KINDS = Object.freeze({
  second_payment: 'A client who already has an account paid again. No second account was made. The second subscription will bill beside the first until someone cancels it and decides about the money.',
  bank_payment_failed: 'A bank debit for a sign-up bounced. No account was made. The subscription that Stripe made with the payment page may still exist: look, and cancel it if it does.',
  payment_never_arrived: 'A payment page was completed two weeks ago and the money never arrived. No account was made. The subscription that Stripe made with it may still exist.',
  nothing_was_due: 'A payment page was completed with nothing to pay. No account was made.',
  paid_but_unusable: 'A payment arrived without an address, a customer or a subscription on it. No account was made.',
  paid_without_signup: 'A payment arrived for which this service holds no sign-up. An account was made from what Stripe reports.',
  paid_less_than_quoted: 'A client paid less than the sign-up form showed. The account was made.',
  wrong_mode: 'A payment page from the other side of Stripe (test or real money) was read here. Nothing was done with it.',
  live_without_subscription: 'A site went live for a client whose subscription has ended.',
  fee_not_started: 'A site is live, and Stripe refused to start its recurring fee. The timer keeps trying; the reason Stripe gave will not pass by itself. Closed before that reason is gone, this note is written again at the next try.',
  money_refunded: 'Money of a client with an account was refunded, in part or in full. The account and its site are unchanged. If work on the site has not started, it waits until this note is closed.',
  payment_disputed: 'A client\'s bank disputes a payment. Stripe expects an answer by its own deadline. The account and its site are unchanged. If work on the site has not started, it waits until this note is closed.',
  dispute_closed: 'A dispute over a client\'s payment was closed. If it was lost, the money has gone back. The account and its site are unchanged. If work on the site has not started, it waits until this note is closed.',
  money_went_back_unread: 'Stripe told of a refund or a dispute, and this service could not read it from Stripe (the key may lack the permission). Look in Stripe.',
  brief_not_opened: 'A paying client\'s brief could not be opened, so work on their site has not started and they have had no mail about it. The journey tries again at each tick; the note says why it failed. Closed while it still fails, this note is written again at the next try.',
});

// Writes a note for a person, once for each thing it is about: the same notice again
// adds nothing, and does not bring back a note that a person has closed.
//
// `again` is for the one kind of note that is not about something that happened but
// about something that goes on: a refusal that Stripe gives anew at every try. If a
// person closed such a note and the refusal is given once more, the note is opened
// again, with what Stripe said this time, and is mailed again like a new one. While it
// is open, a further refusal changes nothing.
async function attention(ctx, kind, ref, detail, { again = false } = {}) {
  const onRepeat = again
    ? 'DO UPDATE SET detail = excluded.detail, created_at = excluded.created_at, told_at = NULL, closed_at = NULL WHERE attention.closed_at IS NOT NULL'
    : 'DO NOTHING';
  await ctx.db.prepare(`INSERT INTO attention (kind, ref, detail, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, ref) ${onRepeat}`)
    .bind(kind, ref, JSON.stringify(detail), ctx.now()).run();
  ctx.log({ needs_a_person: kind, ref });
}

// The journey could not open a paying client's brief (journey/src/conductor.js): a person
// is told, as of anything else here. While the note is open, a further failure adds nothing.
export function briefNotOpened(ctx, siteId, detail) {
  return attention(ctx, 'brief_not_opened', siteId, detail, { again: true });
}

// The notes that no person has closed yet, oldest first, each with its plain sentence.
export async function openNotes(ctx, limit = 100) {
  const rows = await ctx.db.prepare('SELECT id, kind, ref, detail, created_at, told_at FROM attention WHERE closed_at IS NULL ORDER BY created_at, id LIMIT ?').bind(limit).all();
  return rows.results.map((row) => ({ ...row, what: NOTE_KINDS[row.kind] || 'Something that fits no rule of this service.' }));
}

// A person has dealt with a note. Nothing else follows from closing it.
export async function closeNote(ctx, id) {
  const done = await ctx.db.prepare('UPDATE attention SET closed_at = ? WHERE id = ? AND closed_at IS NULL').bind(ctx.now(), id).run();
  return done.meta.changes === 1;
}

// A "fee could not be started" note is written before Stripe is read once more, and
// that reading closes it if the fee runs after all (see siteWentLive). A round of the
// timer that fell between the two would mail a note that is about to close. So such a
// note is mailed only once it is older than that reading can take: two calls to Stripe,
// each cut off after 15 seconds. Every other kind is mailed at the next round.
export const FEE_NOTE_HELD_SECONDS = 60;

// Mails the notes that nobody was told of yet to the address in ATTENTION_MAIL_TO, in
// one mail. Without that address, or without a mailer, the notes wait in the database
// and in the log line the timer writes each round.
async function tellAPerson(ctx) {
  const to = cleanEmail(ctx.env?.ATTENTION_MAIL_TO);
  if (!to || !ctx.mailer) return 0;
  const now = ctx.now();
  // The UPDATE is the claim: of two rounds at the same moment, one gets the rows.
  const claimed = await ctx.db.prepare("UPDATE attention SET told_at = ? WHERE told_at IS NULL AND closed_at IS NULL AND id IN (SELECT id FROM attention WHERE told_at IS NULL AND closed_at IS NULL ORDER BY id LIMIT 20) AND NOT (kind = 'fee_not_started' AND created_at > ?) RETURNING id, kind, ref, created_at")
    .bind(now, now - FEE_NOTE_HELD_SECONDS).all();
  const notes = claimed.results;
  if (notes.length === 0) return 0;
  try {
    await ctx.mailer.send(attentionMail(ctx.settings, to, notes.map((note) => ({ ...note, what: NOTE_KINDS[note.kind] || 'Something that fits no rule of this service.' }))));
    return notes.length;
  } catch (error) {
    await ctx.db.prepare(`UPDATE attention SET told_at = NULL WHERE told_at = ? AND id IN (${notes.map(() => '?').join(', ')})`).bind(now, ...notes.map((note) => note.id)).run();
    ctx.log({ mail: 'the notes for a person could not be mailed', error: error?.name || 'error' });
    return 0;
  }
}

// Closes a payment page that must not be paid: one made by a request that lost its turn,
// or the other page of a sign-up that has just been paid. If Stripe cannot be asked right
// now, the page is written down and the timer closes it. Without that row it would stay
// open at Stripe, for up to a day, known to nobody.
export async function closePage(ctx, sessionId, { signupId = null, why }) {
  try {
    await ctx.stripe.expireCheckoutSession(sessionId);
    return true;
  } catch (error) {
    ctx.log({ stripe: 'could not close a payment page; the timer will try again', why, status: error?.status ?? null });
    await ctx.db.prepare('INSERT INTO pages_to_close (stripe_session_id, signup_id, why, noted_at) VALUES (?, ?, ?, ?) ON CONFLICT (stripe_session_id) DO NOTHING')
      .bind(sessionId, signupId, cleanLine(why, 80), ctx.now()).run();
    return false;
  }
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

  const accountOfThisPayment = () => ctx.db.prepare('SELECT * FROM accounts WHERE stripe_session_id = ?').bind(session.id).first();
  // The same payment settled once more: a notice sent again, the other notice of a
  // bank payment, or the page the client lands on. The call that made the account may
  // have been cut off before it closed the other pages, so they are closed now too,
  // and not only by the timer minutes later. Nothing open, nothing is asked of Stripe.
  const settledBefore = async (made) => {
    const mine = signupId ? await ctx.db.prepare('SELECT * FROM signups WHERE id = ?').bind(signupId).first() : null;
    await closeAfterPayment(ctx, made.email, mine, session.id, { again: true });
    await sendWelcome(ctx, made);
    return { result: 'already', account: made };
  };
  const made = await accountOfThisPayment();
  if (made) return settledBefore(made);

  if (session.status === 'expired') {
    await markSignup(ctx, session.id, 'expired');
    return { result: 'expired' };
  }
  if (session.status !== 'complete') return { result: 'open', url: session.url || null };
  if (session.payment_status !== 'paid') {
    // Complete, but the money has not arrived: a bank debit that takes days. Stripe
    // sends checkout.session.async_payment_succeeded or _failed later.
    const subscriptionId = idOf(session.subscription);
    if (hint === 'checkout.session.async_payment_failed') {
      await markSignup(ctx, session.id, 'failed');
      // The subscription that Stripe made with the page may still exist. A person looks.
      await attention(ctx, 'bank_payment_failed', session.id, { subscription: subscriptionId });
    } else if (session.payment_status === 'no_payment_required') {
      // Not expected with what we ask for. Never an account without a payment: a person looks.
      await attention(ctx, 'nothing_was_due', session.id, { subscription: subscriptionId });
    } else if (Number.isInteger(session.created) && ctx.now() - session.created > NEVER_ARRIVED_SECONDS) {
      // The event that says "failed" may never have reached us. Without this line the
      // sign-up would wait for ever, and its address could never sign up again.
      await markSignup(ctx, session.id, 'failed');
      await attention(ctx, 'payment_never_arrived', session.id, { subscription: subscriptionId });
    }
    return { result: 'not_paid' };
  }

  const email = cleanEmail(session.customer_details?.email);
  const customer = idOf(session.customer);
  const subscription = idOf(session.subscription);
  if (!email || !customer || !subscription) {
    await attention(ctx, 'paid_but_unusable', session.id, { has_email: Boolean(email), has_customer: Boolean(customer), has_subscription: Boolean(subscription) });
    return { result: 'unusable' };
  }

  const signup = signupId ? await ctx.db.prepare('SELECT * FROM signups WHERE id = ?').bind(signupId).first() : null;

  // A client who already has an account has paid a second time. No second account, no
  // second site and no mail: a person decides what happens to the money. The note names
  // the second subscription, which would otherwise start to bill beside the first.
  // The client is known by the address that paid and by the one typed on this sign-up,
  // and an account by its own address and by the address typed on the sign-up it was
  // paid from: where the two differ, either may be the one that comes back.
  const sameClient = await findClient(ctx, [email, signup?.email], customer);
  if (sameClient) {
    // The account found may be this very payment's, made since the read above by a call
    // that settled the same payment at the same moment (Stripe's notices and the client's
    // landing page arrive together): that is no second payment.
    const madeMeanwhile = await accountOfThisPayment();
    if (madeMeanwhile) return settledBefore(madeMeanwhile);
    await attention(ctx, 'second_payment', session.id, { account: sameClient.id, amount_cents: session.amount_total ?? null, subscription, customer });
    await markSignup(ctx, session.id, 'paid');
    return { result: 'second_payment' };
  }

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
      ctx.db.prepare("UPDATE signups SET state = 'paid', account_id = ?, updated_at = ? WHERE stripe_session_id = ? OR id = ?").bind(account.id, account.created_at, session.id, signup?.id ?? ''),
    ]);
  } catch (error) {
    // Another delivery of the same payment got there first, or the same client paid on
    // two pages at once. Read what is there now and answer from that.
    const winner = await ctx.db.prepare('SELECT * FROM accounts WHERE stripe_session_id = ?').bind(session.id).first();
    if (winner) return { result: 'already', account: winner };
    const other = await findClient(ctx, [email, signup?.email], customer);
    if (other) {
      await attention(ctx, 'second_payment', session.id, { account: other.id, amount_cents: paid, subscription, customer });
      return { result: 'second_payment' };
    }
    throw error;
  }

  if (!signup) await attention(ctx, 'paid_without_signup', session.id, { account: account.id });
  await closeAfterPayment(ctx, email, signup, session.id);
  if (quote && paid < quote.due_today_cents) {
    await attention(ctx, 'paid_less_than_quoted', session.id, { account: account.id, paid_cents: paid, quoted_cents: quote.due_today_cents });
  }

  await readSubscription(ctx, subscription);
  const fresh = await ctx.db.prepare('SELECT * FROM accounts WHERE id = ?').bind(account.id).first();
  await sendWelcome(ctx, fresh);
  return { result: 'made', account: fresh };
}

// The account of a client known by any of these addresses, or by this Stripe customer:
// an account of the address, or one paid from a sign-up on which the address was typed.
// A second payment's sign-up is marked paid too, but holds no account, so it names none.
function findClient(ctx, emails, customer) {
  const addresses = [...new Set(emails.filter(Boolean))];
  const marks = addresses.map(() => '?').join(', ');
  return ctx.db.prepare(`SELECT id FROM accounts WHERE email IN (${marks}) OR stripe_customer_id = ?
      OR id IN (SELECT account_id FROM signups WHERE email IN (${marks}) AND state = 'paid' AND account_id IS NOT NULL)
      ORDER BY created_at LIMIT 1`).bind(...addresses, customer, ...addresses).first();
}

// What a payment that made an account closes, so that it cannot be paid a second time:
// - the page its sign-up holds, where that is another than the one paid: it was made by
//   a request that lost its turn and could not close it;
// - every other open page of the address that paid and of the one typed on the sign-up.
//   The case: a bank payment given up after two weeks arrives after all, while the
//   client has opened a new page. A page that Stripe will not close any more was paid
//   before we got here: it is settled like any other, and a person is told of it.
// Called where the account is made, and `again` whenever the same payment is settled
// once more. By then the sign-up is marked paid, so the page it holds is read from
// Stripe first and closed only while it is open; if Stripe cannot be read, closing it is
// tried, and written down for the timer if that fails too.
async function closeAfterPayment(ctx, email, signup, paidSessionId, { again = false } = {}) {
  const held = signup?.stripe_session_id && signup.stripe_session_id !== paidSessionId ? signup.stripe_session_id : null;
  if (held && signup.state === (again ? 'paid' : 'open')) {
    let open = true;
    if (again) {
      try { open = (await ctx.stripe.getCheckoutSession(held))?.status === 'open'; } catch { open = true; }
    }
    if (open) await closePage(ctx, held, { signupId: signup.id, why: 'another page of this sign-up was paid' });
  }
  await closeOtherPages(ctx, [email, signup?.email], paidSessionId);
}

// Has a payment for this address arrived: an account of that address, or a paid sign-up
// on which it was typed (the payment may have come from another address)?
export const addressPaid = (ctx, email) => ctx.db.prepare("SELECT 1 AS yes FROM accounts WHERE email = ? UNION ALL SELECT 1 FROM signups WHERE email = ? AND state = 'paid' LIMIT 1").bind(email, email).first();

// Closes every open page of these addresses but the one that was paid: the address that
// paid, and the one typed on the sign-up, where they differ. Both are written as paid
// (the account, and the sign-up) before this reads. A page whose request is still being
// opened is not here yet: that request asks after both itself, once its page is recorded
// (see startPayment), so one of the two always sees the other. That holds on one database
// that every read goes to, as here; read replicas would need another look.
// If the call is cut off before it gets here, the same payment settled again closes such
// a page (a notice sent again, or the page the client lands on); failing that, the timer
// does (reconcile).
async function closeOtherPages(ctx, emails, paidSessionId) {
  const addresses = [...new Set(emails.filter(Boolean))];
  const open = await ctx.db.prepare(`SELECT id, stripe_session_id FROM signups WHERE email IN (${addresses.map(() => '?').join(', ')})
      AND state = 'open' AND stripe_session_id IS NOT NULL AND stripe_session_id != ?`).bind(...addresses, paidSessionId).all();
  for (const row of open.results) {
    await closePage(ctx, row.stripe_session_id, { signupId: row.id, why: 'a payment for this address arrived on another page' });
  }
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

  // The fee runs. If a person was asked to look at "the fee could not be started" for
  // this client's site, the reason is gone, whichever way the fee started: by a later
  // try, by a call that Stripe ran and never answered, or by itself when the plan's days
  // for changes were over. This is the one place that closes such a note, and every
  // reading passes it: the notice Stripe sends, go-live itself, and the timer's daily look.
  if (FEE_RUNS.has(status)) {
    await ctx.db.prepare("UPDATE attention SET closed_at = ? WHERE kind = 'fee_not_started' AND closed_at IS NULL AND ref IN (SELECT id FROM sites WHERE account_id = ?)")
      .bind(askedAt, account.id).run();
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

// Money went back: a refund, or a dispute by the client's bank. The object is read from
// Stripe again, like every other. What follows is a note for a person and nothing else:
// whether an account stays open after its setup fee went back is the owner's rule, and
// none is set. Charges of other products on the same Stripe account have no account here
// and make no note.
const MONEY_BACK_EVENTS = new Set(['charge.refunded', 'charge.dispute.created', 'charge.dispute.closed']);

// Where a dispute stands, by what Stripe says of it now. The kind of the notice does not
// decide: notices come in any order, and "a dispute was opened" may arrive after the
// dispute is over. Only for a status that is on neither list does the notice's kind stand.
const DISPUTE_OVER = new Set(['won', 'lost', 'warning_closed']);
const DISPUTE_OPEN = new Set(['needs_response', 'under_review', 'warning_needs_response', 'warning_under_review']);

// How long a notice of money that went back is kept for a customer who has no account
// here: the three days over which Stripe itself would send a notice again.
const MONEY_BACK_WAITS_SECONDS = 3 * 86400;

// Every customer at Stripe that is a client of ours by a record we hold: an account's
// own, or the one that paid a second time, which got no account of its own and is named
// only by the note about that payment. A note's detail is read only if it is JSON at
// all: one row spoiled by hand must not stop the timer's every round.
const NOTED_CUSTOMER = "CASE WHEN json_valid(detail) THEN json_extract(detail, '$.customer') END";
const OUR_CUSTOMERS = `SELECT stripe_customer_id FROM accounts WHERE stripe_customer_id IS NOT NULL
  UNION SELECT ${NOTED_CUSTOMER} FROM attention WHERE kind = 'second_payment' AND ${NOTED_CUSTOMER} IS NOT NULL`;

// The account that a customer at Stripe belongs to, as OUR_CUSTOMERS reads it.
async function accountOfCustomer(ctx, customer) {
  const own = await ctx.db.prepare('SELECT id FROM accounts WHERE stripe_customer_id = ?').bind(customer).first();
  if (own) return { id: own.id, paidAgain: false };
  const again = await ctx.db.prepare(`SELECT CASE WHEN json_valid(detail) THEN json_extract(detail, '$.account') END AS id FROM attention WHERE kind = 'second_payment' AND ${NOTED_CUSTOMER} = ? ORDER BY id LIMIT 1`)
    .bind(customer).first();
  return typeof again?.id === 'string' ? { id: again.id, paidAgain: true } : null;
}

async function moneyWentBack(ctx, type, object) {
  const id = idOf(object);
  if (!id) return 'no id';
  let charge;
  let dispute = null;
  try {
    if (type === 'charge.refunded') charge = await ctx.stripe.getCharge(id);
    else {
      dispute = await ctx.stripe.getDispute(id);
      const chargeId = idOf(dispute.charge);
      charge = chargeId ? await ctx.stripe.getCharge(chargeId) : null;
    }
  } catch (error) {
    // A key without the permission to read charges or disputes would fail here for
    // ever, and Stripe would send the event for three days. The notice itself is
    // Stripe's, proven by its signature: a person is told, and looks in Stripe.
    if (![401, 403, 404].includes(error?.status)) throw error;
    await attention(ctx, 'money_went_back_unread', id, { event: type, status: error.status });
    return 'money back: could not be read';
  }
  if (!charge) return 'money back: no charge on it';
  if ((charge.livemode === true) !== ctx.live) return 'money back: the other mode';
  const customer = idOf(charge.customer);
  if (!customer) return 'money back: no customer on it';
  const account = await accountOfCustomer(ctx, customer);
  if (!account) {
    // Another product's customer, or ours a moment before the account (or the note of a
    // second payment) is made: the notice of a payment can come after the notice of its
    // refund. Which of the two it is cannot be known yet, so the two numbers are kept for
    // three days, and the timer reads Stripe again once this customer is ours by a record.
    await ctx.db.prepare('INSERT INTO money_back_waiting (object_id, type, customer, noted_at) VALUES (?, ?, ?, ?) ON CONFLICT (object_id, type) DO NOTHING')
      .bind(id, type, customer, ctx.now()).run();
    return 'money back: no account of ours, kept in case one is made';
  }

  if (!dispute) {
    const refunded = Number.isInteger(charge.amount_refunded) ? charge.amount_refunded : 0;
    if (refunded <= 0) return 'money back: nothing refunded';
    // One note for each new total, so that a second part-refund is not lost in the first.
    await attention(ctx, 'money_refunded', `${charge.id}:${refunded}`, { account: account.id, charge: charge.id, refunded_cents: refunded, of_cents: Number.isInteger(charge.amount) ? charge.amount : null, in_full: charge.refunded === true, ...(account.paidAgain ? { second_payment: true } : {}) });
    return 'money back: refund noted';
  }
  const detail = { account: account.id, charge: charge.id, amount_cents: Number.isInteger(dispute.amount) ? dispute.amount : null, status: cleanLine(String(dispute.status || ''), 40), reason: cleanLine(String(dispute.reason || ''), 60), ...(account.paidAgain ? { second_payment: true } : {}) };
  const over = DISPUTE_OVER.has(detail.status) || (!DISPUTE_OPEN.has(detail.status) && type === 'charge.dispute.closed');
  await attention(ctx, over ? 'dispute_closed' : 'payment_disputed', dispute.id, detail);
  return 'money back: dispute noted';
}

// The invoice events that change what we show. Not `invoice.created`: Stripe holds an
// invoice back, for up to 72 hours, until that event is answered with success, so it must
// never wait on a reading of ours. It is taken and set aside like any other kind.
const INVOICE_EVENTS = new Set(['invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.marked_uncollectible', 'invoice.voided']);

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

  if (INVOICE_EVENTS.has(type)) {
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

  if (MONEY_BACK_EVENTS.has(type)) return moneyWentBack(ctx, type, object);

  return 'not a kind we act on';
}

// What Stripe is asked when a site goes live.
//   proration_behavior  under billing mode "flexible", Stripe says that moving the billing
//                       date "doesn't automatically generate a new invoice" unless this is
//                       set. Whether it is needed when a trial ends, Stripe's pages do not
//                       settle; a trial in its test area will.
//   off_session         the client is not at the screen when a site is published.
export const GO_LIVE = Object.freeze({ trial_end: 'now', proration_behavior: 'always_invoice', off_session: true });

// The site went live: the recurring fee starts today. Called by whoever publishes the
// site, and again by the timer for as long as a live site's fee has not started; nothing
// else in this module calls it but a tool for the local walk-through.
// Stripe: "To end a trial early, make an update subscription API call, setting the
// trial_end value to ... now".
export async function siteWentLive(ctx, siteId) {
  const site = await ctx.db.prepare('SELECT * FROM sites WHERE id = ?').bind(siteId).first();
  if (!site) return { result: 'no_site' };
  const account = await ctx.db.prepare('SELECT * FROM accounts WHERE id = ?').bind(site.account_id).first();
  if (!account) return { result: 'no_account' };

  // That the site is live is a fact, whatever Stripe answers next.
  await ctx.db.prepare("UPDATE sites SET state = 'live', went_live_at = COALESCE(went_live_at, ?) WHERE id = ?").bind(ctx.now(), site.id).run();
  if (!account.stripe_subscription_id) return { result: 'no_subscription' };

  // Ask Stripe, not our copy, whether the fee is still waiting. Ending a trial is only
  // ever asked of a subscription that Stripe says is in one.
  const sub = await ctx.stripe.getSubscription(account.stripe_subscription_id);
  if (sub.status !== 'trialing') {
    await readSubscription(ctx, account.stripe_subscription_id);
    if (ENDED.has(sub.status)) {
      // A client who cancelled while the site was being built now has a live site.
      await attention(ctx, 'live_without_subscription', site.id, { account: account.id, status: sub.status });
      return { result: 'subscription_ended', status: sub.status };
    }
    return { result: FEE_RUNS.has(sub.status) ? 'fee_already_running' : 'not_in_a_trial', status: sub.status };
  }
  try {
    // The key makes a repeat of this call, after a timeout say, start the fee once.
    await ctx.stripe.updateSubscription(account.stripe_subscription_id, GO_LIVE, `site-live:${site.id}:${site.fee_attempt}`);
  } catch (error) {
    // Stripe: "Retries with the same key return the saved response, including 500
    // errors". So after an answer that says "failed", the next try takes a new key.
    // After no answer at all the key stays: Stripe may still be at work on the first.
    // It stays too after 409 (Stripe is still at work on a call with this key) and 429
    // (too many calls, this one was not run).
    const status = error?.status ?? 0;
    const refused = status >= 400 && status < 500 && status !== 409 && status !== 429;
    if (status >= 500 || refused) await ctx.db.prepare('UPDATE sites SET fee_attempt = fee_attempt + 1 WHERE id = ? AND fee_attempt = ?').bind(site.id, site.fee_attempt).run();
    if (refused) {
      // A refusal is not an outage: it will be given again tomorrow. A person has to
      // look, and is asked again if they closed the note and Stripe still refuses.
      await attention(ctx, 'fee_not_started', site.id, { account: account.id, status, code: error?.code ?? null }, { again: true });
      // But a refusal can also be Stripe's answer to a call that came too late: the fee
      // started a moment ago, by another call or because the days for changes ran out
      // between our question and this call. So Stripe is asked once more, after the note
      // is written and not before: if the fee runs, the reading closes the note, and no
      // moment is left in which it could stay open for a fee that did start.
      let reading = null;
      try { reading = await readSubscription(ctx, account.stripe_subscription_id); } catch { /* Stripe cannot be asked: the note stands */ }
      if (reading && FEE_RUNS.has(reading.status)) return { result: 'fee_already_running', status: reading.status };
    }
    throw error;
  }
  // The reading closes the note of an earlier refusal, if there is one: see readSubscription.
  await readSubscription(ctx, account.stripe_subscription_id);
  return { result: 'fee_started' };
}

// The timer's work. It mends what an event or a mail that never came would leave broken:
// a paid page with no account, an account with no welcome mail, a live site whose fee has
// not started, and a subscription we have not heard about for a day.
export async function reconcile(ctx, { pageAfterSeconds = 300, subscriptionAfterSeconds = 86400, limit = 25 } = {}) {
  const now = ctx.now();
  const counts = { pages: 0, mails: 0, fees: 0, subscriptions: 0, closed: 0, money_back: 0, waiting_for_a_person: 0, told: 0, failed: 0 };
  const failed = (what, error) => { counts.failed += 1; ctx.log({ reconcile: what, failed: error?.name || 'error', status: error?.status ?? null }); };

  // The page looked at longest ago comes first, so one that stays open (a bank debit on
  // its way, say) cannot keep the others from their turn.
  const pages = await ctx.db.prepare("SELECT id, email, stripe_session_id FROM signups WHERE state = 'open' AND stripe_session_id IS NOT NULL AND attempt_at < ? ORDER BY checked_at, attempt_at LIMIT ?")
    .bind(now - pageAfterSeconds, limit).all();
  for (const row of pages.results) {
    await ctx.db.prepare('UPDATE signups SET checked_at = ? WHERE id = ?').bind(now, row.id).run();
    try {
      const settled = await settleSession(ctx, row.stripe_session_id);
      counts.pages += 1;
      // Still open beside a payment for its address: the payment that made the account
      // closes such a page, but its call may have been cut off before it could.
      if (settled.result === 'open' && await addressPaid(ctx, row.email)) {
        if (await closePage(ctx, row.stripe_session_id, { signupId: row.id, why: 'a payment for this address arrived on another page' })) counts.closed += 1;
      }
    } catch (error) { failed('page', error); }
  }

  // Pages that should have been closed when Stripe could not be asked. Stripe is asked
  // again; when it says the page cannot be closed, the page is read: paid, run out or
  // gone, it needs no closing any more, and a paid one is settled like any other.
  const strays = await ctx.db.prepare('SELECT stripe_session_id FROM pages_to_close ORDER BY noted_at LIMIT ?').bind(limit).all();
  for (const row of strays.results) {
    const forget = () => ctx.db.prepare('DELETE FROM pages_to_close WHERE stripe_session_id = ?').bind(row.stripe_session_id).run();
    try {
      await ctx.stripe.expireCheckoutSession(row.stripe_session_id);
      await forget();
      counts.closed += 1;
    } catch (error) {
      let open = true;
      if (error?.status >= 400 && error?.status < 500 && error?.status !== 429) {
        try { open = (await settleSession(ctx, row.stripe_session_id)).result === 'open'; } catch (inner) { open = inner?.status !== 404; }
      }
      if (open) {
        await ctx.db.prepare('UPDATE pages_to_close SET tries = tries + 1 WHERE stripe_session_id = ?').bind(row.stripe_session_id).run();
        failed('close', error);
      } else await forget();
    }
  }

  // A welcome mail that could not be sent when the payment was settled.
  const unsent = await ctx.db.prepare('SELECT * FROM accounts WHERE welcome_mail_at IS NULL AND created_at < ? ORDER BY created_at LIMIT ?').bind(now - 60, limit).all();
  for (const account of unsent.results) {
    try { if (await sendWelcome(ctx, account)) counts.mails += 1; } catch (error) { failed('mail', error); }
  }

  // A live site whose fee has not started: Stripe failed when the site was published.
  const waiting = await ctx.db.prepare(`SELECT sites.id FROM sites JOIN accounts ON accounts.id = sites.account_id
      WHERE sites.state = 'live' AND accounts.subscription_status = 'trialing' ORDER BY sites.went_live_at LIMIT ?`).bind(limit).all();
  for (const row of waiting.results) {
    try { if ((await siteWentLive(ctx, row.id)).result === 'fee_started') counts.fees += 1; } catch (error) { failed('fee', error); }
  }

  const subs = await ctx.db.prepare(`SELECT stripe_subscription_id FROM accounts
      WHERE stripe_subscription_id IS NOT NULL AND subscription_read_at < ? AND (subscription_status IS NULL OR subscription_status != 'canceled')
      ORDER BY subscription_read_at LIMIT ?`).bind(now - subscriptionAfterSeconds, limit).all();
  for (const row of subs.results) {
    try { await readSubscription(ctx, row.stripe_subscription_id); counts.subscriptions += 1; } catch (error) { failed('subscription', error); }
  }

  // Money that went back before its account was made: the notice was kept, the account
  // exists now, and the charge or dispute is read from Stripe again and noted like any
  // other. Whatever that reading finds, the kept row has done its work.
  const late = await ctx.db.prepare(`SELECT object_id, type FROM money_back_waiting WHERE customer IN (${OUR_CUSTOMERS})
      ORDER BY noted_at LIMIT ?`).bind(limit).all();
  for (const row of late.results) {
    try {
      await moneyWentBack(ctx, row.type, { id: row.object_id });
      await ctx.db.prepare('DELETE FROM money_back_waiting WHERE object_id = ? AND type = ?').bind(row.object_id, row.type).run();
      counts.money_back += 1;
    } catch (error) { failed('money back', error); }
  }

  // A kept notice of a client of ours that Stripe has not let us read in three days (an
  // outage, say, that the round above met each time): it is not let go unsaid. A person
  // is told, and looks in Stripe; then the row has done its work.
  const unread = await ctx.db.prepare(`SELECT object_id, type FROM money_back_waiting WHERE noted_at < ? AND customer IN (${OUR_CUSTOMERS})
      ORDER BY noted_at LIMIT ?`).bind(now - MONEY_BACK_WAITS_SECONDS, limit).all();
  for (const row of unread.results) {
    try {
      await attention(ctx, 'money_went_back_unread', row.object_id, { event: row.type, status: null, kept_days: MONEY_BACK_WAITS_SECONDS / 86400 });
      await ctx.db.prepare('DELETE FROM money_back_waiting WHERE object_id = ? AND type = ?').bind(row.object_id, row.type).run();
    } catch (error) { failed('money back', error); }
  }

  // Tidy what has no use left. A used or expired link is worthless; an event's id is
  // kept 90 days, far longer than the three days over which Stripe retries a delivery.
  // A notice of money that went back is dropped after those three days only for a
  // customer who is no client of ours by any record we hold: another product's, as far
  // as this service can know. The log says how many.
  const tidied = await ctx.db.batch([
    ctx.db.prepare(`DELETE FROM money_back_waiting WHERE noted_at < ? AND customer NOT IN (${OUR_CUSTOMERS})`).bind(now - MONEY_BACK_WAITS_SECONDS),
    ctx.db.prepare('DELETE FROM signin_links WHERE expires_at < ?').bind(now - 86400),
    ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    ctx.db.prepare("DELETE FROM stripe_events WHERE state = 'done' AND finished_at < ?").bind(now - 90 * 86400),
    ctx.db.prepare('DELETE FROM form_sends WHERE period < ?').bind(Math.floor(now / ctx.settings.forms.within_seconds) - 1),
  ]);
  const dropped = tidied?.[0]?.meta?.changes ?? 0;
  if (dropped > 0) ctx.log({ reconcile: 'kept notices of money back let go after three days: no client of ours by any record', count: dropped });

  // What waits for a person. Said in the log on every round for as long as it waits, so
  // that it cannot be missed by whoever reads the log, and mailed once where an address
  // for it is set.
  const notes = await ctx.db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM attention WHERE closed_at IS NULL').first();
  counts.waiting_for_a_person = notes.n;
  if (notes.n > 0) ctx.log({ needs_a_person: 'open notes', count: notes.n, oldest_at: notes.oldest });
  try { counts.told = await tellAPerson(ctx); } catch (error) { failed('notes', error); }
  return counts;
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}
