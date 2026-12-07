#!/usr/bin/env node
// Serves the brief interview over MCP on this machine, with its own sign-in:
//   node bin/serve.js [--port 8790] [--data <folder>] [--base <the address assistants reach it at>]
// It listens on 127.0.0.1 only. Hosting it on a public address is a deploy, and is not done here;
// there, --base is the public https address, and every address the server gives out is built
// from it, never from a request's Host header.
import http from 'node:http';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { modelReader } from '../src/reader.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const port = Number(arg('--port', 8790));
const store = openStore(path.resolve(arg('--data', '.brief-chat-data')));
const log = (e) => { if (e.level === 'error') console.error(JSON.stringify(e)); };
let app = null;

const plain = (res, status, text) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(text); };

const server = http.createServer(async (req, res) => {
  try {
    if (!app) { plain(res, 503, 'Starting.'); return; }
    // The address is the fixed base and the request's path; the Host header plays no part.
    const target = String(req.url || '');
    if (!target.startsWith('/') || target.startsWith('//')) { plain(res, 400, 'The request names no usable address.'); return; }
    let url;
    try { url = new URL(target, app.base); } catch { plain(res, 400, 'The request names no usable address.'); return; }
    const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req, duplex: 'half' });
    const response = await app.handle(request, { caller: req.socket.remoteAddress || 'unknown' });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    log({ level: 'error', error: e?.stack || String(e) });
    try { plain(res, e instanceof TypeError ? 400 : 500, 'The request could not be handled.'); } catch { res.destroy(); }
  }
});
server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { socket.destroy(); } });
server.listen(port, '127.0.0.1', () => {
  const base = arg('--base', `http://127.0.0.1:${server.address().port}`);
  // A pasted brief is read here only with a reader set up (BRIEF_READER_KEY and BRIEF_READER_MODEL);
  // without one, the person's own assistant reads it, under the same checks.
  const reader = modelReader();
  app = createApp({ store, base, log, reader });
  console.log(`brief-chat: ${app.base}/mcp${reader ? ' (reads pasted briefs itself)' : ''}`);
});
