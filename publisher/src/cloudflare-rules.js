// What Cloudflare's documentation states about static assets, as constants and
// small pure functions. Each one names the page it was read from; the readme
// lists the pages with their dates. Nothing here talks to the network.

import { createHash } from 'node:crypto';

// "Individual file size: 25 MiB" (Workers limits page, static assets).
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

// "Files per Worker version: 20,000 (Free) / 100,000 (Paid)" (limits page).
export const MAX_FILES = { free: 20_000, paid: 100_000 };

// Two rule files. The guides say of each: "This file will not itself be served
// as a static asset". The API reference of the call that creates a version
// says they "should be included as modules named _headers and _redirects with
// content type text/plain". So the publisher reads them at the top of a build,
// leaves them out of the file list, and sends them beside the script.
export const SPECIAL_FILES = ['_headers', '_redirects'];

// The guides limit the rules, not the files: 100 header rules of 2,000
// characters a line, and 2,100 redirects of 1,000 characters a line. A file
// within those limits stays under 3 MiB; a larger one is refused before it is
// read into memory or copied into the record. The rule counts themselves are
// left to Cloudflare, which refuses a file that breaks them.
export const MAX_RULE_FILE_BYTES = 3 * 1024 * 1024;

// API reference, script upload, metadata.assets.config.
export const HTML_HANDLING = ['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none'];
export const NOT_FOUND_HANDLING = ['none', '404-page', 'single-page-application'];

// "When providing run_worker_first as an array, you can specify at most 100
// entries." (configuration and bindings guide)
export const MAX_RUN_WORKER_FIRST = 100;

// "`hash` represents a 32 hexadecimal character hash of the file". The guide
// names no algorithm in prose; this is its own sample, to the letter:
//
//   crypto.createHash("sha256")
//     .update(fileContent.toString("base64") + extension)
//     .digest("hex").slice(0, 32)
//
// where extension is the file's extension without its dot. Whether Cloudflare
// checks the hash against the bytes is not stated anywhere we read.
export function assetHash(bytes, path) {
  // As Node's extname() gives it: none for "name" or ".name"; case is kept.
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const extension = dot <= 0 ? '' : base.slice(dot + 1);
  return createHash('sha256')
    .update(Buffer.from(bytes).toString('base64') + extension)
    .digest('hex')
    .slice(0, 32);
}

// A Worker's name, as the publisher accepts it. The workers.dev page: names
// "Must be 63 characters or less" and "cannot begin or end with a dash". A
// version's address is "<version-prefix>-<worker-name>.<subdomain>.workers.dev"
// and one label of a host name holds 63 characters. The pages do not say how
// long the prefix is; 54 leaves room for eight characters and the dash.
export const WORKER_NAME = /^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/;

// "Rules must start with either '/' or '!/'. At least one non-negative rule
// must be provided" (API reference, run_worker_first as an array).
export function checkRunWorkerFirst(rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error('handlerPaths must list at least one path, like "/api/forms/*"');
  }
  if (rules.length > MAX_RUN_WORKER_FIRST) {
    throw new Error(`handlerPaths has ${rules.length} entries; Cloudflare takes at most ${MAX_RUN_WORKER_FIRST}`);
  }
  for (const rule of rules) {
    if (typeof rule !== 'string' || !(rule.startsWith('/') || rule.startsWith('!/'))) {
      throw new Error(`handlerPaths entry ${JSON.stringify(rule)} must start with "/" or "!/"`);
    }
  }
  if (!rules.some((rule) => rule.startsWith('/'))) {
    throw new Error('handlerPaths needs at least one entry that does not start with "!"');
  }
}

// Whether a path rule list sends this path to the script first. "The array
// supports glob patterns with * for deep matching and negative patterns with !
// prefix. Negative patterns have precedence over non-negative patterns."
// The dry run uses it to warn about files that the script would stand in
// front of. Cloudflare's own matcher is theirs; the readme lists it as unproven.
export function runsWorkerFirst(rules, pathname) {
  if (rules === true) return true;
  if (!Array.isArray(rules)) return false;
  const matches = (rule) => {
    const pattern = rule
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(pathname);
  };
  const negative = rules.filter((rule) => rule.startsWith('!')).map((rule) => rule.slice(1));
  const positive = rules.filter((rule) => !rule.startsWith('!'));
  return positive.some(matches) && !negative.some(matches);
}
