// A site's settings: a small JSON file beside the build, with no key in it.
//
//   site               our own id for the site, and the name of its record folder
//   workerName         the Worker's name on Cloudflare (default: the site id)
//   adoptWorker        true says in so many words: a Worker of that name is there
//                      already, and it is this site's to use. Without it the
//                      publisher stops at a Worker that its record did not create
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
//   leadStore          { "service": "<name>" }: the lead store's Worker, which the
//                      script reaches to keep an enquiry. Every version then names
//                      that link, and carries the site's token for the store over
//                      from the version before (lead-store-link.js). Leave it out
//                      for a site with no form to keep
//   form               the form's plain options, which the form function reads:
//                      { "allowedOrigin", "rateLimit" }, and "path", "thanks",
//                      "visitorCookie" and "campaignTags" for a folder whose
//                      build.json records none: where it does, those come from
//                      the build, and one said here must say the same
//                      (form-options.js). Needs a handler that reads them
//   htmlHandling       how addresses of HTML pages are written (Cloudflare's names)
//   notFoundHandling   what an unknown address gets (Cloudflare's names)
//   plan               "free" or "paid": which file-count limit applies

import { readFile, lstat, realpath } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { assertNoKeys } from './redact.js';
import { PASS_THROUGH_SCRIPT } from './upload.js';
import { checkLeadStore } from './lead-store-link.js';
import { checkForm } from './form-options.js';
import {
  HTML_HANDLING,
  NOT_FOUND_HANDLING,
  MAX_FILES,
  WORKER_NAME,
  checkRunWorkerFirst,
} from './cloudflare-rules.js';

// One script file. Cloudflare's own limits on a Worker's size are lower on a
// free plan and counted after compression; this only stops a wrong file early.
const MAX_HANDLER_BYTES = 10 * 1024 * 1024;

const KNOWN = new Set([
  'site',
  'workerName',
  'adoptWorker',
  'accountId',
  'previews',
  'workersDev',
  'compatibilityDate',
  'handler',
  'handlerPaths',
  'leadStore',
  'form',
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

  const adoptWorker = raw.adoptWorker ?? false;
  if (typeof adoptWorker !== 'boolean') throw new Error('Settings: "adoptWorker" must be true or false');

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
    // The script is published, so it is held to the settings file's own
    // folder: a path that leads out of it, or a link, could send up any
    // readable file of the machine.
    const base = resolve(baseDir);
    const path = resolve(base, raw.handler);
    if (!path.startsWith(base + sep)) {
      throw new Error(`Settings: the handler "${raw.handler}" must be a file in the settings file's own folder, or below it`);
    }
    let source;
    try {
      const found = await lstat(path);
      if (!found.isFile()) throw new Error('it is a link or a folder, not a regular file');
      // A folder on the way that is a link, or a second name for a file that
      // lies elsewhere, would lead out of the settings file's folder.
      const realBase = await realpath(base);
      if (!(await realpath(path)).startsWith(realBase + sep)) throw new Error('a folder on its way is a link that leads out of the settings file\'s folder');
      if (found.nlink > 1) throw new Error('it is a hard link: the same file has another name somewhere');
      if (found.size > MAX_HANDLER_BYTES) throw new Error(`it is ${found.size} bytes; the publisher takes at most ${MAX_HANDLER_BYTES}`);
      source = await readFile(path, 'utf8');
    } catch (error) {
      throw new Error(`Settings: could not read the handler "${raw.handler}": ${error.message}`);
    }
    checkHandlerSource(source, raw.handler);
    worker = { source, paths: [...raw.handlerPaths], builtIn: false };
  } else if (raw.handlerPaths !== undefined) {
    throw new Error('Settings: "handlerPaths" needs a "handler"');
  }

  const leadStore = checkLeadStore(raw.leadStore, { workerName, hasHandler: !worker.builtIn });
  const form = checkForm(raw.form, { handlerSource: worker.builtIn ? null : worker.source });

  return {
    site,
    workerName,
    adoptWorker,
    accountId,
    previews,
    workersDev,
    compatibilityDate,
    htmlHandling,
    notFoundHandling,
    plan,
    worker,
    leadStore,
    form,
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
