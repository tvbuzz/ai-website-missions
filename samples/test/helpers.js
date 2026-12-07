// Shared by the sample round's tests. Both companies are made up, as are their people, who are
// named by their jobs, as the brief names them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createSampleStore } from '../src/app.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';
import { beforeTheFirstLook } from '../build.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.join(here, '..', '..');
// Larkfield Energy Audits: the sample site, three people.
export const sample = path.join(root, 'sites', 'sample');
// Tidewater Bookkeeping: the generator's small test site, given a fourth person here.
export const minimal = path.join(root, 'test', 'fixtures', 'minimal-site');
// Every migration, in order, as Cloudflare applies them.
const migrations = path.join(here, '..', 'migrations');
const schema = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(migrations, f), 'utf8')).join('\n');

// Not a secret: a made-up value that exists only inside one test run.
export const ADMIN = 'samples-test-admin-token-not-a-secret-0123456789';
const adminHash = createHash('sha256').update(ADMIN).digest('hex');

// Monday 2 March 2026, 09:00 UTC. Five working days on is Monday 9 March, 09:00.
export const MONDAY = Date.parse('2026-03-02T09:00:00Z');
export const DAY = 86400000;

export const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `samples-test-${name}-`));
export const readBrief = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
export const writeBrief = (dir, brief) => fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);

// A copy of a site folder whose brief stands as it did before the first look: settled, with no
// direction chosen. `edit` changes the brief further.
export function siteBefore(from, edit) {
  const dir = tmp('site');
  fs.cpSync(from, dir, { recursive: true });
  let brief = beforeTheFirstLook(readBrief(dir));
  if (edit) brief = edit(brief) ?? brief;
  writeBrief(dir, brief);
  return dir;
}
// A fourth person, invented: the bookkeeper who keeps the firm's own books.
export const withFourth = (brief) => {
  const s2 = brief.stakeholders.find((s) => s.id === 's2');
  brief.stakeholders.push({ ...s2, id: 's4', role: 'Senior bookkeeper', lens: s2.lens, brief_id: `${brief.brief_id}-s4` });
  return brief;
};

// A store on the stand-in database, with a clock the test moves.
export async function makeStore({ start = MONDAY } = {}) {
  const db = d1Standin();
  await db.exec(schema);
  const time = { ms: start };
  const logs = [];
  const store = createSampleStore({ clock: () => time.ms, log: (line) => logs.push(line) });
  const env = { DB: db, ADMIN_TOKEN_SHA256: adminHash };
  const call = async (token, method, address, body, headers = {}) => {
    const res = await store.fetch(new Request(`https://samples.example${address}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    }), env);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, text, headers: res.headers };
  };
  const open = async (def) => {
    const r = await call(ADMIN, 'POST', '/v1/samples/rounds', def);
    assert.equal(r.status, 201, r.text);
    return r.data;
  };
  // One person, by their own link.
  const as = (token) => ({
    state: () => call(token, 'GET', '/api/samples/state'),
    react: (sample, verdict, reason) => call(token, 'PUT', '/api/samples/reaction', { sample, verdict, ...(reason != null ? { reason } : {}) }),
    unreact: (sample) => call(token, 'DELETE', '/api/samples/reaction', { sample }),
    handIn: () => call(token, 'POST', '/api/samples/hand-in', {}),
  });
  const manage = (token) => ({
    get: (what) => call(token, 'GET', `/v1/samples/${what}`),
    close: () => call(token, 'POST', '/v1/samples/close', {}),
  });
  return { db, env, store, time, logs, call, open, as, manage, later: (days) => { time.ms += days * DAY; } };
}

// A round's definition as the build writes it, made by hand: three directions, a contrast of
// two of them, three people.
export function definition(over = {}) {
  return {
    site: 'sample', brief_id: 'sample-larkfield', company: 'Larkfield Energy Audits',
    people: [
      { id: 's1', role: 'Managing director', decider: true },
      { id: 's2', role: 'Lead energy assessor', decider: false },
      { id: 's3', role: 'Office and marketing manager', decider: false },
    ],
    samples: [
      { id: 'fs1', label: 'Sample C', direction: 'd1', changes: {}, describe: 'figures first, a dark first screen on a light page', path: '/samples/fs1/' },
      { id: 'fs2', label: 'Sample A', direction: 'd2', changes: {}, describe: 'a picture beside the words, a light page', path: '/samples/fs2/' },
      { id: 'fs3', label: 'Sample D', direction: 'd3', changes: {}, describe: 'the newest article first, a dark page', path: '/samples/fs3/' },
      { id: 'fs4', label: 'Sample B', direction: 'd1', contrast: 'type', changes: { '/taste/type/heading_class': 'sans_grotesque' }, describe: 'figures first, plain sans-serif headings', path: '/samples/fs4/' },
    ],
    bases: { d1: '0123456789abcdef', d2: '1123456789abcdef', d3: '2123456789abcdef' },
    ...over,
  };
}

// Each person marks every sample by `verdict(person, sample)` and hands in.
export async function reactAll(store, links, samples, verdict, { reason = () => '', handIn = true, people = Object.keys(links) } = {}) {
  for (const id of people) {
    const me = store.as(links[id]);
    for (const s of samples) {
      const r = await me.react(s.id, verdict(id, s), reason(id, s));
      assert.equal(r.status, 200, r.text);
    }
    if (handIn) assert.equal((await me.handIn()).status, 200);
  }
}

// Playwright, found the way the check finds it. Where it is missing the browser tests fail,
// by name; SKIP_BROWSER_TESTS=1 leaves them out on purpose, as at the repository's root.
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* missing: the tests that need it say so */ }
export const browser = {
  chromium,
  skip: process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false,
  need: () => assert.ok(chromium, 'Playwright is not installed, so the sample screen is untested in a browser. Install it (see the read-me), or set SKIP_BROWSER_TESTS=1 to leave these tests out on purpose.'),
};
