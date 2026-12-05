// The link between a published site and the lead store.
//
// A site's form function keeps an enquiry only if two things reach it at
// Cloudflare: a link to the lead store's Worker (a service binding), and the
// site's own write token for that store (a secret). The publisher names the
// first in every version it uploads but a draft's, and has Cloudflare carry
// the second over from the version before. In "publish", "live" and "back" it never holds the
// token: they cannot send one, read one or print one. They only learn whether
// there was one to carry: from Cloudflare's refusal, or from the bindings that
// its yes lists for the new version, by name and type. (One step does hold a
// token, for the length of one run and in one call: store-token.js, which
// sets a new site's first one. Nothing in this file is part of it.)
//
// Everything the publisher takes for granted about Cloudflare on this point is
// in this file. Each line below says where it was read, or that it was not:
//
//   READ      in Cloudflare's own published code or text, named with it
//   ASSUMED   read nowhere; a real run must show it. The readme lists these
//             under "what only a real run can show"
//
// Cloudflare's API reference itself was not read for this: its site was out
// of reach when this was written. What stood in for it:
//   - the types of Cloudflare's own SDK, generated from the same API
//     description (npm package "cloudflare" 7.5.0, resources/workers/beta/
//     workers/versions.d.ts)
//   - the code of Cloudflare's own command-line tool (npm package "wrangler"
//     4.171.0)
//   - the page /workers/observability/errors/, through Cloudflare's
//     documentation search, which returns pieces of a page

import { CloudflareError } from './cloudflare-client.js';

// The two names the form function reads from its env. They are its names,
// not ours to choose: core/foundation/forms/lead-handler.js reads
// env.LEAD_STORE and env.LEAD_STORE_TOKEN, and a test at the top of the
// repository keeps the two files the same.
export const LEAD_STORE_BINDING = 'LEAD_STORE';
export const LEAD_STORE_TOKEN_BINDING = 'LEAD_STORE_TOKEN';

// READ, errors page: "If an inherit binding cannot be resolved, the upload
// fails with error 10057." For the call the publisher uses (the beta Workers
// API's versions), the page lists when: "The version does not exist" and "The
// version has no binding with the inherited name." The command-line tool
// reads the same number, and expects one error for each binding that failed.
// ASSUMED: that this refusal comes with a 4xx status and creates nothing.
export const INHERIT_REFUSED = 10057;

// A Worker's name, as a service binding names it. The workers.dev page:
// names "Must be 63 characters or less" and "cannot begin or end with a dash".
export const SERVICE_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The link to the lead store's Worker.
// READ, SDK types: a service binding is { name, service, type: 'service' },
// "service: Name of Worker to bind to", with "entrypoint" and "environment"
// optional. Neither is sent: the lead store answers on its default export.
// ASSUMED: that the call refuses a version whose service is not on the
// account. The publisher does not rest on it: publish() looks first.
export function serviceLink(leadStore) {
  return { type: 'service', name: LEAD_STORE_BINDING, service: leadStore.service };
}

// The token, carried over from the version before, never sent.
// READ, SDK types: an inherit binding is { name, type: 'inherit' }, with
// "version_id: Identifier for the version to inherit the binding from. This
// can be a version ID, or the literal "latest" to inherit from the most
// recently uploaded version, which may not be the deployed version. Defaults
// to "latest"." The literal is sent in so many words.
// "The most recently uploaded" is the one that counts here: a secret set
// with Cloudflare's own tool makes a new version, which is the latest from
// then on and is not live (see the readme, "The first publish").
// READ, SDK types: "Reads omit secret values", and "To copy a version ... use
// inherit bindings for secrets": this is the way Cloudflare means a secret to
// travel from one version to the next.
export function carriedToken() {
  return { type: 'inherit', name: LEAD_STORE_TOKEN_BINDING, version_id: 'latest' };
}

// What a version's upload says about the lead store, beside its files
// binding. carryToken: whether to ask Cloudflare to carry the token over.
//
// link: whether the version names the link to the store. A draft does not
// (false): it goes up to be looked at on a public address, and a form on
// that address must not reach the real store. The form function then finds
// no store in its env, tells the visitor to write directly, and keeps
// nothing (core/foundation/forms/lead-handler.js: "no lead store is set").
// A draft still asks for the token to be carried over, since Cloudflare
// carries it from the most recently uploaded version to the next: a draft
// that did not hold it would leave the version published after it without
// one. Held with no link, the token opens nothing: the store has no public
// address, and the script reaches it by the link alone.
export function leadStoreBindings(leadStore, { carryToken, link = true }) {
  if (!leadStore) return [];
  return [...(link ? [serviceLink(leadStore)] : []), ...(carryToken ? [carriedToken()] : [])];
}

// Whether a refusal of "create a version" says: there was no token to carry
// over. Only that one number counts, and only on a refusal that is certain;
// any other refusal is passed on as it is. The publisher asks to inherit one
// binding only, so the number can mean no other.
export function noTokenToCarry(error) {
  return (
    error instanceof CloudflareError &&
    error.status !== null &&
    error.status >= 400 &&
    error.status < 500 &&
    error.codes.includes(INHERIT_REFUSED)
  );
}

// How an upload stands to the token, as the record notes it.
//
//   carried        Cloudflare took the version with the token asked for, and
//                  its answer lists the token among the version's bindings
//   not set        the version has none: Cloudflare refused to carry one over
//                  (error 10057), or took the version and its answer lists
//                  the bindings without the token
//   not confirmed  Cloudflare took the version with the token asked for, and
//                  its answer does not show whether the version has it
//
// Only "carried" lets a version go live without being told to.
export const TOKEN_CARRIED = 'carried';
export const TOKEN_NOT_SET = 'not set';
export const TOKEN_NOT_CONFIRMED = 'not confirmed';

// What Cloudflare's answer to "create a version" shows of the token, for a
// version that was asked for with the token carried over.
//
// ASSUMED: that a missing token is refused with error 10057 (above). Nobody
// here has seen the real call answer, so the publisher does not take a "yes"
// for "carried": it reads the bindings that the answer lists for the new
// version. If Cloudflare made the version and left the token out without a
// refusal, the list shows it, and the copy is noted as "not set".
// READ, SDK types: a version, as the API describes it, has its bindings, and
// "Reads omit secret values": a secret is listed by name and type, with no
// text. ASSUMED: that the answer to the creating call is such a description
// and lists them, and lists a carried secret under its own type (secret_text)
// and not as the "inherit" that was sent. Where it does not, the answer is "not confirmed",
// and "live" stops as for a version without a token.
//
// bindings: the list from the answer, each entry cut down to name and type
// (cloudflare-client.js), or null when the answer held no list.
export function tokenShownIn(bindings) {
  if (!Array.isArray(bindings)) return TOKEN_NOT_CONFIRMED;
  const named = bindings.filter((binding) => binding?.name === LEAD_STORE_TOKEN_BINDING);
  if (named.length === 0) return TOKEN_NOT_SET;
  // A value that a script reads as text: a secret, or plain text.
  return named.every((binding) => binding.type === 'secret_text' || binding.type === 'plain_text') ? TOKEN_CARRIED : TOKEN_NOT_CONFIRMED;
}

// A copy that the record noted as "carried" before the publisher read the
// bindings of Cloudflare's answer was noted so on a bare yes. Such a copy has
// no place among the record's uploads (order), which every copy since has.
// Nobody looked whether it has the token, so it counts as "not confirmed",
// and the record says so from its next write on. Answers the record.
export function distrustOldCarried(data) {
  for (const version of data.versions ?? []) {
    for (const copy of version.cloudflare ?? []) {
      if (copy.leadStoreToken === TOKEN_CARRIED && copy.order === undefined) copy.leadStoreToken = TOKEN_NOT_CONFIRMED;
    }
  }
  return data;
}

// The lead store part of a site's settings: { "service": "<Worker name>" }.
export function checkLeadStore(raw, { workerName, hasHandler }) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Settings: "leadStore" must be an object like { "service": "lead-store" }');
  }
  for (const name of Object.keys(raw)) {
    if (name !== 'service') throw new Error(`Settings: unknown field "leadStore.${name}"`);
  }
  if (typeof raw.service !== 'string' || !SERVICE_NAME.test(raw.service)) {
    throw new Error('Settings: "leadStore.service" must be the name of the lead store\'s Worker: lower-case letters, digits and "-", at most 63 characters');
  }
  if (raw.service === workerName) {
    throw new Error('Settings: "leadStore.service" names this site\'s own Worker. The lead store is another Worker, shared by all sites');
  }
  if (!hasHandler) {
    throw new Error('Settings: "leadStore" needs a "handler". The built-in script takes no form, so it has no use for a lead store');
  }
  return { service: raw.service };
}
