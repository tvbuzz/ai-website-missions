// The round of sample first screens as a Cloudflare Worker. Never deployed: see the read-me.
//
// It answers the store's own addresses (/api/samples/ for a person's link, /v1/samples/ for the
// account holder and our tooling) and hands every other request to the static files of one
// round: the folder `npm run samples` writes, served as the Worker's assets.
//
// Bindings and secrets it reads from `env`:
//   DB                  the D1 database (migrations/, applied in order)
//   ASSETS              the round's folder of static files (index.html, _samples/, samples/, assets/)
//   ADMIN_TOKEN_SHA256  secret: the SHA-256 of the admin token, as 64 hex characters. Only
//                       where it is set can a round be opened; a store without it has no admin.
import { createSampleStore } from './app.js';

const store = createSampleStore();

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/samples/') || path.startsWith('/v1/samples/')) return store.fetch(request, env);
    return env.ASSETS.fetch(request);
  },
};
