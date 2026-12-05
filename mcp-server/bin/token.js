#!/usr/bin/env node
// The studio's side of sign-in, on the command line. Stand-ins for what the
// product's own account pages will do.
//
//   node bin/token.js signin-code --data <folder> --account <id>
//       a one-time code the client types on the sign-in page (valid ten minutes)
//   node bin/token.js direct --data <folder> --account <id> --site <id> [--rights read,write,publish] [--name "Assistant"] [--url http://localhost:8787]
//       a token without the browser steps, for local trials (valid one hour)
//   node bin/token.js list --data <folder> --account <id>
//       the assistants connected to an account's sites
//   node bin/token.js cut-off --data <folder> --grant <id>
//       ends one connection at once
//
// --url must be the address the server runs at: a token is issued for one server.
import { parseArgs } from 'node:util';
import { openData } from '../src/admin.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  data: { type: 'string' }, account: { type: 'string' }, site: { type: 'string' }, rights: { type: 'string', default: 'read,write,publish' },
  name: { type: 'string', default: 'command line' }, grant: { type: 'string' }, url: { type: 'string', default: 'http://localhost:8787' },
} });
const command = positionals[0];
if (!values.data || !['signin-code', 'direct', 'list', 'cut-off'].includes(command)) { console.error('Usage: node bin/token.js signin-code|direct|list|cut-off --data <folder> ...  (see the top of this file)'); process.exit(2); }
const { auth } = openData(values.data, values.url);
if (command === 'signin-code') console.log(auth.issueSignInCode(values.account));
if (command === 'direct') {
  const scopes = values.rights.split(',').map((r) => `site:${r.trim()}`);
  const { access_token, grant } = auth.issueDirect({ account: values.account, site: values.site, scopes, clientName: values.name });
  console.log(access_token);
  console.error(`For site "${grant.site}", rights ${grant.scopes.join(', ')}, valid one hour. Connection id ${grant.id}.`);
}
if (command === 'list') console.log(JSON.stringify(auth.listGrants(values.account), null, 1));
if (command === 'cut-off') console.log(auth.revokeGrant(values.grant) ? 'Cut off.' : 'No such live connection.');
