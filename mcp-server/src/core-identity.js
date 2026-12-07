#!/usr/bin/env node
// The shared core's name, version and digest, as a build records them, read
// in a process of its own: the core roll-out (rollout.js) runs it, so that
// the generator never loads in the server's process.
//
//   node src/core-identity.js <the core's folder>
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.argv[2];
if (!dir) { console.error('usage: core-identity.js <the core\'s folder>'); process.exit(1); }
const m = await import(pathToFileURL(path.join(path.resolve(dir), 'build.js')).href);
process.stdout.write(JSON.stringify({ name: m.core.name, version: m.core.version, digest: m.coreDigest }));
