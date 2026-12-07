// Site control's numbered migrations after the sign-in lockout work's own two
// (0001, the schema of 9ab7017, and 0002; held for the owner): together,
// 0003 and the files after it hold, word for word and in db.js's order, every
// statement of site control's schema that 9ab7017's lacks, and nothing else.
// A table added to db.js without a numbered file fails this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers.js';
import { SCHEMA } from '../mcp-server/src/db.js';

const statements = (sql) => sql.replace(/--.*$/gm, '').split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);

// The tables and indexes of 9ab7017's schema, the base of the lockout work.
const AT_9AB7017 = ['sites', 'versions', 'previews', 'live_log', 'events', 'publish_locks', 'accounts', 'clients', 'pending', 'mail_sent', 'codes', 'grants', 'access', 'refresh'];

test('the numbered migrations from 0003 on hold every statement of the schema made after 9ab7017, as db.js has it', () => {
  const dir = path.join(root, 'mcp-server', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.every((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f) && Number(f.slice(0, 4)) >= 3), `0001 and 0002 are left to the sign-in lockout work: ${files.join(', ')}`);
  assert.deepEqual(files.map((f) => Number(f.slice(0, 4))), files.map((_, i) => i + 3), 'numbered one after another from 0003');
  const waiting = files.flatMap((f) => statements(fs.readFileSync(path.join(dir, f), 'utf8')));
  const onTable = (s) => (/^CREATE TABLE IF NOT EXISTS (\w+)/.exec(s) || /\bON (\w+)\(/.exec(s) || [])[1];
  const newer = statements(SCHEMA).filter((s) => !AT_9AB7017.includes(onTable(s)));
  assert.deepEqual([...waiting].sort(), [...newer].sort());
  assert.deepEqual([...new Set(waiting.map(onTable))].sort(), ['assertions', 'client_auth', 'core_rollout', 'edit_holds', 'host_claims', 'inbox_feed_items', 'inbox_feeds', 'inbox_jobs', 'inbox_nonces', 'inbox_sent', 'inbox_sites', 'uploads']);
  for (const s of waiting) assert.match(s, /^CREATE (TABLE|INDEX) IF NOT EXISTS /, 'a database the schema-at-start already made is left as it is');
});
