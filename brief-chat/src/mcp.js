// The MCP endpoint: JSON-RPC over HTTP, one request in, one answer out, as site control's
// server speaks it (mcp-server/src/mcp.js on its own branch). It answers the current
// specification (server/discover, no session) and the older handshake (initialize), and keeps
// no state between requests: all state is the intake's, on disk.
//
// Every request needs an access token from this server's own sign-in (signin.js), as a bearer
// token. A 401 names where to sign in, so an assistant can start the sign-in by itself. The
// token names the intake and the person; nothing in a request's body can name another. An
// invitation code is never a token: it is typed once, on the sign-in page.
import { toolList, callTool, hasTool, INSTRUCTIONS } from './tools.js';

export const MODERN = ['2026-07-28'];
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const SUPPORTED = [...MODERN, ...LEGACY];
const M = { version: 'io.modelcontextprotocol/protocolVersion', capabilities: 'io.modelcontextprotocol/clientCapabilities', server: 'io.modelcontextprotocol/serverInfo' };
const E = { parse: -32700, request: -32600, method: -32601, params: -32602, header: -32020, version: -32022 };
export const MAX_BODY = 256 * 1024;
const TTL_MS = 5 * 60 * 1000;
const clean = (s, max = 80) => (typeof s === 'string' ? s.replace(/[^\x20-\x7E]/g, '').trim().slice(0, max) : '');

export function createMcp({ store, signIn, base = null, reader = null, serverInfo = { name: 'brief-chat', version: '0.1.0' }, allowedOrigins = [], callsPerMinute = 60, clock = () => new Date(), log }) {
  const windows = new Map();
  const overLimit = (key) => {
    const now = Date.now();
    const list = (windows.get(key) || []).filter((t) => t > now - 60000);
    list.push(now);
    windows.set(key, list);
    if (windows.size > 10000) for (const [k, v] of windows) if (!v.some((t) => t > now - 60000)) windows.delete(k);
    return list.length > callsPerMinute;
  };
  const send = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { ...(body == null ? {} : { 'content-type': 'application/json' }), 'cache-control': 'no-store', ...headers } });
  const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

  return async function handle(request) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && !allowedOrigins.includes(origin)) return send(403, rpcError(null, E.request, 'This origin may not call the server'));
    if (request.method !== 'POST') return send(405, rpcError(null, E.request, 'Send a POST with one JSON-RPC message'), { allow: 'POST' });

    const token = /^Bearer\s+(\S{1,200})$/i.exec(request.headers.get('authorization') || '')?.[1];
    if (!token) return send(401, rpcError(null, E.request, 'Sign in to use this server'), { 'www-authenticate': signIn.challenge() });
    const grant = signIn.verify(token);
    if (!grant) return send(401, rpcError(null, E.request, 'The sign-in is not valid, or has expired'), { 'www-authenticate': signIn.challenge({ error: 'invalid_token' }) });
    if (overLimit(`${grant.intake}/${grant.person}`)) return send(429, rpcError(null, E.request, 'Too many requests; slow down'), { 'retry-after': '20' });

    // The body is read in pieces and stopped at the limit: a long body is not held whole.
    let text;
    try {
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > MAX_BODY) return send(413, rpcError(null, E.request, `The request is larger than ${MAX_BODY / 1024} KB`));
      const chunks = [];
      let size = 0;
      if (request.body) {
        for await (const chunk of request.body) {
          size += chunk.byteLength;
          if (size > MAX_BODY) return send(413, rpcError(null, E.request, `The request is larger than ${MAX_BODY / 1024} KB`));
          chunks.push(chunk);
        }
      }
      text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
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
    const today = clock().toISOString().slice(0, 10);
    const run = async () => {
      const started = Date.now();
      const r = await callTool(params.name, params.arguments ?? {}, { store, grant, today, log, signIn, reader, base });
      log?.({ level: 'info', tool: params.name, intake: grant.intake, person: grant.person, ms: Date.now() - started, error: r.isError === true });
      return r;
    };

    if (modern) {
      const bad = (status, code, message, data) => send(status, rpcError(id, code, message, data));
      if (!headerVersion) return bad(400, E.header, 'The MCP-Protocol-Version header is missing');
      if (meta[M.version] !== headerVersion) return bad(400, E.header, 'The MCP-Protocol-Version header and the request\'s _meta name different versions');
      const headerMethod = request.headers.get('mcp-method');
      if (headerMethod !== method) return bad(400, E.header, headerMethod ? 'The Mcp-Method header does not match the request' : 'The Mcp-Method header is missing');
      if (isNotification) return send(202, null);
      if (meta[M.capabilities] === undefined || typeof meta[M.capabilities] !== 'object') return bad(400, E.params, `params._meta["${M.capabilities}"] is missing`);
      const ok = (result) => send(200, { jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...(result._meta || {}), [M.server]: serverInfo } } });
      if (method === 'server/discover') return ok({ supportedVersions: SUPPORTED, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: TTL_MS, cacheScope: 'public' });
      if (method === 'tools/list') return params.cursor !== undefined ? bad(400, E.params, 'Unknown cursor: the list has one page') : ok({ tools: toolList(), ttlMs: TTL_MS, cacheScope: 'public' });
      if (method === 'tools/call') {
        if (typeof params.name !== 'string') return bad(400, E.params, 'tools/call needs params.name');
        if (request.headers.get('mcp-name') !== params.name) return bad(400, E.header, request.headers.get('mcp-name') ? 'The Mcp-Name header does not match the tool called' : 'The Mcp-Name header is missing');
        if (!hasTool(params.name)) return bad(400, E.params, `Unknown tool: ${clean(params.name)}`);
        return ok(await run());
      }
      if (method === 'initialize') return bad(404, E.method, 'This protocol version has no initialize; call server/discover', { supported: SUPPORTED });
      return bad(404, E.method, `Unknown method: ${clean(method)}`);
    }

    if (headerVersion && !LEGACY.includes(headerVersion)) return send(400, rpcError(id, E.version, `Protocol version ${clean(headerVersion, 20)} is not supported`, { supported: SUPPORTED }));
    if (isNotification) return send(202, null);
    const ok = (result) => send(200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return ok({ protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0], capabilities: { tools: { listChanged: false } }, serverInfo, instructions: INSTRUCTIONS });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: toolList() });
    if (method === 'tools/call') {
      if (typeof params.name !== 'string' || !hasTool(params.name)) return send(200, rpcError(id, E.params, `Unknown tool: ${clean(String(params.name))}`));
      return ok(await run());
    }
    return send(200, rpcError(id, E.method, `Unknown method: ${clean(method)}`, { supported: SUPPORTED }));
  };
}
