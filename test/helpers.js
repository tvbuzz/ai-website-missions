// Shared by the tests: builds each site once into a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildSite } from '../core/index.js';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sample = path.join(root, 'sites', 'sample');
export const minimal = path.join(root, 'test', 'fixtures', 'minimal-site');

export const tmp = (name = 'site') => fs.mkdtempSync(path.join(os.tmpdir(), `ai-website-${name}-`));

const cache = new Map();
export function built(siteDir, options = {}) {
  const key = JSON.stringify([siteDir, options.direction, options.draft]);
  if (!cache.has(key)) cache.set(key, buildSite({ siteDir, outDir: tmp('build'), quiet: true, ...options }));
  return cache.get(key);
}

// A copy of a site folder that a test may change.
export function copyOf(siteDir, change) {
  const dir = tmp('copy');
  fs.cpSync(siteDir, dir, { recursive: true });
  const edit = (file, fn) => {
    const p = path.join(dir, file);
    const isJson = file.endsWith('.json');
    const before = isJson ? JSON.parse(fs.readFileSync(p, 'utf8')) : fs.readFileSync(p, 'utf8');
    const after = fn(before) ?? before;
    fs.writeFileSync(p, isJson ? JSON.stringify(after, null, 2) : after);
  };
  change?.(edit, dir);
  return dir;
}

export const read = (b, file) => fs.readFileSync(path.join(b.pub, file), 'utf8');
export const htmlFiles = (b) => b.manifest.pages.map((p) => p.file);

// Every file under a folder, as { relative path: sha-256 }.
export function tree(dir) {
  const out = {};
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const p = path.join(f.parentPath, f.name);
    out[path.relative(dir, p)] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}
