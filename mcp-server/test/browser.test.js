// The real thing, in a real browser: the generator's own check deciding what
// may go live, the built pages opened in Chromium, the sign-in pages clicked
// through, and content that never passed the door still not running.
//
// These tests need Playwright with its Chromium, as the generator's check does.
// Where it is not installed they are skipped, and say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runCheck, buildOnlyCheck, cleanup } from '../src/build.js';
import { buildVersion } from '../src/jobs.js';
import { world, tool, pkce, sha256, liveFile, webHost, marksBelow } from './helpers.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright with Chromium is not installed here';

test('the generator\'s check, run in a browser, lets a sound change through and stops one that breaks a page', { skip, timeout: 300000 }, async () => {
  let full = false;
  const w = await world({ check: (store, n) => (full ? runCheck(store, n) : buildOnlyCheck(store, n)) });
  const S = w.server, T = w.north;
  try {
    full = true; // the two sites were set up with a plain build; from here every preview is the full check
    await tool(S, T, 'edit_page', { path: '/energy-audit/', add_faq: [{ question: 'Do you work outside Yorkshire?', answer: 'Yes. We cover the whole of the North of England, and travel is included in the fee.' }] });
    // While the check runs, look at the processes it has started. Nothing limits
    // their memory, so each has to carry a mark that makes the kernel end it
    // before the server, should the machine run short (Linux).
    const own = marksBelow(process.pid) && Number(fs.readFileSync('/proc/self/oom_score_adj', 'utf8'));
    const seen = new Map();
    const watch = setInterval(() => {
      for (const p of marksBelow(process.pid) || []) {
        if (/work-process\.js/.test(p.command)) continue;
        const what = /check\.js/.test(p.command) ? 'check.js' : `${p.command.split(' ')[0].split('/').pop()} ${/--type=([a-z-]+)/.exec(p.command)?.[1] || ''}`.trim();
        seen.set(what, Math.min(seen.get(what) ?? Infinity, p.mark));
      }
    }, 100);
    const good = await tool(S, T, 'preview').finally(() => clearInterval(watch));
    if (own !== null) {
      assert.ok(seen.has('check.js') && seen.size > 3, `the check and its browser were not seen running: ${[...seen.keys()].join(', ')}`);
      for (const [what, mark] of seen) assert.ok(mark >= own + 200, `${what} carries the mark ${mark}, the server ${own}: the kernel could end the server first`);
    }
    assert.equal(good.data.check.passed, true, JSON.stringify(good.data.check));
    assert.match(good.data.check.summary, /\d+ pages and \d+ site checks met every target/);
    assert.deepEqual(good.data.check.for_a_person.rules, ['No stock photographs of handshakes'], 'the rule that only a person can judge is named, not just counted');
    assert.equal(w.stores.north.preview(2).check.kind, 'full');
    assert.equal((await tool(S, T, 'publish', { version: 2 })).data.live_version, 2);
    const liveBefore = sha256(liveFile(w, 'north', 'contact/index.html'));

    // An honest request that breaks the page on a phone: one word far too long for a headline.
    const edit = await tool(S, T, 'edit_page', { path: '/contact/', headline: 'Supercalifragilisticexpialidocious'.repeat(4) });
    assert.equal(edit.isError, false, 'it builds, so the draft takes it');
    const bad = await tool(S, T, 'preview');
    assert.equal(bad.data.check.passed, false);
    assert.ok(bad.data.check.problems.some((p) => /\/contact\/: scrolls sideways/.test(p)), bad.data.check.problems.join(' | '));
    assert.match(bad.data.next, /cannot be published until the problems above are fixed/);
    assert.ok(bad.data.preview_address, 'the failed build can still be looked at');
    const refused = await tool(S, T, 'publish', { version: 3 });
    assert.equal(refused.isError, true);
    assert.match(refused.said, /did not pass its check/);
    assert.match(refused.said, /scrolls sideways/);
    assert.equal(w.stores.north.live().version, 2);
    assert.equal(sha256(liveFile(w, 'north', 'contact/index.html')), liveBefore);
  } finally { await w.close(); }
});

test('a browser opens the preview and the live copy, each on its own address', { skip, timeout: 120000 }, async () => {
  const w = await world();
  const browser = await chromium.launch();
  try {
    const headline = 'Know where your building wastes energy before you spend a penny';
    await tool(w.server, w.north, 'edit_page', { path: '/', headline });
    const pre = (await tool(w.server, w.north, 'preview')).data;
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const shown = await page.goto(pre.preview_address);
    assert.equal(shown.status(), 200);
    assert.equal(await page.locator('h1').innerText(), headline);
    assert.ok(shown.headers()['content-security-policy'], 'the preview is served with the build\'s security header');
    assert.equal(shown.headers()['x-robots-tag'], 'noindex');
    // The pages link from the root, and the links work on the preview's own host.
    await page.goto(`${pre.preview_address}about/`);
    assert.match(await page.locator('h1').innerText(), /sell no equipment/);
    assert.ok(await page.locator('main img').first().evaluate((img) => img.complete && img.naturalWidth > 0), 'pictures load');
    // The live copy still has the old headline until publish.
    const liveAddress = w.server.publisher.liveUrl('north');
    await page.goto(liveAddress);
    assert.match(await page.locator('h1').innerText(), /loses its energy/);
    await tool(w.server, w.north, 'publish', { version: pre.version });
    await page.goto(liveAddress);
    assert.equal(await page.locator('h1').innerText(), headline);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await w.close(); }
});

test('the sign-in pages, clicked through in a browser, end with a working connection', { skip, timeout: 120000 }, async () => {
  // The assistant's return address is a small host on this machine, the way an
  // assistant that runs on the person's own computer has one. A browser follows
  // the redirect for real, so a real assistant's address must not stand here.
  const assistant = await webHost({ '/callback': { type: 'text/plain', body: 'back at the assistant' } });
  const w = await world();
  const browser = await chromium.launch();
  try {
    const callback = `${assistant.origin}/callback`;
    const client = await (await fetch(`${w.server.url}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [callback] }) })).json();
    const { verifier, challenge } = pkce();
    const url = new URL(`${w.server.url}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, state: 'from-the-browser', scope: 'site:read site:write site:publish', code_challenge: challenge, code_challenge_method: 'S256', resource: w.server.mcpUrl })) url.searchParams.set(k, v);
    const context = await browser.newContext();
    // Nothing may leave this machine: any request to another host fails the test.
    const outside = [];
    await context.route((u) => !['127.0.0.1', 'localhost'].includes(u.hostname) && !u.hostname.endsWith('.localhost'), (route) => { outside.push(route.request().url()); return route.abort(); });
    const page = await context.newPage();
    await page.goto(url.href);
    assert.match(await page.locator('h1').innerText(), /Connect Claude to your website/);
    await page.fill('input[name=email]', 'north@example.test');
    await page.click('button[type=submit]');
    assert.match(await page.locator('h1').innerText(), /Type the code we mailed you/);
    const mailed = w.mailer.lastCode('north@example.test');
    // A wrong code first.
    await page.fill('input[name=code]', mailed === '11110000' ? '00001111' : '11110000');
    await page.click('button[type=submit]');
    assert.match(await page.locator('.err').innerText(), /not right/);
    await page.fill('input[name=code]', `${mailed.slice(0, 4)} ${mailed.slice(4)}`);
    await page.click('button[type=submit]');
    assert.match(await page.locator('h1').innerText(), /Allow Claude to work on your website\?/);
    assert.equal(await page.locator('input[name=site]').count(), 1, 'one site to choose from: their own');
    // The client leaves "publish" unticked.
    await page.uncheck('input[name=scope][value="site:publish"]');
    await page.click('button[value=allow]');
    await page.waitForURL(`${callback}?**`);
    assert.equal(await page.locator('body').innerText(), 'back at the assistant');
    const returned = new URL(page.url());
    assert.equal(returned.searchParams.get('state'), 'from-the-browser');
    assert.equal(returned.searchParams.get('iss'), w.server.url);
    const tokens = await (await fetch(`${w.server.url}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: returned.searchParams.get('code'), client_id: client.client_id, redirect_uri: callback, code_verifier: verifier }) })).json();
    assert.equal(tokens.scope, 'site:read site:write');
    assert.equal((await tool(w.server, tokens.access_token, 'get_site')).data.name, 'Larkfield Energy Audits');
    assert.equal((await tool(w.server, tokens.access_token, 'publish', { version: 1 })).status, 403);

    // Another website cannot show the sign-in page inside its own (to trick a click).
    const other = await context.newPage();
    await other.goto(`${assistant.origin}/callback`);
    await other.evaluate((src) => new Promise((resolve) => { const f = document.createElement('iframe'); f.src = src; f.onload = resolve; f.onerror = resolve; document.body.append(f); setTimeout(resolve, 3000); }), url.href);
    const framed = other.frames().find((f) => f !== other.mainFrame());
    const text = framed ? await framed.evaluate(() => document.body?.innerText || '').catch(() => '') : '';
    assert.equal(/sign-in code/i.test(text), false, 'the framed copy is blocked');
    assert.deepEqual(outside, [], 'no request left this machine');
  } finally { await browser.close(); await w.close(); await assistant.close(); }
});

test('content that never passed the door (written straight into the store) still runs no script', { skip, timeout: 180000 }, async () => {
  // The tools refuse all of this. Here it is put into the store by hand, as a
  // fault in the tools would, to see what the second lock (the generator) does.
  const w = await world();
  const browser = await chromium.launch();
  const store = w.stores.north;
  const who = { account: 'acct-north', assistant: { name: 'written by hand' } };
  const HIT = 'window.pwned=(window.pwned||0)+1';
  const cases = [
    ['a script element in a page\'s text', 'content/pages/about.md', (t) => t.replace('## How we work', `<script>${HIT}</script>\n\n## How we work`)],
    ['an image with an error handler', 'content/pages/about.md', (t) => t.replace('## How we work', `<img src="x" onerror="${HIT}">\n\n## How we work`)],
    ['a loosely written tag', 'content/pages/about.md', (t) => t.replace('## How we work', `"><svg/onload=${HIT}>\n\n## How we work`)],
    ['a script address in a link', 'content/pages/about.md', (t) => t.replace('## How we work', `[click me](javascript:${HIT})\n\n## How we work`)],
    ['a quote that tries to leave an attribute', 'content/pages/about.md', (t) => t.replace('## How we work', `[click me](https://x.example/"onmouseover="${HIT}"style="position:fixed;inset:0)\n\n## How we work`)],
    ['a script in a headline', 'content/pages/about.md', (t) => t.replace('headline: Assessors who *sell no equipment*', `headline: "Assessors <script>${HIT}</script>"`)],
    ['a title that closes the title element', 'content/pages/about.md', (t) => t.replace('title: About Larkfield', `title: "About</title><script>${HIT}</script>"`)],
    ['a title that closes the schema data', 'content/pages/about.md', (t) => t.replace('title: About Larkfield', `title: "About </script><script>${HIT}</script>"`)],
    ['a phone number that is not one', 'site.json', (t) => t.replace('+44 113 496 0123', `\\"><script>${HIT}</script>`)],
    ['a home page headline with a handler', 'content/home.md', (t) => t.replace('headline: "Find out where your building *loses its energy*"', `headline: "Find <img src=x onerror=${HIT}> out"`)],
    ['a question with a script', 'content/pages/energy-audit.md', (t) => t.replace(/(\n {2}- q: )([^\n]+)/, `$1"Why? <script>${HIT}</script>"`)],
  ];
  const outcome = {};
  try {
    const context = await browser.newContext({ bypassCSP: true }); // the page's own security header is switched off: the markup alone must be safe
    for (const [label, file, edit] of cases) {
      const before = store.readText(1, file);
      const changed = edit(before);
      assert.notEqual(changed, before, `${label}: the hostile text was put in`);
      const rec = await store.commit({ base: store.head(), changes: [{ path: file, data: changed }], by: who, summary: label });
      const built = await buildVersion(store, rec.version);
      if (!built.ok) { outcome[label] = 'the generator refused to build it'; await store.restore({ to: 1, by: who }); continue; }
      try {
        const { url } = await w.server.publisher.preview('north', rec.version, built.outDir);
        for (const p of ['', 'about/', 'contact/', 'energy-audit/']) {
          const page = await context.newPage();
          let dialogs = 0;
          page.on('dialog', (d) => { dialogs += 1; d.dismiss(); });
          await page.goto(`${url}${p}`, { waitUntil: 'load' });
          // Give a handler every chance: move over, and click, every link in the main text.
          for (const link of await page.locator('main a').all()) await link.hover({ timeout: 500, force: true }).catch(() => {});
          await page.waitForTimeout(150);
          assert.equal(await page.evaluate(() => window.pwned || 0), 0, `${label}: script ran on /${p}`);
          assert.equal(dialogs, 0);
          assert.equal(await page.locator('[onerror], [onload], [onmouseover], [onclick]').count(), 0, `${label}: a handler attribute is on /${p}`);
          assert.equal(await page.locator('a[href^="javascript:" i]').count(), 0, `${label}: a script address is on /${p}`);
          await page.close();
        }
        outcome[label] = 'built; shown as text, nothing ran';
      } finally { cleanup(built.dir); }
      await store.restore({ to: 1, by: who });
    }
    assert.equal(Object.keys(outcome).length, cases.length);
  } finally { await browser.close(); await w.close(); }
});
