// The link between a published site and the lead store.
//
// A site's form function keeps an enquiry only if two things reach it at
// Cloudflare: a link to the lead store's Worker (a service binding), and the
// site's own write token for that store (a secret). The publisher names the
// first in every version it uploads, and has Cloudflare carry the second over
// from the version before. It never holds the token: it cannot send one, read
// one or print one. It only learns, from Cloudflare's yes or no, whether there
// was one to carry.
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
// then on and is not live (see the readme, "The lead store's token").
// READ, SDK types: "Reads omit secret values", and "To copy a version ... use
// inherit bindings for secrets": this is the way Cloudflare means a secret to
// travel from one version to the next.
export function carriedToken() {
  return { type: 'inherit', name: LEAD_STORE_TOKEN_BINDING, version_id: 'latest' };
}

// What a version's upload says about the lead store, beside its files
// binding. carryToken: whether to ask Cloudflare to carry the token over.
export function leadStoreBindings(leadStore, { carryToken }) {
  if (!leadStore) return [];
  return carryToken ? [serviceLink(leadStore), carriedToken()] : [serviceLink(leadStore)];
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
export const TOKEN_CARRIED = 'carried';
export const TOKEN_NOT_SET = 'not set';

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
