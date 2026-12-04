// A site's settings: a small JSON file beside the build, with no key in it.
//
//   site               our own id for the site, and the name of its record folder
//   workerName         the Worker's name on Cloudflare (default: the site id)
//   accountId          the Cloudflare account (or the variable CLOUDFLARE_ACCOUNT_ID)
//   previews           whether each version gets an address of its own before it is
//                      live (default true; such an address is public to whoever has it)
//   workersDev         whether the live site also answers at the Worker's own
//                      workers.dev address (default false). For a trial site that
//                      has no domain yet; a customer's site leaves it off
//   compatibilityDate  the Workers runtime date the script is written for
//   handler            path of the Worker's script, relative to the settings file;
//                      leave it out for a site with files only
//   handlerPaths       the paths the script runs for first, like ["/api/forms/*"];
//                      every other address is answered from the files
//   htmlHandling       how addresses of HTML pages are written (Cloudflare's names)
//   notFoundHandling   what an unknown address gets (Cloudflare's names)
//   plan               "free" or "paid": which file-count limit applies

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { assertNoKeys } from './redact.js';
import { PASS_THROUGH_SCRIPT } from './upload.js';
import {
  HTML_HANDLING,
  NOT_FOUND_HANDLING,
  MAX_FILES,
  WORKER_NAME,
  checkRunWorkerFirst,
} from './cloudflare-rules.js';

const KNOWN = new Set([
  'site',
  'workerName',
  'accountId',
  'previews',
  'workersDev',
  'compatibilityDate',
  'handler',
  'handlerPaths',
  'htmlHandling',
  'notFoundHandling',
  'plan',
]);

export async function loadSettings(path, { env = process.env } = {}) {
  let raw;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read settings "${path}": ${error.message}`);
  }
  return checkSettings(raw, { baseDir: dirname(resolve(path)), env });
}

export async function checkSettings(raw, { baseDir = process.cwd(), env = process.env } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Settings must be a JSON object');
  assertNoKeys(raw);
  for (const name of Object.keys(raw)) {
    if (!KNOWN.has(name)) throw new Error(`Settings: unknown field "${name}"`);
  }

  const site = raw.site;
  if (typeof site !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(site)) {
    throw new Error('Settings: "site" must be lower-case letters, digits and "-"');
  }

  const workerName = raw.workerName ?? site;
  if (typeof workerName !== 'string' || !WORKER_NAME.test(workerName)) {
    throw new Error(
      'Settings: "workerName" must be lower-case letters, digits and "-", start and end with a letter or digit, and be at most 54 characters, so that a version\'s address, which puts a prefix before the name, stays a valid host name',
    );
  }

  const accountId = raw.accountId ?? env.CLOUDFLARE_ACCOUNT_ID;
  if (typeof accountId !== 'string' || !/^[0-9a-f]{32}$/.test(accountId)) {
    throw new Error('Settings: "accountId" (or the variable CLOUDFLARE_ACCOUNT_ID) must be the 32 hexadecimal characters of a Cloudflare account id');
  }

  const previews = raw.previews ?? true;
  if (typeof previews !== 'boolean') throw new Error('Settings: "previews" must be true or false');

  const workersDev = raw.workersDev ?? false;
  if (typeof workersDev !== 'boolean') throw new Error('Settings: "workersDev" must be true or false');

  const compatibilityDate = raw.compatibilityDate;
  if (typeof compatibilityDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(compatibilityDate)) {
    throw new Error('Settings: "compatibilityDate" must be a date like "2026-12-01"');
  }

  const htmlHandling = raw.htmlHandling ?? 'auto-trailing-slash';
  if (!HTML_HANDLING.includes(htmlHandling)) {
    throw new Error(`Settings: "htmlHandling" must be one of ${HTML_HANDLING.join(', ')}`);
  }
  const notFoundHandling = raw.notFoundHandling ?? '404-page';
  if (!NOT_FOUND_HANDLING.includes(notFoundHandling)) {
    throw new Error(`Settings: "notFoundHandling" must be one of ${NOT_FOUND_HANDLING.join(', ')}`);
  }

  const plan = raw.plan ?? 'paid';
  if (!(plan in MAX_FILES)) throw new Error('Settings: "plan" must be "free" or "paid"');

  // A version always carries a script. With no handler named, it is the
  // built-in one that only hands requests to the files.
  let worker = { source: PASS_THROUGH_SCRIPT, paths: null, builtIn: true };
  if (raw.handler !== undefined && raw.handler !== null) {
    if (typeof raw.handler !== 'string') throw new Error('Settings: "handler" must be a file path');
    checkRunWorkerFirst(raw.handlerPaths);
    let source;
    try {
      source = await readFile(resolve(baseDir, raw.handler), 'utf8');
    } catch (error) {
      throw new Error(`Settings: could not read the handler "${raw.handler}": ${error.message}`);
    }
    checkHandlerSource(source, raw.handler);
    worker = { source, paths: [...raw.handlerPaths], builtIn: false };
  } else if (raw.handlerPaths !== undefined) {
    throw new Error('Settings: "handlerPaths" needs a "handler"');
  }

  return {
    site,
    workerName,
    accountId,
    previews,
    workersDev,
    compatibilityDate,
    htmlHandling,
    notFoundHandling,
    plan,
    worker,
  };
}

// The script goes up as one module. It must be a module with a default export,
// and it cannot pull in other files, since only this one file is sent.
export function checkHandlerSource(source, label = 'handler') {
  if (!/\bexport\s+default\b/.test(source)) {
    throw new Error(`${label}: the script must be an ES module with "export default { fetch }"`);
  }
  if (/^\s*import\s[^(]/m.test(source) || /\bimport\s*\(/.test(source) || /\brequire\s*\(/.test(source)) {
    throw new Error(`${label}: the script must be a single file with no imports; bundle it first`);
  }
}
