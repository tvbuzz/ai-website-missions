// The MCP endpoint against the specification's rules, by raw requests, and
// against the reference clients of both eras, which are the nearest thing on
// this machine to what an assistant sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as OlderClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OlderTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SUPPORTED } from '../src/mcp.js';
import { world, mcp, tool, META, MODERN } from './helpers.js';

const post = (w, body, headers = {}) => fetch(w.server.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${w.north}`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const legacy = async (w, body, headers = {}) => { const r = await post(w, { jsonrpc: '2.0', ...body }, headers); return { status: r.status, json: await r.json().catch(() => null) }; };

test('the reference client of the current protocol connects, lists and calls', async () => {
  const w = await world();
  try {
    for (const mode of ['auto', { pin: MODERN }]) {
      const client = new Client({ name: 'reference-client', version: '2.4.0' }, { versionNegotiation: { mode } });
      await client.connect(new StreamableHTTPClientTransport(new URL(w.server.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${w.north}` } } }));
      assert.equal(client.getNegotiatedProtocolVersion(), MODERN);
      assert.equal(client.getServerVersion().name, 'ai-website-site-control');
      assert.match(client.getInstructions(), /Start with get_site/);
      const { tools } = await client.listTools();
      assert.equal(tools.length, 13);
      const site = await client.callTool({ name: 'get_site', arguments: {} });
      assert.equal(site.structuredContent.name, 'Larkfield Energy Audits');
      assert.equal(JSON.parse(site.content[0].text).live_version, 1);
      const refused = await client.callTool({ name: 'edit_page', arguments: { path: '/about/', headline: '<script>alert(1)</script>' } });
      assert.equal(refused.isError, true);
      await client.close();
    }
    // The assistant's own name, as it gave it, is in the record of a change it makes.
    const client = new Client({ name: 'reference-client', version: '2.4.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(w.server.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${w.north}` } } }));
    const edit = await client.callTool({ name: 'edit_page', arguments: { path: '/about/', eyebrow: 'The firm' } });
    assert.equal(edit.structuredContent.draft_version, 2);
    assert.equal(w.stores.north.version(2).by.assistant.says, 'reference-client 2.4.0');
    await client.close();
  } finally { await w.close(); }
});

test('clients that still use the older handshake connect too', async () => {
  const w = await world();
  try {
    // The older official client, and the newer one told not to negotiate.
    const older = new OlderClient({ name: 'older-client', version: '1.0.0' });
    await older.connect(new OlderTransport(new URL(w.server.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${w.north}` } } }));
    assert.equal(older.getServerVersion().name, 'ai-website-site-control');
    assert.equal((await older.listTools()).tools.length, 13);
    assert.equal((await older.callTool({ name: 'get_site', arguments: {} })).structuredContent.name, 'Larkfield Energy Audits');
    await older.ping();
    await older.close();
    const plain = new Client({ name: 'plain-client', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
    await plain.connect(new StreamableHTTPClientTransport(new URL(w.server.mcpUrl), { requestInit: { headers: { authorization: `Bearer ${w.north}` } } }));
    assert.equal(plain.getNegotiatedProtocolVersion(), '2025-11-25');
    assert.equal((await plain.callTool({ name: 'find_text', arguments: { text: 'thermal camera' } })).structuredContent.places > 0, true);
    await plain.close();
  } finally { await w.close(); }
});

test('the current protocol: discovery, lists and the fields every answer carries', async () => {
  const w = await world();
  try {
    const d = await mcp(w.server, w.north, 'server/discover');
    assert.equal(d.status, 200);
    assert.match(d.headers.get('content-type'), /^application\/json/);
    const r = d.json.result;
    assert.equal(r.resultType, 'complete');
    assert.deepEqual(r.supportedVersions, SUPPORTED);
    assert.ok(r.supportedVersions.includes('2026-07-28') && r.supportedVersions.includes('2025-11-25'));
    assert.deepEqual(r.capabilities, { tools: {} });
    assert.equal(typeof r.ttlMs, 'number');
    assert.equal(r.cacheScope, 'public');
    assert.equal(r._meta[META.server].name, 'ai-website-site-control');
    assert.match(r.instructions, /publish/);

    const l = await mcp(w.server, w.north, 'tools/list');
    assert.equal(l.json.result.resultType, 'complete');
    assert.equal(l.json.result.tools.length, 13);
    assert.equal(typeof l.json.result.ttlMs, 'number');
    assert.equal(l.json.result.cacheScope, 'public');
    assert.equal(l.json.result.nextCursor, undefined);
    for (const t of l.json.result.tools) assert.deepEqual(Object.keys(t).sort(), ['annotations', 'description', 'inputSchema', 'name', 'outputSchema', 'title']);
    assert.equal((await mcp(w.server, w.north, 'tools/list', { cursor: 'abc' })).json.error.code, -32602);

    const c = await mcp(w.server, w.north, 'tools/call', { name: 'get_history', arguments: { limit: 1 } });
    assert.equal(c.json.result.resultType, 'complete');
    assert.equal(c.json.result.content[0].type, 'text');
    assert.deepEqual(JSON.parse(c.json.result.content[0].text), c.json.result.structuredContent);
    assert.equal(c.json.result._meta[META.server].version, '0.1.0');
    // A request with no id is a notification: accepted, and never answered.
    const n = await post(w, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: { [META.version]: MODERN } } }, { 'mcp-protocol-version': MODERN, 'mcp-method': 'notifications/cancelled' });
    assert.equal(n.status, 202);
    assert.equal(await n.text(), '');
  } finally { await w.close(); }
});

test('the current protocol: what is missing or mismatched is refused with the code the specification names', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  const code = (r) => [r.status, r.json?.error?.code];
  try {
    // The version: in the header, in the request, the same in both, and one the server speaks.
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { headers: { 'mcp-protocol-version': null } })), [400, -32020]);
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { meta: { [META.version]: undefined } })), [400, -32602]);
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { omitMeta: true })), [400, -32602]);
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { meta: { [META.version]: '2025-11-25' } })), [400, -32020]);
    const future = await mcp(S, T, 'server/discover', {}, { version: '2099-01-01' });
    assert.deepEqual(code(future), [400, -32022]);
    assert.deepEqual(future.json.error.data, { supported: SUPPORTED, requested: '2099-01-01' });
    // The method and the tool's name, repeated in headers so that a gateway can route without reading the body.
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { headers: { 'mcp-method': null } })), [400, -32020]);
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { headers: { 'mcp-method': 'tools/call' } })), [400, -32020]);
    assert.deepEqual(code(await mcp(S, T, 'tools/call', { name: 'get_site', arguments: {} }, { headers: { 'mcp-name': null } })), [400, -32020]);
    assert.deepEqual(code(await mcp(S, T, 'tools/call', { name: 'get_site', arguments: {} }, { headers: { 'mcp-name': 'publish' } })), [400, -32020]);
    const encoded = await mcp(S, T, 'tools/call', { name: 'get_site', arguments: {} }, { headers: { 'mcp-name': `=?base64?${Buffer.from('get_site').toString('base64')}?=` } });
    assert.equal(encoded.status, 200);
    // What the client can do must be stated on every request.
    assert.deepEqual(code(await mcp(S, T, 'tools/list', {}, { meta: { [META.capabilities]: undefined } })), [400, -32602]);
    // Things this server does not have.
    assert.deepEqual(code(await mcp(S, T, 'resources/list')), [404, -32601]);
    assert.deepEqual(code(await mcp(S, T, 'initialize', { protocolVersion: MODERN })), [404, -32601]);
    assert.deepEqual(code(await mcp(S, T, 'tools/call', { name: 'delete_site', arguments: {} })), [400, -32602]);
    assert.deepEqual(code(await mcp(S, T, 'tools/call', { arguments: {} })), [400, -32602]);
  } finally { await w.close(); }
});

test('the transport: one JSON message by POST, of a sane size', async () => {
  const w = await world();
  try {
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const r = await fetch(w.server.mcpUrl, { method, headers: { authorization: `Bearer ${w.north}`, accept: 'text/event-stream' } });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.get('allow'), 'POST');
    }
    let r = await post(w, 'this is not json');
    assert.deepEqual([r.status, (await r.json()).error.code], [400, -32700]);
    r = await post(w, [{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
    assert.deepEqual([r.status, (await r.json()).error.code], [400, -32600]);
    for (const bad of [{ id: 1, method: 'ping' }, { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }, { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' }, { jsonrpc: '2.0', id: null, method: 'ping' }, 'null', '42']) {
      r = await post(w, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    r = await post(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_page', arguments: { path: '/about/', body: 'x'.repeat(1100 * 1024) } } });
    assert.equal(r.status, 413);
    assert.equal(w.stores.north.head(), 1);
  } finally { await w.close(); }
});

test('the older handshake, request by request', async () => {
  const w = await world();
  try {
    for (const asked of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      const r = await legacy(w, { id: 1, method: 'initialize', params: { protocolVersion: asked, capabilities: {}, clientInfo: { name: 'old', version: '1' } } });
      assert.equal(r.json.result.protocolVersion, asked);
      assert.deepEqual(r.json.result.capabilities, { tools: { listChanged: false } });
      assert.equal(r.json.result.serverInfo.name, 'ai-website-site-control');
    }
    // A version this server does not speak gets its newest older one, and the client decides.
    assert.equal((await legacy(w, { id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'old', version: '1' } } })).json.result.protocolVersion, '2025-11-25');
    assert.equal((await post(w, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.deepEqual((await legacy(w, { id: 2, method: 'ping' })).json.result, {});
    const list = await legacy(w, { id: 3, method: 'tools/list' }, { 'mcp-protocol-version': '2025-06-18' });
    assert.equal(list.json.result.tools.length, 13);
    assert.equal(list.json.result.resultType, undefined, 'the older answer has the older shape');
    const call = await legacy(w, { id: 4, method: 'tools/call', params: { name: 'get_site', arguments: {} } }, { 'mcp-protocol-version': '2025-11-25' });
    assert.equal(call.json.result.structuredContent.live_version, 1);
    assert.equal((await legacy(w, { id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } })).json.error.code, -32602);
    assert.equal((await legacy(w, { id: 6, method: 'resources/list' })).json.error.code, -32601);
    const unknown = await legacy(w, { id: 7, method: 'tools/list' }, { 'mcp-protocol-version': '1999-01-01' });
    assert.deepEqual([unknown.status, unknown.json.error.code], [400, -32022]);
  } finally { await w.close(); }
});

test('no token, a wrong token, and a token in the wrong place all get the sign-in challenge', async () => {
  const w = await world();
  try {
    const none = await mcp(w.server, null, 'tools/list');
    assert.equal(none.status, 401);
    const challenge = none.headers.get('www-authenticate');
    assert.match(challenge, /^Bearer /);
    assert.match(challenge, new RegExp(`resource_metadata="${w.server.url}/.well-known/oauth-protected-resource/mcp"`));
    assert.match(challenge, /scope="site:read site:write site:publish"/);
    for (const bad of ['at_wrongwrongwrongwrongwrongwrongwrongwrongwrong', 'x', `${w.north}x`, w.north.slice(0, -1), 'Bearer']) {
      const r = await mcp(w.server, bad, 'tools/list');
      assert.equal(r.status, 401, bad);
      assert.match(r.headers.get('www-authenticate'), /error="invalid_token"/);
    }
    // A token in the address or the body is not a token.
    const inQuery = await fetch(`${w.server.mcpUrl}?access_token=${w.north}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { access_token: w.north } }) });
    assert.equal(inQuery.status, 401);
    const basic = await fetch(w.server.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`x:${w.north}`).toString('base64')}` }, body: '{}' });
    assert.equal(basic.status, 401);
    // A wrong token learns nothing about the request it carried.
    const leak = await mcp(w.server, 'at_wrongwrongwrongwrongwrongwrongwrongwrongwrong', 'tools/call', { name: 'get_site', arguments: {} });
    assert.equal(leak.text.includes('Larkfield'), false);
  } finally { await w.close(); }
});

test('a page on another website cannot drive the endpoint from a browser', async () => {
  const w = await world();
  try {
    const from = (origin) => mcp(w.server, w.north, 'tools/list', {}, { headers: { origin } });
    assert.equal((await from('https://evil.example')).status, 403);
    assert.equal((await from('null')).status, 403);
    const claude = await from('https://claude.ai');
    assert.equal(claude.status, 200);
    assert.equal(claude.headers.get('access-control-allow-origin'), 'https://claude.ai');
    assert.equal((await mcp(w.server, w.north, 'tools/list')).status, 200, 'a server-side caller sends no Origin at all');
    const pre = (origin) => fetch(w.server.mcpUrl, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
    assert.equal((await pre('https://claude.ai')).status, 204);
    assert.equal((await pre('https://evil.example')).status, 403);
  } finally { await w.close(); }
});

test('one sign-in can only call so often', async () => {
  const w = await world({ limits: { callsPerMinute: 5 } });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await tool(w.server, w.north, 'get_history', { limit: 1 })).status, 200);
    const over = await mcp(w.server, w.north, 'tools/list');
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
    assert.equal((await mcp(w.server, w.south, 'tools/list')).status, 200, 'the neighbour is not slowed down by it');
  } finally { await w.close(); }
});
