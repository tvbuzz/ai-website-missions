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
import os from 'node:os';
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
  // `npm ci` at the top installs the top folder's packages (and its workspaces');
  // `cd X && npm ci` installs X's own. `npm install --no-save name@version`
  // installs that one package in the folder it runs in, by name: a package
  // the code asks for at run time but the top folder lists only as an
  // optional peer (playwright) comes in this way.
  const installed = [];
  const added = new Map();
  for (const run of text.matchAll(/^RUN\s+(.+)$/gm)) {
    let at = '';
    for (const step of run[1].split('&&').map((x) => x.trim())) {
      const cd = /^cd\s+(\S+)$/.exec(step);
      if (cd) { at = cd[1].replace(/^\.\//, '').replace(/\/$/, ''); continue; }
      if (/^npm ci\b/.test(step)) installed.push(at);
      if (/^npm install\b/.test(step)) {
        assert.ok(/--no-save\b/.test(step), `${path.basename(file)}: "${step}" adds a package without changing the lockfile (--no-save)`);
        for (const word of step.split(/\s+/).slice(2).filter((w) => !w.startsWith('-'))) {
          const named = /^(@?[^@\s]+)@(\d+\.\d+\.\d+)$/.exec(word);
          assert.ok(named, `${path.basename(file)}: "${word}" is installed at an exact version`);
          if (!added.has(at)) added.set(at, new Set());
          added.get(at).add(named[1]);
          installed.push(at);
        }
      }
    }
  }
  return { copied, entries, installed: [...new Set(installed)], added };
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
  // A package asked for at run time with require(), as the check and the
  // scripts that draw pictures ask for Playwright: createRequire(...)('x'),
  // require('x') or require.resolve('x').
  for (const m of code.matchAll(/(?:\bcreateRequire\([^()]*(?:\([^()]*\)[^()]*)*\)(?:\.resolve)?|\brequire(?:\.resolve)?)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) spec(m[1]);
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
function findable(name, fromFile, installed, added = new Map()) {
  const folders = installed.filter((dir) => dir === '' || fromFile.startsWith(`${dir}/`));
  return folders.some((dir) => deps(dir).includes(name) || added.get(dir)?.has(name));
}

// Packages a recipe may leave out, each with why. Nothing else is excused.
export const NOT_INSTALLED = {
  'server.Dockerfile': {
    // The server runs no browser: its builds are checked by the check service.
    // The scripts it can reach that ask for Playwright (the check, the picture
    // script, the scorecard's process) each stop with their own message where
    // it is missing, and the core roll-out then scores no builds.
    playwright: 'the check service runs the browser, not the server',
    lighthouse: 'a second opinion the check runs only where it is installed (check/lighthouse.js)',
  },
  'check.Dockerfile': {
    lighthouse: 'a second opinion the check runs only where it is installed (check/lighthouse.js)',
  },
};

for (const recipe of ['server.Dockerfile', 'check.Dockerfile']) {
  test(`the ${recipe.replace('.Dockerfile', '')} container copies every folder its entry point reaches, and installs every package it imports`, () => {
    const { copied, entries, installed, added } = readRecipe(path.join(root, 'front', recipe));
    assert.ok(entries.length, 'the recipe runs a script');
    const { files, packages } = reach(entries);
    const missing = files.filter((f) => !copied.has(f) && !copied.has(f.split('/')[0]));
    assert.deepEqual(missing, [], `${recipe} copies ${[...copied].join(', ')}; the entry points also reach these`);
    for (const [name, from] of packages) {
      if (NOT_INSTALLED[recipe]?.[name]) continue;
      assert.ok([...from].every((f) => findable(name, f, installed, added)), `${recipe}: "${name}", imported by ${[...from].join(', ')}, is installed where Node looks for it`);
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

test('the walk follows require(), so a check container without the Playwright package fails', () => {
  const recipe = path.join(root, 'front', 'check.Dockerfile');
  const { entries, installed, added } = readRecipe(recipe);
  const { packages } = reach(entries);
  // The check service reaches the check (bin/check.js), which asks for
  // Playwright with createRequire(...)('playwright'), not by import.
  assert.ok(packages.get('playwright')?.has('bin/check.js'), 'the walk sees bin/check.js ask for playwright');
  assert.ok(packages.get('lighthouse'), 'the walk sees require.resolve too');
  assert.ok([...packages.get('playwright')].every((f) => findable('playwright', f, installed, added)), 'the check container installs it');
  // The same recipe without its install line: the package is nowhere Node looks.
  const without = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-')), 'check.Dockerfile');
  try {
    fs.writeFileSync(without, fs.readFileSync(recipe, 'utf8').replace(/\s*&&\s*npm install --no-save[^&\n]*/, ''));
    const bare = readRecipe(without);
    assert.equal(bare.added.size, 0);
    assert.ok(![...packages.get('playwright')].every((f) => findable('playwright', f, bare.installed, bare.added)), 'without the line, playwright is missing');
  } finally { fs.rmSync(path.dirname(without), { recursive: true, force: true }); }
  // The version installed is the one the image's browser was made for.
  const image = /^FROM\s+mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)/m.exec(fs.readFileSync(recipe, 'utf8'));
  assert.ok(image, 'the check image is Playwright\'s own');
  assert.match(fs.readFileSync(recipe, 'utf8'), new RegExp(`npm install --no-save[^\\n]*\\bplaywright@${image[1].replace(/\./g, '\\.')}\\b`), 'the package\'s version is the image\'s');
});
