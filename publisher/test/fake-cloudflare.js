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
// (the live one, a version's preview address) from what was uploaded.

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
} = {}) {
  if (!apiToken || !accountId) throw new Error('The fake needs a made-up token and account id');

  const store = new Map(); // short hash -> { bytes, contentType }: files Cloudflare "has already"
  const sessions = new Map(); // upload token -> session
  const completions = new Map(); // completion token -> { workerName, manifest, issuedAt }
  const workers = new Map(); // name -> worker
  const domains = new Map(); // host -> worker name
  const calls = []; // every request received, for the tests to count
  const moduleDir = await mkdtemp(join(tmpdir(), 'fake-cloudflare-'));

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

    // The assets binding: { "type": "assets", "name": "<VARIABLE_NAME>" }.
    const bindings = body.bindings ?? [];
    if (!Array.isArray(bindings) || bindings.length > 1) throw new Refusal(400, 10021, 'the fake takes at most the one assets binding');
    for (const binding of bindings) {
      if (Object.keys(binding).sort().join(',') !== 'name,type' || binding.type !== 'assets' || !/^[A-Za-z_$][\w$]*$/.test(binding.name)) {
        throw new Refusal(400, 10021, 'the fake knows only the assets binding: { "type": "assets", "name": "<VARIABLE_NAME>" }');
      }
    }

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
      assetsBinding: bindings[0]?.name ?? null,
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
    };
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

  // ---- The HTTP server ----------------------------------------------------

  async function route(request, raw) {
    const url = new URL(request.url, 'http://fake');
    const prefix = `/client/v4/accounts/${accountId}/workers`;
    if (!url.pathname.startsWith(`${prefix}/`)) throw new Refusal(404, 7003, 'No route for that URI');
    const rest = url.pathname.slice(prefix.length);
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
    if (method === 'GET' && (match = /^\/workers\/([^/]+)\/versions\/([^/]+)$/.exec(rest))) {
      const target = workerByIdOrName(decodeURIComponent(match[1]));
      return { status: 200, body: envelope(publicVersion(target, findVersion(target, decodeURIComponent(match[2])))) };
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
    // "env.ASSETS.fetch(request) returns a response using the configured HTML
    // handling and missing-asset fallbacks."
    if (version.assetsBinding) env[version.assetsBinding] = { fetch: async (input) => assetResponse(version, input instanceof Request ? input : new Request(input)) };
    return version.module.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
  }

  async function serve(version, request) {
    const pathname = new URL(request.url).pathname;
    version.scriptRuns ??= [];
    if (version.moduleSource !== null && runsScriptFirst(version, pathname)) {
      version.scriptRuns.push(pathname);
      return runScript(version, request);
    }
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
      const version = versionFor(new URL(request.url).host);
      if (!version) return new Response('The fake hosts nothing at this address', { status: 404 });
      const response = await serve(version, request);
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
    // What a person would have set up in Cloudflare beforehand, or what time
    // does to an account. None of this is a call the publisher makes.
    // A Worker that was there before the publisher came.
    addWorker(name, { previewsEnabled = true, subdomainEnabled = false, hideSwitches = false } = {}) {
      makeWorker(name, { subdomainEnabled, previewsEnabled }).hideSwitches = hideSwitches;
    },
    hasWorker: (name) => workers.has(name),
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
