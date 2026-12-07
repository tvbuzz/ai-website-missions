// A stand-in for the core's lead-form function, for tests and dry runs only.
//
// The real one belongs to the shared core. This one keeps the same outline, so
// that the publisher can be tried end to end: it is the Worker's script, it
// runs only for the paths named in the site's settings ("/api/forms/*"), and
// every other request is answered from the static files without it.
//
// It stores nothing and sends nothing anywhere.

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function knownVisitor(request) {
  const cookie = request.headers.get('cookie') ?? '';
  return /(?:^|;\s*)lead=1(?:;|$)/.test(cookie);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/forms/status' && request.method === 'GET') {
      return json({ known: knownVisitor(request) });
    }

    if (url.pathname === '/api/forms/submit' && request.method === 'POST') {
      let lead;
      try {
        lead = await request.json();
      } catch {
        return json({ ok: false, error: 'Send JSON' }, 400);
      }
      // The hidden trap field: a person leaves it empty, a bot fills it in.
      if (lead.website) return json({ ok: true });
      if (typeof lead.name !== 'string' || !lead.name.trim()) {
        return json({ ok: false, error: 'A name is needed' }, 422);
      }
      if (typeof lead.email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email)) {
        return json({ ok: false, error: 'A work email is needed' }, 422);
      }
      return json({ ok: true, standIn: true }, 200, {
        'set-cookie': 'lead=1; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax',
      });
    }

    if (url.pathname === '/api/forms/forget' && request.method === 'POST') {
      return json({ ok: true }, 200, {
        'set-cookie': 'lead=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax',
      });
    }

    if (url.pathname.startsWith('/api/forms/')) {
      return json({ ok: false, error: 'No such form address' }, 404);
    }

    // Not a form address: hand the request to the static files.
    return env.ASSETS.fetch(request);
  },
};
