// The thin wrapper for Cloudflare Workers with static assets: the Worker runs
// only for the form's path; every other request is a static file.
import { handleLead } from './lead-handler.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === (env.LEAD_PATH || '/api/lead')) return handleLead(request, env);
    return env.ASSETS.fetch(request);
  },
};
