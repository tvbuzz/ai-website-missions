// A paid client whose brief cannot be opened is told to a person, not only written to the log:
// sign-up's notes (the same list as every other "a person should look") get one, the tick's
// answer names the client, and the brief is opened at a later tick once the cause is gone.
// (At the fifth join such a failure went to the log alone, and the account page waited for
// ever.) Nothing leaves this machine; the company and address are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { needsAPerson } from '../../signup/src/app.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { openStore as openBriefStore } from '../../brief-chat/src/store.js';
import { createConductor } from '../src/conductor.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `journey-${name}-`));
const schemaOf = (folder) => fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('\n');

test('a brief that cannot be opened is a note for a person and a line in the tick\'s answer; it opens once the cause is gone', async () => {
  const db = d1Standin();
  await db.exec(schemaOf(path.join(root, 'signup', 'migrations')));
  const env = { DB: db, STRIPE_MODE: 'stand-in', MAILER: 'stand-in' };
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("INSERT INTO accounts (id, email, company, stripe_customer_id, stripe_session_id, stripe_subscription_id, tier, billing, subscription_status, created_at) VALUES ('acct_a1', 'owner@fjordline.example', 'Fjordline Bikes', 'cus_a1', 'cs_a1', 'sub_a1', 'core', 'monthly', 'trialing', ?)").bind(now).run();
  await db.prepare("INSERT INTO sites (id, account_id, state, created_at) VALUES ('site_a1', 'acct_a1', 'empty', ?)").bind(now).run();

  const store = openBriefStore(tmp('brief'));
  const realCreate = store.create.bind(store);
  let broken = true;
  store.create = (intake) => { if (broken) throw new Error('the brief store could not be written'); return realCreate(intake); };
  const mails = [];
  const conductor = createConductor({
    dataDir: tmp('journey'), signup: { env }, brief: { store, address: 'https://brief.example/mcp', today: () => '2026-12-07', testData: true },
    review: {}, siteControl: {}, words: async () => null, mail: async (m) => { mails.push(m); }, log: () => {},
  });

  const quiet = console.log;
  console.log = () => {};
  try {
    const first = await conductor.tick();
    assert.deepEqual(first.map((r) => [r.site, r.state]), [['site_a1', 'not_started']], 'the tick names the client whose brief did not open');
    assert.match(first[0].problem, /the brief store could not be written/);
    const notes = (await needsAPerson(env)).filter((n) => n.kind === 'brief_not_opened');
    assert.equal(notes.length, 1, 'a person is told');
    assert.equal(notes[0].ref, 'site_a1');
    assert.match(JSON.parse(notes[0].detail).what, /could not be written/);
    assert.match(notes[0].what, /brief could not be opened/);
    assert.equal(mails.length, 0);

    await conductor.tick();
    assert.equal((await needsAPerson(env)).filter((n) => n.kind === 'brief_not_opened').length, 1, 'a second failure adds no second note');

    broken = false;
    const third = await conductor.tick();
    assert.deepEqual(third.map((r) => [r.site, r.state]), [['site_a1', 'brief']], 'the brief opens once the cause is gone');
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'owner@fjordline.example');
    assert.equal((await db.prepare("SELECT state FROM sites WHERE id = 'site_a1'").first()).state, 'in_progress');
  } finally { console.log = quiet; }
});
