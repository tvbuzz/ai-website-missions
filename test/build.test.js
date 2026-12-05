// The build as a whole: what stays the same on every site and in every design,
// what a brief may change, and what the generator refuses to build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildSite, core, coreDigest, extractJsonLd } from '../core/index.js';
import { root, sample, minimal, tmp, built, copyOf, read, tree } from './helpers.js';

test('the core is apart from any site: none of its files names the sample or the fixture', () => {
  const words = /larkfield|tidewater|energy audit|bookkeeping|retrofit/i;
  for (const f of fs.readdirSync(path.join(root, 'core'), { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || f.parentPath.includes('node_modules')) continue;
    const p = path.join(f.parentPath, f.name);
    if (path.relative(root, p) === path.join('core', 'schema', 'brief.schema.json')) continue; // the intake's own examples
    assert.ok(!words.test(fs.readFileSync(p, 'utf8')), `${path.relative(root, p)} names a site`);
  }
});

test('the same input builds the same bytes', async () => {
  const a = await buildSite({ siteDir: sample, outDir: tmp('a'), quiet: true });
  const b = await buildSite({ siteDir: sample, outDir: tmp('b'), quiet: true });
  assert.deepEqual(tree(a.out), tree(b.out));
});

test('every build records the core version, in its record and in each page', async () => {
  for (const siteDir of [sample, minimal]) {
    const b = await built(siteDir);
    const record = JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8'));
    assert.deepEqual(record.core, { name: core.name, version: core.version, digest: coreDigest });
    for (const p of b.manifest.pages) assert.ok(read(b, p.file).includes(`<meta name="generator" content="ai-website-core ${core.version}">`), p.file);
  }
});

test('every design direction builds, and they differ only in the theme', async () => {
  const [d1, d2, d3] = await Promise.all(['d1', 'd2', 'd3'].map((direction) => built(sample, { direction })));
  // Foundation: identical bytes whatever the design.
  for (const file of ['feed.xml', 'feed.json', 'sitemap.xml', 'robots.txt', 'llms.txt', '_redirects']) {
    assert.equal(read(d2, file), read(d1, file), `${file} differs between d1 and d2`);
    assert.equal(read(d3, file), read(d1, file), `${file} differs between d1 and d3`);
  }
  // Pages other than the home page carry the same schema in every design. The home page's
  // own list of sections may differ, since a direction orders them.
  for (const p of d1.manifest.pages.filter((x) => x.kind !== 'home')) {
    assert.equal(extractJsonLd(read(d3, p.file))[0], extractJsonLd(read(d1, p.file))[0], `${p.file}: schema differs between designs`);
  }
  // Theme: different tokens and first screens.
  const first = (b) => read(b, 'index.html').match(/class="hero hero--([a-z_-]+)/)?.[1];
  assert.equal(new Set([first(d1), first(d2), first(d3)]).size, 3, 'three different first screens');
  const style = (b) => read(b, 'index.html').match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.notEqual(style(d1), style(d3));
  assert.ok(read(d3, 'index.html').includes('scheme-dark'));
  assert.deepEqual(d1.manifest.pages.map((p) => p.path), d3.manifest.pages.map((p) => p.path));
});

test('an unknown direction is refused by name', async () => {
  await assert.rejects(buildSite({ siteDir: sample, outDir: tmp('x'), direction: 'd9', quiet: true }), /The brief has no direction "d9" \(it has: d1, d2, d3\)/);
});

test('a brief that is one person\'s, or still disputed, or not ready, is not built', async () => {
  const individual = copyOf(sample, (edit) => edit('brief.json', (b) => { b.kind = 'individual'; }));
  await assert.rejects(buildSite({ siteDir: individual, outDir: tmp('x'), quiet: true }), /brief\.json is a brief of kind "individual"/);
  const open = copyOf(sample, (edit) => edit('brief.json', (b) => { b.conflicts[0].resolution = { state: 'open' }; }));
  await assert.rejects(buildSite({ siteDir: open, outDir: tmp('x'), quiet: true }), /brief\.json\/conflicts\/0\/resolution\/state/);
  // The format refuses that one. The generator's own rule is met by a draft, which the format lets hold an open conflict.
  const openDraft = copyOf(sample, (edit) => edit('brief.json', (b) => { b.status = 'draft'; delete b.approval; b.conflicts[0].resolution = { state: 'open' }; }));
  await assert.rejects(buildSite({ siteDir: openDraft, outDir: tmp('x'), draft: true, quiet: true }), /brief\.json has open conflicts \(/);
  const draft = copyOf(sample, (edit) => edit('brief.json', (b) => { b.status = 'draft'; delete b.approval; }));
  await assert.rejects(buildSite({ siteDir: draft, outDir: tmp('x'), quiet: true }), /brief\.json has status "draft"/);
});

test('content mistakes stop the build with the file and the reason', async () => {
  const noDescription = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => t.replace(/^description: .*\n/m, '')));
  await assert.rejects(buildSite({ siteDir: noDescription, outDir: tmp('x'), quiet: true }), /content\/pages\/about\.md: front matter needs "description"/);
  const badTopic = copyOf(minimal, (edit) => edit('content/articles/counting-the-till.md', (t) => t.replace('[cash]', '[tax]')));
  await assert.rejects(buildSite({ siteDir: badTopic, outDir: tmp('x'), quiet: true }), /no topic "tax"/);
  const missingImage = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => `${t}\n![A ledger](img/ledger.jpg)\n`));
  await assert.rejects(buildSite({ siteDir: missingImage, outDir: tmp('x'), quiet: true }), /content\/pages\/about\.md: the image "img\/ledger\.jpg" is not in the site's assets folder/);
  const outsideImage = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => `${t}\n![A ledger](https://images.example/ledger.jpg)\n`));
  await assert.rejects(buildSite({ siteDir: outsideImage, outDir: tmp('x'), quiet: true }), /another host/);
  const twoAddresses = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => t.replace('path: "/about/"', 'path: "/contact/"')));
  await assert.rejects(buildSite({ siteDir: twoAddresses, outDir: tmp('x'), quiet: true }), /already used/);
});

test('proof the client has not cleared is never shown; "confirm first" shows only in a draft, marked', async () => {
  const b = await built(sample);
  const hidden = b.manifest.proof_withheld.map((p) => p.id);
  assert.deepEqual(hidden, ['p5', 'p7', 'p9'], 'p5 may not be shown; p7 and p9 wait to be confirmed');
  const all = b.manifest.pages.map((p) => read(b, p.file)).join('\n');
  assert.ok(!all.includes('Calder Mills'), 'withheld proof is on a page');

  const dir = copyOf(sample, (edit) => edit('brief.json', (brief) => { brief.proof.find((p) => p.id === 'p4').may_show = 'confirm_first'; }));
  const live = await buildSite({ siteDir: dir, outDir: tmp('live'), quiet: true });
  assert.ok(!read(live, 'index.html').includes('paid for itself'), 'unconfirmed proof is in a live build');
  const draft = await buildSite({ siteDir: dir, outDir: tmp('draft'), draft: true, quiet: true });
  assert.ok(read(draft, 'index.html').includes('paid for itself'));
  assert.ok(read(draft, 'index.html').includes('class="to-confirm"'));
  for (const p of draft.manifest.pages) assert.ok(read(draft, p.file).includes('<meta name="robots" content="noindex">'), `${p.file}: a draft page must not be indexed`);
  assert.equal(read(draft, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  assert.ok(!read(draft, 'sitemap.xml').includes('<loc>'), 'a draft lists nothing in its sitemap');
});

test('a word a must-not rule forbids stops the build; a word the brief only asks to avoid is a note', async () => {
  const dir = copyOf(sample, (edit) => edit('content/pages/about.md', (t) => `${t}\nWe offer energy solutions.\n`));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true }), /\(n4\) does not hold: "solutions" is on 1 of \d+ pages; must be on none/);
  const avoid = copyOf(minimal, (edit) => {
    edit('brief.json', (b) => { b.content.vocabulary = { ...(b.content.vocabulary || {}), avoid: ['synergy'] }; });
    edit('content/pages/about.md', (t) => `${t}\nWe believe in synergy.\n`);
  });
  const b = await buildSite({ siteDir: avoid, outDir: tmp('avoid'), quiet: true });
  assert.ok(b.warnings.includes('/about/ uses "synergy", which the brief asks to avoid'), b.warnings.join(' | '));
});

test('styles: in the page by default, with their hash in the security header; one shared file when asked', async () => {
  const inline = await built(minimal);
  const page = read(inline, 'index.html');
  const css = page.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(!/<link rel="stylesheet"/.test(page));
  const digest = createHash('sha256').update(css).digest('base64');
  assert.ok(read(inline, '_headers').includes(`'sha256-${digest}'`), 'the header allows exactly the style block that is in the page');
  assert.ok(!read(inline, '_headers').includes('unsafe-inline'));

  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.styles = { delivery: 'file' }; }));
  const filed = await buildSite({ siteDir: dir, outDir: tmp('file'), quiet: true });
  const href = read(filed, 'index.html').match(/<link rel="stylesheet" href="(\/assets\/site\.[0-9a-f]+\.css)">/)?.[1];
  assert.ok(href, 'a hashed stylesheet is linked');
  assert.ok(fs.existsSync(path.join(filed.pub, href)));
});

test('scripts: on a page without a form only the few lines that keep campaign tags; no tag script unless the site sets a tag', async () => {
  const b = await built(minimal);
  const legal = read(b, 'privacy/index.html');
  assert.deepEqual((legal.match(/<script(?! type="application\/ld\+json")[^>]*>/g) || []).map((tag) => tag.replace(/\.[0-9a-f]+\.js/, '.js')), ['<script src="/assets/campaign.js" defer>'], 'a page with no form ships another script than the one that keeps campaign tags');
  const contact = read(b, 'contact/index.html');
  assert.match(contact, /<script src="\/assets\/forms\.[0-9a-f]+\.js" defer><\/script>/);
  assert.ok(!/consent\.[0-9a-f]+\.js|consent-config/.test(contact), 'no consent script without a tag');
  const s = await built(sample);
  assert.match(read(s, 'index.html'), /<script src="\/assets\/consent\.[0-9a-f]+\.js" defer><\/script>/);
  assert.ok(!read(s, 'index.html').includes('analytics.example/count.js"></script>'), 'the tag itself is never in the page');
});

test('the Worker layout is written beside the pages, with no secret in it', async () => {
  const b = await built(sample);
  for (const f of ['worker/index.js', 'worker/lead-handler.js', 'wrangler.example.jsonc', 'build.json']) assert.ok(fs.existsSync(path.join(b.out, f)), f);
  assert.ok(!fs.existsSync(path.join(b.pub, 'worker')), 'the handler is not a public file');
  const config = fs.readFileSync(path.join(b.out, 'wrangler.example.jsonc'), 'utf8');
  assert.ok(!/TOKEN"?\s*:\s*"[^"<]/.test(config), 'the example config holds a token value');
});

test('an address from a content file cannot be a script: the build names the page and stops', async () => {
  const contact = copyOf(sample, (edit) => edit('content/pages/contact.md', (t) => t.replace(/^(\s*)href: .*$/m, '$1href: "javascript:alert(document.domain)"')));
  assert.notEqual(fs.readFileSync(path.join(contact, 'content/pages/contact.md'), 'utf8'), fs.readFileSync(path.join(sample, 'content/pages/contact.md'), 'utf8'), 'the test changed a link');
  await assert.rejects(buildSite({ siteDir: contact, outDir: tmp('x'), quiet: true }), /\/contact\/: has the address href="javascript:alert\(document\.domain\)", which is not allowed there/);
  const nav = copyOf(minimal, (edit) => edit('site.json', (s) => { s.navigation[0].href = 'data:text/html,<script>alert(1)</script>'; }));
  await assert.rejects(buildSite({ siteDir: nav, outDir: tmp('x'), quiet: true }), /site\.json\/navigation\/0\/href: must match pattern/);
});

test('two sources cannot claim one address', async () => {
  const twins = copyOf(minimal, (edit, dir) => {
    fs.mkdirSync(path.join(dir, 'content/articles/2025'));
    fs.copyFileSync(path.join(dir, 'content/articles/counting-the-till.md'), path.join(dir, 'content/articles/2025/counting-the-till.md'));
  });
  await assert.rejects(buildSite({ siteDir: twins, outDir: tmp('x'), quiet: true }), /Two pages want the address \/notes\/counting-the-till\//);
  const onListing = copyOf(minimal, (edit) => edit('content/pages/about.md', (t) => t.replace('path: "/about/"', 'path: "/notes/"')));
  await assert.rejects(buildSite({ siteDir: onListing, outDir: tmp('x'), quiet: true }), /Two pages want the address \/notes\//);
});

test('a site with no articles yet still builds, with empty feeds and a listing page', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.rmSync(path.join(d, 'content/articles'), { recursive: true }));
  const b = await buildSite({ siteDir: dir, outDir: tmp('none'), quiet: true });
  assert.ok(b.manifest.pages.some((p) => p.kind === 'listing'));
  assert.ok(!read(b, 'feed.xml').includes('<item>') && read(b, 'feed.xml').includes('<lastBuildDate>'));
  assert.deepEqual(JSON.parse(read(b, 'feed.json')).items, []);
});

test('a redirect that could add a rule of its own is refused', async () => {
  for (const [bad, field] of [[{ from: '/old page', to: '/new/' }, 'from'], [{ from: '/old/', to: '/new/\n/* https://evil.example/ 200' }, 'to']]) {
    const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { s.redirects = [bad]; }));
    await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true }), new RegExp(`site\\.json/redirects/0/${field}: must match pattern`));
  }
});
