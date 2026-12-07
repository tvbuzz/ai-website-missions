// The form's plain options, and the stop for a form that a published site
// would not answer.
//
// The form function (core/foundation/forms/lead-handler.js) reads, beside the
// lead store's link and token, a few plain options from its env:
//
//   LEAD_PATH        the form's address on the site (its own default /api/lead)
//   THANKS_PATH      where a plain form post is sent after success
//   ALLOWED_ORIGIN   the pages' origin, when the function runs on another host
//   VISITOR_COOKIE   "on" sets the cookie that recognises a returning visitor
//   LEAD_LIMITER     a Cloudflare rate limit binding, a first fence against bursts
//   CAMPAIGN_TAGS    the site's way with campaign tags: "none" drops every tag
//   CAMPAIGN_FROM_ADDRESS  "on" reads tags from the address of the page a plain
//                    form was sent from; sent with CAMPAIGN_TAGS "unasked" alone
//
// None is a secret. The site's own settings give LEAD_PATH, THANKS_PATH,
// VISITOR_COOKIE and CAMPAIGN_TAGS (with CAMPAIGN_FROM_ADDRESS, which follows from
// it), recorded by the generator in build.json (formOfBuild, below). The go-live
// settings give ALLOWED_ORIGIN and LEAD_LIMITER under "form", and those other
// four there only for a folder whose build records none. Every version of the
// site goes up with them, as bindings beside its files. They are part
// of what a version is: in its shape and its digest, so a change of option is a
// new version, and a copy that goes up again later goes up with the options it
// was saved with.
//
// Each line below says where the shape of a binding was read:
//
//   READ      in Cloudflare's own published code, named with it
//   ASSUMED   read nowhere; a real run must show it (readme, "What only a real
//             run can show")
//
// Cloudflare's developer pages were out of reach when this was written, as for
// lead-store-link.js. What stood in for them: the types of Cloudflare's SDK (npm
// package "cloudflare" 7.5.0, resources/workers/beta/workers/versions.d.ts) and
// the code of its command-line tool (npm package "wrangler" 4.171.0).

import { runsWorkerFirst } from './cloudflare-rules.js';
import { readTags, textOf } from './draft.js';

// The names the form function reads. Its names, not ours to choose: a test
// (test/form-options.test.js) holds the two files to the same names.
// A site's script that does not read an option, like a handler of the site's
// own, gets it refused where the go-live settings name it (checkForm); from the
// build, it is left out or refused by what it would leave undone
// (formOptionsOf). The core's form function reads them all.
export const LEAD_PATH = 'LEAD_PATH';
export const THANKS_PATH = 'THANKS_PATH';
export const ALLOWED_ORIGIN = 'ALLOWED_ORIGIN';
export const VISITOR_COOKIE = 'VISITOR_COOKIE';
export const LEAD_LIMITER = 'LEAD_LIMITER';
export const CAMPAIGN_TAGS = 'CAMPAIGN_TAGS';
export const CAMPAIGN_FROM_ADDRESS = 'CAMPAIGN_FROM_ADDRESS';
// The three ways with campaign tags that a site's build chooses from
// (core/foundation/forms/campaign.js). "none" changes what the function does:
// it drops campaign tags from every post. "unasked", the way of a site that
// serves only places with no consent rule, also has the function read the tags
// from the address of the page a plain form was sent from, with scripts off:
// the build writes CAMPAIGN_FROM_ADDRESS "on" into its sketch for that way
// alone, and so does this module. One setting, so that the two cannot disagree.
const CAMPAIGN_WAYS = ['none', 'after_yes', 'unasked'];

// Where the form function answers when nothing says otherwise.
export const DEFAULT_LEAD_PATH = '/api/lead';

// Which setting goes to which name.
const NAME_OF = { path: LEAD_PATH, thanks: THANKS_PATH, allowedOrigin: ALLOWED_ORIGIN, visitorCookie: VISITOR_COOKIE, rateLimit: LEAD_LIMITER, campaignTags: CAMPAIGN_TAGS };
const ORDER = Object.keys(NAME_OF);

// A form address: one or more segments of letters, digits, ".", "_", "~" and
// "-", none of them "." or "..", with or without a "/" at the end, at most 300
// characters. The form function compares the request's path with it letter
// for letter, so a character that a browser writes another way would never
// match.
const FORM_PATH = /^(\/[A-Za-z0-9._~-]+)+\/?$/;
// The thank-you page: an address on the site. The form function sends a
// visitor there as it is (env.THANKS_PATH is not checked again), so it must
// not lead to another host: "/" and no second "/" after it.
const THANKS = /^\/(?!\/)[A-Za-z0-9/._~-]{0,300}$/;
// ASSUMED: that a rate limit namespace is named by a whole number written as
// text. The SDK types say only "Identifier of the rate limit namespace to bind
// to", a string; the number form is from memory of Cloudflare's pages.
const NAMESPACE_ID = /^[1-9][0-9]{0,9}$/;

// The form part of a site's settings, checked. Answers null when there is none.
// handlerSource: the site's script, or null for the built-in one.
export function checkForm(raw, { handlerSource }) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Settings: "form" must be an object like { "path": "/api/enquiry", "visitorCookie": false }');
  }
  for (const name of Object.keys(raw)) {
    if (!(name in NAME_OF)) throw new Error(`Settings: unknown field "form.${name}". The form's options are ${ORDER.map((key) => `"${key}"`).join(', ')}`);
  }
  if (handlerSource === null) {
    throw new Error('Settings: "form" needs a "handler". The built-in script takes no form, so it reads none of these options');
  }
  const form = {};
  if (raw.path !== undefined) {
    if (typeof raw.path !== 'string' || raw.path.length > 300 || !FORM_PATH.test(raw.path) || raw.path.split('/').some((segment) => segment === '.' || segment === '..')) {
      throw new Error('Settings: "form.path" must be the form\'s address on the site, like "/api/enquiry": each part "/" and then letters, digits, ".", "_", "~" and "-" (no part "." or ".."), with or without a "/" at the end, at most 300 characters');
    }
    form.path = raw.path;
  }
  if (raw.thanks !== undefined) {
    if (typeof raw.thanks !== 'string' || !THANKS.test(raw.thanks)) {
      throw new Error('Settings: "form.thanks" must be a page of the site, like "/thanks/": "/" and then letters, digits, "/", ".", "_", "~" and "-", at most 300 more, and no second "/" at the start');
    }
    form.thanks = raw.thanks;
  }
  if (raw.allowedOrigin !== undefined) {
    let origin = null;
    try {
      origin = new URL(raw.allowedOrigin).origin;
    } catch {
      /* told below */
    }
    if (typeof raw.allowedOrigin !== 'string' || origin !== raw.allowedOrigin || !raw.allowedOrigin.startsWith('https://')) {
      throw new Error('Settings: "form.allowedOrigin" must be the origin of the site\'s pages, like "https://www.example.com": https, a host, no path and no "/" at the end');
    }
    form.allowedOrigin = raw.allowedOrigin;
  }
  if (raw.visitorCookie !== undefined) {
    if (typeof raw.visitorCookie !== 'boolean') throw new Error('Settings: "form.visitorCookie" must be true or false');
    form.visitorCookie = raw.visitorCookie;
  }
  if (raw.campaignTags !== undefined) {
    if (!CAMPAIGN_WAYS.includes(raw.campaignTags)) {
      throw new Error(`Settings: "form.campaignTags" must be the site's way with campaign tags, as its build chose it: ${CAMPAIGN_WAYS.map((way) => `"${way}"`).join(', ')}`);
    }
    form.campaignTags = raw.campaignTags;
  }
  if (raw.rateLimit !== undefined) {
    const limit = raw.rateLimit;
    if (!limit || typeof limit !== 'object' || Array.isArray(limit)) {
      throw new Error('Settings: "form.rateLimit" must be an object like { "namespaceId": "1001", "limit": 5, "period": 60 }');
    }
    for (const name of Object.keys(limit)) {
      if (!['namespaceId', 'limit', 'period'].includes(name)) throw new Error(`Settings: unknown field "form.rateLimit.${name}"`);
    }
    if (typeof limit.namespaceId !== 'string' || !NAMESPACE_ID.test(limit.namespaceId)) {
      throw new Error('Settings: "form.rateLimit.namespaceId" must be the rate limit\'s namespace, a whole number written as text, like "1001"');
    }
    if (!Number.isInteger(limit.limit) || limit.limit < 1 || limit.limit > 1000000) {
      throw new Error('Settings: "form.rateLimit.limit" must be a whole number of posts from one sender, from 1 to 1000000');
    }
    // READ, wrangler: '"simple.period" must be either 10 or 60'.
    if (limit.period !== 10 && limit.period !== 60) throw new Error('Settings: "form.rateLimit.period" must be 10 or 60 (seconds), the two that Cloudflare takes');
    form.rateLimit = { namespaceId: limit.namespaceId, limit: limit.limit, period: limit.period };
  }
  // An option that the site's script never reads would do nothing, and the
  // settings would say something the site does not do.
  for (const key of Object.keys(form)) {
    if (!new RegExp(`\\b${NAME_OF[key]}\\b`).test(handlerSource)) {
      throw new Error(`Settings: "form.${key}" is given, and the site's script never reads ${NAME_OF[key]}: the option would do nothing. Take it out, or name the form function as the "handler"`);
    }
  }
  return form;
}

// ---- The form's options as the site's own settings give them -----------------
//
// The generator writes the form's options into build.json beside the build
// ("form"), from the site's own settings (site.json): the form's address on the
// site's own host, or null where the form goes to another host; the thank-you
// page; whether the cookie that recognises a returning visitor is asked for; and
// the site's way with campaign tags. Those settings are the one statement of
// them. A build that records them goes up with them, and the go-live settings
// may not say otherwise: a "form.path", "form.thanks", "form.visitorCookie" or
// "form.campaignTags" there that differs is refused, before anything is saved or
// sent, and one that says the same is taken and noted as one that can go.
//
// Two options are the go-live settings' alone, since the site's settings know
// nothing of them: "allowedOrigin" (where the function runs, against where the
// pages are served) and "rateLimit" (a namespace on the Cloudflare account).
//
// A folder that the generator did not build, or a build.json from before the
// options were recorded, names none: the go-live settings' options are then the
// only ones, as before.

// The options that the site's own settings state, and their names in build.json.
const FROM_BUILD = { path: 'path', thanks: 'thanks', visitorCookie: 'visitor_cookie', campaignTags: 'campaign_tags' };

export class FormOptionsRefused extends Error {
  constructor(message) {
    super(message);
    this.name = 'FormOptionsRefused';
  }
}

const formPathTaken = (value) => typeof value === 'string' && value.length <= 300 && FORM_PATH.test(value) && !value.split('/').some((segment) => segment === '.' || segment === '..');

// build.json's "form", checked. Answers null where the build states none, and
// { path, thanks, visitorCookie, campaignTags } otherwise, path null for a form
// that goes to another host. One that is there and is not what the generator
// writes is refused: the one statement of the form's options is then lost, and
// nothing is guessed.
export function formOfBuild(raw, { happened = 'nothing was saved and nothing was sent', where = 'build.json beside the folder' } = {}) {
  if (raw === undefined) return null;
  const refuse = (why) => {
    throw new FormOptionsRefused(`The form's options in ${where} ("form") ${why}, so how the site's form is answered cannot be told, and ${happened}. Build the site again.`);
  };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) refuse('are not an object');
  for (const name of Object.keys(raw)) {
    if (!Object.values(FROM_BUILD).includes(name)) refuse(`name "${name}", which the generator does not write`);
  }
  for (const name of Object.values(FROM_BUILD)) if (!Object.hasOwn(raw, name)) refuse(`do not say "${name}"`);
  if (raw.path !== null && !formPathTaken(raw.path)) refuse('give the form an address that the form function cannot be given: each part "/" and then letters, digits, ".", "_", "~" and "-" (no part "." or ".."), at most 300 characters');
  if (typeof raw.thanks !== 'string' || !THANKS.test(raw.thanks)) refuse('give a thank-you page that is not a page of the site');
  if (typeof raw.visitor_cookie !== 'boolean') refuse('say neither true nor false for "visitor_cookie"');
  if (!CAMPAIGN_WAYS.includes(raw.campaign_tags)) refuse(`give a way with campaign tags other than ${CAMPAIGN_WAYS.map((way) => `"${way}"`).join(', ')}`);
  return { path: raw.path, thanks: raw.thanks, visitorCookie: raw.visitor_cookie, campaignTags: raw.campaign_tags };
}

// The form's options that a version goes up with. buildForm: what formOfBuild
// answered. Answers { form, notes }: form as settings.form is (null for none),
// and notes, lines for the log.
//
// From the build, each option goes up where the site's script reads its name,
// as the form function does. Where it does not:
//   - the form's address and the thank-you page are left out: a script of the
//     site's own keeps its own addresses (formGate holds the build's forms to
//     them), and every form of the generator names its thank-you page itself
//   - a cookie asked for, or a way with campaign tags other than "after_yes",
//     which is what a script that reads no such option does, is refused: the
//     site's settings would say something the site does not do
// The built-in script reads none: a form that it would have to answer is
// formGate's to refuse. And where the site's own settings send the form to
// another host, none of the four goes up: no form of the site is answered on
// this one, so nothing here would read them, and nothing is refused for them.
export function formOptionsOf({ settings, buildForm, site, happened = 'nothing was saved and nothing was sent' }) {
  const notes = [];
  const given = settings.form ?? {};
  if (buildForm === null) return { form: settings.form ?? null, notes };
  const said = [];
  for (const key of Object.keys(FROM_BUILD)) {
    if (given[key] === undefined) continue;
    if (given[key] === buildForm[key]) {
      said.push(key);
      continue;
    }
    const theirs = key === 'path' && buildForm.path === null ? 'that its form goes to another host, so no form is answered at this site\'s own host' : JSON.stringify(buildForm[key]);
    throw new FormOptionsRefused(
      `The go-live settings of site "${site}" say "form.${key}": ${JSON.stringify(given[key])}, and the site's own settings, as this build records them (build.json beside the folder, "form"), say ${theirs}. ` +
        `The site's own settings are the one statement of the form's options: take "form.${key}" out of the go-live settings, or change the site's settings and build again. So ${happened}.`,
    );
  }
  if (said.length > 0) {
    notes.push(`${said.map((key) => `"form.${key}"`).join(', ')} in the go-live settings ${said.length === 1 ? 'says' : 'say'} what the site's own settings say. The options are read from the build (build.json, "form"), so ${said.length === 1 ? 'that line' : 'those lines'} can go.`);
  }
  const form = {};
  const source = settings.worker.builtIn ? null : settings.worker.source;
  const reads = (key) => source !== null && new RegExp(`\\b${NAME_OF[key]}\\b`).test(source);
  if (source !== null && buildForm.path !== null) {
    if (reads('path')) form.path = buildForm.path;
    if (reads('thanks')) form.thanks = buildForm.thanks;
    if (reads('visitorCookie')) form.visitorCookie = buildForm.visitorCookie;
    else if (buildForm.visitorCookie) {
      throw new FormOptionsRefused(
        `The site's own settings of site "${site}" ask for the cookie that recognises a returning visitor (build.json beside the folder, "form"), and the site's script never reads ${VISITOR_COOKIE}: the cookie would never be set. ` +
          `Name the form function as the "handler", or take the cookie out of the site's settings and build again. So ${happened}.`,
      );
    }
    if (reads('campaignTags')) form.campaignTags = buildForm.campaignTags;
    else if (buildForm.campaignTags !== 'after_yes') {
      throw new FormOptionsRefused(
        `The site's own settings of site "${site}" give its way with campaign tags as "${buildForm.campaignTags}" (build.json beside the folder, "form"), and the site's script never reads ${CAMPAIGN_TAGS}: it would keep the tags that a post carries${buildForm.campaignTags === 'unasked' ? ' and read none from the page\'s address' : ''}. ` +
          `Name the form function as the "handler". So ${happened}.`,
      );
    }
  }
  // The go-live settings' own two.
  if (given.allowedOrigin !== undefined) form.allowedOrigin = given.allowedOrigin;
  if (given.rateLimit !== undefined) form.rateLimit = structuredClone(given.rateLimit);
  return { form: Object.keys(form).length > 0 ? form : null, notes };
}

// The form's options as bindings of a version, in a fixed order.
//
// READ, SDK types: a plain text binding is { name, text, type: 'plain_text' },
// "text: The text value to use". Wrangler sends its "vars" so.
// READ, SDK types: a rate limit binding is { name, namespace_id, simple:
// { limit, period, mitigation_timeout? }, type: 'ratelimit' }; "limit: The
// limit (requests per period)", "period: The period in seconds". Wrangler
// sends its "ratelimits" so, and holds period to 10 or 60.
// The cookie's switch goes as "on" or "off": the form function takes only the
// word "on" for on, and anything else for off.
export function formBindings(form) {
  if (!form) return [];
  const bindings = [];
  const text = (name, value) => bindings.push({ type: 'plain_text', name, text: value });
  if (form.path !== undefined) text(LEAD_PATH, form.path);
  if (form.thanks !== undefined) text(THANKS_PATH, form.thanks);
  if (form.allowedOrigin !== undefined) text(ALLOWED_ORIGIN, form.allowedOrigin);
  if (form.visitorCookie !== undefined) text(VISITOR_COOKIE, form.visitorCookie ? 'on' : 'off');
  if (form.campaignTags !== undefined) text(CAMPAIGN_TAGS, form.campaignTags);
  if (form.campaignTags === 'unasked') text(CAMPAIGN_FROM_ADDRESS, 'on');
  if (form.rateLimit !== undefined) {
    bindings.push({ type: 'ratelimit', name: LEAD_LIMITER, namespace_id: form.rateLimit.namespaceId, simple: { limit: form.rateLimit.limit, period: form.rateLimit.period } });
  }
  return bindings;
}

// The form's options as one line of text, for the digest: the same options
// give the same line, in whatever order the settings wrote them.
export function formDigestLine(form) {
  return JSON.stringify(ORDER.filter((key) => form[key] !== undefined).map((key) => [key, form[key]]));
}

// ---- Where a build's forms post to ------------------------------------------

// A host that no site has: a page's own address is read against it, so that
// an address that stays on it is one of the site's own.
const OWN = 'https://own.invalid';

// The few character references a form's address is likely to hold, written
// with their ";". Without it a browser reads only a short list of old names,
// of which these four, and numbers. Any other one is left as written, and the
// address then matches no path: the build is refused, and the refusal shows
// the address as written.
const NAMED = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', sol: '/', colon: ':', period: '.', lowbar: '_', hyphen: '-', num: '#', quest: '?', equals: '=' };
const LEGACY = new Set(['amp', 'quot', 'lt', 'gt']);
function decodeReferences(value) {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z]{2,8})(;?)/g, (whole, ref, semicolon, at) => {
    if (ref[0] === '#') {
      // Leading zeros are read through; nothing, a number past the last
      // character and a surrogate are U+FFFD, as a browser reads them. (The
      // C1 range a browser maps to windows-1252 is left as the number says:
      // either way the address matches no path, and the build is refused.)
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\uFFFD';
    }
    // Names are written in small letters; "&AMP;" is one of the old ones too.
    const name = LEGACY.has(ref.toLowerCase()) && (ref === ref.toLowerCase() || ref === ref.toUpperCase()) ? ref.toLowerCase() : ref;
    // In an attribute, an old name with no ";" before "=", a letter or a digit
    // is left as written.
    if (semicolon === '' && (!LEGACY.has(name) || /[=A-Za-z0-9]/.test(value[at + whole.length] ?? ''))) return whole;
    return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
  });
}

// The page's own address, as Cloudflare serves it: the same rule as
// servedPath() in publisher.js, which the publisher reads its files back by.
function addressOf(path, htmlHandling) {
  if (htmlHandling === 'none' || !path.endsWith('.html')) return path;
  if (path.endsWith('/index.html')) {
    const folder = path.slice(0, -'index.html'.length);
    return htmlHandling === 'drop-trailing-slash' && folder !== '/' ? folder.slice(0, -1) : folder;
  }
  const bare = path.slice(0, -'.html'.length);
  return htmlHandling === 'force-trailing-slash' ? `${bare}/` : bare;
}

// A form's method as a browser reads it: the words compared without regard to
// case, and not trimmed. A missing or unknown method is GET. For a submit
// button's formmethod, missing means "the form's", and unknown is GET.
const methodOf = (value, missing) => {
  if (value === undefined) return missing;
  const word = decodeReferences(value).toLowerCase();
  return word === 'post' || word === 'dialog' ? word : 'get';
};

// Whether a control sends its form: a <button> but of type "button" or
// "reset", and an <input> of type "submit" or "image".
function submits(tag, type) {
  const word = type === undefined ? undefined : decodeReferences(type).toLowerCase();
  if (tag === 'button') return word !== 'button' && word !== 'reset';
  return word === 'submit' || word === 'image';
}

// A page's tags, in the order a browser meets them: the forms and what sends
// them, the page's <base> and its canonical address, and where a <template>
// or a <noscript> opens and closes. readTags may give the tags of more than
// one way to read the page (a <noscript> that is text to one browser and
// elements to another, a drawing read by other rules), merged; what each way
// would see is not told apart here, so the reading below is made two ways and
// the gate takes what either finds.
function readForms(text) {
  const found = new Map();
  readTags(text, (tag) => {
    if (found.has(tag.at)) return false;
    const first = (name) => tag.attributes.find(([attribute]) => attribute === name)?.[1];
    if (tag.closing) {
      if (['form', 'template', 'noscript'].includes(tag.tag)) found.set(tag.at, { kind: `/${tag.tag}` });
    } else if (tag.tag === 'form') {
      found.set(tag.at, { kind: 'form', method: methodOf(first('method'), 'get'), action: first('action') });
    } else if (tag.tag === 'template' || tag.tag === 'noscript') {
      found.set(tag.at, { kind: tag.tag });
    } else if ((tag.tag === 'button' || tag.tag === 'input') && submits(tag.tag, first('type'))) {
      found.set(tag.at, { kind: 'submit', method: first('formmethod'), action: first('formaction') });
    } else if (tag.tag === 'base' && first('href') !== undefined) {
      found.set(tag.at, { kind: 'base', value: first('href') });
    } else if (tag.tag === 'link' && first('href') !== undefined && decodeReferences(first('rel') ?? '').toLowerCase().split(/[\t\n\f\r ]+/).includes('canonical')) {
      found.set(tag.at, { kind: 'canonical', value: first('href') });
    }
    return false;
  });
  // Each tag with how deep it lies in templates and in <noscript>.
  let inTemplate = 0;
  let inNoscript = 0;
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => {
      if (entry.kind === 'template') inTemplate += 1;
      else if (entry.kind === '/template') inTemplate = Math.max(0, inTemplate - 1);
      else if (entry.kind === 'noscript') inNoscript += 1;
      else if (entry.kind === '/noscript') inNoscript = Math.max(0, inNoscript - 1);
      return { ...entry, inTemplate: inTemplate > 0, inNoscript: inNoscript > 0 };
    });
}

// What a browser strips from an address before it reads it: the C0 controls
// and the space, at either end. (Not other white space: a no-break space
// stays, and makes another address.)
const stripped = (value) => value.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');

// The addresses on the site's own host that a page sends a form to by POST.
// Read by the rules a browser reads tags by (draft.js), so that a form in a
// comment or in a script's text does not count, and one a browser would show
// does:
//
//   - a <form> whose method is post sends to its action, or to the page
//     itself when it has none or an empty one
//   - a submit button or input inside a form sends that form by its
//     formmethod, else the form's method, to its formaction, else the form's
//     action. A <form> inside an open form is passed over, as a browser does.
//     (A control tied to a form by a "form" attribute is not followed.)
//   - a relative address is read against the page's first <base href>, if it
//     has one, and the page's own address. A <base> inside a <template> is no
//     base; one inside a <noscript> is one for a browser without scripts only,
//     so the address is read both with it and without
//   - an address with a host counts as the site's own when its host is the
//     page's own or the one of its <link rel="canonical">: the generator may
//     write the form's address in full. Another host is another's to answer.
//     An address a browser cannot read sends nothing, and is passed over
//
// The forms are read twice, and what either reading finds counts: once as a
// browser reads the tags, passing over the content of a <template> and closing
// a form at its end tag; and once generously, with no template and no end tag,
// each control sending the form opened last. readTags can merge two ways of
// reading a page, so an end tag or a template that only one of them sees could
// otherwise hide a form that the other sends; and a template's form is often
// put into the page by its script. What the generous reading adds can only
// make the gate refuse more.
//
// Answers { paths, canonical }: the paths, without the query, and the origin
// of the page's canonical address (outside any <template> or <noscript>), or
// null.
export function postTargetsOf(bytes, pagePath, htmlHandling) {
  const text = textOf(bytes);
  const readings = [readForms(text)];
  if (text.includes('\0')) readings.push(readForms(text.replaceAll('\0', '')));
  const page = new URL(addressOf(pagePath, htmlHandling), OWN);
  const paths = new Set();
  let canonical = null;
  const parse = (written, against) => {
    try {
      return new URL(stripped(decodeReferences(written)), against);
    } catch {
      return null;
    }
  };
  for (const entries of readings) {
    // "The first base element with an href attribute" sets the page's base. A
    // base in a <noscript> may be that one for a browser without scripts, and
    // not for one with them: then both count.
    const bases = [];
    let plainBase = false;
    for (const entry of entries.filter((item) => item.kind === 'base' && !item.inTemplate)) {
      bases.push(parse(entry.value, page) ?? page);
      if (!entry.inNoscript) {
        plainBase = true;
        break;
      }
    }
    if (!plainBase) bases.push(page);
    const ownHosts = new Set([page.host]);
    for (const entry of entries.filter((item) => item.kind === 'canonical' && !item.inTemplate)) {
      const address = parse(entry.value, page);
      if (!address) continue;
      ownHosts.add(address.host);
      if (canonical === null && !entry.inNoscript && address.origin !== OWN) canonical = address.origin;
    }
    const send = (written) => {
      for (const base of bases) {
        // An action that is empty as written is the page itself; one of only
        // spaces is not empty, and reads as the base.
        const value = written === undefined ? '' : decodeReferences(written);
        const to = value === '' ? page : parse(written, base);
        if (!to || (to.protocol !== 'https:' && to.protocol !== 'http:')) continue;
        if (ownHosts.has(to.host)) paths.add(to.pathname);
      }
    };
    for (const generous of [false, true]) {
      let form = null;
      for (const entry of entries) {
        if (!generous && entry.inTemplate) continue;
        if (entry.kind === 'form') {
          if (form && !generous) continue;
          form = entry;
          if (form.method === 'post') send(form.action);
        } else if (entry.kind === '/form') {
          if (!generous) form = null;
        } else if (entry.kind === 'submit' && form) {
          if (methodOf(entry.method, form.method) === 'post') send(entry.action ?? form.action);
        }
      }
    }
  }
  return { paths: [...paths], canonical };
}

// The rules of a _redirects file whose source may match an address: a "*"
// matches anything, a ":name" one segment. Read generously.
function redirectedAt(rules, address) {
  if (!rules) return false;
  for (const line of rules.split(/\r?\n/)) {
    const source = line.trim().split(/\s+/)[0];
    if (!source || source.startsWith('#')) continue;
    const pattern = source
      .split(/(\*|:[A-Za-z0-9_]+)/)
      .map((part) => (part === '*' ? '.*' : part.startsWith(':') && part.length > 1 ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('');
    let path = source;
    try {
      path = new URL(source).pathname;
    } catch {
      /* a path already */
    }
    if (path !== source) continue;
    // A "/" at the end of either is not told apart.
    if (new RegExp(`^${pattern.replace(/\/$/, '')}/?$`).test(address)) return true;
  }
  return false;
}

// Whether a file of the build answers at an address before the script is asked:
// with any html handling, a page is found at its file's path, at its address
// with and without the ending slash, and with ".html" or "/index.html" added.
// Read generously: a file that may answer counts as one that does.
function fileAt(paths, address) {
  const bare = address.endsWith('/') && address !== '/' ? address.slice(0, -1) : address;
  const tries = [address, bare, `${bare}.html`, `${bare}/index.html`, address === '/' ? '/index.html' : null];
  return tries.some((path) => path !== null && paths.has(path));
}

// The stop for a build with a form that the published site would not answer.
// Reads what readBuild found in every page; answers nothing, or throws a
// refusal in plain words.
//
// A form's address reaches the site's script if the script runs first for it
// (handlerPaths), or if nothing of the build answers there before it: no file,
// no rule of _redirects, and no single-page fallback, which may answer every
// address with the home page. Cloudflare then hands the request to the script.
// Where the script is the form function, which reads LEAD_PATH, the address
// must be that one, since it answers at no other: the build's record of the
// form's address, else "form.path" in the settings, or /api/lead when neither
// names one. And with "form.allowedOrigin"
// set, the function refuses a post from any other origin, so a build whose
// own pages hold the form must say that they are served there.
//
// posts: each address a form posts to, with the pages that hold such a form.
// origins: the origin of each such page's canonical address, or null.
// special: the build's rule files. happened: what was not done. buildForm:
// the build's record of the form's options (formOfBuild), or null for none: the
// refusal then names the site's own settings, where the form's address is said.
export function formGate({ site, posts, origins = new Map(), files, special = {}, settings, happened, buildForm = null }) {
  const filePaths = new Set(files.map((file) => file.path));
  const handler = settings.worker.builtIn ? null : settings.worker;
  const readsPath = handler !== null && new RegExp(`\\b${LEAD_PATH}\\b`).test(handler.source);
  const formPath = settings.form?.path ?? DEFAULT_LEAD_PATH;
  const spa = settings.notFoundHandling === 'single-page-application';
  const named = (on) => `${on.slice(0, 3).join(', ')}${on.length > 3 ? ` and ${on.length - 3} more` : ''}`;
  for (const [target, on] of [...posts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const start = `A form of this build of site "${site}" posts to "${target}" (on ${named(on)}), and the published site would not answer there: `;
    let why = null;
    const first = handler !== null && runsWorkerFirst(handler.paths, target);
    if (handler === null) {
      why =
        'the settings name no "handler", so the site goes up with the built-in script, which only hands requests to the files and takes no form. ' +
        'Name the form function as the "handler", with the form\'s address among the "handlerPaths".';
    } else if (!first && fileAt(filePaths, target)) {
      why =
        `a file of the build answers at that address, and the script runs first only for ${JSON.stringify(handler.paths)}. ` +
        `Add "${target}" to "handlerPaths", or give the form another address.`;
    } else if (!first && redirectedAt(special._redirects, target)) {
      why = `a rule of the build's _redirects answers at that address, and the script runs first only for ${JSON.stringify(handler.paths)}. Add "${target}" to "handlerPaths".`;
    } else if (!first && spa) {
      why =
        `the settings serve the site as a single-page application, which may answer an address with no file with the home page, and the script runs first only for ${JSON.stringify(handler.paths)}. ` +
        `Add "${target}" to "handlerPaths".`;
    } else if (readsPath && target !== formPath) {
      why = buildForm
        ? buildForm.path === null
          ? `the site's own settings, as this build records them (build.json beside the folder, "form"), send its form to another host, and the form function answers at "${formPath}" alone here. Build the site again, from its own settings.`
          : `the form function answers at "${formPath}" alone, the form's address that the site's own settings give, as this build records them (build.json beside the folder, "form"). Build the site again, from its own settings.`
        : settings.form?.path
          ? `the form function answers at "${formPath}" alone, the "form.path" of the settings. Set "form.path" to "${target}", or build the site with its form at "${formPath}".`
          : `the form function answers at "${DEFAULT_LEAD_PATH}" alone when the settings name no other. Say "form": { "path": "${target}" } in the settings, and keep "${target}" among the "handlerPaths".`;
    } else if (readsPath && settings.form?.allowedOrigin) {
      const elsewhere = on.filter((pagePath) => origins.get(pagePath) !== settings.form.allowedOrigin);
      if (elsewhere.length > 0) {
        why =
          `"form.allowedOrigin" says the pages are at ${settings.form.allowedOrigin}, and the form function refuses a post from any other origin; ` +
          `the build's own pages hold this form, and ${named(elsewhere)} ${elsewhere.length === 1 ? 'does' : 'do'} not name ${settings.form.allowedOrigin} as ${elsewhere.length === 1 ? 'its' : 'their'} address (<link rel="canonical">). ` +
          'Leave "form.allowedOrigin" out when the pages and the form are on one host: the function then takes posts from the host it runs on.';
      }
    }
    if (why) throw new FormRefused(`${start}${why} So ${happened}.`, { target, pages: on });
  }
}

export class FormRefused extends Error {
  constructor(message, { target, pages }) {
    super(message);
    this.name = 'FormRefused';
    this.target = target;
    this.pages = pages;
  }
}

