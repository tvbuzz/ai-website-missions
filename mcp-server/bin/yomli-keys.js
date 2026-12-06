#!/usr/bin/env node
// Connects Yomli for a site: the key ids whose secrets Yomli signs its
// hand-overs with (../../inbox: sign.js, queue.js setSiteKeys). An empty list
// (--keys "") stops the site taking hand-overs.
//
//   node bin/yomli-keys.js --data <folder> --site <id> --keys k1[,k2]
//   node bin/yomli-keys.js --hosted --site <id> --keys k1      (INTERNAL_URL, INTERNAL_SECRET)
//
// The secret for each key id is worked out from the master secret by
// inbox/bin/inbox.js; nothing secret is stored or printed here. Giving Yomli
// the secret is the owner's step.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { connectYomli } from '../src/inbox.js';

const { values } = parseArgs({ options: { data: { type: 'string' }, hosted: { type: 'boolean', default: false }, site: { type: 'string' }, keys: { type: 'string' } } });
if ((!values.data && !values.hosted) || !values.site || values.keys == null) {
  console.error('Usage: node bin/yomli-keys.js (--data <folder> | --hosted) --site <id> --keys <key id>[,<key id>]');
  process.exit(2);
}
const keys = values.keys.split(',').map((k) => k.trim()).filter(Boolean);
let close = () => {};
let parts;
if (values.hosted) {
  const { remoteDatabase } = await import('../src/db.js');
  const { remoteBucket } = await import('../src/bucket.js');
  const { Sites } = await import('../src/store.js');
  const url = String(process.env.INTERNAL_URL || '').replace(/\/$/, '');
  const secret = process.env.INTERNAL_SECRET;
  if (!url || !secret) { console.error('--hosted needs INTERNAL_URL and INTERNAL_SECRET'); process.exit(2); }
  const db = remoteDatabase({ url, secret });
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'yomli-keys-'));
  parts = { db, sites: new Sites({ db, bucket: remoteBucket({ url, secret }), cache }) };
  close = () => fs.rmSync(cache, { recursive: true, force: true });
} else {
  const { openData } = await import('../src/admin.js');
  const data = await openData(values.data, 'http://localhost:8787');
  parts = data;
  close = data.close;
}
try {
  const now = await connectYomli(parts, values.site, keys);
  console.log(now.length ? `Site "${values.site}" takes Yomli's hand-overs signed with: ${now.join(', ')}` : `Site "${values.site}" takes no hand-overs from Yomli now.`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally { close(); }
