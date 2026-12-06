// The server's settings where it is hosted, from its environment: the shape
// that the read-me's "The hosted form" describes. bin/serve.js --hosted uses
// it; the tests pass their own stand-ins for the parts that would reach
// outside this machine.
//
//   PUBLIC_URL         the https address assistants know the server by
//   FRONT_SECRET       what the front sends with every request (32+ characters)
//   INTERNAL_URL       the front's address as the container reaches it
//   INTERNAL_SECRET    what the server signs its calls to the front with
//   CLOUDFLARE_ACCOUNT_ID, WORKERS_SUBDOMAIN
//                      the account the sites' Workers go on, and its
//                      workers.dev subdomain; the go-live module reads the key,
//                      CLOUDFLARE_API_TOKEN, from the environment at each call
//   MAIL_URL, MAIL_KEY, MAIL_FROM
//                      the mail service that sends sign-in codes (mail.js)
//   LEAD_STORE_WORKER  optional: the lead store's Worker on the same account.
//                      With it, each site's form is linked to the store and its
//                      token is set at its first publish (golive.js); without
//                      it, a published form tells each visitor to write directly
//   SERVER_NAME        optional: this server's name, the same at each of its
//                      starts and another for every other server; the
//                      supervisor sets it (bin/supervise.js). Without it, a
//                      new one at each start (golive.js says what it is for)
//   CORE_ROLLOUT       optional: "on" rebuilds the live sites on a new shared
//                      core with no person (rollout.js); "hold" is the switch
//                      that keeps every site on its last good core; "off", or
//                      nothing, leaves live sites to their own next publish
//   CORE_ROLLOUT_MINUTES
//                      optional: how often a pass runs with "on" or "hold"
//                      (default 60)
//
// Nothing is guessed: a missing or malformed value stops the start, and the
// message names it without its value.
import { remoteDatabase, migrate } from './db.js';
import { remoteBucket } from './bucket.js';
import { remoteCheck } from './checker.js';
import { httpMailer } from './mail.js';
import { GoLivePublisher } from './golive.js';
import { storeLeads } from './leads.js';

const NEEDED = ['PUBLIC_URL', 'FRONT_SECRET', 'INTERNAL_URL', 'INTERNAL_SECRET', 'CLOUDFLARE_ACCOUNT_ID', 'WORKERS_SUBDOMAIN', 'MAIL_URL', 'MAIL_KEY', 'MAIL_FROM'];

export async function hostedOptions(env = process.env, { fetch = globalThis.fetch, mailer, apiBase, publisherFetch, sleep } = {}) {
  const missing = NEEDED.filter((k) => !env[k] && !(k.startsWith('MAIL_') && mailer));
  if (missing.length) throw new Error(`The hosted server needs these settings, which are not set: ${missing.join(', ')}`);
  for (const k of ['FRONT_SECRET', 'INTERNAL_SECRET']) if (env[k].length < 32) throw new Error(`${k} must be at least 32 characters`);
  if (!/^https:\/\//.test(env.PUBLIC_URL) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_URL)) throw new Error('PUBLIC_URL must be an https address');
  if (!/^[0-9a-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be 32 hexadecimal characters');
  if (env.LEAD_STORE_WORKER !== undefined && env.LEAD_STORE_WORKER !== '' && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(env.LEAD_STORE_WORKER)) throw new Error('LEAD_STORE_WORKER must be the name of the lead store\'s Worker: lower-case letters, digits and "-"');
  if (env.SERVER_NAME != null && !/^[a-z0-9-]{1,40}$/.test(env.SERVER_NAME)) throw new Error('SERVER_NAME must be lower-case letters, digits and "-", at most 40');
  if (env.CORE_ROLLOUT != null && env.CORE_ROLLOUT !== '' && !['on', 'hold', 'off'].includes(env.CORE_ROLLOUT)) throw new Error('CORE_ROLLOUT must be "on", "hold" or "off"');
  const every = env.CORE_ROLLOUT_MINUTES == null || env.CORE_ROLLOUT_MINUTES === '' ? 60 : Number(env.CORE_ROLLOUT_MINUTES);
  if (!Number.isInteger(every) || every < 5 || every > 1440) throw new Error('CORE_ROLLOUT_MINUTES must be a whole number of minutes from 5 to 1440');
  const internal = env.INTERNAL_URL.replace(/\/$/, '');
  const db = remoteDatabase({ url: internal, secret: env.INTERNAL_SECRET, fetch });
  await migrate(db);
  return {
    host: '0.0.0.0',
    publicUrl: env.PUBLIC_URL.replace(/\/$/, ''),
    front: { secret: env.FRONT_SECRET },
    // The Yomli inbox's runner: the front wakes it with the internal secret.
    inbox: { secret: env.INTERNAL_SECRET },
    db,
    bucket: remoteBucket({ url: internal, secret: env.INTERNAL_SECRET, fetch }),
    check: remoteCheck({ url: `${internal}/_internal`, secret: env.INTERNAL_SECRET, fetch }),
    mailer: mailer || httpMailer({ url: env.MAIL_URL, key: env.MAIL_KEY, from: env.MAIL_FROM, fetch }),
    ...(['on', 'hold'].includes(env.CORE_ROLLOUT) ? { rollout: { everyMs: every * 60000, setting: env.CORE_ROLLOUT } } : {}),
    // The client's enquiries, counted by what brought them (leads.js), where the lead store is on the account.
    ...(env.LEAD_STORE_WORKER ? { leads: storeLeads({ accountId: env.CLOUDFLARE_ACCOUNT_ID, storeWorker: env.LEAD_STORE_WORKER, env, ...(apiBase ? { apiBase } : {}), ...(publisherFetch ? { fetch: publisherFetch } : {}), ...(sleep ? { sleep } : {}) }) } : {}),
    publisher: (ctx) => new GoLivePublisher({ ...ctx, ...(env.SERVER_NAME ? { name: env.SERVER_NAME } : {}), accountId: env.CLOUDFLARE_ACCOUNT_ID, subdomain: env.WORKERS_SUBDOMAIN, env, ...(env.LEAD_STORE_WORKER ? { leadStore: env.LEAD_STORE_WORKER } : {}), ...(apiBase ? { apiBase } : {}), ...(publisherFetch ? { fetch: publisherFetch } : {}), ...(sleep ? { sleep } : {}) }),
  };
}
