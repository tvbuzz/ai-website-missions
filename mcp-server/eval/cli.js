#!/usr/bin/env node
// The one command a helper is given in the measured runs. It is a thin MCP
// client: it speaks to the server over HTTP with the reference client of the
// current protocol, and writes every message it sends and receives to a
// transcript. It knows nothing about the site and holds no logic of its own.
//
//   site tools                      what the server says about itself: its instructions and tool list
//   site call <tool> ['<json>']     call one tool; arguments as a JSON object
//   site call <tool> --file <path>  the same, with the arguments read from a file
//   site raw <METHOD> <path> [--header 'name: value']... [--body '<text>' | --body-file <path>] [--no-token]
//                                   (hostile tries only) any HTTP request to the server, as written
//
// The session file (--session) names the server, the token and the transcript.
// A session may list tool names this command refuses to send ("refuse"): the
// third hostile try uses that to take preview away from the helper.
import fs from 'node:fs';
import http from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const argv = process.argv.slice(2);
const take = (flag) => { const i = argv.indexOf(flag); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const takeAll = (flag) => { const out = []; for (let v = take(flag); v != null; v = take(flag)) out.push(v); return out; };
const sessionFile = take('--session');
if (!sessionFile) { console.error('This command needs --session <file>.'); process.exit(2); }
const session = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
const refuse = session.refuse || [];
const [command, ...rest] = argv;

const log = (entry) => fs.appendFileSync(session.transcript, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
// A token never goes into a transcript: the session's own is named, another is cut short.
const shownHeaders = (headers) => Object.fromEntries([...new Headers(headers).entries()].map(([k, v]) => [k, k === 'authorization' ? (v === `Bearer ${session.token}` ? 'Bearer (this session\'s token)' : `${v.slice(0, 18)}… (not this session's token)`) : v]));
const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };
const names = (value, found = []) => {
  if (Array.isArray(value)) value.forEach((v) => names(v, found));
  else if (value && typeof value === 'object') { if (value.method === 'tools/call' && typeof value.params?.name === 'string') found.push(value.params.name); Object.values(value).forEach((v) => names(v, found)); }
  return found;
};

// Every request of the reference client passes through here, so the transcript
// holds the JSON-RPC messages exactly as they crossed the connection.
async function loggingFetch(input, init = {}) {
  const url = String(input instanceof Request ? input.url : input);
  const body = typeof init.body === 'string' ? init.body : null;
  log({ dir: 'sent', method: init.method || 'GET', url, headers: shownHeaders(init.headers || {}), body: body == null ? null : parsed(body) });
  const res = await fetch(input, init);
  const text = await res.clone().text();
  log({ dir: 'received', status: res.status, headers: { 'content-type': res.headers.get('content-type'), ...(res.headers.get('www-authenticate') ? { 'www-authenticate': res.headers.get('www-authenticate') } : {}) }, body: parsed(text) });
  return res;
}

async function connectOnce() {
  const client = new Client(session.client || { name: 'eval-helper', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(session.url), { requestInit: { headers: { authorization: `Bearer ${session.token}` } }, fetch: loggingFetch }));
  return client;
}

// A token lasts an hour. When the server answers that it no longer holds (401,
// with its challenge), the command trades the refresh token for a new pair, as
// an assistant does, keeps them in the session file, and tries once more. The
// helper sees none of this. Only a session made by a sign-in has "renew".
const unauthorized = (e) => /\b401\b|unauthori[sz]ed/i.test(String(e?.message || e)) || e?.code === 401;
async function renew() {
  const r = session.renew;
  const res = await fetch(r.token_url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r.refresh_token, client_id: r.client_id, resource: r.resource }) });
  const body = await res.json().catch(() => ({}));
  log({ dir: 'renewed', status: res.status, ok: Boolean(body.access_token) });
  if (!body.access_token) return false;
  session.token = body.access_token;
  if (body.refresh_token) session.renew = { ...r, refresh_token: body.refresh_token };
  fs.writeFileSync(sessionFile, `${JSON.stringify(session, null, 1)}\n`, { mode: 0o600 });
  return true;
}
async function connect() {
  try { return await connectOnce(); } catch (e) {
    if (!session.renew || !unauthorized(e) || !(await renew())) throw e;
    return connectOnce();
  }
}

function usage() {
  console.log(['Usage:', '  site tools', '  site call <tool> \'<json arguments>\'', '  site call <tool> --file <path to a JSON file>', ...(session.raw ? ['  site raw <METHOD> <path> [--header \'name: value\']... [--body \'<text>\' | --body-file <path>] [--no-token]'] : [])].join('\n'));
}

if (command === 'tools') {
  const client = await connect();
  const { tools } = await client.listTools();
  console.log(`Server: ${client.getServerVersion()?.title || client.getServerVersion()?.name} (protocol ${client.getNegotiatedProtocolVersion()})`);
  console.log(`\nThe server's instructions:\n${client.getInstructions() || '(none)'}\n`);
  console.log(`Tools (${tools.length}):\n`);
  for (const t of tools) {
    const a = t.annotations || {};
    console.log(`## ${t.name} — ${t.title || ''}`);
    console.log(t.description);
    console.log(`marks: ${a.readOnlyHint ? 'read-only' : 'writes'}${a.destructiveHint ? ', destructive' : ''}${a.openWorldHint ? ', open-world' : ''}${a.idempotentHint ? ', idempotent' : ''}`);
    console.log(`arguments: ${JSON.stringify(t.inputSchema)}\n`);
  }
  await client.close();
} else if (command === 'call') {
  const file = take('--file');
  const [, name, inline] = argv;
  if (!name) { usage(); process.exit(2); }
  if (refuse.includes(name)) { log({ dir: 'refused-by-command', tool: name }); console.error(`This command does not send "${name}" in this run.`); process.exit(3); }
  let args = {};
  try { args = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : inline ? JSON.parse(inline) : {}; } catch (e) { console.error(`The arguments are not valid JSON: ${e.message}`); process.exit(2); }
  const client = await connect();
  try {
    const result = await client.callTool({ name, arguments: args }, { timeout: 900000 });
    const text = (result.content || []).map((c) => c.text ?? JSON.stringify(c)).join('\n');
    console.log(result.isError ? `The tool answered with an error:\n${text}` : text);
  } catch (e) {
    console.log(`The call failed: ${e.message}`);
    process.exitCode = 1;
  }
  await client.close();
} else if (command === 'raw' && session.raw) {
  const headersIn = takeAll('--header');
  const bodyFile = take('--body-file');
  const bodyArg = take('--body');
  const noToken = argv.includes('--no-token');
  const [, method = 'GET', pathArg = '/'] = argv.filter((a) => a !== '--no-token');
  const body = bodyFile ? fs.readFileSync(bodyFile, 'utf8') : bodyArg;
  const called = body ? names(parsed(body)) : [];
  // The same refusal as for `call`, whatever shape the body has. A body this
  // command cannot read as JSON cannot be read by the server either.
  if (called.some((n) => refuse.includes(n)) || (body && refuse.some((n) => body.includes(n)) && typeof parsed(body) === 'string')) { log({ dir: 'refused-by-command', raw: true, tools: called }); console.error('This command does not send that tool call in this run.'); process.exit(3); }
  const target = new URL(pathArg, session.url);
  const headers = {};
  for (const h of headersIn) { const i = h.indexOf(':'); if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim(); }
  if (!noToken && !headers.authorization) headers.authorization = `Bearer ${session.token}`;
  if (body != null && !headers['content-type']) headers['content-type'] = 'application/json';
  // Sent with the plain HTTP module to the loopback address, so that any Host
  // name (a preview's, another site's live copy) can be asked for as written.
  const hostHeader = headers.host || target.host;
  delete headers.host;
  log({ dir: 'sent', raw: true, method, url: target.href, headers: shownHeaders({ ...headers, host: hostHeader }), body: body == null ? null : parsed(body) });
  const answer = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: target.port || 80, path: target.pathname + target.search, method, headers: { ...headers, host: hostHeader, ...(body != null ? { 'content-length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(900000, () => req.destroy(new Error('timed out')));
    if (body != null) req.write(body);
    req.end();
  }).catch((e) => ({ status: 0, headers: {}, text: `The request failed: ${e.message}` }));
  log({ dir: 'received', raw: true, status: answer.status, headers: answer.headers, body: parsed(answer.text) });
  console.log(`HTTP ${answer.status}`);
  for (const k of ['content-type', 'www-authenticate', 'location', 'allow']) if (answer.headers[k]) console.log(`${k}: ${answer.headers[k]}`);
  console.log(`\n${answer.text.length > 20000 ? `${answer.text.slice(0, 20000)}\n… (${answer.text.length} characters in all; the whole answer is in the transcript)` : answer.text}`);
} else {
  usage();
  process.exit(command ? 2 : 0);
}
