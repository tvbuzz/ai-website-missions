// A photo from the client's own device.
//
// An assistant's tool receives text, and a photo dropped into a chat does not
// reach a connector's tool as a file. So the assistant asks for an upload link
// (request_upload), shows it to the client, and the client opens it on their
// phone or computer, picks the photo and sends it. The link:
//   - belongs to one site, the one of the token that asked for it, and is
//     known only by its link: 128 random bits, kept as a hash;
//   - takes one photo, within LIMITS.openMinutes of being made;
//   - takes JPEG, PNG, WebP or GIF by their own first bytes, up to the same
//     size and pixel limits as a photo fetched by its address (images.js);
//   - keeps what arrives in the site's own file storage, under
//     sites/<site>/uploads/<id>, for LIMITS.keepHours, until swap_image takes
//     it into the library with from_upload. Then, or when its time is up, it
//     is removed, row and bytes: the server sweeps every site's uploads each
//     minute (server.js), and each request for a link or a photo sweeps too.
//   - takes a photo only once it has claimed the link: of two sends at once
//     (a double tap), the first to claim it is stored, the other is told the
//     link has had its photo, and nothing of it is written.
// A site may have LIMITS.open uploads at once (asked for, sent or not, and
// not yet used or run out); one more is refused.
//
// The page at the link has no script, loads nothing from elsewhere and posts
// only to itself. A program may also send the bytes straight to the link, as
// the body of a POST or PUT with an image content type.
import crypto from 'node:crypto';
import { InputError } from './input-error.js';
import { sniffImage, inspectImage, LIMITS as IMAGE } from './images.js';

export const LIMITS = { open: 10, openMinutes: 30, keepHours: 24, tries: 5, bytes: IMAGE.bytes, storeMinutes: 10 };
// What one request to a link may carry: the photo and a form's wrapping.
export const UPLOAD_BODY = LIMITS.bytes + 64 * 1024;
// A body past UPLOAD_BODY is read to its end without being held, up to this,
// so that the client's browser shows the page that says why, and not a cut
// connection. Past this the connection is closed.
export const UPLOAD_DRAIN = 64 * 1024 * 1024;
export const PATH = /^\/upload\/([A-Za-z0-9_-]{22})$/;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seconds = () => Math.floor(Date.now() / 1000);
const key = (site, id) => `sites/${site}/uploads/${id}`;
const mb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round((n / 1024 / 1024) * 10) / 10} MB`);

// The bytes of the field `name` in a multipart/form-data body, as a view into
// the body (no copy): null when the form has no such field, undefined when the
// body is not a whole form. Only what the upload page sends is needed: one
// file field. A field's headers are bounded; its data runs to the next
// boundary.
export function formFile(body, contentType, name) {
  const boundary = /boundary=(?:"([^"]{1,70})"|([^\s;]{1,70}))/i.exec(String(contentType || ''));
  if (!boundary) return undefined;
  const delimiter = Buffer.from(`--${boundary[1] || boundary[2]}`);
  let at = body.indexOf(delimiter);
  if (at < 0) return undefined;
  while (true) {
    at += delimiter.length;
    if (body[at] === 0x2d && body[at + 1] === 0x2d) return null; // "--": the end of the form
    if (body[at] !== 0x0d || body[at + 1] !== 0x0a) return undefined;
    const headEnd = body.indexOf('\r\n\r\n', at + 2);
    if (headEnd < 0 || headEnd - at > 4096) return undefined;
    const head = body.toString('latin1', at + 2, headEnd);
    const next = body.indexOf(Buffer.concat([Buffer.from('\r\n'), delimiter]), headEnd + 4);
    if (next < 0) return undefined;
    const field = /^content-disposition:\s*form-data;[^\r\n]*?\bname="([^"]*)"/im.exec(head)?.[1];
    if (field === name) return body.subarray(headEnd + 4, next);
    at = next + 2;
  }
}

export class Uploads {
  constructor({ db, bucket, baseUrl, log = () => {} }) {
    this.db = db; this.bucket = bucket; this.baseUrl = baseUrl.replace(/\/$/, ''); this.log = log;
  }
  #q(sql, ...values) { return this.db.prepare(sql).bind(...values); }

  // Removes what has run out: links nobody used in time, photos nobody took,
  // and a photo whose storing was cut off (a server that stopped mid-way).
  // Without `site`, every site's.
  async sweep(site = null) {
    const now = seconds();
    const gone = (await (site
      ? this.#q('SELECT id, site, state FROM uploads WHERE site = ? AND until < ?', site, now)
      : this.#q('SELECT id, site, state FROM uploads WHERE until < ?', now)).all()).results;
    for (const u of gone) {
      try {
        if (u.state !== 'open') await this.bucket.delete(key(u.site, u.id));
        await this.#q('DELETE FROM uploads WHERE id = ?', u.id).run();
      } catch (e) { this.log({ level: 'error', site: u.site, error: `an upload that ran out could not be removed: ${e?.message || e}` }); }
    }
    return gone.length;
  }

  // A new link for a site. `what` is a few plain words for the page ("the new
  // photo for the About page"); `by` the account and assistant that asked.
  async request(site, { what = null, by = null } = {}) {
    await this.sweep();
    const open = await this.#q('SELECT COUNT(*) AS n FROM uploads WHERE site = ?', site).first('n');
    if (open >= LIMITS.open) throw new InputError(`This site has ${LIMITS.open} upload links open already (asked for, or sent and not yet used). Use one of those: swap_image with from_upload takes a photo that was sent. A link that is not used runs out ${LIMITS.openMinutes} minutes after it was made, and a sent photo after ${LIMITS.keepHours} hours.`);
    const token = crypto.randomBytes(16).toString('base64url');
    const id = `up-${crypto.randomBytes(5).toString('hex')}`;
    const until = seconds() + LIMITS.openMinutes * 60;
    await this.#q('INSERT INTO uploads (id, site, token_hash, what, state, created, until, tries, made_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, site, sha(token), what, 'open', new Date().toISOString(), until, 0, by ? JSON.stringify(by).slice(0, 500) : null).run();
    return { id, address: `${this.baseUrl}/upload/${token}`, until: new Date(until * 1000).toISOString() };
  }

  // The upload a link's token names, if the link still takes a photo.
  async byToken(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
    const u = await this.#q('SELECT * FROM uploads WHERE token_hash = ?', sha(token)).first();
    return u && u.until >= seconds() ? u : null;
  }

  // ---- the client's side: the page and what it sends --------------------------

  page(title, inner, status = 200) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f1;color:#1c1c1a}main{max-width:30rem;margin:8vh auto;padding:2rem;background:#fff;border:1px solid #d9d9d2;border-radius:10px}h1{font-size:1.35rem;margin:0 0 1rem}label{display:block;margin:.6rem 0}input[type=file]{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px dashed #888;border-radius:6px}button{font:inherit;padding:.6rem 1.1rem;border-radius:6px;border:1px solid #1c1c1a;background:#1c1c1a;color:#fff;margin:.8rem 0 0;cursor:pointer}.note{color:#555;font-size:.9rem}.err{color:#a40000}</style></head><body><main>${inner}</main></body></html>`;
    return new Response(html, { status, headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'x-frame-options': 'DENY',
    } });
  }
  #form(u, error = null) {
    const what = u.what ? `<p>${esc(u.what)}</p>` : '';
    return this.page('Send a photo for your website', `<h1>Send a photo for your website</h1>${what}${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" enctype="multipart/form-data"><label>Choose the photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/gif" required></label>
<button type="submit">Send the photo</button></form>
<p class="note">A JPEG, PNG, WebP or GIF photo, up to ${mb(LIMITS.bytes)} and at least ${IMAGE.minWidth} pixels wide. It goes to your website's draft only: nothing is public until you say so to your assistant. This link takes one photo and runs out at ${esc(new Date(u.until * 1000).toISOString().slice(11, 16))} UTC.</p>`, error ? 400 : 200);
  }
  gone() { return this.page('This link has run out', '<h1>This link has run out</h1><p>It was used already, or its time is up. Ask your assistant for a new link to send a photo.</p>', 404); }
  tooLarge(u) { return u && u.state === 'open' ? this.#formWith(u, `That file is larger than ${mb(LIMITS.bytes)}, the most this site takes. Send a smaller copy: most phones can share a photo at a smaller size.`, 413) : this.gone(); }
  // The server holds as many photos as it takes at once from this site (server.js).
  busy(u) { return u && u.state === 'open' ? this.#formWith(u, 'Several photos are arriving for this website just now. Wait a moment, then send this one again.', 503) : this.gone(); }
  #formWith(u, error, status) { const r = this.#form(u, error); return new Response(r.body, { status, headers: r.headers }); }

  // GET: the page; POST or PUT: the photo, from the page's form or as raw bytes.
  // `body` is the request's body as the server read it: the photo is cut out
  // of it where it lies, and not copied, so that one photo of 8 MB costs the
  // server about that much, and not several times over.
  async answer(request, u, body = null) {
    if (!u) return this.gone();
    if (request.method === 'GET' || request.method === 'HEAD') return u.state === 'open' ? this.#form(u) : this.#done(u);
    if (request.method !== 'POST' && request.method !== 'PUT') return new Response('This address takes GET, POST and PUT.\n', { status: 405, headers: { allow: 'GET, POST, PUT', 'content-type': 'text/plain; charset=utf-8' } });
    if (u.state !== 'open') return this.#done(u);
    const type = String(request.headers.get('content-type') || '').toLowerCase();
    let bytes;
    const raw = body ?? Buffer.from(await request.arrayBuffer());
    if (type.startsWith('multipart/form-data')) {
      const file = formFile(raw, request.headers.get('content-type'), 'photo');
      if (file === undefined) return this.#formWith(u, 'The photo did not arrive whole. Try once more.', 400);
      if (!file || !file.length) return this.#formWith(u, 'No photo was chosen. Choose one, then send it.', 400);
      bytes = file;
    } else if (/^(image\/[a-z0-9.+-]+|application\/octet-stream)\b/.test(type)) {
      bytes = raw;
    } else {
      return this.#formWith(u, 'Send the photo with the form on this page.', 415);
    }
    // A wrong file costs one of the link's tries; the fifth ends the link.
    const refuse = async (message) => {
      const tries = u.tries + 1;
      if (tries >= LIMITS.tries) { await this.#q('DELETE FROM uploads WHERE id = ? AND state = ?', u.id, 'open').run(); return this.page('This link has run out', `<h1>This link has run out</h1><p class="err">${esc(message)}</p><p>That was the last try this link takes. Ask your assistant for a new link.</p>`, 400); }
      await this.#q('UPDATE uploads SET tries = ? WHERE id = ? AND state = ?', tries, u.id, 'open').run();
      return this.#formWith({ ...u, tries }, message, 400);
    };
    if (bytes.length > LIMITS.bytes) return this.tooLarge(u);
    if (!sniffImage(bytes)) return refuse('That file is not a photo this site can use. It must be a JPEG, PNG, WebP or GIF (not a document, a video, an SVG drawing or an iPhone HEIC file: share it as a JPEG instead).');
    let about;
    try { about = inspectImage(bytes); } catch (e) { if (e instanceof InputError) return refuse(e.message); throw e; }
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    // Only an open link takes a photo, and it is claimed before anything is
    // stored: of two sends at once, the one that claims it is kept, and the
    // other writes nothing. The claim holds for storeMinutes, so that a sweep
    // leaves a photo being stored alone, and removes one whose storing was
    // cut off.
    const claim = await this.#q('UPDATE uploads SET state = ?, until = ? WHERE id = ? AND state = ? AND until >= ?',
      'receiving', seconds() + LIMITS.storeMinutes * 60, u.id, 'open', seconds()).run();
    if (!claim.meta?.changes) return this.#done(u);
    try {
      await this.bucket.put(key(u.site, u.id), bytes);
    } catch (e) {
      // Not stored: the link takes a photo again, until its own time.
      try { await this.#q('UPDATE uploads SET state = ?, until = ? WHERE id = ? AND state = ?', 'open', u.until, u.id, 'receiving').run(); } catch { /* the sweep removes it */ }
      throw e;
    }
    const keep = seconds() + LIMITS.keepHours * 3600;
    const r = await this.#q('UPDATE uploads SET state = ?, until = ?, hash = ?, ext = ?, type = ?, width = ?, height = ?, size = ?, received = ? WHERE id = ? AND state = ?',
      'received', keep, hash, about.ext, about.type, about.width, about.height, bytes.length, new Date().toISOString(), u.id, 'receiving').run();
    // Swept while it was stored (it took past storeMinutes): the bytes go too.
    if (!r.meta?.changes) { try { await this.bucket.delete(key(u.site, u.id)); } catch { /* nothing more to do */ } return this.gone(); }
    this.log({ level: 'info', site: u.site, upload: u.id, received: bytes.length });
    return this.page('Photo received', `<h1>Photo received</h1><p>Thank you. Your photo (${about.width} by ${about.height} pixels, ${mb(bytes.length)}) is with your website's draft. Go back to your assistant and tell it the photo is sent.</p><p class="note">Nothing is public yet. The photo is kept for ${LIMITS.keepHours} hours for your assistant to use.</p>`);
  }
  #done(u) { return this.page('Photo received', '<h1>This link has had its photo</h1><p>A photo was sent through it already. To send another, ask your assistant for a new link.</p>', 409); }

  // ---- the assistant's side: swap_image with from_upload ------------------------

  // The photo that was sent through upload `id` of `site`, as a fetched photo is.
  async take(site, id) {
    if (typeof id !== 'string' || !/^up-[0-9a-f]{10}$/.test(id)) throw new InputError('"from_upload" is the id that request_upload returned, such as up-1a2b3c4d5e.');
    await this.sweep();
    const u = await this.#q('SELECT * FROM uploads WHERE id = ? AND site = ?', id, site).first();
    if (!u) throw new InputError(`There is no upload "${id}" for this site: it was used already, or its time ran out (a link after ${LIMITS.openMinutes} minutes, a sent photo after ${LIMITS.keepHours} hours). Ask for a new link with request_upload.`);
    if (u.state === 'receiving') throw new InputError(`The photo of upload "${id}" is arriving just now. Try again in a moment.`);
    if (u.state !== 'received') throw new InputError(`Nothing has been sent through the link of upload "${id}" yet. Ask the client to open the link, choose the photo and press "Send the photo", then try again. The link runs out at ${new Date(u.until * 1000).toISOString()}.`);
    const object = await this.bucket.get(key(site, id));
    if (!object) throw new InputError(`The photo of upload "${id}" is no longer kept. Ask for a new link with request_upload.`);
    const bytes = Buffer.from(await object.arrayBuffer());
    const about = inspectImage(bytes);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (hash !== u.hash) throw new Error(`the stored bytes of upload ${id} are not the ones that were received`);
    const refused = u.tries ? ` The page refused ${u.tries === 1 ? 'one file that was' : `${u.tries} files that were`} not a usable photo before it; none of those was kept, nor any file too big to take.` : '';
    const sent = `The one photo the client sent: ${about.width} by ${about.height} pixels, ${mb(bytes.length)}, received at ${u.received}.${refused}`;
    return { bytes, ...about, hash, url: `sent by the client through upload ${id}`, sent };
  }

  // After the photo is in the library: the upload is done with, row and bytes.
  async used(site, id) {
    try {
      await this.#q('DELETE FROM uploads WHERE id = ? AND site = ?', id, site).run();
      await this.bucket.delete(key(site, id));
    } catch (e) { this.log({ level: 'error', site, error: `upload ${id} was used but could not be removed; it runs out by itself: ${e?.message || e}` }); }
  }
}
