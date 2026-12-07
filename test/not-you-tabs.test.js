// "Not you?" and the campaign tags of every tab of the browser. Two rules, tried on built
// sites against this repository's stand-in for the host (check/server.js), in a real browser:
//
//   1  after "Not you?" a form from any tab of the site that was open carries none of the
//      earlier visitor's campaign tags: the tab it was pressed in, a tab that stood on a page
//      with no form, and a tab that was on another page at that moment and came Back
//   2  tags from a campaign link opened after the press count again, in the tab it was pressed
//      in and in another; going Back to the earlier visitor's link, or loading it again, does
//      not bring theirs back. Also in a browser with no list of the tab's addresses, where
//      only the page's own address can be read
//
// The sites are the sample with the cookie that recognises a returning visitor turned on:
// once as it comes, with a consent panel (the visitor has accepted), and once set as serving
// no place with a consent rule. Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { browserTests, copyOf, sample, tmp } from './helpers.js';

const ADDRESS = '/api/lead';
const TAGGED = '?utm_source=spring-letter&utm_medium=email&utm_campaign=retrofit';
const TAGS = { utm_source: 'spring-letter', utm_medium: 'email', utm_campaign: 'retrofit' };
const NEW_TAGGED = '?utm_source=partner-site&utm_medium=referral&utm_campaign=winter';
const NEW_TAGS = { utm_source: 'partner-site', utm_medium: 'referral', utm_campaign: 'winter' };

const settings = (unasked) => (edit) => edit('site.json', (site) => {
  site.forms.visitor_cookie = true;
  if (unasked) site.serves = { only_places_without_consent_rule: true };
});
const SITES = { panel: { unasked: false, choice: 'yes' }, unasked: { unasked: true } };

const browser = browserTests();
let chrome = null;
const servers = new Map();
async function serving(name) {
  if (!servers.has(name)) {
    servers.set(name, (async () => {
      const b = await buildSite({ siteDir: copyOf(sample, settings(SITES[name].unasked)), outDir: tmp('not-you-tabs'), quiet: true });
      const server = await startServer({ dir: b.out });
      const page = (kind) => b.manifest.pages.find((p) => p.kind === kind);
      const [study, about, contact] = [page('case_study') || page('service'), page('about'), page('contact')];
      assert.ok(study && !study.forms && about && !about.forms && contact?.forms, 'two pages with no form, and the contact page with one');
      return { name, server, leads: server.leads, study: study.path, about: about.path, contact: contact.path, choice: SITES[name].choice };
    })());
  }
  return servers.get(name);
}
test.after(async () => {
  await chrome?.close();
  for (const s of servers.values()) await (await s).server.close();
});

let n = 0;
// One browser on one site. `noList`: a browser with no list of the tab's addresses (navigation.entries()), as an older Safari or Firefox.
async function comes(site, { noList = false } = {}) {
  browser.need();
  chrome ||= await browser.chromium.launch();
  const url = site.server.url;
  const context = await chrome.newContext({
    viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London',
    ...(site.choice ? { storageState: { cookies: [], origins: [{ origin: url, localStorage: [{ name: 'consent', value: site.choice }] }] } } : {}),
  });
  if (noList) await context.addInitScript(() => Object.defineProperty(window, 'navigation', { configurable: true, get: () => undefined }));
  await context.route((u) => u.origin !== url && u.protocol !== 'about:', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const errors = [];
  const v = {
    context, errors, url,
    open: async () => {
      const page = await context.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      return page;
    },
    goes: async (page, to) => { await page.goto(to.startsWith('about:') ? to : url + to); await page.waitForLoadState('load'); await page.waitForTimeout(300); },
    follows: async (page, to) => {
      await page.locator(`a[href="${to}"]`).first().click();
      await page.waitForURL((u) => u.pathname === to);
      await page.waitForLoadState('load');
      await page.waitForTimeout(300);
    },
    back: async (page) => { await page.goBack(); await page.waitForLoadState('load'); await page.waitForTimeout(300); },
    reload: async (page) => { await page.reload(); await page.waitForLoadState('load'); await page.waitForTimeout(300); },
    // The campaign tags that the tab keeps for the site, without the mark they went by, and
    // without the first page of the visit and the site that led there, which lead-sources.test.js tries.
    kept: (page) => page.evaluate(() => {
      const kept = JSON.parse(sessionStorage.getItem('lead-campaign'));
      if (!kept) return null;
      delete kept.by;
      delete kept.landing;
      delete kept.from;
      return kept;
    }),
    sends: async (page) => {
      const email = `visitor.${n += 1}@visitor.example`;
      const form = page.locator('form[data-lead-form]').first();
      // A visitor who asked for this form's offer from this browser before sees a line of thanks
      // in its place (campaign.js, sentOf), with a button that brings the form back.
      const again = form.locator('.lead-form__sent button');
      if (await again.isVisible()) await again.click();
      await form.locator('input[name="name"]').fill('Ines Varga');
      await form.locator('input[name="email"]').fill(email);
      await page.waitForTimeout(1600); // a form filled faster than a person types is refused
      await form.locator('button[type="submit"]').first().click();
      await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
      const lead = site.leads.find((l) => l.email === email);
      assert.ok(lead, 'the lead reached the store');
      return lead;
    },
    greeted: async (page) => {
      await page.waitForTimeout(500);
      return page.evaluate(() => document.querySelector('form[data-lead-form] .lead-form__known').hidden === false);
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
// Each visit in a browser of its own, as a test of its own, so that each one passes or fails by itself.
async function each(t, site, visits) {
  for (const [how, options, fn] of visits) {
    await t.test(`${site.name}: ${how}`, async () => {
      const v = await comes(site, options);
      try {
        await fn(v, `${site.name}, ${how}`);
        assert.deepEqual(v.errors, [], `${site.name}, ${how}: a page reported an error`);
      } finally { await v.context.close(); }
    });
  }
}
// The earlier visitor: came by the tagged link, sent a form, came back and is greeted. Gives back the page, on the contact page.
async function earlier(v, site, how, page) {
  await v.goes(page, site.study + TAGGED);
  await v.follows(page, site.contact);
  assert.deepEqual((await v.sends(page)).campaign, TAGS, `${how}: the earlier visitor's form carries the tags of their link`);
  await v.goes(page, site.contact);
  assert.equal(await v.greeted(page), true, `${how}: on the return the form greets`);
  return page;
}

// ---------------------------------------------------------------------------
// 1
// ---------------------------------------------------------------------------

test('1. after "Not you?" a form from any tab of the site that was open carries none of the earlier visitor\'s campaign tags', { skip: browser.skip }, async (t) => {
  for (const name of ['panel', 'unasked']) {
    const site = await serving(name);
    await each(t, site, [
      ['a tab that stood on a page with no form', {}, async (v, how) => {
        const [here, there] = [await v.open(), await v.open()];
        await v.goes(there, site.study + TAGGED);
        assert.deepEqual(await v.kept(there), TAGS, `${how}: the other tab keeps the tags of the link it was opened by`);
        await earlier(v, site, how, here);
        await v.notYou(here);
        await there.waitForFunction(() => sessionStorage.getItem('lead-campaign') === null, null, { timeout: 5000 }).catch(() => {});
        assert.equal(await v.kept(there), null, `${how}: the press reached the tab on a page with no form, and what it kept is gone`);
        // The next person reads on in that tab and sends a form: its list of addresses still names the earlier link.
        await v.follows(there, site.about);
        await v.follows(there, site.contact);
        assert.deepEqual((await v.sends(there)).campaign, {}, `${how}: a form from that tab carries the earlier visitor's tags`);
      }],
      ['a tab that was on a page of another site at the press, and came Back', {}, async (v, how) => {
        const [here, there] = [await v.open(), await v.open()];
        await v.goes(there, site.study + TAGGED);
        await v.goes(there, 'about:blank');
        await earlier(v, site, how, here);
        await v.notYou(here);
        await v.back(there);
        assert.equal(new URL(there.url()).search, TAGGED, 'back on the earlier visitor\'s link');
        await v.follows(there, site.contact);
        assert.deepEqual((await v.sends(there)).campaign, {}, `${how}: a form from that tab carries the earlier visitor's tags`);
      }],
      ['a new tab opened from the earlier visitor\'s page after the press', {}, async (v, how) => {
        const [here, there] = [await v.open(), await v.open()];
        await v.goes(there, site.study + TAGGED);
        await earlier(v, site, how, here);
        await v.notYou(here);
        await there.waitForTimeout(500);
        // The next person opens the contact page from that page in a tab of its own (a click with Ctrl or Cmd held).
        const opening = v.context.waitForEvent('page');
        await there.locator(`a[href="${site.contact}"]`).first().click({ modifiers: ['ControlOrMeta'] });
        const tab = await opening;
        tab.on('pageerror', (e) => v.errors.push(String(e)));
        await tab.waitForLoadState('load');
        await tab.waitForTimeout(300);
        assert.equal(await tab.evaluate(() => document.referrer), v.url + site.study + TAGGED, 'the new tab was led there by the earlier visitor\'s page');
        assert.deepEqual((await v.sends(tab)).campaign, {}, `${how}: a form from the new tab carries the earlier visitor's tags`);
      }],
      ['the tab it was pressed in, read on and sent again', {}, async (v, how) => {
        const page = await earlier(v, site, how, await v.open());
        await v.notYou(page);
        assert.equal(await v.kept(page), null, `${how}: the press took away what the tab kept`);
        assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: the next form from the tab carries the earlier visitor's tags`);
        await v.goes(page, site.about);
        await v.follows(page, site.contact);
        assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: and so does one after reading on`);
      }],
    ]);
  }
});

// ---------------------------------------------------------------------------
// 2
// ---------------------------------------------------------------------------

test('2. after "Not you?" the tags of a campaign link opened afterwards count again, and the earlier visitor\'s stay out', { skip: browser.skip }, async (t) => {
  for (const name of ['panel', 'unasked']) {
    const site = await serving(name);
    const visits = [];
    for (const [list, options] of [['', {}], [', in a browser with no list of the tab\'s addresses', { noList: true }]]) {
      visits.push(
        [`a new link in the tab it was pressed in, to a page with no form${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await v.goes(page, site.study + NEW_TAGGED);
          assert.deepEqual(await v.kept(page), NEW_TAGS, `${how}: the new link's tags are kept`);
          await v.follows(page, site.about);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, NEW_TAGS, `${how}: the next person's form carries the tags of their own link`);
        }],
        [`a new link in the tab it was pressed in, to the page with the form${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await v.goes(page, site.contact + NEW_TAGGED);
          assert.deepEqual((await v.sends(page)).campaign, NEW_TAGS, `${how}: the next person's form carries the tags of their own link`);
        }],
        [`a new link in a tab that stood on a page with no form${list}`, options, async (v, how) => {
          const [here, there] = [await v.open(), await v.open()];
          await v.goes(there, site.study + TAGGED);
          await earlier(v, site, how, here);
          await v.notYou(here);
          await there.waitForFunction(() => sessionStorage.getItem('lead-campaign') === null, null, { timeout: 5000 }).catch(() => {});
          await v.goes(there, site.about + NEW_TAGGED);
          await v.follows(there, site.contact);
          assert.deepEqual((await v.sends(there)).campaign, NEW_TAGS, `${how}: the next person's form carries the tags of their own link`);
        }],
        [`Back to the earlier visitor's link, and that page loaded again${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await v.back(page); // the page their link opened (opening the contact page again took the place of the one they sent from)
          assert.equal(new URL(page.url()).search, TAGGED, 'back on the earlier visitor\'s link');
          assert.equal(await v.kept(page), null, `${how}: the earlier visitor's link is not kept again`);
          await v.reload(page);
          assert.equal(await v.kept(page), null, `${how}: nor when that page is loaded again`);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: a form from the tab carries the earlier visitor's tags`);
          // And a new link afterwards still counts.
          await v.goes(page, site.study + NEW_TAGGED);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, NEW_TAGS, `${how}: the next person's own link counts`);
        }],
        [`Back past a page of another site to the earlier visitor's link${list}`, options, async (v, how) => {
          const page = await v.open();
          await v.goes(page, site.study + TAGGED);
          await v.goes(page, 'about:blank');
          await v.goes(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, TAGS, `${how}: the earlier visitor's form carries the tags of their link`);
          await v.goes(page, site.contact);
          assert.equal(await v.greeted(page), true);
          await v.notYou(page);
          await v.back(page);
          await v.back(page);
          assert.equal(new URL(page.url()).search, TAGGED, 'back on the earlier visitor\'s link');
          assert.equal(await v.kept(page), null, `${how}: the earlier visitor's link is not kept again`);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: a form from the tab carries the earlier visitor's tags`);
        }],
        [`a link to a place in the earlier visitor's page${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await v.back(page);
          assert.equal(new URL(page.url()).search, TAGGED, 'back on the earlier visitor\'s link');
          await page.evaluate(() => { location.hash = 'main'; });
          await page.waitForTimeout(300);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: a form from the tab carries the earlier visitor's tags`);
        }],
        [`a new address that takes the place of the page in the tab${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await page.evaluate((to) => location.replace(to), site.server.url + site.study + NEW_TAGGED);
          await page.waitForURL((u) => u.search === NEW_TAGGED);
          await page.waitForLoadState('load');
          await page.waitForTimeout(300);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, NEW_TAGS, `${how}: the next person's form carries the tags of the new address`);
        }],
        [`a second press, after the next person's own link${list}`, options, async (v, how) => {
          const page = await earlier(v, site, how, await v.open());
          await v.notYou(page);
          await v.goes(page, site.study + NEW_TAGGED);
          await v.follows(page, site.contact);
          assert.deepEqual((await v.sends(page)).campaign, NEW_TAGS, `${how}: the next person's form carries their own tags`);
          await v.goes(page, site.contact);
          assert.equal(await v.greeted(page), true, `${how}: the next person is greeted on their return`);
          await v.notYou(page);
          assert.deepEqual((await v.sends(page)).campaign, {}, `${how}: after the second press the form carries the second visitor's tags`);
        }],
      );
    }
    await each(t, site, visits);
  }
});
