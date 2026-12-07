// A site as it comes keeps no campaign tag in a visitor's browser, reads none from it and
// sends none with a form before the visitor has said yes in the site's consent gate. A site
// with no gate therefore keeps and sends none at all. (A site whose settings say that it
// serves only places with no consent rule keeps them unasked: campaign-tags.test.js.)
//
// The first tests read the built files. The rest open two built sites in the installed
// Chromium: the second test site, which has no consent gate, and the sample site, which has
// one. In every visit the browser is watched: each time a page's script reaches for the tab's
// storage, the tab's list of addresses, the page that led here or an address to take apart,
// it is written down. "Before the visitor accepts" has to hold on every way the tags could
// travel, so each way is tried: storage, the list, the page that led to the form, the form
// page's own address, a page brought back by the Back button, a form opened in a new tab, and
// the form function reading the address of the page a form was sent from.
// Where Playwright is missing they fail; to leave them out on purpose, set SKIP_BROWSER_TESTS=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { campaignMode, pageScript, formScript, KEY, TAGS, MODES } from '../core/foundation/forms/campaign.js';
import { gateScript } from '../core/foundation/consent/gate.js';
import { S } from '../core/foundation/strings.js';
import { root, sample, minimal, tmp, built, read, copyOf, browserTests, generatorCopy } from './helpers.js';

const FORMS = /<script src="(\/assets\/forms\.[0-9a-f]+\.js)" defer><\/script>/;
const CAMPAIGN = /<script src="(\/assets\/campaign\.[0-9a-f]+\.js)" defer><\/script>/;
const CONSENT = /<script src="(\/assets\/consent\.[0-9a-f]+\.js)" defer><\/script>/;
const client = fs.readFileSync(path.join(root, 'core', 'foundation', 'forms', 'client.js'), 'utf8');
const scriptsOf = (page) => (page.match(/<script(?! type="application\/(ld\+)?json")[^>]*>/g) || []).map((tag) => tag.replace(/\.[0-9a-f]+\.js/, '.js'));
const sketch = (b) => JSON.parse(fs.readFileSync(path.join(b.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const saysSo = (site) => { site.serves = { only_places_without_consent_rule: true }; };
// Any word a script would need to find, keep or send a campaign tag.
const TAG_WORDS = /campaign|utm_|sessionStorage|localStorage|indexedDB|document\.cookie|navigation|referrer|location\b|URLSearchParams|new URL|consentChoice/;

test('which way a site treats campaign tags: none as it comes, after a yes where it has a consent gate, unasked only where its settings say so', () => {
  assert.deepEqual(MODES, ['none', 'after_yes', 'unasked']);
  assert.equal(campaignMode(), 'none');
  assert.equal(campaignMode({ gate: true }), 'after_yes');
  assert.equal(campaignMode({ unasked: true }), 'unasked');
  assert.equal(campaignMode({ unasked: true, gate: true }), 'unasked');
  // Only the settings' own "true" is that statement: no word, no number, no empty group.
  for (const not of ['true', 'yes', 1, {}, null, undefined, false]) assert.equal(campaignMode({ unasked: not, gate: false }), 'none', String(not));
});

test('a site as it comes, with no consent gate: no page loads a script for campaign tags, and the form\'s script holds no line about them', async () => {
  const b = await built(minimal);
  assert.equal(b.manifest.campaign_tags, 'none', 'the build records which way it took');
  assert.ok(!('serves' in JSON.parse(fs.readFileSync(path.join(minimal, 'site.json'), 'utf8'))), 'this site\'s settings say nothing of whom it serves');
  for (const p of b.manifest.pages) {
    const page = read(b, p.file);
    assert.doesNotMatch(page, CAMPAIGN, `${p.path} loads the campaign script`);
    assert.doesNotMatch(page, CONSENT, `${p.path} loads a consent gate`);
    if (p.forms) assert.deepEqual(scriptsOf(page), ['<script src="/assets/forms.js" defer>'], `${p.path} has a form and loads its script, and no other`);
    else assert.deepEqual(scriptsOf(page), [], `${p.path} has no form and loads a script`);
  }
  const served = fs.readdirSync(path.join(b.pub, 'assets')).filter((f) => f.endsWith('.js'));
  assert.deepEqual(served.map((f) => f.replace(/\.[0-9a-f]+\.js/, '.js')), ['forms.js'], 'the site ships one script, the form\'s');
  const forms = fs.readFileSync(path.join(b.pub, 'assets', served[0]), 'utf8');
  assert.equal(forms, formScript(client, 'none'));
  assert.doesNotMatch(forms, TAG_WORDS, 'the form\'s script of a site that keeps no tags');
  assert.ok(forms.length < client.length, 'and it is no heavier than the core\'s file with its two marks');
  assert.ok(!('CAMPAIGN_FROM_ADDRESS' in sketch(b).vars), 'the form function is not told to read tags from the address of the posting page');
  assert.ok(!b.warnings.some((w) => /campaign/i.test(w)), 'the default needs no note');
});

test('a site as it comes, with a consent gate: every page loads the gate first, then the script that waits for its yes', async () => {
  const b = await built(sample);
  assert.equal(b.manifest.campaign_tags, 'after_yes');
  assert.ok(!('serves' in JSON.parse(fs.readFileSync(path.join(sample, 'site.json'), 'utf8'))), 'the sample\'s settings say nothing of whom it serves');
  for (const p of b.manifest.pages) {
    const page = read(b, p.file);
    assert.deepEqual(scriptsOf(page), ['<script src="/assets/consent.js" defer>', `<script src="/assets/${p.forms ? 'forms' : 'campaign'}.js" defer>`], `${p.path}: the gate, then the one script that asks it`);
  }
  const home = read(b, 'index.html');
  const about = read(b, 'about/index.html');
  const small = fs.readFileSync(path.join(b.pub, CAMPAIGN.exec(about)[1]), 'utf8');
  const forms = fs.readFileSync(path.join(b.pub, FORMS.exec(home)[1]), 'utf8');
  assert.equal(small, pageScript('after_yes'));
  assert.equal(forms, formScript(client, 'after_yes'));
  // Each asks the gate before it does anything else, and does nothing without a yes.
  for (const [name, text] of [['the small script', small], ['the form\'s script', forms]]) {
    const asks = text.indexOf('window.consentChoice()');
    assert.ok(asks > 0, `${name} asks the gate`);
    for (const reach of ['sessionStorage.getItem', 'sessionStorage.setItem', 'navigation.entries', 'document.referrer', 'location.search', 'location.href']) {
      const at = text.indexOf(reach);
      if (at !== -1) assert.ok(at > asks, `${name} reaches for ${reach} before it asks the gate`);
    }
    assert.doesNotMatch(text, /localStorage|document\.cookie|indexedDB/, `${name} keeps something longer than the tab`);
  }
  assert.doesNotMatch(small, /fetch|XMLHttpRequest|sendBeacon|\.src\b/, 'the small script sends nothing');
  // 1,062 before it carried the question for the visitor's choice (choice.js); 1,278 before it
  // kept the first page of the visit and the host of the site that led there with the tags.
  assert.ok(small.length < 3200, `the small script is ${small.length} bytes`);
  // The panel says what a yes is a yes to, in both of its texts; the gate tells the other scripts of a click.
  const words = JSON.parse(/<script type="application\/json" id="consent-config">(.*?)<\/script>/.exec(home)[1]).words;
  assert.ok(words.text.endsWith(S.consentCampaign) && words.textOn.endsWith(S.consentCampaign), 'the panel names the campaign tags');
  assert.match(S.consentCampaign, /^Accepting also lets this site keep the campaign tags of a link that brings you here.*If you decline, none is kept, and any kept so far is removed\.$/);
  assert.doesNotMatch(S.consentCampaign, /this tab also|the link that brought you/, 'a yes holds for later visits and other tabs too, so the panel does not narrow it to this one');
  const gate = fs.readFileSync(path.join(b.pub, CONSENT.exec(home)[1]), 'utf8');
  assert.equal(gate, gateScript());
  assert.match(gate, /window\.consentChoice = /);
  assert.match(gate, /dispatchEvent\(new Event\('consent:change'\)\)/);
  assert.ok(!('CAMPAIGN_FROM_ADDRESS' in sketch(b).vars), 'the form function cannot know of a yes, so it is not told to read tags from the posting page\'s address');
  assert.ok(!b.warnings.some((w) => /campaign/i.test(w)));
});

test('the setting: a plain yes or no in site.json, under "serves"; the build says what it does, and writes it down for the form function', async () => {
  const asking = await buildSite({ siteDir: copyOf(sample, (edit) => edit('site.json', saysSo)), outDir: tmp('unasked'), quiet: true });
  assert.equal(asking.manifest.campaign_tags, 'unasked');
  assert.equal(sketch(asking).vars.CAMPAIGN_FROM_ADDRESS, 'on');
  const note = asking.warnings.filter((w) => /serves\.only_places_without_consent_rule/.test(w));
  assert.equal(note.length, 1, 'the build says once what the setting does');
  assert.match(note[0], /kept in the browser tab and sent with a form without asking/);
  assert.match(note[0], /A visitor's no still holds: for one who declined in the consent gate, or whose browser sends Global Privacy Control, none is kept or sent, and what was kept is taken away/);
  assert.match(note[0], /go-live module/);
  assert.match(note[0], /what its privacy page says of it, is its owner's to settle/);
  // A site with no gate has nobody who declined there, and its note does not speak of one.
  const gateless = await buildSite({ siteDir: copyOf(minimal, (edit) => edit('site.json', saysSo)), outDir: tmp('unasked-no-gate'), quiet: true });
  assert.equal(gateless.manifest.campaign_tags, 'unasked');
  assert.ok(gateless.warnings.some((w) => /serves\.only_places_without_consent_rule/.test(w) && !/declined/.test(w) && /for one whose browser sends Global Privacy Control, none is kept or sent/.test(w)));
  const words = JSON.parse(/<script type="application\/json" id="consent-config">(.*?)<\/script>/.exec(read(asking, 'index.html'))[1]).words;
  assert.ok(!words.text.includes('campaign') && !words.textOn.includes('campaign'), 'the gate of such a site is not asked about campaign tags, and does not say it is');
  // No is the same as nothing.
  const no = await buildSite({ siteDir: copyOf(sample, (edit) => edit('site.json', (site) => { site.serves = { only_places_without_consent_rule: false }; })), outDir: tmp('no'), quiet: true });
  assert.equal(no.manifest.campaign_tags, 'after_yes');
  const empty = await buildSite({ siteDir: copyOf(minimal, (edit) => edit('site.json', (site) => { site.serves = {}; })), outDir: tmp('empty'), quiet: true });
  assert.equal(empty.manifest.campaign_tags, 'none');
  // Only yes or no: a word is refused, by the field's name. So is another line under "serves".
  for (const [value, says] of [['yes', /site\.json\/serves\/only_places_without_consent_rule: must be boolean/], [1, /site\.json\/serves\/only_places_without_consent_rule: must be boolean/]]) {
    const dir = copyOf(sample, (edit) => edit('site.json', (site) => { site.serves = { only_places_without_consent_rule: value }; }));
    await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('worded'), quiet: true }), says);
  }
  const other = copyOf(sample, (edit) => edit('site.json', (site) => { site.serves = { only_the_us: true }; }));
  await assert.rejects(buildSite({ siteDir: other, outDir: tmp('other'), quiet: true }), /site\.json\/serves/);
  // A form on another host: the function there is never told the page's address, and the build says so.
  const away = await buildSite({ siteDir: copyOf(sample, (edit) => edit('site.json', (site) => { saysSo(site); site.forms.action = 'https://forms.example/lead'; })), outDir: tmp('away'), quiet: true });
  assert.ok(!('CAMPAIGN_FROM_ADDRESS' in sketch(away).vars));
  assert.ok(away.warnings.some((w) => /serves\.only_places_without_consent_rule/.test(w) && /another host/.test(w) && /scripts off/.test(w)));
});

test('the scripts are whole in each of the three ways, and the form\'s script must keep its two marks', () => {
  for (const mode of MODES) {
    assert.doesNotThrow(() => new Function(formScript(client, mode)), `the form's script, ${mode}`);
    const small = pageScript(mode);
    if (mode === 'none') assert.equal(small, null, 'a site that keeps no tags has no small script');
    else assert.doesNotThrow(() => new Function(small), `the small script, ${mode}`);
    assert.doesNotMatch(formScript(client, mode), /\/\/:campaign/, 'a mark was left in a served script');
  }
  assert.match(formScript(client, 'unasked'), /data\.campaign = campaign\(\);/);
  assert.match(formScript(client, 'after_yes'), /data\.campaign = campaign\(\);/);
  assert.throws(() => formScript(client, 'sometimes'), /No such way/);
  assert.throws(() => formScript(client.replace(/^.*\/\/:campaign-reader.*\n/m, ''), 'none'), /must hold the line "\/\/:campaign-reader" once/);
  assert.throws(() => formScript(client.replace(/^.*\/\/:campaign-send.*\n/m, ''), 'none'), /must hold the line "\/\/:campaign-send" once/);
  assert.throws(() => formScript(client + client, 'none'), /once/);
  // One key and the same five names in every script that keeps anything.
  for (const text of [pageScript('after_yes'), pageScript('unasked'), formScript(client, 'after_yes'), formScript(client, 'unasked')]) {
    assert.ok(text.includes(`'${KEY}'`));
    assert.ok(text.includes(TAGS.map((t) => `'${t}'`).join(', ')));
  }
});

// A made-up page outside any browser, which writes down what a script reaches for. Its address,
// the page that led to it and its list of addresses all carry a tag.
// `gate`: the gate's script ran and answers. `panel`: the page is of a site that has a gate at
// all. `gpc`: the browser sends Global Privacy Control.
function madeUpPage(script, { choice, gate = true, panel = true, gpc = false }) {
  const seen = [];
  const kept = new Map();
  const listeners = [];
  const address = 'https://site.example/contact/?utm_source=spring-letter';
  const storage = {
    getItem: (k) => { seen.push('storage read'); return kept.has(k) ? kept.get(k) : null; },
    setItem: (k, v) => { seen.push('storage write'); kept.set(k, v); },
    removeItem: (k) => { seen.push('storage removal'); kept.delete(k); },
  };
  const document = { addEventListener: (name, fn) => { if (name === 'consent:change') listeners.push(fn); }, querySelectorAll: () => [], getElementById: (id) => (panel && id === 'consent-config' ? {} : null) };
  Object.defineProperty(document, 'referrer', { get() { seen.push('referrer'); return address; } });
  const world = { URL, URLSearchParams, document, navigator: gpc ? { globalPrivacyControl: true } : {}, window: gate && panel ? { consentChoice: () => choice.value } : {}, addEventListener: () => {} };
  Object.defineProperty(world, 'sessionStorage', { get: () => storage });
  Object.defineProperty(world, 'navigation', { get() { seen.push('list'); return { entries: () => [{ url: address }] }; } });
  Object.defineProperty(world, 'location', { get() { seen.push('address'); return new URL(address); } });
  vm.runInNewContext(script, world);
  return { seen, kept, told: () => { for (const fn of listeners) fn(); } };
}

test('outside a browser, the two scripts of a site with a consent gate: with no yes they reach for nothing, after a no they only take away, after a yes they read and keep', () => {
  for (const [name, script] of [['the small script', pageScript('after_yes')], ['the form\'s script', formScript(client, 'after_yes')]]) {
    // Anything but the gate's own "yes" is no yes: no answer yet, another word, another kind of value.
    for (const said of [null, undefined, '', 'maybe', 'YES', true, 1]) {
      const page = madeUpPage(script, { choice: { value: said } });
      page.told();
      assert.deepEqual(page.seen, [], `${name}, with the gate answering ${String(said)}`);
      assert.equal(page.kept.size, 0);
    }
    // A gate whose script did not run cannot say that the visitor did not decline: that is a no,
    // so nothing is read, and what an earlier yes kept is taken away. So is Global Privacy
    // Control, also beside a yes in the gate. Neither reads or keeps anything.
    const noGate = madeUpPage(script, { gate: false });
    noGate.told();
    assert.deepEqual([...new Set(noGate.seen)], ['storage removal'], `${name}, on a page whose gate did not load`);
    for (const said of [null, 'yes']) {
      const signal = madeUpPage(script, { choice: { value: said }, gpc: true });
      signal.told();
      assert.deepEqual([...new Set(signal.seen)], ['storage removal'], `${name}, in a browser that sends Global Privacy Control, the gate answering ${String(said)}`);
      assert.equal(signal.kept.size, 0);
    }
    // A page with no gate at all has no yes.
    const bare = madeUpPage(script, { panel: false });
    bare.told();
    assert.deepEqual(bare.seen, [], `${name}, on a page with no gate`);
    const choice = { value: 'no' };
    const page = madeUpPage(script, { choice });
    assert.deepEqual(page.seen, ['storage removal'], `${name}, after a no`);
    choice.value = 'yes';
    page.told();
    // The tags, and with them the first page of the visit, as a path (campaign.js, visitOf).
    const { landing, from, ...tagsKept } = JSON.parse(page.kept.get(KEY));
    assert.deepEqual(tagsKept, { utm_source: 'spring-letter' }, `${name}, told of a yes`);
    assert.match(landing, /^\/[a-z0-9/-]*$/, `${name}: the first page of the visit, a path alone`);
    assert.ok(from === undefined || /^[a-z0-9.-]+$/.test(from), `${name}: the site that led there, a host alone`);
    assert.ok(page.seen.includes('storage write'));
    choice.value = 'no';
    page.told();
    assert.equal(page.kept.size, 0, `${name}, told of a no after the yes`);
    // The choice is gone again, as when the browser's lasting storage was emptied: nothing more is reached for.
    choice.value = null;
    page.seen.length = 0;
    page.told();
    assert.deepEqual(page.seen, []);
  }
});

// --- In a browser -------------------------------------------------------------------------

// Runs in every page before its own scripts. Writes down each reach of a script for a place a
// campaign tag could be kept in or read from, and can make the browser lack one of them.
const WATCH = ({ noStorage = false, noList = false, gpc = false, noNews = false } = {}) => {
  const seen = [];
  let quiet = false;
  const say = (what) => { if (!quiet) seen.push(what); };
  const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
  const watched = (store, name) => new Proxy(store, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') { say(`${name}.${String(prop)}`); return value; }
      return (...args) => { say(`${name}.${String(prop)}(${args[0] ?? ''})`); return value.apply(target, args); };
    },
    set(target, prop, value) { say(`${name}.${String(prop)} set`); return Reflect.set(target, prop, value); },
    has(target, prop) { say(`${name} asked for ${String(prop)}`); return Reflect.has(target, prop); },
    ownKeys(target) { say(`${name} listed`); return Reflect.ownKeys(target); },
    deleteProperty(target, prop) { say(`${name}.${String(prop)} deleted`); return Reflect.deleteProperty(target, prop); },
  });
  let real;
  // The empty page a new tab starts on has no storage to watch, and no script of the site's.
  try { real = { session: window.sessionStorage, local: window.localStorage, list: window.navigation, referrer: Object.getOwnPropertyDescriptor(Document.prototype, 'referrer').get, cookie: Object.getOwnPropertyDescriptor(Document.prototype, 'cookie'), URL: window.URL, Params: window.URLSearchParams }; } catch { return; }
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { if (noStorage) { say('storage (refused)'); refuse(); } return watched(real.session, 'storage'); } });
  Object.defineProperty(window, 'localStorage', { configurable: true, get() { if (noStorage) { say('local (refused)'); refuse(); } return watched(real.local, 'local'); } });
  Object.defineProperty(window, 'navigation', { configurable: true, get() { say('list'); return noList ? undefined : real.list; } });
  Object.defineProperty(Document.prototype, 'referrer', { configurable: true, get() { say('referrer'); return real.referrer.call(this); } });
  Object.defineProperty(Document.prototype, 'cookie', { configurable: true, get() { say('cookie'); return real.cookie.get.call(this); }, set(v) { say('cookie set'); real.cookie.set.call(this, v); } });
  // A browser that tells a page nothing of what another page kept: neither while it stands open nor when it is brought back.
  if (noNews) window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true);
  window.URL = class extends real.URL { constructor(...a) { say('address'); super(...a); } };
  window.URLSearchParams = class extends real.Params { constructor(...a) { say('address'); super(...a); } };
  if (gpc) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true });
  const quietly = (fn) => { quiet = true; try { return fn(); } finally { quiet = false; } };
  window.__watch = {
    seen,
    shown: null, // whether the Back button brought this page back as it was
    kept: () => quietly(() => (noStorage ? 'refused' : { ...real.session })),
    local: () => quietly(() => (noStorage ? 'refused' : { ...real.local })),
    hasList: () => quietly(() => typeof window.navigation !== 'undefined'),
  };
  window.addEventListener('pageshow', (e) => { window.__watch.shown = e.persisted; });
};
// What the gate itself does is its own business: it keeps the visitor's choice, under "consent".
const GATE_OWN = /^local\.(getItem|setItem)\(consent\)$/;

const browser = browserTests();
const tagged = '?utm_source=spring-letter&utm_medium=email&utm_campaign=retrofit';
const tags = { utm_source: 'spring-letter', utm_medium: 'email', utm_campaign: 'retrofit' };
const keptTags = { [KEY]: JSON.stringify(tags) };
let n = 0;

// One visitor's browser on one site. Every step notes what the page's scripts reached for.
async function visitor(chrome, server, { zone = 'Europe/London', lacks = {}, choice, block } = {}) {
  const context = await chrome.newContext({
    viewport: { width: 1366, height: 900 }, timezoneId: zone,
    // A visitor who answered the gate on an earlier visit: the browser still holds the choice.
    ...(choice ? { storageState: { cookies: [], origins: [{ origin: server.url, localStorage: [{ name: 'consent', value: choice }] }] } } : {}),
  });
  await context.addInitScript(WATCH, lacks);
  const asked = []; // the outside hosts a page asked for; the sample's counting tag is answered with an empty script
  await context.route((u) => u.origin !== server.url, (r) => { asked.push(new URL(r.request().url()).host); return r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }); });
  if (block) await context.route(block, (r) => r.abort());
  const errors = [];
  const touched = [];
  const listen = (p) => { p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(String(e))); };
  let page = await context.newPage();
  listen(page);
  const note = async () => { if (page.url() !== 'about:blank') touched.push(...await page.evaluate(() => window.__watch.seen.splice(0))); };
  const arrived = async (pathname) => { await page.waitForURL((u) => u.pathname === pathname); await page.waitForLoadState('load'); };
  const v = {
    context, asked, errors, touched,
    get page() { return page; },
    // Types an address, or comes by a link from elsewhere.
    lands: async (to) => { await note(); await page.goto(server.url + to); },
    // Follows the site's own link to another page.
    follows: async (pathname) => { await note(); await page.locator(`a[href="${pathname}"]`).first().click(); await arrived(pathname); },
    // Follows a link with tags of its own, as another campaign's would be.
    jumps: async (to) => { await note(); await page.evaluate((href) => { location.href = href; }, to); await arrived(to.split('?')[0]); },
    // Holds a key down and clicks: the link opens in a tab of its own.
    opensInNewTab: async (pathname) => {
      await note();
      [page] = await Promise.all([context.waitForEvent('page'), page.locator(`a[href="${pathname}"]`).first().click({ modifiers: ['ControlOrMeta'] })]);
      listen(page);
      await arrived(pathname);
    },
    // Presses Back. Says whether the browser brought the page back as it was, without running its scripts again.
    back: async (pathname) => {
      await note();
      await page.evaluate(() => { history.back(); }).catch(() => {});
      await page.waitForFunction((p) => location.pathname === p && document.readyState === 'complete', pathname, { timeout: 8000 });
      await page.waitForTimeout(150);
      return page.evaluate(() => window.__watch.shown === true);
    },
    panel: () => page.locator('.consent').count(),
    answers: async (word) => { await page.locator(`.consent [data-consent="${word}"]`).click(); await page.waitForTimeout(60); },
    reopens: async () => { await page.locator('[data-privacy-choices]').first().click(); },
    // What the tab keeps, with the tags alone under their key: the first page of the visit and
    // the site that led there, kept with them by the same rule, are tried in lead-sources.test.js.
    // nothingKept below reads the tab whole.
    kept: () => page.evaluate(() => {
      const all = window.__watch.kept();
      if (all === 'refused' || !all['lead-campaign']) return all;
      const v = JSON.parse(all['lead-campaign']);
      delete v.landing;
      delete v.from;
      if (Object.keys(v).length) all['lead-campaign'] = JSON.stringify(v); else delete all['lead-campaign'];
      return all;
    }),
    whole: () => page.evaluate(() => window.__watch.kept()),
    local: () => page.evaluate(() => window.__watch.local()),
    // What the scripts reached for so far, the gate's own keeping of the choice left out.
    reached: async () => { await note(); return [...new Set(touched.filter((t) => !GATE_OWN.test(t)))]; },
    // Fills the form of this page and sends it. Gives back the lead as the store received it,
    // and the form as the page's script sent it.
    sends: async () => {
      const email = `visitor.${n += 1}@visitor.example`;
      const form = page.locator('form[data-lead-form]').first();
      await form.locator('input[name="name"]').fill('Ines Varga');
      await form.locator('input[name="email"]').fill(email);
      await page.waitForTimeout(1600); // a form filled faster than a person types is refused
      const [request] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST'), form.locator('button[type="submit"]').click()]);
      await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
      await note();
      const lead = server.leads.find((l) => l.email === email);
      assert.ok(lead, 'the lead reached the store');
      return { lead, posted: request.postDataJSON(), from: request.headers().referer };
    },
    close: () => context.close(),
  };
  return v;
}
// Nothing kept anywhere: not in the tab's storage, not in a cookie, and in the browser's lasting storage nothing but the gate's own note of the choice.
async function nothingKept(v, choice) {
  assert.deepEqual(await v.whole(), {}, 'kept in the tab\'s storage');
  assert.deepEqual(await v.context.cookies(), [], 'kept in a cookie');
  assert.deepEqual(await v.local(), choice ? { consent: choice } : {}, 'kept in the browser\'s lasting storage');
}

test('in a browser, a site as it comes with no consent gate: no campaign tag is kept, read or sent, whichever way the visitor goes', { skip: browser.skip, concurrency: 6 }, async (t) => {
  browser.need();
  const b = await built(minimal);
  const about = b.manifest.pages.find((p) => p.kind === 'about');
  const service = b.manifest.pages.find((p) => p.kind === 'service');
  const contact = b.manifest.pages.find((p) => p.kind === 'contact');
  assert.ok(about && !about.forms && service && !service.forms && contact?.forms, 'two pages with no form, and the contact page with one');
  const server = await startServer({ dir: b.out });
  const chrome = await browser.chromium.launch();
  t.after(async () => { await chrome.close(); await server.close(); });
  const cases = [];
  const it = (name, fn) => cases.push(t.test(name, async () => {
    const opened = [];
    const open = async (options) => { const v = await visitor(chrome, server, options); opened.push(v); return v; };
    try { await fn(open); for (const v of opened) assert.deepEqual(v.errors, [], 'a page reported an error'); } finally { for (const v of opened) await v.close(); }
  }));
  const sentNothing = ({ lead, posted }) => {
    assert.deepEqual(lead.campaign, {}, 'the lead carries campaign tags');
    assert.ok(!('campaign' in posted), 'the form names campaign tags at all');
    assert.ok(!Object.keys(posted).some((k) => k.startsWith('utm_')));
  };

  for (const [name, lacks] of [['', {}], [' (a browser with no list of the tab\'s addresses)', { noList: true }], [' (a browser that refuses a site its storage)', { noStorage: true }]]) {
    it(`landed on a page with tags, read another, then wrote: nothing was reached for, kept or sent${name}`, async (open) => {
      const v = await open({ lacks });
      await v.lands(about.path + tagged);
      await v.follows(service.path);
      await v.follows(contact.path);
      const sent = await v.sends();
      sentNothing(sent);
      assert.deepEqual(await v.reached(), [], 'a script reached for a place a tag could be kept in or read from');
      if (!lacks.noStorage) await nothingKept(v);
      assert.deepEqual(v.asked, [], 'no outside host is asked');
    });
  }

  it('landed on the form page itself with tags: the browser names that address when it posts, and the form function leaves it unread', async (open) => {
    const v = await open();
    await v.lands(contact.path + tagged);
    const sent = await v.sends();
    assert.ok(sent.from.endsWith(contact.path + tagged), 'the browser did name the tagged address to the function');
    sentNothing(sent);
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  });

  it('later addresses with tags, on a page with no form and on the form page: still nothing', async (open) => {
    const v = await open();
    await v.lands(about.path + tagged);
    await v.jumps(`${service.path}?utm_source=later&utm_content=banner`);
    await v.jumps(`${contact.path}?utm_term=third`);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  });

  it('the form opened in a tab of its own from the page the visitor landed on: nothing', async (open) => {
    const v = await open();
    await v.lands(about.path + tagged);
    await v.opensInNewTab(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  });

  it('with scripts off: a plain form posted from a tagged address carries no tag', async () => {
    const email = `plain.${n += 1}@visitor.example`;
    const res = await fetch(server.url + b.site.forms.action, {
      method: 'POST', redirect: 'manual',
      headers: { origin: server.url, referer: server.url + contact.path + tagged, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ines Varga', email, page: contact.path }).toString(),
    });
    assert.equal(res.status, 303);
    assert.deepEqual(server.leads.find((l) => l.email === email).campaign, {});
  });

  await Promise.all(cases);
});

test('in a browser, a site as it comes with a consent gate: no campaign tag is kept, read or sent before the visitor accepts; after a yes they arrive; after a no they are gone', { skip: browser.skip, concurrency: 6 }, async (t) => {
  browser.need();
  const b = await built(sample);
  const study = b.manifest.pages.find((p) => p.kind === 'case_study');
  const about = b.manifest.pages.find((p) => p.kind === 'about');
  const contact = b.manifest.pages.find((p) => p.kind === 'contact');
  assert.ok(study && !study.forms && about && !about.forms && contact?.forms, 'a case study and the about page with no form, and the contact page with one');
  const tagHost = new URL(b.site.tags[0].src).host;
  const server = await startServer({ dir: b.out });
  const chrome = await browser.chromium.launch();
  // The Back button brings a page back as it was only in the full browser, and only when it is
  // not told otherwise, as the test library tells it by default. Where that browser is not
  // installed, the tests that press Back are left out, by name.
  let whole = null;
  try { whole = await browser.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] }); } catch { /* said below */ }
  t.after(async () => { await chrome.close(); await whole?.close(); await server.close(); });
  const cases = [];
  const it = (name, fn, { using = chrome, errorsOk = false, skip = false } = {}) => cases.push(t.test(name, { skip }, async () => {
    const opened = [];
    const open = async (options) => { const v = await visitor(using, server, options); opened.push(v); return v; };
    try { await fn(open); if (!errorsOk) for (const v of opened) assert.deepEqual(v.errors, [], 'a page reported an error'); } finally { for (const v of opened) await v.close(); }
  }));
  const pressesBack = whole ? false : 'the full Chromium is not installed here, and only it brings a page back as it was';
  const sentNothing = ({ lead, posted }) => {
    assert.deepEqual(lead.campaign, {}, 'the lead carries campaign tags');
    assert.deepEqual(posted.campaign, {}, 'the form sent campaign tags');
    // Nor the first page of the visit or the site that led there (lead-sources.test.js).
    assert.deepEqual([lead.landing, lead.referrer], ['', ''], 'the lead carries where the visit began');
  };
  // The form sends the tags, and with them the first page of the visit and the site that led
  // there, after a yes alone: what those two hold is tried in lead-sources.test.js.
  const sentTags = ({ lead, posted }) => {
    const { landing, from, ...sentAsTags } = posted.campaign;
    assert.deepEqual(sentAsTags, tags, 'the form sent other tags than the visitor came by');
    assert.ok(landing === undefined || /^\/[a-z0-9/-]*$/.test(landing), `the first page of the visit is a path: ${landing}`);
    assert.ok(from === undefined || /^[a-z0-9.-]+$/.test(from), `the site that led there is a host: ${from}`);
    assert.equal(posted.source, 'recorded', 'the form says that the visitor\'s choice let it keep them');
    assert.deepEqual(lead.campaign, tags);
  };

  // --- Before any answer ---

  for (const [name, lacks] of [['', {}], [' (a browser with no list of the tab\'s addresses)', { noList: true }], [' (a browser that refuses a site its storage)', { noStorage: true }]]) {
    it(`the gate asked and got no answer; landed with tags, read another page, then wrote: nothing was reached for, kept or sent${name}`, async (open) => {
      const v = await open({ lacks });
      await v.lands(study.path + tagged);
      assert.equal(await v.panel(), 1, 'the gate asks a visitor in Europe');
      await v.follows(about.path);
      await v.follows(contact.path);
      sentNothing(await v.sends());
      assert.deepEqual(await v.reached(), lacks.noStorage ? ['local (refused)'] : [], 'a script reached for a place a tag could be kept in or read from');
      if (!lacks.noStorage) await nothingKept(v);
      assert.deepEqual(v.asked, [], 'and no outside host was asked');
    });
  }

  it('no answer, landed on the form page itself with tags: its own address is not read, by the page or by the form function', async (open) => {
    const v = await open();
    await v.lands(contact.path + tagged);
    const sent = await v.sends();
    assert.ok(sent.from.endsWith(contact.path + tagged), 'the browser did name the tagged address to the function');
    sentNothing(sent);
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  });

  it('no answer, one step from a tagged page to the form: the page that led there is not read', async (open) => {
    const v = await open({ lacks: { noList: true } });
    await v.lands(study.path + tagged);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), []);
  });

  it('no answer, the form opened in a tab of its own from the page the visitor landed on: nothing', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.opensInNewTab(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  });

  it('outside Europe the gate does not ask and the counting tag loads: that is no yes, and no campaign tag is kept, read or sent', async (open) => {
    const v = await open({ zone: 'America/New_York' });
    await v.lands(study.path + tagged);
    assert.equal(await v.panel(), 0, 'nobody is asked there');
    await v.follows(about.path);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.ok(v.asked.includes(tagHost), 'the counting tag did load unasked');
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
    // The same visitor opens the choice at the foot of the page and accepts: from then on the tags are read.
    await v.reopens();
    await v.answers('yes');
    assert.deepEqual(await v.kept(), keptTags, 'found in the tab\'s list, after the yes');
  });

  // The signal is a no: the scripts take away what an earlier yes may have kept, and reach for nothing else.
  const ONLY_TAKES_AWAY = ['storage.removeItem(lead-campaign)'];
  it('a browser that sends Global Privacy Control is not asked, and nothing is kept, read or sent', async (open) => {
    const v = await open({ zone: 'America/New_York', lacks: { gpc: true } });
    await v.lands(study.path + tagged);
    assert.equal(await v.panel(), 0);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(v.asked, []);
    assert.deepEqual(await v.reached(), ONLY_TAKES_AWAY);
    await nothingKept(v);
  });

  it('a browser that sends Global Privacy Control and whose visitor accepted in the gate all the same: the signal holds for the form, and nothing is kept, read or sent', async (open) => {
    const v = await open({ zone: 'America/New_York', lacks: { gpc: true }, choice: 'yes' });
    await v.lands(study.path + tagged);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), ONLY_TAKES_AWAY);
    await nothingKept(v, 'yes');
  });

  it('a browser that does not load the gate at all (a blocker took it out): there is no yes, so nothing is kept, read or sent', async (open) => {
    const v = await open({ block: /\/assets\/consent\.[0-9a-f]+\.js$/ });
    await v.lands(study.path + tagged);
    assert.equal(await v.panel(), 0);
    await v.follows(about.path);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), ONLY_TAKES_AWAY, 'a gate that cannot answer is taken as a no');
    await nothingKept(v);
    assert.ok(v.errors.length > 0 && v.errors.every((e) => /Failed to load resource/.test(e)), 'the only errors are the file that was blocked');
  }, { errorsOk: true });

  // --- The visitor says no ---

  it('the visitor declines on the page they landed on: nothing is read or kept, and a form carries none', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.answers('no');
    await v.follows(about.path);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    // After a no the one thing a script does is take away what may have been kept.
    assert.deepEqual(await v.reached(), [`storage.removeItem(${KEY})`]);
    await nothingKept(v, 'no');
  });

  // --- The visitor says yes ---

  it('the visitor accepts on the page they landed on: its own address is read at that moment, not before, and the tags arrive', async (open) => {
    // With no list of the tab's addresses, so only the small script on that page can have kept them.
    const v = await open({ lacks: { noList: true } });
    await v.lands(study.path + tagged);
    assert.deepEqual(await v.reached(), [], 'before the yes');
    await nothingKept(v);
    await v.answers('yes');
    assert.deepEqual(await v.kept(), keptTags, 'kept from the moment of the yes, and nothing else with it');
    // The watcher does see a script at work: this is what the yes set going on this page. Beside
    // the tags it looks once for the first page of the visit and the site that led there.
    assert.deepEqual(await v.reached(), ['address', `storage.getItem(${KEY})`, 'list', 'referrer', `storage.setItem(${KEY})`]);
    await v.follows(about.path);
    await v.follows(contact.path);
    sentTags(await v.sends());
    assert.equal(await v.page.evaluate(() => window.__watch.hasList()), false, 'this browser has no such list');
    assert.deepEqual(await v.context.cookies(), [], 'in no cookie');
    assert.deepEqual(await v.local(), { consent: 'yes' }, 'and nowhere that outlasts the tab, but for the gate\'s note of the choice');
  });

  it('the visitor accepts later, on another page: nothing was kept until then; the landing page\'s tags are found afterwards in the tab\'s own list', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.follows(about.path);
    assert.deepEqual(await v.reached(), [], 'before the yes');
    await nothingKept(v);
    await v.answers('yes');
    // The page they accepted on has no tags in its address, and a page with no form reads no other address.
    assert.deepEqual(await v.kept(), {}, 'nothing to keep from this page\'s own address');
    await v.follows(contact.path);
    sentTags(await v.sends());
    assert.deepEqual(await v.kept(), keptTags);
    assert.ok((await v.reached()).includes('list'), 'the watcher saw the form\'s script read the tab\'s list, after the yes');
  });

  it('the same in a browser with no such list: the tags of the landing page are lost, since nothing was kept before the yes', async (open) => {
    const v = await open({ lacks: { noList: true } });
    await v.lands(study.path + tagged);
    await v.follows(about.path);
    await v.answers('yes');
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.kept(), {});
  });

  it('the visitor accepts on the form page: tags in its own address, or in the page that led there, are read from then on', async (open) => {
    const own = await open({ lacks: { noList: true } });
    await own.lands(contact.path + tagged);
    assert.deepEqual(await own.reached(), [], 'before the yes');
    await own.answers('yes');
    assert.deepEqual(await own.kept(), keptTags, 'read when the gate was answered, on this page');
    sentTags(await own.sends());
    const led = await open({ lacks: { noList: true } });
    await led.lands(study.path + tagged);
    await led.follows(contact.path);
    assert.deepEqual(await led.reached(), [], 'before the yes');
    await led.answers('yes');
    sentTags(await led.sends());
  });

  it('a visitor who accepted on an earlier visit: the tags are kept at once, also outside Europe, and arrive', async (open) => {
    for (const zone of ['Europe/London', 'America/New_York']) {
      const v = await open({ zone, choice: 'yes', lacks: { noList: true } });
      await v.lands(study.path + tagged);
      assert.equal(await v.panel(), 0, 'not asked again');
      assert.deepEqual(await v.kept(), keptTags);
      await v.follows(about.path);
      await v.follows(contact.path);
      sentTags(await v.sends());
    }
  });

  it('a visitor who declined on an earlier visit: nothing is read or kept, and a form carries none', async (open) => {
    const v = await open({ choice: 'no' });
    await v.lands(study.path + tagged);
    assert.equal(await v.panel(), 0);
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), [`storage.removeItem(${KEY})`]);
    await nothingKept(v, 'no');
  });

  it('after a yes the first tags of the visit stay, a tag of blanks is none, and a tag is cut at 100 letters', async (open) => {
    const first = await open({ choice: 'yes' });
    await first.lands(study.path + tagged);
    await first.jumps(`${about.path}?utm_source=later&utm_content=banner`);
    await first.jumps(`${contact.path}?utm_source=third`);
    sentTags(await first.sends());
    const blanks = await open({ choice: 'yes', lacks: { noList: true } });
    await blanks.lands(`${study.path}?utm_source=%20%20&utm_campaign=`);
    assert.deepEqual(await blanks.kept(), {});
    await blanks.jumps(about.path + tagged);
    await blanks.follows(contact.path);
    sentTags(await blanks.sends());
    const long = await open({ choice: 'yes', lacks: { noList: true } });
    await long.lands(`${study.path}?utm_source=${'s'.repeat(300)}&utm_id=7&ref=partner&email=someone%40visitor.example`);
    assert.deepEqual(await long.kept(), { [KEY]: JSON.stringify({ utm_source: 's'.repeat(100) }) }, 'a name that is not a campaign tag is not kept');
    // The form's own script cuts in the same place, on a form page that the visitor landed on.
    const onForm = await open({ choice: 'yes', lacks: { noList: true } });
    await onForm.lands(`${contact.path}?utm_source=${'s'.repeat(300)}&utm_id=7`);
    assert.deepEqual(await onForm.kept(), { [KEY]: JSON.stringify({ utm_source: 's'.repeat(100) }) });
    const { landing: _landing, from: _from, ...sentAsTags } = (await onForm.sends()).posted.campaign;
    assert.deepEqual(sentAsTags, { utm_source: 's'.repeat(100) });
  });

  it('after a yes, the form opened in a tab of its own from the page the visitor landed on: the tags arrive', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.answers('yes');
    await v.opensInNewTab(contact.path);
    assert.equal(await v.panel(), 0, 'the new tab knows of the yes');
    sentTags(await v.sends());
  });

  it('a browser that refuses a site its storage: a yes holds for the page it was given on, and for no other', async (open) => {
    const v = await open({ lacks: { noStorage: true } });
    await v.lands(study.path + tagged);
    await v.answers('yes');
    await v.follows(contact.path);
    assert.equal(await v.panel(), 1, 'the next page knows of no yes, and asks again');
    const before = await v.sends();
    sentNothing(before);
    // Asked again on the form page, the visitor accepts there: the page that led here is read, and the tags go with the next form.
    const again = await open({ lacks: { noStorage: true } });
    await again.lands(study.path + tagged);
    await again.follows(contact.path);
    await again.answers('yes');
    assert.ok((await again.reached()).includes('referrer'), 'the watcher saw the form\'s script read the page that led here, after the yes');
    sentTags(await again.sends());
  });

  // --- A yes taken back ---

  it('the visitor accepts, then declines on a later page: what was kept is taken away at once, and a form carries none, though the tab\'s list still names the tags', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.answers('yes');
    assert.deepEqual(await v.kept(), keptTags);
    await v.follows(about.path);
    await v.reached(); // what was reached for while the yes stood is set aside
    v.touched.length = 0;
    await v.reopens();
    await v.answers('no');
    assert.deepEqual(await v.kept(), {}, 'taken away with the no');
    await v.follows(contact.path);
    assert.equal(await v.page.evaluate(() => window.__watch.hasList()), true, 'this browser has the list, and the landing page is in it');
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), [`storage.removeItem(${KEY})`], 'after the no, nothing is read: not storage, not the list, not the page that led here, not an address');
    await nothingKept(v, 'no');
  });

  it('the visitor declines in one tab while a form page stands open in another: the open page sends none', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.answers('yes');
    await v.follows(contact.path);
    assert.deepEqual(await v.kept(), keptTags);
    const formTab = v.page;
    // In a second tab of the same browser the visitor opens the choice again and declines.
    const other = await v.context.newPage();
    await other.goto(server.url + about.path);
    await other.locator('[data-privacy-choices]').first().click();
    await other.locator('.consent [data-consent="no"]').click();
    // The gate tells the open page of it, and what that tab had kept is taken away then,
    // before the visitor does anything there.
    await formTab.waitForFunction(() => Object.keys(window.__watch.kept()).length === 0, null, { timeout: 4000 });
    await other.close();
    await formTab.bringToFront();
    // And the form's script asks again when the form is sent.
    sentNothing(await v.sends());
    assert.deepEqual(await v.kept(), {}, 'and nothing is kept again');
  });

  it('the visitor accepts in one tab while the page they landed on stands open in another: that page reads its own address then, not before', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    assert.deepEqual(await v.reached(), []);
    const landed = v.page;
    const other = await v.context.newPage();
    await other.goto(server.url + about.path);
    await other.locator('.consent [data-consent="yes"]').click();
    await landed.waitForFunction(() => Object.keys(window.__watch.kept()).length === 1, null, { timeout: 4000 });
    await other.close();
    await landed.bringToFront();
    assert.deepEqual(await v.kept(), keptTags);
    await v.follows(contact.path);
    sentTags(await v.sends());
  });

  // --- Brought back by the Back button, as it was ---

  it('Back to a form page that loaded before the yes: its script does not run again, and still sends the tags, since it asks the gate when the form is sent', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.follows(contact.path);
    await v.follows(about.path);
    assert.deepEqual(await v.reached(), [], 'before the yes');
    await v.answers('yes');
    assert.equal(await v.back(contact.path), true, 'the browser brought the page back as it was');
    sentTags(await v.sends());
  }, { using: whole, skip: pressesBack });

  it('Back to a form page that loaded while a yes stood, after a no on another page: it sends none, and reads nothing', async (open) => {
    const v = await open({ lacks: { noNews: true } });
    await v.lands(study.path + tagged);
    await v.answers('yes');
    await v.follows(contact.path);
    assert.deepEqual(await v.kept(), keptTags);
    await v.follows(about.path);
    await v.reopens();
    await v.answers('no');
    await v.reached();
    v.touched.length = 0;
    assert.equal(await v.back(contact.path), true, 'the browser brought the page back as it was');
    assert.deepEqual(await v.kept(), {}, 'the gate tells the page that it is back, and what the tab kept is taken away then');
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), [`storage.removeItem(${KEY})`]);
    await nothingKept(v, 'no');
  }, { using: whole, skip: pressesBack });

  it('a browser that refuses a site its storage: Back to a form page where a yes was given, after a no on another page: the yes is forgotten, and the form sends none', async (open) => {
    const v = await open({ lacks: { noStorage: true } });
    await v.lands(contact.path + tagged);
    await v.answers('yes'); // it holds for this page only: the browser keeps nothing
    await v.follows(about.path);
    assert.equal(await v.panel(), 1, 'the next page asks again');
    await v.answers('no');
    assert.equal(await v.back(contact.path), true, 'the browser brought the page back as it was');
    sentNothing(await v.sends());
  }, { using: whole, skip: pressesBack });

  it('Back to the page the visitor landed on, after a yes on another page: brought back as it was, it keeps the tags of its own address then', async (open) => {
    const v = await open({ lacks: { noList: true, noNews: true } });
    await v.lands(study.path + tagged);
    await v.follows(about.path);
    assert.deepEqual(await v.reached(), [], 'before the yes');
    await v.answers('yes');
    assert.deepEqual(await v.kept(), {});
    assert.equal(await v.back(study.path), true, 'the browser brought the page back as it was');
    assert.deepEqual(await v.kept(), keptTags);
    await v.follows(contact.path);
    sentTags(await v.sends());
  }, { using: whole, skip: pressesBack });

  it('Back to the page the visitor landed on with no answer given: brought back as it was, it still reads and keeps nothing', async (open) => {
    const v = await open();
    await v.lands(study.path + tagged);
    await v.follows(about.path);
    assert.equal(await v.back(study.path), true, 'the browser brought the page back as it was');
    await v.follows(contact.path);
    sentNothing(await v.sends());
    assert.deepEqual(await v.reached(), []);
    await nothingKept(v);
  }, { using: whole, skip: pressesBack });

  await Promise.all(cases);
});

// --- The check command ---------------------------------------------------------------------

const check = (args) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 240000 });

// One replacement in a file of the copied generator, which must be there exactly once.
const swap = (text, find, put) => { assert.equal(text.split(find).length, 2, `the line to break is there once: ${find}`); return text.replace(find, () => put); };

test('the check command names a site as it comes whose pages keep campaign tags all the same, and exits 1', { skip: browser.skip }, () => {
  browser.need();
  // A core that builds every site as if its settings had said "unasked", and records what the settings do say.
  const broken = generatorCopy((edit) => edit('core/build.js', (text) => swap(swap(text,
    "formScript(read('foundation/forms/client.js'), site.campaignTags, {", "formScript(read('foundation/forms/client.js'), 'unasked', {"),
    "site.campaignTags === 'none' ? null : assets.generated('campaign.js', pageScript(site.campaignTags, { forgets: greets(site), forgetAt: greets(site) ? site.forms.action : '' }))", "assets.generated('campaign.js', pageScript('unasked'))")));
  const run = check([path.join(broken, 'bin', 'check.js'), minimal, '--out', tmp('kept-anyway')]);
  // The build's own record still names the right way: only the rows that open the pages can tell.
  assert.match(run.stdout, /Campaign tags: the build's record names the way that the site's settings ask for \("none"\)\s+\| pass/);
  // The form function of a site that keeps none drops the tags that such pages send, so the lead
  // carries none: what the browser keeps shows the fault.
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| MISS\s+\| landed on \/about\/, sent from \/contact\/; tags \{\}; kept in the browser \{"lead-campaign":/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a site as it comes whose scripts only look before the yes, do not keep after it, or go on after a no: each row misses for its own reason', { skip: browser.skip }, () => {
  browser.need();
  const broken = generatorCopy((edit) => edit('core/foundation/forms/campaign.js', (text) => [
    // The form's script looks into the tab's storage before it asks the gate. It sends nothing of it.
    ["  const campaign = () => {\n    const choice = said();\n", "  const campaign = () => {\n    try { sessionStorage.getItem(KEY); } catch { /* looked too early */ }\n    const choice = said();\n"],
    // The form's script goes on after a no.
    ["    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } return {}; }\n", ''],
    ["    if (choice !== 'yes') return {};\n", "    if (!choice) return {};\n"],
    // The small script never keeps anything.
    ["      if (choice !== 'yes') return;\n", "      return;\n"],
  ].reduce((now, [find, put]) => swap(now, find, put), text)));
  const run = check([path.join(broken, 'bin', 'check.js'), sample, '--out', tmp('three-faults')]);
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| MISS\s+\|[^|]*; tags \{\}; kept in the browser \{\}; cookies with a tag 0; a script reached for: storage\.getItem\(lead-campaign\)\s+\|/);
  assert.match(run.stdout, /Campaign tags: after a yes in the consent gate, the tags of the page the visitor landed on go with the form sent later\s+\| MISS\s+\|[^|]*; tags \{\}; kept before the yes \{\}, after it \[\]\s+\|/);
  assert.match(run.stdout, /Campaign tags: after a no, what was kept is taken away and a form carries none\s+\| MISS\s+\| tags \{"utm_source":"check","utm_campaign":"landing"\}; kept while the yes stood \["lead-campaign"\], after the no \{"lead-campaign":/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a site as it comes whose form page leaves in the tab what it kept, after a no, though it sends none', { skip: browser.skip }, () => {
  browser.need();
  const broken = generatorCopy((edit) => edit('core/foundation/forms/campaign.js', (text) => swap(text, "    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } return {}; }\n", "    if (choice === 'no') return {};\n")));
  const run = check([path.join(broken, 'bin', 'check.js'), sample, '--out', tmp('left-after-no')]);
  assert.match(run.stdout, /Campaign tags: after a no, what was kept is taken away and a form carries none\s+\| MISS\s+\| tags \{\}; kept while the yes stood \["lead-campaign"\], after the no \{"lead-campaign":/);
  assert.match(run.stdout, /Campaign tags: after a yes in the consent gate, the tags of the page the visitor landed on go with the form sent later\s+\| pass/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a site as it comes that keeps a campaign tag in a cookie, though no script reaches for storage', { skip: browser.skip }, () => {
  browser.need();
  const broken = generatorCopy((edit) => edit('core/foundation/forms/client.js', (text) => swap(text, "(() => {\n", "(() => {\n  document.cookie = 'came_by=' + (/utm_source=([a-z]+)/.exec(location.search) || [])[1];\n")));
  const run = check([path.join(broken, 'bin', 'check.js'), minimal, '--out', tmp('in-a-cookie')]);
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| MISS\s+\|[^|]*; tags \{\}; kept in the browser \{\}; cookies with a tag 1; a script reached for: nothing\s+\|/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names a site whose form function reads tags from the posting page\'s address unasked, and exits 1', { skip: browser.skip }, () => {
  browser.need();
  // A site as it comes is held by three guards there: the setting that asks for the address to be
  // read, its way with campaign tags ("none"), by which the function drops every tag, and the word
  // for what the visitor's choice let it keep (source_basis, "off" on such a site). All go.
  const broken = generatorCopy((edit) => edit('core/foundation/forms/lead-handler.js', (text) => swap(text, "if (fromAddress && basis === 'recorded' && !saidNo && !keepsNone && input.campaign === undefined && !Object.keys(checked.lead.campaign).length) {", 'if (!saidNo && input.campaign === undefined && !Object.keys(checked.lead.campaign).length) {')));
  const run = check([path.join(broken, 'bin', 'check.js'), minimal, '--out', tmp('from-address')]);
  assert.match(run.stdout, /Campaign tags: with scripts off none is read from the address of the page the form was sent from\s+\| MISS\s+\| tags \{"utm_source":"check","utm_campaign":"plain"\}/);
  assert.match(run.stdout, /Campaign tags: before a visitor accepts, none is kept in the browser, read from it or sent with a form\s+\| MISS/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});
