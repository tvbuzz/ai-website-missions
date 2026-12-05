// Shared by the tests. Every person and company here is made up, and every address ends
// in .example, which belongs to nobody. No key and no secret is written in this folder:
// the two values that Stripe would give are made afresh, at random, for each run.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { createStandIn } from '../stand-in/stripe.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.join(here, '..');

export const MIRA = 'mira.okafor@northgate-advisory.example';
export const JONAS = 'jonas.weber@harbourlane.example';

// The files that make the database, in the order they are applied: by name.
export function migrationFiles() {
  const folder = path.join(root, 'migrations');
  return fs.readdirSync(folder).filter((name) => name.endsWith('.sql')).sort().map((name) => path.join(folder, name));
}

// The statements of the migrations, one by one: of every file, or of the ones named.
export function migrationStatements(files = migrationFiles()) {
  return files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean));
}

// The Worker in Cloudflare's local runtime (workerd, through miniflare), with a local D1
// database, and the stand-in for Stripe beside it on its own port.
export async function startWorld({ env = {}, withStandIn = true } = {}) {
  const webhookSecret = `standin-signing-${randomBytes(18).toString('hex')}`;
  const standIn = createStandIn({ webhookSecret });
  const stripeOrigin = withStandIn ? await standIn.start() : 'http://127.0.0.1:9';
  const logs = [];
  // Our own address is fixed before the Worker starts, as it is when deployed: the timer
  // has no request to read it from, and puts it in the links it mails.
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const mf = new Miniflare({
    port,
    host: '127.0.0.1',
    modules: true,
    modulesRoot: root,
    scriptPath: path.join(root, 'src', 'worker.js'),
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2026-07-01',
    d1Databases: { DB: 'signup-local' },
    handleRuntimeStdio(stdout, stderr) {
      const keep = (chunk) => { for (const line of String(chunk).split('\n')) if (line.trim()) logs.push(line); };
      stdout.on('data', keep); stderr.on('data', keep);
    },
    bindings: {
      STRIPE_MODE: 'stand-in',
      STRIPE_API_BASE: stripeOrigin,
      STRIPE_PAGES_ORIGIN: stripeOrigin,
      STRIPE_SECRET_KEY: `standin-not-a-key-${randomBytes(6).toString('hex')}`,
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      MAILER: 'stand-in',
      DEV_TOOLS: 'on',
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      ...env,
    },
  });
  const origin = String(await mf.ready).replace(/\/+$/, '');
  standIn.setReceiver(`${origin}/stripe/webhook`);
  const db = await mf.getD1Database('DB');
  for (const statement of migrationStatements()) await db.prepare(statement).run();

  const world = {
    mf, db, standIn, origin, stripeOrigin, webhookSecret, logs,
    all: async (sql, ...binds) => (await db.prepare(sql).bind(...binds).all()).results,
    one: (sql, ...binds) => db.prepare(sql).bind(...binds).first(),
    run: (sql, ...binds) => db.prepare(sql).bind(...binds).run(),
    counts: async () => ({
      accounts: (await db.prepare('SELECT COUNT(*) AS n FROM accounts').first()).n,
      sites: (await db.prepare('SELECT COUNT(*) AS n FROM sites').first()).n,
      mails: (await db.prepare('SELECT COUNT(*) AS n FROM outbox').first()).n,
      attention: (await db.prepare('SELECT COUNT(*) AS n FROM attention').first()).n,
    }),
    // Empties every table and the stand-in's memory of what was sent, between tests.
    async reset() {
      for (const table of ['sessions', 'signin_links', 'sites', 'signups', 'accounts', 'stripe_events', 'outbox', 'attention', 'pages_to_close', 'form_sends', 'money_back_waiting']) await db.prepare(`DELETE FROM ${table}`).run();
      standIn.reset();
    },
    browser: (options) => browser(world, options),
    async tick() { const worker = await mf.getWorker(); return worker.scheduled({ cron: '*/5 * * * *' }); },
    async stop() { await mf.dispose(); if (withStandIn) await standIn.stop(); },
  };
  return world;
}

// A browser without a screen: it keeps cookies, follows nothing by itself, and sends
// what a browser sends with a form. Each one comes from a network address of its own,
// made up from the range kept for examples (203.0.113.0/24 and a second number), as
// Cloudflare would report it: forms are counted for each address.
let browsers = 0;
export function browser(world, { address = null } = {}) {
  const jar = new Map();
  browsers += 1;
  const from = address || `203.0.113.${browsers % 250 + 1}:${process.pid}:${browsers}`;
  const send = async (method, address, form) => {
    const url = address.startsWith('http') ? address : `${world.origin}${address}`;
    const target = new URL(url);
    const headers = {};
    if (target.origin === world.origin) headers['cf-connecting-ip'] = from;
    if (target.origin === world.origin && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      headers.origin = target.origin;
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(url, { method, headers, body, redirect: 'manual' });
    if (target.origin === world.origin) {
      for (const cookie of res.headers.getSetCookie()) {
        const [pair, ...attributes] = cookie.split(';');
        const eq = pair.indexOf('=');
        const gone = attributes.some((a) => a.trim().toLowerCase() === 'max-age=0');
        if (gone) jar.delete(pair.slice(0, eq)); else jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
    }
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() };
  };
  return {
    jar, address: from,
    get: (address) => send('GET', address),
    post: (address, form = {}) => send('POST', address, form),
    // Fills in the sign-up form as a browser does: it opens the form for the chosen plan,
    // and sends back what the form holds, with the address. Returns where that leads:
    // Stripe's payment page.
    async signUp({ email = MIRA, tier = 'team', billing = 'monthly', yomli_experts, company = 'Northgate Advisory', change = {} } = {}) {
      const query = new URLSearchParams({ tier, billing });
      if (yomli_experts !== undefined) query.set('yomli_experts', String(yomli_experts));
      const page = await send('GET', `/sign-up?${query}`);
      const form = { email, company, ...hiddenFields(page.text, '/sign-up'), ...change };
      return send('POST', '/sign-up', form);
    },
  };
}

// The hidden fields of the form on a page that posts to `action`.
export function hiddenFields(text, action) {
  const form = new RegExp(`<form method="post" action="${action}">([\\s\\S]*?)</form>`).exec(text);
  const fields = {};
  for (const [, name, value] of (form ? form[1] : '').matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[name] = value;
  return fields;
}

export const sessionIdFrom = (payUrl) => new URL(payUrl).pathname.split('/').pop();

// Sign-up, then payment on the stand-in's page. Returns the session's id and the
// address the client is sent back to.
export async function signUpAndPay(world, options = {}) {
  const b = options.browser || world.browser();
  const started = await b.signUp(options);
  if (started.status !== 303) throw new Error(`sign-up answered ${started.status}: ${started.text.slice(0, 200)}`);
  const sessionId = sessionIdFrom(started.location);
  const paid = await b.post(started.location, { email: options.payAs || '', pays_by: options.paysBy || 'card' });
  if (paid.status !== 303) throw new Error(`payment page answered ${paid.status}: ${paid.text.slice(0, 200)}`);
  return { browser: b, sessionId, payUrl: started.location, landing: paid.location };
}

// The newest sign-in link that the stand-in mailer was handed for an address.
export async function linkMailedTo(world, email) {
  const mail = await world.one('SELECT body FROM outbox WHERE to_address = ? ORDER BY id DESC LIMIT 1', email);
  if (!mail) return null;
  const match = /https?:\/\/\S+\/sign-in\/link\?t=([A-Za-z0-9_-]+)/.exec(mail.body);
  return match ? { url: match[0], secret: match[1] } : null;
}
