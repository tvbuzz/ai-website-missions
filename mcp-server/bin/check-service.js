#!/usr/bin/env node
// The check service: runs the generator's full check, browser and all, for
// the server, one check at a time (src/checker.js).
//
//   CHECK_SECRET=<32+ characters> node bin/check-service.js --dir <folder> [--port 8788]
//
// --dir is its own scratch folder: emptied at start, and each check's folder
// is removed when its answer has gone. The check and every process it starts
// are one process group, ended when the check is over or out of time.
// It keeps nothing between checks. Exit code 2 for a wrong command line.
import http from 'node:http';
import { parseArgs } from 'node:util';
import { checkService } from '../src/checker.js';

const { values } = parseArgs({ options: { dir: { type: 'string' }, port: { type: 'string', default: '8788' }, host: { type: 'string', default: '0.0.0.0' } } });
const secret = process.env.CHECK_SECRET || '';
if (!values.dir || secret.length < 32) { console.error('Usage: CHECK_SECRET=<32+ characters> node bin/check-service.js --dir <folder> [--port 8788]'); process.exit(2); }
const handle = checkService({ dir: values.dir, secret, log: (entry) => console.error(JSON.stringify({ at: new Date().toISOString(), ...entry })) });
const server = http.createServer(async (req, res) => {
  try {
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const request = new Request(`http://local${req.url}`, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'), body: hasBody ? req : undefined, duplex: 'half' });
    const response = await handle(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(JSON.stringify({ at: new Date().toISOString(), level: 'error', error: String(e?.stack || e).slice(0, 2000) }));
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('The check service failed on this request.\n');
  }
});
server.requestTimeout = 300000;
server.listen(Number(values.port), values.host, () => console.log(`Check service: http://${values.host}:${server.address().port}/check`));
