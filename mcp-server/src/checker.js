// The generator's full check where the server is hosted.
//
// The check opens every page in a browser (Chromium, about 490 MB while it
// runs). The server's container does not run it: a check service of its own
// does, in a container of its own, one check at a time. A browser that runs
// wild there ends that container's check, never a client's request. The
// service keeps nothing between checks and holds no key but the one the
// server calls it with.
//
//   remoteCheck({ url, secret }) -> a check function, as the server takes one
//     (build.js): it sends the version's site folder, and gets back the
//     verdict and the built folder, which the publisher then puts up. What
//     was checked is what goes up: the server does not build it again.
//   checkService({ dir, secret }) -> a request handler for the service
//     (bin/check-service.js): POST /check with a packed site folder.
//
// Both ends speak pack.js. The answer is the verdict as verdict.json, then the
// build under out/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pack, unpack, PackError } from './pack.js';
import { runCheck, DRAWN_COPY } from './build.js';

const SITE_MOST = 200 * 1024 * 1024;
const BUILD_MOST = 400 * 1024 * 1024;
// What a check's verdict carries back from the service; `drawn`: the posts whose
// share picture the check drew (build.js), for the preview to say so. The
// photos' smaller copies it drew travel beside the verdict, under copies/ by
// their names in the assets folder, for the preview's record to keep (build.js).
const VERDICT = ['ran', 'passed', 'summary', 'problems', 'seconds', 'kind', 'forAPerson', 'drawn'];
const rm = (dir) => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); };
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const notRun = (why, extra = {}) => ({ ran: false, passed: false, kind: 'full', summary: `The check could not run: ${why}. Nothing can be published until it runs.`, problems: [], outDir: null, manifest: null, ...extra });

export function remoteCheck({ url, secret, fetch = globalThis.fetch, timeoutMs = 240000, scratchDir = os.tmpdir() }) {
  if (!/^https?:\/\//.test(url || '') || !secret || secret.length < 32) throw new Error('remoteCheck needs the service\'s address and a secret of 32 characters or more');
  const base = url.replace(/\/$/, '');
  // The service checks one site at a time, so this server sends it one at a
  // time too: a second preview waits here for its turn, as it does on one
  // machine (build.js), and is not bounced as busy. How many may wait is the
  // tools' own limit (previews-waiting). The service's "busy" is then left
  // for a second server, or for a check of an earlier run still finishing.
  let line = Promise.resolve();
  return (store, n) => {
    const turn = line.then(() => checkOnce(store, n));
    line = turn.catch(() => {});
    return turn;
  };
  async function checkOnce(store, n) {
    const dir = fs.mkdtempSync(path.join(scratchDir, 'site-check-'));
    try {
      const site = path.join(dir, 'site');
      store.materialize(n, site);
      store.addPhotoCopies?.(n, site);
      const body = pack(site);
      rm(site);
      let res;
      try {
        res = await fetch(`${base}/check`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs), headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/octet-stream' } });
      } catch (e) {
        return { ...notRun(e?.name === 'TimeoutError' ? `the check service gave no answer within ${Math.round(timeoutMs / 1000)} seconds` : 'the check service could not be reached; try again in a minute'), dir, fault: { error: String(e?.message || e).slice(0, 300) } };
      }
      if (res.status === 503) { await res.arrayBuffer().catch(() => {}); return { ...notRun('the check service is busy with another site; try preview again in a minute'), dir }; }
      if (!res.ok) { const text = (await res.text().catch(() => '')).slice(0, 300); return { ...notRun('the check service refused it, which the studio can see in the server\'s log'), dir, fault: { status: res.status, said: text } }; }
      const reply = path.join(dir, 'reply');
      try { unpack(Buffer.from(await res.arrayBuffer()), reply, { maxBytes: BUILD_MOST }); } catch (e) { if (e instanceof PackError) return { ...notRun('the check service\'s answer was not one this server reads'), dir, fault: { error: e.message } }; throw e; }
      const verdict = JSON.parse(fs.readFileSync(path.join(reply, 'verdict.json'), 'utf8'));
      const outDir = fs.existsSync(path.join(reply, 'out', 'build.json')) ? path.join(reply, 'out') : null;
      const manifest = outDir ? JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8')) : null;
      const out = { kind: 'full', problems: [], ...Object.fromEntries(VERDICT.filter((k) => k in verdict).map((k) => [k, verdict[k]])), dir, outDir, manifest };
      if (verdict.fault) out.fault = verdict.fault;
      out.copies = (Array.isArray(verdict.copies) ? verdict.copies : []).filter((name) => typeof name === 'string' && DRAWN_COPY.test(name))
        .map((name) => ({ name, file: path.join(reply, 'copies', name) })).filter((c) => fs.existsSync(c.file));
      // A verdict of "passed" with no build to put up is no pass.
      if (out.passed === true && !outDir) return { ...notRun('the check service sent no build back'), dir };
      return out;
    } catch (e) { rm(dir); throw e; }
  }
}

// The service's side. dir: its own folder for scratch; emptied at start, and
// each check's folder is removed when its answer has gone. check: how a check
// runs (runCheck by default, its process group ended after it).
export function checkService({ dir, secret, check = (store, n) => runCheck(store, n, { group: true, scratchDir: path.join(dir, 'runs') }), log = () => {} }) {
  if (!secret || secret.length < 32) throw new Error('checkService needs a secret of 32 characters or more');
  const root = path.resolve(dir);
  rm(root);
  fs.mkdirSync(path.join(root, 'runs'), { recursive: true });
  let busy = false;
  return async (request) => {
    const u = new URL(request.url);
    if (u.pathname === '/health' && request.method === 'GET') return new Response(busy ? 'busy' : 'ready', { status: 200 });
    if (u.pathname !== '/check' || request.method !== 'POST') return new Response('Not found', { status: 404 });
    const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '')?.[1];
    if (!given || !same(given, secret)) return new Response('Not signed', { status: 401 });
    // One check at a time; a second is told to come back.
    if (busy) return new Response('Busy', { status: 503, headers: { 'retry-after': '30' } });
    const length = Number(request.headers.get('content-length') || 0);
    if (length > SITE_MOST) return new Response('Too large', { status: 413 });
    busy = true;
    const job = fs.mkdtempSync(path.join(root, 'job-'));
    let result = null;
    try {
      const bytes = await readCapped(request, SITE_MOST);
      if (!bytes) return new Response('Too large', { status: 413 });
      const site = path.join(job, 'site');
      try { unpack(bytes, site, { maxBytes: SITE_MOST }); } catch (e) { if (e instanceof PackError) return new Response(`Not a site folder: ${e.message}`, { status: 400 }); throw e; }
      const store = { materialize: (n, to) => fs.cpSync(site, to, { recursive: true }) };
      result = await check(store, 1);
      const verdict = Object.fromEntries(VERDICT.filter((k) => k in result).map((k) => [k, result[k]]));
      const copies = (result.copies || []).flatMap((c) => { try { return [[`copies/${c.name}`, fs.readFileSync(c.file)]]; } catch { return []; } });
      if (copies.length) verdict.copies = copies.map(([name]) => name.slice('copies/'.length));
      if (result.fault) { verdict.fault = { code: result.fault.code ?? null, signal: result.fault.signal ?? null, last: String(result.fault.last || '').slice(-1000) }; log({ level: 'error', error: 'a check stopped on a fault of its own', ...verdict.fault }); }
      const head = pack(null, { extra: [['verdict.json', JSON.stringify(verdict)], ...copies] });
      const body = result.outDir ? Buffer.concat([head, packUnder(result.outDir, 'out')]) : head;
      return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
    } finally {
      rm(result?.dir);
      rm(job);
      busy = false;
    }
  };
}

// The note a build leaves at the top of its folder, so that the next build
// may empty it (core/build.js, MARKER). It is about that folder on that disk,
// is never put up, and does not travel: pack.js takes no hidden name.
const BUILD_MARK = '.ai-website-build';

// A folder packed with its paths under a prefix.
function packUnder(dir, prefix) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    const rel = path.relative(dir, file).split(path.sep).join('/');
    if (rel === BUILD_MARK) continue;
    files.push([`${prefix}/${rel}`, fs.readFileSync(file)]);
  }
  return pack(null, { extra: files });
}

async function readCapped(request, most) {
  if (!request.body) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.length;
    if (size > most) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
