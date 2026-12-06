// The front Worker's side of the database and the file storage: it holds the
// D1 and R2 bindings, and answers the server's calls on them (db.js and
// bucket.js make those calls). Nothing here imports anything, so the front
// can take it as it is; the tests run it on the stand-ins.

// A key of the file storage is a path of plain names. Nothing a caller passes can climb out.
export const KEY = /^(sites|publisher)\/[a-z0-9][a-z0-9-]{0,62}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,8}$/;

export class DatabaseError extends Error {}

// What the front Worker does with one call: the same four operations on the
// D1 binding. Kept here, beside the client that sends them, so that the two
// can be tested together on this machine (test/front.test.js).
export async function answerDatabaseCall(db, { op, statements }) {
  if (!['first', 'all', 'run', 'batch', 'exec'].includes(op) || !Array.isArray(statements) || !statements.length || statements.length > 50) throw new DatabaseError('Not a database call');
  for (const s of statements) if (typeof s?.sql !== 'string' || s.sql.length > 100000 || !Array.isArray(s.params) || s.params.length > 100) throw new DatabaseError('Not a statement');
  const prepared = statements.map((s) => db.prepare(s.sql).bind(...s.params));
  if (op === 'batch') return db.batch(prepared);
  if (op === 'exec') return [await db.exec(statements[0].sql)];
  if (op === 'first') return [await prepared[0].first()];
  if (op === 'all') return [await prepared[0].all()];
  return [await prepared[0].run()];
}

// What the front Worker does with one call on its R2 binding. Kept here,
// beside the client, so that both can be tested together on this machine.
export async function answerBucketCall(bucket, request, key) {
  const method = request.method;
  if (!key) {
    if (method !== 'GET') return new Response('Not a storage call', { status: 405 });
    const q = new URL(request.url).searchParams;
    const prefix = q.get('prefix') || '';
    if (!/^(sites|publisher)\//.test(prefix)) return new Response('A listing names its prefix', { status: 400 });
    const listed = await bucket.list({ prefix, limit: Math.min(Number(q.get('limit')) || 1000, 1000), ...(q.get('cursor') ? { cursor: q.get('cursor') } : {}) });
    return Response.json({ objects: listed.objects.map((o) => ({ key: o.key, size: o.size })), truncated: listed.truncated, ...(listed.truncated ? { cursor: listed.cursor } : {}) });
  }
  if (!KEY.test(key)) return new Response('Not a key this storage keeps', { status: 400 });
  if (method === 'HEAD') { const o = await bucket.head(key); return new Response(null, { status: o ? 200 : 404, headers: o ? { 'x-object-size': String(o.size) } : {} }); }
  if (method === 'GET') { const o = await bucket.get(key); return o ? new Response(await o.arrayBuffer(), { headers: { 'content-type': 'application/octet-stream', 'x-object-size': String(o.size) } }) : new Response('Not found', { status: 404 }); }
  if (method === 'PUT') { const bytes = await request.arrayBuffer(); await bucket.put(key, bytes); return new Response(null, { status: 204 }); }
  if (method === 'DELETE') { await bucket.delete(key); return new Response(null, { status: 204 }); }
  return new Response('Not a storage call', { status: 405 });
}
