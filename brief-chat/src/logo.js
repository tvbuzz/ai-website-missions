// The client's logo. Question 7 asks whether there is one; this is where the file itself comes
// in, in either way of giving a brief. An assistant can rarely pass a picture's bytes as an
// argument, so send_logo gives the person a link of their own to a small upload page, which
// works for a day and for one file; an assistant that holds the file (an SVG's text, or the
// bytes in base64) may pass it straight. Either way the file is checked by the core's logo
// check (core/foundation/logo.js): its type by its first bytes, its size, and, for an SVG, that
// it is a drawing and nothing that runs or reaches out. Only what passes is kept, one file a
// person, beside the intake.
//
// The site writer (site-folder.js) puts the merged brief's logo in the header and the schema
// data. Without one, the site shows its name with a mark drawn from it, never another
// business's logo.
import crypto from 'node:crypto';
import { checkLogo, LogoError, LOGO_LIMITS } from '../../core/foundation/logo.js';
import { InputError } from './text.js';
import { StoreError } from './store.js';

export const LINK_HOURS = 24;
const kb = (n) => `${Math.max(1, Math.ceil(n / 1024))} KB`;
export const LOGO_RULES = `PNG, SVG, JPEG or WebP; at most ${kb(LOGO_LIMITS.rasterBytes)} for a picture (its shorter side at least ${LOGO_LIMITS.minSide} pixels) and ${kb(LOGO_LIMITS.svgBytes)} for an SVG. An SVG with a script, a link to anything outside it or a handler is turned down.`;

const personOf = (intake, id) => {
  const p = intake.people.find((x) => x.id === id);
  if (!p) throw new StoreError('no_person', 'This sign-in no longer names anyone in this intake');
  if (p.status === 'withdrawn') throw new StoreError('withdrawn', 'The decision-maker has withdrawn this person from the brief. Nothing more is needed from them.');
  return p;
};

// Keeps a checked logo as this person's, and says so in their answers: a person who sent a
// logo has one, whatever question 7 heard before (while their brief is still open).
export async function keepLogo(store, grant, today, checked, by) {
  const sha256 = crypto.createHash('sha256').update(checked.bytes).digest('hex');
  return store.update(grant.intake, (intake) => {
    const p = personOf(intake, grant.person);
    const file = store.saveLogo(grant.intake, p.id, checked.ext, checked.bytes);
    p.logo = { file, media: checked.media, width: checked.width, height: checked.height, bytes: checked.bytes.length, sha256, at: today, by };
    const q7 = p.interview.answers[7];
    if (q7?.value && q7.value.logo !== 'have' && !p.interview.finished_at) q7.value.logo = 'have';
    intake.log.push({ at: today, what: `${p.id} sent a logo (${checked.ext}, ${checked.width} by ${checked.height}, ${kb(checked.bytes.length)}, by ${by})` });
    return {
      kept: true,
      logo: { type: checked.ext.toUpperCase(), width: checked.width, height: checked.height, size: kb(checked.bytes.length) },
      said: 'Their logo is in. It goes in the site\'s header and in the site\'s data for search engines and assistants. A new one sent later replaces it.',
    };
  });
}

// send_logo: with the file, keep it; without, a link of their own to the upload page.
export async function sendLogo(store, grant, today, input, { base, now = Date.now() } = {}) {
  const intake = store.read(grant.intake);
  personOf(intake, grant.person);
  if (input.svg != null || input.data_base64 != null) {
    if (input.svg != null && input.data_base64 != null) throw new InputError('Send the logo once: as svg (the SVG\'s text) or as data_base64, not both.');
    let bytes;
    if (input.svg != null) bytes = Buffer.from(String(input.svg), 'utf8');
    else {
      const b64 = String(input.data_base64).replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new InputError('data_base64 is not base64. Pass the file\'s bytes in base64, or call send_logo with nothing to get an upload link.');
      bytes = Buffer.from(b64, 'base64');
    }
    let checked;
    try { checked = checkLogo(bytes, { declared: input.svg != null ? 'image/svg+xml' : input.media_type }); } catch (e) {
      if (e instanceof LogoError) throw new InputError(`${e.message} Nothing was kept.`);
      throw e;
    }
    return keepLogo(store, grant, today, checked, 'assistant');
  }
  if (!base) throw new InputError('This server has no address to give an upload link from.');
  const code = `lg_${crypto.randomBytes(24).toString('base64url')}`;
  const expires = now + LINK_HOURS * 3600 * 1000;
  store.addLogoLink(code, grant, expires);
  return {
    upload_link: `${base}/logo/${code}`,
    works_until: new Date(expires).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    how: `Give them this link, and say what it is for: a page of their own where they pick the logo file from their computer or phone. It works for ${LINK_HOURS} hours and takes one file; once it is in, call send_logo again only to replace it. If they paste an SVG's text into the chat, pass it here as svg instead. Accepted: ${LOGO_RULES}`,
  };
}

// What the assistant is told, after question 7 and after a paste, when the file is still to come.
export function logoAsk(p) {
  if (p.logo) return null;
  const said = p.interview.answers[7]?.value?.logo;
  if (said === 'need') return null;
  return {
    ask: said === 'have'
      ? 'They have a logo: ask them for the file now. Call send_logo, with no file, for a link of their own to upload it; or pass an SVG\'s text if they paste one.'
      : 'Ask whether they have a logo; if they do, ask for the file. Call send_logo, with no file, for a link of their own to upload it.',
    why: 'With the file, the site shows their own logo and names it in its data for search engines. Without one, the site shows their name with a small mark drawn from it, which they can replace later.',
  };
}

// What the playback says of the logo.
export function logoHeard(p) {
  if (p.logo) return `Their logo is in: ${p.logo.file.split('.').pop().toUpperCase()}, ${p.logo.width} by ${p.logo.height}.`;
  const said = p.interview.answers[7]?.value?.logo;
  if (said === 'have') return 'They have a logo, but the file has not come yet. Ask for it with send_logo before they hand the brief in; until it comes, the site shows their name with a small mark drawn from it.';
  return 'No logo file. The site will show their name, with a small mark drawn from it, until one is sent.';
}

// The merged brief's logo: the decision-maker's, else the first one sent by anyone still on the
// brief. Returns the file's place in the store and what the check found, or null.
export function chosenLogo(store, intake) {
  const people = intake.people.filter((p) => p.status !== 'withdrawn' && p.logo);
  const pick = people.find((p) => p.is_decider) || [...people].sort((a, b) => String(a.logo.at).localeCompare(String(b.logo.at)))[0];
  if (!pick) return null;
  return { path: store.logoPath(intake.id, pick.logo.file), ext: pick.logo.file.split('.').pop(), media: pick.logo.media, width: pick.logo.width, height: pick.logo.height, sha256: pick.logo.sha256, from: pick.role || pick.invited_as };
}

// ---- the upload page --------------------------------------------------------------------------------
const MAX_UPLOAD = 300 * 1024;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const page = (title, body, status = 200) => new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1.25rem;color:#16181d}h1{font-size:1.4rem}input,button{font:inherit}button{margin-top:1rem;padding:.6rem 1.2rem;border:0;border-radius:.4rem;background:#1d4ed8;color:#fff;cursor:pointer}.small{color:#555;font-size:.9rem}</style></head>
<body><h1>${esc(title)}</h1>${body}</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });

const gone = () => page('This link has run out', '<p>This upload link has been used, or its day is over. Ask your assistant for a new one: it calls send_logo again.</p>', 410);

// One file from a multipart form, read from a body this function has already capped.
function fileFromForm(body, contentType) {
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  const b = boundary?.[1] || boundary?.[2];
  if (!b || b.length > 200) return null;
  const sep = Buffer.from(`--${b}`);
  let at = body.indexOf(sep);
  while (at >= 0) {
    const start = at + sep.length;
    const next = body.indexOf(sep, start);
    if (next < 0) return null;
    const part = body.subarray(start, next);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd >= 0) {
      const head = part.subarray(0, headEnd).toString('utf8');
      if (/name="logo"/i.test(head) && /filename=/i.test(head)) {
        let data = part.subarray(headEnd + 4);
        if (data.subarray(-2).toString() === '\r\n') data = data.subarray(0, -2);
        return data;
      }
    }
    at = next;
  }
  return null;
}

export function logoRoutes({ store, clock = () => new Date(), today }) {
  return async function route(request, code) {
    const now = clock().getTime();
    const grant = store.logoLink(code, now);
    if (!grant) return gone();
    let intake;
    try { intake = store.read(grant.intake); personOf(intake, grant.person); } catch (e) { if (e instanceof StoreError) return gone(); throw e; }
    const form = (note = '') => page(`Your logo for ${intake.label}`, `${note}<p>Pick your logo file. It goes in your new site's header and in its data for search engines and assistants.</p>
<form method="post" enctype="multipart/form-data"><input type="file" name="logo" accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp" required><br><button type="submit">Send the logo</button></form>
<p class="small">${esc(LOGO_RULES)} The best is an SVG, or a PNG with a clear background.</p>`);
    if (request.method === 'GET') return form();
    if (request.method !== 'POST') return page('Not here', '<p>Use the form.</p>', 405);
    const declared = Number(request.headers.get('content-length') || 0);
    if (declared > MAX_UPLOAD) return form(`<p><strong>That file is too large.</strong> ${esc(LOGO_RULES)}</p>`);
    const chunks = [];
    let size = 0;
    if (request.body) {
      for await (const chunk of request.body) {
        size += chunk.byteLength;
        if (size > MAX_UPLOAD) return form(`<p><strong>That file is too large.</strong> ${esc(LOGO_RULES)}</p>`);
        chunks.push(Buffer.from(chunk));
      }
    }
    const file = fileFromForm(Buffer.concat(chunks), request.headers.get('content-type'));
    if (!file || !file.length) return form('<p><strong>No file came with the form.</strong> Pick one and send it again.</p>');
    let checked;
    try { checked = checkLogo(file); } catch (e) {
      if (e instanceof LogoError) return form(`<p><strong>${esc(e.message)}</strong></p>`);
      throw e;
    }
    await keepLogo(store, grant, today ? today() : clock().toISOString().slice(0, 10), checked, 'upload');
    store.spendLogoLink(code);
    return page('Thank you: your logo is in', `<p>Your logo (${esc(checked.ext.toUpperCase())}, ${checked.width} by ${checked.height}) is kept with your brief. You can go back to your assistant now.</p><p class="small">To send another in its place, ask your assistant for a new link.</p>`);
  };
}
