// Shared by the review's tests. The company is the sample's, made up; its people are three
// invented stakeholders, named by their jobs, as the brief names them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createReviewStore } from '../src/app.js';
import { d1Standin } from '../../lead-store/test/d1-standin.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.join(here, '..', '..');
export const sample = path.join(root, 'sites', 'sample');
// Every migration, in order, as Cloudflare applies them.
const migrations = path.join(here, '..', 'migrations');
const schema = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(migrations, f), 'utf8')).join('\n');

// Not a secret: a made-up value that exists only inside one test run.
export const ADMIN = 'review-test-admin-token-not-a-secret-0123456789';
const adminHash = createHash('sha256').update(ADMIN).digest('hex');

// Monday 2 March 2026, 09:00 UTC. Five working days on is Monday 9 March, 09:00.
export const MONDAY = Date.parse('2026-03-02T09:00:00Z');
export const DAY = 86400000;

export const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `review-test-${name}-`));

// A store on the stand-in database, with a clock the test moves.
export async function makeStore({ start = MONDAY } = {}) {
  const db = d1Standin();
  await db.exec(schema);
  const time = { ms: start };
  const logs = [];
  const store = createReviewStore({ clock: () => time.ms, log: (line) => logs.push(line) });
  const env = { DB: db, ADMIN_TOKEN_SHA256: adminHash };
  const call = async (token, method, address, body, headers = {}) => {
    const res = await store.fetch(new Request(`https://review.example${address}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    }), env);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, text, headers: res.headers };
  };
  const open = async (def = definition()) => {
    const r = await call(ADMIN, 'POST', '/v1/rounds', def);
    assert.equal(r.status, 201, r.text);
    return r.data;
  };
  // One person, by their own link.
  const as = (token) => ({
    state: () => call(token, 'GET', '/api/review/state'),
    put: (what, body) => call(token, 'PUT', `/api/review/${what}`, body),
    post: (what, body = {}) => call(token, 'POST', `/api/review/${what}`, body),
    del: (what, body) => call(token, 'DELETE', `/api/review/${what}`, body),
  });
  const manage = (token) => ({
    get: (what) => call(token, 'GET', `/v1/round/${what}`),
    post: (what, body) => call(token, 'POST', `/v1/round/${what}`, body),
  });
  return { db, env, store, time, logs, call, open, as, manage, later: (days) => { time.ms += days * DAY; } };
}

// A round as our tooling opens it, made by hand: three versions of a small site. The settings
// are the ones the marks step along; d2 differs from d1 in its type and its voice.
const order = ['hero', 'proof_bar', 'problem', 'offers', 'method', 'faq', 'cta_band', 'contact_form'];
const pages = [
  { path: '/', title: 'Larkfield Energy Audits', kind: 'home', parts: ['header', ...order, 'footer'] },
  { path: '/about/', title: 'About Larkfield', kind: 'about', parts: ['header', 'hero', 'body', 'footer'] },
];
const checks = (over = {}) => ({ must_haves_met: true, must_nots_clear: true, proof_confirmed: true, reasons: [], waiting: [], human: [{ id: 'n3', text: 'No stock photographs of handshakes' }], ...over });
const base = {
  '/taste/colour/saturation': 'moderate', '/taste/colour/scheme': 'mixed', '/taste/colour/contrast': 'standard',
  '/taste/type/heading_class': 'serif_modern', '/taste/type/body_class': 'sans_humanist', '/taste/type/scale_ratio': 1.25, '/taste/type/heading_weight': 600, '/taste/type/heading_case': 'sentence',
  '/taste/density': 'balanced', '/taste/imagery/amount': 'moderate',
  '/taste/tone/formality': 3, '/taste/tone/technicality': 2, '/taste/tone/assertiveness': 3, '/taste/tone/warmth': 4, '/taste/tone/person': 'we_you',
};
export function definition(over = {}) {
  return {
    site: 'sample', brief_id: 'sample-larkfield', company: 'Larkfield Energy Audits', n: 1,
    versions: [
      { id: 'd1', direction: 'd1', name: 'Measured', idea: 'The figures a building owner gets back, first.', choosable: true, settings: { ...base }, section_order: order, pages, checks: checks() },
      { id: 'd2', direction: 'd2', name: 'On site', idea: 'A real building, and the people who walk round it.', choosable: true, settings: { ...base, '/taste/type/heading_class': 'sans_grotesque', '/taste/type/heading_weight': 700, '/taste/tone/warmth': 5, '/taste/tone/technicality': 3 }, section_order: order, pages, checks: checks() },
      { id: 'd3', direction: 'd3', name: 'Briefing', idea: 'A trade journal that happens to do surveys.', choosable: true, settings: { ...base, '/taste/colour/scheme': 'dark' }, section_order: order, pages, checks: checks({ proof_confirmed: false, waiting: ["line p7 of the brief's proof"] }) },
    ],
    people: [
      { id: 's1', role: 'Managing director', decider: true },
      { id: 's2', role: 'Lead energy assessor', decider: false },
      { id: 's3', role: 'Office and marketing manager', decider: false },
    ],
    locked: ['/taste/tone/technicality'],
    rules: [
      { id: 'm2', list: 'must_have', text: 'Show how a survey works, step by step', check: { type: 'section_present', target: 'method' } },
      { id: 'm3', list: 'must_have', text: 'Plain words: our readers are owners, not engineers', check: { type: 'setting_in', target: '/taste/tone/technicality', value: [1, 2] } },
      { id: 'n1', list: 'must_not', text: 'No price list: every building is different', check: { type: 'section_absent', target: 'pricing' } },
    ],
    conflicts_open: 0,
    ...over,
  };
}

// Every version scored, so that a person can hand in.
export async function scoreAll(person, scores) {
  for (const [version, score, works = '', turn_down = ''] of scores) {
    const r = await person.put('score', { version, score, works, turn_down });
    assert.equal(r.status, 200, r.text);
  }
}

// A copy of a site folder, with its brief changed, to build from.
export function siteCopy(from, editBrief) {
  const dir = tmp('site');
  fs.cpSync(from, dir, { recursive: true });
  if (editBrief) {
    const file = path.join(dir, 'brief.json');
    const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, `${JSON.stringify(editBrief(brief) ?? brief, null, 2)}\n`);
  }
  return dir;
}
export const readBrief = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
export const writeBrief = (dir, brief) => fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);

// Playwright, found the way the check finds it. Where it is missing the browser tests fail,
// by name; SKIP_BROWSER_TESTS=1 leaves them out on purpose, as at the repository's root.
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* missing: the tests that need it say so */ }
export const browser = {
  chromium,
  skip: process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false,
  need: () => assert.ok(chromium, 'Playwright is not installed, so the review screen is untested in a browser. Install it (see the read-me), or set SKIP_BROWSER_TESTS=1 to leave these tests out on purpose.'),
};
