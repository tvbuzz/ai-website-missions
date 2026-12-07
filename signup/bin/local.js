#!/usr/bin/env node
// Runs sign-up and payment on this machine, to click through by hand:
//
//   npm run local
//
// It starts the Worker in Cloudflare's local runtime with a database in memory, and the
// stand-in for Stripe beside it. Nothing leaves the machine: no Stripe, no mail, no
// Cloudflare account. Everything is forgotten when it stops.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Miniflare } from 'miniflare';
import { createStandIn } from '../stand-in/stripe.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function startLocal({ port = 8787, standInPort = 8788, quiet = false } = {}) {
  // Both values that Stripe would give are made at random for this run. Neither is a key.
  const webhookSecret = `standin-signing-${randomBytes(18).toString('hex')}`;
  const standIn = createStandIn({ webhookSecret });
  const stripeOrigin = await standIn.start(standInPort);
  // Our own address is fixed before the Worker starts, as it is when deployed: it goes
  // into the links that are mailed. Port 0 means "any free one".
  if (!port) port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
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
      const show = (chunk) => { if (!quiet) process.stdout.write(chunk); };
      stdout.on('data', show); stderr.on('data', show);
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
    },
  });
  const origin = String(await mf.ready).replace(/\/+$/, '');
  standIn.setReceiver(`${origin}/stripe/webhook`);
  const db = await mf.getD1Database('DB');
  // Every file of the folder, in the order of their names, as a deployment applies them.
  const folder = path.join(root, 'migrations');
  for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(path.join(folder, name), 'utf8');
    for (const statement of sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run();
  }
  return { origin, stripeOrigin, standIn, mf, db, async stop() { await mf.dispose(); await standIn.stop(); } };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const local = await startLocal();
  console.log(`
Sign-up and payment, on this machine only.

  The sales page        ${local.origin}/
  The stand-in mailbox  ${local.origin}/dev/outbox   (the sign-in link arrives here)
  Waiting for a person  ${local.origin}/dev/attention   (a second payment, a refund, a dispute)
  The stand-in Stripe   ${local.stripeOrigin}   (no card is asked for, no money moves)

Stop with Ctrl-C. Everything is forgotten then.
`);
  const stop = async () => { await local.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
