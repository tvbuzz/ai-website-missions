// A stand-in for Cloudflare's D1 binding, on Node's own SQLite, so that the store's tests
// run in-process and fast. It is written from Cloudflare's D1 pages as read on 2026-12-05
// (the Workers Binding API: prepare, bind, run, all, first, raw, batch, exec) and keeps the
// behaviour the store leans on:
//
//   - bind() takes ordered (?NNN) and anonymous (?) parameters, at most 100 of them;
//     undefined is refused with a D1_TYPE_ERROR; true and false are stored as 1 and 0
//   - run() and all() answer { success, meta, results }; meta.changes says how many rows
//     the statement changed, meta.last_row_id the last row inserted
//   - first() answers the first row or null, or one column of it
//   - batch() runs its statements as ONE transaction: if one fails, none is kept
//   - BEGIN, COMMIT and SAVEPOINT are refused: D1 has no transaction in SQL
//   - a statement run with fewer or more values than it has parameters is refused
//
// For the tests it can also be told to fail: failNext(pattern, n) makes the next n
// statements that match fail, as a database that stumbles would.
//
// It is a stand-in, not D1: the store also runs in Cloudflare's own local runtime (in
// test/lead-capture.test.js at the repository's root), which is what tells whether the two
// agree.
import { DatabaseSync } from 'node:sqlite';

const d1Error = (message) => Object.assign(new Error(`D1_ERROR: ${message}`), { name: 'Error' });

export function d1Standin() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const totalChanges = db.prepare('SELECT total_changes() AS n');
  const lastRow = db.prepare('SELECT last_insert_rowid() AS n');
  let inBatch = false;
  const faults = [];
  const counts = { queries: 0 };

  // How many values a statement wants: the highest ?NNN, plus each bare ?.
  const wanted = (sql) => {
    let highest = 0;
    let bare = 0;
    for (const m of sql.matchAll(/\?(\d*)/g)) { if (m[1]) highest = Math.max(highest, Number(m[1])); else bare += 1; }
    return highest + bare;
  };

  function execute(sql, values) {
    const fault = faults.findIndex((f) => f.pattern.test(sql));
    if (fault >= 0) {
      faults[fault].left -= 1;
      if (faults[fault].left <= 0) faults.splice(fault, 1);
      throw d1Error('the stand-in was told to fail');
    }
    if (values.length !== wanted(sql)) throw d1Error('Wrong number of parameter bindings for SQL query.');
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) throw d1Error('To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements.');
    const started = performance.now();
    let statement;
    try { statement = db.prepare(sql); } catch (e) { throw d1Error(`${e.message}: SQLITE_ERROR`); }
    const before = totalChanges.get().n;
    let rows;
    try { rows = statement.all(...values); } catch (e) { throw d1Error(`${e.message}: SQLITE_ERROR`); }
    const changes = totalChanges.get().n - before;
    return {
      success: true,
      meta: { served_by: 'stand-in', duration: performance.now() - started, changes, last_row_id: lastRow.get().n, changed_db: changes > 0, rows_read: rows.length, rows_written: changes },
      results: rows.map((r) => ({ ...r })),
    };
  }

  function prepared(sql, values = []) {
    return {
      sql,
      values,
      bind(...given) {
        if (given.length > 100) throw d1Error('too many SQL variables: SQLITE_ERROR');
        const out = given.map((v) => {
          if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (v !== null && typeof v === 'object' && !(v instanceof ArrayBuffer) && !ArrayBuffer.isView(v)) throw new Error(`D1_TYPE_ERROR: Type 'object' not supported for value '${v}'`);
          return v;
        });
        return prepared(sql, out);
      },
      async run() { counts.queries += 1; return execute(sql, values); },
      async all() { counts.queries += 1; return execute(sql, values); },
      async first(column) {
        counts.queries += 1;
        const { results } = execute(sql, values);
        if (!results.length) return null;
        if (column === undefined) return results[0];
        if (!(column in results[0])) throw d1Error(`Column not found (${column})`);
        return results[0][column];
      },
      async raw() { counts.queries += 1; return execute(sql, values).results.map((r) => Object.values(r)); },
    };
  }

  return {
    prepare(sql) {
      if (typeof sql !== 'string') throw d1Error('prepare needs a string');
      return prepared(sql);
    },
    async batch(statements) {
      if (inBatch) throw d1Error('a batch is already running');
      counts.queries += 1;
      inBatch = true;
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => execute(s.sql, s.values));
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        inBatch = false;
      }
    },
    async exec(sql) {
      const started = performance.now();
      try { db.exec(sql); } catch (e) { throw d1Error(`${e.message}: SQLITE_ERROR`); }
      return { count: sql.split(';').filter((s) => s.trim()).length, duration: performance.now() - started };
    },
    // For the tests alone: the next n statements that match the pattern fail.
    failNext(pattern, n = 1) { faults.push({ pattern, left: n }); },
    // For the tests alone: how many times the database was asked, a batch counting as one,
    // which is how Cloudflare counts against its limit for one run.
    counts,
    // For the tests alone: a look straight into the tables, past the store.
    peek: (sql, ...values) => db.prepare(sql).all(...values).map((r) => ({ ...r })),
    close: () => db.close(),
  };
}
