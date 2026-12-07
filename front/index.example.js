// A sketch of the front as a deploy would wire it. NOT RUN, NOT TESTED: it
// rests on memory of Cloudflare's Containers, whose pages were out of reach
// when it was written, and the package it imports is not installed in this
// repository. front.js, which it wraps, is what the tests run.
//
// The server's container listens on 8787, the check service's on 8788. Each
// gets its secrets as environment variables from the Worker's own secrets.
import { Container, getContainer } from '@cloudflare/containers';
import { handleFront, scheduledFront } from './front.js';

export class SiteControlServer extends Container {
  defaultPort = 8787;
  sleepAfter = '30m';
  // envVars: PUBLIC_URL, FRONT_SECRET, INTERNAL_URL, INTERNAL_SECRET,
  // CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, WORKERS_SUBDOMAIN,
  // MAIL_URL, MAIL_KEY, MAIL_FROM: set from env in the constructor.
}

export class SiteCheckService extends Container {
  defaultPort = 8788;
  sleepAfter = '10m';
  // envVars: CHECK_SECRET.
}

export default {
  fetch(request, env, ctx) {
    return handleFront(request, env, {
      toServer: (r) => getContainer(env.SERVER).fetch(r),
      toChecker: (r) => getContainer(env.CHECKER).fetch(r),
      ctx,
    });
  },
  // The Yomli inbox's timer (a "triggers.crons" entry in wrangler.jsonc).
  scheduled(event, env, ctx) {
    scheduledFront(event, env, ctx, { toServer: (r) => getContainer(env.SERVER).fetch(r) });
  },
};
