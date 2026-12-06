#!/usr/bin/env node
// The studio's side of sign-in, on the command line. Stand-ins for what the
// product's own account pages will do.
//
//   node bin/token.js account --data <folder> --account <id> --email <address> [--name "Shown name"]
//       an account, and the address its sign-in codes are mailed to
//   node bin/token.js direct --data <folder> --account <id> --site <id> [--rights read,write,publish] [--name "Assistant"] [--url http://localhost:8787]
//       a token without the browser steps, for local trials (valid one hour)
//   node bin/token.js list --data <folder> --account <id>
//       the assistants connected to an account's sites
//   node bin/token.js cut-off --data <folder> --grant <id>
//       ends one connection at once
//   node bin/token.js end-account --data <folder> --account <id>
//       an account that has ended: it signs in no more, and its connections stop
//   node bin/token.js client --data <folder> --name "Gemini Enterprise" --redirect <address> [--redirect <address>] [--method client_secret_post]
//       a client ID and secret for an assistant that is set up with them typed
//       in (Gemini Enterprise; the Gemini app without registration; ChatGPT's
//       predefined client). The secret is shown once; keep it where the
//       assistant's settings ask for it. --method client_secret_basic (the
//       default) or client_secret_post; the server takes the secret either way.
//
// A client signs in with the address of their account and a code mailed to
// it. On one machine the server writes each mail into <data>/mail, where the
// studio reads the code and passes it on.
//
// --url must be the address the server runs at: a token is issued for one server.
//
// Where the server is hosted (README, "The hosted form"), give --hosted in place
// of --data, with INTERNAL_URL and INTERNAL_SECRET set as for bin/yomli-keys.js,
// and --url the server's public address: the records are then the hosted
// database's, reached through the front.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openData } from '../src/admin.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  data: { type: 'string' }, account: { type: 'string' }, site: { type: 'string' }, rights: { type: 'string', default: 'read,write,publish' },
  name: { type: 'string', default: 'command line' }, grant: { type: 'string' }, url: { type: 'string', default: 'http://localhost:8787' }, email: { type: 'string' },
  redirect: { type: 'string', multiple: true }, method: { type: 'string', default: 'client_secret_basic' }, hosted: { type: 'boolean', default: false },
} });
const command = positionals[0];
if ((!values.data && !values.hosted) || !['account', 'direct', 'list', 'cut-off', 'end-account', 'client'].includes(command)) { console.error('Usage: node bin/token.js account|direct|list|cut-off|end-account|client --data <folder> ...  (see the top of this file)'); process.exit(2); }
async function openHosted() {
  const { remoteDatabase } = await import('../src/db.js');
  const { remoteBucket } = await import('../src/bucket.js');
  const { Sites } = await import('../src/store.js');
  const { Auth } = await import('../src/auth.js');
  const url = String(process.env.INTERNAL_URL || '').replace(/\/$/, '');
  const secret = process.env.INTERNAL_SECRET;
  if (!url || !secret || !values.url.startsWith('https://')) { console.error('--hosted needs INTERNAL_URL and INTERNAL_SECRET, and --url the server\'s public https address'); process.exit(2); }
  const db = remoteDatabase({ url, secret });
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'token-'));
  const sites = new Sites({ db, bucket: remoteBucket({ url, secret }), cache });
  const issuer = values.url.replace(/\/$/, '');
  return { auth: new Auth({ db, issuer, resource: `${issuer}/mcp`, sites }), close: () => fs.rmSync(cache, { recursive: true, force: true }) };
}
const data = values.hosted ? await openHosted() : await openData(values.data, values.url);
const { auth } = data;
try {
  if (command === 'account') console.log(JSON.stringify(await auth.createAccount({ id: values.account, name: values.name === 'command line' ? values.account : values.name, email: values.email })));
  if (command === 'direct') {
    const scopes = values.rights.split(',').map((r) => `site:${r.trim()}`);
    const { access_token, grant } = await auth.issueDirect({ account: values.account, site: values.site, scopes, clientName: values.name });
    console.log(access_token);
    console.error(`For site "${grant.site}", rights ${grant.scopes.join(', ')}, valid one hour. Connection id ${grant.id}.`);
  }
  if (command === 'list') console.log(JSON.stringify(await auth.listGrants(values.account), null, 1));
  if (command === 'cut-off') console.log((await auth.revokeGrant(values.grant)) ? 'Cut off.' : 'No such live connection.');
  if (command === 'end-account') { await auth.endAccount(values.account); console.log('Ended.'); }
  if (command === 'client') {
    if (values.name === 'command line' || !values.redirect?.length) { console.error('A client needs --name and at least one --redirect'); process.exitCode = 2; }
    else {
      const made = await auth.registerStatic({ name: values.name, redirect_uris: values.redirect, method: values.method });
      console.log(JSON.stringify({ client_id: made.client_id, client_secret: made.client_secret, token_endpoint_auth_method: made.token_endpoint_auth_method, redirect_uris: made.redirect_uris }, null, 1));
      console.error(`Authorization URL ${values.url.replace(/\/$/, '')}/authorize, token URL ${values.url.replace(/\/$/, '')}/token. The secret is not kept anywhere but here: copy it now.`);
    }
  }
} finally { data.close(); }
