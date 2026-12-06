// The routes of sign-up and payment, and the rules for when it may run at all.
import { settings as fileSettings, quoteFor, standing } from './settings.js';
import { stripeClient, StripeError, STRIPE_API_BASE } from './stripe.js';
import { checkSignature } from './signature.js';
import { checkoutParams } from './checkout.js';
import { addressPaid, briefNotOpened, closeNote, closePage, handleEvent, openNotes, reconcile, settleSession, siteWentLive } from './accounts.js';
import { mailerFor } from './mail.js';
import { canWriteLinks, linkIsOpen, redeemLink, requestLink, sessionCookie, signedInAccount, signOut } from './signin.js';
import * as pages from './pages.js';
import { cleanEmail, cleanLine, fromOurOwnPage, newId, nowSeconds, page, plain, readForm, readText, redirect, sha256Hex, visitorOf } from './util.js';

const STRIPE_PAGE_ORIGINS = ['https://checkout.stripe.com', 'https://billing.stripe.com'];
const LIVE_KEY = /^(sk|rk)_live_/;
const TEST_KEY = /^(sk|rk)_test_/;
// Anything that looks like a key of Stripe's, wherever it stands in the text.
const KEY_SHAPE = /(sk|rk|pk)_(live|test)_/i;

// Our own public address: the setting PUBLIC_ORIGIN, and nothing else. It is never read
// from a request, whose Host header anyone can write: the address goes into the sign-in
// links we mail, and a link built on a stranger's host would hand them a client's secret.
// Returns '' unless the setting is a plain http or https address with no path.
export function publicOrigin(env) {
  const raw = typeof env?.PUBLIC_ORIGIN === 'string' ? env.PUBLIC_ORIGIN.trim().replace(/\/+$/, '') : '';
  if (!/^https?:\/\/[^/?#@\s\\]+$/i.test(raw)) return '';
  try {
    const { origin } = new URL(raw);
    return /^https?:\/\/[^/]+$/.test(origin) ? origin : '';
  } catch { return ''; }
}

// What stands in the way of taking a payment, as a list of plain reasons. Empty means
// ready. The point of each line is a quiet fault that it stops: a live key on a trial
// set-up, real money taken with no terms, a welcome mail that goes nowhere.
export function setupProblems(env, settings = fileSettings) {
  const problems = [];
  const mode = env.STRIPE_MODE;
  if (!env.DB) problems.push('no database is bound as DB');
  if (!['stand-in', 'sandbox', 'live'].includes(mode)) {
    problems.push('STRIPE_MODE must be stand-in, sandbox or live');
    return problems;
  }
  const key = typeof env.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY : '';
  if (!key) problems.push('STRIPE_SECRET_KEY is not set');
  if (key !== key.trim() || /\s/.test(key)) problems.push('STRIPE_SECRET_KEY has a space or a line break in it');
  if (!env.STRIPE_WEBHOOK_SECRET) problems.push('STRIPE_WEBHOOK_SECRET is not set');
  // The address is read as a browser would read it, so that no way of writing Stripe's
  // own address (a port, capital letters, a path) passes for another host.
  let host = null;
  try { host = new URL(env.STRIPE_API_BASE || STRIPE_API_BASE).hostname.toLowerCase(); } catch { problems.push('STRIPE_API_BASE is not an address'); }
  const stripesOwn = host === 'stripe.com' || Boolean(host?.endsWith('.stripe.com'));
  // In every mode, on one's own machine too: without our own address no sign-in link
  // can be written, and a payment that ends in no link is not taken.
  const own = publicOrigin(env);
  if (!env.PUBLIC_ORIGIN) problems.push('PUBLIC_ORIGIN, the address of this service, is not set');
  else if (!own) problems.push('PUBLIC_ORIGIN must be an address with no path, like https://signup.example');
  else if (mode !== 'stand-in' && !own.startsWith('https://')) problems.push('PUBLIC_ORIGIN must be an https address with no path');

  if (mode === 'stand-in') {
    if (!env.STRIPE_API_BASE || stripesOwn) problems.push('stand-in mode needs STRIPE_API_BASE, the address of the stand-in');
    if (KEY_SHAPE.test(key)) problems.push('stand-in mode must not be given a real Stripe key');
    if (!env.STRIPE_PAGES_ORIGIN) problems.push('stand-in mode needs STRIPE_PAGES_ORIGIN, where the stand-in serves its pages');
  } else {
    if (env.STRIPE_API_BASE) problems.push(`${mode} mode must talk to Stripe itself: unset STRIPE_API_BASE`);
    if (env.STRIPE_PAGES_ORIGIN) problems.push(`${mode} mode sends clients to Stripe's own pages: unset STRIPE_PAGES_ORIGIN`);
    if (env.DEV_TOOLS === 'on') problems.push('DEV_TOOLS must be off outside stand-in mode');
    if (mode === 'sandbox' && !TEST_KEY.test(key)) problems.push('sandbox mode needs a sandbox key (sk_test_ or rk_test_)');
    if (mode === 'live') {
      if (!LIVE_KEY.test(key)) problems.push('live mode needs a live key');
      if (!settings.legal.terms_url || !settings.legal.privacy_url) problems.push('live mode needs the owner\'s terms and privacy pages in the settings file');
      if (env.MAILER === 'stand-in' || !mailerFor(env, env.DB, nowSeconds)) problems.push('live mode needs a real mailer, and none is built');
    }
  }
  return problems;
}

function makeContext(env, request, options = {}) {
  const settings = options.settings || fileSettings;
  const mode = env.STRIPE_MODE;
  // '' when the setting is missing: then no link, no payment page and no billing page
  // is made. The request's own address is never used in its place.
  const origin = publicOrigin(env);
  const ctx = {
    env,
    settings,
    db: env.DB,
    mode,
    live: mode === 'live',
    origin,
    // Whether the cookie is a Secure one. With no address of our own, the request says
    // how it came; that decides the cookie's name and nothing else.
    secure: origin ? origin.startsWith('https://') : Boolean(request && new URL(request.url).protocol === 'https:'),
    now: options.now || nowSeconds,
    log: options.log || ((line) => console.log(JSON.stringify({ signup: line }))),
    pageOrigins: mode === 'stand-in' ? [String(env.STRIPE_PAGES_ORIGIN || '').replace(/\/+$/, '')] : STRIPE_PAGE_ORIGINS,
  };
  ctx.mailer = mailerFor(env, env.DB, ctx.now);
  // Made on first use, so that a page which needs no Stripe works without a key.
  let client = null;
  Object.defineProperty(ctx, 'stripe', {
    get() {
      // The last door before Stripe. Whatever route led here, no call is made with a
      // set-up that the rules above refuse: a live key on a trial, say.
      if (!client && setupProblems(env, settings).length > 0) throw new StripeError('this set-up may not call Stripe', { status: 0 });
      client ||= stripeClient({ base: env.STRIPE_API_BASE || STRIPE_API_BASE, key: env.STRIPE_SECRET_KEY, fetch: options.fetch });
      return client;
    },
  });
  return ctx;
}

// Only ever send a browser on to a page of Stripe's.
function stripePage(ctx, url) {
  try {
    return ctx.pageOrigins.includes(new URL(url).origin) ? url : null;
  } catch { return null; }
}

function show(ctx, body, init = {}) {
  // A form may post to ourselves, and its answer may send the browser on to Stripe.
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self' ${ctx.pageOrigins.join(' ')}; base-uri 'none'; frame-ancestors 'none'`;
  if (body && typeof body === 'object' && 'body' in body && 'status' in body) return page(body.body, { status: body.status, ...init, headers: { 'content-security-policy': csp, ...(init.headers || {}) } });
  return page(body, { ...init, headers: { 'content-security-policy': csp, ...(init.headers || {}) } });
}

const notOpen = (ctx) => show(ctx, pages.messagePage(ctx, { title: 'Sign-up is not open yet', status: 503, lines: ['We cannot take a payment at the moment. Nothing was charged.'] }));
const stripeDown = (ctx) => show(ctx, pages.messagePage(ctx, { title: 'We could not reach the payment page', status: 503, lines: ['Nothing was charged. Please try again in a few minutes.'], action: { href: '/sign-up', label: 'Try again' } }));
const notFound = (ctx) => show(ctx, pages.messagePage(ctx, { title: 'Page not found', status: 404, lines: ['There is nothing at this address.'], action: { href: '/', label: 'See the plans' } }));

function choiceFrom(source, settings) {
  const tier = Object.hasOwn(settings.tiers, source.tier) ? source.tier : settings.usual_tier;
  const billing = source.billing === 'yearly' && settings.yearly.offered ? 'yearly' : 'monthly';
  const range = settings.tiers[tier].yomli_experts;
  let experts = /^\d{1,2}$/.test(String(source.yomli_experts ?? '')) ? Number(source.yomli_experts) : range.starts_at;
  if (experts < range.fewest || experts > range.most) experts = range.starts_at;
  return { tier, billing, yomli_experts: experts };
}

// ---- sign-up --------------------------------------------------------------------------

// How long a sign-up may stand without its payment page before another request takes it over.
const TAKE_OVER_SECONDS = 30;

async function startPayment(ctx, request) {
  const form = await readForm(request);
  if (!form) return plain('Bad request', 400);
  const choice = choiceFrom(form, ctx.settings);
  const quoted = quoteFor(choice, ctx.settings);
  if (!quoted.ok) return plain('Bad request', 400);
  const { quote } = quoted;
  const email = cleanEmail(form.email);
  const company = cleanLine(form.company || '', 120);
  // The form carries the sum it showed. If the settings file changed while the page was
  // open, or the plan it names is gone, nothing is asked of Stripe: the client sees the
  // new sum first. What is charged is what was shown.
  if (form.shown !== pages.shownSum(quote) || form.tier !== quote.tier) {
    return show(ctx, pages.signUpPage(ctx, { choice, quote, problem: 'Our prices or plans changed while this page was open. Please check the sum below, then go on.', values: { company, email: email || '' } }), { status: 409 });
  }
  if (!email) return show(ctx, pages.signUpPage(ctx, { choice, quote, problem: 'Please give an email address we can write to.', values: { company } }), { status: 422 });

  if (setupProblems(ctx.env, ctx.settings).length > 0) return notOpen(ctx);

  // A client who has an account does not get a second payment page: that is how a
  // client gets charged twice. They get a sign-in link instead. So does an address typed
  // on a sign-up that was paid from another address: the back page tells it the same.
  const paid = () => addressPaid(ctx, email);
  const checkYourMail = async () => {
    await requestLink(ctx, email);
    return show(ctx, pages.messagePage(ctx, {
      title: 'Check your mail',
      lines: ['We did not open a new payment for this address. If it already has an account, a sign-in link is on its way to it.'],
    }));
  };
  if (await paid()) return checkYourMail();

  // One open sign-up for one address: the database refuses a second (see the index).
  let signup = await ctx.db.prepare("SELECT * FROM signups WHERE email = ? AND state IN ('new', 'open')").bind(email).first();
  if (signup && signup.state === 'open' && signup.stripe_session_id) {
    let settled;
    try { settled = await settleSession(ctx, signup.stripe_session_id); } catch (error) { ctx.log({ stripe: 'could not read a payment page', status: error?.status ?? null }); return stripeDown(ctx); }
    // Only a page that is still open, or one that ran out, lets a new payment begin.
    // Every other state means money is there or on its way: no second page.
    if (settled.result !== 'open' && settled.result !== 'expired') {
      return redirect(`/sign-up/done?session=${encodeURIComponent(signup.stripe_session_id)}`);
    }
    // A payment for this address may have arrived on another page while this one was
    // read, and its closing of this page be still to come: no way back to it, nor a new one.
    if (await paid()) return checkYourMail();
    const sameChoice = signup.tier === quote.tier && signup.billing === quote.billing && signup.yomli_experts === quote.yomli_experts && signup.quote === JSON.stringify(quote);
    const url = settled.result === 'open' ? stripePage(ctx, settled.url || signup.stripe_session_url) : null;
    if (url && sameChoice && signup.session_expires_at > ctx.now() + 60) {
      // The company is whatever was typed last, by whoever goes on to pay.
      await ctx.db.prepare("UPDATE signups SET company = ?, updated_at = ? WHERE id = ? AND state = 'open'").bind(company, ctx.now(), signup.id).run();
      return redirect(url);
    }
    if (settled.result === 'open') {
      // Another choice, or a page about to close: close the old page before a new one
      // opens, so that two pages can never both be paid.
      try { await ctx.stripe.expireCheckoutSession(signup.stripe_session_id); } catch (error) {
        ctx.log({ stripe: 'could not close the old payment page', status: error?.status ?? null });
        // Stripe closes only a page that is open, and answers a second closing, or the
        // closing of a page that was paid a moment ago, with a refusal. A refusal is
        // therefore no outage: the page is read once more, and its state decides.
        const refused = error?.status >= 400 && error?.status < 500 && error?.status !== 429;
        let after = null;
        if (refused) { try { after = await settleSession(ctx, signup.stripe_session_id); } catch { /* Stripe cannot be read either */ } }
        // Still open, or not to be known: no new page, since two could then both be paid.
        if (!after || after.result === 'open') return stripeDown(ctx);
        // Paid, or a bank payment on its way, since we looked: the page that says so.
        // "Nothing was charged" would be false here.
        if (after.result !== 'expired') return redirect(`/sign-up/done?session=${encodeURIComponent(signup.stripe_session_id)}`);
        // Closed: another tab of the same client changed the plan at the same moment
        // and closed the page first. This request goes on like one that found the page
        // run out. The lines below let one of the two open the new page, and tell the
        // other "one moment".
      }
    }
    await ctx.db.prepare("UPDATE signups SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'open'").bind(ctx.now(), signup.id).run();
    signup = null;
  }

  // The time is read here, after every call to Stripe above, and not when the request
  // came in: reading or closing an old page can take many seconds, and a sign-up written
  // with a time that old could be taken over by a second tab at once.
  const now = ctx.now();

  const oneMoment = () => show(ctx, pages.messagePage(ctx, { title: 'One moment', status: 409, lines: ['Your payment page is already being opened. Nothing was charged.'], action: { href: `/sign-up?tier=${quote.tier}&billing=${quote.billing}&yomli_experts=${quote.yomli_experts}`, label: 'Try again' } }));

  if (signup && signup.state === 'new') {
    // A sign-up whose payment page was asked for and not yet recorded. Young: another
    // request, a double click or a second tab, is opening the page right now, and this one
    // opens none. Old: that request died. Take the sign-up over with the present choice;
    // a new attempt number keeps Stripe from replaying the old answer. The `attempt = ?`
    // lets one of two takers through.
    if (signup.attempt_at > now - TAKE_OVER_SECONDS) return oneMoment();
    const taken = await ctx.db.prepare("UPDATE signups SET company = ?, tier = ?, billing = ?, yomli_experts = ?, quote = ?, attempt = attempt + 1, attempt_at = ?, updated_at = ? WHERE id = ? AND state = 'new' AND attempt = ?")
      .bind(company, quote.tier, quote.billing, quote.yomli_experts, JSON.stringify(quote), now, now, signup.id, signup.attempt).run();
    if (taken.meta.changes !== 1) return oneMoment();
    signup = await ctx.db.prepare('SELECT * FROM signups WHERE id = ?').bind(signup.id).first();
  } else {
    signup = { id: newId('su'), email, company, tier: quote.tier, billing: quote.billing, yomli_experts: quote.yomli_experts, attempt: 1, attempt_at: now };
    try {
      await ctx.db.prepare("INSERT INTO signups (id, email, company, tier, billing, yomli_experts, quote, attempt, attempt_at, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'new', ?, ?)")
        .bind(signup.id, email, company, quote.tier, quote.billing, quote.yomli_experts, JSON.stringify(quote), now, now, now).run();
    } catch {
      // The same address was sent twice at the same moment, from two tabs or a double
      // click. The other request is making the page; this one makes none.
      return oneMoment();
    }
  }

  let session;
  try {
    // The key: a repeat of this very request, after a timeout, gets the same page back.
    session = await ctx.stripe.createCheckoutSession(checkoutParams({ signup, quote, settings: ctx.settings, origin: ctx.origin }), `signup:${signup.id}:${signup.attempt}`);
  } catch (error) {
    ctx.log({ stripe: 'could not open a payment page', status: error?.status ?? null, code: error?.code ?? null });
    await ctx.db.prepare("UPDATE signups SET state = 'failed', updated_at = ? WHERE id = ? AND state = 'new' AND attempt = ?").bind(ctx.now(), signup.id, signup.attempt).run();
    return stripeDown(ctx);
  }
  const url = stripePage(ctx, session.url);
  if (!url || typeof session.id !== 'string') {
    ctx.log({ stripe: 'the payment page has an address that is not Stripe\'s' });
    // No browser is sent to it, and it is not left open either.
    if (typeof session.id === 'string' && /^cs_[A-Za-z0-9_]{1,200}$/.test(session.id)) await closePage(ctx, session.id, { signupId: signup.id, why: 'its address was not Stripe\'s' });
    await ctx.db.prepare("UPDATE signups SET state = 'failed', updated_at = ? WHERE id = ? AND state = 'new' AND attempt = ?").bind(ctx.now(), signup.id, signup.attempt).run();
    return stripeDown(ctx);
  }
  // Only the request that still holds this attempt may record its page. One that stalled
  // and was taken over closes the page it made, so that two can never both be paid.
  const kept = await ctx.db.prepare("UPDATE signups SET stripe_session_id = ?, stripe_session_url = ?, session_expires_at = ?, state = 'open', updated_at = ? WHERE id = ? AND state = 'new' AND attempt = ?")
    .bind(session.id, url, Number.isInteger(session.expires_at) ? session.expires_at : signup.attempt_at + ctx.settings.payment_page_seconds, ctx.now(), signup.id, signup.attempt).run();
  if (kept.meta.changes !== 1) {
    await closePage(ctx, session.id, { signupId: signup.id, why: 'its request lost its turn' });
    return oneMoment();
  }
  // A payment for this address may have made its account while this page was being
  // opened: a bank payment given up after two weeks that arrived after all, say. That
  // payment closes the pages of the address that it finds recorded, and this one was
  // recorded only now. So the payment is looked for once more, after the page is
  // recorded: either this look finds it, or the payment found the page.
  if (await paid()) {
    await closePage(ctx, session.id, { signupId: signup.id, why: 'a payment for this address arrived while it was opened' });
    return checkYourMail();
  }
  return redirect(url);
}

// The page a client lands on after paying. It settles the payment itself, since the
// event may be late or lost. It signs nobody in: whoever holds this address learns only
// a masked email address.
async function done(ctx, url) {
  const id = url.searchParams.get('session') || '';
  if (!/^cs_[A-Za-z0-9_]{1,200}$/.test(id)) return show(ctx, pages.donePage(ctx, { result: 'none' }));
  if (setupProblems(ctx.env, ctx.settings).length > 0) return notOpen(ctx);
  // Stripe is asked only about a page that we opened ourselves. A made-up address costs
  // one look in our own database and no call to Stripe.
  const known = await ctx.db.prepare('SELECT 1 AS ok FROM signups WHERE stripe_session_id = ? UNION ALL SELECT 1 FROM accounts WHERE stripe_session_id = ? LIMIT 1').bind(id, id).first();
  if (!known) return show(ctx, pages.donePage(ctx, { result: 'none' }));
  let settled;
  try { settled = await settleSession(ctx, id); } catch (error) {
    if (error instanceof StripeError && error.status === 404) return show(ctx, pages.donePage(ctx, { result: 'none' }));
    ctx.log({ stripe: 'could not read a payment page', status: error?.status ?? null });
    return show(ctx, pages.messagePage(ctx, { title: 'We are confirming your payment', status: 503, lines: ['We could not confirm it just now. You do not need to pay again: your sign-in link arrives by mail once the payment is confirmed.'] }));
  }
  return show(ctx, pages.donePage(ctx, { result: settled.result, email: settled.account?.email || '' }));
}

// The answer of "Back" and of "Back to the payment page" once a payment for the address has
// arrived on another page. `closed`: Stripe has said that the page the client came from is
// closed. Otherwise it may still be open there for a moment, and nothing is said of it but
// that it is not to be paid.
function arrived(ctx, { closed }) {
  const first = closed
    ? 'The payment page you came from was closed without a payment. A payment for the same address arrived on another one.'
    : 'A payment for the same address arrived on another payment page. The page you came from is no longer needed: please do not pay on it.';
  return show(ctx, pages.messagePage(ctx, { title: 'A payment for this address has arrived', lines: [first, 'You do not need to pay again. Your sign-in link goes to the address that paid.'], action: { href: '/sign-in', label: 'Sign in' } }));
}

// The page behind "Back, without paying". It says "Nothing was charged" only when that
// is known: Stripe is asked about the page first. A sign-up that has been paid since, in
// another tab say, is told so and not invited to pay again.
//
// The address of this page names one sign-up, and a client can have had several: each
// change of plan closes one and begins another. "No money has moved" is a sentence about
// the client, not about one of their sign-ups, so a sign-up that is closed is answered
// by what stands for its address now: an account, or a payment on another sign-up, says
// "paid"; a newer sign-up with a page of its own is asked about in its place; and a bank
// payment for the address that may still arrive outweighs every answer that would
// offer a new payment.
async function back(ctx, url) {
  const id = url.searchParams.get('signup') || '';
  const columns = 'id, email, tier, billing, yomli_experts, state, stripe_session_id, session_expires_at';
  let signup = /^su_[A-Za-z0-9_-]{10,40}$/.test(id) ? await ctx.db.prepare(`SELECT ${columns} FROM signups WHERE id = ?`).bind(id).first() : null;
  if (signup?.state === 'paid') {
    return show(ctx, pages.messagePage(ctx, { title: 'This sign-up is paid', lines: ['A payment for this sign-up has arrived. You do not need to pay again.', 'Your sign-in link goes to the address that paid.'], action: { href: '/sign-in', label: 'Sign in' } }));
  }
  if (signup && signup.state !== 'open') {
    if (await addressPaid(ctx, signup.email)) return arrived(ctx, { closed: true });
    const newer = await ctx.db.prepare(`SELECT ${columns} FROM signups WHERE email = ? AND state = 'open' AND id != ?`).bind(signup.email, signup.id).first();
    if (newer) signup = newer;
  }
  let known = 'unknown';
  let canResume = false;
  // Closed with a page that was completed: a bank payment that bounced, or one given up
  // after two weeks, which may still arrive. Neither left the page "before paying". Only
  // after the bank's own "no" is a new payment safe to offer: the money of one given up
  // may still come, and a client who paid again would have paid twice.
  if (signup && signup.state === 'failed' && signup.stripe_session_id) known = 'bank';
  else if (signup && signup.state !== 'open') known = 'closed';
  else if (signup?.stripe_session_id && setupProblems(ctx.env, ctx.settings).length === 0) {
    try {
      const settled = await settleSession(ctx, signup.stripe_session_id);
      if (settled.result === 'open') { known = 'open'; canResume = signup.session_expires_at > ctx.now() + 60; }
      else if (settled.result === 'expired') known = 'closed';
      // Paid, or a bank payment on its way: the page that says so.
      else return redirect(`/sign-up/done?session=${encodeURIComponent(signup.stripe_session_id)}`);
    } catch (error) {
      ctx.log({ stripe: 'could not read a payment page', status: error?.status ?? null });
    }
  }
  // An open sign-up, beside an account or a paid sign-up of its address: the payment that
  // made them closes this page (see settleSession). Whether Stripe has closed it yet, is
  // still to, or cannot be asked, the page is not offered again: that payment is the answer.
  if (signup && signup.state === 'open' && await addressPaid(ctx, signup.email)) return arrived(ctx, { closed: known === 'closed' });
  if (known === 'bank' && await ctx.db.prepare("SELECT 1 AS yes FROM attention WHERE kind = 'bank_payment_failed' AND ref = ?").bind(signup.stripe_session_id).first()) known = 'bounced';
  // A bank payment for this address that was given up after two weeks may still arrive.
  // Whichever page the client came back from, and whatever stands there, no new payment
  // is offered beside it (not even a page already open), and "no money has moved" is not
  // said: that is a sentence about the client.
  if (signup && known !== 'bank') {
    const mayArrive = await ctx.db.prepare(`SELECT ${columns} FROM signups WHERE email = ? AND state = 'failed' AND stripe_session_id IS NOT NULL AND id != ?
        AND stripe_session_id NOT IN (SELECT ref FROM attention WHERE kind = 'bank_payment_failed') ORDER BY created_at DESC LIMIT 1`)
      .bind(signup.email, signup.id).first();
    if (mayArrive) { signup = mayArrive; known = 'bank'; canResume = false; }
  }
  return show(ctx, pages.backPage(ctx, { signup, canResume, known }));
}

async function resume(ctx, request) {
  const form = await readForm(request);
  const id = form?.signup || '';
  const signup = /^su_[A-Za-z0-9_-]{10,40}$/.test(id) ? await ctx.db.prepare('SELECT * FROM signups WHERE id = ?').bind(id).first() : null;
  if (!signup || !signup.stripe_session_id) return redirect('/sign-up');
  if (setupProblems(ctx.env, ctx.settings).length > 0) return notOpen(ctx);
  let settled;
  try { settled = await settleSession(ctx, signup.stripe_session_id); } catch { return stripeDown(ctx); }
  // A page still open beside a payment that arrived for its address on another page, a
  // closing not yet done: the button came from a back page shown before that payment.
  if (settled.result === 'open' && await addressPaid(ctx, signup.email)) return arrived(ctx, { closed: false });
  const url = settled.result === 'open' ? stripePage(ctx, settled.url || signup.stripe_session_url) : null;
  if (url) return redirect(url);
  if (settled.result === 'expired' || settled.result === 'open') return redirect(`/sign-up?tier=${encodeURIComponent(signup.tier)}&billing=${encodeURIComponent(signup.billing)}&yomli_experts=${signup.yomli_experts}`);
  return redirect(`/sign-up/done?session=${encodeURIComponent(signup.stripe_session_id)}`);
}

// ---- Stripe's events --------------------------------------------------------------------

const CLAIM_SECONDS = 60;

async function webhook(ctx, request) {
  const body = await readText(request, 512 * 1024);
  if (body === null) return plain('too large', 413);
  const checked = await checkSignature({
    header: request.headers.get('stripe-signature'),
    body,
    // Two secrets while one is being replaced: Stripe signs with both "until expiration".
    secrets: [ctx.env.STRIPE_WEBHOOK_SECRET, ctx.env.STRIPE_WEBHOOK_SECRET_OLD],
    now: ctx.now(),
  });
  if (!checked.ok) {
    ctx.log({ webhook: 'refused', why: checked.why });
    return plain('refused', 400);
  }
  let event;
  try { event = JSON.parse(body); } catch { return plain('refused', 400); }
  if (!event || typeof event.id !== 'string' || !/^[A-Za-z0-9_]{1,255}$/.test(event.id) || typeof event.type !== 'string') return plain('refused', 400);
  if ((event.livemode === true) !== ctx.live) {
    // A sandbox event at the live service, or the other way round: a wrong secret is in
    // the wrong place. Acting on it would mix trial accounts with real ones.
    ctx.log({ webhook: 'refused', why: 'event is for the other mode', event: event.id });
    return plain('refused', 400);
  }

  // Claim the event by its id. Stripe: "guard against duplicated event receipts by
  // logging the event IDs you've processed". Of two deliveries, one gets the row.
  const now = ctx.now();
  const claim = await ctx.db.prepare("INSERT INTO stripe_events (id, type, state, claimed_at) VALUES (?, ?, 'working', ?) ON CONFLICT (id) DO NOTHING")
    .bind(event.id, cleanLine(event.type, 80), now).run();
  let claimedAt = now;
  if (claim.meta.changes !== 1) {
    const seen = await ctx.db.prepare('SELECT state, claimed_at FROM stripe_events WHERE id = ?').bind(event.id).first();
    if (seen?.state === 'done') return plain('seen before', 200);
    // Another delivery is at work on it. If that one died, take the event over after a
    // minute; until then ask Stripe to come back.
    if (seen && now - seen.claimed_at < CLAIM_SECONDS) return plain('busy', 409, { 'retry-after': String(CLAIM_SECONDS) });
    claimedAt = now + 1;
    const taken = await ctx.db.prepare("UPDATE stripe_events SET claimed_at = ? WHERE id = ? AND state = 'working' AND claimed_at = ?")
      .bind(claimedAt, event.id, seen ? seen.claimed_at : -1).run();
    if (taken.meta.changes !== 1) return plain('busy', 409, { 'retry-after': String(CLAIM_SECONDS) });
  }

  try {
    const outcome = await handleEvent(ctx, event);
    await ctx.db.prepare("UPDATE stripe_events SET state = 'done', outcome = ?, finished_at = ? WHERE id = ?").bind(cleanLine(outcome, 120), ctx.now(), event.id).run();
    return plain('ok', 200);
  } catch (error) {
    // Give the claim back and answer 500: Stripe sends the event again, for up to three
    // days. Every step is safe to repeat.
    await ctx.db.prepare("DELETE FROM stripe_events WHERE id = ? AND state = 'working' AND claimed_at = ?").bind(event.id, claimedAt).run();
    ctx.log({ webhook: 'failed, to be sent again', event: event.id, type: event.type, error: error?.name || 'error', status: error?.status ?? null });
    return plain('try again', 500);
  }
}

// ---- sign-in and the account ----------------------------------------------------------------

async function askForLink(ctx, request) {
  const form = await readForm(request);
  if (!form) return plain('Bad request', 400);
  const email = cleanEmail(form.email);
  if (!email) return show(ctx, pages.signInPage(ctx, { problem: 'Please give an email address.' }), { status: 422 });
  if (!ctx.mailer) return show(ctx, pages.messagePage(ctx, { title: 'We cannot send mail just now', status: 503, lines: ['Please try again later.'] }));
  // Refused, and said: with no address of our own set, no sign-in link is written, for
  // anyone. The same answer whoever asks, so it tells nobody who is a client.
  if (!canWriteLinks(ctx)) {
    ctx.log({ sign_in: 'refused: PUBLIC_ORIGIN is not set to a plain address, so no sign-in link is written' });
    return show(ctx, pages.messagePage(ctx, { title: 'We cannot send a sign-in link just now', status: 503, lines: ['This service has not been told its own address yet, so it writes no sign-in link. Nothing was sent. Please try again later.'] }));
  }
  await requestLink(ctx, email);
  return show(ctx, pages.signInPage(ctx, { sent: true }));
}

async function useLink(ctx, request) {
  const form = await readForm(request);
  const cookie = form ? await redeemLink(ctx, form.t) : null;
  if (!cookie) return show(ctx, pages.linkPage(ctx, { open: false }), { status: 410 });
  return redirect('/account', { 'set-cookie': sessionCookie(ctx, cookie) });
}

async function account(ctx, request) {
  const who = await signedInAccount(ctx, request);
  if (!who) return redirect('/sign-in');
  const site = await ctx.db.prepare('SELECT * FROM sites WHERE account_id = ?').bind(who.id).first();
  return show(ctx, pages.accountPage(ctx, { account: who, site, standing: standing(who, ctx.now(), ctx.settings) }));
}

// Stripe: "Make sure to authenticate customers on your site before creating sessions
// for them." The customer comes from the signed-in account alone, never from the request.
async function billing(ctx, request) {
  const who = await signedInAccount(ctx, request);
  if (!who) return redirect('/sign-in');
  if (setupProblems(ctx.env, ctx.settings).length > 0) return notOpen(ctx);
  try {
    const portal = await ctx.stripe.createPortalSession({ customer: who.stripe_customer_id, return_url: `${ctx.origin}/account` });
    const url = stripePage(ctx, portal.url);
    if (url) return redirect(url);
    ctx.log({ stripe: 'the billing page has an address that is not Stripe\'s' });
  } catch (error) {
    ctx.log({ stripe: 'could not open the billing page', status: error?.status ?? null, code: error?.code ?? null });
  }
  return show(ctx, pages.messagePage(ctx, { title: 'We could not open the billing page', status: 503, lines: ['Please try again in a few minutes.'], action: { href: '/account', label: 'Back to your account' }, signedIn: true }));
}

// ---- tools for one's own machine --------------------------------------------------------------

// The tools need no sign-in, and cannot have one: the mailbox is where a sign-in link is
// read, and the notes are the owner's, for whom this module has no sign-in at all (a
// client's would be the wrong key: no client may read what is noted about another). So
// "one's own machine" is held to its word. The pages open only with the stand-in, the
// stand-in mailer, the tools switched on, and our own address set to an address of this
// machine: a set-up that others can reach under its address has no tools, switched on or not.
const THIS_MACHINE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;
const devTools = (ctx) => ctx.mode === 'stand-in' && ctx.env.DEV_TOOLS === 'on' && ctx.env.MAILER === 'stand-in' && THIS_MACHINE.test(ctx.origin);

async function attentionList(ctx) {
  return show(ctx, pages.attentionPage(ctx, await openNotes(ctx)));
}

// ---- how often a form may be sent ---------------------------------------------------------------

// Counts the forms one visitor sends, and says how long to wait once there are too many.
// A visitor is a network address: on Cloudflare the header below is written by Cloudflare
// and a client cannot set it. Only a hash of the address is kept, for the stretch of
// time that is counted. One address can be many people (an office), and one person can
// have many addresses, so this slows a flood from one place and is no more than that.
//
// An IPv6 address is counted as its first half, the block that one line is handed: see
// visitorOf.
async function formsToWaitFor(ctx, request) {
  const { sends_at_most: most, within_seconds: seconds } = ctx.settings.forms;
  const who = (await sha256Hex(`form:${visitorOf(request.headers.get('cf-connecting-ip'))}`)).slice(0, 32);
  const now = ctx.now();
  const period = Math.floor(now / seconds);
  const row = await ctx.db.prepare('INSERT INTO form_sends (who, period, n) VALUES (?, ?, 1) ON CONFLICT (who, period) DO UPDATE SET n = n + 1 RETURNING n').bind(who, period).first();
  return row.n > most ? (period + 1) * seconds - now : 0;
}

// The two forms that are neither counted nor held back. The limit is there for what a
// stranger's form can set off: a payment page at Stripe, a mail. Using a sign-in link and
// signing out set off neither. Each is one look in our own database, the same look that
// opening the link's page costs, which no limit stands before; and a link's secret is far
// too long to guess. Held back with the others, a client behind a busy shared address
// could not use a link they had already been mailed until it had run out.
const NOT_COUNTED = new Set(['POST /sign-in/link', 'POST /sign-out']);

async function outbox(ctx) {
  const mails = await ctx.db.prepare('SELECT to_address, subject, body FROM outbox ORDER BY id DESC LIMIT 20').all();
  return show(ctx, pages.outboxPage(ctx, mails.results));
}

// ---- the door -----------------------------------------------------------------------------

export async function handle(request, env, options = {}) {
  const ctx = makeContext(env, request, options);
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;

  if (route === 'POST /stripe/webhook') {
    if (!env.DB || !env.STRIPE_WEBHOOK_SECRET || setupProblems(env, ctx.settings).length > 0) {
      ctx.log({ webhook: 'not set up', problems: setupProblems(env, ctx.settings) });
      return plain('not set up', 503);
    }
    return webhook(ctx, request);
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    switch (route.replace(/^HEAD/, 'GET')) {
      case 'GET /': return show(ctx, pages.salesPage(ctx), { cache: 'public, max-age=300' });
      case 'GET /sign-up': {
        const choice = choiceFrom(Object.fromEntries(url.searchParams), ctx.settings);
        return show(ctx, pages.signUpPage(ctx, { choice, quote: quoteFor(choice, ctx.settings).quote }));
      }
      case 'GET /sign-up/done': return done(ctx, url);
      case 'GET /sign-up/back': return back(ctx, url);
      case 'GET /sign-in': return show(ctx, pages.signInPage(ctx, {}));
      case 'GET /sign-in/link': {
        const secret = url.searchParams.get('t') || '';
        const open = await linkIsOpen(ctx, secret);
        return show(ctx, pages.linkPage(ctx, { secret, open }), { status: open ? 200 : 410 });
      }
      case 'GET /account': return account(ctx, request);
      case 'GET /dev/outbox': return devTools(ctx) ? outbox(ctx) : notFound(ctx);
      case 'GET /dev/attention': return devTools(ctx) ? attentionList(ctx) : notFound(ctx);
      default: return notFound(ctx);
    }
  }

  if (request.method === 'POST') {
    if (!fromOurOwnPage(request)) return plain('This form must be sent from our own page.', 403);
    if (env.DB && !NOT_COUNTED.has(route)) {
      const wait = await formsToWaitFor(ctx, request);
      if (wait > 0) {
        ctx.log({ forms: 'too many from one address' });
        return show(ctx, pages.messagePage(ctx, { title: 'Too many tries', status: 429, lines: [`This form was sent too often from your network. Please wait ${Math.ceil(wait / 60)} minutes and try again. Nothing was charged by this page.`] }), { headers: { 'retry-after': String(wait) } });
      }
    }
    switch (route) {
      case 'POST /sign-up': return startPayment(ctx, request);
      case 'POST /sign-up/resume': return resume(ctx, request);
      case 'POST /sign-in': return askForLink(ctx, request);
      case 'POST /sign-in/link': return useLink(ctx, request);
      case 'POST /account/billing': return billing(ctx, request);
      case 'POST /sign-out':
        await signOut(ctx, request);
        return redirect('/', { 'set-cookie': sessionCookie(ctx, '', 0) });
      case 'POST /dev/site-live': {
        if (!devTools(ctx)) return notFound(ctx);
        const who = await signedInAccount(ctx, request);
        const site = who ? await ctx.db.prepare('SELECT id FROM sites WHERE account_id = ?').bind(who.id).first() : null;
        if (!site) return redirect('/sign-in');
        try { await siteWentLive(ctx, site.id); } catch (error) { ctx.log({ dev: 'site-live failed', status: error?.status ?? null }); }
        return redirect('/account');
      }
      default: return notFound(ctx);
    }
  }
  return plain('Method not allowed', 405, { allow: 'GET, HEAD, POST' });
}

// The timer.
export async function tick(env, options = {}) {
  const ctx = makeContext(env, null, options);
  if (setupProblems(env, ctx.settings).length > 0) { ctx.log({ timer: 'not set up' }); return null; }
  return reconcile(ctx);
}

// For the module that publishes a site: "this site went live", and "may this client
// still edit, should this site still be up?".
export async function wentLive(env, siteId, options = {}) {
  const ctx = makeContext(env, null, options);
  if (setupProblems(env, ctx.settings).length > 0) return { result: 'not_set_up' };
  return siteWentLive(ctx, siteId);
}
// For whoever builds the owner's own view: what waits for a person, and "I have dealt
// with this one". Closing a note changes nothing else.
export async function needsAPerson(env, options = {}) {
  return openNotes(makeContext(env, null, options));
}
export async function dealtWith(env, noteId, options = {}) {
  return closeNote(makeContext(env, null, options), noteId);
}
// The notes of money that went back that hold a site's start until a person closes them.
export const MONEY_BACK_NOTES = Object.freeze(['money_refunded', 'payment_disputed', 'dispute_closed']);
// For the module that carries a paid client on to their brief: the sites that no work has
// started on yet, each with what the brief needs to open (the company, and the address that
// paid, which is where the client is written to), and "work on this site has started".
// A site that has started is shown to its client as "In progress".
export async function sitesToStart(env, { limit = 25 } = {}) {
  // Not an account that has ended, nor one whose subscription is set to end or is read as
  // anything but waiting for its fee: Stripe's last word, as sign-up last read it.
  // Nor one whose money went back, in part or in full, or whose bank disputes a payment,
  // while a person has not closed the note about it (MONEY_BACK_NOTES): whether work starts
  // for such a client is the owner's rule, and closing the note is a person's word that it
  // does. A note of money that went back and could not be read names no account: it holds
  // back no one, and is in the list of what waits for a person.
  const rows = await env.DB.prepare(`SELECT sites.id AS site_id, accounts.id AS account_id, accounts.email, accounts.company, accounts.tier
      FROM sites JOIN accounts ON accounts.id = sites.account_id
      WHERE sites.state = 'empty' AND accounts.ended_at IS NULL AND accounts.cancel_at IS NULL
        AND (accounts.subscription_status IS NULL OR accounts.subscription_status IN ('trialing', 'active'))
        AND NOT EXISTS (SELECT 1 FROM attention WHERE attention.closed_at IS NULL
          AND attention.kind IN (${MONEY_BACK_NOTES.map((k) => `'${k}'`).join(', ')})
          AND json_valid(attention.detail) AND json_extract(attention.detail, '$.account') = accounts.id)
      ORDER BY sites.created_at, sites.id LIMIT ?`).bind(limit).all();
  return rows.results;
}
// The journey could not open this site's brief: a note for a person, with why.
export async function briefNotOpenedFor(env, siteId, detail, options = {}) {
  return briefNotOpened(makeContext(env, null, options), siteId, detail);
}
export async function siteStarted(env, siteId) {
  const done = await env.DB.prepare("UPDATE sites SET state = 'in_progress' WHERE id = ? AND state = 'empty'").bind(siteId).run();
  return done.meta.changes === 1;
}
export async function standingOf(env, accountId, options = {}) {
  const ctx = makeContext(env, null, options);
  const who = await ctx.db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
  return who ? standing(who, ctx.now(), ctx.settings) : null;
}
