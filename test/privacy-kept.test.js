// The privacy page of a site whose forms carry "Not you?" names what those forms keep in the
// browser (core/foundation/forms/kept.js), and a site as it comes keeps none of it and gets a
// privacy page that is as it was.
//
// Two kinds of test. Built pages, read as files: the list is there on a site that asked for the
// cookie that recognises a returning visitor, it goes by the site's way, and it is nowhere
// else. And in a real browser, against this repository's stand-in for the host
// (check/server.js): every key that the site's pages and its form function leave in the
// browser, through a whole visit with a form, "Not you?" and a new campaign link, is named
// in the list, and the list names nothing that such a visit does not leave. Every name and
// address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { keptInBrowser, keptSection } from '../core/foundation/forms/kept.js';
import { KEY, CUT_KEY, MARK_KEY, KNOWN_KEY, SENT_KEY } from '../core/foundation/forms/campaign.js';
import { CHOICE_KEY } from '../core/foundation/consent/gate.js';
import { CHOICE_FIELD } from '../core/foundation/forms/choice.js';
import { VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import { S } from '../core/foundation/strings.js';
import fs from 'node:fs';
import path from 'node:path';
import { browserTests, built, copyOf, minimal, read, root, sample, tmp } from './helpers.js';

const build = (siteDir) => buildSite({ siteDir, outDir: tmp('privacy-kept'), quiet: true });
const asking = (from, more) => copyOf(from, (edit) => edit('site.json', (site) => { site.forms.visitor_cookie = true; more?.(site); }));
const privacyOf = (b) => read(b, b.manifest.pages.find((p) => p.path === b.site.urls.privacyPath).file);
const mainOf = (html) => /<main[\s\S]*<\/main>/.exec(html)[0];
// The section the build adds, from its heading to the end of the page's words.
const sectionOf = (html) => {
  const at = html.indexOf(`<h2 id="what-this-site-keeps-in-your-browser">`);
  return at < 0 ? '' : html.slice(at, html.indexOf('</div>', at));
};
// The names the list gives, each with the words of its own line.
const unesc = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, '\'');
const linesOf = (html) => new Map([...sectionOf(html).matchAll(/<li><p><strong><code>([^<]+)<\/code><\/strong>, ([^<]*)\.<\/p><p>([^<]*)<\/p><\/li>/g)].map((m) => [m[1], { where: unesc(m[2]), text: unesc(m[3]) }]));
const ALL = [VISITOR_COOKIE, KNOWN_KEY, MARK_KEY, KEY, CUT_KEY];

// ---------------------------------------------------------------------------
// Built pages
// ---------------------------------------------------------------------------

test('a site as it comes: its privacy page names none of it, and its words are the page\'s own', async () => {
  for (const from of [sample, minimal]) {
    const b = await built(from);
    const html = privacyOf(b);
    assert.equal(sectionOf(html), '', 'the list was added');
    for (const name of [...ALL, S.kept.heading]) assert.ok(!html.includes(name), `the page names ${name}`);
    assert.deepEqual(keptInBrowser(b.site), []);
    assert.equal(keptSection(b.site), null);
    assert.ok(!b.warnings.some((w) => /what (they|this site's forms) keep in a visitor's browser/.test(w)), 'a note about the list');
    // A site that says no to the cookie in so many words builds the same privacy page.
    const refusing = await build(copyOf(from, (edit) => edit('site.json', (s) => { s.forms.visitor_cookie = false; })));
    assert.equal(privacyOf(refusing), html);
  }
});

test('with the cookie on, the privacy page is the same page with the list added after its own words, and nothing else changed in it', async () => {
  for (const from of [sample, minimal]) {
    const plain = await built(from);
    const on = await build(asking(from));
    const before = mainOf(privacyOf(plain));
    const after = mainOf(privacyOf(on));
    const added = sectionOf(after);
    assert.ok(added, 'no list');
    // Take out the list, and the line break that joins it to the page's words: what is left is
    // the page as it was, letter for letter, bar the line the layout adds for the list in the
    // page's own list of sections (a journal's rail), if any.
    const rest = after.replace(`\n${added}`, '').replace(/<li><a href="#what-this-site-keeps-in-your-browser">[^<]*<\/a><\/li>/, '');
    assert.equal(rest, before);
    // The list comes after the page's own words, inside them.
    const words = /<div class="prose">([\s\S]*?)<\/div>/.exec(after)[1];
    assert.ok(words.trimEnd().endsWith(added.trimEnd()), 'the list is not at the end of the page\'s words');
    // No other page names it.
    for (const p of on.manifest.pages.filter((x) => x.path !== on.site.urls.privacyPath)) {
      assert.equal(sectionOf(read(on, p.file)), '', `${p.path} carries the list`);
    }
    assert.ok(on.warnings.some((w) => w.startsWith(`the privacy page (${on.site.urls.privacyPath}) ends with a list the build adds`)), 'no note that the build adds it');
  }
});

test('the list names each mark, where it is kept and what it is for, by the site\'s way', async () => {
  // The sample: a consent panel, so campaign tags wait for a yes.
  const panel = linesOf(privacyOf(await build(asking(sample))));
  assert.deepEqual([...panel.keys()], [VISITOR_COOKIE, KNOWN_KEY, MARK_KEY, KEY, CUT_KEY, SENT_KEY, CHOICE_KEY]);
  const local = S.kept.local;
  assert.equal(panel.get(VISITOR_COOKIE).where, 'a cookie');
  for (const k of [KNOWN_KEY, MARK_KEY, SENT_KEY, CHOICE_KEY]) assert.equal(panel.get(k).where, local, k);
  for (const k of [KEY, CUT_KEY]) assert.match(panel.get(k).where, /sessionStorage/, k);
  // What each holds and what it is for, in words a reader can check against the code.
  assert.match(panel.get(VISITOR_COOKIE).text, /random number and its signature[\s\S]*after you send a form[\s\S]*180 days[\s\S]*"Not you\?"[\s\S]*only if you accepted/);
  assert.match(panel.get(KNOWN_KEY).text, /The word "1"[\s\S]*knows this browser[\s\S]*take the cookie away at once/);
  assert.match(panel.get(MARK_KEY).text, /random number, new each time someone presses "Not you\?"[\s\S]*Only that press writes it[\s\S]*Every page of this site reads it, for every visitor[\s\S]*clears the earlier visitor's greeting[\s\S]*entry of the tab's history/);
  assert.match(panel.get(KEY).text, /campaign tags[\s\S]*number of the last press[\s\S]*only after you accepted[\s\S]*until the tab is closed/);
  assert.match(panel.get(CUT_KEY).text, /presses "Not you\?", whatever was chosen[\s\S]*number of that press, its time[\s\S]*not their addresses[\s\S]*none of the earlier visitor's[\s\S]*until the tab is closed[\s\S]*only after you accepted/);
  assert.match(panel.get(CHOICE_KEY).text, /answer in "Privacy choices": the word yes or no/);
  // The thank-you line's note of what was sent: what it holds, that it holds nothing of the person, and when it goes.
  assert.match(panel.get(SENT_KEY).text, /short name of what it asked for and the day[\s\S]*nothing about you[\s\S]*same rule as the campaign tags[\s\S]*decline[\s\S]*Global Privacy Control[\s\S]*"Not you\?"/);
  assert.match(panel.get(KEY).text, /first page of this site[\s\S]*name alone of the website whose link brought you/);
  const panelHtml = sectionOf(privacyOf(await build(asking(sample))));
  assert.ok(panelHtml.includes(`hidden field named <code>${CHOICE_FIELD}</code>`), 'the form\'s hidden field is not named');
  // Of the field, the enquiry keeps one word: whether what brought the visitor could be kept (its source_basis).
  assert.match(panelHtml, /Of it, your enquiry keeps one word: whether where you came from could be kept with it/);
  assert.ok(panelHtml.includes(S.kept.others.replace(/"/g, '&quot;')), 'no word that a counting tool is not in the list');

  // The same site set as serving no place with a consent rule: tags kept unless there is a no.
  const unasked = linesOf(privacyOf(await build(asking(sample, (s) => { s.serves = { only_places_without_consent_rule: true }; }))));
  assert.deepEqual([...unasked.keys()], [VISITOR_COOKIE, KNOWN_KEY, MARK_KEY, KEY, CUT_KEY, SENT_KEY, CHOICE_KEY]);
  assert.match(unasked.get(VISITOR_COOKIE).text, /not set if you declined/);
  assert.match(unasked.get(KEY).text, /not kept if you declined/);
  assert.ok(!/only after you accepted/.test(unasked.get(CUT_KEY).text));

  // A site with no consent gate keeps no campaign tags: no line for them, nor for the gate's answer.
  const bare = await build(asking(minimal));
  assert.equal(bare.site.campaignTags, 'none');
  const lines = linesOf(privacyOf(bare));
  assert.deepEqual([...lines.keys()], [VISITOR_COOKIE, KNOWN_KEY, MARK_KEY]);
  assert.match(lines.get(VISITOR_COOKIE).text, /not set if your browser sends a Global Privacy Control signal/);
  assert.match(lines.get(MARK_KEY).text, /Every page with a form reads it/);
  const bareHtml = sectionOf(privacyOf(bare));
  assert.match(bareHtml, /whether your browser sends a Global Privacy Control signal/);
  assert.ok(!bareHtml.includes(S.kept.others.replace(/"/g, '&quot;')));
});

test('a cookie asked for where the form goes to another host keeps nothing, and the page names nothing', async () => {
  const b = await build(asking(sample, (s) => { s.forms.action = 'https://forms.elsewhere.example/lead'; }));
  assert.equal(sectionOf(privacyOf(b)), '');
});

test('where the privacy page is not one of the site\'s own pages, the build says what is left unnamed', async () => {
  const b = await build(asking(sample, (s) => { s.legal.privacy = '/privacy-notice/'; }));
  const note = b.warnings.find((w) => w.startsWith('this site\'s forms carry "Not you?", but its privacy page'));
  assert.ok(note, 'no note');
  for (const name of ALL) assert.ok(note.includes(name), `the note leaves out ${name}`);
});

test('the list\'s heading never takes an id that the page\'s own words use', () => {
  const site = { origin: 'https://a.example', forms: { visitorCookie: true, action: '/api/lead' }, tags: [], campaignTags: 'none' };
  const kept = keptSection(site, ['what-this-site-keeps-in-your-browser', 'what-this-site-keeps-in-your-browser-2']);
  assert.equal(kept.heading.id, 'what-this-site-keeps-in-your-browser-3');
  assert.ok(kept.html.includes('<h2 id="what-this-site-keeps-in-your-browser-3">'));
});

test('the lead store\'s list for whoever writes a privacy page names each of them too', () => {
  const readme = fs.readFileSync(path.join(root, 'lead-store', 'README.md'), 'utf8');
  const start = readme.indexOf('### What a privacy page could state');
  const list = readme.slice(start, readme.indexOf('\n## ', start));
  const line = list.split('\n').find((l) => l.startsWith('- What the browser keeps'));
  assert.ok(line, 'no line for what the browser keeps');
  for (const name of [KNOWN_KEY, MARK_KEY, KEY, CUT_KEY, CHOICE_KEY]) assert.ok(line.includes(`\`${name}\``), `the line leaves out ${name}`);
  assert.match(readme, /`__Host-lv`/);
  assert.match(line, /hidden field `consent`/);
});

// ---------------------------------------------------------------------------
// In a real browser: what a whole visit leaves is what the list names
// ---------------------------------------------------------------------------

const browser = browserTests();
const TAGGED = '?utm_source=spring-letter&utm_medium=email&utm_campaign=retrofit';
const NEW_TAGGED = '?utm_source=partner-site&utm_medium=referral&utm_campaign=winter';

for (const [name, more, choice] of [['consent panel, accepted', null, 'yes'], ['serving no place with a consent rule', (s) => { s.serves = { only_places_without_consent_rule: true }; }, null]]) {
  test(`${name}: every key a visit leaves in the browser is named on the privacy page, and the page names no other`, { skip: browser.skip }, async () => {
    browser.need();
    const b = await build(asking(sample, more));
    const listed = linesOf(privacyOf(b));
    const server = await startServer({ dir: b.out });
    const chrome = await browser.chromium.launch();
    try {
      const url = server.url;
      const context = await chrome.newContext(choice ? { storageState: { cookies: [], origins: [{ origin: url, localStorage: [{ name: CHOICE_KEY, value: choice }] }] } } : {});
      await context.route((u) => u.origin !== url && u.protocol !== 'about:', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      const seen = new Set();
      const fields = new Set();
      const look = async (page) => {
        for (const k of await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)])) seen.add(k);
        for (const c of await context.cookies()) seen.add(c.name);
        for (const f of await page.evaluate(() => [...document.querySelectorAll('form[data-lead-form] input[type="hidden"]')].map((i) => i.name))) fields.add(f);
      };
      const goes = async (page, to) => { await page.goto(url + to); await page.waitForLoadState('load'); await page.waitForTimeout(300); await look(page); };
      const contact = b.manifest.pages.find((p) => p.kind === 'contact').path;
      const about = b.manifest.pages.find((p) => p.kind === 'about').path;
      const page = await context.newPage();
      const other = await context.newPage();
      // A campaign link, a page with no form, a form sent, the greeting on the next look.
      await goes(page, `${about}${TAGGED}`);
      await goes(other, about);
      await goes(page, contact);
      const form = page.locator('form[data-lead-form]').first();
      await form.locator('input[name="name"]').fill('Ines Varga');
      await form.locator('input[name="email"]').fill('ines.varga@visitor.example');
      await page.waitForTimeout(1600);
      await form.locator('button[type="submit"]').first().click();
      await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
      await goes(page, contact);
      await page.locator('form[data-lead-form] .lead-form__known').waitFor({ state: 'visible', timeout: 8000 });
      await look(page);
      // "Not you?", heard in the other tab; then the next person's own campaign link.
      const done = page.waitForResponse((r) => r.request().method() === 'DELETE');
      await page.locator('form[data-lead-form] .lead-form__forget').first().click();
      await done;
      await page.waitForTimeout(500);
      await look(page);
      await look(other);
      await goes(other, `${about}${NEW_TAGGED}`);
      await goes(other, contact);

      const unnamed = [...seen].filter((k) => !listed.has(k));
      assert.deepEqual(unnamed, [], 'left in the browser and not named on the privacy page');
      // Each line of the list was seen, bar the gate's answer where nobody chose.
      const unseen = [...listed.keys()].filter((k) => !seen.has(k));
      assert.deepEqual(unseen, choice ? [] : [CHOICE_KEY], 'named on the privacy page and never seen');
      // The form's hidden fields: the one that tells the choice is the one the page names.
      assert.ok(fields.has(CHOICE_FIELD), 'the form carries no field for the choice');
      assert.ok(sectionOf(privacyOf(b)).includes(`<code>${CHOICE_FIELD}</code>`));
    } finally {
      await chrome.close();
      await server.close();
    }
  });
}
