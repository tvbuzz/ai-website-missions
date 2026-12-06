#!/usr/bin/env node
// The inbox's one command for a person: the secret to give Yomli for a site.
//
//   INBOX_MASTER_SECRET=... node inbox/bin/inbox.js secret <site> <key id>
//
// It prints the site's secret under that key id, worked out from the master
// secret (sign.js); nothing is stored or sent. The site must also list the key
// id as one it takes (queue.js: setSiteKeys), which site control does when a
// client connects Yomli. Giving the secret to Yomli is the owner's step.
import { siteSecret, KEY_ID } from '../src/sign.js';
import { SITE } from '../src/queue.js';

const [command, site, keyId] = process.argv.slice(2);
const usage = 'Usage: INBOX_MASTER_SECRET=... node inbox/bin/inbox.js secret <site> <key id>';
if (command !== 'secret' || !SITE.test(site || '') || !KEY_ID.test(keyId || '')) {
  console.error(usage);
  process.exit(1);
}
try {
  console.log(await siteSecret(process.env.INBOX_MASTER_SECRET, site, keyId));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
