// A local stand-in for the part of Cloudflare's interface that the publisher
// uses, written from Cloudflare's documentation and from nothing else. It is a
// real HTTP server on 127.0.0.1, so the publisher's client talks to it exactly
// as it would talk to Cloudflare.
//
// Where the documentation states a rule, the fake enforces it, and is stricter
// than Cloudflare may be: a client that passes here follows the pages to the
// letter. Where the documentation is silent, the fake has to pick something;
// each such pick is marked UNDOCUMENTED below and listed in the readme under
// "what only a real run can show".
//
// It also plays the edge: siteFetch() answers requests for a site's addresses
// (the live one, a version's preview address) from what was uploaded. A
// version's script gets in its env what the version's bindings say: the files,
// a link to another Worker of the account, a secret.
//
// It also holds the account's D1 databases, for the one call that the step
// "store-token" makes to one: a statement on the lead store's own database
// (queryDatabase below). Written from the types of Cloudflare's SDK (npm
// package "cloudflare" 7.5.0, d1/database), not from its pages, which our
// network refuses: so more of it is UNDOCUMENTED than of the rest.
//
// A secret never comes in through a call that "publish", "live" or "back"
// make: the fake refuses one in "create a version". It comes in one way only,
// the way Cloudflare's own tool sets one ("wrangler versions secret put"): a
// PATCH of the Worker's latest version, which makes a new version that is not
// live. The publisher's step "store-token" sends that call (patchLatest
// below); a test that plays a person setting a secret by hand uses setSecret,
// which does the same without a request. The fake alone holds a secret's
// text, and no answer of its gives it back.

import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeMultipart } from '../src/multipart.js';

const HOUR = 60 * 60 * 1000;
const HTML_HANDLING = ['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none'];
const NOT_FOUND_HANDLING = ['none', '404-page', 'single-page-application'];
const MODULE_TYPE = 'application/javascript+module';

class Refusal extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function envelope(result) {
  // The guide's example answer prints "errors": null, "messages": null; the
  // API reference types both as arrays. The fake follows the reference.
  return { result, success: true, errors: [], messages: [] };
}

export async function startFakeCloudflare({
  apiToken,
  accountId,
  subdomain = 'fake-team',
  bucketSize = 4,
  deployableVersions = 100,
  clock = () => Date.now(),
  nothingToCarry = 'refuse',
} = {}) {
  if (!apiToken || !accountId) throw new Error('The fake needs a made-up token and account id');

  const store = new Map(); // short hash -> { bytes, contentType }: files Cloudflare "has already"
  const sessions = new Map(); // upload token -> session
  const completions = new Map(); // completion token -> { workerName, manifest, issuedAt }
  const workers = new Map(); // name -> worker
  const databases = new Map(); // id -> a database with D1's own calls (prepare, bind, all), as a test gives it
  const domains = new Map(); // host -> worker name
  const refusedZones = []; // zones a test says are not on the account
  const zones = new Map(); // zone name -> { id, name, rules: null | [] }: the account's zones, made as they are asked for
  // Whether a host attached to one Worker, asked for by another, moves to it rather than being
  // refused: which of the two Cloudflare does is not known here, so a test can play both.
  let domainsMove = false;
  // A race played out: listing the custom domains waits until `count` lists are waiting, or
  // `ms` have passed, so that two sites' checks both see the account before either attaches.
  let listGate = null;
  const calls = []; // every request received, for the tests to count
  const rateCalls = []; // every call of a rate limit binding, for the tests to see
  const moduleDir = await mkdtemp(join(tmpdir(), 'fake-cloudflare-'));
  // What the fake does with an "inherit" binding that has nothing to carry:
  // 'refuse' (error 10057, as Cloudflare's pages say) or 'leave out'.
  if (!['refuse', 'leave out'].includes(nothingToCarry)) throw new Error('nothingToCarry is "refuse" or "leave out"');
  let whenNothingToCarry = nothingToCarry;

  // Cloudflare's pages call both tokens of an upload JWTs ("the JWT (upload
  // token)", the field "jwt") and show none. A JWT is three base64url parts
  // with dots between them: a header that names how it is signed, a payload,
  // a signature. UNDOCUMENTED: what Cloudflare's own look like. The fake
  // gives what two tokens from one issuer usually are: the same header, and
  // a payload that opens the same way, so the upload token and the completion
  // token begin alike for some 80 characters and differ after that. A client that
  // takes one token for a piece of the other does not get through here.
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const issued = []; // every token handed out, for the tests to look for
  const token = (kind) => {
    const jwt = [
      part({ alg: 'HS256', typ: 'JWT' }),
      part({ iss: 'fake-cloudflare', sub: kind, jti: randomBytes(18).toString('base64url') }),
      randomBytes(32).toString('base64url'),
    ].join('.');
    issued.push(jwt);
    return jwt;
  };

  function worker(name) {
    const found = workers.get(name);
    // UNDOCUMENTED: the code and wording of "no such Worker".
    if (!found) throw new Refusal(404, 10007, 'This Worker does not exist on your account.');
    return found;
  }

  function requireApiToken(request) {
    // UNDOCUMENTED: the status and code of a refused key.
    if (request.headers.authorization !== `Bearer ${apiToken}`) throw new Refusal(403, 10000, 'Authentication error');
  }

  // ---- Phase 1: the file list --------------------------------------------

  function checkManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Refusal(400, 10021, 'manifest must be a map of path to { hash, size }');
    }
    const paths = Object.keys(manifest);
    if (paths.length === 0) throw new Refusal(400, 10021, 'manifest is empty');
    for (const path of paths) {
      // "As an example, /blog/hello-world.html would be a valid path key."
      if (!path.startsWith('/') || path.includes('//') || path.includes('\\')) {
        throw new Refusal(400, 10021, `manifest path ${JSON.stringify(path)} must start with "/"`);
      }
      const entry = manifest[path];
      const fields = entry && typeof entry === 'object' ? Object.keys(entry).sort().join(',') : '';
      if (fields !== 'hash,size') throw new Refusal(400, 10021, `manifest entry ${path} must hold exactly hash and size`);
      // "hash represents a 32 hexadecimal character hash of the file"
      if (typeof entry.hash !== 'string' || !/^[0-9a-f]{32}$/.test(entry.hash)) {
        throw new Refusal(400, 10021, `manifest entry ${path}: hash must be 32 hexadecimal characters`);
      }
      // "size is the size (in bytes) of the file"
      if (!Number.isInteger(entry.size) || entry.size < 0) {
        throw new Refusal(400, 10021, `manifest entry ${path}: size must be a whole number of bytes`);
      }
    }
  }

  function startSession(workerName, body) {
    if (Object.keys(body ?? {}).join(',') !== 'manifest') throw new Refusal(400, 10021, 'the body must hold exactly "manifest"');
    checkManifest(body.manifest);
    const missing = [...new Set(Object.values(body.manifest).map((entry) => entry.hash))].filter((hash) => !store.has(hash));
    if (missing.length === 0) {
      // "If all assets have been previously uploaded, buckets will be empty,
      // and jwt will contain a completion token."
      const jwt = token('completion');
      completions.set(jwt, { workerName, manifest: body.manifest, issuedAt: clock() });
      return { jwt, buckets: [] };
    }
    const buckets = [];
    for (let at = 0; at < missing.length; at += bucketSize) buckets.push(missing.slice(at, at + bucketSize));
    const jwt = token('upload');
    sessions.set(jwt, { workerName, manifest: body.manifest, buckets, waiting: new Set(missing), issuedAt: clock() });
    return { jwt, buckets };
  }

  // ---- Phase 2: the files -------------------------------------------------

  function shortHash(base64, path) {
    // The guide's own sample: sha256 over the base64 text plus the extension
    // without its dot, in hex, cut to 32 characters. UNDOCUMENTED: whether
    // Cloudflare checks it. The fake does.
    const base = path.slice(path.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    const extension = dot <= 0 ? '' : base.slice(dot + 1);
    return createHash('sha256').update(base64 + extension).digest('hex').slice(0, 32);
  }

  function uploadFiles(request, url, raw) {
    // "The Authorization header must be provided as a bearer token, using the
    // JWT (upload token) from the aforementioned manifest upload call."
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const session = sessions.get(bearer);
    if (!session) throw new Refusal(403, 10000, 'Authentication error: this call takes the upload token of a session');
    // "The JWT is valid for one hour."
    if (clock() - session.issuedAt > HOUR) throw new Refusal(403, 10000, 'The upload token has expired');
    // "the base64 query parameter in the URL must be set to true"
    if (url.searchParams.get('base64') !== 'true') throw new Refusal(400, 10021, 'base64 must be true');
    // "The file upload API requires files be uploaded using multipart/form-data."
    let parts;
    try {
      parts = decodeMultipart(raw, request.headers['content-type']);
    } catch (error) {
      throw new Refusal(400, 10021, `not multipart/form-data: ${error.message}`);
    }
    if (parts.length === 0) throw new Refusal(400, 10021, 'no files in the request');

    // "Each array in buckets contains a list of file hashes which should be
    // uploaded together." The fake insists: one request, one whole bucket.
    const names = parts.map((part) => part.name).sort().join(',');
    const bucket = session.buckets.find((candidate) => [...candidate].sort().join(',') === names);
    if (!bucket) throw new Refusal(400, 10021, 'the files of one request must be exactly one bucket of the session');

    const accepted = [];
    for (const part of parts) {
      const base64 = part.body.toString('latin1');
      // "The contents of each file must be base64 encoded"
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
        throw new Refusal(400, 10021, `file ${part.name} is not base64`);
      }
      const bytes = Buffer.from(base64, 'base64');
      const [path, entry] = Object.entries(session.manifest).find(([, candidate]) => candidate.hash === part.name);
      if (bytes.length !== entry.size) {
        throw new Refusal(400, 10021, `file ${part.name} is ${bytes.length} bytes; the file list said ${entry.size}`);
      }
      if (shortHash(base64, path) !== part.name) {
        throw new Refusal(400, 10021, `file ${part.name} does not match its hash`);
      }
      // "The provided Content-Type header of each file part will be attached
      // when eventually serving the file." / "application/null may be sent"
      const contentType = !part.contentType || part.contentType === 'application/null' ? null : part.contentType;
      accepted.push([part.name, { bytes, contentType }]);
    }
    for (const [hash, file] of accepted) {
      store.set(hash, file);
      session.waiting.delete(hash);
    }
    if (session.waiting.size > 0) {
      // UNDOCUMENTED: the answer to an upload that leaves files outstanding.
      // The reference types result and jwt as optional; the fake sends the
      // barest form, a null result.
      return { status: 200, body: envelope(null) };
    }
    // "Once every file in the manifest has been uploaded, a status code of 201
    // will be returned, with the jwt field present."
    const jwt = token('completion');
    completions.set(jwt, { workerName: session.workerName, manifest: session.manifest, issuedAt: clock() });
    sessions.delete(bearer);
    return { status: 201, body: envelope({ jwt }) };
  }

  // ---- Workers ------------------------------------------------------------

  const WORKER_FIELDS = new Set(['name', 'subdomain', 'tags', 'logpush', 'observability', 'tail_consumers', 'previews_base_config']);

  function publicWorker(target) {
    return {
      id: target.id,
      name: target.name,
      created_on: target.created_on,
      updated_on: target.created_on,
      // "null if the Worker has never been deployed."
      deployed_on: target.deployments[0]?.created_on ?? null,
      // "Present whenever the account owns a workers.dev subdomain, regardless
      // of whether previews_enabled is true"
      subdomain: {
        // A test may have the answer leave the two switches out, to see that
        // the publisher takes no missing value for "off".
        ...(target.hideSwitches ? {} : { enabled: target.subdomainEnabled, previews_enabled: target.previewsEnabled }),
        preview_url_suffix: `-${target.name}.${subdomain}.workers.dev`,
        url: `https://${target.name}.${subdomain}.workers.dev`,
      },
      tags: target.tags,
    };
  }

  function makeWorker(name, { subdomainEnabled, previewsEnabled, tags = [] }) {
    const target = {
      // UNDOCUMENTED: that a Worker made again under a name used before gets
      // a new id. The publisher tells a Worker by it.
      id: randomBytes(16).toString('hex'),
      name,
      created_on: new Date(clock()).toISOString(),
      versions: new Map(),
      deployments: [],
      nextNumber: 1,
      subdomainEnabled,
      previewsEnabled,
      tags,
    };
    workers.set(name, target);
    return target;
  }

  // The identifier "can be ID or name".
  function workerByIdOrName(key) {
    const found = workers.get(key) ?? [...workers.values()].find((candidate) => candidate.id === key);
    // UNDOCUMENTED: the status, code and wording of "no such Worker".
    if (!found) throw new Refusal(404, 10007, 'This Worker does not exist on your account.');
    return found;
  }

  function createWorker(body) {
    for (const name of Object.keys(body ?? {})) {
      if (!WORKER_FIELDS.has(name)) throw new Refusal(400, 10021, `${name} is not a field of a Worker`);
    }
    // "name: string, required. Name of the Worker." The workers.dev page:
    // "Must be 63 characters or less", "cannot begin or end with a dash".
    if (typeof body.name !== 'string' || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(body.name)) {
      throw new Refusal(400, 10021, 'name must be letters, digits and dashes, at most 63 characters');
    }
    // UNDOCUMENTED: the answer when the name is taken. The guide's script says
    // only that the call "will fail if the worker already exists".
    if (workers.has(body.name)) throw new Refusal(409, 10040, 'A Worker with this name already exists.');
    const wanted = body.subdomain ?? {};
    for (const name of Object.keys(wanted)) {
      if (!['enabled', 'previews_enabled'].includes(name) || typeof wanted[name] !== 'boolean') {
        throw new Refusal(400, 10021, `subdomain.${name} must be a boolean the caller may set`);
      }
    }
    // UNDOCUMENTED: the defaults of subdomain.enabled and previews_enabled. The
    // fake picks "on", the less safe answer, so that a publisher which forgot
    // to say "off" would show up in the tests as a site live on workers.dev.
    return publicWorker(
      makeWorker(body.name, {
        subdomainEnabled: wanted.enabled ?? true,
        previewsEnabled: wanted.previews_enabled ?? true,
        tags: body.tags ?? [],
      }),
    );
  }

  function setSubdomain(workerName, body) {
    const target = worker(workerName);
    for (const name of Object.keys(body ?? {})) {
      if (!['enabled', 'previews_enabled'].includes(name)) throw new Refusal(400, 10021, `${name} is not a field of this call`);
    }
    // "enabled: boolean, required." / "previews_enabled: boolean, optional."
    if (typeof body.enabled !== 'boolean') throw new Refusal(400, 10021, 'enabled is required and must be a boolean');
    if (body.previews_enabled !== undefined && typeof body.previews_enabled !== 'boolean') {
      throw new Refusal(400, 10021, 'previews_enabled must be a boolean');
    }
    target.subdomainEnabled = body.enabled;
    if (body.previews_enabled !== undefined) target.previewsEnabled = body.previews_enabled;
    return { enabled: target.subdomainEnabled, previews_enabled: target.previewsEnabled };
  }

  // ---- Phase 3: a version -------------------------------------------------

  // The fields of "Create Worker Version" that the fake understands. The page
  // lists more (limits, placement, migrations, containers and others); the
  // fake refuses those rather than pretend to honour them.
  const VERSION_FIELDS = new Set(['annotations', 'assets', 'bindings', 'compatibility_date', 'compatibility_flags', 'main_module', 'modules']);

  function checkAssetConfig(config) {
    // The beta call's config: base_path, html_handling, not_found_handling,
    // run_worker_first. _headers and _redirects are not fields here: they
    // "should be included as modules named _headers and _redirects".
    const allowed = new Set(['base_path', 'html_handling', 'not_found_handling', 'run_worker_first']);
    for (const name of Object.keys(config)) {
      if (!allowed.has(name)) throw new Refusal(400, 10021, `assets.config.${name} is not a field of this call`);
    }
    if (config.html_handling !== undefined && !HTML_HANDLING.includes(config.html_handling)) {
      throw new Refusal(400, 10021, 'assets.config.html_handling is not one of the allowed values');
    }
    if (config.not_found_handling !== undefined && !NOT_FOUND_HANDLING.includes(config.not_found_handling)) {
      throw new Refusal(400, 10021, 'assets.config.not_found_handling is not one of the allowed values');
    }
    const rules = config.run_worker_first;
    if (rules !== undefined && typeof rules !== 'boolean') {
      // "Rules must start with either '/' or '!/'." "At least one non-negative
      // rule must be provided" / "you can specify at most 100 entries"
      if (!Array.isArray(rules) || rules.length > 100) throw new Refusal(400, 10021, 'run_worker_first takes at most 100 rules');
      if (!rules.every((rule) => typeof rule === 'string' && (rule.startsWith('/') || rule.startsWith('!/')))) {
        throw new Refusal(400, 10021, "run_worker_first rules must start with '/' or '!/'");
      }
      if (!rules.some((rule) => rule.startsWith('/'))) throw new Refusal(400, 10021, 'run_worker_first needs a non-negative rule');
    }
  }

  // The bindings of a version, as the fake keeps them: what the call named,
  // with each "inherit" binding replaced by the binding it stands for.
  //
  //   assets   { "type": "assets", "name": "<VARIABLE_NAME>" }
  //   service  { name, service, type: "service" }, "service: Name of Worker to
  //            bind to"; entrypoint and environment are optional
  //   inherit  { name, type: "inherit" }, with old_name and version_id
  //            optional: "version_id: Identifier for the version to inherit
  //            the binding from. This can be a version ID, or the literal
  //            "latest" to inherit from the most recently uploaded version,
  //            which may not be the deployed version. Defaults to "latest"."
  //
  //   plain_text  { name, text, type: "plain_text" }, "text: The text value to
  //            use" (the SDK's types; Cloudflare's own tool sends its "vars" so).
  //            The script reads the text as a string. UNDOCUMENTED: how a
  //            version's settings list it back; the fake gives it as sent
  //   ratelimit   { name, namespace_id, simple: { limit, period,
  //            mitigation_timeout? }, type: "ratelimit" } (the SDK's types;
  //            the tool holds period to 10 or 60; the SDK types the
  //            numbers as numbers). The script gets an object
  //            whose limit({ key }) answers { success }. UNDOCUMENTED here:
  //            how Cloudflare counts. The fake counts each key's calls in a
  //            window of the period and says no past the limit
  //
  // The fake knows no other kind. A secret (secret_text) is a kind the real
  // call takes; the fake refuses it, since the publisher must never send one.
  function checkBindings(target, bindings, useUpToken) {
    if (!Array.isArray(bindings)) throw new Refusal(400, 10021, 'bindings must be a list');
    const kept = [];
    const names = new Set();
    const has = (binding, required, optional = []) => {
      const fields = Object.keys(binding ?? {});
      return required.every((name) => typeof binding[name] === 'string') && fields.every((name) => required.includes(name) || optional.includes(name));
    };
    for (const binding of bindings) {
      if (!binding || typeof binding !== 'object' || typeof binding.name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(binding.name)) {
        throw new Refusal(400, 10021, 'a binding needs a name that a script can read from its env');
      }
      if (names.has(binding.name)) throw new Refusal(400, 10021, `two bindings are named ${binding.name}`);
      names.add(binding.name);
      if (binding.type === 'assets') {
        if (!has(binding, ['name', 'type']) || kept.some((other) => other.type === 'assets')) {
          throw new Refusal(400, 10021, 'the assets binding is { "type": "assets", "name": "<VARIABLE_NAME>" }, once');
        }
        kept.push({ type: 'assets', name: binding.name });
      } else if (binding.type === 'service') {
        if (!has(binding, ['name', 'type', 'service'], ['entrypoint', 'environment'])) {
          throw new Refusal(400, 10021, 'a service binding is { "type": "service", "name": "<VARIABLE_NAME>", "service": "<Worker name>" }');
        }
        if (binding.entrypoint !== undefined || binding.environment !== undefined) {
          throw new Refusal(400, 10021, 'the fake knows a service binding to a Worker\'s default entry point only');
        }
        // UNDOCUMENTED: whether, and how, the call refuses a link to a Worker
        // that is not on the account. The fake refuses, so that a publisher
        // which did not look first is caught here.
        if (!workers.has(binding.service)) throw new Refusal(400, 10021, `service binding ${binding.name} names a Worker that is not on this account`);
        kept.push({ type: 'service', name: binding.name, service: binding.service });
      } else if (binding.type === 'inherit') {
        if (!has(binding, ['name', 'type'], ['old_name', 'version_id']) || [binding.old_name, binding.version_id].some((value) => value !== undefined && typeof value !== 'string')) {
          throw new Refusal(400, 10021, 'an inherit binding is { "type": "inherit", "name": "<VARIABLE_NAME>" }, with old_name and version_id optional');
        }
        // "If an inherit binding cannot be resolved, the upload fails with
        // error 10057", when "The version does not exist" or "The version has
        // no binding with the inherited name."
        const all = [...target.versions.values()];
        const key = binding.version_id ?? 'latest';
        const from = key === 'latest' ? all.at(-1) : all.find((version) => version.id === key);
        const found = from?.bindings.find((other) => other.name === (binding.old_name ?? binding.name));
        if (!found) {
          // UNTRIED on real Cloudflare: that this is refused at all. The
          // other answer a caller has to be safe against is a version that is
          // made all the same, without the binding, and a plain 200. A test
          // picks that one with nothingToCarry: 'leave out' (or the setter
          // of the same name below).
          if (whenNothingToCarry === 'leave out') continue;
          // UNDOCUMENTED: the status of this refusal, its wording (taken here
          // from what Cloudflare's own command-line tool looks for), and
          // whether the refused call uses up the completion token. The fake
          // picks "used up", the harder answer for a caller that tries again.
          useUpToken();
          throw new Refusal(400, 10057, `inherit binding '${binding.name}' is invalid`);
        }
        kept.push({ ...found, name: binding.name });
      } else if (binding.type === 'plain_text') {
        if (!has(binding, ['name', 'type', 'text'])) throw new Refusal(400, 10021, 'a plain text binding is { "type": "plain_text", "name": "<VARIABLE_NAME>", "text": "<value>" }');
        kept.push({ type: 'plain_text', name: binding.name, text: binding.text });
      } else if (binding.type === 'ratelimit') {
        const simple = binding.simple;
        const fields = Object.keys(binding).sort().join(',');
        if (
          fields !== 'name,namespace_id,simple,type' ||
          typeof binding.namespace_id !== 'string' ||
          !simple ||
          typeof simple !== 'object' ||
          !Object.keys(simple).every((name) => ['limit', 'period', 'mitigation_timeout'].includes(name)) ||
          typeof simple.limit !== 'number' ||
          ![10, 60].includes(simple.period) ||
          ('mitigation_timeout' in simple && typeof simple.mitigation_timeout !== 'number')
        ) {
          throw new Refusal(400, 10021, 'a rate limit binding is { "type": "ratelimit", "name": "<VARIABLE_NAME>", "namespace_id": "<id>", "simple": { "limit": <n>, "period": 10 or 60 } }');
        }
        kept.push({ type: 'ratelimit', name: binding.name, namespace_id: binding.namespace_id, simple: { ...simple } });
      } else if (binding.type === 'secret_text') {
        throw new Refusal(400, 10021, 'the fake takes no secret through this call: the publisher never sends one');
      } else {
        throw new Refusal(400, 10021, `the fake knows the assets, service, inherit, plain_text and ratelimit bindings; not ${JSON.stringify(binding.type)}`);
      }
    }
    return kept;
  }

  function createVersion(target, url, body) {
    for (const name of Object.keys(body ?? {})) {
      if (!VERSION_FIELDS.has(name)) throw new Refusal(400, 10021, `${name} is not a field the fake knows for a version`);
    }
    // deploy: "If true, a deployment will be created that sends 100% of
    // traffic to the new version."
    const deploy = url.searchParams.get('deploy');
    if (deploy !== null && deploy !== 'true' && deploy !== 'false') throw new Refusal(400, 10021, 'deploy must be true or false');

    // modules: each needs name, content_type and content_base64.
    if (!Array.isArray(body.modules) || body.modules.length === 0) throw new Refusal(400, 10021, 'modules must hold at least the main module');
    const modules = new Map();
    for (const module of body.modules) {
      if (Object.keys(module ?? {}).sort().join(',') !== 'content_base64,content_type,name') {
        throw new Refusal(400, 10021, 'a module holds exactly name, content_type and content_base64');
      }
      if ([module.name, module.content_type, module.content_base64].some((value) => typeof value !== 'string')) {
        throw new Refusal(400, 10021, 'a module\'s name, content_type and content_base64 are strings');
      }
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(module.content_base64)) {
        throw new Refusal(400, 10021, `module ${module.name} is not base64`);
      }
      if (modules.has(module.name)) throw new Refusal(400, 10021, `two modules are named ${module.name}`);
      modules.set(module.name, { contentType: module.content_type, text: Buffer.from(module.content_base64, 'base64').toString('utf8') });
    }
    // main_module: "The name of the main module in the modules array".
    const main = modules.get(body.main_module);
    if (!main) throw new Refusal(400, 10021, 'main_module must name one of the modules');
    if (main.contentType !== MODULE_TYPE) throw new Refusal(400, 10021, `the main module must be ${MODULE_TYPE}`);
    for (const [name, module] of modules) {
      if (name === body.main_module) continue;
      // _headers and _redirects "should be included as modules named _headers
      // and _redirects with content type text/plain."
      if ((name !== '_headers' && name !== '_redirects') || module.contentType !== 'text/plain') {
        throw new Refusal(400, 10021, `the fake takes one script, and _headers and _redirects as text/plain; not ${name}`);
      }
    }

    if (typeof body.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.compatibility_date)) {
      throw new Refusal(400, 10021, 'compatibility_date must be a date');
    }

    // jwt: "Token provided upon successful upload of all files from a
    // registered manifest."
    const assets = body.assets ?? {};
    for (const name of Object.keys(assets)) {
      if (name !== 'jwt' && name !== 'config') throw new Refusal(400, 10021, `assets.${name} is not a field of this call`);
    }
    const completion = completions.get(assets.jwt);
    if (!completion) throw new Refusal(400, 10021, 'assets.jwt is not a completion token');
    // "This completion token is valid for 1 hour."
    if (clock() - completion.issuedAt > HOUR) throw new Refusal(400, 10021, 'the completion token has expired');
    if (completion.workerName !== target.name) throw new Refusal(400, 10021, 'the completion token belongs to another Worker');
    const config = assets.config ?? {};
    checkAssetConfig(config);

    const bindings = checkBindings(target, body.bindings ?? [], () => completions.delete(assets.jwt));

    const annotations = body.annotations ?? {};
    for (const [name, value] of Object.entries(annotations)) {
      if (!['workers/message', 'workers/tag', 'workers/triggered_by'].includes(name) || typeof value !== 'string') {
        throw new Refusal(400, 10021, `annotation ${name} is not one this call takes`);
      }
    }
    // "User-provided identifier for the version. Maximum 100 bytes."
    if (Buffer.byteLength(annotations['workers/tag'] ?? '') > 100) throw new Refusal(400, 10021, 'workers/tag is longer than 100 bytes');

    const files = new Map();
    for (const [path, entry] of Object.entries(completion.manifest)) {
      const file = store.get(entry.hash);
      if (!file) throw new Refusal(400, 10021, `the file for ${path} was never uploaded`);
      files.set(path, file);
    }

    const id = randomUUID();
    const version = {
      id,
      number: target.nextNumber++,
      created_on: new Date(clock()).toISOString(),
      annotations: {
        ...annotations,
        // "Truncated to 1000 bytes if longer."
        ...(annotations['workers/message'] === undefined ? {} : { 'workers/message': Buffer.from(annotations['workers/message']).subarray(0, 1000).toString() }),
      },
      files,
      config,
      rules: { _headers: modules.get('_headers')?.text ?? null, _redirects: modules.get('_redirects')?.text ?? null },
      moduleSource: main.text,
      bindings,
      assetsBinding: bindings.find((binding) => binding.type === 'assets')?.name ?? null,
      compatibility_date: body.compatibility_date,
      main_module: body.main_module,
    };
    target.versions.set(id, version);
    completions.delete(assets.jwt);
    if (deploy === 'true') {
      createDeployment(target.name, { strategy: 'percentage', versions: [{ percentage: 100, version_id: id }] });
    }
    return publicVersion(target, version);
  }

  function publicVersion(target, version) {
    return {
      id: version.id,
      created_on: version.created_on,
      // "The integer version number, starting from one."
      number: version.number,
      // "All routable URLs that always point to this version." UNDOCUMENTED:
      // what the prefix of such an address is. The pages give only
      // "<version-prefix>-<worker-name>.<subdomain>.workers.dev". The fake uses
      // the first eight characters of the id; the publisher never builds the
      // address itself, it reads it from here.
      urls: target.previewsEnabled ? [`https://${version.id.slice(0, 8)}-${target.name}.${subdomain}.workers.dev`] : [],
      annotations: version.annotations,
      compatibility_date: version.compatibility_date,
      main_module: version.main_module,
      // "Reads omit secret values." UNDOCUMENTED: that the answer to the call
      // which creates a version lists its bindings too, and a secret under
      // the type secret_text. The publisher reads "carried" from this list;
      // a test takes the list away to see that it then says "not confirmed".
      bindings: version.bindings.map((binding) => (binding.type === 'secret_text' ? { type: binding.type, name: binding.name } : { ...binding })),
    };
  }

  // ---- A secret: a new version from the latest one ------------------------
  //
  // As the code of Cloudflare's own tool has it ("versions secret put",
  // wrangler 4.171.0): a new version is made from the most recently uploaded
  // one, with the secret added (or, for null, taken out); it is the latest
  // from then on, and it is not live. A Worker with no version yet is refused
  // with error 10222 ("Please upload a version before modifying a secret").
  // "In a patch, env entries merge one binding at a time": every other
  // binding of the latest version stays as it was.
  function versionWithSecrets(target, env, annotations) {
    const latest = [...target.versions.values()].at(-1);
    // UNDOCUMENTED: the status that comes with error 10222.
    if (!latest) throw new Refusal(400, 10222, 'Please upload a version before modifying a secret.');
    const id = randomUUID();
    const { module: _module, scriptRuns: _runs, ...copied } = latest;
    const names = Object.keys(env);
    const version = {
      ...copied,
      id,
      number: target.nextNumber++,
      created_on: new Date(clock()).toISOString(),
      annotations,
      bindings: [...latest.bindings.filter((binding) => !names.includes(binding.name)), ...names.filter((name) => env[name] !== null).map((name) => ({ type: 'secret_text', name, text: env[name] }))],
    };
    target.versions.set(id, version);
    return version;
  }

  // The call itself: PATCH .../workers/{id or name}/versions/latest.
  // UNDOCUMENTED: that the Worker may be named by its id here. Cloudflare's
  // tool names it by name; "ID or name" is what the SDK's types say of the
  // calls that get and delete a version.
  function patchLatest(target, request, raw) {
    // The tool sends "Content-Type": "application/merge-patch+json".
    // UNDOCUMENTED: whether Cloudflare refuses another type. The fake does.
    if (!/^application\/merge-patch\+json\b/i.test(request.headers['content-type'] ?? '')) throw new Refusal(415, 10021, 'send application/merge-patch+json');
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Refusal(400, 10021, 'the body is not JSON');
    }
    // "A create or patch request can send bindings or env ... A request that
    // sends both fails with error 10021." The fake takes env and annotations
    // and nothing else: that is all the tool sends.
    for (const name of Object.keys(body ?? {})) {
      if (name !== 'env' && name !== 'annotations') throw new Refusal(400, 10021, `the fake takes env and annotations in a patch of the latest version; not ${name}`);
    }
    const env = body?.env;
    if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length === 0) throw new Refusal(400, 10021, 'env must name at least one binding');
    const values = {};
    for (const [name, entry] of Object.entries(env)) {
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Refusal(400, 10021, 'a binding needs a name that a script can read from its env');
      if (entry === null) {
        values[name] = null;
        continue;
      }
      // The fake knows one kind here, the one the tool sends:
      // { "type": "secret_text", "text": "<value>" }.
      if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'text,type' || entry.type !== 'secret_text' || typeof entry.text !== 'string' || entry.text === '') {
        throw new Refusal(400, 10021, `env.${name} must be null or { "type": "secret_text", "text": "<value>" }`);
      }
      values[name] = entry.text;
    }
    const annotations = body.annotations ?? {};
    for (const [name, value] of Object.entries(annotations)) {
      if (!['workers/message', 'workers/tag'].includes(name) || typeof value !== 'string') throw new Refusal(400, 10021, `annotation ${name} is not one this call takes`);
    }
    if (Buffer.byteLength(annotations['workers/tag'] ?? '') > 100) throw new Refusal(400, 10021, 'workers/tag is longer than 100 bytes');
    // UNDOCUMENTED: what the answer holds. The tool reads only the new
    // version's id from it. The fake answers the version as a read gives it,
    // bindings listed, a secret by name and type and never with its text.
    return publicVersion(target, versionWithSecrets(target, values, { ...annotations, 'workers/triggered_by': 'secret' }));
  }

  // "List all versions for a Worker", in pages. UNDOCUMENTED: the order (the
  // fake gives the newest first), the default page size, and what a page
  // past the end answers (the fake: an empty list).
  function listVersions(target, url) {
    const whole = (name, fallback) => {
      const text = url.searchParams.get(name);
      if (text === null) return fallback;
      if (!/^[1-9]\d{0,5}$/.test(text)) throw new Refusal(400, 10021, `${name} must be a whole number from 1`);
      return Number(text);
    };
    const page = whole('page', 1);
    const perPage = whole('per_page', 20);
    if (perPage > 100) throw new Refusal(400, 10021, 'per_page is at most 100');
    const all = [...target.versions.values()].reverse();
    return all.slice((page - 1) * perPage, page * perPage).map((version) => publicVersion(target, version));
  }

  // version_id "can be a UUID, a UUID prefix (minimum length 8), or the
  // literal "latest"".
  function findVersion(target, key) {
    const all = [...target.versions.values()];
    const found = key === 'latest' ? all.at(-1) : all.find((version) => version.id === key || (key.length >= 8 && version.id.startsWith(key)));
    // UNDOCUMENTED: the status of a version that is gone. The pages say only
    // that a deleted version "no longer appears in the version list".
    if (!found) throw new Refusal(404, 10021, 'This version does not exist.');
    return found;
  }

  // ---- Deployments --------------------------------------------------------

  function createDeployment(workerName, body, { force = false } = {}) {
    void force; // "the deployment will be created even if normally blocked": nothing here blocks one
    const target = worker(workerName);
    for (const name of Object.keys(body ?? {})) {
      if (!['strategy', 'versions', 'annotations'].includes(name)) throw new Refusal(400, 10021, `${name} is not a field of a deployment`);
    }
    // strategy: required, and the only value is "percentage".
    if (body.strategy !== 'percentage') throw new Refusal(400, 10021, 'strategy must be "percentage"');
    // "Each object must contain a version_id UUID and a percentage;
    // percentages across all objects must total 100."
    if (!Array.isArray(body.versions) || body.versions.length === 0 || body.versions.length > 2) {
      throw new Refusal(400, 10021, 'versions must name one or two versions');
    }
    // "You can only create a deployment with the last 100 uploaded versions of
    // your Worker."
    const recent = [...target.versions.keys()].slice(-deployableVersions);
    let total = 0;
    for (const entry of body.versions) {
      if (Object.keys(entry ?? {}).sort().join(',') !== 'percentage,version_id') {
        throw new Refusal(400, 10021, 'a deployed version holds exactly version_id and percentage');
      }
      // UNDOCUMENTED: the status and wording of these two refusals.
      if (!target.versions.has(entry.version_id)) throw new Refusal(404, 10021, `version ${entry.version_id} does not exist`);
      if (!recent.includes(entry.version_id)) {
        throw new Refusal(400, 10021, `version ${entry.version_id} is not among the ${deployableVersions} most recent`);
      }
      // "percentage: number, required, minimum 0.01, maximum 100."
      if (typeof entry.percentage !== 'number' || entry.percentage < 0.01 || entry.percentage > 100) {
        throw new Refusal(400, 10021, 'percentage must be between 0.01 and 100');
      }
      total += entry.percentage;
    }
    if (Math.abs(total - 100) > 1e-9) throw new Refusal(400, 10021, 'percentages must total 100');
    const annotations = body.annotations ?? {};
    for (const [name, value] of Object.entries(annotations)) {
      if (!['workers/message', 'workers/triggered_by'].includes(name) || typeof value !== 'string') {
        throw new Refusal(400, 10021, `annotation ${name} is not one a deployment takes`);
      }
    }
    // "workers/message" max 1000.
    if ((annotations['workers/message'] ?? '').length > 1000) throw new Refusal(400, 10021, 'workers/message is longer than 1000');
    const deployment = {
      id: randomUUID(),
      created_on: new Date(clock()).toISOString(),
      source: 'api',
      strategy: 'percentage',
      versions: body.versions.map((entry) => ({ percentage: entry.percentage, version_id: entry.version_id })),
      annotations,
      author_email: 'fake@example.invalid',
    };
    target.deployments.unshift(deployment);
    return deployment;
  }

  // ---- A D1 database: one statement ---------------------------------------
  //
  // POST /accounts/{account_id}/d1/database/{database_id}/query, the body
  // { sql, params }, "params: Array<string>" (the SDK's types). The answer's
  // result is a list with one entry for each statement: { results, success,
  // meta }. The fake takes one statement a call, the only form the step
  // sends, and refuses the SDK's other form ({ batch }). UNDOCUMENTED: the
  // status, code and wording of a statement that the database refuses, and of
  // a database that is not there; that a statement's own rows (RETURNING)
  // come back in "results"; and that a statement that fails changes nothing
  // (as SQLite has it for one statement).
  async function queryDatabase(databaseId, body) {
    const database = databases.get(databaseId);
    if (!database) throw new Refusal(404, 7404, 'The database could not be found.');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, 10021, 'the body must be { sql, params }');
    for (const name of Object.keys(body)) {
      if (!['sql', 'params'].includes(name)) throw new Refusal(400, 10021, `${name} is not a field the fake takes in this call`);
    }
    if (typeof body.sql !== 'string' || body.sql.trim() === '') throw new Refusal(400, 10021, 'sql must be a statement');
    const params = body.params ?? [];
    if (!Array.isArray(params) || !params.every((value) => typeof value === 'string')) throw new Refusal(400, 10021, 'params must be a list of strings');
    let out;
    try {
      out = await database.prepare(body.sql).bind(...params).all();
    } catch (error) {
      throw new Refusal(400, 7500, String(error?.message ?? error));
    }
    return [{ results: out.results, success: true, meta: out.meta ?? {} }];
  }

  // ---- Zones and their redirect rules -------------------------------------
  // A zone of the account: any name of two labels that a test did not refuse,
  // or one a test added (addZone). READ, in Cloudflare's pages: List Zones
  // (GET /zones, filtered by name and account.id) and the Rulesets API's zone
  // entry point for the phase http_request_dynamic_redirect (GET answers 404
  // while there is none; PUT { rules } replaces every rule, and makes the
  // entry point if there is none). A redirect rule ("Single Redirects") runs
  // before the request reaches the Worker. The fake applies only the rules of
  // the form the publisher writes: http.host eq "<host>", sent to
  // concat("https://<host>", http.request.uri.path), with the query kept.
  function zoneNamed(name) {
    const lower = String(name).toLowerCase();
    if (refusedZones.includes(lower)) return null;
    if (!zones.has(lower)) {
      if (lower.split('.').length !== 2) return null;
      zones.set(lower, { id: createHash('sha256').update(`zone:${lower}`).digest('hex').slice(0, 32), name: lower, rules: null });
    }
    return zones.get(lower);
  }
  const zoneById = (id) => [...zones.values()].find((zone) => zone.id === id) ?? null;

  function checkRule(rule) {
    if (!rule || typeof rule !== 'object') throw new Refusal(400, 20021, 'each rule is an object');
    if (rule.action !== 'redirect') throw new Refusal(400, 20021, 'a rule of this phase has the action "redirect"');
    if (typeof rule.expression !== 'string' || !rule.expression) throw new Refusal(400, 20021, 'a rule needs an expression');
    const target = rule.action_parameters?.from_value?.target_url;
    if (!target || (typeof target.value !== 'string' && typeof target.expression !== 'string')) throw new Refusal(400, 20021, 'a redirect needs a target_url with a value or an expression');
    const code = rule.action_parameters.from_value.status_code ?? 301;
    if (![301, 302, 303, 307, 308].includes(code)) throw new Refusal(400, 20021, 'status_code is one of 301, 302, 303, 307, 308');
  }

  function setRules(zone, rules) {
    if (!Array.isArray(rules)) throw new Refusal(400, 20021, 'rules must be a list');
    rules.forEach(checkRule);
    zone.rules = rules.map((rule) => ({ ...structuredClone(rule), id: rule.id ?? randomUUID().replace(/-/g, ''), version: '1', last_updated: new Date(clock()).toISOString() }));
    return { id: `${zone.id.slice(0, 16)}-redirects`, kind: 'zone', phase: 'http_request_dynamic_redirect', rules: zone.rules };
  }

  // The redirect that the zone of a host answers for a request, or null.
  function zoneRedirect(url) {
    const host = url.hostname.toLowerCase();
    const labels = host.split('.');
    for (let i = 0; i <= labels.length - 2; i += 1) {
      const zone = zones.get(labels.slice(i).join('.'));
      if (!zone) continue;
      if (!zone.rules) return null;
      for (const rule of zone.rules) {
        if (rule.enabled === false) continue;
        const on = /^http\.host eq "([^"]+)"$/.exec(rule.expression);
        if (!on || on[1] !== host) continue;
        const from = rule.action_parameters.from_value;
        const to = /^concat\("(https:\/\/[^"]+)", http\.request\.uri\.path\)$/.exec(from.target_url.expression ?? '');
        if (!to) throw new Error(`The fake applies no redirect rule of this form: ${JSON.stringify(from.target_url)}`);
        const query = from.preserve_query_string ? url.search : '';
        return new Response(null, { status: from.status_code ?? 301, headers: { location: `${to[1]}${url.pathname}${query}` } });
      }
      return null;
    }
    return null;
  }

  // ---- The HTTP server ----------------------------------------------------

  async function route(request, raw) {
    const url = new URL(request.url, 'http://fake');
    const method = request.method;
    const json = () => {
      if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) throw new Refusal(415, 10021, 'send application/json');
      try {
        return JSON.parse(raw.toString('utf8'));
      } catch {
        throw new Refusal(400, 10021, 'the body is not JSON');
      }
    };
    let match;

    const d1 = `/client/v4/accounts/${accountId}/d1/database/`;
    if (url.pathname.startsWith(d1)) {
      requireApiToken(request);
      if (method === 'POST' && (match = /^([^/]+)\/query$/.exec(url.pathname.slice(d1.length)))) {
        return { status: 200, body: envelope(await queryDatabase(decodeURIComponent(match[1]), json())) };
      }
      throw new Refusal(404, 7003, 'No route for that URI');
    }

    if (method === 'GET' && url.pathname === '/client/v4/zones') {
      requireApiToken(request);
      const name = url.searchParams.get('name');
      const of = url.searchParams.get('account.id');
      if (!name) throw new Refusal(400, 1001, 'the fake lists zones by name only');
      const zone = of && of !== accountId ? null : zoneNamed(name);
      return { status: 200, body: envelope(zone ? [{ id: zone.id, name: zone.name, status: 'active', account: { id: accountId } }] : []) };
    }
    if ((match = /^\/client\/v4\/zones\/([^/]+)\/rulesets\/phases\/([^/]+)\/entrypoint$/.exec(url.pathname))) {
      requireApiToken(request);
      const zone = zoneById(decodeURIComponent(match[1]));
      if (!zone) throw new Refusal(404, 1001, 'no zone of that id on this account');
      if (match[2] !== 'http_request_dynamic_redirect') throw new Refusal(404, 7003, 'the fake keeps the redirect phase only');
      if (method === 'GET') {
        if (!zone.rules) throw new Refusal(404, 10003, 'could not find entrypoint ruleset in the http_request_dynamic_redirect phase');
        return { status: 200, body: envelope({ id: `${zone.id.slice(0, 16)}-redirects`, kind: 'zone', phase: 'http_request_dynamic_redirect', rules: zone.rules }) };
      }
      if (method === 'PUT') return { status: 200, body: envelope(setRules(zone, json().rules)) };
      throw new Refusal(405, 7001, 'method not allowed');
    }

    const prefix = `/client/v4/accounts/${accountId}/workers`;
    if (!url.pathname.startsWith(`${prefix}/`)) throw new Refusal(404, 7003, 'No route for that URI');
    const rest = url.pathname.slice(prefix.length);

    if (method === 'POST' && rest === '/assets/upload') return uploadFiles(request, url, raw);

    // Every other call takes the account's API token.
    requireApiToken(request);

    if (method === 'POST' && (match = /^\/scripts\/([^/]+)\/assets-upload-session$/.exec(rest))) {
      // UNDOCUMENTED: whether the Worker must exist before its files are
      // registered. Cloudflare's own sample creates the Worker first; the fake
      // insists on that order.
      worker(decodeURIComponent(match[1]));
      return { status: 200, body: envelope(startSession(decodeURIComponent(match[1]), json())) };
    }
    if (method === 'POST' && rest === '/workers') return { status: 200, body: envelope(createWorker(json())) };
    if (method === 'GET' && (match = /^\/workers\/([^/]+)$/.exec(rest))) {
      return { status: 200, body: envelope(publicWorker(workerByIdOrName(decodeURIComponent(match[1])))) };
    }
    if (method === 'POST' && (match = /^\/workers\/([^/]+)\/versions$/.exec(rest))) {
      const target = workerByIdOrName(decodeURIComponent(match[1]));
      return { status: 200, body: envelope(createVersion(target, url, json())) };
    }
    if (method === 'PATCH' && (match = /^\/workers\/([^/]+)\/versions\/latest$/.exec(rest))) {
      return { status: 200, body: envelope(patchLatest(workerByIdOrName(decodeURIComponent(match[1])), request, raw)) };
    }
    if (method === 'GET' && (match = /^\/workers\/([^/]+)\/versions$/.exec(rest))) {
      return { status: 200, body: envelope(listVersions(workerByIdOrName(decodeURIComponent(match[1])), url)) };
    }
    if (method === 'GET' && (match = /^\/workers\/([^/]+)\/versions\/([^/]+)$/.exec(rest))) {
      const target = workerByIdOrName(decodeURIComponent(match[1]));
      return { status: 200, body: envelope(publicVersion(target, findVersion(target, decodeURIComponent(match[2])))) };
    }
    // Custom Domains: a host name attached to a Worker. Written from the
    // pages on Custom Domains (a host is routed whole to one Worker; the
    // zone must be the account's own). The PUT body's fields are those of
    // DomainUpdateParams in Cloudflare's own TypeScript library (package
    // cloudflare 7.5.0): hostname, service and zone_id, where environment is
    // retired; the fake refuses any other field, so that a retired one is
    // not sent. UNDOCUMENTED here: the answer, that GET lists them, and that
    // the fake takes any host whose zone a test did not refuse (refuseZone).
    if (method === 'PUT' && rest === '/domains') {
      const body = json();
      const extra = Object.keys(body ?? {}).filter((k) => !['hostname', 'service', 'zone_id'].includes(k));
      if (extra.length) throw new Refusal(400, 100117, `unknown field${extra.length === 1 ? '' : 's'} ${extra.join(', ')}: the fields are hostname, service and zone_id`);
      const hostname = String(body.hostname ?? '').toLowerCase();
      if (!hostname || typeof body.service !== 'string') throw new Refusal(400, 100117, 'hostname and service are required');
      worker(body.service);
      if (refusedZones.some((zone) => hostname === zone || hostname.endsWith(`.${zone}`))) throw new Refusal(409, 100116, `the zone of ${hostname} is not on this account`);
      const other = domains.get(hostname);
      if (other && other !== body.service && !domainsMove) throw new Refusal(409, 100117, `${hostname} is already attached to ${other}`);
      domains.set(hostname, body.service);
      return { status: 200, body: envelope({ id: createHash('sha256').update(hostname).digest('hex').slice(0, 32), hostname, service: body.service, ...(body.zone_id ? { zone_id: body.zone_id } : {}) }) };
    }
    if (method === 'GET' && rest === '/domains') {
      if (listGate) {
        const gate = listGate;
        gate.waiting += 1;
        if (gate.waiting >= gate.count) gate.open();
        await gate.opened;
      }
      return { status: 200, body: envelope([...domains.entries()].map(([hostname, service]) => ({ hostname, service }))) };
    }
    if (method === 'POST' && (match = /^\/scripts\/([^/]+)\/subdomain$/.exec(rest))) {
      return { status: 200, body: envelope(setSubdomain(decodeURIComponent(match[1]), json())) };
    }
    if (method === 'POST' && (match = /^\/scripts\/([^/]+)\/deployments$/.exec(rest))) {
      const force = url.searchParams.get('force') === 'true';
      return { status: 200, body: envelope(createDeployment(decodeURIComponent(match[1]), json(), { force })) };
    }
    if (method === 'GET' && (match = /^\/scripts\/([^/]+)\/deployments$/.exec(rest))) {
      // "The first deployment in the list is the latest deployment actively
      // serving traffic."
      return { status: 200, body: envelope({ deployments: worker(decodeURIComponent(match[1])).deployments }) };
    }
    throw new Refusal(404, 7003, 'No route for that URI');
  }

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const raw = Buffer.concat(chunks);
      const entry = { method: request.method, path: request.url, bytes: raw.length, status: null };
      calls.push(entry);
      let answer;
      try {
        answer = await route(request, raw);
      } catch (error) {
        if (!(error instanceof Refusal)) {
          answer = { status: 500, body: { result: null, success: false, errors: [{ code: 10001, message: `fake broke: ${error.message}` }], messages: [] } };
        } else {
          answer = { status: error.status, body: { result: null, success: false, errors: [{ code: error.code, message: error.message }], messages: [] } };
        }
      }
      entry.status = answer.status;
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const apiBase = `http://127.0.0.1:${server.address().port}/client/v4`;

  // ---- The edge: answering a site's addresses -----------------------------

  function findAsset(version, pathname) {
    // UNDOCUMENTED in the pages we read in full: the exact rewrites behind each
    // html_handling value. The fake serves a page at its tidy address and
    // redirects the others to it, which is how the setting's names read.
    const mode = version.config.html_handling ?? 'auto-trailing-slash';
    const direct = version.files.get(pathname);
    if (mode === 'none') return direct ? { file: direct } : null;
    if (direct && !pathname.endsWith('.html')) return { file: direct };
    const tidy = (path) => {
      if (path.endsWith('/index.html')) {
        const folder = path.slice(0, -'index.html'.length);
        return mode === 'drop-trailing-slash' && folder !== '/' ? folder.slice(0, -1) : folder;
      }
      const bare = path.slice(0, -'.html'.length);
      return mode === 'force-trailing-slash' ? `${bare}/` : bare;
    };
    if (direct) return { redirect: tidy(pathname) };
    for (const candidate of [`${pathname}index.html`, `${pathname}/index.html`, `${pathname}.html`, `${pathname.replace(/\/$/, '')}.html`]) {
      if (!version.files.has(candidate)) continue;
      const home = tidy(candidate);
      return home === pathname ? { file: version.files.get(candidate) } : { redirect: home };
    }
    return null;
  }

  function fileResponse(file, status = 200) {
    const headers = {};
    if (file.contentType) headers['content-type'] = file.contentType;
    return new Response(file.bytes, { status, headers });
  }

  function assetResponse(version, request) {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const found = findAsset(version, pathname);
    if (found?.file) return fileResponse(found.file);
    if (found?.redirect) return new Response(null, { status: 307, headers: { location: found.redirect } });
    const mode = version.config.not_found_handling ?? 'none';
    if (mode === '404-page') {
      // The nearest 404.html, walking up from the request's folder.
      let folder = pathname.slice(0, pathname.lastIndexOf('/') + 1);
      for (;;) {
        const page = version.files.get(`${folder}404.html`);
        if (page) return fileResponse(page, 404);
        if (folder === '/') break;
        folder = folder.slice(0, folder.slice(0, -1).lastIndexOf('/') + 1);
      }
    }
    if (mode === 'single-page-application' && version.files.has('/index.html')) return fileResponse(version.files.get('/index.html'));
    return new Response(null, { status: 404 });
  }

  function runsScriptFirst(version, pathname) {
    const rules = version.config.run_worker_first;
    if (rules === true) return true;
    if (!Array.isArray(rules)) return false;
    // "glob patterns with * for deep matching and negative patterns with !
    // prefix. Negative patterns have precedence over non-negative patterns."
    const matches = (rule) =>
      new RegExp(`^${rule.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(pathname);
    return rules.filter((rule) => !rule.startsWith('!')).some(matches) && !rules.filter((rule) => rule.startsWith('!')).some((rule) => matches(rule.slice(1)));
  }

  async function runScript(version, request) {
    if (!version.module) {
      const file = join(moduleDir, `${version.id}.mjs`);
      await writeFile(file, version.moduleSource);
      version.module = (await import(pathToFileURL(file).href)).default;
    }
    const env = {};
    for (const binding of version.bindings) {
      if (binding.type === 'assets') {
        // "env.ASSETS.fetch(request) returns a response using the configured
        // HTML handling and missing-asset fallbacks."
        env[binding.name] = { fetch: async (input) => assetResponse(version, input instanceof Request ? input : new Request(input)) };
      } else if (binding.type === 'service') {
        // A link to another Worker of the account: its fetch reaches that
        // Worker, whatever host the address names.
        env[binding.name] = { fetch: async (input, init) => serviceFetch(binding.service, new Request(input, init)) };
      } else if (binding.type === 'secret_text' || binding.type === 'plain_text') {
        env[binding.name] = binding.text;
      } else if (binding.type === 'ratelimit') {
        env[binding.name] = { limit: async ({ key }) => ({ success: countRate(binding, key) }) };
      }
    }
    return version.module.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
  }

  // A rate limit's count: one window of the period for each namespace and
  // key, kept for the whole run of the fake. Answers whether this call is
  // within the limit.
  const rateWindows = new Map();
  function countRate(binding, key) {
    const id = `${binding.namespace_id}\0${key}`;
    const now = clock();
    let window = rateWindows.get(id);
    if (!window || now - window.start >= binding.simple.period * 1000) {
      window = { start: now, count: 0 };
      rateWindows.set(id, window);
    }
    window.count += 1;
    rateCalls.push({ namespace: binding.namespace_id, key });
    return window.count <= binding.simple.limit;
  }

  // What a linked Worker answers: its own handler, if a test gave it one, or
  // else its live version.
  async function serviceFetch(name, request) {
    const target = workers.get(name);
    if (!target) throw new Error(`The fake has no Worker "${name}" for a service binding to reach`);
    if (target.handler) return target.handler(request);
    const live = target.versions.get(target.deployments[0]?.versions[0]?.version_id);
    if (!live) throw new Error(`The Worker "${name}" has nothing live for a service binding to reach`);
    return serve(live, request);
  }

  // A rule of _redirects for a path, as the pages on redirects describe one:
  // "[source] [destination] [code?]", the default code 302, the top-most rule
  // for a source wins, a "*" splat and ":name" placeholders. Query strings
  // are not matched ("Query Parameters ❌"), and a request's own is kept.
  // UNDOCUMENTED: that the request's query string is carried over to the
  // destination. Proxying (200) is not played: the fake refuses such a file.
  function redirectFor(text, pathname, search) {
    if (!text) return null;
    for (const line of String(text).split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (!parts[0] || parts[0].startsWith('#') || parts.length < 2) continue;
      const [source, destination, code = '302'] = parts;
      if (!['301', '302', '303', '307', '308'].includes(code)) throw new Error(`The fake plays no _redirects rule with the code ${code}`);
      const names = [];
      const pattern = source.split(/(\*|:[A-Za-z]\w*)/).map((piece) => {
        if (piece === '*') { names.push('splat'); return '(.*)'; }
        if (/^:[A-Za-z]\w*$/.test(piece)) { names.push(piece.slice(1)); return '([^/]+)'; }
        return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      const m = new RegExp(`^${pattern}$`).exec(pathname);
      if (!m) continue;
      let to = destination;
      names.forEach((name, i) => { to = to.replace(`:${name}`, m[i + 1]); });
      if (search && !to.includes('?')) to += search;
      return new Response(null, { status: Number(code), headers: { location: to } });
    }
    return null;
  }

  async function serve(version, request) {
    const pathname = new URL(request.url).pathname;
    version.scriptRuns ??= [];
    if (version.moduleSource !== null && runsScriptFirst(version, pathname)) {
      version.scriptRuns.push(pathname);
      return runScript(version, request);
    }
    // "_redirects ... will be parsed by Workers and its rules will be applied
    // to static asset responses"; "Redirects are always followed, regardless
    // of whether or not an asset matches the incoming request"; they "are not
    // applied to requests served by your Worker code". So: after a script
    // that runs first, before any asset.
    const redirected = redirectFor(version.rules?._redirects, pathname, new URL(request.url).search);
    if (redirected) return redirected;
    // "By default, if you configure static assets and a Worker script,
    // Cloudflare checks for a matching asset first."
    const found = findAsset(version, decodeURIComponent(pathname));
    if (found || version.moduleSource === null) return assetResponse(version, request);
    version.scriptRuns.push(pathname);
    return runScript(version, request);
  }

  function versionFor(host) {
    const workersDev = `.${subdomain}.workers.dev`;
    let name = domains.get(host) ?? null;
    if (!name && host.endsWith(workersDev)) {
      const label = host.slice(0, -workersDev.length);
      if (workers.has(label)) {
        // "<YOUR_WORKER_NAME>.<YOUR_SUBDOMAIN>.workers.dev", if switched on.
        name = workers.get(label).subdomainEnabled ? label : null;
      } else {
        // A version's own address, as publicVersion() gave it out.
        for (const target of workers.values()) {
          if (!target.previewsEnabled || !label.endsWith(`-${target.name}`)) continue;
          const prefix = label.slice(0, -target.name.length - 1);
          const version = [...target.versions.values()].find((candidate) => candidate.id.slice(0, 8) === prefix);
          if (version) return version;
        }
      }
    }
    if (!name) return null;
    const live = workers.get(name).deployments[0];
    if (!live) return null;
    if (live.versions.length !== 1) throw new Error('The fake serves whole deployments only, not splits');
    return workers.get(name).versions.get(live.versions[0].version_id) ?? null;
  }

  // A fetch for the sites the fake hosts. It follows redirects within a site.
  async function siteFetch(input, init = {}) {
    let request = new Request(input, { ...init, redirect: 'manual' });
    for (let hop = 0; hop < 5; hop += 1) {
      // A zone's redirect rule answers before the request reaches the Worker.
      const ruled = zoneRedirect(new URL(request.url));
      const version = ruled ? null : versionFor(new URL(request.url).host);
      if (!ruled && !version) return new Response('The fake hosts nothing at this address', { status: 404 });
      const response = ruled ?? (await serve(version, request));
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location && init.redirect !== 'manual') {
        request = new Request(new URL(location, request.url), { headers: request.headers });
        continue;
      }
      return response;
    }
    throw new Error('Too many redirects');
  }

  return {
    apiBase,
    subdomain,
    calls,
    siteFetch,
    rateCalls,
    // What a person would have set up in Cloudflare beforehand, or what time
    // does to an account. None of this is a call the publisher makes.
    // A Worker that was there before the publisher came.
    // handler: what the Worker answers when another Worker reaches it over a
    // service binding, for a Worker whose own code is not the fake's business
    // (the lead store).
    addWorker(name, { previewsEnabled = true, subdomainEnabled = false, hideSwitches = false, handler = null } = {}) {
      const made = makeWorker(name, { subdomainEnabled, previewsEnabled });
      made.hideSwitches = hideSwitches;
      made.handler = handler;
    },
    // A version of such a Worker that a person deployed beforehand with
    // Cloudflare's own tool ("wrangler deploy"), with the bindings it was
    // given (the lead store's: its database as { type: 'd1', name: 'DB',
    // database_id }), live at once unless live is false. The fake does not
    // check these bindings, and the Worker still answers with its handler.
    // Answers the version's id.
    deployVersion(workerName, { bindings = [], live = true } = {}) {
      const target = worker(workerName);
      const id = randomUUID();
      target.versions.set(id, {
        id,
        number: target.nextNumber++,
        created_on: new Date(clock()).toISOString(),
        annotations: { 'workers/triggered_by': 'upload' },
        files: new Map(),
        config: {},
        rules: { _headers: null, _redirects: null },
        moduleSource: null,
        bindings: bindings.map((binding) => ({ ...binding })),
        assetsBinding: null,
        compatibility_date: '2026-07-01',
        main_module: 'worker.js',
      });
      if (live) createDeployment(workerName, { strategy: 'percentage', versions: [{ percentage: 100, version_id: id }] });
      return id;
    },
    // Two versions live at once, each for part of the traffic, as a person
    // splits them with Cloudflare's own tool.
    splitLive(workerName, first, second) {
      return createDeployment(workerName, { strategy: 'percentage', versions: [{ percentage: 50, version_id: first }, { percentage: 50, version_id: second }] });
    },
    // A D1 database of the account, made beforehand. database: anything with
    // the calls of D1's own binding (prepare, bind, all), like the lead
    // store's stand-in (lead-store/test/d1-standin.js), which the store's own
    // code may use at the same time.
    addDatabase(id, database) {
      databases.set(id, database);
    },
    // A person setting a secret of a Worker with Cloudflare's own tool
    // ("wrangler versions secret put"): the same new version as the call
    // makes (versionWithSecrets above), with no request. With deploy: true it
    // is "wrangler secret put", which makes the new version live at once.
    setSecret(workerName, name, text, { deploy = false } = {}) {
      const target = worker(workerName);
      const { id } = versionWithSecrets(target, { [name]: text }, { 'workers/triggered_by': 'secret' });
      if (deploy) createDeployment(workerName, { strategy: 'percentage', versions: [{ percentage: 100, version_id: id }] });
      return id;
    },
    // The same tool taking a secret away again ("wrangler versions secret
    // delete"): a new version without it.
    removeSecret(workerName, name) {
      return this.setSecret(workerName, name, null);
    },
    hasWorker: (name) => workers.has(name),
    // From here on: what "create a version" does with an "inherit" binding
    // that has nothing to carry. See checkBindings.
    nothingToCarry(what) {
      if (!['refuse', 'leave out'].includes(what)) throw new Error('nothingToCarry is "refuse" or "leave out"');
      whenNothingToCarry = what;
    },
    // A person deleting a Worker in the dashboard.
    removeWorker(name) {
      worker(name);
      workers.delete(name);
    },
    // A custom domain attached to a Worker, which a later module will do.
    attachDomain(host, workerName) {
      worker(workerName);
      domains.set(host, workerName);
    },
    // A host attached to another Worker moves to the one that asks (true), or is refused (false,
    // the default).
    domainsMove(on) { domainsMove = Boolean(on); },
    // The next listings of custom domains wait for each other: until `count` are waiting, or
    // `ms` have passed. Off again with null.
    holdDomainLists(hold) {
      if (!hold) { listGate?.open(); listGate = null; return; }
      let open;
      const opened = new Promise((r) => { open = r; });
      const timer = setTimeout(() => open(), hold.ms ?? 1000);
      timer.unref?.();
      listGate = { count: hold.count ?? 2, waiting: 0, opened, open: () => { clearTimeout(timer); open(); } };
    },
    // A custom domain taken off by hand, at Cloudflare's own dashboard.
    detachDomain(host) {
      domains.delete(host);
    },
    // The host names attached to a Worker, as the edge routes them.
    hostsOf: (workerName) => [...domains.entries()].filter(([, name]) => name === workerName).map(([host]) => host),
    // A zone that is not on the account: attaching a host in it is refused,
    // and List Zones does not name it.
    refuseZone(zone) {
      refusedZones.push(String(zone).toLowerCase());
    },
    // A zone of the account whose name is not of two labels (example.co.uk).
    addZone(name) {
      const lower = String(name).toLowerCase();
      zones.set(lower, { id: createHash('sha256').update(`zone:${lower}`).digest('hex').slice(0, 32), name: lower, rules: null });
    },
    // A redirect rule that a person wrote in the dashboard, beforehand.
    addRedirectRule(zoneName, rule) {
      const zone = zoneNamed(zoneName);
      if (!zone) throw new Error(`No zone ${zoneName}`);
      setRules(zone, [...(zone.rules ?? []), rule]);
    },
    // The zone's redirect rules as they stand, or null while it has none.
    redirectRulesOf: (zoneName) => structuredClone(zoneNamed(zoneName)?.rules ?? null),
    // "Versions older than 30 days are deleted, unless they are one of the
    // Worker's 100 most recent versions or are currently deployed."
    forgetVersion(workerName, versionId) {
      return worker(workerName).versions.delete(versionId);
    },
    forgetUploadedFiles() {
      store.clear();
    },
    inspect(workerName) {
      const target = worker(workerName);
      return {
        id: target.id,
        subdomainEnabled: target.subdomainEnabled,
        previewsEnabled: target.previewsEnabled,
        versions: [...target.versions.values()],
        deployments: target.deployments,
        liveVersionId: target.deployments[0]?.versions[0]?.version_id ?? null,
      };
    },
    storedFileCount: () => store.size,
    // Every upload token and completion token handed out so far, in order.
    issuedTokens: () => [...issued],
    async close() {
      await new Promise((done) => server.close(done));
      await rm(moduleDir, { recursive: true, force: true });
    },
  };
}
