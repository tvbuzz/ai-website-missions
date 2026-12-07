// The front Worker's side of the database and the file storage: it holds the
// D1 and R2 bindings, and answers the server's calls on them (db.js and
// bucket.js make those calls). Nothing here imports anything, so the front
// can take it as it is; the tests run it on the stand-ins.

// A key of the file storage is a path of plain names. Nothing a caller passes can climb out.
// inbox/<site>/<receipt>.json is a hand-over from Yomli, which the front's inbox
// door keeps and the runner in the server's container reads (../../inbox).
export const KEY = /^(sites|publisher|inbox)\/[a-z0-9][a-z0-9-]{0,62}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,8}$/;

export class DatabaseError extends Error {}

// The server's own tables. The route takes statements on these and nothing
// else; db.js's schema is held to this list by a test.
// The last six are the Yomli inbox's (../../inbox/src/queue.js, and its feed
// pickup's two, ../../inbox/src/feeds.js), which keeps
// its hand-overs and jobs in the same database: the front's inbox door writes
// them with the binding, and the runner in the container through this route.
// uploads is the photo link's (uploads.js), core_rollout the core roll-out's (rollout.js),
// edit_holds the pause on a site's changes (holds.js).
export const TABLES = ['sites', 'versions', 'previews', 'live_log', 'events', 'publish_locks', 'core_rollout', 'edit_holds', 'host_claims', 'accounts', 'clients', 'pending', 'mail_sent', 'codes', 'grants', 'access', 'refresh', 'client_auth', 'assertions', 'uploads', 'inbox_sites', 'inbox_nonces', 'inbox_jobs', 'inbox_sent', 'inbox_feeds', 'inbox_feed_items'];

// One statement of the kinds the server sends: a SELECT, INSERT, UPDATE or
// DELETE on its own tables, or the schema's own CREATE ... IF NOT EXISTS. No
// second statement, no comment, nothing on SQLite's own tables, no PRAGMA,
// ATTACH, DROP, ALTER or plain SQL by exec. Whoever holds the route's secret
// can still read and write the server's tables: that is what the route is.
export function allowedStatement(sql) {
  if (typeof sql !== 'string') return false;
  const text = sql.trim().replace(/;$/, '');
  if (!text || text.includes(';') || text.includes('--') || text.includes('/*')) return false;
  const words = text.toLowerCase();
  if (/\b(pragma|attach|detach|drop|alter|vacuum|reindex|analyze|savepoint|release|rollback|commit|begin|load_extension|readfile|writefile|fts\d?|virtual|trigger|view)\b/.test(words)) return false;
  if (/sqlite_|pragma_/.test(words)) return false;
  const first = /^\s*([a-z]+)/.exec(words)?.[1];
  const flat = words.replace(/\s+/g, ' ');
  if (first === 'create') {
    const made = /^create table if not exists ([a-z_]+) ?\(/.exec(flat) || /^create index if not exists [a-z_]+ on ([a-z_]+) ?\(/.exec(flat);
    return Boolean(made) && TABLES.includes(made[1]);
  }
  if (!['select', 'insert', 'update', 'delete'].includes(first)) return false;
  // Names are read outside the text in single quotes, which is a value; a
  // name in double quotes, backticks or brackets is one the server never
  // writes, and could hide a table that is not ours.
  const bare = flat.replace(/'(?:[^']|'')*'/g, "''");
  if (/["`[\]]/.test(bare)) return false;
  // Tables listed with commas after FROM are not used by the server: each
  // table comes after FROM or JOIN, where it is read.
  if (/\b(?:from|join)\s+[a-z_][a-z0-9_]*(?:\s+(?:as\s+)?[a-z_][a-z0-9_]*)?\s*,/.test(bare)) return false;
  // Every name after FROM, JOIN, INTO or UPDATE is one of ours ("DO UPDATE
  // SET" of an upsert names no table, and a sub-select starts with "(").
  const names = [...bare.matchAll(/\b(?:from|join|into|update)\s+([a-z_][a-z0-9_]*)/g)].map((m) => m[1]).filter((n) => n !== 'set');
  return names.length > 0 && names.every((n) => TABLES.includes(n));
}

// What the front Worker does with one call: the same three operations on the
// D1 binding, and batches of them. Kept here, beside the client that sends
// them, so that the two can be tested together on this machine
// (test/front.test.js).
export async function answerDatabaseCall(db, { op, statements }) {
  if (!['first', 'all', 'run', 'batch'].includes(op) || !Array.isArray(statements) || !statements.length || statements.length > 50) throw new DatabaseError('Not a database call');
  if (op !== 'batch' && statements.length !== 1) throw new DatabaseError('Not a database call');
  for (const s of statements) {
    if (typeof s?.sql !== 'string' || s.sql.length > 100000 || !Array.isArray(s.params) || s.params.length > 100) throw new DatabaseError('Not a statement');
    if (!allowedStatement(s.sql)) throw new DatabaseError('Not a statement this route takes');
  }
  const prepared = statements.map((s) => db.prepare(s.sql).bind(...s.params));
  if (op === 'batch') return db.batch(prepared);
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
