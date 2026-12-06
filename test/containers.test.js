// Each container recipe copies every folder that its entry point needs.
//
// The fourth join's server code began to import the article inbox
// (inbox/src/...), and neither recipe copied that folder, so neither container
// would have started: ERR_MODULE_NOT_FOUND at the first import. This test reads
// each recipe's COPY lines and its CMD, follows the code from the entry point
// through every import (static and dynamic), every file started by
// `new URL('...', import.meta.url)` and every script the server runs from the
// repository's top folder (`path.join(REPO, ...)`), and holds every file it
// reaches to a folder the recipe copies. A package the code imports by name
// must be a dependency that one of the recipe's `npm ci` steps installs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { root } from './helpers.js';

const builtin = new Set(builtinModules);

// The folders and files a recipe copies into /app, and the scripts its CMD runs.
export function readRecipe(file) {
  const text = fs.readFileSync(file, 'utf8');
  const copied = new Set();
  for (const m of text.matchAll(/^COPY\s+(.+)$/gm)) {
    const parts = m[1].trim().split(/\s+/);
    const dest = parts.pop();
    for (const p of parts) {
      // `COPY a ./a` keeps the name; `COPY a b ./` puts both at the top.
      copied.add(dest === './' || dest === '.' ? p : dest.replace(/^\.\//, '').replace(/\/$/, ''));
      if (dest !== './' && dest !== '.') assert.equal(p, dest.replace(/^\.\//, '').replace(/\/$/, ''), `${path.basename(file)}: ${p} is copied under its own name`);
    }
  }
  const cmd = text.match(/^CMD\s+(\[.*\])$/m);
  assert.ok(cmd, `${path.basename(file)} has a CMD`);
  const entries = JSON.parse(cmd[1]).filter((a) => a.endsWith('.js'));
  const installs = [...text.matchAll(/npm ci/g)].length ? text.match(/^RUN .*$/m)[0] : '';
  // `npm ci` at the top installs the top folder's packages (and its workspaces');
  // `cd X && npm ci` installs X's own.
  const installed = [''];
  for (const m of installs.matchAll(/cd\s+(\S+)\s+&&\s+npm ci/g)) installed.push(m[1]);
  return { copied, entries, installed };
}

const stripComments = (code) => code
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

// Every file and package a file asks for, as [kind, target].
function asks(file) {
  const code = stripComments(fs.readFileSync(file, 'utf8'));
  const dir = path.dirname(file);
  const out = [];
  const spec = (s) => {
    if (s.startsWith('.') || s.startsWith('/')) out.push(['file', path.resolve(dir, s)]);
    else if (!s.startsWith('node:') && !builtin.has(s.split('/')[0])) out.push(['package', s]);
  };
  for (const m of code.matchAll(/\b(?:import|export)\s+(?:[^'"`;]*?\sfrom\s*)?['"]([^'"]+)['"]/g)) spec(m[1]);
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) spec(m[1]);
  for (const m of code.matchAll(/new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g)) out.push(['file', path.resolve(dir, m[1])]);
  for (const m of code.matchAll(/path\.join\(\s*REPO((?:\s*,\s*['"][^'"]+['"])+)\s*\)/g)) {
    const parts = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((p) => p[1]);
    if (parts.at(-1).endsWith('.js')) out.push(['file', path.join(root, ...parts)]);
  }
  return out;
}

// Every file of the repository the entry points reach, and every package they import.
export function reach(entries) {
  const files = new Set();
  const packages = new Map();
  const todo = entries.map((e) => path.join(root, e));
  while (todo.length) {
    const file = todo.pop();
    if (files.has(file)) continue;
    assert.ok(fs.existsSync(file), `${path.relative(root, file)} exists`);
    files.add(file);
    for (const [kind, target] of asks(file)) {
      if (kind === 'file') {
        if (target.endsWith('.js') || target.endsWith('.mjs')) todo.push(target);
        else files.add(target);
      } else {
        const name = target.startsWith('@') ? target.split('/').slice(0, 2).join('/') : target.split('/')[0];
        if (!packages.has(name)) packages.set(name, new Set());
        packages.get(name).add(path.relative(root, file));
      }
    }
  }
  return { files: [...files].map((f) => path.relative(root, f)), packages };
}

const deps = (folder) => {
  const p = path.join(root, folder, 'package.json');
  if (!fs.existsSync(p)) return [];
  const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
  return [...Object.keys(pkg.dependencies ?? {}), ...(pkg.workspaces ?? []).flatMap(deps)];
};

// Node looks for a package in node_modules beside the file, then in each folder above it.
function findable(name, fromFile, installed) {
  const folders = installed.filter((dir) => dir === '' || fromFile.startsWith(`${dir}/`));
  return folders.some((dir) => deps(dir).includes(name));
}

for (const recipe of ['server.Dockerfile', 'check.Dockerfile']) {
  test(`the ${recipe.replace('.Dockerfile', '')} container copies every folder its entry point reaches, and installs every package it imports`, () => {
    const { copied, entries, installed } = readRecipe(path.join(root, 'front', recipe));
    assert.ok(entries.length, 'the recipe runs a script');
    const { files, packages } = reach(entries);
    const missing = files.filter((f) => !copied.has(f) && !copied.has(f.split('/')[0]));
    assert.deepEqual(missing, [], `${recipe} copies ${[...copied].join(', ')}; the entry points also reach these`);
    for (const [name, from] of packages) {
      assert.ok([...from].every((f) => findable(name, f, installed)), `${recipe}: "${name}", imported by ${[...from].join(', ')}, is installed where Node looks for it`);
    }
  });
}

test('the walk finds what the server imports by path and by name, so a recipe missing a folder fails', () => {
  const { entries } = readRecipe(path.join(root, 'front', 'server.Dockerfile'));
  const { files, packages } = reach(entries);
  // A static import, a dynamic import, a file started by new URL, and a script run from the top folder.
  for (const f of ['inbox/src/queue.js', 'inbox/src/local.js', 'mcp-server/src/work-process.js', 'bin/check.js', 'core/index.js']) {
    assert.ok(files.includes(f), `the walk reaches ${f}`);
  }
  assert.ok(packages.has('marked'), 'the walk sees a package imported by name');
  // The fourth join's recipe is caught: it copied neither the inbox the server
  // now imports, nor the check's folder (bin/check.js) and the lead store's
  // (publisher, at go-live), which it had never copied.
  const reached = new Set(files.map((f) => f.split('/')[0]));
  const before = new Set(['package.json', 'package-lock.json', 'core', 'bin', 'publisher', 'mcp-server']);
  assert.deepEqual([...reached].filter((d) => !before.has(d)).sort(), ['check', 'inbox', 'lead-store']);
});
