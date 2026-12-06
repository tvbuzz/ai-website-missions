// A stand-in for the core's lead-form function, for tests and dry runs only:
// the one of a site that keeps its enquiries in the lead store.
//
// The real one belongs to the shared core (foundation/forms/lead-handler.js).
// This one keeps the two things of it that the publisher has to get right: it
// reaches the lead store over a link named LEAD_STORE, and it shows the store
// this site's token, LEAD_STORE_TOKEN. Neither is in this file or in the
// site's settings. The link is named in each version that the publisher
// uploads, but not in a draft's; the token is a secret of the Worker at
// Cloudflare, which no upload ever holds.
//
// With the link or the token missing it keeps nothing, and says so to the
// visitor, as the real one does.

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/forms/submit' && request.method === 'POST') {
      let lead;
      try {
        lead = await request.json();
      } catch {
        return json({ ok: false, error: 'bad_request' }, 400);
      }
      if (typeof lead?.name !== 'string' || !lead.name.trim() || typeof lead.email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email)) {
        return json({ ok: false, error: 'invalid' }, 422);
      }
      if (!env.LEAD_STORE || !env.LEAD_STORE_TOKEN) {
        return json({ ok: false, error: 'not_configured', message: 'We could not take your details just now. Please write to us directly.' }, 503);
      }
      // The address names no real host: a service link reaches the store
      // whatever host is written here.
      const kept = await env.LEAD_STORE.fetch('https://lead-store/v1/leads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.LEAD_STORE_TOKEN}` },
        body: JSON.stringify({ name: lead.name.trim(), email: lead.email, page: url.pathname }),
      });
      if (!kept.ok) return json({ ok: false, error: 'not_delivered', message: 'We could not take your details just now. Please try again, or write to us directly.' }, 502);
      return json({ ok: true });
    }

    if (url.pathname.startsWith('/api/forms/')) return json({ ok: false, error: 'not_found' }, 404);

    // Not a form address: hand the request to the static files.
    return env.ASSETS.fetch(request);
  },
};
