// The check command must fail on a miss. These tests plant faults in a built
// site and score it in the installed Chromium. Without Playwright they are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scorePage, pageMisses } from '../check/score.js';
import { root, minimal, tmp, copyOf } from './helpers.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright is not installed here';

test('the scorer passes a clean page and names each planted fault', { skip }, async () => {
  const b = await buildSite({ siteDir: minimal, outDir: tmp('faults'), quiet: true });
  const file = path.join(b.pub, 'about', 'index.html');
  const clean = fs.readFileSync(file, 'utf8');
  fs.mkdirSync(path.join(b.pub, 'faulty'));
  fs.writeFileSync(path.join(b.pub, 'faulty', 'index.html'), clean
    .replace('</head>', '<script src="/assets/blocking.js"></script></head>')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","@id":"https://tidewater.example/about/#webpage","isPartOf":{"@id":"https://tidewater.example/#nowhere"}}]}</script>')
    .replace('<main id="main"', '<div id="main"').replace('</main>', '<img src="/assets/logo-missing.svg" alt=""></div>'));
  fs.writeFileSync(path.join(b.pub, 'assets', 'blocking.js'), '');

  const server = await startServer({ dir: b.out });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    const good = await scorePage(context, `${server.url}/about/`);
    assert.deepEqual(pageMisses(good, { expectCanonical: 'https://tidewater.example/about/' }), []);
    assert.equal(good.firstPartyRequests <= 7, true);
    assert.ok(good.htmlCompressed > 0 && good.htmlCompressed < 25 * 1024);

    const bad = await scorePage(context, `${server.url}/faulty/`);
    const misses = pageMisses(bad, { expectCanonical: 'https://tidewater.example/faulty/' }).join('\n');
    assert.match(misses, /render-blocking script/);
    assert.match(misses, /schema: /);
    assert.match(misses, /no single main landmark/);
    assert.match(misses, /canonical is/);
    assert.match(misses, /without a stated size/);
  } finally {
    await browser.close();
    await server.close();
  }
});

test('the check command exits 1, and says why, when a page links to nothing', { skip }, () => {
  const dir = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => `${t}\nSee [our prices](/prices/).\n`));
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), dir, '--out', tmp('broken')], { encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
  assert.match(run.stdout, /No broken internal link\s+\| MISS/);
  assert.match(run.stdout, /\/prices\/ \(answers 404; linked from \/about\/\)/);
});

test('the check command exits 0 on the second site', { skip }, () => {
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), minimal, '--out', tmp('ok')], { encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 0, run.stdout.slice(-800) + run.stderr.slice(-600));
  assert.match(run.stdout, /## Result: pass/);
});
