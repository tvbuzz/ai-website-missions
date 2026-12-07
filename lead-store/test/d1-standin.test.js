// The stand-in database must behave like D1 where the store leans on it; these tests pin
// that down. Whether D1 itself behaves so is tried in test/lead-capture.test.js at the
// repository's root, on Cloudflare's own local runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1Standin } from './d1-standin.js';

async function fresh() {
  const db = d1Standin();
  await db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, n INTEGER); CREATE TABLE u (x TEXT)');
  return db;
}

test('stand-in D1: run and all answer { success, meta, results }, and meta.changes counts the rows changed', async () => {
  const db = await fresh();
  const one = await db.prepare('INSERT INTO t (name, n) VALUES (?1, ?2)').bind('a', 1).run();
  assert.equal(one.success, true);
  assert.equal(one.meta.changes, 1);
  assert.equal(one.meta.last_row_id, 1);
  const none = await db.prepare('INSERT INTO t (name, n) SELECT ?1, ?2 WHERE (SELECT count(*) FROM t) < ?3').bind('b', 2, 1).run();
  assert.equal(none.meta.changes, 0, 'a guarded insert that inserts nothing says so');
  const read = await db.prepare('SELECT * FROM t').all();
  assert.deepEqual(read.results, [{ id: 1, name: 'a', n: 1 }]);
  assert.equal(read.meta.changes, 0);
});

test('stand-in D1: first gives a row, a column or null; raw gives lists', async () => {
  const db = await fresh();
  await db.prepare('INSERT INTO t (name, n) VALUES (?, ?), (?, ?)').bind('a', 1, 'b', 2).run();
  assert.deepEqual(await db.prepare('SELECT name, n FROM t ORDER BY id').first(), { name: 'a', n: 1 });
  assert.equal(await db.prepare('SELECT name FROM t WHERE n = ?1').bind(2).first('name'), 'b');
  assert.equal(await db.prepare('SELECT name FROM t WHERE n = ?1').bind(9).first(), null);
  assert.equal(await db.prepare('SELECT name FROM t WHERE n = ?1').bind(9).first('name'), null);
  await assert.rejects(db.prepare('SELECT name FROM t').first('nope'), /D1_ERROR/);
  assert.deepEqual(await db.prepare('SELECT name, n FROM t ORDER BY id').raw(), [['a', 1], ['b', 2]]);
});

test('stand-in D1: one numbered parameter can be used many times; undefined is refused; true and false are 1 and 0', async () => {
  const db = await fresh();
  await db.prepare('INSERT INTO t (name, n) VALUES (?1, ?2)').bind('a', true).run();
  assert.equal(await db.prepare('SELECT n FROM t WHERE name = ?1 AND ?1 = ?1').bind('a').first('n'), 1);
  assert.throws(() => db.prepare('SELECT ?1').bind(undefined), /D1_TYPE_ERROR/);
  assert.throws(() => db.prepare('SELECT ?1').bind({ a: 1 }), /D1_TYPE_ERROR/);
  assert.throws(() => db.prepare('SELECT 1').bind(...Array(101).fill(1)), /too many SQL variables/);
  assert.equal(await db.prepare('SELECT ?1 AS v').bind(null).first('v'), null);
});

test('stand-in D1: a batch is one transaction, and SQL has no BEGIN', async () => {
  const db = await fresh();
  const out = await db.batch([
    db.prepare('INSERT INTO t (name) VALUES (?1)').bind('a'),
    db.prepare('INSERT INTO u (x) VALUES (?1)').bind('with a'),
  ]);
  assert.deepEqual(out.map((r) => r.meta.changes), [1, 1]);
  await assert.rejects(db.batch([
    db.prepare('INSERT INTO u (x) VALUES (?1)').bind('with b'),
    db.prepare('INSERT INTO t (name) VALUES (?1)').bind('a'), // not unique: fails
  ]), /D1_ERROR.*UNIQUE/);
  assert.deepEqual(await db.prepare('SELECT x FROM u').raw(), [['with a']], 'the first statement of the failed batch was undone');
  await assert.rejects(db.prepare('BEGIN').run(), /D1_ERROR/);
  await assert.rejects(db.prepare('  begin transaction').run(), /D1_ERROR/);
  await assert.rejects(db.prepare('SAVEPOINT x').run(), /D1_ERROR/);
  await assert.rejects(db.prepare('SELECT * FROM nowhere').all(), /D1_ERROR.*no such table/);
});
