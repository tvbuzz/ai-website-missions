// The one place that talks to Cloudflare.
//
// Every call is first written down as a plain description (step, method,
// address, which token, body) and only then handed to a transport. The real
// transport adds the key and sends it; the dry-run transport sends nothing.
// The key never enters a description: a description says only which token a
// call carries.
//
// The calls, in the order of a first publish. The readme lists what each was
// written from, with its date: a page of Cloudflare's documentation for the
// first ten, and for the last two no page at all.
//
//   getWorker           GET   /workers/workers/{name}                        Workers (beta)
//   createWorker        POST  /workers/workers                               Workers (beta)
//   setSubdomain        POST  /workers/scripts/{name}/subdomain              Script subdomain
//   workerIsThere       GET   /workers/workers/{name}                        Workers (beta); the lead store, if named
//   startUploadSession  POST  /workers/scripts/{name}/assets-upload-session  Direct upload guide
//   uploadFiles         POST  /workers/assets/upload?base64=true             Direct upload guide
//   createVersion       POST  /workers/workers/{name}/versions               Workers (beta), versions
//   versionExists       GET   /workers/workers/{name}/versions/{id}          Workers (beta), versions
//   createDeployment    POST  /workers/scripts/{name}/deployments            Deployments
//   currentDeployment   GET   /workers/scripts/{name}/deployments            Deployments
//
// And two that only the step in store-token.js makes, which sets a new
// site's token for the lead store. Both name the Worker by its id, not its
// name, so that the secret can reach no Worker but the one in the record:
//
//   setSecret           PATCH /workers/workers/{id}/versions/latest          the code of Cloudflare's own tool, which names the Worker by name
//   listVersions        GET   /workers/workers/{id}/versions                 the types of Cloudflare's SDK
//
// And two with which the same step finds and writes the lead store's own
// database, so that the store needs no address for its admin interface
// (lead-store-database.js):
//
//   versionBindings     GET   /workers/workers/{store}/versions/{id}         the types of Cloudflare's SDK
//   queryDatabase       POST  /d1/database/{id}/query                        the types of Cloudflare's SDK
//
// And five with which attachHosts, at go-live, routes the site's host names to
// its Worker and sends every host but the canonical one on to it. The first
// two are ASSUMED (the API reference of Custom Domains could not be read); the
// last three were read in Cloudflare's pages on 7 December 2026. These three
// are under /zones, not under the account:
//
//   attachDomain        PUT   /workers/domains                               ASSUMED: the pages on Custom Domains, not the reference
//   listDomains         GET   /workers/domains                               ASSUMED, as above
//   zoneOf              GET   /zones?name=&account.id=                       List Zones
//   redirectRules       GET   /zones/{zone}/rulesets/phases/http_request_dynamic_redirect/entrypoint   Rulesets API
//   setRedirectRules    PUT   the same                                       Rulesets API; Single Redirects

import { randomBytes } from 'node:crypto';
import { encodeMultipart } from './multipart.js';
import { scrub, scrubDeep, cutByBlanking, readKey, TOKEN_VARIABLE } from './redact.js';

export const REAL_API_BASE = 'https://api.cloudflare.com/client/v4';

// The only places a key may travel to: Cloudflare's interface, or this machine
// (the tests' local fake). The rule is the module's, not only the command
// line's, so code that calls the module with another address is refused too.
export function keyMayGoTo(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:' && parsed.hostname === 'api.cloudflare.com' && parsed.port === '') return true;
  return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
}

export class CloudflareError extends Error {
  constructor(message, { status = null, codes = [], step = null } = {}) {
    super(message);
    this.name = 'CloudflareError';
    this.status = status;
    this.codes = codes;
    this.step = step;
  }
}

export function createCloudflareClient({ accountId, apiBase = REAL_API_BASE, transport, boundary = defaultBoundary }) {
  const account = `${apiBase}/accounts/${encodeURIComponent(accountId)}`;
  const script = (name) => `${account}/workers/scripts/${encodeURIComponent(name)}`;
  const worker = (name) => `${account}/workers/workers/${encodeURIComponent(name)}`;

  async function call(description) {
    const answer = await transport(description);
    const body = answer.json;
    const allowed = (description.allow ?? []).includes(answer.status);
    const failed = answer.status < 200 || answer.status > 299 || !body || body.success !== true;
    if (failed && !allowed) {
      const errors = Array.isArray(body?.errors) ? body.errors : [];
      const text = errors.map((error) => `${error?.code ?? '?'}: ${error?.message ?? ''}`).join('; ') || 'no reason given';
      throw new CloudflareError(`Cloudflare refused "${description.step}" (HTTP ${answer.status}): ${text}`, {
        status: answer.status,
        codes: errors.map((error) => error?.code),
        step: description.step,
      });
    }
    return { status: answer.status, result: failed ? null : (body.result ?? null) };
  }

  const json = (value) => ({ contentType: 'application/json', body: JSON.stringify(value) });

  // A value that the next call sends on, or that the record keeps to tell one
  // thing from another, is of use only whole. The key is blanked from every
  // answer before it gets here; if that took a piece out of such a value, the
  // run stops at this call and says why, in place of failing at a later one
  // with a damaged token or id.
  function whole(value, what, step) {
    if (!cutByBlanking(value)) return value;
    throw new CloudflareError(
      `Cloudflare's answer to "${step}" has the key, or 16 or more characters of it in a row, inside ${what}. ` +
        `The publisher blanks the key wherever it turns up, so ${what} came out with a piece missing, and it stopped here: nothing was saved from this answer or sent on.`,
      { step },
    );
  }

  const client = {
    // "Get details about a specific Worker." The identifier "can be ID or
    // name". Answers null when there is none. That a missing Worker answers
    // 404 is not on the page; any other refusal is passed on as an error.
    async getWorker(name) {
      const { status, result } = await call({
        step: 'look up the Worker',
        method: 'GET',
        url: worker(name),
        token: 'api',
        allow: [404],
        retry: true,
      });
      if (status === 404) return null;
      if (result) whole(result.id, "the Worker's id", 'look up the Worker');
      // Printed for a person to open, once the site is live.
      if (result) whole(result.subdomain?.url, "the Worker's own address", 'look up the Worker');
      return result;
    },

    // "Create a new Worker." Only the name is required, and no code goes with
    // it, so nothing is live: deployed_on is "null if the Worker has never
    // been deployed". Both address switches are sent in so many words, since
    // the page states no default for either: the workers.dev address is off
    // unless the settings ask for it, and version addresses are as asked.
    async createWorker(name, { previews, workersDev = false }) {
      const body = { name, subdomain: { enabled: workersDev, previews_enabled: previews } };
      const { result } = await call({
        step: 'create the Worker',
        method: 'POST',
        url: `${account}/workers/workers`,
        token: 'api',
        ...json(body),
        show: body,
        retry: false,
      });
      if (result) whole(result.id, "the Worker's id", 'create the Worker');
      if (result) whole(result.subdomain?.url, "the Worker's own address", 'create the Worker');
      return result ?? {};
    },

    // "Enable or disable a Worker script on the workers.dev subdomain."
    // enabled is required; previews_enabled is "Whether the Worker's Preview
    // URLs should be available on the workers.dev subdomain."
    async setSubdomain(name, { enabled, previews }) {
      const body = { enabled, previews_enabled: previews };
      const { result } = await call({
        step: "set the Worker's addresses",
        method: 'POST',
        url: `${script(name)}/subdomain`,
        token: 'api',
        ...json(body),
        show: body,
        retry: true,
      });
      return result ?? {};
    },

    // The two address switches of a Worker, as its answer gives them.
    // "subdomain" is "Present whenever the account owns a workers.dev
    // subdomain"; without one there is nothing to switch. Each switch is true,
    // false, or null when the answer does not say: the publisher never takes
    // a missing value for "off".
    addressesOf(found) {
      const now = found?.subdomain && typeof found.subdomain === 'object' ? found.subdomain : null;
      const flag = (value) => (typeof value === 'boolean' ? value : null);
      return {
        hasSubdomain: now !== null,
        workersDev: flag(now?.enabled),
        previews: flag(now?.previews_enabled),
        url: typeof now?.url === 'string' ? now.url : null,
      };
    },

    // Switches on an address that the settings ask for and the Worker lacks.
    // It never switches one off: the call needs both values, so the one that
    // is not asked for is sent back exactly as it was read. If the answer did
    // not say how a switch stands, nothing is sent and the run stops, since a
    // guess could switch a live address off.
    async switchOnAddresses(name, found, { previews, workersDev }) {
      const now = client.addressesOf(found);
      const needs = (previews && now.previews !== true) || (workersDev && now.workersDev !== true);
      if (!needs) {
        return { previews: now.previews === true, workersDev: now.workersDev === true, workersDevUrl: now.workersDev === true ? now.url : null, changed: false };
      }
      if (now.previews === null || now.workersDev === null) {
        throw new CloudflareError(
          `Cloudflare's answer for the Worker "${name}" does not say whether its two addresses are on or off, so the publisher changed nothing. ` +
            'Switch the address on in the dashboard, or take it out of the settings.',
          { step: "set the Worker's addresses" },
        );
      }
      const next = { enabled: now.workersDev || workersDev, previews: now.previews || previews };
      await client.setSubdomain(name, next);
      return { previews: next.previews, workersDev: next.enabled, workersDevUrl: next.enabled ? now.url : null, changed: true };
    },

    // Whether a Worker of this name is on the account. For the lead store that
    // a site's settings name: a look at a Worker that is not the site's own.
    // Nothing of the answer is kept, and nothing is ever sent to that Worker.
    async workerIsThere(name) {
      const { status } = await call({
        step: 'look up the lead store',
        method: 'GET',
        url: worker(name),
        token: 'api',
        allow: [404],
        retry: true,
      });
      return status !== 404;
    },

    // Phase 1. Answers { jwt, buckets }.
    async startUploadSession(name, manifest) {
      const { result } = await call({
        step: 'register the file list',
        method: 'POST',
        url: `${script(name)}/assets-upload-session`,
        token: 'api',
        ...json({ manifest }),
        show: { manifest },
        retry: true,
      });
      if (typeof result?.jwt !== 'string' || !Array.isArray(result.buckets)) {
        throw new CloudflareError('Cloudflare took the file list but returned no upload token or no buckets', {
          step: 'register the file list',
        });
      }
      whole(result.jwt, 'the upload token', 'register the file list');
      for (const bucket of result.buckets) {
        for (const hash of Array.isArray(bucket) ? bucket : []) whole(hash, 'the hash of a file to send', 'register the file list');
      }
      return { jwt: result.jwt, buckets: result.buckets };
    },

    // Phase 2, once per bucket. Each file is one form field, named by its
    // hash, holding the file's bytes as base64 text, with the file's content
    // type on the part: "The provided Content-Type header of each file part
    // will be attached when eventually serving the file." Answers { jwt } when
    // the last file is in: "a status code of 201 will be returned, with the
    // jwt field present". What comes back before that is not on the page, so
    // anything without a jwt counts as "more to send".
    async uploadFiles(uploadToken, parts) {
      const form = encodeMultipart(
        parts.map((part) => ({ name: part.hash, filename: part.hash, contentType: part.contentType, body: part.base64 })),
        boundary(),
      );
      const { result } = await call({
        step: 'upload files',
        method: 'POST',
        url: `${account}/workers/assets/upload?base64=true`,
        token: 'upload',
        // The upload token travels in the header of this call. It is blanked
        // from the text of a refusal, and never from an answer that succeeds:
        // the last of those carries the completion token, which begins like it.
        tokenValue: uploadToken,
        contentType: form.contentType,
        body: form.body,
        show: {
          files: parts.map((part) => ({ field: part.hash, path: part.path, contentType: part.contentType, base64Characters: part.base64.length })),
        },
        retry: true,
      });
      return { jwt: typeof result?.jwt === 'string' ? whole(result.jwt, 'the completion token', 'upload files') : null };
    },

    // Phase 3. "Create a new version for a Worker." deploy is "If true, a
    // deployment will be created that sends 100% of traffic to the new
    // version"; the page states no default, so false is sent in so many words.
    async createVersion(name, body) {
      const { result } = await call({
        step: 'create a version',
        method: 'POST',
        url: `${worker(name)}/versions?deploy=false`,
        token: 'api',
        ...json(body),
        // The completion token is in the body: a refusal that repeats it is blanked.
        hide: [body.assets?.jwt],
        show: {
          ...body,
          assets: { ...body.assets, jwt: '<completion token>' },
          modules: body.modules.map((module) => ({
            name: module.name,
            content_type: module.content_type,
            content_base64: `<${module.content_base64.length} characters of base64>`,
          })),
        },
        retry: false,
      });
      if (typeof result?.id !== 'string') {
        throw new CloudflareError('Cloudflare created a version but returned no id for it', { step: 'create a version' });
      }
      whole(result.id, "the version's id", 'create a version');
      const urls = Array.isArray(result.urls) ? result.urls : [];
      for (const url of urls) whole(url, "the version's address", 'create a version');
      // The bindings that the answer lists for the new version, each cut down
      // to its name and its type: null when the answer holds no list. "Reads
      // omit secret values"; whatever else an entry holds goes no further
      // than this line.
      const bindings = Array.isArray(result.bindings)
        ? result.bindings.map((binding) => ({ name: typeof binding?.name === 'string' ? binding.name : null, type: typeof binding?.type === 'string' ? binding.type : null }))
        : null;
      return { id: result.id, number: result.number ?? null, urls, bindings };
    },

    // "When a version is deleted: It no longer appears in the version list in
    // the dashboard or API." That a lookup of one then answers 404 is not on
    // the page; the publisher does not rest on it alone (see switchTo).
    async versionExists(name, versionId) {
      const { status } = await call({
        step: 'look up a version',
        method: 'GET',
        url: `${worker(name)}/versions/${encodeURIComponent(versionId)}`,
        token: 'api',
        allow: [404],
        retry: true,
      });
      return status !== 404;
    },

    // Sends all traffic to one version. Going live and going back are this
    // same call, with a newer or an older version id: "A rollback creates a
    // new deployment set to 100% of traffic for the selected version."
    async createDeployment(name, { versionId, message, force = false }) {
      const body = {
        strategy: 'percentage',
        versions: [{ percentage: 100, version_id: versionId }],
        annotations: { 'workers/message': cut(message, 1000) },
      };
      const { result } = await call({
        step: 'make a version live',
        method: 'POST',
        url: `${script(name)}/deployments${force ? '?force=true' : ''}`,
        token: 'api',
        ...json(body),
        show: body,
        retry: false,
      });
      return result ?? {};
    },

    // Sets one secret of a Worker, as a new version that is not live.
    //
    // READ, in the code of Cloudflare's own command-line tool (npm package
    // "wrangler" 4.171.0, "versions secret put"): it sends PATCH to
    // /accounts/{account}/workers/workers/{name}/versions/latest, with the
    // content type application/merge-patch+json and the body
    // { env: { NAME: { type: "secret_text", text } }, annotations: {
    // "workers/message", "workers/tag" } }; reads the new version's id from
    // the answer; and takes error 10222 for "no uploaded versions of this
    // Worker". READ, SDK types (npm package "cloudflare" 7.5.0): "In a patch,
    // env entries merge one binding at a time", so every other binding of the
    // latest version stays; a request that sends both env and bindings fails;
    // "Reads omit secret values". READ, the tool's words after the call:
    // "Created version ... To deploy this version with secret ... to
    // production traffic use the command": nothing is made live by it.
    // ASSUMED: that the call takes the Worker's id where the tool sends its
    // name (the types say "ID or name" for the other calls on a version);
    // and that its answer is the new version as a read gives it, with its
    // bindings listed by name and type.
    //
    // The secret's text is in the body of this one call and nowhere else: it
    // is in no description that is shown or kept ("show" holds a placeholder),
    // it is blanked from whatever comes back for the call, a failure or a
    // yes ("hideAlways"), and of the answer only the id, the number and each
    // binding's name and type leave this function. The call is sent once
    // ("once"), also when Cloudflare says that it is busy: whether a call
    // that got no answer arrived is for the caller to find out, and a call
    // that was turned away is for the caller to send again, not for a second
    // try from here with the secret in it.
    async setSecret(workerId, { name, text, message, tag }) {
      const annotations = { 'workers/message': cut(message, 1000), 'workers/tag': cut(tag, 100) };
      const step = "set the Worker's secret";
      const { result } = await call({
        step,
        method: 'PATCH',
        url: `${worker(workerId)}/versions/latest`,
        token: 'api',
        contentType: 'application/merge-patch+json',
        body: JSON.stringify({ env: { [name]: { type: 'secret_text', text } }, annotations }),
        hideAlways: [text],
        show: { env: { [name]: { type: 'secret_text', text: '<the secret, which is never shown>' } }, annotations },
        retry: false,
        once: true,
      });
      if (typeof result?.id !== 'string') {
        throw new CloudflareError('Cloudflare took the secret but returned no id for the new version', { step });
      }
      whole(result.id, "the version's id", step);
      const bindings = Array.isArray(result.bindings)
        ? result.bindings.map((binding) => ({ name: typeof binding?.name === 'string' ? binding.name : null, type: typeof binding?.type === 'string' ? binding.type : null }))
        : null;
      return { id: result.id, number: Number.isInteger(result.number) ? result.number : null, bindings };
    },

    // "List all versions for a Worker." READ, SDK types: the list comes in
    // pages (page, per_page), and a version has its id, its number, when it
    // was created, and its annotations, "workers/tag" among them.
    // ASSUMED: the order of the list, which nothing here rests on (every page
    // is read, up to one that adds nothing), and that a page past the end is
    // empty or repeats what came before. ASSUMED too, and store-token.js
    // rests on it: that a version made later has a higher number ("the
    // integer version number, starting from one" is all the types say).
    // Answers each version cut down to id, number and tag; of a version's
    // bindings nothing is read here.
    async listVersions(workerId, { perPage = 100, maxPages = 20 } = {}) {
      const step = "list the Worker's versions";
      const found = [];
      const seen = new Set();
      for (let page = 1; ; page += 1) {
        const { result } = await call({
          step,
          method: 'GET',
          url: `${worker(workerId)}/versions?page=${page}&per_page=${perPage}`,
          token: 'api',
          retry: true,
        });
        if (!Array.isArray(result)) throw new CloudflareError("Cloudflare's answer holds no list of versions", { step });
        let added = 0;
        for (const entry of result) {
          const tag = typeof entry?.annotations?.['workers/tag'] === 'string' ? entry.annotations['workers/tag'] : null;
          // A tag is compared with the one a run left: it is of use only whole.
          if (tag !== null) whole(tag, "a version's tag", step);
          const id = typeof entry?.id === 'string' ? entry.id : null;
          const number = Number.isInteger(entry?.number) ? entry.number : null;
          // A version that an earlier page listed already is not listed
          // twice: known by its id, or, where the id cannot be read, by its
          // number and tag, so that a list whose pages repeat ends all the
          // same.
          const key = id !== null ? `id ${id}` : `no id ${number} ${tag}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ id, number, tag });
          added += 1;
        }
        // The end of the list is a page that adds nothing: an empty one, or
        // one that repeats what was read. A page that is merely shorter than
        // was asked for is not taken as the last, since Cloudflare may give
        // fewer a page than it is asked for, and a list cut short would read
        // as "that version is not there".
        if (added === 0) return found;
        if (page >= maxPages) {
          throw new CloudflareError(`The list of the Worker's versions did not end within ${maxPages} pages, more than this reads; nothing was changed`, { step });
        }
      }
    },

    // The bindings of one version of a Worker, by name and type, and for a
    // database its id. For the lead store's Worker: which database it reads
    // (lead-store-database.js). READ, SDK types (npm package "cloudflare"
    // 7.5.0, workers/beta/workers/versions): a version as a read gives it
    // has "bindings", and a database's is { type: "d1", name, database_id },
    // with "id" as its old name. ASSUMED: that a read of a version lists
    // them (the field is optional in the types). Answers null when the
    // answer lists no bindings at all.
    async versionBindings(name, versionId) {
      const step = "read the lead store's live version";
      const { result } = await call({
        step,
        method: 'GET',
        url: `${worker(name)}/versions/${encodeURIComponent(versionId)}`,
        token: 'api',
        retry: true,
      });
      if (!Array.isArray(result?.bindings)) return null;
      return result.bindings.map((binding) => {
        const text = (value) => (typeof value === 'string' ? value : null);
        const database = text(binding?.database_id) ?? text(binding?.id);
        // Compared with what the next call names: of use only whole.
        if (database !== null) whole(database, "a database's id", step);
        return { name: text(binding?.name), type: text(binding?.type), database };
      });
    },

    // One statement on a D1 database of the account, through Cloudflare's
    // interface to it: the lead store's, for the step that sets a site's
    // token (lead-store-database.js). READ, SDK types (npm package
    // "cloudflare" 7.5.0, d1/database): POST /accounts/{account}/d1/
    // database/{id}/query, the body { sql, params }, params "Array<string>";
    // the answer's result is a list with one entry for each statement, each
    // { results, success, meta }. ASSUMED: that a statement's own rows
    // (RETURNING) come back in "results", and what a refusal looks like.
    // The step sends one statement a call, so the list has one entry.
    // "once": a statement that writes is sent once and never again by
    // itself, also when Cloudflare says that it is busy; one that only reads
    // may be tried again. Answers the statement's rows.
    async queryDatabase(databaseId, { sql, params = [] }, { step, once = false }) {
      if (!params.every((value) => typeof value === 'string')) throw new CloudflareError(`"${step}": every value of a statement is sent as text`, { step });
      const { result } = await call({
        step,
        method: 'POST',
        url: `${account}/d1/database/${encodeURIComponent(databaseId)}/query`,
        token: 'api',
        ...json({ sql, params }),
        retry: !once,
        once,
      });
      const entry = Array.isArray(result) && result.length === 1 ? result[0] : null;
      if (!entry || entry.success !== true || !Array.isArray(entry.results)) {
        // Cloudflare said yes to the call, and its answer does not say what
        // the statement did: it is no refusal, and no status goes with it.
        throw new CloudflareError(`Cloudflare's answer to "${step}" does not hold the statement's rows, so what it did is not known`, { step });
      }
      return entry.results;
    },

    // "The first deployment in the list is the latest deployment actively
    // serving traffic."
    // Attaches a host name to a Worker as a Custom Domain: every path of the
    // host then reaches the Worker. READ, in Cloudflare's pages on Custom
    // Domains: they "can be attached to your Worker via the Cloudflare
    // dashboard, Wrangler or the API"; the host's zone must be an active zone
    // of the same account; and Cloudflare makes the DNS record and the
    // certificate. ASSUMED, from the API reference ("Attach to Domain"),
    // which could not be read here: PUT /accounts/{account}/workers/domains
    // with { hostname, service, zone_id? } (the fields of DomainUpdateParams
    // in Cloudflare's own TypeScript library, package cloudflare 7.5.0, where
    // "environment" is retired and no longer sent), answered with the domain
    // as attached, and the same call again for a host that is already
    // attached to the same Worker is a yes. A real run settles it; the fake
    // follows these assumptions and marks them.
    async attachDomain(hostname, service, { zoneId = null } = {}) {
      const body = { hostname, service, ...(zoneId ? { zone_id: zoneId } : {}) };
      const { result } = await call({
        step: 'attach a host name',
        method: 'PUT',
        url: `${account}/workers/domains`,
        token: 'api',
        ...json(body),
        show: body,
        retry: true,
      });
      return result ?? {};
    },

    // The host names attached to Workers of the account, as
    // [{ hostname, service }]. ASSUMED like the call above: GET on the same
    // address lists them.
    async listDomains() {
      const { result } = await call({ step: 'list the host names', method: 'GET', url: `${account}/workers/domains`, token: 'api', retry: true });
      return Array.isArray(result) ? result.map((d) => ({ hostname: d?.hostname, service: d?.service })) : [];
    },

    // The zone of this account that holds a host name: { id, name }, or null. READ, in
    // Cloudflare's pages: "To retrieve a list of zones you have access to, use the List Zones
    // operation" (GET /zones), which "you can filter by account.id", and by name, as its
    // command-line tool does ("cf zones list --name example.com"). A host is tried from its
    // longest parent name to its shortest of two labels, so that www.example.co.uk finds
    // example.co.uk; the first zone of that exact name on this account is the one.
    async zoneOf(host) {
      const labels = String(host).toLowerCase().split('.');
      for (let i = 0; i <= labels.length - 2; i++) {
        const name = labels.slice(i).join('.');
        const { result } = await call({
          step: 'find the zone of a host name',
          method: 'GET',
          url: `${apiBase}/zones?name=${encodeURIComponent(name)}&account.id=${encodeURIComponent(accountId)}`,
          token: 'api',
          retry: true,
        });
        const zone = Array.isArray(result) ? result.find((z) => String(z?.name).toLowerCase() === name && typeof z?.id === 'string') : null;
        if (zone) return { id: whole(zone.id, "the zone's id", 'find the zone of a host name'), name };
      }
      return null;
    },

    // The zone's redirect rules: the rules of its entry point ruleset for the phase
    // http_request_dynamic_redirect, where "redirect rules" go. READ, in Cloudflare's pages
    // (Rulesets API, "Get a zone entry point ruleset"): GET
    // /zones/{zone}/rulesets/phases/{phase}/entrypoint; "If the entry point ruleset does not
    // exist, the API will return a 404 Not Found". Answers the list of rules, empty for none.
    async redirectRules(zoneId) {
      const { status, result } = await call({
        step: 'read the redirect rules of a zone',
        method: 'GET',
        url: `${apiBase}/zones/${encodeURIComponent(zoneId)}/rulesets/phases/http_request_dynamic_redirect/entrypoint`,
        token: 'api',
        allow: [404],
        retry: true,
      });
      if (status === 404) return [];
      return Array.isArray(result?.rules) ? result.rules : [];
    },

    // Sets the zone's redirect rules, every one of them. READ, in the same pages ("Update a
    // zone entry point ruleset"): PUT on the same address with { rules }, which "replace the
    // entire list of rules in the ruleset. If you omit existing rules from the request body,
    // those rules will be removed", and which creates the entry point if there is none. So the
    // caller sends back every rule it read, with its own changed.
    async setRedirectRules(zoneId, rules) {
      const body = { rules };
      const { result } = await call({
        step: 'set the redirect rules of a zone',
        method: 'PUT',
        url: `${apiBase}/zones/${encodeURIComponent(zoneId)}/rulesets/phases/http_request_dynamic_redirect/entrypoint`,
        token: 'api',
        ...json(body),
        show: body,
        retry: true,
      });
      return Array.isArray(result?.rules) ? result.rules : [];
    },

    async currentDeployment(name) {
      const { result } = await call({
        step: 'read what is live',
        method: 'GET',
        url: `${script(name)}/deployments`,
        token: 'api',
        retry: true,
      });
      const latest = result?.deployments?.[0] ?? null;
      // Compared with the record's ids to tell which version is live.
      for (const entry of Array.isArray(latest?.versions) ? latest.versions : []) whole(entry?.version_id, "a live version's id", 'read what is live');
      return latest;
    },
  };
  return client;
}

// Cuts text to a number of UTF-8 bytes without splitting a character.
export function cut(text, bytes) {
  let out = String(text);
  while (Buffer.byteLength(out) > bytes) out = out.slice(0, -1);
  return out;
}

function defaultBoundary() {
  return `----publisher-${randomBytes(12).toString('hex')}`;
}

// The real transport. It reads the key from the environment at the moment of
// each call, puts it in one header, and keeps it out of every message.
export function createFetchTransport({ env = process.env, fetch: fetcher = globalThis.fetch, sleep = defaultSleep, attempts = 3, timeoutMs = 120_000 } = {}) {
  return async function transport(description) {
    if (!keyMayGoTo(description.url)) {
      throw new CloudflareError(
        `"${description.step}" was addressed to ${hostOf(description.url)}, which is neither Cloudflare's interface nor this machine, so nothing was sent`,
        { step: description.step },
      );
    }
    // The key as it is used: read now, with a pasted space or line break cut off.
    const apiKey = readKey(env);
    const key = description.token === 'api' ? apiKey : description.tokenValue;
    if (typeof key !== 'string' || key.trim() === '') {
      throw new CloudflareError(
        description.token === 'api'
          ? `The environment variable ${TOKEN_VARIABLE} is not set, so nothing was sent`
          : `No upload token for "${description.step}", so nothing was sent`,
        { step: description.step },
      );
    }
    // Two lists. The key, as used and as it stands in the variable, is
    // blanked from whatever comes back. The short-lived tokens of an upload
    // (the upload token in this call's header, the completion token in its
    // body) are blanked from the text of a failure only. An answer that
    // succeeds is where Cloudflare hands the next token over, and two of its
    // tokens begin alike, as tokens of one kind do: blanking the one that was
    // sent, and every run of 16 characters it shares, would cut the one that
    // came back, and the next call would be refused.
    // "hideAlways" is for a value that no answer has any business repeating,
    // a secret that the call sets: it is blanked from an answer that succeeds
    // as well.
    const keyOnly = [apiKey, env[TOKEN_VARIABLE], ...(description.hideAlways ?? [])];
    const secrets = [...keyOnly, description.tokenValue, ...(description.hide ?? [])];
    // The address of a call holds the account's id and the Worker's name, and
    // Cloudflare's answers repeat both. A value in the variable that shares 16
    // characters with either (a placeholder set where a proxy adds the real
    // key, say) would be blanked out of every such answer. That is said here,
    // before the first call is sent, and not after a Worker was made and
    // files went up.
    if (cutByBlanking(scrub(description.url, keyOnly))) {
      throw new CloudflareError(
        `The value of ${TOKEN_VARIABLE} shares 16 or more characters in a row with the address of "${description.step}", which holds the account's id and the Worker's name. ` +
          'The publisher blanks that value wherever it turns up, so it would cut the name or the id out of what Cloudflare answers. Nothing was sent: use another value, or another name.',
        { step: description.step },
      );
    }
    const headers = { authorization: `Bearer ${key}` };
    if (description.contentType) headers['content-type'] = description.contentType;

    for (let attempt = 1; ; attempt += 1) {
      let response;
      try {
        response = await fetcher(description.url, {
          method: description.method,
          headers,
          body: description.body,
          // A redirect would carry the key to another address: refused.
          redirect: 'error',
          // A call that hangs is a call that failed.
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        // The request may or may not have arrived, so only a call that is safe
        // to repeat is sent again.
        if (description.retry && !description.once && attempt < attempts) {
          await sleep(250 * 2 ** attempt);
          continue;
        }
        throw new CloudflareError(
          scrub(`Could not reach Cloudflare for "${description.step}": ${error?.cause?.message ?? error?.message ?? 'unknown error'}`, secrets),
          { step: description.step },
        );
      }
      // 429: Cloudflare did not take the request, so any call may be sent
      // again, unless it is one that goes out once and no more ("once").
      const tryAgain = !description.once && (response.status === 429 || (description.retry && response.status >= 502 && response.status <= 504));
      if (tryAgain && attempt < attempts) {
        await response.arrayBuffer().catch(() => {});
        await sleep((response.status === 429 ? 1000 : 250) * 2 ** attempt);
        continue;
      }
      let text;
      try {
        text = await response.text();
      } catch (error) {
        // The answer began and broke off. Cloudflare has the request, and
        // what it did with it is not known: no status goes with this failure,
        // so no caller reads it as a refusal.
        throw new CloudflareError(
          scrub(`Cloudflare's answer for "${description.step}" broke off: ${error?.cause?.message ?? error?.message ?? 'unknown error'}`, secrets),
          { step: description.step },
        );
      }
      let parsed = null;
      try {
        // Every string of the answer is blanked before the module sees it, so
        // a key echoed in an id, a code or an address goes no further.
        const answered = text ? JSON.parse(text) : null;
        const succeeded = response.status >= 200 && response.status <= 299 && answered?.success === true;
        parsed = scrubDeep(answered, succeeded ? keyOnly : secrets);
      } catch {
        // Blanked first and cut second: a key across the cut would otherwise
        // leave its first half in the message.
        parsed = { success: false, errors: [{ code: null, message: scrub(text, secrets).slice(0, 200) }] };
      }
      return { status: response.status, json: parsed };
    }
  };
}

function hostOf(url) {
  try {
    return new URL(url).host || 'an address with no host';
  } catch {
    return 'an address that cannot be read';
  }
}

function defaultSleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
