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
//
// A client signs in with the address of their account and a code mailed to
// it. On one machine the server writes each mail into <data>/mail, where the
// studio reads the code and passes it on.
//
// --url must be the address the server runs at: a token is issued for one server.
import { parseArgs } from 'node:util';
import { openData } from '../src/admin.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  data: { type: 'string' }, account: { type: 'string' }, site: { type: 'string' }, rights: { type: 'string', default: 'read,write,publish' },
  name: { type: 'string', default: 'command line' }, grant: { type: 'string' }, url: { type: 'string', default: 'http://localhost:8787' }, email: { type: 'string' },
} });
const command = positionals[0];
if (!values.data || !['account', 'direct', 'list', 'cut-off', 'end-account'].includes(command)) { console.error('Usage: node bin/token.js account|direct|list|cut-off|end-account --data <folder> ...  (see the top of this file)'); process.exit(2); }
const data = await openData(values.data, values.url);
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
} finally { data.close(); }
