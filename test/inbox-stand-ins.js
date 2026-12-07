// Stand-ins for the two Cloudflare bindings the inbox uses: D1 (as SQLite on
// this machine, through Node's own module) and R2 (a map). They take the calls
// the inbox makes and no others, in the same form: every answer is a promise.
const quiet = process.emitWarning;
process.emitWarning = (w, ...rest) => { if (/SQLite/.test(String(w?.message ?? w))) return; quiet.call(process, w, ...rest); };
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = quiet;

const value = (v) => {
  if (v === undefined) throw new TypeError('A value bound to a statement is undefined');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v !== 'string' && typeof v !== 'number') throw new TypeError(`A value of type ${typeof v} cannot be bound to a statement`);
  return v;
};

class Statement {
  constructor(db, sql, values = []) { this.db = db; this.sql = sql; this.values = values; }
  bind(...values) { return new Statement(this.db, this.sql, values.map(value)); }
  async first(column) { this.db.count(this.sql); const row = this.db.handle.prepare(this.sql).get(...this.values) ?? null; return row && column ? row[column] ?? null : row ? { ...row } : null; }
  async all() { this.db.count(this.sql); return { success: true, results: this.db.handle.prepare(this.sql).all(...this.values).map((r) => ({ ...r })), meta: {} }; }
  async run() { this.db.count(this.sql); const r = this.db.handle.prepare(this.sql).run(...this.values); return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
}

export function standInD1() {
  const handle = new DatabaseSync(':memory:');
  const db = {
    handle,
    statements: 0,
    count() { db.statements += 1; },
    prepare(sql) { if (sql.includes(';')) throw new Error('one statement at a time'); return new Statement(db, sql); },
  };
  return db;
}

export function standInR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, body) { objects.set(key, Buffer.from(typeof body === 'string' ? body : body instanceof Uint8Array ? body : new Uint8Array(body))); return { key }; },
    async get(key) { const b = objects.get(key); return b ? { key, size: b.length, text: async () => b.toString('utf8'), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) } : null; },
    async delete(key) { objects.delete(key); },
  };
}

// What a Worker's ctx does with waitUntil: here the tests can wait for it.
export function standInCtx() {
  const pending = [];
  return { waitUntil: (p) => pending.push(p), settled: () => Promise.all(pending.splice(0)) };
}
