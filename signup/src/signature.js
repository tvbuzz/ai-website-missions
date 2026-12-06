// Checks that a webhook really comes from Stripe.
//
// Written from Stripe's page "Receive Stripe events in your webhook endpoint", section
// "Verify webhook signatures manually", as read on 5 December 2026:
//   - the header `Stripe-Signature` holds comma-separated entries, a timestamp `t` and
//     one or more signatures `v1`. "Your integration must accept unknown entries and
//     must not depend on a fixed entry count or order."
//   - the signed text is the timestamp, the character ".", and "the unmodified HTTP
//     request body".
//   - "Compute an HMAC with the SHA-256 hash function", with the endpoint's signing
//     secret as the key, and compare it in constant time "to every v1 signature".
//   - "To prevent downgrade attacks, ignore signature schemes other than v1."
//   - "Our libraries have a default tolerance of 5 minutes between the timestamp and the
//     current time." A tolerance of 0 would switch the check off, so it is refused here.
//
// The tests hold this file against Stripe's own library, in both directions.
import { hmacSha256Hex, sameText } from './util.js';

export const TOLERANCE_SECONDS = 300;

// Returns { ok: true } or { ok: false, why } where `why` is for our log, never for the
// sender.
export async function checkSignature({ header, body, secrets, now, tolerance = TOLERANCE_SECONDS }) {
  if (!Number.isFinite(tolerance) || tolerance <= 0) return { ok: false, why: 'no tolerance set' };
  const usable = (secrets || []).filter((s) => typeof s === 'string' && s.length >= 8);
  if (usable.length === 0) return { ok: false, why: 'no signing secret is set' };
  if (typeof header !== 'string' || header.length === 0 || header.length > 4096) return { ok: false, why: 'no signature header' };

  let timestamp = null;
  const signatures = [];
  for (const entry of header.split(',')) {
    const eq = entry.indexOf('=');
    if (eq < 1) continue;
    const key = entry.slice(0, eq).trim();
    const value = entry.slice(eq + 1).trim();
    if (key === 't' && timestamp === null) timestamp = value;
    if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  if (timestamp === null || !/^\d{1,12}$/.test(timestamp)) return { ok: false, why: 'no timestamp' };
  if (signatures.length === 0) return { ok: false, why: 'no v1 signature' };

  let matched = false;
  for (const secret of usable) {
    const expected = await hmacSha256Hex(secret, `${timestamp}.${body}`);
    for (const given of signatures) {
      if (sameText(expected, given)) matched = true;
    }
  }
  if (!matched) return { ok: false, why: 'signature does not match' };

  // Only after the signature holds is the timestamp worth reading. Stripe signs each
  // delivery afresh, so an old timestamp is a replay, and one from the future is a
  // clock that cannot be trusted.
  const age = now - Number(timestamp);
  if (age > tolerance) return { ok: false, why: 'timestamp too old' };
  if (age < -tolerance) return { ok: false, why: 'timestamp in the future' };
  return { ok: true };
}
