// The lead store as a Cloudflare Worker. Never deployed: see the read-me.
//
// Bindings and secrets it reads from `env`:
//   DB                  the D1 database (migrations/0001_init.sql)
//   ADMIN_TOKEN_SHA256  secret: the SHA-256 of the admin token, as 64 hex characters.
//                       Left unset on Cloudflare, where the store has no admin at all
//                       (the read-me, "The boundary").
//   MAIL_FROM           the address notices are sent from
//   RUN_LETTERS         optional: how many letters of visitors' text one timed run builds
//                       notices from, in place of the store's own number (deliveries.js)
//   MAIL_STANDIN        trials only: the stand-in mailer, as a service binding
import { createLeadStore } from './app.js';
import { mailerFromEnv } from './mail.js';

export default createLeadStore({ mailer: mailerFromEnv, crm: [] });
