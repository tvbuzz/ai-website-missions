// The inbox's door: where Yomli hands an article over. It runs in a Cloudflare
// Worker (site control's front, beside its other routes), and needs nothing
// but what a Worker has: the database (D1, env.DB), the file storage (R2,
// env.FILES) and one secret (env.INBOX_MASTER_SECRET).
//
//   POST /yomli/v1/sites/<site>/articles      a hand-over: one article, a list
//                                             of them, or { "articles": [...] }
//                                             in the shape of the core's
//                                             yomli-article schema
//   GET  /yomli/v1/sites/<site>/receipts/<r>  what became of a hand-over
//
// Both are signed (sign.js). The door does not build anything and imports
// nothing of the generator: it checks the request, keeps the article, writes a
// job, and wakes the runner (runner.js), which works in site control's
// container. It answers at once:
//
//   202 { receipt, state: "received" }        kept; the runner will take it
//   200 { receipt, state, same: true }        this very hand-over came already
//                                             (the same bytes for the same site,
//                                             within a day): no second job
//   400  not JSON, or no article in it, or an article with no id or
//        account                              (the nonce is spent all the same)
//   401  not signed for this site, or out of time
//   404  no such route
//   409  this nonce was taken before: a replay
//   413  more than MAX_BYTES
//   429  the site has MOST_WAITING hand-overs that have not ended yet
//
// What a 401 says does not tell a stranger whether the site exists.
import { HEADERS, WINDOW_SECONDS, readHeaders, verify, sha256Hex, siteSecret } from './sign.js';
import { SITE, siteKeys, spendNonce, sameHandOver, addImport, newReceipt, jobOf, waitingJobs, MOST_WAITING } from './queue.js';

export const PREFIX = '/yomli/v1/sites/';
export const MAX_BYTES = 2 * 1024 * 1024; // a week's articles are some tens of kilobytes; the core takes 100 of 400,000 characters at most
const ARTICLES = /^\/yomli\/v1\/sites\/([a-z0-9][a-z0-9-]{0,62})\/articles$/;
const RECEIPT = /^\/yomli\/v1\/sites\/([a-z0-9][a-z0-9-]{0,62})\/receipts\/(r_[0-9a-f]{32})$/;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const NOT_SIGNED = () => json(401, { error: 'This request is not signed for this site. Check the key id, the secret and the signed text.' });
const OUT_OF_TIME = () => json(401, { error: `This request's time is more than ${WINDOW_SECONDS} seconds from ours. Sign it again with the time now.` });

export const isInboxPath = (pathname) => pathname === '/yomli' || pathname.startsWith('/yomli/');

// The body, read to MAX_BYTES and no further. null if it is longer.
async function boundedBody(request) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { try { await reader.cancel(); } catch { /* gone already */ } return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

// Is the request signed by one of the site's keys, now, with a nonce not taken before?
// Returns null when it is, else the answer to give.
async function checkSigned(request, env, { site, path, bodySha, nowSeconds }) {
  const read = readHeaders(request.headers);
  if (!read) return NOT_SIGNED();
  const keys = await siteKeys(env.DB, site);
  // An unknown site and an unknown key are answered as a wrong signature is,
  // after the same work, so the time taken says nothing either.
  const known = keys.includes(read.keyId);
  const secret = await siteSecret(env.INBOX_MASTER_SECRET, site, read.keyId);
  const checked = await verify({ secret, read, method: request.method, path, bodySha, nowSeconds });
  if (!known || (!checked.ok && checked.why === 'signature')) return NOT_SIGNED();
  if (!checked.ok) return OUT_OF_TIME();
  if (!(await spendNonce(env.DB, site, read.nonce, { now: nowSeconds, keepSeconds: 2 * WINDOW_SECONDS + 60 }))) {
    return json(409, { error: 'This nonce was used before. Each request needs a new one.' });
  }
  return null;
}

// Answers a request on the inbox's routes. `wake` tells the runner there is
// work; the Worker passes it to ctx.waitUntil, so the answer does not wait.
export async function handleInbox(request, env, { now = () => Date.now(), wake = () => {} } = {}) {
  if (typeof env.INBOX_MASTER_SECRET !== 'string' || env.INBOX_MASTER_SECRET.length < 32 || !env.DB || !env.FILES) {
    return json(500, { error: 'The inbox is not set up.' });
  }
  const url = new URL(request.url);
  const path = url.pathname;
  const nowSeconds = Math.floor(now() / 1000);

  const receiptRoute = RECEIPT.exec(path);
  if (receiptRoute) {
    if (request.method !== 'GET') return json(405, { error: 'GET only' });
    const [, site, receipt] = receiptRoute;
    const refused = await checkSigned(request, env, { site, path, bodySha: await sha256Hex(''), nowSeconds });
    if (refused) return refused;
    const job = await jobOf(env.DB, receipt);
    if (!job || job.site !== site) return json(404, { error: 'No such receipt for this site.' });
    return json(200, describeJob(job));
  }

  const articlesRoute = ARTICLES.exec(path);
  if (!articlesRoute) return json(404, { error: 'No such route.' });
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  const [, site] = articlesRoute;
  if (!SITE.test(site)) return json(404, { error: 'No such route.' });
  // A request with no signature at all costs no reading of its body.
  if (!readHeaders(request.headers)) return NOT_SIGNED();
  const length = request.headers.get('content-length');
  if (length !== null && !/^\d+$/.test(length)) return json(400, { error: 'A content-length is a number.' });
  if (length !== null && Number(length) > MAX_BYTES) return json(413, { error: `A hand-over takes at most ${MAX_BYTES} bytes. Send fewer articles at a time.` });
  const body = await boundedBody(request);
  if (body === null) return json(413, { error: `A hand-over takes at most ${MAX_BYTES} bytes. Send fewer articles at a time.` });
  const bodySha = await sha256Hex(body);

  const refused = await checkSigned(request, env, { site, path, bodySha, nowSeconds });
  if (refused) return refused;

  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return json(400, { error: 'The body is not JSON in UTF-8.' }); }
  const list = Array.isArray(data) ? data : Array.isArray(data?.articles) ? data.articles : data && typeof data === 'object' ? [data] : null;
  if (!list || !list.length) return json(400, { error: 'The body holds no article: give one article, a list of them, or { "articles": [...] }.' });
  if (!list.every((a) => a && typeof a === 'object' && !Array.isArray(a) && a.id != null && a.account != null)) return json(400, { error: 'Each article is an object with at least an "id" and an "account".' });
  // "via" names the route an article came by; the feed pickup alone sets it (feed-pickup.js), so a receipt never names the wrong one.
  if (list.some((a) => Object.hasOwn(a, 'via'))) return json(400, { error: 'An article sent here carries no "via": that is set by the feed pickup alone.' });

  const kept = await keepHandOver(env, { site, body, bodySha, nowSeconds, wake });
  if (kept.same) return json(200, { receipt: kept.receipt, state: kept.state, same: true });
  if (kept.full) return json(429, { error: `This site has ${MOST_WAITING} hand-overs that have not been dealt with yet. Send again later.` });
  return json(202, { receipt: kept.receipt, state: 'received', articles: list.length });
}

// A hand-over that was checked, kept and made a job: the one way articles
// enter the inbox, for Yomli's signed requests here and for the articles the
// feed pickup reads (feed-pickup.js). body is the hand-over's JSON as bytes.
//   { receipt, state, same: true }  the same bytes for the same site within a day: no second job
//   { full: true }                  the site has MOST_WAITING hand-overs not dealt with yet
//   { receipt, state: 'received' }  kept, a job written, the runner woken
export async function keepHandOver(env, { site, body, bodySha, nowSeconds, wake = () => {} }) {
  if (!SITE.test(site)) throw new Error(`"${site}" is not a site id`);
  const sha = bodySha ?? await sha256Hex(body);
  const again = await sameHandOver(env.DB, site, sha, nowSeconds);
  if (again) return { receipt: again.receipt, state: again.state, same: true };
  if ((await waitingJobs(env.DB, site)) >= MOST_WAITING) return { full: true };
  const receipt = newReceipt();
  const bodyKey = `inbox/${site}/${receipt}.json`;
  // The article is kept before the job names it: a job never points at nothing.
  await env.FILES.put(bodyKey, body, { httpMetadata: { contentType: 'application/json' } });
  await addImport(env.DB, { receipt, site, bodyKey, bodySha: sha, now: nowSeconds });
  await wake({ site, receipt });
  return { receipt, state: 'received' };
}

// What a receipt says to Yomli: where the job stands, and for each article
// whether it is live, held (and for what), kept, refused, or the same article
// as a page the site has by another route (same), and why.
export function describeJob(job) {
  const r = job.result || {};
  return {
    receipt: job.receipt,
    state: job.state, // received | working | retry | done | failed
    ...(r.articles ? { articles: r.articles.map((a) => ({ id: a.id, state: a.state, ...(a.why ? { why: a.why } : {}) })) } : {}),
    ...(r.published ? { published: r.published } : {}),
    ...(r.send_again?.length ? { send_again: r.send_again } : {}),
    ...(r.note ? { note: r.note } : {}),
    ...(job.state === 'failed' || job.state === 'retry' ? { fault: r.fault || null } : {}),
  };
}

export { HEADERS };
