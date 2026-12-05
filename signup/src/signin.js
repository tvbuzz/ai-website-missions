// Sign-in by a link sent to the client's email. There is no password.
//
// A link is: single use, valid for a few minutes, and bound to the address that paid.
//   - Only the SHA-256 of the link's secret is kept, so the database cannot sign anyone in.
//   - A link is only ever written for an account, and an account's address is the one
//     Stripe reports for the payment. Nobody can ask for a link to another address.
//   - It is redeemed by one UPDATE that succeeds once. Opening the link shows a button
//     and redeems nothing, since mail scanners open every link in a mail before its
//     reader does, and would use the link up.
import { randomToken, readCookie, sha256Hex } from './util.js';
import { signInMail, welcomeMail } from './mail.js';

// Our own address comes from the setting PUBLIC_ORIGIN and from nowhere else: never from
// the request, whose Host anyone can write. Without it no link is written, in any mode:
// a link built on a stranger's host would hand them the client's secret.
export const canWriteLinks = (ctx) => typeof ctx.origin === 'string' && /^https?:\/\/[^/]+$/.test(ctx.origin);

async function makeLink(ctx, account) {
  // The last door: whichever way led here, no row and no link without our own address.
  if (!canWriteLinks(ctx)) throw new Error('PUBLIC_ORIGIN is not set to a plain address: no sign-in link is written');
  const secret = randomToken(32);
  const now = ctx.now();
  await ctx.db.prepare('INSERT INTO signin_links (token_hash, account_id, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256Hex(secret), account.id, account.email, now, now + ctx.settings.sign_in.link_valid_seconds).run();
  return `${ctx.origin}/sign-in/link?t=${secret}`;
}

// After the payment: one mail with the first sign-in link. The UPDATE is the claim, so
// two deliveries of the same payment send one mail between them.
export async function sendWelcome(ctx, account) {
  if (!account || account.welcome_mail_at) return false;
  if (!ctx.mailer) { ctx.log({ mail: 'no mailer is set, welcome not sent', account: account.id }); return false; }
  if (!canWriteLinks(ctx)) { ctx.log({ mail: 'PUBLIC_ORIGIN is not set to a plain address, so no sign-in link is written: welcome not sent', account: account.id }); return false; }
  const now = ctx.now();
  const claim = await ctx.db.prepare('UPDATE accounts SET welcome_mail_at = ? WHERE id = ? AND welcome_mail_at IS NULL').bind(now, account.id).run();
  if (claim.meta.changes !== 1) return false;
  try {
    const link = await makeLink(ctx, account);
    await ctx.mailer.send(welcomeMail(ctx.settings, account, link));
    return true;
  } catch (error) {
    // Give the claim back, so the next delivery or the client's own request tries again.
    await ctx.db.prepare('UPDATE accounts SET welcome_mail_at = NULL WHERE id = ? AND welcome_mail_at = ?').bind(account.id, now).run();
    ctx.log({ mail: 'welcome failed', account: account.id, error: error?.name || 'error' });
    return false;
  }
}

// Someone typed an address into the sign-in form. Whatever happens here, the page that
// follows says the same thing, so the form tells nobody who is a client.
export async function requestLink(ctx, email) {
  if (!email || !ctx.mailer) return;
  if (!canWriteLinks(ctx)) { ctx.log({ sign_in: 'PUBLIC_ORIGIN is not set to a plain address, so no sign-in link is written' }); return; }
  const account = await ctx.db.prepare('SELECT * FROM accounts WHERE email = ?').bind(email).first();
  if (!account) return;
  const now = ctx.now();
  const recent = await ctx.db.prepare('SELECT COUNT(*) AS n FROM signin_links WHERE account_id = ? AND created_at > ?')
    .bind(account.id, now - ctx.settings.sign_in.link_valid_seconds).first();
  if (recent.n >= ctx.settings.sign_in.links_at_most) { ctx.log({ sign_in: 'too many links asked for', account: account.id }); return; }
  try {
    const link = await makeLink(ctx, account);
    await ctx.mailer.send(signInMail(ctx.settings, account, link));
  } catch (error) {
    ctx.log({ mail: 'sign-in link failed', account: account.id, error: error?.name || 'error' });
  }
}

// Is this secret a link that could still be used? Changes nothing.
export async function linkIsOpen(ctx, secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(secret)) return false;
  const row = await ctx.db.prepare('SELECT 1 AS ok FROM signin_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
    .bind(await sha256Hex(secret), ctx.now()).first();
  return Boolean(row);
}

// Uses a link up and signs its browser in. Returns the cookie's value, or null.
export async function redeemLink(ctx, secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(secret)) return null;
  const now = ctx.now();
  // One statement: of any number of tries at the same moment, one gets the row back.
  const link = await ctx.db.prepare('UPDATE signin_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING account_id, email')
    .bind(now, await sha256Hex(secret), now).first();
  if (!link) return null;
  // Bound to the address that paid: the link signs in the account it was written for,
  // and only while that account still has the address the link was sent to.
  const account = await ctx.db.prepare('SELECT id, email FROM accounts WHERE id = ?').bind(link.account_id).first();
  if (!account || account.email !== link.email) { ctx.log({ sign_in: 'link for another address refused', account: link.account_id }); return null; }

  const cookie = randomToken(32);
  await ctx.db.batch([
    ctx.db.prepare('INSERT INTO sessions (id_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(cookie), account.id, now, now + ctx.settings.sign_in.stays_signed_in_seconds),
    // Any other link still open for this account is spent with this one.
    ctx.db.prepare('UPDATE signin_links SET used_at = ? WHERE account_id = ? AND used_at IS NULL').bind(now, account.id),
  ]);
  return cookie;
}

// The cookie. Over https it carries the __Host- prefix, which a browser accepts only
// with Secure, Path=/ and no Domain. Plain http happens on one's own machine only.
// `ctx.secure` is set where the context is made; a caller that gives only our address
// is read by that address.
const overHttps = (ctx) => (typeof ctx.secure === 'boolean' ? ctx.secure : String(ctx.origin || '').startsWith('https://'));
export function cookieName(ctx) { return overHttps(ctx) ? '__Host-aiws' : 'aiws_local'; }

export function sessionCookie(ctx, value, maxAge = ctx.settings.sign_in.stays_signed_in_seconds) {
  const secure = overHttps(ctx) ? '; Secure' : '';
  return `${cookieName(ctx)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export async function signedInAccount(ctx, request) {
  const cookie = readCookie(request, cookieName(ctx));
  if (!cookie || !/^[A-Za-z0-9_-]{40,64}$/.test(cookie)) return null;
  return ctx.db.prepare(`SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = sessions.account_id
      WHERE sessions.id_hash = ? AND sessions.expires_at > ?`).bind(await sha256Hex(cookie), ctx.now()).first();
}

export async function signOut(ctx, request) {
  const cookie = readCookie(request, cookieName(ctx));
  if (cookie) await ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256Hex(cookie)).run();
}
