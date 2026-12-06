// The front: a Cloudflare Worker before site control's containers. It is the
// one public https address, and it does three things.
//
// 1. Every request from outside goes on to the server's container, with two
//    headers that only the front sets: the caller's address, as Cloudflare
//    gives it (CF-Connecting-IP), and FRONT_SECRET, by which the server knows
//    a request came through here. Both are taken off whatever the caller sent.
// 2. The server's calls on the database and the file storage come back here,
//    to /_internal/db and /_internal/bucket/<key>, signed with
//    INTERNAL_SECRET. The front holds the D1 and R2 bindings and answers them
//    (../mcp-server/src/answers.js). Without the secret those addresses do not
//    exist: the answer is 404.
// 3. The server's checks go to the check service's container, at
//    /_internal/check, signed the same way; the front signs them on with
//    CHECK_SECRET.
//
// How the front reaches a container is passed in (toServer, toChecker): the
// tests pass the servers on this machine; index.example.js shows the lines a
// deploy would use, which rest on memory and were never run.
import { answerDatabaseCall, answerBucketCall } from '../mcp-server/src/answers.js';

const ONLY_THE_FRONT = ['x-front-secret', 'x-caller-address'];

// Two strings compared in a time that does not depend on where they differ.
function same(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const secretOk = (s) => typeof s === 'string' && s.length >= 32;

export async function handleFront(request, env, { toServer, toChecker }) {
  if (!secretOk(env.FRONT_SECRET) || !secretOk(env.INTERNAL_SECRET)) return new Response('This front is not set up.', { status: 500 });
  const url = new URL(request.url);
  if (url.pathname === '/_internal' || url.pathname.startsWith('/_internal/')) return internal(request, env, url, toChecker);
  const headers = new Headers(request.headers);
  for (const name of ONLY_THE_FRONT) headers.delete(name);
  headers.set('x-caller-address', request.headers.get('cf-connecting-ip') || '');
  headers.set('x-front-secret', env.FRONT_SECRET);
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  return toServer(new Request(request.url, { method: request.method, headers, body: hasBody ? request.body : undefined, redirect: 'manual', ...(hasBody ? { duplex: 'half' } : {}) }));
}

async function internal(request, env, url, toChecker) {
  if (!same(request.headers.get('authorization') || '', `Bearer ${env.INTERNAL_SECRET}`)) return new Response('Not found', { status: 404 });
  if (url.pathname === '/_internal/db') {
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    let call;
    try { call = await request.json(); } catch { return Response.json({ ok: false, error: 'Not a database call' }, { status: 400 }); }
    try { return Response.json({ ok: true, results: await answerDatabaseCall(env.DB, call) }); } catch (e) { return Response.json({ ok: false, error: String(e?.message || e).slice(0, 500) }, { status: 400 }); }
  }
  if (url.pathname === '/_internal/bucket' || url.pathname.startsWith('/_internal/bucket/')) {
    const key = url.pathname.slice('/_internal/bucket/'.length);
    let name = null;
    try { name = key ? decodeURIComponent(key) : null; } catch { return new Response('Not a key this storage keeps', { status: 400 }); }
    return answerBucketCall(env.FILES, request, name);
  }
  if (url.pathname === '/_internal/check' && toChecker && secretOk(env.CHECK_SECRET)) {
    const headers = new Headers(request.headers);
    headers.set('authorization', `Bearer ${env.CHECK_SECRET}`);
    const target = new URL('/check', url);
    return toChecker(new Request(target, { method: request.method, headers, body: request.method === 'POST' ? request.body : undefined, duplex: 'half' }));
  }
  return new Response('Not found', { status: 404 });
}
