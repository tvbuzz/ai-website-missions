// Test helpers: a server on a temporary folder, a fake assistant that signs in and calls it over
// HTTP the way a real one would, and a runner for the scripted conversations.
//
// An assistant signs in with OAuth (signin.js): it registers, sends the person to the sign-in
// page, where they type their invitation or own code, and trades the code it gets back for a
// token. connect() does all of that through the server's own handler. call() and rpc() take
// either a token or a person's code: given a code (bc_...), they sign in with it once, as that
// person's assistant would, and use the token from then on. The server itself never takes a
// code as a token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { createIntake } from '../src/intake.js';

export function tempDir(prefix = 'brief-chat-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// A clock the test moves by hand. Days are calendar days at noon, UTC.
export function fakeClock(day = '2026-12-07') {
  let now = new Date(`${day}T12:00:00Z`);
  const clock = () => now;
  clock.set = (d) => { now = new Date(`${d}T12:00:00Z`); };
  clock.today = () => now.toISOString().slice(0, 10);
  return clock;
}

export const BASE = 'http://127.0.0.1:8790';

export function server({ dir = tempDir(), clock = fakeClock(), callsPerMinute = 1000, base = BASE, ...rest } = {}) {
  const store = openStore(dir);
  const app = createApp({ store, base, clock, now: () => Date.now(), callsPerMinute, ...rest });
  return { dir, store, clock, handle: app.handle, app };
}

const URL_ = `${BASE}/mcp`;
let nextId = 1;

// Signs in as an assistant would, with a person's code typed on the sign-in page. send is the
// server's handler, or fetch for a server on a real port. Returns the token, the person's own
// code if an invitation was swapped for one, and every page on the way, or { refused } with
// the page that refused.
export async function connect(send, code, { base = BASE, clientName = 'Test assistant', redirect = 'https://assistant.example/callback' } = {}) {
  const go = (pathOrUrl, init = {}) => send(new Request(new URL(pathOrUrl, base), { redirect: 'manual', ...init }));
  const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const reg = await (await go('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect] }) })).json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st', resource: `${base}/mcp`, scope: 'brief' });
  const first = await (await go(`/authorize?${q}`)).text();
  const request = /name="request" value="([^"]+)"/.exec(first)?.[1];
  const second = await go('/authorize/code', form({ request, code }));
  const page = await second.text();
  const ticket = /name="ticket" value="([^"]+)"/.exec(page)?.[1];
  if (!ticket) return { refused: page, status: second.status };
  const own = /<p class="own">([^<]+)<\/p>/.exec(page)?.[1];
  const back = await go('/authorize/decision', form({ request, ticket, decision: 'allow' }));
  const loc = new URL(back.headers.get('location'));
  const tok = await (await go('/token', form({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }))).json();
  return { token: tok.access_token, refresh: tok.refresh_token, client_id: reg.client_id, own, pages: { first, page }, iss: loc.searchParams.get('iss'), state: loc.searchParams.get('state') };
}

// A person's code becomes their assistant's token, once per server.
const connected = new WeakMap();
export async function tokenFor(handle, code) {
  if (typeof code !== 'string' || !code.startsWith('bc_')) return code;
  const mine = connected.get(handle) || connected.set(handle, new Map()).get(handle);
  if (!mine.has(code)) {
    const c = await connect(handle, code);
    mine.set(code, c.token || code);
    if (c.own) mine.set(c.own, c.token);
  }
  return mine.get(code);
}

// One JSON-RPC request, as a modern client sends it (or a legacy one, with legacy: true).
export async function rpc(handle, code, method, params = {}, { legacy = false, headers = {} } = {}) {
  const id = nextId++;
  const token = await tokenFor(handle, code);
  const h = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  let body;
  if (legacy) {
    h['mcp-protocol-version'] = '2025-06-18';
    body = { jsonrpc: '2.0', id, method, params };
  } else {
    h['mcp-protocol-version'] = '2026-07-28';
    h['mcp-method'] = method;
    if (method === 'tools/call') h['mcp-name'] = params.name;
    body = { jsonrpc: '2.0', id, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } };
  }
  const res = await handle(new Request(URL_, { method: 'POST', headers: { ...h, ...headers }, body: JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

// One tool call. Returns { ok, data } for a result, { ok: false, message } for a fault.
export async function call(handle, code, tool, args = {}, opts) {
  const r = await rpc(handle, code, 'tools/call', { name: tool, arguments: args }, opts);
  if (r.status !== 200 || r.body.error) throw new Error(`${tool}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  const res = r.body.result;
  if (res.isError) return { ok: false, message: res.content[0].text };
  return { ok: true, data: res.structuredContent };
}

// Runs a script of conversations against a fresh intake. Each conversation is one person's;
// a ['break'] turn stands for closing the chat and opening a new one later (nothing is carried
// over but the person's code). 'settle' turns name a card by its question, as a person would,
// and the runner finds the card on the board, as the assistant would.
// With existing: { intake, codes }, the conversations go on in an intake already under way.
export async function runScript({ INTAKE, CONVERSATIONS, ONE_DAY_PER_CONVERSATION = false }, { srv = server(), testData = true, existing } = {}) {
  const made = existing || createIntake(srv.store, { label: INTAKE.label, deciderRole: INTAKE.decider, today: srv.clock.today(), testData });
  const codes = existing ? existing.codes : { [CONVERSATIONS[0].who]: made.code };
  const transcript = [];
  for (const conv of CONVERSATIONS) {
    const code = codes[conv.who];
    if (!code) throw new Error(`no code yet for ${conv.who}`);
    transcript.push({ who: conv.who, new_conversation: true });
    for (const [tool, args = {}, meta = {}] of conv.turns) {
      if (tool === 'break') { transcript.push({ who: conv.who, new_conversation: true, after_break: true }); continue; }
      let name = tool;
      let input = args;
      if (tool === 'settle') {
        const st = await call(srv.handle, code, 'intake_status');
        const c = (st.data.board || []).find((x) => x.question === args.question);
        if (!c) throw new Error(`${conv.who}: no card asks "${args.question}". Board: ${JSON.stringify((st.data.board || []).map((x) => x.question))}`);
        let value = args.value;
        if (args.take === 'recommended') value = c.recommended.value;
        if (args.label) value = c.sides.find((s) => s.reason === args.label)?.value;
        name = 'settle_disagreement';
        input = { card: c.card, value, ...(args.reason ? { reason: args.reason } : {}) };
      }
      const r = await call(srv.handle, code, name, input);
      transcript.push({ who: conv.who, tool: name, args: input, result: r.ok ? r.data : { error: r.message } });
      if (!r.ok && !meta.expectError) throw new Error(`${conv.who} ${name} ${JSON.stringify(input).slice(0, 200)}: ${r.message}`);
      if (meta.as) codes[meta.as] = r.data.invitation;
      checkExpect(conv.who, name, r, meta.expect);
    }
    if (ONE_DAY_PER_CONVERSATION) srv.clock.set(nextDay(srv.clock.today()));
  }
  return { srv, intake: made.intake, codes, transcript };
}

function checkExpect(who, name, r, expect) {
  if (!expect) return;
  const d = r.data || {};
  const fail = (what) => { throw new Error(`${who} ${name}: expected ${what}, got ${JSON.stringify(d).slice(0, 600)}`); };
  if (expect === 'follow_up' && !d.follow_up) fail('a follow-up');
  if (expect === 'question' && !d.question) fail('the next question');
  if (typeof expect === 'object') {
    if (expect.state && d.state !== expect.state) fail(`state ${expect.state}`);
    if (expect.question && d.question?.number !== expect.question) fail(`question ${expect.question}`);
    if (expect.ready && !String(d.state || '').startsWith('ready')) fail('ready');
  }
}

export function nextDay(day) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
