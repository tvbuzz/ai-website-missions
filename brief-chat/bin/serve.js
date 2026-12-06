#!/usr/bin/env node
// Serves the brief interview over MCP on this machine: node bin/serve.js [--port 8790] [--data <folder>]
// It listens on 127.0.0.1 only. Hosting it on a public address is a deploy, and is not done here.
import http from 'node:http';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createMcp } from '../src/mcp.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const port = Number(arg('--port', 8790));
const store = openStore(path.resolve(arg('--data', '.brief-chat-data')));
const handle = createMcp({ store, log: (e) => { if (e.level === 'error') console.error(JSON.stringify(e)); } });

const server = http.createServer(async (req, res) => {
  const url = `http://${req.headers.host || '127.0.0.1'}${req.url}`;
  if (new URL(url).pathname !== '/mcp') { res.writeHead(404).end(); return; }
  const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? req : undefined, duplex: 'half' });
  const response = await handle(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, '127.0.0.1', () => console.log(`brief-chat: http://127.0.0.1:${server.address().port}/mcp`));
