// Test helpers: a server on a temporary folder, a fake assistant that calls it over HTTP the way
// a real one would, and a runner for the scripted conversations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createMcp } from '../src/mcp.js';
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

export function server({ dir = tempDir(), clock = fakeClock(), callsPerMinute = 1000, ...rest } = {}) {
  const store = openStore(dir);
  const handle = createMcp({ store, clock, callsPerMinute, ...rest });
  return { dir, store, clock, handle };
}

const URL_ = 'http://127.0.0.1:8790/mcp';
let nextId = 1;

// One JSON-RPC request, as a modern client sends it (or a legacy one, with legacy: true).
export async function rpc(handle, code, method, params = {}, { legacy = false, headers = {} } = {}) {
  const id = nextId++;
  const h = { 'content-type': 'application/json', ...(code ? { authorization: `Bearer ${code}` } : {}) };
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
      if (meta.as) codes[meta.as] = r.data.code;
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
