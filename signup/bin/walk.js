#!/usr/bin/env node
// Walks the client's way in a real browser and keeps a picture of each step:
//
//   npm run walk -- <folder for the pictures>
//
// Needs Playwright with its Chromium, which is not installed by this module. It is the
// check that the tests cannot make: that a browser follows the redirect to the payment
// page under the page's own security rules, keeps the sign-in cookie, and shows pages a
// person can read. The made-up client is Mira Okafor of Northgate Advisory.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startLocal } from './local.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  console.error('Playwright is not installed here, so there is no browser to walk with. The tests do not need it.');
  process.exit(2);
}

const out = path.resolve(process.argv[2] || 'walk-pictures');
fs.mkdirSync(out, { recursive: true });
const EMAIL = 'mira.okafor@northgate-advisory.example';
const steps = [];
let pictures = 0;
const local = await startLocal({ port: 0, standInPort: 0, quiet: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });
const page = await context.newPage();
const problems = [];
page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
page.on('pageerror', (error) => problems.push(String(error)));

async function step(name, check) {
  const text = await page.locator('body').innerText();
  const ok = check(text);
  pictures += 1;
  const file = `${String(pictures).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: path.join(out, file), fullPage: true });
  steps.push({ name, ok, file, at: new URL(page.url()).pathname });
  if (!ok) throw new Error(`step "${name}" did not show what it should, at ${page.url()}`);
}

let failed = null;
try {
  await page.goto(`${local.origin}/`);
  await step('sales-page', (t) => ['Solo', 'Team', 'Firm', '$2,900', '$5,900', '$9,900'].every((x) => t.includes(x)));

  await page.locator('a[href^="/sign-up?tier=team"]').first().click();
  await page.fill('#email', EMAIL);
  await page.fill('#company', 'Northgate Advisory');
  await step('sign-up', (t) => t.includes('$5,900 today'));

  await page.getByRole('button', { name: /Go to payment/ }).click();
  await page.waitForURL(`${local.stripeOrigin}/c/pay/**`);
  await step('payment-page-stand-in', (t) => t.includes('STAND-IN for Stripe') && t.includes('Pay $5,900 today'));

  // The client closes the payment page without paying, and comes back.
  await page.getByRole('link', { name: 'Back, without paying' }).click();
  await step('left-without-paying', (t) => t.includes('Nothing was charged'));
  await page.getByRole('button', { name: 'Back to the payment page' }).click();
  await page.waitForURL(`${local.stripeOrigin}/c/pay/**`);

  await page.getByRole('button', { name: 'Pay with a card that works' }).click();
  await page.waitForURL(`${local.origin}/sign-up/done**`);
  await step('paid', (t) => t.includes('Your account is open'));

  await page.goto(`${local.origin}/dev/outbox`);
  await step('mail-stand-in', (t) => t.includes(EMAIL) && t.includes('/sign-in/link?t='));

  await page.locator('a[href*="/sign-in/link?t="]').first().click();
  await step('sign-in-link', (t) => t.includes('Press the button to sign in'));
  const linkAddress = page.url();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`${local.origin}/account`);
  await step('account', (t) => t.includes(EMAIL) && t.includes('Not started yet') && t.includes('Starts the day your site goes live'));

  await page.getByRole('button', { name: 'Open the billing page' }).click();
  await page.waitForURL(`${local.stripeOrigin}/p/session/**`);
  await step('billing-page-stand-in', (t) => t.includes('Billing') && t.includes('trialing'));
  await page.getByRole('link', { name: 'Back' }).click();
  await page.waitForURL(`${local.origin}/account`);

  // The same link a second time, in a second browser.
  const other = await browser.newContext();
  const second = await other.newPage();
  const again = await second.goto(linkAddress);
  steps.push({ name: 'the-link-a-second-time', ok: again.status() === 410, file: null, at: '/sign-in/link' });
  await other.close();

  // After reloading, still signed in: the browser kept the cookie.
  await page.reload();
  await step('still-signed-in', (t) => t.includes(EMAIL));

  const rows = async (table) => (await local.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n;
  const site = await local.db.prepare('SELECT state FROM sites').first();
  steps.push({ name: `database: ${await rows('accounts')} account, ${await rows('sites')} site record (${site.state}), ${await rows('outbox')} mail`, ok: (await rows('accounts')) === 1 && (await rows('sites')) === 1 && site.state === 'empty', file: null, at: '' });
} catch (error) {
  failed = error;
} finally {
  await browser.close();
  await local.stop();
}

for (const s of steps) console.log(`${s.ok ? 'ok ' : 'NOT OK'}  ${s.name}${s.file ? `  (${s.file})` : ''}`);
if (problems.length) console.log(`The browser reported ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
if (failed) console.log(`Stopped: ${failed.message}`);
console.log(`Pictures in ${out}`);
process.exit(failed || problems.length || steps.some((s) => !s.ok) ? 1 : 0);
