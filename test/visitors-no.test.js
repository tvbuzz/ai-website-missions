// A visitor's no holds for all that a lead form keeps about them: the campaign tags of the
// link that brought them, and the cookie that recognises a returning visitor. Seven rules,
// one test each, tried on built sites against this repository's stand-in for the host
// (check/server.js), which runs the built form function; all but the sixth in a real browser:
//
//   1  campaign tags, on a site set as serving no place with a consent rule: none kept, what
//      was kept taken away and none sent for a visitor who declined or whose browser sends
//      Global Privacy Control; with scripts off the function goes by the browser's own header
//   2  the cookie: a visitor who declined gets none when they send a form, and the next form
//      takes away one that the browser still holds
//   3  who gets the cookie and the greeting at all: on a site with a consent panel only a
//      visitor who accepted; on a site set as serving no place with a consent rule everyone
//      but a visitor who said no
//   4  "Not you?": the next person's form from that tab carries none of the earlier
//      visitor's campaign tags
//   5  a no takes away a visitor cookie that the browser already holds, at once and before
//      any form is sent: a click on Decline, on a page with a form or without, here or in
//      another tab, and Global Privacy Control turned on later, on the next page with a form
//   6  a site built to keep no campaign tags keeps none, whoever sent the post: a hand-made
//      post with a campaign field reaches the store with none
//   7  what brought the visitor (tags, first page, referring site) and the line of thanks in
//      a form's place for a returning visitor: kept only after a yes, never with Global Privacy
//      Control, and taken away by a no or "Not you?"
//
// The sites differ in two settings only (site.json): forms.visitor_cookie, which asks for the
// cookie, and serves.only_places_without_consent_rule. Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { VISITOR_COOKIE } from '../core/foundation/forms/names.js';
import fs from 'node:fs';
import path from 'node:path';
import { browserTests, copyOf, minimal, sample, tmp } from './helpers.js';

// The sketch of the deploy settings that a build writes beside the site.
const sketch = (out) => JSON.parse(fs.readFileSync(path.join(out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));

const ADDRESS = '/api/lead';
const TAGGED = '?utm_source=spring-letter&utm_medium=email&utm_campaign=retrofit';
const TAGS = { utm_source: 'spring-letter', utm_medium: 'email', utm_campaign: 'retrofit' };
const OTHER_TAGGED = '?utm_source=partner-site&utm_medium=referral';
const OTHER_TAGS = { utm_source: 'partner-site', utm_medium: 'referral' };

// The sample has a counting tag, and so a consent panel; the small fixture has neither.
const settings = ({ cookie = false, unasked = false }) => (edit) => edit('site.json', (site) => {
  if (cookie) site.forms.visitor_cookie = true;
  if (unasked) site.serves = { only_places_without_consent_rule: true };
});
const SITES = {
  panel: () => copyOf(sample, settings({ cookie: true })),
  unasked: () => copyOf(sample, settings({ cookie: true, unasked: true })),
  unaskedNoPanel: () => copyOf(minimal, settings({ cookie: true, unasked: true })),
  noPanel: () => copyOf(minimal, settings({ cookie: true })),
  // The small fixture as it comes: no consent panel, so it keeps no campaign tags.
  keepsNone: () => copyOf(minimal, () => {}),
};

const browser = browserTests();
let chrome = null;
const servers = new Map();
// Each site is built and served once, for all the tests.
async function serving(name) {
  if (!servers.has(name)) {
    servers.set(name, (async () => {
      const b = await buildSite({ siteDir: SITES[name](), outDir: tmp('visitors-no'), quiet: true });
      const server = await startServer({ dir: b.out });
      const page = (kind) => b.manifest.pages.find((p) => p.kind === kind);
      const [study, about, contact] = [page('case_study') || page('service'), page('about'), page('contact')];
      assert.ok(study && !study.forms && about && !about.forms && contact?.forms, 'two pages with no form, and the contact page with one');
      return { name, server, leads: server.leads, study: study.path, about: about.path, contact: contact.path, way: b.manifest.campaign_tags, vars: sketch(b.out).vars };
    })());
  }
  return servers.get(name);
}
test.after(async () => {
  await chrome?.close();
  for (const s of servers.values()) await (await s).server.close();
});

let n = 0;
// One browser on one site. Europe is where the sample's panel opens by itself.
async function comes(site, { zone = 'Europe/London', choice, gpc = false, scripts = true } = {}) {
  browser.need();
  chrome ||= await browser.chromium.launch();
  const url = site.server.url;
  const context = await chrome.newContext({
    viewport: { width: 1366, height: 900 }, timezoneId: zone, javaScriptEnabled: scripts,
    // A browser with Global Privacy Control on says so to a page's scripts and, in a header, to every host.
    ...(gpc ? { extraHTTPHeaders: { 'Sec-GPC': '1' } } : {}),
    ...(choice ? { storageState: { cookies: [], origins: [{ origin: url, localStorage: [{ name: 'consent', value: choice }] }] } } : {}),
  });
  if (gpc) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true }));
  // The sample's counting tag lives on another host: answered here with an empty script.
  await context.route((u) => u.origin !== url, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const asked = [];
  const errors = [];
  context.on('request', (r) => { if (new URL(r.url()).pathname === ADDRESS) asked.push(r.method()); });
  const v = {
    context, asked, errors,
    open: async () => {
      const page = await context.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      return page;
    },
    goes: async (page, to) => { await page.goto(url + to); await page.waitForLoadState('load'); await page.waitForTimeout(300); },
    // Follows the site's own link, as a visitor does.
    follows: async (page, to) => {
      await page.locator(`a[href="${to}"]`).first().click();
      await page.waitForURL((u) => u.pathname === to);
      await page.waitForLoadState('load');
      await page.waitForTimeout(300);
    },
    declines: async (page) => {
      if (!await page.locator('.consent').count()) await page.locator('[data-privacy-choices]').first().click();
      await page.locator('.consent [data-consent="no"]').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('consent')), 'no', 'the visitor declined');
    },
    accepts: async (page) => {
      if (!await page.locator('.consent').count()) await page.locator('[data-privacy-choices]').first().click();
      await page.locator('.consent [data-consent="yes"]').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('consent')), 'yes', 'the visitor accepted');
    },
    // What the tab keeps for the site: where the campaign tags are kept.
    // The tags the tab keeps, without the first page and the referring site that go with them
    // (lead-sources.test.js and not-you-tabs.test.js look at those). Null when the tab keeps nothing at all.
    kept: (page) => page.evaluate(() => {
      const raw = sessionStorage.getItem('lead-campaign');
      if (raw === null) return null;
      const { landing, from, ...rest } = JSON.parse(raw);
      return JSON.stringify(rest);
    }),
    cookie: async () => (await context.cookies()).find((c) => c.name === VISITOR_COOKIE),
    // Fills the page's first form and sends it. Gives back the lead as the store received it.
    sends: async (page) => {
      const email = `visitor.${n += 1}@visitor.example`;
      const form = page.locator('form[data-lead-form]').first();
      // A visitor who asked for this form's offer from this browser before sees a line of thanks
      // in its place (campaign.js, sentOf), with a button that brings the form back.
      const again = form.locator('.lead-form__sent button');
      if (await again.isVisible()) await again.click();
      await form.locator('input[name="name"]').fill('Ines Varga');
      await form.locator('input[name="email"]').fill(email);
      if (scripts) {
        await page.waitForTimeout(1600); // a form filled faster than a person types is refused
        await form.locator('button[type="submit"]').first().click();
        await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
      } else {
        await form.locator('input[name="email"]').press('Enter');
        await page.waitForURL((u) => u.pathname.startsWith('/thanks/'));
      }
      const lead = site.leads.find((l) => l.email === email);
      assert.ok(lead, 'the lead reached the store');
      return lead;
    },
    // Whether the page's first form greets a returning visitor, once the function has had time to answer.
    greeted: async (page) => {
      await page.waitForTimeout(500);
      return page.evaluate(() => document.querySelector('form[data-lead-form] .lead-form__known').hidden === false);
    },
    // Waits for the page to ask the form function to forget this browser, while `act` runs.
    forgotten: async (page, act, said) => {
      const done = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'DELETE', { timeout: 5000 }).catch(() => null);
      await act();
      const response = await done;
      assert.ok(response, `${said}: the page did not ask the form function to forget the browser`);
      assert.equal(response.status(), 200, `${said}: the function did not forget the browser`);
    },
    // Turns Global Privacy Control on in this browser, for every page opened from now on.
    signals: async () => {
      await context.setExtraHTTPHeaders({ 'Sec-GPC': '1' });
      await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true }));
    },
    notYou: async (page) => {
      const done = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'DELETE');
      await page.locator('form[data-lead-form] .lead-form__forget').first().click();
      await done;
      await page.locator('form[data-lead-form] [data-form-status]').first().waitFor({ state: 'visible' });
    },
  };
  return v;
}
// One visit after another, each in a browser of its own that is closed afterwards; no page may report an error.
async function each(site, visits) {
  for (const [how, options, fn] of visits) {
    const v = await comes(site, options);
    try {
      await fn(v, how);
      assert.deepEqual(v.errors, [], `${site.name}, ${how}: a page reported an error`);
    } finally { await v.context.close(); }
  }
}

// ---------------------------------------------------------------------------
// 1
// ---------------------------------------------------------------------------

test('1. campaign tags, on a site set as serving no place with a consent rule: none is kept or sent for a visitor who declined or whose browser sends Global Privacy Control, and what was kept is taken away', { skip: browser.skip }, async () => {
  const site = await serving('unasked');
  await each(site, [
    ['no answer', {}, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.study + TAGGED);
      assert.equal(await page.locator('.consent').count(), 1, 'the panel stands open, unanswered');
      await v.follows(page, site.about);
      await v.follows(page, site.contact);
      assert.equal(await v.kept(page), JSON.stringify(TAGS), `${how}: the tags are kept, as before`);
      assert.deepEqual((await v.sends(page)).campaign, TAGS, `${how}: and sent, as before`);
    }],
    ['declined after the tags were kept', {}, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.study + TAGGED);
      assert.equal(await v.kept(page), JSON.stringify(TAGS), 'kept until the visitor answers');
      await v.declines(page);
      assert.equal(await v.kept(page), null, `${how}: what was kept is taken away at the click`);
      await v.follows(page, site.about);
      await v.follows(page, site.contact);
      assert.equal(await v.kept(page), null, `${how}: and nothing is kept again from the tab's list of addresses`);
      assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: the form carries none`);
      assert.equal(await v.kept(page), null);
    }],
    ['declined on the page with the form', {}, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.contact + TAGGED);
      assert.equal(await v.kept(page), JSON.stringify(TAGS));
      await v.declines(page);
      assert.equal(await v.kept(page), null, `${how}: taken away at the click`);
      assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: though this page's own address names the tags`);
    }],
    ['declined on an earlier visit', { choice: 'no' }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.study + TAGGED);
      assert.equal(await v.kept(page), null, `${how}: the small script keeps none`);
      await v.follows(page, site.contact);
      assert.equal(await v.kept(page), null, `${how}: nor does the form's`);
      assert.deepEqual((await v.sends(page)).campaign, {}, how);
    }],
    ['Global Privacy Control', { gpc: true }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.study + TAGGED);
      assert.equal(await v.kept(page), null, `${how}: the small script keeps none`);
      await v.follows(page, site.contact);
      assert.equal(await v.kept(page), null, `${how}: nor does the form's`);
      assert.deepEqual((await v.sends(page)).campaign, {}, how);
    }],
    ['Global Privacy Control, and accepted in the panel all the same', { gpc: true, choice: 'yes' }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.contact + TAGGED);
      assert.equal(await v.kept(page), null, how);
      assert.deepEqual((await v.sends(page)).campaign, {}, how);
    }],
    // With scripts off the function reads the tags from the address of the page that the form was sent from.
    ['scripts off', { scripts: false }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.contact + TAGGED);
      assert.deepEqual((await v.sends(page)).campaign, TAGS, `${how}: the function reads them from the address, as before`);
    }],
    ['scripts off and Global Privacy Control', { scripts: false, gpc: true }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, site.contact + TAGGED);
      assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: the function goes by the browser's header and reads none`);
    }],
  ]);

  // A site of that kind with no panel: there is nobody to decline to, and only the browser's signal is a no.
  const bare = await serving('unaskedNoPanel');
  await each(bare, [
    ['no panel, no signal', {}, async (v, how) => {
      const page = await v.open();
      await v.goes(page, bare.study + TAGGED);
      await v.follows(page, bare.contact);
      assert.deepEqual((await v.sends(page)).campaign, TAGS, how);
    }],
    ['no panel, Global Privacy Control', { gpc: true }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, bare.study + TAGGED);
      assert.equal(await v.kept(page), null, how);
      await v.follows(page, bare.contact);
      assert.deepEqual((await v.sends(page)).campaign, {}, how);
      assert.equal(await v.kept(page), null, how);
    }],
  ]);
});

// ---------------------------------------------------------------------------
// 2
// ---------------------------------------------------------------------------

test('2. the visitor cookie after a decline: a visitor who declined gets none when they send a form, and one that the browser still holds is taken away with the next form', { skip: browser.skip }, async () => {
  for (const name of ['panel', 'unasked']) {
    const site = await serving(name);
    await each(site, [
      ['declined, then sent a form', {}, async (v, how) => {
        const page = await v.open();
        await v.goes(page, site.contact);
        await v.declines(page);
        const lead = await v.sends(page);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the function gave the browser the cookie`);
        assert.equal(lead.visitor, undefined, `${name}, ${how}: the lead carries a visitor number`);
        // And on the return the form does not greet, and the function is not asked.
        v.asked.length = 0;
        await v.goes(page, site.contact);
        assert.equal(await v.greeted(page), false, `${name}, ${how}`);
        assert.deepEqual(v.asked, [], `${name}, ${how}: the page asked the function about a visitor who declined`);
      }],
      ['accepted and sent a form, then declined and sent another', { choice: 'yes' }, async (v, how) => {
        const page = await v.open();
        await v.goes(page, site.contact);
        const first = await v.sends(page);
        assert.ok(await v.cookie() && first.visitor, `${name}, ${how}: a visitor who accepted has the cookie`);
        await v.goes(page, site.contact);
        assert.equal(await v.greeted(page), true, `${name}, ${how}: and is greeted on the return`);
        await v.declines(page);
        assert.equal(await v.greeted(page), false, `${name}, ${how}: the greeting goes with the decline`);
        const second = await v.sends(page);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the form sent after the decline took the cookie away`);
        assert.equal(second.visitor, undefined, `${name}, ${how}: and is not tied to the one before`);
      }],
    ]);
  }
});

// ---------------------------------------------------------------------------
// 3
// ---------------------------------------------------------------------------

test('3. who gets the visitor cookie and the greeting: on a site with a consent panel only a visitor who accepted, on a site set as serving no place with a consent rule everyone but a visitor who said no', { skip: browser.skip }, async () => {
  // Sends a form, comes back to the page, and says what the visitor got.
  const got = async (v, site) => {
    const page = await v.open();
    await v.goes(page, site.contact);
    const lead = await v.sends(page);
    const cookie = Boolean(await v.cookie());
    assert.equal(Boolean(lead.visitor), cookie, 'a lead carries a visitor number where the browser got the cookie, and only there');
    v.asked.length = 0;
    await v.goes(page, site.contact);
    const greeting = await v.greeted(page);
    return { cookie, greeting, asked: v.asked.includes('GET') };
  };
  const all = { cookie: true, greeting: true, asked: true };
  const none = { cookie: false, greeting: false, asked: false };

  const panel = await serving('panel');
  await each(panel, [
    ['the panel is open and unanswered', {}, async (v, how) => assert.deepEqual(await got(v, panel), none, `panel, ${how}`)],
    ['outside Europe, where the panel does not open by itself', { zone: 'America/New_York' }, async (v, how) => assert.deepEqual(await got(v, panel), none, `panel, ${how}`)],
    ['accepted', { choice: 'yes' }, async (v, how) => assert.deepEqual(await got(v, panel), all, `panel, ${how}`)],
    ['accepted outside Europe, by the link to the privacy choices', { zone: 'America/New_York' }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, panel.contact);
      await v.accepts(page);
      await page.close();
      assert.deepEqual(await got(v, panel), all, `panel, ${how}`);
    }],
    ['accepted, with Global Privacy Control', { choice: 'yes', gpc: true }, async (v, how) => assert.deepEqual(await got(v, panel), none, `panel, ${how}`)],
    ['scripts off', { scripts: false }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, panel.contact);
      const lead = await v.sends(page);
      assert.equal(await v.cookie(), undefined, `panel, ${how}: no script could say that the visitor accepted`);
      assert.equal(lead.visitor, undefined, `panel, ${how}`);
    }],
  ]);

  const unasked = await serving('unasked');
  await each(unasked, [
    ['the panel is open and unanswered', {}, async (v, how) => assert.deepEqual(await got(v, unasked), all, `unasked, ${how}`)],
    ['outside Europe', { zone: 'America/New_York' }, async (v, how) => assert.deepEqual(await got(v, unasked), all, `unasked, ${how}`)],
    ['accepted', { choice: 'yes' }, async (v, how) => assert.deepEqual(await got(v, unasked), all, `unasked, ${how}`)],
    ['declined', { choice: 'no' }, async (v, how) => assert.deepEqual(await got(v, unasked), none, `unasked, ${how}`)],
    ['Global Privacy Control', { gpc: true }, async (v, how) => assert.deepEqual(await got(v, unasked), none, `unasked, ${how}`)],
    ['scripts off', { scripts: false }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, unasked.contact);
      const lead = await v.sends(page);
      assert.ok(await v.cookie() && lead.visitor, `unasked, ${how}: the form says that its site asks nobody`);
    }],
    ['scripts off and Global Privacy Control', { scripts: false, gpc: true }, async (v, how) => {
      const page = await v.open();
      await v.goes(page, unasked.contact);
      const lead = await v.sends(page);
      assert.equal(await v.cookie(), undefined, `unasked, ${how}`);
      assert.equal(lead.visitor, undefined, `unasked, ${how}`);
    }],
  ]);

  // A site with no panel has nobody to say yes or no to: the cookie is set unless the browser says no.
  const bare = await serving('noPanel');
  await each(bare, [
    ['no panel', {}, async (v, how) => assert.deepEqual(await got(v, bare), all, how)],
    ['no panel, Global Privacy Control', { gpc: true }, async (v, how) => assert.deepEqual(await got(v, bare), none, how)],
  ]);
});

// ---------------------------------------------------------------------------
// 4
// ---------------------------------------------------------------------------

test('4. "Not you?": the next person\'s form from that tab carries none of the earlier visitor\'s campaign tags, and neither does one from another tab that stood open', { skip: browser.skip }, async () => {
  for (const [name, options] of [['panel', { choice: 'yes' }], ['unasked', {}]]) {
    const site = await serving(name);
    await each(site, [
      ['the tab it is pressed in', options, async (v, how) => {
        const page = await v.open();
        await v.goes(page, site.study + TAGGED);
        await v.follows(page, site.contact);
        assert.deepEqual((await v.sends(page)).campaign, TAGS, `${name}, ${how}: the first visitor's form carries the tags of the link that brought them`);
        assert.ok(await v.cookie());
        await v.goes(page, site.contact);
        assert.equal(await v.greeted(page), true, `${name}, ${how}: on the return the form greets`);
        assert.equal(await v.kept(page), JSON.stringify(TAGS), 'and the tab still keeps the tags');
        await v.notYou(page);
        assert.equal(await v.kept(page), null, `${name}, ${how}: the press took away what the tab kept`);
        // The next person writes in the form as it stands.
        assert.deepEqual((await v.sends(page)).campaign, {}, `${name}, ${how}: the next form from the tab carries the earlier visitor's tags`);
        // And after reading on: the tab's list of addresses still names the tags, and none is taken from it.
        await v.goes(page, site.about);
        await v.follows(page, site.contact);
        // Of the earlier visitor's visit nothing is kept again from the tab's own list: no tag, and not
        // the page their link opened. The page the next person opened first after the press may be noted.
        const again = JSON.parse(await page.evaluate(() => sessionStorage.getItem('lead-campaign')) || '{}');
        assert.deepEqual(Object.keys(again).filter((k) => k.startsWith('utm_') || k === 'from'), [], `${name}, ${how}: nothing is kept again from the tab's own list`);
        assert.notEqual(again.landing, site.study, `${name}, ${how}: nor the earlier visitor's first page`);
        assert.deepEqual((await v.sends(page)).campaign, {}, `${name}, ${how}: nor sent`);
        // A form with scripts failing would be posted plainly: it carries an empty field, so that the function reads no tags from an address either.
        assert.equal(await page.evaluate(() => document.querySelector('form[data-lead-form]').elements.campaign?.value), '', `${name}, ${how}`);
      }],
      ['another tab that stood open on a page with a form', options, async (v, how) => {
        const [here, there] = [await v.open(), await v.open()];
        await v.goes(there, site.contact + OTHER_TAGGED);
        assert.equal(await v.kept(there), JSON.stringify(OTHER_TAGS), 'the other tab keeps the tags of its own link');
        await v.goes(here, site.contact + TAGGED);
        await v.sends(here);
        await v.goes(here, site.contact);
        assert.equal(await v.greeted(here), true);
        await v.notYou(here);
        await there.waitForFunction(() => sessionStorage.getItem('lead-campaign') === null, null, { timeout: 5000 }).catch(() => {});
        assert.equal(await v.kept(there), null, `${name}, ${how}: the press reached the other tab, and what it kept is gone`);
        assert.deepEqual((await v.sends(there)).campaign, {}, `${name}, ${how}: a form from it carries none`);
      }],
    ]);
  }
});

// ---------------------------------------------------------------------------
// 5
// ---------------------------------------------------------------------------

test('5. a no takes away a visitor cookie that the browser already holds, at once: a click on Decline, on a page with a form or without, here or in another tab, and Global Privacy Control turned on later, on the next page with a form', { skip: browser.skip }, async () => {
  // A visitor who may have the cookie sends a form and has it.
  const hasCookie = async (v, site, page) => {
    await v.goes(page, site.contact);
    const lead = await v.sends(page);
    assert.ok(await v.cookie() && lead.visitor, `${site.name}: the visitor has the cookie`);
    // After a form the page asks the function anew, and notes that it knew this browser.
    await page.waitForFunction(() => localStorage.getItem('lead-known') === '1', null, { timeout: 5000 }).catch(() => {});
    assert.equal(await page.evaluate(() => localStorage.getItem('lead-known')), '1', `${site.name}: the page noted that the function knew this browser`);
  };
  for (const [name, options] of [['panel', { choice: 'yes' }], ['unasked', {}]]) {
    const site = await serving(name);
    await each(site, [
      ['declined on the page with the form', options, async (v, how) => {
        const page = await v.open();
        await hasCookie(v, site, page);
        await v.goes(page, site.contact);
        assert.equal(await v.greeted(page), true, `${name}, ${how}: greeted on the return`);
        const sent = site.leads.length;
        await v.forgotten(page, () => v.declines(page), `${name}, ${how}`);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the browser still holds the cookie after the click on Decline`);
        assert.equal(site.leads.length, sent, `${name}, ${how}: and no form was sent for it`);
        assert.equal(await v.greeted(page), false, `${name}, ${how}`);
        // The page is not emptied, and says nothing: a decline is no "Not you?".
        assert.equal(await page.evaluate(() => document.querySelector('form[data-lead-form] [data-form-status]').hidden), true, `${name}, ${how}: the page told of a forgetting`);
        // Coming back after the decline: the function is not asked again.
        v.asked.length = 0;
        await v.goes(page, site.contact);
        await v.goes(page, site.about);
        assert.deepEqual(v.asked, [], `${name}, ${how}: a later page asked the function about a visitor who declined`);
      }],
      ['declined on a page with no form', options, async (v, how) => {
        const page = await v.open();
        await hasCookie(v, site, page);
        await v.goes(page, site.about);
        await v.forgotten(page, () => v.declines(page), `${name}, ${how}`);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the browser still holds the cookie after the click on Decline`);
        v.asked.length = 0;
        await v.follows(page, site.contact);
        assert.equal(await v.greeted(page), false, `${name}, ${how}`);
        assert.deepEqual(v.asked, [], `${name}, ${how}: the page with the form asked the function again`);
        assert.equal(await page.evaluate(() => localStorage.getItem('lead-known')), null, `${name}, ${how}: the note that the browser was known is gone`);
      }],
      ['declined in another tab, while a greeted page stood open', options, async (v, how) => {
        const [here, there] = [await v.open(), await v.open()];
        await hasCookie(v, site, here);
        await v.goes(here, site.contact);
        assert.equal(await v.greeted(here), true);
        await v.goes(there, site.about);
        await v.forgotten(there, () => v.declines(there), `${name}, ${how}`);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}`);
        await here.waitForFunction(() => document.querySelector('form[data-lead-form] .lead-form__known').hidden, null, { timeout: 5000 }).catch(() => {});
        assert.equal(await v.greeted(here), false, `${name}, ${how}: the open page still greets`);
      }],
      ['declined while a form was on its way', options, async (v, how) => {
        const page = await v.open();
        await v.goes(page, site.contact);
        // The form takes its time to arrive, and the visitor declines meanwhile.
        await page.route((u) => new URL(u).pathname === ADDRESS, async (route) => {
          if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 2000));
          await route.continue();
        });
        const form = page.locator('form[data-lead-form]').first();
        await form.locator('input[name="name"]').fill('Ines Varga');
        await form.locator('input[name="email"]').fill(`visitor.${n += 1}@visitor.example`);
        await page.waitForTimeout(1600);
        const arrived = page.waitForResponse((r) => new URL(r.url()).pathname === ADDRESS && r.request().method() === 'POST');
        await form.locator('button[type="submit"]').first().click();
        await v.declines(page);
        await arrived;
        await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
        // The form came back with a cookie, set for the yes it was sent with: it goes again at once.
        for (let i = 0; i < 25 && await v.cookie(); i += 1) await page.waitForTimeout(200);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the cookie that the form brought back stayed after the decline`);
        assert.equal(await v.greeted(page), false, `${name}, ${how}`);
      }],
      ['Global Privacy Control turned on later', options, async (v, how) => {
        const page = await v.open();
        await hasCookie(v, site, page);
        await v.signals();
        const sent = site.leads.length;
        v.asked.length = 0;
        await v.forgotten(page, () => v.goes(page, site.contact), `${name}, ${how}`);
        assert.equal(await v.cookie(), undefined, `${name}, ${how}: the next page with a form did not take the cookie away`);
        assert.equal(site.leads.length, sent, `${name}, ${how}: and no form was sent for it`);
        assert.deepEqual(v.asked, ['DELETE'], `${name}, ${how}: the page asked once, to forget, and nothing else`);
        assert.equal(await v.greeted(page), false, `${name}, ${how}`);
        v.asked.length = 0;
        await v.goes(page, site.contact);
        assert.deepEqual(v.asked, [], `${name}, ${how}: the next page asked again`);
      }],
    ]);
  }
  // A site with no panel and no campaign tags: there only the browser's signal is a no, and its pages with no form load no script.
  const bare = await serving('noPanel');
  await each(bare, [
    ['no panel, Global Privacy Control turned on later', {}, async (v, how) => {
      const page = await v.open();
      await hasCookie(v, bare, page);
      await v.signals();
      await v.forgotten(page, () => v.goes(page, bare.contact), how);
      assert.equal(await v.cookie(), undefined, how);
    }],
  ]);
  // A visitor who never had the cookie and declines: the click asks the function to forget,
  // which takes nothing away; no later page asks about them.
  const panel = await serving('panel');
  await each(panel, [
    ['never had the cookie, declined', {}, async (v, how) => {
      const page = await v.open();
      await v.goes(page, panel.contact);
      await v.forgotten(page, () => v.declines(page), how);
      v.asked.length = 0;
      await v.goes(page, panel.about);
      await v.goes(page, panel.contact);
      assert.deepEqual(v.asked, [], how);
    }],
  ]);
});

// ---------------------------------------------------------------------------
// 6
// ---------------------------------------------------------------------------

test('6. a site built to keep no campaign tags keeps none, whoever sent the post: a hand-made post with a campaign field reaches the store with none, and only that way drops them', async () => {
  // Posts as a page of the site would, but by hand: the site's own origin, a filled-in form and campaign tags of its own.
  const post = async (site, body) => {
    const email = `hand.${n += 1}@visitor.example`;
    const response = await fetch(site.server.url + ADDRESS, {
      method: 'POST',
      headers: { origin: site.server.url, 'content-type': 'application/json', accept: 'application/json', referer: site.server.url + site.contact + TAGGED },
      body: JSON.stringify({ name: 'Ines Varga', email, message: '', page: site.contact, thanks: '/thanks/', hold_blank: '', elapsed_ms: 4000, ...body }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const lead = site.leads.find((l) => l.email === email);
    assert.ok(lead, 'the lead reached the store');
    return lead;
  };
  const none = await serving('keepsNone');
  assert.equal(none.way, 'none', 'the small fixture as it comes keeps no campaign tags');
  assert.equal(none.vars.CAMPAIGN_TAGS, 'none', 'and its build tells the form function so');
  assert.deepEqual((await post(none, { campaign: TAGS, consent: 'yes' })).campaign, {}, 'a campaign field reached the store');
  assert.deepEqual((await post(none, { utm_source: 'flat', utm_campaign: 'hand' })).campaign, {}, 'a tag among the post\'s own fields reached the store');
  // A site with a consent panel takes the page's tags after a yes, and one set as serving no place with a consent rule without asking.
  const panel = await serving('panel');
  assert.equal(panel.vars.CAMPAIGN_TAGS, 'after_yes');
  assert.deepEqual((await post(panel, { campaign: TAGS, consent: 'yes' })).campaign, TAGS, 'after a yes the page\'s tags arrive');
  const unasked = await serving('unasked');
  assert.equal(unasked.vars.CAMPAIGN_TAGS, 'unasked');
  assert.deepEqual((await post(unasked, { campaign: TAGS, consent: 'unasked' })).campaign, TAGS);
});

// ---------------------------------------------------------------------------
// 7
// ---------------------------------------------------------------------------

// What brought a visitor (the tags, the first page of the visit and the site whose link led
// there) and the one change for a returning visitor (a line of thanks in place of a form whose
// offer they asked for from this browser before) on the sample with its consent panel, which
// asks for the greeting (forms.visitor_cookie). The line is kept by the same rule as the tags.
test('7. what brought a visitor, and the thank-you line in a form\'s place, go only as far as the visitor\'s choice: nothing before a yes, nothing with Global Privacy Control, and a no or "Not you?" takes the line away', { skip: browser.skip }, async () => {
  const site = await serving('panel');
  const LINK = 'http://news.example/letter/spring/';
  const arrives = async (v, page) => {
    await page.goto(site.server.url + site.study + TAGGED, { referer: LINK });
    await page.waitForLoadState('load');
    await page.waitForTimeout(300);
    await v.follows(page, site.contact);
  };
  const raw = (page) => page.evaluate(() => [sessionStorage.getItem('lead-campaign'), localStorage.getItem('lead-sent')]);
  const line = (page) => page.locator('form[data-lead-form] .lead-form__sent').first();
  const shows = async (page) => { await page.waitForTimeout(300); return line(page).isVisible(); };
  const source = (lead) => ({ basis: lead.source_basis, campaign: lead.campaign, landing: lead.landing, referrer: lead.referrer, page: lead.page });
  await each(site, [
    ['no answer yet', {}, async (v, how) => {
      const page = await v.open();
      await arrives(v, page);
      assert.deepEqual(await raw(page), [null, null], `${how}: nothing kept in the browser before a yes`);
      const lead = await v.sends(page);
      assert.deepEqual(source(lead), { basis: 'withheld', campaign: {}, landing: '', referrer: '', page: site.contact }, `${how}: the lead keeps its page, and nothing of what brought the visitor`);
      await v.goes(page, site.contact);
      assert.equal(await shows(page), false, `${how}: no line of thanks`);
      assert.deepEqual(await raw(page), [null, null]);
    }],
    ['accepted', { choice: 'yes' }, async (v, how) => {
      const page = await v.open();
      await arrives(v, page);
      const lead = await v.sends(page);
      assert.deepEqual(source(lead), { basis: 'recorded', campaign: TAGS, landing: site.study, referrer: 'news.example', page: site.contact }, `${how}: the tags, the first page and the referring site alone`);
      assert.doesNotMatch(JSON.stringify(lead), /letter\/spring/, `${how}: never the address of the page that sent the visitor`);
      // The return: the line of thanks in the form's place, the "Not you?" line still there.
      await v.goes(page, site.contact);
      assert.equal(await shows(page), true, `${how}: a line of thanks in the form's place`);
      assert.equal(await page.locator('form[data-lead-form] input[name="email"]').first().isVisible(), false);
      assert.equal(await v.greeted(page), true, `${how}: and the greeting with "Not you?" stays`);
      const sent = JSON.parse((await raw(page))[1]);
      assert.doesNotMatch(JSON.stringify(sent), /@|Ines|Varga/, `${how}: the note holds nothing about the person`);
      // Its button brings the form back.
      await line(page).locator('button').click();
      assert.equal(await shows(page), false);
      assert.equal(await page.locator('form[data-lead-form] input[name="email"]').first().isVisible(), true, `${how}: the button brings the form back`);
      // A decline takes it all away, at once.
      await v.goes(page, site.contact);
      assert.equal(await shows(page), true);
      await v.declines(page);
      assert.equal(await shows(page), false, `${how}: gone at the decline`);
      assert.deepEqual(await raw(page), [null, null], `${how}: and nothing is left in the browser`);
      await v.goes(page, site.contact);
      assert.equal(await shows(page), false);
    }],
    ['accepted, then "Not you?"', { choice: 'yes' }, async (v, how) => {
      const page = await v.open();
      await arrives(v, page);
      await v.sends(page);
      await v.goes(page, site.contact);
      assert.equal(await shows(page), true);
      await v.notYou(page);
      assert.equal(await shows(page), false, `${how}: the next person sees the form`);
      assert.equal((await raw(page))[1], null, `${how}: and the note is gone`);
      await v.goes(page, site.contact);
      assert.equal(await shows(page), false);
    }],
    ['accepted, with Global Privacy Control', { choice: 'yes', gpc: true }, async (v, how) => {
      const page = await v.open();
      await arrives(v, page);
      assert.deepEqual(await raw(page), [null, null], `${how}: the signal outweighs the yes`);
      const lead = await v.sends(page);
      assert.deepEqual(source(lead), { basis: 'withheld', campaign: {}, landing: '', referrer: '', page: site.contact });
      await v.goes(page, site.contact);
      assert.equal(await shows(page), false, `${how}: no line of thanks`);
      assert.deepEqual(await raw(page), [null, null]);
    }],
  ]);
});
