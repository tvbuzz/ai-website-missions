// Shared by the store's tests. Every person and company here is made up, and every
// address ends in .example, which belongs to nobody.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLeadStore } from '../src/app.js';
import { memoryMailer } from '../src/mail.js';
import { memoryCrm } from '../src/crm.js';
import { d1Standin } from './d1-standin.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
// Every migration file, in the order of their names, as the store's database applies them.
const migrations = path.join(here, '..', 'migrations');
export const schema = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(migrations, f), 'utf8')).join('\n');

// Not a secret: a made-up value that exists only inside one test run.
export const ADMIN = 'test-admin-token-not-a-secret-0123456789';
export const adminHash = createHash('sha256').update(ADMIN).digest('hex');

export const joinery = {
  name: 'Harbour Lane Joinery',
  origin: 'https://www.harbourlane.example',
  notify_to: ['enquiries@harbourlane.example'],
  offers: {
    'audit-checklist': { title: 'The workshop audit checklist', download_url: 'https://www.harbourlane.example/downloads/audit-checklist.pdf' },
    'survey-call': { title: 'A survey call' },
  },
};
export const dental = {
  name: 'Northfield Dental',
  origin: 'https://www.northfield.example',
  notify_to: ['frontdesk@northfield.example'],
};

let counter = 0;
export function lead(over = {}) {
  counter += 1;
  return {
    id: randomUUID(),
    received_at: '2026-01-01T00:00:00.000Z',
    site: 'www.harbourlane.example',
    name: 'Mira Okafor',
    email: 'mira.okafor@visitor.example',
    message: `Could you quote for a staircase? (enquiry ${counter})`,
    offers: [],
    page: '/services/staircases/',
    campaign: { utm_source: 'newsletter', utm_campaign: 'spring' },
    sender: 'sender-fingerprint-aaaa',
    ...over,
  };
}

// A store on the stand-in database, with a stand-in mailer and a clock the test moves.
export async function makeStore(options = {}) {
  const db = d1Standin();
  await db.exec(schema);
  const mailer = options.mailer === undefined ? memoryMailer() : options.mailer;
  const crm = memoryCrm();
  const logs = [];
  const time = { ms: Date.parse('2026-03-02T09:00:00Z') };
  const store = createLeadStore({ mailer, crm: options.noCrm ? [] : [crm], clock: () => time.ms, log: (line) => logs.push(line) });
  const env = { DB: db, ADMIN_TOKEN_SHA256: adminHash, MAIL_FROM: 'notices@mail.agency.example', ...(options.env || {}) };

  const call = async (token, method, address, body, ctx) => {
    const res = await store.fetch(new Request(`https://lead-store${address}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    }), env, ctx);
    const textBody = await res.text();
    let data = null;
    try { data = JSON.parse(textBody); } catch { /* not JSON: an export */ }
    return { status: res.status, headers: res.headers, text: textBody, data };
  };
  const admin = (method, address, body) => call(ADMIN, method, `/v1/admin${address}`, body);
  const addSite = async (id, settings) => {
    const made = await admin('PUT', `/sites/${id}`, settings);
    if (made.status !== 201) throw new Error(`site not made: ${made.text}`);
    const write = (await admin('POST', `/sites/${id}/tokens`, { scope: 'write', label: 'form function' })).data.token;
    const manage = (await admin('POST', `/sites/${id}/tokens`, { scope: 'manage', label: 'client' })).data.token;
    return { id, write, manage };
  };
  const forward = (seconds) => { time.ms += seconds * 1000; };
  const tick = () => store.scheduled({}, env);
  return { store, env, db, mailer, crm, logs, time, call, admin, addSite, forward, tick };
}
