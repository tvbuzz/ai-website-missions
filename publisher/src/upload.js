// The upload of one build, as Cloudflare's guide lays it out in three phases:
// "Registration of a manifest", "Upload of the assets", "Attach the assets when
// creating a Worker version". The real publish and the dry run both come
// through here, so what the dry run prints is what a publish sends.

import { cut } from './cloudflare-client.js';
import { leadStoreBindings, noTokenToCarry, tokenShownIn, TOKEN_NOT_SET } from './lead-store-link.js';
import { formBindings } from './form-options.js';

export const WORKER_MODULE_NAME = 'worker.js';
export const ASSETS_BINDING = 'ASSETS';

// Sent for a site whose settings name no handler. A version needs a script;
// this one only hands each request it gets to the static files. It runs for
// nothing that matches a file, since no path is named for it.
export const PASS_THROUGH_SCRIPT = `export default {
  async fetch(request, env) {
    return env.${ASSETS_BINDING}.fetch(request);
  },
};
`;

// What a version is beside its files and its script, read from the settings.
// It is saved with the version, and a copy that goes up again later goes up
// in the shape it had, not in the shape the settings have by then. The lead
// store is in it only for a site that names one, so that a site without one
// has the same shape, and the same digest, as before the link existed.
export function shapeOf(settings) {
  const shape = {
    compatibilityDate: settings.compatibilityDate,
    htmlHandling: settings.htmlHandling,
    notFoundHandling: settings.notFoundHandling,
    handlerPaths: settings.worker.paths ? [...settings.worker.paths] : null,
  };
  if (settings.leadStore) shape.leadStore = { service: settings.leadStore.service };
  // The form's options, the same way: only for a site that names any
  // (form-options.js).
  if (settings.form) shape.form = structuredClone(settings.form);
  return shape;
}

// The assets settings of a version, in Cloudflare's own field names.
export function assetConfig({ htmlHandling, notFoundHandling, handlerPaths }) {
  const config = { html_handling: htmlHandling, not_found_handling: notFoundHandling };
  if (handlerPaths) config.run_worker_first = [...handlerPaths];
  return config;
}

export function manifestOf(files) {
  const manifest = {};
  for (const file of files) manifest[file.path] = { hash: file.assetHash, size: file.size };
  return manifest;
}

const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

// The body of the "create a version" call. carryToken: for a site with a lead
// store, whether Cloudflare is asked to carry the store's token over from the
// version before (lead-store-link.js).
//
// draft: a version that goes up for a look only. It names no link to the
// lead store, so that its form reaches no store (lead-store-link.js).
export function versionBody({ shape, special, workerSource, completionToken, message, tag, carryToken = false, draft = false }) {
  const modules = [{ name: WORKER_MODULE_NAME, content_type: 'application/javascript+module', content_base64: base64(workerSource) }];
  // The API reference, on assets: _headers and _redirects files "should be
  // included as modules named _headers and _redirects with content type
  // text/plain."
  for (const name of Object.keys(special).sort()) {
    modules.push({ name, content_type: 'text/plain', content_base64: base64(special[name]) });
  }
  return {
    compatibility_date: shape.compatibilityDate,
    main_module: WORKER_MODULE_NAME,
    modules,
    // "Optionally, an assets binding can be provided if you wish to fetch and
    // serve assets from within your Worker code."
    // Then the form's plain options, for a site that names any: a draft gets
    // them too, since they hold nothing that reaches the store.
    bindings: [{ type: 'assets', name: ASSETS_BINDING }, ...leadStoreBindings(shape.leadStore, { carryToken, link: draft !== true }), ...formBindings(shape.form)],
    assets: { jwt: completionToken, config: assetConfig(shape) },
    // "Truncated to 1000 bytes if longer." / "Maximum 100 bytes."
    annotations: { 'workers/message': cut(message, 1000), 'workers/tag': cut(tag, 100) },
  };
}

// workerName: the Worker. shape: { compatibilityDate, htmlHandling,
// notFoundHandling, handlerPaths, and leadStore for a site that names one }.
// files: the build's file list. readBytes(file) gives a file's bytes.
//
// For a site with a lead store, the version is first asked for with the
// store's token carried over from the version before. If Cloudflare answers
// that there is none to carry, the version goes up without it, and the answer
// says so (leadStoreToken); with tokenOrNothing it does not go up at all, and
// the answer holds no version: for a copy that is sent again only to pick the
// token up.
//
// If Cloudflare takes the version that was asked for with the token, its
// "yes" is not taken for "carried": the bindings that its answer lists for
// the version are read (tokenShownIn). A version that was made without the
// token, with no refusal, is noted as "not set" and says so (tokenLeftOut);
// asked for as "token or nothing", it is at Cloudflare all the same, since
// asking was making, and it is answered as the version it is.
//
// draft: the version is a draft, sent for a look only. It goes up without
// the link to the lead store, with or without the token.
export async function sendBuild({ client, workerName, shape, files, special, workerSource, readBytes, message, tag, tokenOrNothing = false, draft = false }) {
  const byHash = new Map();
  for (const file of files) {
    const known = byHash.get(file.assetHash);
    if (known && known.sha256 !== file.sha256) {
      throw new Error(`"${known.path}" and "${file.path}" differ but share a short hash; this build cannot be sent`);
    }
    byHash.set(file.assetHash, file);
  }

  let sent = 0;
  // Phases 1 and 2. Answers the completion token.
  async function filesUp() {
    // Phase 1: the whole file list. "Include every file path the new version
    // needs, including unchanged files."
    const session = await client.startUploadSession(workerName, manifestOf(files));

    // Phase 2: only what Cloudflare asks for. "Each array in buckets contains a
    // list of file hashes which should be uploaded together."
    // "If all assets have been previously uploaded, buckets will be empty, and
    // jwt will contain a completion token."
    if (session.buckets.length === 0) return session.jwt;
    let completionToken = null;
    for (const bucket of session.buckets) {
      const parts = [];
      for (const hash of bucket) {
        const file = byHash.get(hash);
        if (!file) throw new Error(`Cloudflare asked for a file that is not in this build (hash ${hash})`);
        const bytes = await readBytes(file);
        parts.push({ hash, base64: Buffer.from(bytes).toString('base64'), contentType: file.contentType, path: file.path });
      }
      const answer = await client.uploadFiles(session.jwt, parts);
      sent += parts.length;
      if (answer.jwt) completionToken = answer.jwt;
    }
    if (!completionToken) {
      throw new Error('Every file that Cloudflare asked for was sent, but no completion token came back');
    }
    return completionToken;
  }

  // Phase 3: a version that holds the files, the settings and the script. It
  // is not live until a deployment names it.
  const create = (completionToken, carryToken) =>
    client.createVersion(workerName, versionBody({ shape, special, workerSource, completionToken, message, tag, carryToken, draft }));

  let version;
  let leadStoreToken = null;
  let tokenLeftOut = false;
  const completionToken = await filesUp();
  if (!shape.leadStore) {
    version = await create(completionToken, false);
  } else {
    try {
      version = await create(completionToken, true);
      leadStoreToken = tokenShownIn(version.bindings);
      tokenLeftOut = leadStoreToken === TOKEN_NOT_SET;
    } catch (error) {
      if (!noTokenToCarry(error)) throw error;
      leadStoreToken = TOKEN_NOT_SET;
      if (!tokenOrNothing) {
        // The files are all at Cloudflare now. Whether the refused call used
        // the completion token up is stated nowhere we read, so the file list
        // is registered once more, which answers with a token of its own.
        version = await create(await filesUp(), false);
      }
    }
  }

  return {
    versionId: version?.id ?? null,
    versionNumber: version?.number ?? null,
    urls: version?.urls ?? [],
    sent,
    reused: byHash.size - sent,
    leadStoreToken,
    // Only for a version that Cloudflare made, asked to carry the token over,
    // and whose listed bindings do not hold it.
    ...(tokenLeftOut ? { tokenLeftOut: true } : {}),
  };
}
