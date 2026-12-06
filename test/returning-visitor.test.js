// The page's side of the cookie that recognises a returning visitor: the greeting of a form,
// "Not you?", and what a shared computer shows afterwards. Tried on built sites, in a real
// browser, against this repository's stand-in for the host (check/server.js), which runs the
// built form function. Every name and address below is made up.
//
// Who is greeted at all goes by the visitor's choice: on a site with a consent gate only a
// visitor who accepted there (visitors-no.test.js holds that rule, and the one for the cookie
// itself). So the visitor of these tests has accepted, unless a test says otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { greets, greeting, returningScript, FORGOTTEN_KEY } from '../core/foundation/forms/returning.js';
import { MARKS } from '../core/foundation/rules.js';
import { S } from '../core/foundation/strings.js';
import { VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { leadForm } from '../core/foundation/forms/lead-form.js';
import { built, browserTests, copyOf, generatorCopy, minimal, read, root, sample, tmp, tree } from './helpers.js';

const build = (siteDir) => buildSite({ siteDir, outDir: tmp('returning'), quiet: true });
const asking = (from, more) => copyOf(from, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = true; more?.(site); }));
const formOf = (html) => /<form[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/.exec(html)?.[0] || '';
const scriptsOf = (html) => [...html.matchAll(/<script[^>]* src="([^"]+)"/g)].map((m) => m[1].replace(/\.[0-9a-f]{8}\.js$/, '.js'));
const pagesWithForm = (b) => b.manifest.pages.filter((p) => p.forms);

// ---------------------------------------------------------------------------
// What a build writes
// ---------------------------------------------------------------------------

test('a site as it comes holds not a letter of it: no line in a form, no script, no style, and the same files as a site that says no', async () => {
  for (const from of [sample, minimal]) {
    const b = await built(from);
    const files = Object.keys(tree(b.pub));
    assert.deepEqual(files.filter((f) => /returning/.test(f)), [], 'a file for the greeting was written');
    for (const p of b.manifest.pages) {
      const html = read(b, p.file);
      assert.ok(!/lead-form__known|lead-form__forget|name="forget"|<noscript/.test(html), `${p.path} carries a line of the greeting`);
      assert.ok(!scriptsOf(html).some((s) => /returning/.test(s)), `${p.path} loads the greeting's script`);
      if (p.forms) assert.deepEqual(scriptsOf(html).map((s) => path.basename(s)), [...(b.site.tags.length ? ['consent.js'] : []), 'forms.js'], `${p.path} loads other scripts than before`);
    }
    // Saying no in so many words builds the same site, file for file.
    const refusing = await build(copyOf(from, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = false; })));
    assert.deepEqual(tree(refusing.pub), tree(b.pub));
  }
});

test('the form of a site as it comes is, letter for letter, the form that was written before the greeting came', () => {
  const site = { origin: 'https://a.example', leadOffers: [{ key: 'guide', kind: 'download', button: 'Send me the guide', thanks: '/thanks/guide/' }], forms: { action: '/api/lead', thanks: '/thanks/', privacyNote: 'We use your details to reply to you.' }, urls: { privacyPath: '/privacy/' } };
  const forms = (of) => [
    String(leadForm({ site: of, page: { path: '/guide/' } }, { offers: ['guide'] })),
    String(leadForm({ site: { ...of, forms: { ...of.forms, privacyNote: '' } }, page: { path: '/contact/' } }, { enquiry: true, button: 'Write to us' })),
  ];
  // The fingerprint of these two forms as the commit before this change wrote them (cbb888c).
  assert.equal(createHash('sha256').update(JSON.stringify(forms(site))).digest('hex'), '83400443828cbfbe3201feb7595297e7f53ce365b85ba73ab0ba44d9cf15aa32');
  // With the cookie asked for, the same two forms with two things more and nothing else: the
  // field that tells the function of the visitor's choice, after the form's other hidden fields,
  // and the greeting's lines, after the last line of the fields.
  const tells = (word) => `\n<input type="hidden" name="consent" value="${word}">`;
  const without = (f, word) => { assert.equal(f.split(tells(word)).length, 2, 'the field is there once'); return f.replace(tells(word), '').replace(`\n${greeting()}\n</div>`, '\n</div>'); };
  // A site with no consent gate, and one set as serving no place with a consent rule, do not wait for a yes: the field comes with their word.
  for (const campaignTags of ['none', 'unasked']) {
    const asked = forms({ ...site, campaignTags, forms: { ...site.forms, visitorCookie: true } });
    assert.deepEqual(asked.map((f) => without(f, 'unasked')), forms(site));
    assert.ok(asked.every((f) => f.includes(String(greeting()))));
  }
  // A site as it comes, with a gate, waits for the visitor's yes: the field comes empty.
  const waiting = forms({ ...site, campaignTags: 'after_yes', forms: { ...site.forms, visitorCookie: true } });
  assert.deepEqual(waiting.map((f) => without(f, '')), forms(site));
  // And a site set as serving no place with a consent rule tells of the choice also where it asks for no cookie.
  const unasked = forms({ ...site, campaignTags: 'unasked' });
  assert.deepEqual(unasked.map((f) => { assert.equal(f.split(tells('unasked')).length, 2); return f.replace(tells('unasked'), ''); }), forms(site));
});

test('a site that asks for the cookie: every form carries the greeting, hidden, and a plain button for scripts off, both after the form\'s own button', async () => {
  const b = await build(asking(sample));
  assert.ok(pagesWithForm(b).length > 3, 'the sample has several pages with a form');
  for (const p of b.manifest.pages) {
    const html = read(b, p.file);
    const scripts = scriptsOf(html).map((s) => path.basename(s));
    if (!p.forms) {
      assert.ok(!/lead-form__known|name="forget"/.test(html.replace(/<style[\s\S]*?<\/style>/g, '')) && !scripts.includes('returning.js'), `${p.path} has no form, and still carries the greeting or its script`);
      continue;
    }
    assert.deepEqual(scripts, ['consent.js', 'forms.js', 'returning.js'], `${p.path}: the gate first, then the form's script, then the greeting's`);
    const form = formOf(html);
    assert.match(form, /<p class="lead-form__known" hidden>Welcome back\. A form was sent from this browser before\. <button class="lead-form__forget" type="button">Not you\?<\/button><\/p>/);
    assert.match(form, /<noscript><p class="lead-form__note">On a shared computer\? <button class="lead-form__forget" type="submit" name="forget" value="1" formnovalidate>Forget this browser<\/button><\/p><\/noscript>/);
    // The sample has a consent gate, so its forms wait for the visitor's yes: the field that tells of the choice comes empty.
    assert.equal(form.split('<input type="hidden" name="consent" value="">').length, 2, `${p.path}: the field for the visitor's choice`);
    // The Enter key in a field presses the first button of a form that sends it: that must stay the form's own.
    const sends = [...form.matchAll(/<button[^>]*type="submit"[^>]*>/g)].map((m) => m[0]);
    assert.ok(sends.length === 2 && !/name="forget"/.test(sends[0]) && /name="forget"/.test(sends[1]), `${p.path}: the form's own button comes first`);
    // The greeting keeps its place while hidden, so the form does not move when it appears.
    assert.match(html, /\.lead-form__known\[hidden\]\{display:flex!important;visibility:hidden\}/);
  }
  const served = read(b, fs.readdirSync(path.join(b.pub, 'assets')).filter((f) => /^returning\.[0-9a-f]{8}\.js$/.test(f)).map((f) => `assets/${f}`)[0]);
  assert.equal(served, returningScript({ waits: true, tags: true }), 'the file is the script as returning.js writes it for a site that waits for the visitor\'s yes and keeps campaign tags');
  assert.notEqual(served, returningScript(), 'and not the one of a site that does neither');
  assert.ok(served.includes(JSON.stringify(S.forgotten)) && served.includes(JSON.stringify(FORGOTTEN_KEY)));
  assert.equal(String(greeting()), formOf(read(b, 'contact/index.html')).match(/<p class="lead-form__known"[\s\S]*<\/noscript>/)[0]);
});

test('a site that asks for the cookie carries no mark that the list of marks does not hold', async () => {
  const b = await build(asking(sample));
  const seen = new Set();
  for (const p of b.manifest.pages) {
    const markup = read(b, p.file).replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    for (const tag of markup.match(/<[a-z][^>]*>/g) || []) for (const m of tag.match(/\sdata-[a-z][a-z0-9-]*/g) || []) seen.add(m.trim());
  }
  assert.deepEqual([...seen].filter((m) => !Object.keys(MARKS.marks).includes(m)), []);
});

test('a site whose form goes to another host gets none of it, though it asks: that host never sets the cookie', async () => {
  const away = await build(asking(sample, (site) => { site.forms.action = 'https://forms.example/lead'; }));
  assert.equal(greets(away.site), false);
  assert.deepEqual(Object.keys(tree(away.pub)).filter((f) => /returning/.test(f)), []);
  for (const p of pagesWithForm(away)) assert.ok(!/lead-form__known|name="forget"/.test(read(away, p.file)), p.path);
  // The site's own host, written in full, is the site's own host.
  const own = await build(asking(sample, (site) => { site.forms.action = `${site.origin}/api/lead`; }));
  assert.equal(greets(own.site), true);
  assert.match(formOf(read(own, 'contact/index.html')), /lead-form__known/);
  assert.equal(greets({ origin: 'https://a.example', forms: { visitorCookie: false, action: '/api/lead' } }), false);
  assert.equal(greets({ origin: 'https://a.example', forms: { visitorCookie: 'on', action: '/api/lead' } }), false, 'only the build\'s own yes counts');
  assert.equal(greets({ origin: 'https://a.example', forms: { visitorCookie: true, action: '//forms.example/lead' } }), false, 'an address that starts with two strokes names another host');
  assert.equal(greets({ origin: 'https://a.example', forms: { visitorCookie: true, action: '' } }), false);
  assert.equal(greets({ origin: 'https://a.example', forms: { visitorCookie: true, action: '/api/lead' } }), true);
});

// ---------------------------------------------------------------------------
// In a browser
// ---------------------------------------------------------------------------

const browser = browserTests();
const ADDRESS = '/api/lead';

// What a person sees of one form: the greeting, the fields, the line that says how a sending went.
const shows = (page, nth = 0) => page.evaluate((n) => {
  const form = document.querySelectorAll('form[data-lead-form]')[n];
  const seen = (el) => Boolean(el) && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const status = form.querySelector('[data-form-status]');
  return {
    greeting: seen(form.querySelector('.lead-form__known')),
    ink: getComputedStyle(form.elements.name).color !== 'rgba(0, 0, 0, 0)', // whether the words in a field are seen
    name: form.elements.name.value,
    email: form.elements.email.value,
    message: form.elements.message ? form.elements.message.value : '',
    fields: seen(form.querySelector('[data-form-fields]')),
    status: seen(status) ? status.textContent : '',
    left: seen(status) ? '' : status.textContent, // words left in the line while it is hidden
    ready: !form.querySelector('button[type="submit"]').disabled,
  };
}, nth);
const asCame = { greeting: false, ink: true, name: '', email: '', message: '', fields: true, status: '', left: '', ready: true };
// Waits until a form shows what is expected, and says what it shows if it never does.
const settles = async (page, expected, message, nth = 0) => {
  let seen = null;
  for (let i = 0; i < 100; i += 1) {
    seen = await shows(page, nth);
    try { assert.deepEqual(seen, expected); return; } catch { await page.waitForTimeout(50); }
  }
  assert.deepEqual(seen, expected, message);
};
const mark = (page) => page.evaluate((key) => localStorage.getItem(key), FORGOTTEN_KEY);

// One browser on one site. `asked` lists what was asked of the form's address, by whom ever.
// `choice` is what the visitor chose in the consent gate on an earlier visit ("yes" unless a
// test says otherwise, null for no choice); `word` is what the earlier form told the function
// of it ("unasked" on a site that does not wait for a yes).
async function visitor(chrome, server, { zone = 'America/New_York', choice = 'yes', word = 'yes', gpc = false, noStorage = false, early = false, scripts = true, calm = false, block } = {}) {
  const context = await chrome.newContext({
    viewport: { width: 1366, height: 900 }, timezoneId: zone, javaScriptEnabled: scripts, reducedMotion: calm ? 'reduce' : 'no-preference',
    ...(choice ? { storageState: { cookies: [], origins: [{ origin: server.url, localStorage: [{ name: 'consent', value: choice }] }] } } : {}),
  });
  await context.addInitScript(({ gpc: sendsGpc, noStorage: refuses, early: fillsEarly }) => {
    if (sendsGpc) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true });
    if (refuses) Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('This browser keeps nothing for a site', 'SecurityError'); } });
    // The name that a person saw in the name field of the first form, in each of the first pictures
    // the browser drew of a page (__drawn), and what the field held then, seen or not (__held).
    const inked = (field) => getComputedStyle(field).color !== 'rgba(0, 0, 0, 0)';
    window.__drawn = [];
    window.__held = [];
    const look = () => {
      const field = document.querySelector('form[data-lead-form]')?.elements.name;
      window.__held.push(field ? field.value : null);
      window.__drawn.push(field && inked(field) ? field.value : null);
      if (window.__drawn.length < 60) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    // Another make of browser: it puts a name back into the field while it reads a page that Back or Reload loads anew.
    if (fillsEarly && performance.getEntriesByType('navigation')[0]?.type !== 'navigate') {
      new MutationObserver((changes, watch) => {
        const field = document.querySelector('form[data-lead-form] input[name="name"]');
        if (field) { field.value = 'Ada Example'; watch.disconnect(); }
      }).observe(document, { childList: true, subtree: true });
    }
    // What the field held when the page's own scripts had run, before the page was shown.
    window.__atReady = null;
    window.__seenAtReady = null;
    document.addEventListener('DOMContentLoaded', () => {
      const field = document.querySelector('form[data-lead-form]')?.elements.name;
      window.__atReady = field ? field.value : null;
      window.__seenAtReady = field ? inked(field) : null;
    });
    // What the page showed when the browser first drew it after bringing it back as it was.
    window.__back = null;
    window.addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      requestAnimationFrame(() => {
        const form = document.querySelector('form[data-lead-form]');
        const note = form && form.querySelector('.lead-form__known');
        const field = form && form.elements.name;
        window.__back = { greeting: Boolean(note) && getComputedStyle(note).visibility === 'visible', name: field && inked(field) ? field.value : '' };
      });
    });
  }, { gpc, noStorage, early });
  // The sample's counting tag lives on another host: answered here with an empty script.
  await context.route((u) => u.origin !== server.url, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  if (block) await context.route(block, (r) => r.abort());
  const asked = [];
  const errors = [];
  context.on('request', (r) => { if (new URL(r.url()).pathname === ADDRESS) asked.push(r.method()); });
  const open = async () => {
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    return page;
  };
  const v = {
    context, asked, errors, open,
    cookie: async () => (await context.cookies()).find((c) => c.name === VISITOR_COOKIE),
    // Opens an address and waits until the page's scripts have had the function's answer, where they ask.
    lands: async (page, to, { asks = true } = {}) => {
      const answer = asks ? page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'GET') : null;
      await page.goto(server.url + to);
      if (answer) { await answer; await page.waitForTimeout(150); } else await page.waitForTimeout(350);
    },
    // A form was sent from this browser on an earlier visit: the browser holds the cookie.
    sentBefore: async () => {
      const page = await open();
      await page.goto(`${server.url}/privacy/`);
      const said = await page.evaluate(async ({ address, told }) => (await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Example', email: 'ada@visitor.example', page: '/contact/', offers: [], elapsed_ms: 4000, consent: told }) })).json(), { address: ADDRESS, told: word });
      assert.equal(said.ok, true, 'the earlier form was kept');
      assert.ok(await v.cookie(), 'and the browser took the cookie');
      await page.close();
      asked.length = 0;
    },
    fills: async (page, { name = 'Ada Example', email = 'ada@visitor.example', message = '' } = {}) => {
      const form = page.locator('form[data-lead-form]').first();
      await form.locator('input[name="name"]').fill(name);
      await form.locator('input[name="email"]').fill(email);
      if (await form.locator('textarea[name="message"]').count()) await form.locator('textarea[name="message"]').fill(message);
    },
    notYou: async (page) => {
      const done = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'DELETE');
      await page.locator('form[data-lead-form] .lead-form__forget').first().click();
      await done;
      await page.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
    },
    // Presses Back. Says whether the browser brought the page back as it was.
    back: async (page, pathname) => {
      await page.evaluate(() => { history.back(); }).catch(() => {});
      await page.waitForFunction((p) => location.pathname === p && document.readyState === 'complete', pathname, { timeout: 8000 });
      await page.waitForTimeout(400);
      return page.evaluate(() => window.__back !== null);
    },
    close: () => context.close(),
  };
  return v;
}

test('a returning visitor, "Not you?" and a shared computer, in a real browser', { skip: browser.skip }, async (t) => {
  browser.need();
  const b = await build(asking(sample));
  const server = await startServer({ dir: b.out });
  // The same site, set as serving no place with a consent rule: it greets without a yes. A
  // browser that keeps nothing for a site holds a yes no longer than the page it was given on,
  // so what such a browser shows of an earlier visitor is tried on this site.
  const open = await build(asking(sample, (site) => { site.serves = { only_places_without_consent_rule: true }; }));
  const serverOpen = await startServer({ dir: open.out });
  const chrome = await browser.chromium.launch();
  // Only the full browser brings a page back as it was, and only when it is not told otherwise.
  // Where it is missing, the tests that need it fail by name, like every test that needs a browser.
  let whole = null;
  try { whole = await browser.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] }); } catch { /* said by the tests that need it */ }
  t.after(async () => { await chrome.close(); await whole?.close(); await server.close(); await serverOpen.close(); });
  const WHOLE = Symbol('the full browser');
  const cases = [];
  // errorsOk: the errors that the test itself causes, like an address it has cut off.
  const it = (name, fn, { using = chrome, errorsOk = null } = {}) => cases.push(t.test(name, async () => {
    if (using === WHOLE) assert.ok(whole, 'Playwright\'s full Chromium is not installed, and only it brings a page back as it was, so that half of the shared computer is untested. Install it, or set SKIP_BROWSER_TESTS=1 to leave the browser tests out on purpose.');
    const opened = [];
    const come = async ({ asksNobody = false, ...options } = {}) => {
      const onOpen = asksNobody || (options.noStorage === true && asksNobody !== null);
      const v = await visitor(using === WHOLE ? whole : using, onOpen ? serverOpen : server, onOpen ? { choice: null, word: 'unasked', ...options } : options);
      opened.push(v);
      return v;
    };
    try {
      await fn(come);
      for (const v of opened) assert.deepEqual(v.errors.filter((e) => !errorsOk?.test(e)), [], 'a page reported an error');
    } finally { for (const v of opened) await v.close(); }
  }));

  it('the whole path: a first visit, a form sent by hand, the return, "Not you?", and the return after it', async (come) => {
    const v = await come();
    const page = await v.open();
    await v.lands(page, '/contact/');
    assert.deepEqual(await shows(page), asCame, 'a first visit is not greeted');
    assert.equal(await v.cookie(), undefined);
    const kept = server.leads.length;
    await v.fills(page, { name: 'Dee First', email: 'dee@visitor.example', message: 'About our building on Mill Lane.' });
    await page.waitForTimeout(1600); // a form filled faster than a person types is refused
    await page.locator('form[data-lead-form] button[type="submit"]').first().click();
    await page.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
    assert.equal((await shows(page)).status, S.formSuccess);
    assert.equal(server.leads.length, kept + 1);
    assert.ok(await v.cookie(), 'the function gave the browser the cookie with the form it kept');
    // The function is asked anew once the form is kept: the line is ready under the thank-you, which hides it with the fields.
    await page.waitForFunction(() => document.querySelector('form[data-lead-form] .lead-form__known').hidden === false);
    assert.deepEqual(await shows(page), { ...asCame, fields: false, status: S.formSuccess, ready: false }, 'a form that was sent holds nothing of its sender, and says thank you');

    await v.lands(page, '/contact/');
    assert.deepEqual(await shows(page), { ...asCame, greeting: true }, 'on the return the form says that it knows this browser, and holds nothing of what was sent');
    assert.equal(await page.locator('form[data-lead-form] .lead-form__known').first().textContent(), `${S.knownVisitor} ${S.notYou}`);
    // The greeting had its place before the answer came: the form did not move.
    const moved = await page.evaluate(() => new Promise((done) => { let sum = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) sum += e.value; }).observe({ type: 'layout-shift', buffered: true }); setTimeout(() => done(sum), 150); }));
    assert.equal(moved, 0, 'the page moved when the greeting appeared');

    v.asked.length = 0;
    await v.notYou(page);
    assert.deepEqual(v.asked, ['DELETE'], 'the function was asked to forget this browser');
    assert.equal(await v.cookie(), undefined, 'and the browser dropped the cookie');
    assert.deepEqual(await shows(page), { ...asCame, status: S.forgotten });
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-form-status')), true, 'the line that says so is where a screen reader now is');
    assert.deepEqual(await page.evaluate((address) => fetch(address).then((r) => r.json()), ADDRESS), { ok: true, known: false });

    v.asked.length = 0;
    await v.lands(page, '/contact/');
    assert.deepEqual(await shows(page), asCame, 'the next return is a first visit again');
    assert.deepEqual(v.asked, ['GET'], 'and the function is asked once, as on any visit');
    // A form sent now is a new visitor's, not tied to the one before.
    await v.fills(page, { name: 'Eli Second', email: 'eli@visitor.example' });
    await page.waitForTimeout(1600);
    await page.locator('form[data-lead-form] button[type="submit"]').first().click();
    await page.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
    const [first, second] = [server.leads.find((l) => l.email === 'dee@visitor.example'), server.leads.find((l) => l.email === 'eli@visitor.example')];
    assert.ok(first.visitor && second.visitor && first.visitor !== second.visitor, 'the two forms carry different visitor numbers');
  });

  it('in the tab it is pressed in: what the earlier visitor had typed is gone from every field, and so is a thank-you', async (come) => {
    const v = await come();
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example', message: 'Half a message, never sent.' });
    assert.deepEqual(await shows(page), { ...asCame, greeting: true, name: 'Ada Example', email: 'ada@visitor.example', message: 'Half a message, never sent.' });
    await v.notYou(page);
    assert.deepEqual(await shows(page), { ...asCame, status: S.forgotten });
    const first = await mark(page);
    assert.match(first, /^\d{6,}$/, 'the press left a mark for this browser\'s other pages: a random number');
    assert.equal(await page.evaluate(() => history.state.leadForgotten), first, 'and this page goes by it');

    // The next person writes on this very page, follows a link to a place in it, reads another page and comes back: their words stay.
    await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example', message: 'A new message.' });
    await page.locator('a.skip').first().evaluate((a) => a.click());
    await page.waitForFunction(() => location.hash === '#main');
    await page.locator('a[href="/about/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/about/');
    assert.equal(await v.back(page, '/contact/'), false, 'this browser loads the page anew');
    assert.deepEqual(await shows(page), { ...asCame, name: 'Ben Sample', email: 'ben@visitor.example', message: 'A new message.' });
    // A page that a link opens notes the mark at once: it asks the function once, like on any visit.
    v.asked.length = 0;
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await page.locator('a[href="/about/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/about/');
    await page.locator('a[href="/energy-audit/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/energy-audit/');
    await answered;
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.waitForTimeout(300);
    assert.deepEqual(v.asked, ['GET']);
    assert.equal(await page.evaluate(() => history.state.leadForgotten), first);
    // A second press leaves another mark: a page that went by the first one cannot take it for its own.
    await v.sentBefore();
    await v.lands(page, '/contact/');
    await v.notYou(page);
    assert.notEqual(await mark(page), first);
  });

  it('in another tab: a page that stands open there empties itself at once, a half-written form and a thank-you alike', async (come) => {
    const v = await come();
    await v.sentBefore();
    const [here, half, sent] = [await v.open(), await v.open(), await v.open()];
    await v.lands(half, '/energy-audit/');
    await v.fills(half, { name: 'Ada Example', email: 'ada@visitor.example' });
    await v.lands(sent, '/contact/');
    await v.fills(sent);
    await sent.waitForTimeout(1600);
    await sent.locator('form[data-lead-form] button[type="submit"]').first().click();
    await sent.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
    assert.equal((await shows(half)).greeting, true);
    assert.equal((await shows(half)).name, 'Ada Example');
    assert.deepEqual(await shows(sent), { ...asCame, fields: false, status: S.formSuccess, ready: false }, 'a form that was sent holds nothing of its sender, and says thank you');

    await v.lands(here, '/retrofit-plan/');
    assert.equal((await shows(here)).greeting, true);
    await half.evaluate(() => { window.__stayed = true; });
    await v.notYou(here);
    await settles(half, asCame, 'the half-written form in the other tab');
    await settles(sent, asCame, 'the thank-you in the third tab, and not a word left in its hidden line');
    assert.equal(await half.evaluate(() => window.__stayed), true, 'and it was not loaded anew to get there');
    // A browser whose storage is emptied has lost the mark: a page cannot tell, and empties itself.
    await v.fills(half, { name: 'Ben Sample', email: 'ben@visitor.example' });
    await here.evaluate(() => localStorage.clear());
    await settles(half, asCame, 'after the storage was emptied');
  });

  it('an answer that was on its way when the browser was forgotten greets nobody', async (come) => {
    const v = await come();
    await v.sentBefore();
    const [here, slow] = [await v.open(), await v.open()];
    await v.lands(here, '/contact/');
    // The other tab's first question is held back, and answered late with the yes that was true when it was asked.
    let release = null;
    let held = 0;
    await slow.route((u) => u.pathname === ADDRESS, async (r) => {
      held += 1;
      if (held > 1) return r.fallback();
      await new Promise((go) => { release = go; });
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"known":true}' });
    });
    await slow.goto(`${server.url}/energy-audit/`);
    await slow.waitForFunction(() => document.readyState === 'complete');
    await v.fills(slow, { name: 'Ada Example', email: 'ada@visitor.example' });
    await v.notYou(here);
    await settles(slow, asCame, 'the other tab is emptied');
    release();
    await slow.waitForTimeout(400);
    assert.deepEqual(await shows(slow), asCame, 'the late yes greeted the next person');
    assert.ok(held >= 2, 'and the function was asked anew after the forgetting');

    // The same in the tab that is pressed in: it had asked a moment before the press, and the yes comes after it.
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/');
    assert.equal((await shows(page)).greeting, true);
    let late = null;
    await page.route((u) => u.pathname === ADDRESS, async (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      await new Promise((go) => { late = go; });
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"known":true}' });
    });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // looked at again: it asks
    await page.waitForFunction(() => true);
    for (let i = 0; i < 100 && !late; i += 1) await page.waitForTimeout(20);
    assert.ok(late, 'the page asked when it was looked at again');
    await v.notYou(page);
    late();
    await page.waitForTimeout(400);
    assert.deepEqual(await shows(page), { ...asCame, status: S.forgotten });
  });

  it('after Back, the page loaded anew: the browser fills the fields in again, and the page empties them; a later visitor\'s own words stay', async (come) => {
    const v = await come();
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/energy-audit/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    // First without a press: the browser does bring the fields back, so the test below tests something.
    assert.equal(await v.back(page, '/energy-audit/'), false, 'this browser loads the page anew');
    assert.equal((await shows(page)).name, 'Ada Example', 'the browser fills in what was typed before');
    assert.ok((await page.evaluate(() => window.__drawn)).includes('Ada Example'), 'and this test sees it drawn');
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
    await v.notYou(page);
    // This browser fills the fields in again once it has read the page, and the script's second look comes when the
    // page is shown, after its pictures have loaded. They load slowly this time, so the browser draws the page between the two.
    const slowly = async (r) => { if (r.request().resourceType() !== 'image') return r.fallback(); await new Promise((go) => { setTimeout(go, 600); }); return r.fallback(); };
    await page.route((u) => u.origin === server.url, slowly);
    await v.back(page, '/energy-audit/');
    assert.deepEqual(await shows(page), asCame, 'the earlier visitor\'s name is not shown again, and what the next person types is seen');
    const pictures = await page.evaluate(() => ({ drawn: window.__drawn, held: window.__held }));
    assert.ok(pictures.held.includes('Ada Example'), 'the browser filled the name in again and drew the page before the script looked: this test tests something');
    assert.deepEqual([...new Set(pictures.drawn)].filter(Boolean), [], 'and in none of those pictures could the name be seen');
    await page.unroute((u) => u.origin === server.url, slowly);
    // The next person writes on that page, reads another, and comes back: their words are theirs.
    await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example' });
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    await v.back(page, '/energy-audit/');
    assert.deepEqual(await shows(page), { ...asCame, name: 'Ben Sample', email: 'ben@visitor.example' });
    // "Not you?" is pressed once more, and then a form is sent from this browser again. The page that comes back
    // is emptied, since someone pressed, and asks the function anew after that: it greets the browser that is known now.
    await v.sentBefore();
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
    await v.notYou(page);
    await v.sentBefore();
    await v.back(page, '/energy-audit/');
    await settles(page, { ...asCame, greeting: true });
  });

  it('after Back, the page brought back as it was: no greeting and no earlier word in the first picture the browser draws', async (come) => {
    const v = await come();
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/energy-audit/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    assert.equal((await shows(page)).greeting, true);
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
    await v.notYou(page);
    assert.equal(await v.back(page, '/energy-audit/'), true, 'the browser brought the page back as it was');
    assert.deepEqual(await page.evaluate(() => window.__back), { greeting: false, name: '' }, 'what the first picture showed');
    assert.deepEqual(await shows(page), asCame);
    // The next person writes on that page, reads another, and comes back: their words are theirs.
    await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example' });
    await page.locator('a[href="/about/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/about/');
    assert.equal(await v.back(page, '/energy-audit/'), true);
    assert.deepEqual(await shows(page), { ...asCame, name: 'Ben Sample', email: 'ben@visitor.example' });
  }, { using: WHOLE });

  it('after Back with no press: a known visitor\'s page comes back with its greeting and its words, once the function has answered anew', async (come) => {
    const v = await come();
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/energy-audit/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    await page.locator('a[href="/about/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/about/');
    v.asked.length = 0;
    // The function answers slowly, so the first picture is drawn before its answer.
    await page.route((u) => u.pathname === ADDRESS, async (r) => { await new Promise((go) => { setTimeout(go, 300); }); return r.fallback(); });
    assert.equal(await v.back(page, '/energy-audit/'), true);
    assert.equal((await page.evaluate(() => window.__back)).greeting, false, 'a page that comes back shows no greeting before the function has answered');
    await settles(page, { ...asCame, greeting: true, name: 'Ada Example', email: 'ada@visitor.example' });
    assert.ok(v.asked.includes('GET'), 'the function was asked anew');
  }, { using: WHOLE });

  it('a page that was left before a form was sent comes back as it was, and greets: the function is asked anew', async (come) => {
    const v = await come();
    const page = await v.open();
    await v.lands(page, '/energy-audit/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    assert.equal((await shows(page)).greeting, false);
    await page.locator('a[href="/about/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/about/');
    // A form is kept meanwhile, sent from the page the visitor went to.
    assert.equal(await page.evaluate(async (address) => (await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Example', email: 'ada@visitor.example', page: '/about/', offers: [], elapsed_ms: 4000, consent: 'yes' }) })).json().then((j) => j.ok), ADDRESS), true);
    assert.equal(await v.back(page, '/energy-audit/'), true, 'the browser brought the page back as it was');
    await settles(page, { ...asCame, greeting: true, name: 'Ada Example', email: 'ada@visitor.example' });
  }, { using: WHOLE });

  it('a browser that fills the fields in while it reads the page: the script empties them when it runs, and does not wait for the page to be shown', async (come) => {
    for (const noStorage of [false, true]) {
      const v = await come({ early: true, noStorage });
      await v.sentBefore();
      const page = await v.open();
      await v.lands(page, '/energy-audit/');
      await page.locator('a[href="/contact/"]').first().click();
      await page.waitForURL((u) => u.pathname === '/contact/');
      await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
      // With no press, the words that such a browser puts back are the visitor's own, and stay.
      if (!noStorage) {
        await v.back(page, '/energy-audit/');
        assert.deepEqual(await page.evaluate(() => [window.__atReady, window.__seenAtReady]), ['Ada Example', true], 'this browser fills the name in before the script runs, and the visitor\'s own words are seen as soon as it has run');
        await settles(page, { ...asCame, greeting: true, name: 'Ada Example' });
        await page.locator('a[href="/contact/"]').first().click();
        await page.waitForURL((u) => u.pathname === '/contact/');
        await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
      }
      await v.notYou(page);
      await v.back(page, '/energy-audit/');
      assert.equal(await page.evaluate(() => window.__atReady), '', noStorage ? 'in a browser that keeps nothing for a site' : 'in a browser that keeps the mark');
      assert.deepEqual(await shows(page), asCame);
    }
  });

  it('should the script never come, a form stays usable: what is typed shows after three seconds, also for a visitor who asked for less motion', async (come) => {
    for (const calm of [false, true]) {
      const v = await come({ calm, block: /\/assets\/returning\.[0-9a-f]+\.js$/ });
      const page = await v.open();
      await page.goto(`${server.url}/contact/`);
      await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example' });
      assert.equal((await shows(page)).ink, false, 'nothing has looked at the fields yet');
      await page.waitForTimeout(3200);
      assert.deepEqual(await shows(page), { ...asCame, name: 'Ben Sample', email: 'ben@visitor.example' });
    }
  }, { errorsOk: /Failed to load resource|ERR_FAILED/ });

  it('on a page that a link opened, what is typed is seen at once, while its pictures still load', async (come) => {
    const v = await come();
    const page = await v.open();
    await page.route((u) => u.origin === server.url, async (r) => { if (r.request().resourceType() !== 'image') return r.fallback(); await new Promise((go) => { setTimeout(go, 1500); }); return r.fallback(); });
    await page.goto(`${server.url}/contact/`, { waitUntil: 'domcontentloaded' });
    await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example' });
    assert.deepEqual([await page.evaluate(() => document.readyState), (await shows(page)).ink], ['interactive', true]);
  });

  it('a browser that keeps nothing for a site: a page left open learns of it when it is looked at again, and empties itself', async (come) => {
    const v = await come({ noStorage: true });
    await v.sentBefore();
    const [here, there] = [await v.open(), await v.open()];
    await v.lands(there, '/energy-audit/');
    await v.fills(there, { name: 'Ada Example', email: 'ada@visitor.example' });
    await v.lands(here, '/contact/');
    await v.notYou(here);
    assert.deepEqual(await shows(here), { ...asCame, status: S.forgotten });
    assert.equal((await shows(there)).greeting, true, 'nothing told the other page');
    const answer = there.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await there.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // the tab is looked at again
    await answer;
    await settles(there, asCame);
  });

  it('a browser that keeps nothing for a site: a page that Back loads anew comes back empty, since nothing can show whose words it holds', async (come) => {
    const v = await come({ noStorage: true });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/energy-audit/');
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    await page.locator('a[href="/contact/"]').first().click();
    await page.waitForURL((u) => u.pathname === '/contact/');
    await page.locator('form[data-lead-form] .lead-form__known').first().waitFor({ state: 'visible' });
    await v.notYou(page);
    assert.equal(await v.back(page, '/energy-audit/'), false, 'this browser loads the page anew');
    assert.deepEqual(await shows(page), asCame, 'the earlier visitor\'s name is not shown again');
    assert.deepEqual([...new Set(await page.evaluate(() => window.__drawn))].filter(Boolean), [], 'not even in the first pictures the browser drew of the page');
    // A page opened by a link is nobody's yet: what is typed there stays while the page stays.
    await v.lands(page, '/contact/');
    await v.fills(page, { name: 'Ben Sample', email: 'ben@visitor.example' });
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // looked at again: such a browser asks every time
    await answer;
    await page.waitForTimeout(150);
    assert.deepEqual(await shows(page), { ...asCame, name: 'Ben Sample', email: 'ben@visitor.example' });
  });

  it('when the function cannot be reached, nothing is called forgotten: the greeting stays, the words stay, and the page says so', async (come) => {
    const v = await come();
    await v.sentBefore();
    const page = await v.open();
    const answers = {
      'the function is down': (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"known":false}' }),
      'the line is cut': (r) => r.abort(),
      'something else answers': (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>Not the function</p>' }),
      'the function still knows the browser': (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"known":true}' }),
    };
    let how = null;
    await page.route((u) => u.pathname === ADDRESS, async (r) => {
      if (r.request().method() !== 'DELETE') return r.fallback();
      await new Promise((go) => { setTimeout(go, 250); });
      return answers[how](r);
    });
    await v.lands(page, '/contact/');
    await v.fills(page, { message: 'About our building on Mill Lane.' });
    const button = page.locator('form[data-lead-form] .lead-form__forget').first();
    for (how of Object.keys(answers)) {
      await button.click();
      assert.equal(await button.isDisabled(), true, `${how}: the control cannot be pressed twice while the function is asked`);
      await page.waitForFunction(() => !document.querySelector('form[data-lead-form] .lead-form__forget').disabled);
      assert.deepEqual(await shows(page), { ...asCame, greeting: true, name: 'Ada Example', email: 'ada@visitor.example', message: 'About our building on Mill Lane.', status: S.notForgotten }, how);
      assert.ok(await v.cookie(), `${how}: the browser still holds the cookie`);
      assert.equal(await mark(page), null, `${how}: and no press is marked`);
      assert.equal(await page.evaluate(() => history.state), null);
    }
  }, { errorsOk: /Failed to load resource|ERR_FAILED/ });

  it('a visitor who declined in the privacy panel is not greeted, and the function is not asked; after a yes it is', async (come) => {
    const v = await come({ zone: 'Europe/London', choice: 'no' });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, [], 'the page asked the function about a visitor who declined');
    assert.ok(await v.cookie(), 'the cookie is the function\'s: the page does not touch it');
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await page.locator('[data-privacy-choices]').first().click();
    await page.locator('.consent [data-consent="yes"]').click();
    await answer;
    await settles(page, { ...asCame, greeting: true });
    // And back to no: the greeting goes at once, and what the visitor typed stays theirs.
    await v.fills(page, { name: 'Ada Example', email: 'ada@visitor.example' });
    await page.locator('[data-privacy-choices]').first().click();
    await page.locator('.consent [data-consent="no"]').click();
    await settles(page, { ...asCame, name: 'Ada Example', email: 'ada@visitor.example' });
  });

  it('a visitor whom the panel asked and who has not answered is not greeted, and the function is not asked: the site waits for a yes; after the yes it is', async (come) => {
    const v = await come({ zone: 'Europe/London', choice: null });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.equal(await page.locator('.consent').count(), 1, 'the panel is open');
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, [], 'the page asked the function about a visitor who has not accepted');
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await page.locator('.consent [data-consent="yes"]').click();
    await answer;
    await settles(page, { ...asCame, greeting: true });
  });

  it('the same outside Europe, where the panel does not open by itself: no choice is no yes', async (come) => {
    const v = await come({ zone: 'America/New_York', choice: null });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.equal(await page.locator('.consent').count(), 0, 'the panel is not open');
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, []);
  });

  it('a browser that keeps nothing for a site holds a yes no longer than the page it was given on: on this site it is greeted there, and not on the next page', async (come) => {
    const v = await come({ noStorage: true, asksNobody: null, zone: 'Europe/London' });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.equal(await page.locator('.consent').count(), 1, 'the panel is open');
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, []);
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await page.locator('.consent [data-consent="yes"]').click();
    await answer;
    await settles(page, { ...asCame, greeting: true });
    v.asked.length = 0;
    await v.lands(page, '/contact/', { asks: false });
    assert.deepEqual(await shows(page), asCame, 'the next page knows of no yes');
    assert.deepEqual(v.asked, []);
  });

  it('a browser that sends Global Privacy Control is not greeted, and the function is not asked', async (come) => {
    const v = await come({ gpc: true });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, []);
  });

  it('a browser in which the gate did not load is not greeted: the gate cannot say that the visitor did not decline', async (come) => {
    const v = await come({ block: /\/assets\/consent\.[0-9a-f]+\.js$/ });
    await v.sentBefore();
    const page = await v.open();
    await v.lands(page, '/contact/', { asks: false });
    assert.deepEqual(await shows(page), asCame);
    assert.deepEqual(v.asked, []);
  }, { errorsOk: /Failed to load resource|ERR_FAILED/ });

  it('a page of an earlier visitor is emptied whatever the gate says now: forgetting does not wait for a choice', async (come) => {
    const v = await come({ zone: 'Europe/London', choice: null });
    await v.sentBefore();
    const [here, there] = [await v.open(), await v.open()];
    await v.lands(there, '/energy-audit/', { asks: false });
    await v.fills(there, { name: 'Ada Example', email: 'ada@visitor.example' });
    await there.locator('.consent [data-consent="no"]').click();
    await settles(there, { ...asCame, name: 'Ada Example', email: 'ada@visitor.example' }, 'declined: no greeting, and the words stay');
    // The same browser, another tab, where the choice is turned to yes and "Not you?" is pressed.
    await v.lands(here, '/contact/', { asks: false });
    const answer = here.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS);
    await here.locator('[data-privacy-choices]').first().click();
    await here.locator('.consent [data-consent="yes"]').click();
    await answer;
    await here.locator('[data-privacy-choices]').first().click();
    await here.locator('.consent [data-consent="no"]').click();
    // Declined again: the greeting is gone here, so the press comes from a third page that still asks.
    const third = await v.open();
    await third.goto(`${server.url}/privacy/`);
    await third.evaluate(async ({ address, key }) => { await fetch(address, { method: 'DELETE' }); localStorage.setItem(key, 'a mark'); }, { address: ADDRESS, key: FORGOTTEN_KEY });
    await settles(there, asCame);
  });

  it('with scripts off: nobody is greeted, the Enter key still sends the form, and the plain button makes the function forget', async (come) => {
    const v = await come({ scripts: false });
    const page = await v.open();
    await page.goto(`${server.url}/contact/`);
    const form = page.locator('form[data-lead-form]').first();
    assert.equal(await form.locator('.lead-form__known').boundingBox(), null, 'with scripts off the greeting keeps no place either');
    assert.equal(await form.locator('button[name="forget"]').innerText(), S.forgetBrowser);
    const kept = server.leads.length;
    await form.locator('input[name="name"]').fill('Cy Plain');
    await form.locator('input[name="email"]').fill('cy@visitor.example');
    await form.locator('input[name="email"]').press('Enter');
    await page.waitForURL((u) => u.pathname === '/thanks/');
    assert.equal(server.leads.length, kept + 1, 'Enter sent the form, and did not ask to forget');
    assert.equal(await v.cookie(), undefined, 'this site waits for a yes, and with scripts off no form can tell of one: no cookie');
    // The browser holds the cookie from a visit with scripts on.
    await v.sentBefore();
    await page.goto(`${server.url}/contact/`);
    assert.equal(await form.locator('.lead-form__known').isVisible(), false, 'no greeting without scripts');
    // No field has to be filled in to be forgotten.
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'POST');
    await form.locator('button[name="forget"]').click();
    assert.equal((await answered).status(), 303);
    await page.waitForURL((u) => u.pathname === '/contact/');
    assert.equal(await v.cookie(), undefined, 'the function took the cookie away');
    assert.equal(server.leads.length, kept + 2, 'and kept nothing new');
  });

  await Promise.all(cases);
});

test('a site with no consent gate greets a returning visitor too, and a site as it comes asks the function nothing', { skip: browser.skip }, async (t) => {
  browser.need();
  const on = await build(asking(minimal));
  const off = await built(minimal);
  const [serverOn, serverOff] = [await startServer({ dir: on.out }), await startServer({ dir: off.out })];
  const chrome = await browser.chromium.launch();
  let whole = null;
  try { whole = await browser.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] }); } catch { /* said below */ }
  t.after(async () => { await chrome.close(); await whole?.close(); await serverOn.close(); await serverOff.close(); });

  // With no gate to tell it, a page that the browser brings back as it was asks the function by itself:
  // it was left before a form was sent, and greets when it comes back.
  assert.ok(whole, 'Playwright\'s full Chromium is not installed, and only it brings a page back as it was. Install it, or set SKIP_BROWSER_TESTS=1 to leave the browser tests out on purpose.');
  const w = await visitor(whole, serverOn, { choice: null, word: 'unasked' });
  const left = await w.open();
  await w.lands(left, '/contact/');
  assert.deepEqual(await shows(left), asCame);
  await left.goto(`${serverOn.url}/`);
  assert.equal(await left.evaluate(async (address) => (await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Example', email: 'ada@visitor.example', page: '/', offers: [], elapsed_ms: 4000, consent: 'unasked' }) })).json().then((j) => j.ok), ADDRESS), true);
  assert.equal(await w.back(left, '/contact/'), true, 'the browser brought the page back as it was');
  await settles(left, { ...asCame, greeting: true });
  assert.deepEqual(w.errors, []);
  await w.close();

  const v = await visitor(chrome, serverOn, { choice: null, word: 'unasked' });
  await v.sentBefore();
  const page = await v.open();
  await v.lands(page, '/contact/');
  assert.equal(await page.locator('#consent-config').count(), 0, 'this site has no gate');
  assert.deepEqual(await shows(page), { ...asCame, greeting: true });
  await v.notYou(page);
  assert.deepEqual(await shows(page), { ...asCame, status: S.forgotten });
  assert.deepEqual(v.errors, []);
  await v.close();

  // The same site as it comes: the page asks the function nothing, keeps nothing, and shows nothing,
  // also when a form is sent and the visitor returns.
  const plain = await visitor(chrome, serverOff, { choice: null });
  const first = await plain.open();
  await plain.lands(first, '/contact/', { asks: false });
  await plain.fills(first);
  await first.waitForTimeout(1600);
  await first.locator('form[data-lead-form] button[type="submit"]').first().click();
  await first.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
  await plain.lands(first, '/contact/', { asks: false });
  assert.deepEqual(plain.asked, ['POST'], 'only the form itself went to the function');
  assert.equal(await plain.cookie(), undefined);
  assert.equal(await first.locator('.lead-form__known, .lead-form__forget').count(), 0);
  assert.deepEqual(await first.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage), history.state]), [[], [], null]);
  assert.deepEqual(plain.errors, []);
  await plain.close();
});

// ---------------------------------------------------------------------------
// The check command
// ---------------------------------------------------------------------------

const check = (args) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 240000 });
// One replacement in a file of the copied generator, which must be there exactly once.
const swap = (text, find, put) => { assert.equal(text.split(find).length, 2, `the line to break is there once: ${find}`); return text.replace(find, () => put); };
const GREETED = /Returning visitor: after a form was kept, the form greets this browser on its return, with "Not you\?"\s+\| (pass|MISS)\s+\| ([^|]*)\|/;
const FORGOT = /Returning visitor: "Not you\?" makes the function forget this browser, and the next return is not greeted\s+\| (pass|MISS)\s+\| ([^|]*)\|/;
const NONE = /Returning visitor: this site does not ask for the cookie, so no page greets one, and the function is asked nothing but to take a form\s+\| (pass|MISS)\s+\| ([^|]*)\|/;

test('the check command walks the path on a site that asks for the cookie, and holds a site as it comes to asking nothing', { skip: browser.skip }, () => {
  browser.need();
  const on = check([path.join(root, 'bin', 'check.js'), asking(minimal), '--out', tmp('check-on')]);
  assert.equal(on.status, 0, on.stdout.slice(-800) + on.stderr.slice(-600));
  assert.deepEqual(GREETED.exec(on.stdout)?.slice(1).map((x) => x.trim()), ['pass', 'on /contact/: "Welcome back. A form was sent from this browser before. Not you?"']);
  assert.deepEqual(FORGOT.exec(on.stdout)?.slice(1).map((x) => x.trim()), ['pass', `asked of the function: DELETE; the page said "${S.forgotten.slice(0, 60)}"; cookie gone; greeted on the next return: no`]);
  assert.doesNotMatch(on.stdout, NONE);
  // The page's look at the count of presses is its own business on such a site, and no campaign tag's.
  assert.match(on.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| pass\s+\|[^|]*a script reached for: nothing/);

  const off = check([path.join(root, 'bin', 'check.js'), minimal, '--out', tmp('check-off')]);
  assert.equal(off.status, 0, off.stdout.slice(-800) + off.stderr.slice(-600));
  assert.deepEqual(NONE.exec(off.stdout)?.slice(1).map((x) => x.trim()), ['pass', 'pages with a line of the greeting: none; asked of the function over two visits and a form: POST; cookie not set']);
  assert.doesNotMatch(off.stdout, GREETED);
});

test('the check command names a "Not you?" that forgets nothing', { skip: browser.skip }, () => {
  browser.need();
  // Where the request to forget belongs, the page only asks whether the browser is known.
  const broken = generatorCopy((edit) => edit('core/foundation/forms/returning.js', (text) => swap(text, "{ method: 'DELETE', headers: { accept: 'application/json' } }", "{ headers: { accept: 'application/json' } }")));
  const run = check([path.join(broken, 'bin', 'check.js'), asking(minimal), '--out', tmp('check-broken')]);
  assert.equal(GREETED.exec(run.stdout)?.[1], 'pass');
  assert.equal(FORGOT.exec(run.stdout)?.[1], 'MISS', run.stdout.slice(-900));
  assert.match(FORGOT.exec(run.stdout)[2], /asked of the function: GET; .*cookie still held; greeted on the next return: yes/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a form that greets no returning visitor', { skip: browser.skip }, () => {
  browser.need();
  const broken = generatorCopy((edit) => edit('core/foundation/forms/returning.js', (text) => swap(text, '    known = answer.known === true;\n', '    known = false;\n')));
  const run = check([path.join(broken, 'bin', 'check.js'), asking(minimal), '--out', tmp('check-silent')]);
  assert.equal(GREETED.exec(run.stdout)?.[1], 'MISS', run.stdout.slice(-900));
  assert.match(GREETED.exec(run.stdout)[2], /no greeting on \/contact\/; the browser holds the cookie/);
  assert.equal(FORGOT.exec(run.stdout)?.[1], 'MISS');
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a site as it comes that greets, asks the function unasked, or looks up the count of presses', { skip: browser.skip }, () => {
  browser.need();
  // Every site gets the greeting, whatever its settings say.
  const broken = generatorCopy((edit) => edit('core/foundation/forms/returning.js', (text) => swap(text, "  if (site?.forms?.visitorCookie !== true) return false;\n", '')));
  const run = check([path.join(broken, 'bin', 'check.js'), minimal, '--out', tmp('check-greets')]);
  assert.equal(NONE.exec(run.stdout)?.[1], 'MISS', run.stdout.slice(-900));
  assert.match(NONE.exec(run.stdout)[2], /pages with a line of the greeting: \/[^;]*; asked of the function over two visits and a form: GET POST GET GET; cookie not set/);
  // On such a site the look at the count is a reach like any other, and the row on what a script reaches for names it.
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| MISS\s+\|[^|]*a script reached for: local\.getItem\(lead-forgotten\)/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});
