// The pages. Plain HTML, no script, one small stylesheet inline.
//
// The words on the sales page are a working draft. Where a page needs terms or a privacy
// notice it shows a marked gap: no legal text is written here.
import { html, maskEmail } from './util.js';
import { money } from './settings.js';

// Made with `html` so that it goes into the page as written: a stylesheet is not text.
const CSS = html`
:root{--ink:#16202a;--soft:#51606e;--line:#d9dee3;--paper:#fff;--wash:#f5f7f8;--mark:#0b5cab;--warn:#8a4b00;--warnbg:#fff4e0}
*{box-sizing:border-box}
body{margin:0;font:17px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--paper)}
main{max-width:66rem;margin:0 auto;padding:1.5rem 1.25rem 4rem}
main.narrow{max-width:38rem}
header.top{border-bottom:1px solid var(--line)}
header.top div{max-width:66rem;margin:0 auto;padding:.9rem 1.25rem;display:flex;justify-content:space-between;gap:1rem;align-items:baseline}
header.top a{color:var(--ink);text-decoration:none;font-weight:650}
header.top nav a{font-weight:400;color:var(--mark)}
h1{font-size:clamp(1.8rem,4.5vw,2.7rem);line-height:1.12;margin:1.6rem 0 .8rem;letter-spacing:-.01em}
h2{font-size:1.3rem;margin:2.2rem 0 .6rem}
p.lead{font-size:1.15rem;color:var(--soft);max-width:44rem}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(16.5rem,1fr));gap:1rem;margin:2rem 0 1rem;padding:0;list-style:none}
.tier{border:1px solid var(--line);border-radius:10px;padding:1.2rem 1.2rem 1.4rem;display:flex;flex-direction:column}
.tier.usual{border:2px solid var(--mark)}
.tier h3{margin:0;font-size:1.25rem}
.tier .tag{color:var(--mark);font-size:.85rem;font-weight:650}
.tier .who{color:var(--soft);margin:.3rem 0 1rem;min-height:3.1em}
.tier .price{font-size:1.7rem;font-weight:700;line-height:1.2}
.tier .price small{font-size:.95rem;font-weight:400;color:var(--soft)}
.tier ul{padding-left:1.1rem;margin:1rem 0 1.2rem;flex:1}
.tier li{margin:.25rem 0}
a.button,button{display:inline-block;font:inherit;font-weight:650;color:#fff;background:var(--mark);border:0;border-radius:8px;padding:.7rem 1.1rem;text-decoration:none;cursor:pointer;text-align:center}
button.quiet,a.quiet{background:none;color:var(--mark);padding:.7rem 0;font-weight:400;text-decoration:underline}
label{display:block;font-weight:650;margin:1.1rem 0 .3rem}
input[type=email],input[type=text],select{font:inherit;width:100%;padding:.6rem .7rem;border:1px solid #8794a0;border-radius:8px;background:#fff;color:var(--ink)}
fieldset{border:0;padding:0;margin:1.1rem 0 0}
legend{font-weight:650;padding:0;margin-bottom:.3rem}
.choice{display:block;font-weight:400;margin:.25rem 0}
.sum{background:var(--wash);border-radius:10px;padding:1rem 1.2rem;margin:1.5rem 0}
.sum table{width:100%;border-collapse:collapse}
.sum td{padding:.3rem 0;vertical-align:top}
.sum td:last-child{text-align:right;white-space:nowrap;padding-left:1rem}
.sum tr.total td{border-top:1px solid var(--line);font-weight:700;padding-top:.6rem}
.note{color:var(--soft);font-size:.95rem}
.notice{background:var(--warnbg);color:var(--warn);border-radius:10px;padding:.9rem 1.1rem;margin:1.2rem 0}
.gap{border:2px dashed #b3261e;color:#b3261e;border-radius:8px;padding:.6rem .8rem;margin:1rem 0;font-size:.95rem}
.problem{color:#b3261e;font-weight:650}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.35rem 1.2rem;margin:1rem 0}
dt{color:var(--soft)}dd{margin:0}
footer{border-top:1px solid var(--line);color:var(--soft);font-size:.9rem}
footer div{max-width:66rem;margin:0 auto;padding:1rem 1.25rem 2rem}
:focus-visible{outline:3px solid #f5a623;outline-offset:2px}
`;

function layout(ctx, { title, narrow = false, signedIn = false }, body) {
  const s = ctx.settings;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${s.product_name}</title>
<meta name="robots" content="noindex">
<style>${CSS}</style>
</head>
<body>
<header class="top"><div><a href="/">${s.product_name}</a><nav>${signedIn ? html`<a href="/account">Your account</a>` : html`<a href="/sign-in">Sign in</a>`}</nav></div></header>
<main${narrow ? html` class="narrow"` : ''}>
${body}
</main>
<footer><div>${legalLinks(s)}</div></footer>
</body>
</html>`;
}

// The gaps left to the owner. Shown plainly, so nobody ships them by oversight.
function legalLinks(s) {
  const terms = s.legal.terms_url ? html`<a href="${s.legal.terms_url}">Terms</a>` : html`<span class="gap">[Terms: the owner's page is not linked yet]</span>`;
  const privacy = s.legal.privacy_url ? html`<a href="${s.legal.privacy_url}">Privacy</a>` : html`<span class="gap">[Privacy notice: the owner's page is not linked yet]</span>`;
  return html`${terms} ${privacy}`;
}

const perInterval = (billing) => (billing === 'yearly' ? 'a year' : 'a month');

export function salesPage(ctx) {
  const s = ctx.settings;
  const tiers = s.tier_order.map((id) => {
    const t = s.tiers[id];
    const usual = id === s.usual_tier;
    const yomli = s.yomli.billed_here
      ? (t.yomli_experts.fewest > 0
        ? html`<li>Yomli for ${t.yomli_experts.fewest === 1 ? 'one expert' : `${t.yomli_experts.fewest} experts`}: ${money(s.yomli.monthly_per_expert_cents * t.yomli_experts.fewest)} a month</li>`
        : html`<li>Yomli for one expert, if you want it: ${money(s.yomli.monthly_per_expert_cents)} a month</li>`)
      : '';
    return html`<li class="tier${usual ? ' usual' : ''}">
      ${usual ? html`<span class="tag">Most firms choose this</span>` : ''}
      <h3>${t.name}</h3>
      <p class="who">${t.for_whom}</p>
      <p class="price">${money(t.setup_fee_cents)} <small>setup, once</small></p>
      <p class="price">${money(t.site_monthly_cents)} <small>a month for the site</small></p>
      <ul>${t.includes.map((line) => html`<li>${line}</li>`)}${yomli}</ul>
      <a class="button" href="/sign-up?tier=${id}">Choose ${t.name}</a>
    </li>`;
  });
  // Each plan's latest day is its own days for changes, read from the same place as the
  // line "Changes on screen for N days" above and as what Stripe is asked for.
  const windows = s.tier_order.map((id) => `${s.tiers[id].name} ${s.tiers[id].days_for_changes}`).join(', ');
  const starts = s.subscription.starts === 'when_site_goes_live'
    ? html`The monthly fee starts the day your site goes live. If it is not live when your plan's days for changes are over, the fee starts then: ${windows} days after you sign up.`
    : html`The monthly fee starts when you sign up.`;
  return layout(ctx, { title: 'Plans and prices' }, html`
<h1>A website your people agree on before it is built.</h1>
<p class="lead">You tell us which sites you like, which you don't, and why. We turn that into several real designs, you change them on screen until one is right, and you approve it. Then your experts' weekly articles publish to it.</p>
<ul class="tiers">${tiers}</ul>
<p class="note">${starts}${s.yearly.offered ? html` Pay yearly and the site fee is charged for ${s.yearly.site_months_charged} months of twelve.` : ''}</p>
<h2>In every plan</h2>
<ul>${s.every_tier_includes.map((line) => html`<li>${line}</li>`)}</ul>
${s.yomli.billed_here ? html`<h2>Yomli</h2><p>Yomli writes an expert's weekday LinkedIn posts and turns the best of each week into a long article. That article also publishes to your site. ${money(s.yomli.monthly_per_expert_cents)} a month for each expert.</p>` : ''}
`);
}

// The lines of what a choice costs, used on the sign-up form.
function summary(ctx, quote) {
  const s = ctx.settings;
  const each = perInterval(quote.billing);
  const rows = [];
  rows.push(html`<tr><td>${quote.tier_name} setup${quote.setup_later_cents > 0 ? ', deposit' : ''}</td><td>${money(quote.setup_now_cents)}</td></tr>`);
  if (!quote.recurring_waits) {
    rows.push(html`<tr><td>The site, first ${quote.billing === 'yearly' ? 'year' : 'month'}</td><td>${money(quote.site_cents)}</td></tr>`);
    if (quote.yomli_experts > 0) rows.push(html`<tr><td>Yomli, ${quote.yomli_experts} × ${money(quote.yomli_each_cents)}</td><td>${money(quote.yomli_each_cents * quote.yomli_experts)}</td></tr>`);
  }
  rows.push(html`<tr class="total"><td>Charged today</td><td>${money(quote.due_today_cents)}</td></tr>`);
  const later = html`<tr><td>The site</td><td>${money(quote.site_cents)} ${each}</td></tr>
    ${quote.yomli_experts > 0 ? html`<tr><td>Yomli, ${quote.yomli_experts} × ${money(quote.yomli_each_cents)}</td><td>${money(quote.yomli_each_cents * quote.yomli_experts)} ${each}</td></tr>` : ''}
    <tr class="total"><td>${quote.recurring_waits ? 'Then, from the day your site goes live' : 'Then'}</td><td>${money(quote.recurring_cents)} ${each}</td></tr>`;
  return html`<div class="sum">
<table>${rows}</table>
<table>${later}</table>
${quote.recurring_waits ? html`<p class="note">If your site is not live ${quote.latest_days} days after you sign up, when this plan's days for changes are over, the ${quote.billing === 'yearly' ? 'yearly' : 'monthly'} fee starts on that day.</p>` : ''}
${quote.setup_later_cents > 0 ? html`<p class="note">The rest of the setup fee, ${money(quote.setup_later_cents)}, is due when you approve a design.</p>` : ''}
${s.stripe_collects_tax ? html`<p class="note">Tax, where it applies, is added on the payment page.</p>` : ''}
</div>`;
}

// The sum a sign-up form showed, carried by the form itself. The form is refused if it no
// longer matches the settings file, so what is charged is what was shown.
export const shownSum = (quote) => `${quote.due_today_cents}.${quote.recurring_cents}.${quote.billing}`;

export function signUpPage(ctx, { choice, quote, problem = null, values = {} }) {
  const s = ctx.settings;
  const tier = s.tiers[choice.tier];
  const tierOptions = s.tier_order.map((id) => html`<option value="${id}"${id === choice.tier ? html` selected` : ''}>${s.tiers[id].name}</option>`);
  const experts = [];
  if (s.yomli.billed_here) for (let n = tier.yomli_experts.fewest; n <= tier.yomli_experts.most; n += 1) {
    experts.push(html`<option value="${n}"${n === quote.yomli_experts ? html` selected` : ''}>${n === 0 ? 'No Yomli' : n === 1 ? '1 expert' : `${n} experts`}</option>`);
  }
  return layout(ctx, { title: 'Sign up', narrow: true }, html`
<h1>Sign up</h1>
<form method="get" action="/sign-up">
  <label for="tier">Plan</label>
  <select id="tier" name="tier">${tierOptions}</select>
  ${s.yearly.offered ? html`<fieldset><legend>Pay</legend>
    <label class="choice"><input type="radio" name="billing" value="monthly"${choice.billing === 'monthly' ? html` checked` : ''}> Monthly</label>
    <label class="choice"><input type="radio" name="billing" value="yearly"${choice.billing === 'yearly' ? html` checked` : ''}> Yearly: the site fee for ${s.yearly.site_months_charged} months of twelve</label>
  </fieldset>` : ''}
  ${experts.length > 1 ? html`<label for="yomli">Yomli, at ${money(s.yomli.monthly_per_expert_cents)} a month for each expert</label><select id="yomli" name="yomli_experts">${experts}</select>` : ''}
  <p><button class="quiet" type="submit">Update the sum</button></p>
</form>
${summary(ctx, quote)}
<form method="post" action="/sign-up">
  <input type="hidden" name="tier" value="${quote.tier}">
  <input type="hidden" name="billing" value="${quote.billing}">
  <input type="hidden" name="yomli_experts" value="${quote.yomli_experts}">
  <input type="hidden" name="shown" value="${shownSum(quote)}">
  ${problem ? html`<p class="problem" role="alert">${problem}</p>` : ''}
  <label for="email">Your work email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254" value="${values.email || ''}">
  <p class="note">Your account is tied to the address you pay with. We send your sign-in link there.</p>
  <label for="company">Company <span class="note">(optional)</span></label>
  <input id="company" name="company" type="text" autocomplete="organization" maxlength="120" value="${values.company || ''}">
  ${s.legal.terms_url && s.legal.privacy_url
    ? html`<p class="note">By paying you agree to the <a href="${s.legal.terms_url}">terms</a>. The <a href="${s.legal.privacy_url}">privacy notice</a> says what we keep.</p>`
    : html`<p class="gap">[Left to the owner: the sentence on terms and privacy that belongs above this button, and the pages it links to.]</p>`}
  <p><button type="submit">Go to payment: ${money(quote.due_today_cents)} today</button></p>
  <p class="note">You pay on Stripe's own page. We never see your card.</p>
</form>`);
}

export function messagePage(ctx, { title, lines, status = 200, action = null, signedIn = false }) {
  return {
    status,
    body: layout(ctx, { title, narrow: true, signedIn }, html`
<h1>${title}</h1>
${lines.map((line) => html`<p>${line}</p>`)}
${action ? html`<p><a class="button" href="${action.href}">${action.label}</a></p>` : ''}`),
  };
}

// The page behind "Back, without paying" on Stripe's payment page. `known` says what we
// could find out: 'open' (Stripe says the page is open and unpaid), 'closed' (it ran out
// or was replaced, unpaid, and nothing was paid for its address elsewhere), 'bounced'
// (the page was completed with a bank payment that the bank turned down), 'bank' (a bank
// payment for the address was given up after two weeks, and may still arrive), or
// 'unknown' (no such sign-up here, or Stripe could not be asked). "Nothing was charged"
// is said only where we know it, and a new payment is offered only where it cannot be
// the second one.
export function backPage(ctx, { signup, canResume, known = 'unknown' }) {
  const again = `/sign-up?tier=${encodeURIComponent(signup?.tier || ctx.settings.usual_tier)}&billing=${encodeURIComponent(signup?.billing || 'monthly')}&yomli_experts=${encodeURIComponent(signup?.yomli_experts ?? '')}`;
  const sure = known === 'open' || known === 'closed';
  const title = sure ? 'Nothing was charged' : known === 'bank' || known === 'bounced' ? 'This payment has not arrived' : 'You left the payment page';
  // A bank payment that may still arrive is offered no new payment: both could arrive.
  if (known === 'bank') {
    return layout(ctx, { title, narrow: true }, html`
<h1>${title}</h1>
<p>A payment page for this address was completed with a bank payment, and two weeks later the money has not reached us. No account was made.</p>
<p>It may still be on its way. If the money does arrive, your account opens then, and your sign-in link is sent to the address that paid.</p>
<p>Please do not pay a second time while it may still arrive: if both payments came through, you would have paid twice. Your bank can tell you whether the payment left your account.</p>`);
  }
  return layout(ctx, { title, narrow: true }, html`
<h1>${title}</h1>
${sure
    ? html`<p>You left the payment page before paying. No account was made, and no money has moved.</p>`
    : known === 'bounced'
      ? html`<p>This payment page was completed with a bank payment, and your bank turned it down. The money did not reach us, and no account was made.</p>`
      : html`<p>We could not look this payment up just now. If you left the payment page before paying, nothing was charged. If you did pay, your sign-in link arrives by mail, and you do not need to pay again.</p>`}
${canResume ? html`<form method="post" action="/sign-up/resume">
  <input type="hidden" name="signup" value="${signup.id}">
  <p><button type="submit">Back to the payment page</button></p>
</form>
<p><a href="${again}">Change your plan first</a></p>` : html`<p><a class="button" href="${again}">Start again</a></p>`}`);
}

export function donePage(ctx, { result, email }) {
  if (result === 'made' || result === 'already') {
    return messagePage(ctx, {
      title: 'Thank you. Your account is open.',
      lines: [
        html`We have sent a sign-in link to <strong>${maskEmail(email)}</strong>, the address you paid with. It works once, for ${Math.round(ctx.settings.sign_in.link_valid_seconds / 60)} minutes.`,
        html`No mail? <a href="/sign-in">Ask for a new link</a>.`,
      ],
    });
  }
  if (result === 'not_paid') {
    return messagePage(ctx, {
      title: 'We are waiting for your payment',
      lines: ['Your bank has not confirmed the payment yet. That can take a few days with some ways of paying.', 'Your account opens, and your sign-in link is sent, as soon as it arrives. You do not need to pay again.'],
    });
  }
  if (result === 'unusable' || result === 'wrong_mode') {
    return messagePage(ctx, {
      title: 'Your payment arrived, but your account is not open yet',
      lines: ['Something about this payment needs a person to look at it. We have been told, and we will write to you.', 'You do not need to pay again.'],
    });
  }
  if (result === 'second_payment') {
    return messagePage(ctx, {
      title: 'You already have an account',
      lines: ['This payment went through, but an account already exists for you. We have not opened a second one.', 'We will look at this payment and write to you about it.', html`<a href="/sign-in">Sign in to your account</a>.`],
    });
  }
  return messagePage(ctx, {
    title: 'We could not confirm a payment',
    status: 404,
    lines: ['This page has no confirmed payment behind it. If you paid, your sign-in link arrives by mail as soon as the payment is confirmed. You do not need to pay again.'],
    action: { href: '/', label: 'See the plans' },
  });
}

export function signInPage(ctx, { sent = false, problem = null }) {
  if (sent) {
    return layout(ctx, { title: 'Check your mail', narrow: true }, html`
<h1>Check your mail</h1>
<p>If that address has an account, a sign-in link is on its way. It works once, for ${Math.round(ctx.settings.sign_in.link_valid_seconds / 60)} minutes.</p>
<p class="note">Use the address you paid with. <a href="/sign-in">Try another address</a>.</p>`);
  }
  return layout(ctx, { title: 'Sign in', narrow: true }, html`
<h1>Sign in</h1>
<p>There is no password. We send a link to the address you paid with.</p>
${problem ? html`<p class="problem" role="alert">${problem}</p>` : ''}
<form method="post" action="/sign-in">
  <label for="email">Your email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
  <p><button type="submit">Send me a link</button></p>
</form>`);
}

export function linkPage(ctx, { secret, open }) {
  if (!open) {
    return layout(ctx, { title: 'This link no longer works', narrow: true }, html`
<h1>This link no longer works</h1>
<p>A sign-in link works once and for a short time. This one was used already, or it is too old.</p>
<p><a class="button" href="/sign-in">Ask for a new link</a></p>`);
  }
  return layout(ctx, { title: 'Sign in', narrow: true }, html`
<h1>Sign in</h1>
<p>Press the button to sign in on this device.</p>
<form method="post" action="/sign-in/link">
  <input type="hidden" name="t" value="${secret}">
  <p><button type="submit">Sign in</button></p>
</form>`);
}

const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export function accountPage(ctx, { account, site, standing }) {
  const s = ctx.settings;
  const tierName = s.tiers[account.tier]?.name || account.tier;
  const notices = [];
  if (standing.state === 'payment_failing') {
    const n = standing.notice || {};
    notices.push(html`<div class="notice" role="status"><strong>Your last payment did not go through.</strong> ${n.next_try_at ? html`It will be tried again on ${day(n.next_try_at)}.` : ''} You can change your card on the billing page. Nothing else has changed.</div>`);
  }
  if (standing.state === 'ended') {
    notices.push(html`<div class="notice" role="status"><strong>${standing.reason === 'cancellation_requested' ? 'Your subscription has ended.' : 'Your payments failed and your subscription has stopped.'}</strong>
      ${standing.may_edit ? html`Editing stops on ${day(standing.editing_stops_at)}.` : html`Editing is switched off.`}
      ${standing.site_up ? html`Your site stays up until ${day(standing.site_down_at)}.` : html`Your site is no longer shown.`}
      ${standing.content_kept ? html`Its content is kept until ${day(standing.content_kept_until)}.` : ''}</div>`);
  }
  const fee = account.subscription_status === 'trialing' && account.trial_end
    ? html`Starts the day your site goes live, or on ${day(account.trial_end)} at the latest.`
    : account.subscription_status === 'active' && account.period_end
      ? html`Running. Next payment on ${day(account.period_end)}.`
      : html`${account.subscription_status || 'Not known yet'}`;
  const siteLine = site?.state === 'live' ? 'Live.' : site?.state === 'in_progress' ? 'In progress.' : 'Not started yet. Your brief is the next step.';
  return layout(ctx, { title: 'Your account', narrow: true, signedIn: true }, html`
<h1>Your account</h1>
${notices}
<dl>
  <dt>Signed in as</dt><dd>${account.email}</dd>
  ${account.company ? html`<dt>Company</dt><dd>${account.company}</dd>` : ''}
  <dt>Plan</dt><dd>${tierName}, paid ${account.billing}</dd>
  <dt>Paid at sign-up</dt><dd>${money(account.paid_at_signup_cents)}</dd>
  ${account.setup_still_due_cents > 0 ? html`<dt>Setup fee still due</dt><dd>${money(account.setup_still_due_cents)}, when you approve a design</dd>` : ''}
  <dt>${account.billing === 'yearly' ? 'Yearly fee' : 'Monthly fee'}</dt><dd>${fee}</dd>
  <dt>Your site</dt><dd>${siteLine}</dd>
</dl>
<h2>Billing</h2>
<p>Your card, your invoices and cancelling are on Stripe's own billing page.</p>
<form method="post" action="/account/billing"><p><button type="submit">Open the billing page</button></p></form>
<form method="post" action="/sign-out"><p><button class="quiet" type="submit">Sign out</button></p></form>`);
}

export function outboxPage(ctx, mails) {
  return layout(ctx, { title: 'Stand-in mailbox', narrow: true }, html`
<h1>Stand-in mailbox</h1>
<p class="gap">A tool for one's own machine. No mail was sent: this is what the stand-in mailer was handed, newest first.</p>
${mails.length === 0 ? html`<p>No mail yet.</p>` : mails.map((mail) => html`<article class="sum">
  <p><strong>To:</strong> ${mail.to_address}<br><strong>Subject:</strong> ${mail.subject}</p>
  ${mail.body.split('\n').map((line) => (/^https?:\/\/\S+$/.test(line) ? html`<p><a href="${line}">${line}</a></p>` : line ? html`<p>${line}</p>` : ''))}
</article>`)}`);
}

// What waits for a person, for one's own machine. The same list is what `needsAPerson`
// hands to whoever builds the owner's own view of it.
export function attentionPage(ctx, notes) {
  return layout(ctx, { title: 'Waiting for a person', narrow: true }, html`
<h1>Waiting for a person</h1>
<p class="gap">A tool for one's own machine. Each line is something the module would not decide alone: money that fits no account, a second payment, money that went back.</p>
${notes.length === 0 ? html`<p>Nothing is waiting.</p>` : notes.map((note) => html`<article class="sum">
  <p><strong>${note.what}</strong></p>
  <p class="note">${note.kind} · ${note.ref} · ${day(note.created_at)}</p>
  <p class="note">${note.detail}</p>
</article>`)}`);
}
