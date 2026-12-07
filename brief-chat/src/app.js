// The whole server as one handler: the MCP endpoint and the sign-in that assistants use to
// reach it. Every address it gives out is built from its own fixed base address, never from
// a request's Host header. Any fault inside is answered with a 500, and the server goes on.
import { createMcp } from './mcp.js';
import { SignIn } from './signin.js';
import { StoreError } from './store.js';
import { logoRoutes } from './logo.js';

// What the sign-in needs to know of an intake: who a code names, and a record that they signed
// in, and through which assistant, so that the decision-maker's board shows it.
function intakesOf(store, clock) {
  return {
    whoIs(grant) {
      try {
        const intake = store.read(grant.intake);
        const p = intake.people.find((x) => x.id === grant.person);
        if (!p || p.status === 'withdrawn') return null;
        return { label: intake.label, role: p.invited_as || p.role };
      } catch (e) { if (e instanceof StoreError) return null; throw e; }
    },
    signedIn(grant) {
      const at = clock().toISOString().slice(0, 10);
      store.update(grant.intake, (intake) => {
        const p = intake.people.find((x) => x.id === grant.person);
        if (!p) return;
        p.sign_ins = [...(p.sign_ins || []), { at, through: grant.client_name }].slice(-20);
        intake.log.push({ at, what: `${p.id} signed in through ${grant.client_name}` });
      }).catch(() => {});
    },
  };
}

export function createApp({ store, base, clock = () => new Date(), now, log, signInLimits, ...mcpOptions }) {
  const origin = new URL(base).origin;
  const signIn = new SignIn({ store, issuer: origin, intakes: intakesOf(store, clock), now: now || (() => clock().getTime()), limits: signInLimits });
  const mcp = createMcp({ store, signIn, clock, log, base: origin, ...mcpOptions });
  // The upload page a send_logo link opens: one file, from the person's own browser.
  const logo = logoRoutes({ store, clock });
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });

  async function route(request, { caller }) {
    const p = new URL(request.url).pathname;
    if (p === '/mcp') return mcp(request);
    const upload = /^\/logo\/(lg_[A-Za-z0-9_-]{20,64})$/.exec(p);
    if (upload && ['GET', 'POST'].includes(request.method)) return logo(request, upload[1]);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version', 'access-control-max-age': '600' } });
    if (request.method === 'GET') {
      if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') return json(signIn.protectedResourceMetadata());
      if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') return json(signIn.authorizationServerMetadata());
      if (p === '/authorize') return signIn.authorize(request, { caller });
    }
    if (request.method === 'POST') {
      if (p === '/authorize/code') return signIn.code(request);
      if (p === '/authorize/decision') return signIn.decide(request);
      if (p === '/token') return signIn.token(request);
      if (p === '/register') return signIn.registration(request);
      if (p === '/revoke') return signIn.revocation(request);
    }
    return json({ error: 'not_found' }, 404);
  }

  async function handle(request, { caller = 'unknown' } = {}) {
    try {
      return await route(request, { caller });
    } catch (e) {
      log?.({ level: 'error', error: e?.stack || String(e) });
      return json({ error: 'server_error', error_description: 'Something went wrong on the server, and nothing was changed.' }, 500);
    }
  }
  return { handle, signIn, base: origin };
}
