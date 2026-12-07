// The database, in the shape of Cloudflare's D1, and two ways to reach it.
//
// Everything that site control keeps beyond the files of a site lives in one
// SQL database: the sites and their versions, previews, live log and events
// (store.js), and the accounts, assistants, sign-ins and tokens (auth.js).
// The code that uses it calls only what a D1 binding offers:
//
//   db.prepare(sql).bind(...values)  then  .first()  .all()  .run()
//   db.batch([statements])           all of them or none, in one transaction
//   db.exec(sql)                     plain SQL; on this machine only: the route
//                                    takes no plain SQL (answers.js)
//
// so the same code runs on three databases:
//   - localDatabase(file): SQLite on this machine, through Node's own module.
//     It stands in for D1 in the tests and in a run on one machine.
//   - remoteDatabase({ url, secret }): D1 itself, reached from the server's
//     container through the front Worker (front/worker.js), which holds the
//     binding. Every call is one request; a batch is one too.
//   - a D1 binding itself, inside the front Worker.
//
// What D1 does, as this file takes it, rests on memory: Cloudflare's own pages
// were out of reach when it was written. Each point is marked in the read-me's
// list of what a first real run must show.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseError, answerDatabaseCall, allowedStatement } from './answers.js';
import { SCHEMA as INBOX_SCHEMA } from '../../inbox/src/queue.js';
import { FEED_SCHEMA } from '../../inbox/src/feeds.js';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, timezone TEXT NOT NULL,
  created TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, hosting TEXT);
CREATE INDEX IF NOT EXISTS sites_by_account ON sites(account);
CREATE TABLE IF NOT EXISTS versions (site TEXT NOT NULL, n INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY (site, n));
CREATE TABLE IF NOT EXISTS previews (site TEXT NOT NULL, n INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY (site, n));
CREATE TABLE IF NOT EXISTS live_log (site TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (site, seq));
CREATE TABLE IF NOT EXISTS events (site TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (site, seq));
CREATE TABLE IF NOT EXISTS publish_locks (site TEXT PRIMARY KEY, holder TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS core_rollout (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS edit_holds (site TEXT PRIMARY KEY, reason TEXT NOT NULL, since TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS host_claims (host TEXT PRIMARY KEY, site TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS host_claims_by_site ON host_claims(site);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, created TEXT NOT NULL, ended TEXT);
CREATE TABLE IF NOT EXISTS clients (
  client_id TEXT PRIMARY KEY, kind TEXT NOT NULL, client_name TEXT NOT NULL, redirect_uris TEXT NOT NULL,
  created INTEGER NOT NULL, fetched INTEGER);
CREATE TABLE IF NOT EXISTS pending (
  key TEXT PRIMARY KEY, caller TEXT NOT NULL, client_id TEXT NOT NULL, client_name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL, state TEXT, code_challenge TEXT NOT NULL, scopes TEXT NOT NULL,
  expires INTEGER NOT NULL, email_hash TEXT, code_hash TEXT, code_expires INTEGER, code_account TEXT,
  sends INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, account TEXT, ticket TEXT);
CREATE INDEX IF NOT EXISTS pending_by_caller ON pending(caller);
CREATE TABLE IF NOT EXISTS mail_sent (email_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS mail_sent_by_address ON mail_sent(email_hash, at);
CREATE TABLE IF NOT EXISTS codes (
  hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, client_name TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL, account TEXT NOT NULL, site TEXT NOT NULL, scopes TEXT NOT NULL,
  expires INTEGER NOT NULL, used INTEGER, grant_id TEXT);
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, site TEXT NOT NULL, scopes TEXT NOT NULL,
  client_id TEXT NOT NULL, client_name TEXT NOT NULL, resource TEXT NOT NULL, created TEXT NOT NULL, revoked TEXT);
CREATE INDEX IF NOT EXISTS grants_by_account ON grants(account);
CREATE INDEX IF NOT EXISTS grants_by_client ON grants(client_id);
CREATE TABLE IF NOT EXISTS access (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS access_by_grant ON access(grant_id);
CREATE TABLE IF NOT EXISTS refresh (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER);
CREATE INDEX IF NOT EXISTS refresh_by_grant ON refresh(grant_id);
CREATE TABLE IF NOT EXISTS client_auth (
  client_id TEXT PRIMARY KEY, method TEXT NOT NULL, secret_hash TEXT, jwks_uri TEXT, jwks TEXT, keys_fetched INTEGER);
CREATE TABLE IF NOT EXISTS assertions (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS assertions_by_expiry ON assertions(expires);

CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY, site TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, what TEXT, state TEXT NOT NULL,
  created TEXT NOT NULL, until INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, made_by TEXT,
  hash TEXT, ext TEXT, type TEXT, width INTEGER, height INTEGER, size INTEGER, received TEXT);
CREATE INDEX IF NOT EXISTS uploads_by_site ON uploads(site);
CREATE INDEX IF NOT EXISTS uploads_by_until ON uploads(until);
${INBOX_SCHEMA.map((s) => `${s};`).join('\n')}
${FEED_SCHEMA.map((s) => `${s};`).join('\n')}
`;

// The schema, made where it is not there yet. Each statement on its own: D1's
// exec takes one statement a line, as memory has it, and so does this.
export async function migrate(db) {
  for (const statement of SCHEMA.split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)) await db.prepare(statement).run();
  return db;
}

// True for the error a database gives when a row with that key is there.
export const isConflict = (e) => /UNIQUE constraint failed|PRIMARY KEY|SQLITE_CONSTRAINT/i.test(String(e?.message || e));

// D1 refuses undefined, as memory has it; so does this, so that a mistake
// shows on this machine first. A boolean goes in as 1 or 0.
function value(v) {
  if (v === undefined) throw new TypeError('A value bound to a statement is undefined');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v !== 'string' && typeof v !== 'number') throw new TypeError(`A value of type ${typeof v} cannot be bound to a statement`);
  return v;
}

// ---- SQLite on this machine ------------------------------------------------------

let sqlite = null;
async function loadSqlite() {
  if (sqlite) return sqlite;
  // Node says once that its SQLite module is new. That line is the module's,
  // not a fault of this server, and it is left out of the server's output.
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => { if (/SQLite/.test(String(w?.message ?? w))) return; emit.call(process, w, ...rest); };
  try { sqlite = await import('node:sqlite'); } finally { process.emitWarning = emit; }
  return sqlite;
}

class LocalStatement {
  constructor(db, sql, values = []) { this.db = db; this.sql = sql; this.values = values; }
  bind(...values) { return new LocalStatement(this.db, this.sql, values.map(value)); }
  #prepared() { return this.db.handle.prepare(this.sql); }
  // These answer at once, but as promises, as D1's do: code that forgets an
  // await is wrong here as it would be there.
  async first(column) { return this.firstNow(column); }
  async all() { return this.allNow(); }
  async run() { return this.runNow(); }
  firstNow(column) { const row = this.#prepared().get(...this.values) ?? null; return row && column ? row[column] ?? null : row ? { ...row } : null; }
  allNow() { return { success: true, results: this.#prepared().all(...this.values).map((r) => ({ ...r })), meta: {} }; }
  runNow() {
    const s = this.#prepared();
    // A statement that returns rows (RETURNING) is read whole, as D1 does.
    if (/\bRETURNING\b/i.test(this.sql)) { const results = s.all(...this.values).map((r) => ({ ...r })); return { success: true, results, meta: { changes: results.length } }; }
    const r = s.run(...this.values);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

class LocalDatabase {
  constructor(handle) { this.handle = handle; }
  // The same statements as the front's database route takes (answers.js), so
  // that one that the hosted form would refuse fails here first.
  prepare(sql) { if (!allowedStatement(sql)) throw new DatabaseError(`Not a statement the database route takes: ${String(sql).slice(0, 80)}`); return new LocalStatement(this, sql); }
  async batch(statements) {
    this.handle.exec('BEGIN IMMEDIATE');
    try {
      const out = statements.map((s) => (/^\s*(SELECT|WITH)\b/i.test(s.sql) ? s.allNow() : s.runNow()));
      this.handle.exec('COMMIT');
      return out;
    } catch (e) { try { this.handle.exec('ROLLBACK'); } catch { /* the transaction is gone already */ } throw e; }
  }
  async exec(sql) { this.handle.exec(sql); return { count: sql.split(';').filter((s) => s.trim()).length }; }
  close() { this.handle.close(); }
}

// SQLite in a file (or ':memory:'), with the schema in place. Other processes
// on this machine may open the same file (the command-line tools do): writes
// wait for each other for up to five seconds.
export async function localDatabase(file = ':memory:') {
  const { DatabaseSync } = await loadSqlite();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const handle = new DatabaseSync(file);
  handle.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') handle.exec('PRAGMA journal_mode = WAL');
  return migrate(new LocalDatabase(handle));
}

// ---- D1 through the front Worker ------------------------------------------------

// The body of one call to the front's database route, and the answer: what a
// statement is when it travels. The front (front/worker.js) reads the same.
export const toWire = (statements) => statements.map((s) => ({ sql: s.sql, params: s.values }));

class RemoteStatement {
  constructor(db, sql, values = []) { this.db = db; this.sql = sql; this.values = values; }
  bind(...values) { return new RemoteStatement(this.db, this.sql, values.map(value)); }
  async first(column) { const row = (await this.db.call('first', [this]))[0] ?? null; return row && column ? row[column] ?? null : row; }
  async all() { return (await this.db.call('all', [this]))[0]; }
  async run() { return (await this.db.call('run', [this]))[0]; }
}


export { DatabaseError, answerDatabaseCall };

class RemoteDatabase {
  constructor({ url, secret, fetch = globalThis.fetch, timeoutMs = 15000 }) {
    if (!url || !secret) throw new Error('remoteDatabase needs the front\'s address and the shared secret');
    this.url = `${url.replace(/\/$/, '')}/_internal/db`; this.secret = secret; this.fetch = fetch; this.timeoutMs = timeoutMs;
  }
  prepare(sql) { return new RemoteStatement(this, sql); }
  async call(op, statements) {
    const res = await this.fetch(this.url, {
      method: 'POST', signal: AbortSignal.timeout(this.timeoutMs),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.secret}` },
      body: JSON.stringify({ op, statements: toWire(statements) }),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { throw new DatabaseError(`The database route answered ${res.status} with no JSON`); }
    if (!res.ok || !body.ok) throw new DatabaseError(body.error || `The database route answered ${res.status}`);
    return body.results;
  }
  async batch(statements) { return this.call('batch', statements); }
  // No exec: the route takes single statements of the server's own kinds (answers.js).
}

export const remoteDatabase = (options) => new RemoteDatabase(options);

