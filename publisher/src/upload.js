// The upload of one build, as Cloudflare's guide lays it out in three phases:
// "Registration of a manifest", "Upload of the assets", "Attach the assets when
// creating a Worker version". The real publish and the dry run both come
// through here, so what the dry run prints is what a publish sends.

import { cut } from './cloudflare-client.js';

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

// The body of the "create a version" call.
export function versionBody({ shape, special, workerSource, completionToken, message, tag }) {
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
    bindings: [{ type: 'assets', name: ASSETS_BINDING }],
    assets: { jwt: completionToken, config: assetConfig(shape) },
    // "Truncated to 1000 bytes if longer." / "Maximum 100 bytes."
    annotations: { 'workers/message': cut(message, 1000), 'workers/tag': cut(tag, 100) },
  };
}

// workerName: the Worker. shape: { compatibilityDate, htmlHandling,
// notFoundHandling, handlerPaths }. files: the build's file list.
// readBytes(file) gives a file's bytes.
export async function sendBuild({ client, workerName, shape, files, special, workerSource, readBytes, message, tag }) {
  const byHash = new Map();
  for (const file of files) {
    const known = byHash.get(file.assetHash);
    if (known && known.sha256 !== file.sha256) {
      throw new Error(`"${known.path}" and "${file.path}" differ but share a short hash; this build cannot be sent`);
    }
    byHash.set(file.assetHash, file);
  }

  // Phase 1: the whole file list. "Include every file path the new version
  // needs, including unchanged files."
  const session = await client.startUploadSession(workerName, manifestOf(files));

  // Phase 2: only what Cloudflare asks for. "Each array in buckets contains a
  // list of file hashes which should be uploaded together."
  let completionToken = null;
  let sent = 0;
  if (session.buckets.length === 0) {
    // "If all assets have been previously uploaded, buckets will be empty, and
    // jwt will contain a completion token."
    completionToken = session.jwt;
  } else {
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
  }

  // Phase 3: a version that holds the files, the settings and the script. It
  // is not live until a deployment names it.
  const version = await client.createVersion(
    workerName,
    versionBody({ shape, special, workerSource, completionToken, message, tag }),
  );

  return { versionId: version.id, versionNumber: version.number, urls: version.urls, sent, reused: byHash.size - sent };
}
