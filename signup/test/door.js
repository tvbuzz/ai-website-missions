// A door in front of the stand-in for Stripe's API, for the tests of what happens when
// Stripe is slow, fails, or never answers. It passes every call on, and a rule can make it
//   hold        keep the ANSWER of a call back: Stripe has done the work, we have not heard
//   delayBeforeMs   wait before the call is passed on
//   fail        answer with this status, and pass nothing on
//   drop        'before': close the connection and pass nothing on (Stripe never saw it);
//               'after': pass the call on, then close the connection (Stripe did the work,
//               and no answer ever came)
// A rule is used once unless it says `always`.
//
// First written by the review of this module, and taken over with its trials.
import http from 'node:http';

export function holdingDoor() {
  const door = { target: null, rules: [], held: [], seen: [] };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const rule = door.rules.find((r) => !r.used && r.method === req.method && r.path.test(req.url));
    if (rule) rule.used = !rule.always;
    door.seen.push({ method: req.method, url: req.url, rule: rule?.name || null, at: Date.now(), key: req.headers['idempotency-key'] ?? null });
    if (rule?.delayBeforeMs) await new Promise((r) => setTimeout(r, rule.delayBeforeMs));
    if (rule?.drop === 'before') { req.socket.destroy(); return; }
    if (rule?.fail) { res.writeHead(rule.fail, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: rule.type || 'api_error', code: rule.code, message: 'the door' } })); return; }
    const headers = { ...req.headers }; delete headers.host; delete headers['content-length']; delete headers.connection;
    const answer = await fetch(`${door.target}${req.url}`, { method: req.method, headers, body: req.method === 'POST' ? body : undefined });
    const text = await answer.text();
    if (rule?.drop === 'after') { req.socket.destroy(); return; }
    const send = () => { try { res.writeHead(answer.status, { 'content-type': 'application/json' }); res.end(text); } catch { /* the caller gave up */ } };
    if (rule?.hold) await new Promise((release) => door.held.push({ name: rule.name, release, text }));
    send();
  });
  door.start = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  door.stop = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  door.rule = (rule) => { door.rules.push(rule); return rule; };
  door.waitHeld = async (name, ms = 10000) => {
    const until = Date.now() + ms;
    for (;;) {
      const h = door.held.find((x) => x.name === name && !x.released);
      if (h) return h;
      if (Date.now() > until) throw new Error(`nothing held as ${name}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  door.release = (h) => { h.released = true; h.release(); };
  door.reset = () => { for (const h of door.held) if (!h.released) door.release(h); door.rules.length = 0; door.held.length = 0; door.seen.length = 0; };
  return door;
}

// The world of the other tests, with the door between the Worker and the stand-in.
export async function startWorldBehindDoor(startWorld, options = {}) {
  const door = holdingDoor();
  const doorOrigin = await door.start();
  const world = await startWorld({ ...options, env: { ...(options.env || {}), STRIPE_API_BASE: doorOrigin } });
  door.target = world.stripeOrigin;
  const stopWorld = world.stop;
  world.stop = async () => { door.reset(); await stopWorld(); await door.stop(); };
  return { world, door };
}
