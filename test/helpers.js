// Shared by the tests: builds each site once into a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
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

// A copy of the generator itself (core and commands) that a test may break, to see that a
// broken core cannot build a site. It uses the libraries already installed, through a link.
export function generatorCopy(change) {
  const dir = tmp('generator');
  for (const part of ['core', 'bin', 'check']) fs.cpSync(path.join(root, part), path.join(dir, part), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const edit = (file, fn) => {
    const p = path.join(dir, file);
    const before = fs.readFileSync(p, 'utf8');
    const after = fn(before);
    assert.notEqual(after, before, `the test changed ${file}`);
    fs.writeFileSync(p, after);
  };
  change?.(edit, dir);
  return dir;
}

// The tests that open a browser need Playwright and its Chromium. Where they are
// missing, those tests fail, by name: a run that left them out would call a check
// tested that no test had tried. To leave them out on purpose, say so:
// SKIP_BROWSER_TESTS=1. The run then lists each one as skipped, with that reason.
export function browserTests() {
  let chromium = null;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* told below */ }
  const leftOut = process.env.SKIP_BROWSER_TESTS === '1';
  return {
    chromium,
    skip: leftOut ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false,
    need: () => assert.ok(chromium, 'Playwright is not installed, so the check itself is untested. Install it (see the readme), or set SKIP_BROWSER_TESTS=1 to leave these tests out on purpose.'),
  };
}
