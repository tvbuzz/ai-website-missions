// The check promises to ask no host but its own server. A site whose form goes to a full
// address on its own host, with the cookie that recognises a returning visitor, asks that
// address as each page with a form loads. On this machine that address is the live site's,
// so the check must not let the browser send it there, and must not count the site's own
// form for an outside host. Tried through a stand-in proxy that every request leaving this
// machine would pass: the browser goes to it for any host but this machine's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scorePage } from '../check/score.js';
import { browserTests, copyOf, generatorCopy, minimal, sample, tmp } from './helpers.js';

const { chromium, skip, need } = browserTests();

// One replacement in a file of the copied generator, which must be there exactly once.
const swap = (text, find, put) => { assert.equal(text.split(find).length, 2, `the line to change is there once: ${find}`); return text.replace(find, () => put); };

// A proxy that writes down every host the browser asks it for and answers none of them.
async function sentinel() {
  const asked = [];
  const server = http.createServer((req, res) => { asked.push(`${req.method} ${req.url}`); res.writeHead(502).end(); });
  server.on('connect', (req, socket) => { asked.push(`CONNECT ${req.url}`); socket.destroy(); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}

// The check, run without blocking this process, so that the proxy can take what comes.
const run = (args, env) => new Promise((done) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 240000);
  child.on('close', (status) => { clearTimeout(timer); done({ status, stdout, stderr }); });
});

test('the check passes a sound site whose form goes to a full address on its own host, cookie on, and the browser asks no host but this machine', { skip }, async () => {
  need();
  const site = copyOf(minimal, (edit) => edit('site.json', (s) => { s.forms.action = `${s.origin}/api/lead`; s.forms.visitor_cookie = true; }));
  // The same check, with its browser told to go through the stand-in proxy for any host but this machine.
  const checker = generatorCopy((edit) => edit('bin/check.js', (text) => swap(text, 'const browser = await chromium.launch();', 'const browser = await chromium.launch({ proxy: { server: process.env.CHECK_TEST_PROXY, bypass: "127.0.0.1" } });')));
  const proxy = await sentinel();
  try {
    const out = await run([path.join(checker, 'bin', 'check.js'), site, '--out', tmp('own-host')], { CHECK_TEST_PROXY: proxy.url });
    assert.deepEqual(proxy.asked, [], 'the browser sent these to the proxy, so towards the live site');
    assert.doesNotMatch(out.stdout, /asked for an outside host/);
    assert.match(out.stdout, /Lead form: the send from a browser is not tried, since the form's address is a full one/);
    assert.match(out.stdout, /Returning visitor: what a page with a form asks of the form's address as it loads is not tried, since the address is a full one on the site's own host\s+\| pass\s+\| held back on \/contact\/: GET https:\/\/tidewater\.example\/api\/lead/);
    assert.match(out.stdout, /## Result: pass/);
    assert.equal(out.status, 0, out.stdout.slice(-800) + out.stderr.slice(-600));
  } finally {
    await proxy.close();
  }
});


test('only the form\'s own address is held back: anything else a page asks of the site\'s live host still counts as an outside host', { skip }, async () => {
  need();
  const site = copyOf(minimal, (edit) => edit('site.json', (s) => { s.forms.action = `${s.origin}/api/lead`; s.forms.visitor_cookie = true; }));
  const b = await buildSite({ siteDir: site, outDir: tmp('own-host-score'), quiet: true });
  const contact = path.join(b.pub, 'contact', 'index.html');
  // A script of the site's own that asks another address on the live host, which the page's rules allow.
  fs.writeFileSync(path.join(b.pub, 'assets', 'far.js'), "fetch('https://tidewater.example/elsewhere').catch(() => {});\n");
  fs.writeFileSync(contact, fs.readFileSync(contact, 'utf8').replace('</head>', '<script src="/assets/far.js" defer></script></head>'));
  const form = new URL(b.site.forms.action);
  const holdBack = (u) => u.origin === form.origin && u.pathname === form.pathname;
  const server = await startServer({ dir: b.out });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    const s = await scorePage(context, `${server.url}/contact/`, { holdBack });
    assert.deepEqual(s.heldBack, ['GET https://tidewater.example/api/lead']);
    assert.deepEqual(s.thirdPartyHosts, ['tidewater.example']);
    // A page with no form and no such script asks nothing of it.
    const about = await scorePage(context, `${server.url}/about/`, { holdBack });
    assert.deepEqual([about.heldBack, about.thirdPartyHosts], [[], []]);
  } finally {
    await browser.close();
    await server.close();
  }
});


// The consent gate's visits (the check's section 7) open the home page with no choice made.
// On a site with analytics tags that serves only places with no consent rule, the cookie on,
// and a form on the home page sent to a full address on the site's own host, the home page
// asks that address as it loads. It is the same request that the page passes hold back: the
// gate's visits hold it back too, and name it, and do not count it as an outside request.
const gated = (consent) => copyOf(sample, (edit) => edit('site.json', (s) => {
  s.forms.action = `${s.origin}/api/lead`;
  s.forms.visitor_cookie = true;
  s.serves = { ...s.serves, only_places_without_consent_rule: true };
  s.analytics.consent = consent;
}));
const proxied = (text) => swap(text, 'const browser = await chromium.launch();', 'const browser = await chromium.launch({ proxy: { server: process.env.CHECK_TEST_PROXY, bypass: "127.0.0.1" } });');

for (const consent of ['ask_in_europe', 'ask_everyone']) {
  test(`the consent gate holds back the home page's own full form address and passes a sound site (tags asked "${consent}")`, { skip }, async () => {
    need();
    const site = gated(consent);
    const checker = generatorCopy((edit) => edit('bin/check.js', proxied));
    const proxy = await sentinel();
    try {
      const out = await run([path.join(checker, 'bin', 'check.js'), site, '--out', tmp('gate-own-host')], { CHECK_TEST_PROXY: proxy.url });
      assert.deepEqual(proxy.asked, [], 'the browser sent these to the proxy, so towards the live site');
      assert.match(out.stdout, /Consent gate: in Europe nothing loads until the visitor accepts, then the tag loads and the choice is remembered\s+\| pass\s+\| 0 outside requests before the choice/);
      assert.match(out.stdout, new RegExp(`Consent gate: outside Europe the tag loads unless declined \\(the setting is "${consent}"\\)\\s+\\| pass`));
      assert.match(out.stdout, /Consent gate: what the home page asks of the form's address as it loads is not tried, since the address is a full one on the site's own host; it is not counted as an outside request\s+\| pass\s+\| held back in Europe: GET https:\/\/larkfield\.example\/api\/lead; outside Europe: GET https:\/\/larkfield\.example\/api\/lead/);
      assert.match(out.stdout, /## Result: pass/);
      assert.equal(out.status, 0, out.stdout.slice(-800) + out.stderr.slice(-600));
    } finally {
      await proxy.close();
    }
  });

  test(`the consent gate still counts anything else the home page asks of the site's live host (tags asked "${consent}")`, { skip }, async () => {
    need();
    const site = gated(consent);
    // Each gate visit, before any choice, also asks another address on the live host from the page.
    const checker = generatorCopy((edit) => edit('bin/check.js', (text) => swap(proxied(text),
      "await p.goto(server.url + '/', { waitUntil: 'load' });",
      "await p.goto(server.url + '/', { waitUntil: 'load' }); await p.evaluate(() => fetch('https://larkfield.example/elsewhere').catch(() => {}));")));
    const proxy = await sentinel();
    try {
      const out = await run([path.join(checker, 'bin', 'check.js'), site, '--out', tmp('gate-elsewhere')], { CHECK_TEST_PROXY: proxy.url });
      assert.deepEqual(proxy.asked, [], 'the browser sent these to the proxy, so towards the live site');
      assert.match(out.stdout, /Consent gate: in Europe nothing loads until the visitor accepts, then the tag loads and the choice is remembered\s+\| MISS\s+\| 1 outside requests before the choice/);
      assert.match(out.stdout, /Consent gate: a Global Privacy Control signal blocks the tag without asking\s+\| MISS/);
      if (consent === 'ask_everyone') assert.match(out.stdout, /Consent gate: outside Europe the tag loads unless declined \(the setting is "ask_everyone"\)\s+\| MISS/);
      assert.doesNotMatch(out.stdout, /held back[^|]*elsewhere/);
      assert.equal(out.status, 1, out.stdout.slice(-800) + out.stderr.slice(-600));
    } finally {
      await proxy.close();
    }
  });
}
