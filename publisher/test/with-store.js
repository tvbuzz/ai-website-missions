// What the test files about the lead store share: a stand-in for the store,
// the sample settings that name it, and a fake Cloudflare with the store on
// the account. Nothing here reaches past this machine.

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, localOnlyFetch, SAMPLE_DIR, DOMAIN } from './helpers.js';
import { checkSettings } from '../src/index.js';

export const STORE = 'lead-store';
export const WITH_STORE = join(SAMPLE_DIR, 'with-lead-store.settings.json');
export const NAME = 'site-sample-site';
export const ASSETS = { type: 'assets', name: 'ASSETS' };
export const LINK = { type: 'service', name: 'LEAD_STORE', service: STORE };
export const CARRY = { type: 'inherit', name: 'LEAD_STORE_TOKEN', version_id: 'latest' };

// A made-up token of the store's, new on every run. It opens nothing anywhere.
export const madeUpToken = () => `made-up-store-token-${randomBytes(18).toString('base64url')}`;

// A stand-in for the lead store. Like the real one it reads the site from the
// token alone, and keeps nothing for a token it does not know.
export function standInStore() {
  const sites = new Map();
  const kept = [];
  const refused = [];
  return {
    issue(site) {
      const token = madeUpToken();
      sites.set(token, site);
      return token;
    },
    handler: async (request) => {
      const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
      const site = sites.get(token);
      if (!site) {
        refused.push(new URL(request.url).pathname);
        return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      }
      kept.push({ site, lead: await request.json() });
      return Response.json({ ok: true }, { status: 201 });
    },
    of: (site) => kept.filter((entry) => entry.site === site).map((entry) => entry.lead),
    all: () => kept,
    refused,
  };
}

export async function storeSettings(overrides = {}) {
  const raw = { ...JSON.parse(await readFile(WITH_STORE, 'utf8')), ...overrides };
  for (const name of Object.keys(raw)) if (raw[name] === undefined) delete raw[name];
  return checkSettings(raw, { baseDir: SAMPLE_DIR, env: {} });
}

// A fake Cloudflare that has a lead store on the account, and a publisher for
// the sample site whose settings name it. Everything that passes between the
// publisher and Cloudflare is kept in `wire`, both ways.
export async function setUpWithStore(t, { storeThere = true, settings: overrides = {} } = {}) {
  const made = await setUp(t);
  const store = standInStore();
  if (storeThere) made.fake.addWorker(STORE, { handler: store.handler });
  const settings = await storeSettings(overrides);
  const wire = [];
  const watched = (inner = localOnlyFetch) => async (input, init = {}) => {
    wire.push(String(input), JSON.stringify(init.headers ?? {}), init.body === undefined ? '' : Buffer.from(init.body).toString('latin1'));
    const response = await inner(input, init);
    wire.push(await response.clone().text());
    return response;
  };
  const connect = (other = {}) => made.connect({ settings, ...other, fetch: watched(other.fetch) });
  const publisher = connect();
  const submit = (base = DOMAIN, lead = { name: 'A Visitor', email: 'visitor@example.com' }) =>
    made.fake.siteFetch(`${base}/api/forms/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lead) });
  const bindingsOf = () => made.fake.inspect(NAME).versions.map((version) => version.bindings);
  return { ...made, settings, publisher, connect, store, wire, submit, bindingsOf };
}

export const SESSION = `POST /scripts/${NAME}/assets-upload-session 200`;
export const VERSION = (status) => `POST /workers/${NAME}/versions ${status}`;
export const WORKER = `GET /workers/${NAME} 200`;
export const LOOK_AT_STORE = `GET /workers/${STORE} 200`;
