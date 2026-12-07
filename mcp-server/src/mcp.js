// The MCP endpoint: JSON-RPC over HTTP, one request in, one answer out.
//
// It speaks the current specification (2026-07-28), which keeps no session: a
// client asks server/discover what the server can do, and every request names
// its protocol version in a header and in its own _meta. It also answers the
// older handshake (initialize, protocol versions 2025-03-26 to 2025-11-25),
// because not every assistant has moved on. Neither way keeps any state between
// requests here.
//
// Every request needs a token. The token's grant names the account, the site
// and the rights; nothing in the request body can name a site.
import { TOOLS, toolList, callTool, hasTool, scopesFor, INSTRUCTIONS } from './tools.js';

export const MODERN = ['2026-07-28'];
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const SUPPORTED = [...MODERN, ...LEGACY];
const M = {
  version: 'io.modelcontextprotocol/protocolVersion',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  client: 'io.modelcontextprotocol/clientInfo',
  server: 'io.modelcontextprotocol/serverInfo',
};
const E = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603, header: -32020, capability: -32021, version: -32022 };
const MAX_BODY = 1024 * 1024;
const TTL_MS = 5 * 60 * 1000;

const clean = (s, max = 80) => (typeof s === 'string' ? s.replace(/[^\x20-\x7E]/g, '').trim().slice(0, max) : '');

function headerName(value) {
  // A tool name with characters outside ASCII travels as =?base64?...?=
  const m = /^=\?base64\?(.*)\?=$/.exec(value || '');
  if (!m) return value;
  try { return Buffer.from(m[1], 'base64').toString('utf8'); } catch { return value; }
}

export function createMcp({ sites, auth, env, serverInfo, allowedOrigins = [], limits = {} }) {
  const perMinute = limits.callsPerMinute ?? 120;
  const windows = new Map();
  function overLimit(key) {
    const now = Date.now();
    const list = (windows.get(key) || []).filter((t) => t > now - 60000);
    list.push(now);
    windows.set(key, list);
    if (windows.size > 10000) for (const [k, v] of windows) if (!v.some((t) => t > now - 60000)) windows.delete(k);
    return list.length > perMinute;
  }

  const send = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { ...(body == null ? {} : { 'content-type': 'application/json' }), 'cache-control': 'no-store', ...headers } });
  const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

  // `grant`: the grant the server's door found for the request's token, so
  // that it is not looked up twice; without it the token is checked here.
  return async function handle(request, { grant: found } = {}) {
    const url = new URL(request.url);
    // A browser page on another site must not be able to drive this endpoint.
    // Assistants call from their servers and send no Origin, or their own.
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && !allowedOrigins.includes(origin)) return send(403, rpcError(null, E.request, 'This origin may not call the server'));
    if (request.method !== 'POST') return send(405, rpcError(null, E.request, 'Send a POST with one JSON-RPC message'), { allow: 'POST' });

    const authz = request.headers.get('authorization') || '';
    const token = /^Bearer\s+(\S+)$/i.exec(authz)?.[1];
    if (!token) return send(401, rpcError(null, E.request, 'Sign in to use this server'), { 'www-authenticate': auth.challenge() });
    const grant = found !== undefined ? found : await auth.verifyAccess(token);
    if (!grant) return send(401, rpcError(null, E.request, 'The token is not valid, or has expired'), { 'www-authenticate': auth.challenge({ error: 'invalid_token' }) });
    if (overLimit(grant.id)) return send(429, rpcError(null, E.request, 'Too many requests; slow down'), { 'retry-after': '20' });

    // The grant's site, and only if the account still owns it.
    // A site that is gone is not the same as a site that cannot be opened just
    // now (no file handle left, say): only the first is said as gone.
    let store;
    try { store = await sites.open(grant.site); } catch (e) {
      if (e?.code !== 'no_site') { env.log?.({ level: 'error', site: grant.site, error: `the site could not be opened: ${e?.message || e}` }); return send(503, rpcError(null, E.internal, 'The server could not open this website just now. Nothing was changed. Try again in a moment.'), { 'retry-after': '5' }); }
      store = null;
    }
    if (!store || store.site.account !== grant.account) return send(403, rpcError(null, E.request, 'This sign-in no longer has a website'));

    let text;
    try {
      const buf = Buffer.from(await request.arrayBuffer());
      if (buf.length > MAX_BODY) return send(413, rpcError(null, E.request, 'The request is larger than 1 MB'));
      text = buf.toString('utf8');
    } catch { return send(400, rpcError(null, E.parse, 'The request body could not be read')); }
    let msg;
    try { msg = JSON.parse(text); } catch { return send(400, rpcError(null, E.parse, 'The request body is not JSON')); }
    if (Array.isArray(msg)) return send(400, rpcError(null, E.request, 'Send one message at a time; batches are not supported'));
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return send(400, rpcError(msg?.id, E.request, 'Not a JSON-RPC 2.0 request'));
    const { id, method } = msg;
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
    const isNotification = id === undefined;
    if (!isNotification && typeof id !== 'string' && typeof id !== 'number') return send(400, rpcError(null, E.request, 'The id must be a string or a number'));

    const headerVersion = request.headers.get('mcp-protocol-version');
    const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
    const modern = MODERN.includes(headerVersion) || (!headerVersion && meta[M.version] !== undefined && method !== 'initialize');

    const who = (info) => ({
      account: grant.account,
      assistant: { name: grant.client_name, client_id: grant.client_id, ...(info ? { says: info } : {}) },
      grant: grant.id,
    });
    const ctxFor = (info, hold = null) => ({ store, grant, by: who(info), env, hold });

    async function runTool(info) {
      const name = params.name;
      const args = params.arguments ?? {};
      const needed = scopesFor(name, args);
      const missing = needed.filter((s) => !grant.scopes.includes(s));
      if (missing.length) {
        const description = `This sign-in was not given the right to do that (${missing.join(', ')})`;
        return { denied: send(403, rpcError(id, E.request, `${description}. The client can allow it by connecting again.`), { 'www-authenticate': auth.challenge({ error: 'insufficient_scope', scope: [...new Set([...grant.scopes, ...needed])].join(' '), description }) }) };
      }
      const started = Date.now();
      // A pause on the site's changes (holds.js), read at each call: the tools that change
      // the site refuse with its reason, and the reading tools answer as before.
      const hold = env.holds ? await env.holds.of(store.site.id) : null;
      const result = await callTool(name, args, ctxFor(info, hold));
      env.log?.({ level: 'info', tool: name, site: store.site.id, grant: grant.id, ms: Date.now() - started, error: result.isError === true });
      return { result };
    }

    // ---- the current protocol -------------------------------------------------
    if (modern) {
      const bad = (status, code, message, data) => send(status, rpcError(id, code, message, data));
      if (!headerVersion) return bad(400, E.header, 'The MCP-Protocol-Version header is missing');
      if (meta[M.version] === undefined) return bad(400, E.params, `params._meta["${M.version}"] is missing`);
      if (meta[M.version] !== headerVersion) return bad(400, E.header, 'The MCP-Protocol-Version header and the request\'s _meta name different versions');
      const headerMethod = request.headers.get('mcp-method');
      if (headerMethod !== method) return bad(400, E.header, headerMethod ? 'The Mcp-Method header does not match the request' : 'The Mcp-Method header is missing');
      if (isNotification) return send(202, null);
      if (meta[M.capabilities] === undefined || typeof meta[M.capabilities] !== 'object') return bad(400, E.params, `params._meta["${M.capabilities}"] is missing`);
      const info = meta[M.client] && typeof meta[M.client] === 'object' ? clean(`${meta[M.client].name ?? ''} ${meta[M.client].version ?? ''}`) : '';
      const ok = (result) => send(200, { jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...(result._meta || {}), [M.server]: serverInfo } } });

      if (method === 'server/discover') return ok({ supportedVersions: SUPPORTED, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: TTL_MS, cacheScope: 'public' });
      if (method === 'tools/list') {
        if (params.cursor !== undefined) return bad(400, E.params, 'Unknown cursor: the list has one page');
        return ok({ tools: toolList(), ttlMs: TTL_MS, cacheScope: 'public' });
      }
      if (method === 'tools/call') {
        if (typeof params.name !== 'string') return bad(400, E.params, 'tools/call needs params.name');
        const headerTool = headerName(request.headers.get('mcp-name'));
        if (headerTool !== params.name) return bad(400, E.header, headerTool ? 'The Mcp-Name header does not match the tool called' : 'The Mcp-Name header is missing');
        if (!hasTool(params.name)) return bad(400, E.params, `Unknown tool: ${clean(params.name)}`);
        const r = await runTool(info);
        return r.denied || ok(r.result);
      }
      if (method === 'initialize') return bad(404, E.method, 'This protocol version has no initialize; call server/discover', { supported: SUPPORTED });
      return bad(404, E.method, `Unknown method: ${clean(method)}`);
    }

    // ---- an unknown protocol version ---------------------------------------------
    if (headerVersion && !LEGACY.includes(headerVersion)) return send(400, rpcError(id, E.version, `Protocol version ${clean(headerVersion, 20)} is not supported`, { supported: SUPPORTED, requested: clean(headerVersion, 20) }));

    // ---- the older handshake --------------------------------------------------------
    if (isNotification) return send(202, null);
    const ok = (result) => send(200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      // Answer with the version asked for if this server speaks it, else its newest older one.
      const version = LEGACY.includes(asked) ? asked : LEGACY[0];
      return ok({ protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo, instructions: INSTRUCTIONS });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: toolList() });
    if (method === 'tools/call') {
      if (typeof params.name !== 'string' || !hasTool(params.name)) return send(200, rpcError(id, E.params, `Unknown tool: ${clean(String(params.name))}`));
      const r = await runTool(clean(request.headers.get('user-agent') || ''));
      return r.denied || ok(r.result);
    }
    if (method === 'server/discover') return send(400, rpcError(id, E.header, 'The MCP-Protocol-Version header is missing', { supported: SUPPORTED }));
    return send(200, rpcError(id, E.method, `Unknown method: ${clean(method)}`, { supported: SUPPORTED }));
  };
}

export const toolNames = () => TOOLS.map((t) => t.name);
