// The one place that talks to Cloudflare.
//
// Every call is first written down as a plain description (step, method,
// address, which token, body) and only then handed to a transport. The real
// transport adds the key and sends it; the dry-run transport sends nothing.
// The key never enters a description: a description says only which token a
// call carries.
//
// The calls, in the order of a first publish. The readme lists the page each
// was written from, with its date.
//
//   getWorker           GET   /workers/workers/{name}                        Workers (beta)
//   createWorker        POST  /workers/workers                               Workers (beta)
//   setSubdomain        POST  /workers/scripts/{name}/subdomain              Script subdomain
//   startUploadSession  POST  /workers/scripts/{name}/assets-upload-session  Direct upload guide
//   uploadFiles         POST  /workers/assets/upload?base64=true             Direct upload guide
//   createVersion       POST  /workers/workers/{name}/versions               Workers (beta), versions
//   versionExists       GET   /workers/workers/{name}/versions/{id}          Workers (beta), versions
//   createDeployment    POST  /workers/scripts/{name}/deployments            Deployments
//   currentDeployment   GET   /workers/scripts/{name}/deployments            Deployments

import { randomBytes } from 'node:crypto';
import { encodeMultipart } from './multipart.js';
import { scrub, scrubDeep, readKey, TOKEN_VARIABLE } from './redact.js';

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
      return status === 404 ? null : result;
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
      if (!now.hasSubdomain) return { previews: false, workersDev: false, workersDevUrl: null, changed: false };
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
        tokenValue: uploadToken,
        contentType: form.contentType,
        body: form.body,
        show: {
          files: parts.map((part) => ({ field: part.hash, path: part.path, contentType: part.contentType, base64Characters: part.base64.length })),
        },
        retry: true,
      });
      return { jwt: typeof result?.jwt === 'string' ? result.jwt : null };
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
      return { id: result.id, number: result.number ?? null, urls: Array.isArray(result.urls) ? result.urls : [] };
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

    // "The first deployment in the list is the latest deployment actively
    // serving traffic."
    async currentDeployment(name) {
      const { result } = await call({
        step: 'read what is live',
        method: 'GET',
        url: `${script(name)}/deployments`,
        token: 'api',
        retry: true,
      });
      return result?.deployments?.[0] ?? null;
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
    // Blanked from whatever comes back: the key as used, as it stands in the
    // variable, and the upload token.
    const secrets = [apiKey, env[TOKEN_VARIABLE], description.tokenValue];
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
        if (description.retry && attempt < attempts) {
          await sleep(250 * 2 ** attempt);
          continue;
        }
        throw new CloudflareError(
          scrub(`Could not reach Cloudflare for "${description.step}": ${error?.cause?.message ?? error?.message ?? 'unknown error'}`, secrets),
          { step: description.step },
        );
      }
      // 429: Cloudflare did not take the request, so any call may be sent again.
      const tryAgain = response.status === 429 || (description.retry && response.status >= 502 && response.status <= 504);
      if (tryAgain && attempt < attempts) {
        await response.arrayBuffer().catch(() => {});
        await sleep((response.status === 429 ? 1000 : 250) * 2 ** attempt);
        continue;
      }
      const text = await response.text();
      let parsed = null;
      try {
        // Every string of the answer is blanked before the module sees it, so
        // a key echoed in an id, a code or an address goes no further.
        parsed = text ? scrubDeep(JSON.parse(text), secrets) : null;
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
