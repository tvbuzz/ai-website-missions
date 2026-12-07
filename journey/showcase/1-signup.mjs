// Step 1: sign-up and the setup fee, in test mode. The sign-up Worker runs here in Node on the
// lead store's stand-in for its database (not Cloudflare's local runtime), against sign-up's
// own stand-in for Stripe: no key, no card, no money. Its tools for one's own machine are on,
// so the welcome mail shows in the stand-in mailbox. At the end, the same account as it reads
// once the site has started, and once it went live (sign-up's own siteStarted and wentLive,
// the calls the journey's conductor makes).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { root, openBrowser, shot, serveHandler, writeJson, WORK } from './lib.js';
import { CLIENT } from './client.js';
import worker from '../../signup/src/worker.js';
import { siteStarted, wentLive } from '../../signup/src/app.js';
import { createStandIn } from '../../signup/stand-in/stripe.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';

const schemaOf = (folder) => fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');
const webhookSecret = `standin-signing-${crypto.randomBytes(18).toString('hex')}`;
const stripe = createStandIn({ webhookSecret });
const stripeOrigin = await stripe.start();
const db = d1Standin();
await db.exec(schemaOf(path.join(root, 'signup', 'migrations')));
const env = { DB: db, STRIPE_MODE: 'stand-in', STRIPE_API_BASE: stripeOrigin, STRIPE_PAGES_ORIGIN: stripeOrigin, STRIPE_SECRET_KEY: `standin-not-a-key-${crypto.randomBytes(6).toString('hex')}`, STRIPE_WEBHOOK_SECRET: webhookSecret, MAILER: 'stand-in', DEV_TOOLS: 'on' };
const served = await serveHandler((request) => worker.fetch(request, env));
env.PUBLIC_ORIGIN = served.origin;
stripe.setReceiver(`${served.origin}/stripe/webhook`);
const { browser, page, problems } = await openBrowser();
const how = 'Sign-up as built, run in Node on a stand-in database, paid on the stand-in for Stripe: test mode, no card, no money.';
try {
  await page.goto(`${served.origin}/`);
  await shot(page, '01-plans.png', { full: true, maxHeight: 1700, step: 'signup', how });
  await page.locator('a[href^="/sign-up?tier=team"]').first().click();
  await page.fill('#email', CLIENT.email);
  await page.fill('#company', CLIENT.company);
  await shot(page, '02-sign-up-form.png', { full: true, maxHeight: 1700, step: 'signup', how });
  await page.getByRole('button', { name: /Go to payment/ }).click();
  await page.waitForURL(`${stripeOrigin}/c/pay/**`);
  await shot(page, '03-payment-stand-in.png', { full: true, maxHeight: 1500, step: 'signup', how });
  await page.getByRole('button', { name: 'Pay with a card that works' }).click();
  await page.waitForURL(`${served.origin}/sign-up/done**`);
  await shot(page, '04-paid.png', { full: true, maxHeight: 1300, step: 'signup', how });
  await page.goto(`${served.origin}/dev/outbox`);
  // The sign-in link in the mail opens the account: it goes in no picture.
  await page.addStyleTag({ content: 'a[href*="/sign-in/link"]{filter:blur(5px)}' });
  await shot(page, '05-welcome-mail.png', { full: true, maxHeight: 1500, step: 'signup', how: 'The stand-in mailbox: what the welcome mail would say. No mail service is chosen yet.' });
  await page.locator('a[href*="/sign-in/link?t="]').first().click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`${served.origin}/account`);
  await shot(page, '06-account-not-started.png', { full: true, maxHeight: 1700, step: 'signup', how });
  const account = await db.prepare('SELECT * FROM accounts WHERE email = ?').bind(CLIENT.email).first();
  const site = await db.prepare('SELECT * FROM sites WHERE account_id = ?').bind(account.id).first();
  await siteStarted(env, site.id);
  await page.reload();
  await shot(page, '07-account-in-progress.png', { full: true, maxHeight: 1700, step: 'signup', how: 'The same account once its brief has opened (sign-up\'s own call, as the journey makes it).' });
  const live = await wentLive(env, site.id);
  await page.reload();
  await shot(page, '50-account-live.png', { full: true, maxHeight: 1700, step: 'live', how: 'The same account after sign-up\'s go-live call: the stand-in for Stripe ends the waiting period and bills the first month. Made in this same run, ahead of the steps between.' });
  const sub = stripe.view.subscription(account.stripe_subscription_id);
  writeJson(path.join(WORK, 'signup.json'), { account: { company: account.company, tier: account.tier ?? null, paid_at_signup_cents: account.paid_at_signup_cents }, site_state_after: (await db.prepare('SELECT state FROM sites WHERE id = ?').bind(site.id).first()).state, went_live: live, subscription_status: sub.status, latest_invoice: stripe.view.invoice(sub.latest_invoice)?.amount_paid });
  console.log('sign-up: done', account.paid_at_signup_cents, sub.status);
} finally {
  if (problems.length) console.log('browser problems:', problems);
  await browser.close();
  await served.close();
  await stripe.stop();
}
