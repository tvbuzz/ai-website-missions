// A site whose settings say that it serves only places with no consent rule
// (serves.only_places_without_consent_rule in site.json) keeps a visitor's campaign tags
// unasked. There the tags of the link that brought a visitor reach the lead store with the
// form they send, also when they landed on a page with no form: a case study, the about page.
// (A site as it comes keeps none before the visitor accepts: campaign-tags-consent.test.js.)
// A visitor's no holds on such a site too: after a decline in its consent gate, or with Global
// Privacy Control, none is kept or sent (the last tests here, and visitors-no.test.js).
// The first tests read the built files. The rest open the sample site, built with that
// setting, in the installed Chromium and send its contact form; each makes the browser lack
// one thing, so that each of the three ways the tags are carried is tried alone. Where
// Playwright is missing they fail; to leave them out on purpose, set SKIP_BROWSER_TESTS=1
// (see helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from '../check/server.js';
import { pageScript, formScript } from '../core/foundation/forms/campaign.js';
import { root, sample, minimal, tmp, built, read, copyOf, browserTests, generatorCopy } from './helpers.js';

const FORMS = /<script src="(\/assets\/forms\.[0-9a-f]+\.js)" defer><\/script>/;
const CAMPAIGN = /<script src="(\/assets\/campaign\.[0-9a-f]+\.js)" defer><\/script>/;
const source = (name) => fs.readFileSync(path.join(root, 'core', 'foundation', 'forms', name), 'utf8');
// The two test sites, each with the one line in its settings that says whom it serves.
const saysSo = (edit) => edit('site.json', (site) => { site.serves = { only_places_without_consent_rule: true }; });
const sampleUnasked = copyOf(sample, saysSo);
const minimalUnasked = copyOf(minimal, saysSo);

test('a site set as unasked: a page with no form loads the small campaign script and a page with a form loads the form\'s, never both', async () => {
  for (const site of [sampleUnasked, minimalUnasked]) {
    const b = await built(site);
    assert.equal(b.manifest.campaign_tags, 'unasked');
    const with_ = b.manifest.pages.filter((p) => p.forms);
    const without = b.manifest.pages.filter((p) => !p.forms);
    assert.ok(with_.length && without.length, 'the site has pages of both kinds');
    for (const kind of ['case_study', 'case_studies', 'page', 'about', 'legal']) {
      if (site === sampleUnasked) assert.ok(without.some((p) => p.kind === kind), `the sample has a ${kind} page with no form`);
    }
    for (const p of without) {
      const page = read(b, p.file);
      assert.match(page, CAMPAIGN, `${p.path} has no form and does not load the campaign script`);
      assert.doesNotMatch(page, FORMS, `${p.path} has no form and loads the form's script`);
    }
    for (const p of with_) {
      const page = read(b, p.file);
      assert.match(page, FORMS, `${p.path} has a form and does not load its script`);
      assert.doesNotMatch(page, CAMPAIGN, `${p.path} loads the form's script, which keeps the tags itself, and the campaign script too`);
    }
  }
});

test('the campaign script costs a page next to nothing: one deferred file of the site\'s own, under 3,200 bytes, kept for a year', async () => {
  const b = await built(minimalUnasked); // this site sets no tracking tag, so a page with no form has no other script
  const page = read(b, 'privacy/index.html');
  const scripts = page.match(/<script(?! type="application\/(ld\+)?json")[^>]*>/g) || [];
  assert.equal(scripts.length, 1, 'a page with no form loads one script');
  const url = CAMPAIGN.exec(page)?.[1];
  assert.ok(url, 'and it is the campaign script, deferred');
  const served = fs.readFileSync(path.join(b.pub, url));
  // 594 bytes before it went by a visitor's no: the question for their choice (choice.js) is most
  // of the rest. 1,295 before it kept the first page of the visit and the host of the site that
  // led there beside the tags (campaign.js, visitOf): 3,005 since, about 1,310 compressed.
  assert.ok(served.length < 3200, `the campaign script is ${served.length} bytes`);
  assert.equal(served.toString(), pageScript('unasked'), 'it is the core\'s script for such a site, as it stands');
  assert.match(read(b, '_headers'), /\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/, 'a browser asks for it once');
});

// The fingerprints of core 0.6.0's campaign.js and client.js, as every site served them then
// and as a site set as unasked served them until its scripts went by a visitor's no.
const WAS = { small: '706fc8966ff05174610a4b7a5d1cf8c86cb26b872130312c23ef1108d23c4310', forms: '5559f88496276e850026dd5d7275729d034b65f8677a3782c8c0a08e6939009a' };
const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
// What a site set as unasked serves, as it tells the form function of the visitor's choice.
const formsNow = () => formScript(source('client.js'), 'unasked', { tells: true });
// The form's script as it stood before it carried what brought a visitor beside the tags (the
// first page of the visit and the host of the site that led there, campaign.js, visitOf) and told
// the form function whether it could keep them (the field "source"): every part of that change,
// put back as it was. What is left must be the script pinned before it.
const BEFORE_SOURCES = 'a2aed26bb2edd5f93c5d9f394889014d07ec3cff2bc2f4a5bff9dca22d25999d';
// The form's script as it stood before it showed, once sent, the next step that the page wrote
// into the form when it was built (next-steps.js): the three lines it gained, taken out again.
const NEXT_STEP = "        // What the thank-you page would offer next, written into the page when it was built.\n        const next = form.querySelector('.lead-form__next');\n        if (next) next.hidden = false;\n";
function withoutNextStep(now) {
  assert.equal(now.split(NEXT_STEP).length, 2, 'the lines that show the next step once sent are in the script once');
  return now.replace(NEXT_STEP, '');
}
function withoutSources(now) {
  const from = now.indexOf('    // The first page of the visit and the site that sent the visitor there, kept by the first\n');
  const end = '      return withVisit(tags);\n    }\n';
  const to = now.indexOf(end) + end.length;
  assert.ok(from > 0 && to > from, 'the lines that find what brought the visitor are in the script');
  const changes = [
    ['  // Whether what brought the visitor may go with a form now: the form says so to the form\n  // function in its field "source", "recorded" or "withheld" (lead-handler.js).\n  let allowed = false;\n', ''],
    ['    allowed = false;\n', ''],
    ['    allowed = true;\n', ''],
    ['    let kept = {};\n', ''],
    ['      kept = JSON.parse(sessionStorage.getItem(KEY)) || {};', '      const kept = JSON.parse(sessionStorage.getItem(KEY)) || {};'],
    [now.slice(from, to), '    if (any(tags)) return tags;\n'],
    ['    try { if ((any(tags) || fresh) && any(withVisit(tags))) sessionStorage.setItem(KEY, JSON.stringify(withVisit(tags))); } catch { /* storage is off: the next page with a form looks again */ }\n    return withVisit(tags);', '    try { if (any(tags)) sessionStorage.setItem(KEY, JSON.stringify(tags)); } catch { /* storage is off: the next page with a form looks again */ }\n    return tags;'],
    ["      data.source = allowed ? 'recorded' : 'withheld';\n", ''],
  ];
  let text = now;
  for (const [was, back] of changes) {
    assert.equal(text.split(was).length, 2, `this part of the change is not in the script once: ${was.slice(0, 80)}`);
    text = text.replace(was, () => back);
  }
  return text;
}

test('the form\'s script of a site set as unasked is the script that every site had before the setting, to the byte, but for the lines that go by a visitor\'s no', () => {
  // Every line that was added, in the order it stands. Taken out again, the script is 0.6.0's.
  const added = [
    '  // The visitor\'s choice: "no" after a decline in the consent gate, with Global Privacy Control,',
    '  // or where the gate\'s script did not run; "yes" after an accept; nothing while they have not',
    '  // chosen, and on a site with no gate. Asked anew each time: a page that the Back button',
    '  // brings back as it was must go by the choice as it stands now.',
    '  function said() {',
    "    if (navigator.globalPrivacyControl === true) return 'no';",
    "    if (!document.getElementById('consent-config')) return '';",
    "    try { const choice = window.consentChoice(); return choice === 'yes' || choice === 'no' ? choice : ''; } catch { return 'no'; }",
    '  }',
    '  // A form tells the form function of the choice, in a field that it comes with: "yes" or "no"',
    '  // once the visitor has chosen, and otherwise the word that the field came with.',
    "  const tell = (form) => { const field = form.elements['consent']; return field ? (field.value = said() || field.defaultValue) : ''; };",
    '  // None of it after a no: then nothing is read, from storage, that list, the page that led here',
    '  // or this page\'s address, nothing is kept, and what was kept is taken away.',
    '    const choice = said();',
    "    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } return {}; }",
    '  // And when the gate says that the choice may have changed: a no takes away what was kept.',
    "  document.addEventListener('consent:change', campaign);",
    '      data.consent = tell(form);',
  ];
  // Each is met in turn, going down the script, and left out where it is met.
  let next = 0;
  const before = withoutSources(withoutNextStep(formsNow()));
  assert.equal(fingerprint(before), BEFORE_SOURCES, 'with what brought the visitor put back, the script is not the one pinned before: something else changed');
  const rest = before.split('\n').filter((line) => (line === added[next] ? (next += 1, false) : true));
  assert.equal(next, added.length, `this added line is not in the script, or not in this order: ${added[next]}`);
  assert.equal(fingerprint(rest.join('\n')), WAS.forms, 'with the added lines taken out, the script is not 0.6.0\'s: something else changed');
});

test('the two scripts of a site set as unasked are pinned: they changed to go by a visitor\'s no, then to carry what brought the visitor, and change again only knowingly', () => {
  // Changed on purpose from 0.6.0's two fingerprints (WAS). The small script was written anew
  // around the same three lines that read and keep, since it now asks for the visitor's choice
  // first and is told when the choice changes; the form's script gained the lines listed above.
  // Then both changed again to keep the first page of the visit and the host of the site that
  // led there with the tags (17013634... and a2aed26... before; the form's, put back, above).
  // Then the form's alone changed once more, to show the next step once sent (1b88c05a... before;
  // the three lines it gained, taken out again, above).
  assert.equal(fingerprint(pageScript('unasked')), 'dcd498ae43f1340ddbab5e524c5551ce66e8fc7e6fbd355e34b6cf16054555fe');
  assert.equal(fingerprint(withoutNextStep(formsNow())), '1b88c05aae26b1436c48c35e2a79da08bdc6f0eaca669aec7ad590602efb65c0');
  assert.equal(fingerprint(formsNow()), 'd20f65af085679edc88a7a954da879c3d660a87c35a0ee95e7b3700b40b6377e');
  assert.notEqual(fingerprint(pageScript('unasked')), WAS.small);
  assert.notEqual(fingerprint(formsNow()), WAS.forms);
  // The three lines of the small script that read and keep are 0.6.0's, letter for letter.
  for (const line of [
    'const q = new URLSearchParams(location.search), found = {};',
    "for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }",
  ]) assert.ok(pageScript('unasked').includes(`      ${line}\n`), line);
  // The third, which kept what it found, now keeps it with the first page of the visit and the
  // host of the site that led there, once, and adds the tags of a later page to a visit that had none.
  assert.ok(!pageScript('unasked').includes("if (Object.keys(found).length && !sessionStorage.getItem('lead-campaign')) sessionStorage.setItem('lead-campaign', JSON.stringify(found));"));
  assert.ok(pageScript('unasked').includes('const first = { ...found, ...(visit.landing ? { landing: visit.landing } : {}), ...(visit.from ? { from: visit.from } : {}) };\n        if (Object.keys(first).length) save(first);'));
});

test('what a built site set as unasked serves is those two scripts, and its forms carry the field that tells of the visitor\'s choice', async () => {
  for (const site of [sampleUnasked, minimalUnasked]) {
    const b = await built(site);
    const withForm = read(b, b.manifest.pages.find((p) => p.forms).file);
    const without = read(b, b.manifest.pages.find((p) => !p.forms).file);
    assert.equal(fs.readFileSync(path.join(b.pub, FORMS.exec(withForm)[1]), 'utf8'), formsNow());
    assert.equal(fs.readFileSync(path.join(b.pub, CAMPAIGN.exec(without)[1]), 'utf8'), pageScript('unasked'));
    // Every form of such a site comes with the word of a site that asks nobody.
    for (const p of b.manifest.pages.filter((x) => x.forms)) {
      const forms = read(b, p.file).match(/<form[^>]*data-lead-form[\s\S]*?<\/form>/g);
      assert.ok(forms.length > 0);
      for (const form of forms) assert.equal(form.split('<input type="hidden" name="consent" value="unasked">').length, 2, `${p.path}: a form without the field, or with two`);
    }
  }
});

test('the two scripts keep the tags under one key and by the same five names, as the form function reads them', () => {
  const small = pageScript('unasked');
  const forms = formsNow();
  const handler = source('lead-handler.js');
  const names = (text) => /\[('utm_[a-z]+'(?:, 'utm_[a-z]+')*)\]/.exec(text)?.[1];
  const reaches = small.match(/sessionStorage\.[a-zA-Z]+\('([^']+)'/g);
  assert.ok(names(handler), 'the form function lists the names');
  assert.equal(names(small), names(handler), 'the campaign script keeps other names than the form function reads');
  assert.equal(names(forms), names(handler), 'the form\'s script keeps other names than the form function reads');
  const key = /const KEY = '([a-z-]+)'/.exec(forms)?.[1];
  assert.ok(key, 'the form\'s script names its key');
  assert.deepEqual(reaches.map((m) => /^sessionStorage\.([a-zA-Z]+)\('([^']+)'/.exec(m).slice(1).join(' ')), [`removeItem ${key}`, `getItem ${key}`, `setItem ${key}`], 'the campaign script takes away, reads and writes one key, and no other');
  // Neither keeps anything longer than the visit, or sends anything on its own.
  for (const text of [small, forms]) assert.doesNotMatch(text, /localStorage|document\.cookie|indexedDB/, 'kept longer than the tab');
  assert.doesNotMatch(small, /fetch|XMLHttpRequest|sendBeacon|\.src\b/, 'the campaign script sends nothing');
});

// --- In a browser -------------------------------------------------------------------------

// An older Safari or Firefox gives a page no list of the tab's earlier addresses.
const NO_HISTORY_LIST = () => { Object.defineProperty(window, 'navigation', { get: () => undefined, configurable: true }); };
// A browser set to keep nothing for a site refuses the page its storage.
const NO_STORAGE = () => { Object.defineProperty(window, 'sessionStorage', { get: () => { throw new DOMException('The operation is insecure.', 'SecurityError'); }, configurable: true }); };

const browser = browserTests();
test('in a browser, a site set as unasked: a lead sent from the contact page carries the campaign tags of the page the visitor landed on', { skip: browser.skip }, async (t) => {
  browser.need();
  const b = await built(sampleUnasked);
  const study = b.manifest.pages.find((p) => p.kind === 'case_study');
  const about = b.manifest.pages.find((p) => p.kind === 'about');
  const contact = b.manifest.pages.find((p) => p.kind === 'contact');
  const list = b.manifest.pages.find((p) => p.kind === 'case_studies');
  assert.ok(study && !study.forms && about && !about.forms && list && !list.forms && contact?.forms, 'a case study and the about page with no form, and the contact page with one');
  const tagged = '?utm_source=spring-letter&utm_medium=email&utm_campaign=retrofit';
  const tags = { utm_source: 'spring-letter', utm_medium: 'email', utm_campaign: 'retrofit' };

  const server = await startServer({ dir: b.out });
  const chrome = await browser.chromium.launch();
  t.after(async () => { await chrome.close(); await server.close(); });

  // One visit: lands on the first address, follows the site's own links to the others, and
  // sends the form of the last page. Gives back the lead as the store received it.
  let n = 0;
  // The time zone is European, as in the check: the sample's consent gate then holds its
  // counting tag back, and no page asks an outside host, wherever this machine stands.
  async function visit({ lands, then = [], lacks = [], lastInNewTab = false, before, also }) {
    const context = await chrome.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/London' });
    try {
      for (const lack of lacks) await context.addInitScript(lack);
      let page = await context.newPage();
      const errors = [];
      const listen = (p) => { p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(String(e))); };
      listen(page);
      await page.goto(server.url + lands);
      for (const [i, next] of then.entries()) {
        const [pathname] = next.split('?');
        const link = page.locator(`a[href="${pathname}"]`).first();
        if (lastInNewTab && i === then.length - 1) {
          // As a visitor does who holds a key down and clicks: the link opens in a tab of its own.
          [page] = await Promise.all([context.waitForEvent('page'), link.click({ modifiers: ['ControlOrMeta'] })]);
          listen(page);
        } else if (next === pathname) await link.click();
        else await page.evaluate((to) => { location.href = to; }, next); // a link with tags of its own, as another campaign's would be
        await page.waitForURL((u) => u.pathname === pathname);
        await page.waitForLoadState('load');
      }
      if (before) await before(page);
      const email = `visitor.${n += 1}@visitor.example`;
      const form = page.locator('form[data-lead-form]').first();
      await form.locator('input[name="name"]').fill('Ines Varga');
      await form.locator('input[name="email"]').fill(email);
      await page.waitForTimeout(1600); // a form filled faster than a person types is refused
      await form.locator('button[type="submit"]').click();
      await form.locator('[data-form-status]').waitFor({ state: 'visible', timeout: 8000 });
      assert.deepEqual(errors, [], 'the page reported an error');
      const lead = server.leads.find((l) => l.email === email);
      assert.ok(lead, 'the lead reached the store');
      assert.equal(lead.page, contact.path, 'sent from the contact page');
      if (also) await also(page);
      return lead;
    } finally {
      await context.close();
    }
  }
  // What the tab keeps, with the tags alone under their key: the first page of the visit and the
  // site that led there, kept with them, are tried in lead-sources.test.js. A key left empty is left out.
  const kept = (page) => page.evaluate(() => {
    let all;
    try { all = { ...sessionStorage }; } catch { return 'refused'; }
    if (all['lead-campaign']) {
      const v = JSON.parse(all['lead-campaign']);
      delete v.landing;
      delete v.from;
      if (Object.keys(v).length) all['lead-campaign'] = JSON.stringify(v); else delete all['lead-campaign'];
    }
    return all;
  });
  const raw = (page) => page.evaluate(() => ({ ...sessionStorage }));

  await t.test('landed on a case study, read the about page, then wrote: the tags arrive', async () => {
    const lead = await visit({ lands: study.path + tagged, then: [about.path, contact.path] });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('the same in a browser with no list of the tab\'s addresses: the small script on the case study kept them', async () => {
    const lead = await visit({
      lands: study.path + tagged, then: [about.path, contact.path], lacks: [NO_HISTORY_LIST],
      also: async (page) => {
        assert.equal(await page.evaluate(() => typeof navigation), 'undefined', 'this browser has no such list');
        assert.deepEqual(await kept(page), { 'lead-campaign': JSON.stringify(tags) }, 'kept in the tab\'s own storage, and nothing else with it');
        assert.deepEqual(await page.context().cookies(), [], 'and in no cookie');
        assert.equal(await page.evaluate(() => localStorage.length), 0, 'and nowhere that outlasts the tab');
      },
    });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('the same in a browser that refuses a site its storage: the form\'s script finds them in the tab\'s own list', async () => {
    const lead = await visit({
      lands: study.path + tagged, then: [about.path, contact.path], lacks: [NO_STORAGE],
      also: async (page) => assert.equal(await kept(page), 'refused', 'this browser keeps nothing'),
    });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('with neither, one step from the case study to the form: the page that led there still names them', async () => {
    const lead = await visit({
      lands: study.path + tagged, then: [contact.path], lacks: [NO_STORAGE, NO_HISTORY_LIST],
      also: async (page) => assert.deepEqual([await kept(page), await page.evaluate(() => typeof navigation)], ['refused', 'undefined'], 'this browser has neither'),
    });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('the first tags of a visit stay: a later address with other tags does not replace them', async () => {
    for (const lacks of [[], [NO_HISTORY_LIST], [NO_STORAGE]]) {
      // The later tags stand on the page with the form, then on a page with no form.
      for (const then of [[about.path, `${contact.path}?utm_source=later&utm_content=banner`], [`${about.path}?utm_source=later&utm_content=banner`, contact.path]]) {
        const lead = await visit({ lands: study.path + tagged, then, lacks });
        assert.deepEqual(lead.campaign, tags);
      }
    }
  });

  await t.test('a visit with no tags keeps nothing in the browser, and its lead carries none', async () => {
    const lead = await visit({
      lands: study.path, then: [about.path, contact.path],
      also: async (page) => {
        assert.deepEqual(await kept(page), {}, 'no tag was kept for a visitor who came by a plain link');
        // On a site that keeps what brought a visitor unasked, the first page of the visit is kept, and nothing else.
        assert.deepEqual(await raw(page), { 'lead-campaign': JSON.stringify({ landing: study.path }) });
      },
    });
    assert.deepEqual(lead.campaign, {});
  });

  await t.test('a tag that is only blanks is no tag: it is not kept, and does not stand in the way of the real ones after it', async () => {
    for (const lacks of [[NO_HISTORY_LIST], [NO_STORAGE]]) {
      // Two pages with no tags lie between the real ones and the form, so the page that led to the form cannot help.
      const lead = await visit({ lands: `${study.path}?utm_source=%20%20&utm_campaign=`, then: [`${about.path}${tagged}`, list.path, contact.path], lacks });
      assert.deepEqual(lead.campaign, tags);
    }
  });

  await t.test('the form sends what is kept at the moment it is sent, not what its page read when it loaded', async () => {
    // As when the Back button brings a form page back unchanged after the visitor has been to a
    // tagged page: its script ran before the tags were kept, and does not run again. The browser
    // of these tests reloads on Back, so the tags are put where that other page would have kept them.
    const lead = await visit({
      lands: contact.path,
      before: async (page) => {
        assert.deepEqual(await kept(page), {}, 'the form page loaded with nothing kept');
        await page.evaluate((value) => sessionStorage.setItem('lead-campaign', value), JSON.stringify(tags));
      },
    });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('the consent gate is asked about them: while a visitor has not answered there, the tags are kept and sent, as the build\'s note says', async () => {
    const lead = await visit({
      lands: study.path + tagged, then: [about.path, contact.path], lacks: [NO_HISTORY_LIST],
      before: async (page) => {
        assert.equal(await page.locator('.consent').count(), 1, 'the panel stands open, unanswered');
        assert.equal(await page.evaluate(() => localStorage.getItem('consent')), null);
      },
      also: async (page) => assert.deepEqual(await kept(page), { 'lead-campaign': JSON.stringify(tags) }),
    });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('a visitor who declines there has no tag kept or sent: what was kept is taken away at the click, though the tab\'s list still names the tags', async () => {
    const lead = await visit({
      lands: study.path + tagged, then: [about.path, contact.path],
      before: async (page) => {
        assert.deepEqual(await kept(page), { 'lead-campaign': JSON.stringify(tags) }, 'kept until the visitor answers');
        assert.ok(await page.evaluate(() => navigation.entries().some((e) => e.url.includes('utm_source='))), 'this browser\'s list of the tab\'s addresses names the tags');
        await page.locator('.consent [data-consent="no"]').click();
        assert.equal(await page.evaluate(() => localStorage.getItem('consent')), 'no', 'the visitor declined');
        assert.deepEqual(await kept(page), {}, 'taken away at the click');
      },
      also: async (page) => assert.deepEqual(await kept(page), {}, 'and not kept again when the form was sent'),
    });
    assert.deepEqual(lead.campaign, {});
  });

  await t.test('the contact page opened in a tab of its own from the page the visitor landed on: the tags arrive', async () => {
    // A new tab starts with empty storage and a list of its own; the page that opened it names
    // the tags. Opened from a later page of the visit, it has nothing to go by: a known limit.
    const lead = await visit({ lands: study.path + tagged, then: [contact.path], lastInNewTab: true });
    assert.deepEqual(lead.campaign, tags);
  });

  await t.test('a tag is cut at 100 letters where it is kept, and a name that is not a campaign tag is not kept', async () => {
    const lead = await visit({
      lands: `${study.path}?utm_source=${'s'.repeat(300)}&utm_id=7&ref=partner&email=someone%40visitor.example`, then: [about.path, contact.path], lacks: [NO_HISTORY_LIST],
      also: async (page) => assert.deepEqual(await kept(page), { 'lead-campaign': JSON.stringify({ utm_source: 's'.repeat(100) }) }),
    });
    assert.deepEqual(lead.campaign, { utm_source: 's'.repeat(100) });
  });
});

test('the check command exits 0 on a site set as unasked, and holds that its tags arrive, with scripts off too', { skip: browser.skip }, () => {
  browser.need();
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'check.js'), sampleUnasked, '--out', tmp('unasked-ok')], { encoding: 'utf8', timeout: 240000 });
  assert.match(run.stdout, /Campaign tags: the build's record names the way that the site's settings ask for \("unasked"\)\s+\| pass/);
  assert.match(run.stdout, /Lead form: a visitor sends it and sees the thank-you; the lead arrives with page, offers and campaign tags\s+\| pass/);
  assert.match(run.stdout, /Lead form: the campaign tags of a page with no form reach the form sent later from another page\s+\| pass\s+\| landed on [^;]+, sent from \/contact\/; tags \{"utm_source":"check","utm_campaign":"landing"\}/);
  // The stand-in server gives the form function the setting as the build wrote it.
  assert.match(run.stdout, /Campaign tags: with scripts off they are read from the address of the page the form was sent from\s+\| pass\s+\| tags \{"utm_source":"check","utm_campaign":"plain"\}/);
  // Nobody is asked on such a site, so the rows on waiting for a yes are not its matter. A visitor's no is:
  // the sample has a consent gate to decline in, and any browser may send Global Privacy Control.
  assert.doesNotMatch(run.stdout, /before a visitor accepts|after a yes in the consent gate/);
  assert.match(run.stdout, /Campaign tags: after a no, what was kept is taken away and a form carries none\s+\| pass\s+\| tags \{\}; kept before the no \["lead-campaign"\], after it \{\}/);
  assert.match(run.stdout, /Campaign tags: for a browser that sends Global Privacy Control none is kept or sent, with scripts off too\s+\| pass\s+\| landed on [^;]+, sent from \/contact\/; tags \{\}; kept in the browser \{\}; with scripts off: tags \{\}/);
  assert.match(run.stdout, /## Result: pass/);
  assert.equal(run.status, 0, run.stdout.slice(-800) + run.stderr.slice(-600));
});

test('the check command names a site set as unasked whose pages with no form lost the campaign script, and exits 1', { skip: browser.skip }, () => {
  browser.need();
  const line = 'page.forms ? formsScript : campaignScript';
  const broken = generatorCopy((edit) => edit('core/build.js', (text) => text.replace(line, 'page.forms ? formsScript : null')));
  const run = spawnSync(process.execPath, [path.join(broken, 'bin', 'check.js'), minimalUnasked, '--out', tmp('no-campaign')], { encoding: 'utf8', timeout: 180000 });
  assert.match(run.stdout, /Lead form: the campaign tags of a page with no form reach the form sent later from another page\s+\| MISS\s+\| landed on \/about\/, sent from \/contact\/; tags \{\}/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});
