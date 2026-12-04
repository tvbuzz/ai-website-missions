#!/usr/bin/env node
// Serve a built site on this machine.  node bin/serve.js dist/sample [--port 8080]
import { parseArgs } from 'node:util';
import { startServer } from '../check/server.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '8080' } } });
const s = await startServer({ dir: positionals[0] || 'dist/sample', port: Number(values.port) });
console.log(`Serving ${positionals[0] || 'dist/sample'} at ${s.url}  (Ctrl-C to stop). Leads sent through the form are kept in memory only.`);
