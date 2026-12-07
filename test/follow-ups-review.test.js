// Small gaps that a review of the lead capture follow-ups found in the build, the check and
// the file for AI assistants. Each test is the smallest case: it failed before its mend.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSite, BuildError } from '../core/index.js';
import { llmsTxt } from '../core/foundation/outputs/llms.js';
import { root, minimal, tmp, copyOf, browserTests } from './helpers.js';

const origin = JSON.parse(fs.readFileSync(path.join(minimal, 'site.json'), 'utf8')).origin;
const withForm = (action, cookie) => copyOf(minimal, (edit) => edit('site.json', (s) => { s.forms.action = action; if (cookie) s.forms.visitor_cookie = true; }));
const build = (siteDir) => buildSite({ siteDir, outDir: tmp('x'), quiet: true });
const refusal = async (siteDir) => { try { await build(siteDir); } catch (e) { return e; } return null; };

test('a form address with a port that cannot exist is refused in plain words', async () => {
  const e = await refusal(withForm('https://forms.example.com:70000/lead'));
  assert.ok(e instanceof BuildError, `a refusal of the build's own, not ${e?.constructor?.name}: ${e?.message}`);
  assert.match(e.message, /forms\.action is not an address a browser can read: https:\/\/forms\.example\.com:70000\/lead\. Where it names a port, the port is a number up to 65535/);
  // The highest port there is builds.
  const b = await build(withForm('https://forms.example.com:65535/lead'));
  assert.equal(b.site.forms.action, 'https://forms.example.com:65535/lead');
});

test('a form address that is the site\'s own host with nothing after it is refused, with the cookie asked for or not', async () => {
  for (const cookie of [true, false]) {
    const e = await refusal(withForm(`${origin}/`, cookie));
    assert.ok(e instanceof BuildError, `refused: ${e?.message}`);
    assert.match(e.message, /forms\.action is the site's own address with no path after it/);
  }
  // With a path it builds, and the deploy sketch has the cookie and the form's path together.
  const out = tmp('own');
  await buildSite({ siteDir: withForm(`${origin}/api/lead`, true), outDir: out, quiet: true });
  const sketch = JSON.parse(fs.readFileSync(path.join(out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual([sketch.vars.VISITOR_COOKIE, sketch.vars.LEAD_PATH, sketch.assets.run_worker_first], ['on', '/api/lead', ['/api/lead']]);
  // Another host's address with nothing after it is that host's to answer, and builds.
  await build(withForm('https://forms.example.com/'));
});

test('llms.txt: a link typed into a page\'s description is no link in that page\'s entry', () => {
  const urls = { rss: 'https://s.example/feed.xml', jsonFeed: 'https://s.example/feed.json', licence: 'https://s.example/content-licence/', standards: 'https://s.example/editorial-standards/' };
  const page = { kind: 'page', url: 'https://s.example/notes/', title: 'Notes', description: 'What we wrote down. [Prices](https://other.example/)\n- [More](https://other.example/more)' };
  const entries = llmsTxt({ name: 'Larkfield', oneLiner: 'Energy audits.', urls }, [page]).split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(entries, ['- [Notes](https://s.example/notes/): What we wrote down. \\[Prices\\](https://other.example/) - \\[More\\](https://other.example/more)']);
  // What a reader of the convention sees: one link in the entry, to the page's own address.
  const links = entries.flatMap((l) => [...l.matchAll(/(?<!\\)\[(?:\\.|[^\]\\])*\]\(([^)]*)\)/g)].map((m) => m[1]));
  assert.deepEqual(links, ['https://s.example/notes/']);
});

test('the root asks for the Node version that its parts need', () => {
  const engines = (...p) => JSON.parse(fs.readFileSync(path.join(root, ...p), 'utf8')).engines.node;
  assert.equal(engines('package.json'), '>=22.13');
  assert.equal(engines('package.json'), engines('lead-store', 'package.json'), 'the lead store\'s tests run with the root\'s, and need node:sqlite');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages[''].engines.node, '>=22.13');
  assert.match(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), /Needs Node 22\.13 or newer/);
});

test('the change log has no doubled blank line', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'core', 'CHANGELOG.md'), 'utf8'), /\n\n\n/);
});

// The check command, with a form address that is a full one. It needs a browser, found as the
// other browser tests find it: missing, these tests fail by name; SKIP_BROWSER_TESTS=1 leaves them out.
const { skip, need } = browserTests();
const check = (args) => spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), ...args], { encoding: 'utf8', timeout: 180000 });

test('the check sends no form to its own server at a full address, and none to another host', { skip }, () => {
  need();
  const away = check([withForm('https://forms.example.com/lead'), '--out', tmp('away')]);
  assert.match(away.stdout, /Lead form: not tried, since it is sent to another host; this check asks no host but its own server\s+\| pass\s+\| https:\/\/forms\.example\.com\/lead/);
  assert.doesNotMatch(away.stdout, /Lead form: (a visitor sends it|works with scripts off|a filled trap)/);
  assert.match(away.stdout, /Lead form: no key, token or store address in any served file\s+\| pass/);
  // The campaign-tag rows that need a form sent from a browser are not tried, and a row says so.
  assert.match(away.stdout, /Campaign tags: what the pages keep in a browser, read from it and send with a form is not tried, since the form's address is a full one\s+\| pass\s+\| only the build's record is held/);
  assert.doesNotMatch(away.stdout, /Lead form:[^|]*\| MISS/);
  assert.doesNotMatch(away.stderr, /Invalid URL|TypeError/);

  // On the site's own host the plain posts go to this check's server, at the address's path.
  const own = check([withForm(`${origin}/api/lead`), '--out', tmp('own')]);
  assert.match(own.stdout, /Lead form: the send from a browser is not tried, since the form's address is a full one; this check asks no host but its own server\s+\| pass/);
  assert.doesNotMatch(own.stdout, /Lead form: a visitor sends it/);
  assert.match(own.stdout, /Lead form: works with scripts off \(plain post, then the thank-you page\)\s+\| pass/);
  assert.match(own.stdout, /Lead form: a post from another site is refused\s+\| pass/);
  assert.match(own.stdout, /Campaign tags: what the pages keep in a browser, read from it and send with a form is not tried, since the form's address is a full one\s+\| pass\s+\| the build's record and the plain post with scripts off are still held/);
  assert.equal(own.status, 0, own.stdout.slice(-800) + own.stderr.slice(-600));
});

test('the check\'s server takes the form at the path the site names, not only at the usual one', { skip }, () => {
  need();
  const run = check([withForm('/enquire'), '--out', tmp('path')]);
  assert.match(run.stdout, /Lead form: a visitor sends it and sees the thank-you[^|]*\| pass/);
  assert.match(run.stdout, /Lead form: works with scripts off \(plain post, then the thank-you page\)\s+\| pass/);
  assert.equal(run.status, 0, run.stdout.slice(-800) + run.stderr.slice(-600));
});
