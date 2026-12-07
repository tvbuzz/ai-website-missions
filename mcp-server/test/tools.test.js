// The tools, end to end over HTTP: what a client asks for ends up on the built
// pages, the draft never leaks into the live site, and publish keeps its rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildOnlyCheck } from '../src/build.js';
import { tryBuild } from '../src/jobs.js';
import { toolList, TOOLS, INSTRUCTIONS } from '../src/tools.js';
import http from 'node:http';
import { world, tool, mcp, localGet, makePng, webHost, builtPage, liveFile, sha256, tmp } from './helpers.js';

const live = (w, site, rel = 'index.html') => liveFile(w, site, rel)?.toString('utf8') ?? null;
const OLD_H1 = '<h1>Find out where your building <em>loses its energy</em></h1>';

test('the list of tools: seventeen, each marked, none of them takes a site', () => {
  const list = toolList();
  assert.deepEqual(list.map((t) => t.name), ['get_site', 'get_page', 'get_post', 'list_images', 'find_text', 'get_history', 'leads_by_source', 'edit_page', 'save_post', 'swap_image', 'request_upload', 'update_settings', 'preview', 'publish', 'release_articles', 'set_article_feed', 'undo']);
  for (const t of list) {
    assert.match(t.name, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.ok(t.description.length > 60, `${t.name} says what it does`);
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.inputSchema.additionalProperties, false);
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof t.annotations[hint], 'boolean', `${t.name}.${hint}`);
    // The site comes from the sign-in. No tool has a field that could name one.
    const fields = JSON.stringify(t.inputSchema).match(/"[a-z_]+":\{/g) || [];
    for (const f of fields) assert.doesNotMatch(f, /"(site|site_id|tenant|account|account_id|store|domain|origin)":/);
  }
  const marks = Object.fromEntries(list.map((t) => [t.name, t.annotations]));
  for (const read of ['get_site', 'get_page', 'get_post', 'list_images', 'find_text', 'get_history', 'leads_by_source']) assert.deepEqual([marks[read].readOnlyHint, marks[read].destructiveHint, marks[read].openWorldHint], [true, false, false], read);
  for (const draft of ['edit_page', 'save_post', 'request_upload', 'update_settings', 'preview']) assert.deepEqual([marks[draft].readOnlyHint, marks[draft].destructiveHint, marks[draft].openWorldHint], [false, false, false], draft);
  assert.deepEqual([marks.swap_image.readOnlyHint, marks.swap_image.destructiveHint, marks.swap_image.openWorldHint], [false, false, true], 'swap_image reaches out to an address');
  for (const goesLive of ['publish', 'release_articles', 'set_article_feed', 'undo']) assert.deepEqual([marks[goesLive].readOnlyHint, marks[goesLive].destructiveHint, marks[goesLive].openWorldHint], [false, true, true], goesLive);
  assert.ok(JSON.stringify(list).length < 40000, 'the whole list stays small enough to read at the start of every chat');
  assert.equal(TOOLS.length, 17);
});

// The words an assistant reads lead it to preview, show the client, and
// publish on the client's word: nowhere do they say to finish every change
// with publish. (Whether helpers then do so is measured: README, "Publishing
// on the client's word".)
test('the server\'s words: preview and show the client; publish only on the client\'s word', () => {
  assert.doesNotMatch(INSTRUCTIONS, /finish with preview and publish/i);
  assert.match(INSTRUCTIONS, /Nothing goes live without the client's word\. After a change, call preview, show the client the preview address and what will change, and ask whether to publish\./);
  assert.match(INSTRUCTIONS, /when the client's own words asked for it to go out \("post it today", "publish it", "put it live"\) or said you need not ask/);
  const said = Object.fromEntries(TOOLS.map((t) => [t.name, t.description]));
  assert.match(said.publish, /Call it only on the client's word/);
  assert.match(said.publish, /A request for a change .* is not by itself that word: preview it, show the client the preview address and what will change, and ask whether to publish/);
  assert.match(said.undo, /use it as publish is used: on the client's word/);
  for (const t of TOOLS) assert.doesNotMatch(t.description, /finish with preview and publish|then publish with the version number/i, t.name);
});

test('a change goes to the draft, a preview shows it, and only publish makes it public', async () => {
  const w = await world();
  try {
    const headline = 'Know where your building wastes energy before you spend a penny';
    const edit = await tool(w.server, w.north, 'edit_page', { path: '/', headline, note: 'The client asked for a clearer headline' });
    assert.equal(edit.isError, false, edit.said);
    assert.equal(edit.data.draft_version, 2);
    assert.equal(edit.data.live_version, 1);
    assert.match(edit.data.next, /preview/);
    assert.ok(live(w, 'north').includes(OLD_H1), 'the live site still has the old headline');

    const site = await tool(w.server, w.north, 'get_site');
    assert.equal(site.data.draft_version, 2);
    assert.equal(site.data.live_version, 1);
    assert.equal(site.data.draft_differs_from_live, true);
    assert.equal(site.data.not_yet_public.length, 1);
    assert.ok(site.said.length < 150000);

    const pre = await tool(w.server, w.north, 'preview');
    assert.equal(pre.data.version, 2);
    assert.equal(pre.data.check.passed, true);
    assert.deepEqual(pre.data.compared_with_live.pages_changed, ['/']);
    assert.match(pre.data.preview_address, /^http:\/\/p-[0-9a-f]{32}\.localhost:\d+\/$/);
    // What the assistant is told next: show the client, and publish on their word only.
    assert.match(pre.data.next, /^Show the client what will change/);
    assert.match(pre.data.next, /only if the client has asked for it to go out .* or has said you need not ask; otherwise ask them whether to publish/);
    const shown = await localGet(pre.data.preview_address);
    assert.equal(shown.status, 200);
    assert.ok(shown.text.includes(`<h1>${headline}</h1>`));
    assert.equal(shown.headers['x-robots-tag'], 'noindex');
    assert.ok(shown.headers['content-security-policy'], 'the build\'s security header is served');
    assert.ok(live(w, 'north').includes(OLD_H1), 'a preview changes nothing a visitor sees');

    const pub = await tool(w.server, w.north, 'publish', { version: 2 });
    assert.equal(pub.isError, false, pub.said);
    assert.equal(pub.data.live_version, 2);
    assert.equal(pub.data.was_live_before, 1);
    assert.ok(live(w, 'north').includes(`<h1>${headline}</h1>`));
    assert.equal(live(w, 'north').includes('loses its energy</em></h1>'), false);
    const liveCopy = await localGet(pub.data.live_copy_address);
    assert.ok(liveCopy.text.includes(`<h1>${headline}</h1>`));

    // The history says who did it, through which assistant, and why.
    const hist = await tool(w.server, w.north, 'get_history');
    const v2 = hist.data.versions.find((v) => v.version === 2);
    assert.equal(v2.by, 'acct-north');
    assert.equal(v2.assistant, 'Test assistant');
    assert.equal(v2.note, 'The client asked for a clearer headline');
    assert.equal(v2.tool, 'edit_page');
    assert.equal(v2.live_now, true);
    assert.equal(v2.previewed, 'check passed');
    assert.equal(w.stores.north.version(2).by.assistant.says, 'tests 1.0.0');
    assert.ok(w.stores.north.version(2).by.grant.startsWith('grant_'));

    // The neighbour's site is as it was.
    assert.equal(w.stores.south.head(), 1);
    assert.ok(live(w, 'south').includes(OLD_H1));
  } finally { await w.close(); }
});

test('the everyday edits land on the built pages', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  const ok = async (name, args) => { const r = await tool(S, T, name, args); assert.equal(r.isError, false, `${name}: ${r.said}`); return r.data; };
  try {
    const today = (await ok('get_site', {})).today;
    // A fact corrected in a post, and nothing else touched.
    const before = (await ok('get_post', { slug: 'what-an-energy-audit-covers' }));
    assert.ok(before.body.includes('a frost setting at fifteen degrees'));
    const fix = await ok('save_post', { slug: 'what-an-energy-audit-covers', replace_text: [{ find: 'a frost setting at fifteen degrees', replace: 'a frost setting at twelve degrees' }] });
    assert.equal(fix.published, before.published);
    assert.equal(fix.updated, today);
    // One more question on a page.
    await ok('edit_page', { path: '/energy-audit/', add_faq: [{ question: 'Do you work outside Yorkshire?', answer: 'Yes. We cover the whole of the North of England, and travel is included in the fee.' }] });
    // A new phone number is refused while the site's brief names the old one as
    // a rule of every page: the brief is the studio's, and no tool here changes it.
    const phone = await tool(S, T, 'update_settings', { contact: { telephone: '0113 496 0456' } });
    assert.equal(phone.isError, true);
    assert.match(phone.said, /Nothing was saved/);
    assert.match(phone.said, /The brief's rule "Our phone number where a visitor never has to look for it"/);
    // A new email address, everywhere at once.
    await ok('update_settings', { contact: { email: 'office@larkfield.example' } });
    // A link in the menu, in its place.
    await ok('update_settings', { add_menu_link: { label: 'Free checklist', href: '/audit-checklist/', after: 'About' } });
    // A new page with a form.
    const page = await ok('edit_page', { path: '/spring-offer/', action: 'create', title: 'Spring offer: a free heating controls check', description: 'Book an energy audit in April and we check your heating controls free of charge, whatever the size of your building.', lead_offer: 'survey-call', body: 'Book an audit in **April** and we will check your heating controls at no charge.\n\n## What we check\n\n- Time clocks\n- Thermostats\n- Frost settings' });
    assert.equal(page.form, 'survey-call');
    // A page taken down, with the links to it.
    const gone = await ok('edit_page', { path: '/certificates/', action: 'remove' });
    assert.equal(gone.removed, true);
    // A new post.
    const post = await ok('save_post', { title: 'A heating time clock an hour out costs more than an audit', description: 'A time clock that is an hour out heats an empty building every working day. Here is what that costs over a winter, and how to check your own.', topics: ['Energy audits'], body: `Most heating runs on a time clock, and most time clocks are wrong.\n\n## What an hour costs\n\n${'An hour of heating an empty building costs real money every single day. '.repeat(6)}\n\n## How to check your own\n\n1. Find the clock.\n2. Compare it with your phone.\n\n## What to do about it\n\nReset it, and write the date on it.` });
    assert.equal(post.date, today);

    assert.ok(live(w, 'north', 'certificates/index.html'), 'nothing is public yet');
    const pre = await ok('preview', {});
    assert.equal(pre.check.passed, true);
    assert.deepEqual(pre.compared_with_live.pages_removed, ['/certificates/']);
    assert.ok(pre.compared_with_live.pages_added.includes('/spring-offer/') && pre.compared_with_live.pages_added.includes(post.address));
    assert.equal(pre.changes_not_yet_public.length, 7);
    await ok('publish', { version: pre.version });

    const article = live(w, 'north', 'insights/what-an-energy-audit-covers/index.html');
    assert.ok(article.includes('twelve degrees') && !article.includes('fifteen degrees'));
    assert.ok(article.includes(`"dateModified":"${today}`) || article.includes(`"dateModified": "${today}`));
    const audit = live(w, 'north', 'energy-audit/index.html');
    assert.ok(audit.includes('Do you work outside Yorkshire?') && audit.includes('travel is included in the fee'));
    const contact = live(w, 'north', 'contact/index.html');
    assert.ok(contact.includes('<a href="mailto:office@larkfield.example">office@larkfield.example</a>'));
    assert.ok(contact.includes('<a href="tel:+441134960123">+44 113 496 0123</a>'), 'and the phone number is the one the brief names');
    const home = live(w, 'north');
    assert.ok(home.includes('"email":"office@larkfield.example"') || home.includes('"email": "office@larkfield.example"'));
    let withMenu = 0;
    for (const file of fs.readdirSync(path.join(w.dataDir, 'published', 'north', 'live', 'public'), { recursive: true })) {
      if (!String(file).endsWith('.html')) continue;
      const html = live(w, 'north', String(file));
      assert.equal(html.includes('hello@larkfield.example'), false, `${file} still has the old email address`);
      assert.equal(html.includes('href="/certificates/"'), false, `${file} still links to the removed page`);
      // Pages that show the top menu (the checklist's own landing page and the thank-you page do not).
      if (html.includes('<nav class="nav" aria-label="Main">')) { withMenu += 1; assert.match(html, /<a[^>]*href="\/about\/"[^>]*>About<\/a>[\s\S]{0,400}?<a[^>]*href="\/audit-checklist\/"[^>]*>Free checklist<\/a>/, `${file} has the new menu entry after About`); }
    }
    assert.ok(withMenu >= 15, `${withMenu} pages show the menu`);
    assert.equal(live(w, 'north', 'certificates/index.html'), null);
    assert.equal(live(w, 'north', 'sitemap.xml').includes('/certificates/'), false);
    const spring = live(w, 'north', 'spring-offer/index.html');
    assert.ok(spring.includes('<h1>Spring offer: a free heating controls check</h1>') && /<form[^>]*>/.test(spring));
    assert.ok(live(w, 'north', 'sitemap.xml').includes('/spring-offer/'));
    const posts = live(w, 'north', 'insights/index.html');
    assert.ok(posts.indexOf(post.address) > 0 && posts.indexOf(post.address) < posts.indexOf('/insights/planning-a-retrofit-in-phases/'), 'the new post is first in the list');
    for (const feed of ['feed.xml', 'feed.json', 'sitemap.xml', 'llms.txt']) assert.ok(live(w, 'north', feed).includes(post.address), `${feed} lists the new post`);

    // The removed page is kept: version 1 still holds it, and so does the archive of the draft.
    assert.ok(w.stores.north.has(1, 'content/pages/certificates.md'));
    assert.ok(w.stores.north.has(w.stores.north.head(), 'archive/pages/certificates.md'));
    assert.deepEqual((await ok('get_site', {})).removed.pages, ['/certificates/']);

    // And back the way it was, live, in one step.
    const back = await ok('undo', { to_version: 1, make_live: true, note: 'The client changed their mind' });
    assert.equal(back.same_content_as_version, 1);
    assert.equal(back.undone_in_the_draft.length, 7);
    assert.ok(w.stores.north.same(back.draft_version, 1));
    assert.ok(live(w, 'north', 'certificates/index.html'));
    assert.ok(live(w, 'north', 'contact/index.html').includes('+44 113 496 0123'));
    assert.equal(w.stores.north.head(), 9, 'nothing was deleted: the eight earlier versions are all there');
  } finally { await w.close(); }
});

test('publish takes only a version that preview returned, and only if its check passed', async () => {
  let verdict = 'pass';
  const check = async (store, n) => {
    const r = await buildOnlyCheck(store, n);
    if (verdict === 'fail') return { ...r, passed: false, summary: 'The check found 1 problem.', problems: ['/about/ is 31 KB compressed; the target is 25 KB'] };
    if (verdict === 'cannot-run') return { ...r, ran: false, passed: false, summary: 'The check could not run: the browser it needs is not installed on this server. Nothing can be published until it runs.' };
    return r;
  };
  const w = await world({ check });
  const S = w.server, T = w.north;
  const liveNow = () => sha256(liveFile(w, 'north', 'about/index.html'));
  try {
    const first = liveNow();
    await tool(S, T, 'edit_page', { path: '/about/', lead: 'We are three assessors and a small office in Leeds, and we sell nothing but our time.' });

    // No preview at all.
    let r = await tool(S, T, 'publish', { version: 2 });
    assert.equal(r.isError, true);
    assert.match(r.said, /has not been previewed/);
    // A version that does not exist, and things that are not version numbers.
    assert.match((await tool(S, T, 'publish', { version: 99 })).said, /There is no version 99/);
    for (const bad of [{}, { version: '2' }, { version: 2.5 }, { version: 0 }, { version: -1 }, { version: 2, force: true }, { version: null }]) assert.equal((await tool(S, T, 'publish', bad)).isError, true, JSON.stringify(bad));
    assert.equal(liveNow(), first);

    // A preview whose check failed.
    verdict = 'fail';
    const failed = await tool(S, T, 'preview');
    assert.equal(failed.data.check.passed, false);
    assert.deepEqual(failed.data.check.problems, ['/about/ is 31 KB compressed; the target is 25 KB']);
    assert.match(failed.data.next, /cannot be published/);
    r = await tool(S, T, 'publish', { version: 2 });
    assert.equal(r.isError, true);
    assert.match(r.said, /did not pass its check/);
    assert.equal(liveNow(), first);

    // A check that could not run counts as not passed.
    verdict = 'cannot-run';
    const blind = await tool(S, T, 'preview');
    assert.equal(blind.data.check.passed, false);
    assert.match((await tool(S, T, 'publish', { version: 2 })).said, /did not pass its check/);
    assert.equal(liveNow(), first);

    // Once the check passes, the same version can go live.
    verdict = 'pass';
    assert.equal((await tool(S, T, 'preview')).data.check.passed, true);
    // The preview stands for version 2 only. A newer change is not covered by it.
    await tool(S, T, 'edit_page', { path: '/about/', eyebrow: 'Who we are' });
    r = await tool(S, T, 'publish', { version: 3 });
    assert.match(r.said, /has not been previewed/);
    r = await tool(S, T, 'publish', { version: 2 });
    assert.equal(r.isError, false, r.said);
    assert.match(r.data.note, /draft is at version 3/);
    assert.notEqual(liveNow(), first);
    assert.equal(liveFile(w, 'north', 'about/index.html').toString().includes('Who we are'), false, 'version 3 is not public');
    // Twice the same, and backwards, are both refused.
    assert.match((await tool(S, T, 'publish', { version: 2 })).said, /live version already/);
    assert.match((await tool(S, T, 'publish', { version: 1 })).said, /older than the live version/);

    // Straight back is only for a version that was live before.
    r = await tool(S, T, 'undo', { to_version: 2, make_live: true });
    assert.equal(r.isError, false, r.said);
    await tool(S, T, 'edit_page', { path: '/about/', eyebrow: 'The firm' });
    r = await tool(S, T, 'undo', { to_version: 3, make_live: true });
    assert.match(r.said, /was never live/);

    // Every refusal is on record.
    const refused = w.stores.north.events().filter((e) => e.kind === 'publish_refused').map((e) => e.why);
    assert.ok(['not_previewed', 'no_such_version', 'check_not_passed', 'older_than_live'].every((why) => refused.includes(why)), refused.join(','));
  } finally { await w.close(); }
});

test('a site can be published only so many times an hour', async () => {
  const w = await world({ limits: { publishesPerHour: 2 } });
  try {
    // The first publish of the hour was the site going live at set-up.
    await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'One' });
    assert.equal((await tool(w.server, w.north, 'publish', { version: (await tool(w.server, w.north, 'preview')).data.version })).isError, false);
    await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Two' });
    const r = await tool(w.server, w.north, 'publish', { version: (await tool(w.server, w.north, 'preview')).data.version });
    assert.equal(r.isError, true);
    assert.match(r.said, /2 times within the last hour/);
    assert.match((await tool(w.server, w.north, 'undo', { to_version: 1, make_live: true })).said, /within the last hour/);
  } finally { await w.close(); }
});

test('a change that would not build is not saved', async () => {
  const w = await world();
  try {
    // The sample's brief forbids one word on the site; the generator stops the build for it.
    const r = await tool(w.server, w.north, 'edit_page', { path: '/about/', lead: 'We offer energy solutions for every kind of commercial building in the North.' });
    assert.equal(r.isError, true);
    assert.match(r.said, /Nothing was saved, because the site would not build/);
    assert.equal(w.stores.north.head(), 1);
    // A link to a page that is not there is caught before the build.
    const link = await tool(w.server, w.north, 'edit_page', { path: '/about/', body: 'Read about [our prices](/prices/) before you call.' });
    assert.match(link.said, /the site has no page there/);
    assert.equal(w.stores.north.head(), 1);
    // Saying the same thing twice changes nothing.
    await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'The firm' });
    assert.match((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'The firm' })).said, /already says exactly that/);
    assert.equal(w.stores.north.head(), 2);
  } finally { await w.close(); }
});

// The net under the text door: a site's pages and feeds, as built, have a limit
// of their own. Every page is built again on every change, so a site that could
// grow without end would in the end need more than a build is allowed.
test('a change that would make the site\'s pages take more room than a site may is not saved', async () => {
  const w = await world();
  const S = w.server, T = w.north, store = w.stores.north;
  try {
    // Room for about two long articles more than the site has now.
    const now = (await tryBuild(store, store.tree(store.head()))).bytes;
    assert.ok(now > 100000, 'the size of the built pages is measured');
    S.env.work.limits.builtBytes = now + 450000;
    const article = (i) => ({ title: `A long article, part ${i}`, description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body: `Sentence ${i} of an article of honest length, in plain words. `.repeat(900) });
    let saved = 0, refusal = null;
    for (let i = 1; i <= 8 && !refusal; i++) {
      const r = await tool(S, T, 'save_post', article(i));
      if (r.isError) refusal = r; else saved += 1;
    }
    assert.ok(saved >= 1, 'an article of full length fits');
    assert.ok(refusal, 'eight long articles all fitted: the site grows without end');
    assert.match(refusal.said, /Nothing was saved, because the site's pages and feeds would then take \d+\.\d MB, and a site may take \d+\.\d MB at most/);
    assert.equal(store.head(), 1 + saved);
    // What is there stays open to change, and to taking away.
    assert.equal((await tool(S, T, 'edit_page', { path: '/about/', eyebrow: 'A small change' })).isError, false);
    assert.equal((await tool(S, T, 'save_post', { slug: 'a-long-article-part-1', remove: true })).isError, false);
    assert.equal((await tool(S, T, 'save_post', article(9))).isError, false, 'and there is room again');
  } finally { await w.close(); }
});

test('two changes at the same moment both land, one after the other', async () => {
  const w = await world();
  try {
    const [a, b, c] = await Promise.all([
      tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'First' }),
      tool(w.server, w.north, 'update_settings', { contact: { email: 'office@larkfield.example' } }),
      tool(w.server, w.north, 'edit_page', { path: '/contact/', eyebrow: 'Third' }),
    ]);
    assert.deepEqual([a.data.draft_version, b.data.draft_version, c.data.draft_version].sort(), [2, 3, 4]);
    const site = w.stores.north;
    assert.ok(site.readText(4, 'content/pages/about.md').includes('eyebrow: First'));
    assert.ok(site.readText(4, 'site.json').includes('office@larkfield.example'));
    assert.ok(site.readText(4, 'content/pages/contact.md').includes('eyebrow: Third'));
  } finally { await w.close(); }
});

// One site's requests wait in a line that has an end (work-waiting). Slow work
// can so hold a few requests, and never pile them up without limit.
test('a burst of requests for one site: as many wait as the line holds, the rest are refused at once, and the other site is not kept waiting', async () => {
  const w = await world({ live: false, limits: { workWaiting: 2 } });
  const S = w.server, store = w.stores.north;
  const busy = /still working through earlier requests for this site.*was not started and changed nothing/s;
  try {
    // Six changes at the same moment: one is worked on, two wait, three are told to come back.
    const [south, ...north] = await Promise.all([
      tool(S, w.south, 'edit_page', { path: '/about/', eyebrow: 'The other site' }),
      ...Array.from({ length: 6 }, (_, i) => tool(S, w.north, 'edit_page', { path: '/about/', eyebrow: `Change ${i + 1}` })),
    ]);
    assert.equal(south.isError, false, south.said);
    const saved = north.filter((r) => !r.isError), refused = north.filter((r) => r.isError);
    assert.deepEqual([saved.length, refused.length], [3, 3], north.map((r) => r.said.slice(0, 60)).join(' | '));
    for (const r of refused) assert.match(r.said, busy);
    assert.deepEqual(saved.map((r) => r.data.draft_version).sort(), [2, 3, 4]);
    assert.equal(store.head(), 4, 'a refused change stored nothing');
    // The same for the reads that are jobs of the work process.
    const reads = await Promise.all(Array.from({ length: 5 }, () => tool(S, w.north, 'get_page', { path: '/about/' })));
    assert.deepEqual([reads.filter((r) => !r.isError).length, reads.filter((r) => r.isError).length], [3, 2]);
    for (const r of reads.filter((x) => x.isError)) assert.match(r.said, busy);
    // And the line is free again afterwards.
    assert.equal((await tool(S, w.north, 'edit_page', { path: '/about/', eyebrow: 'Afterwards' })).isError, false);
    assert.deepEqual(S.env.work.state(), { processes: 0, running: 0, waiting: 0 });
  } finally { await w.close(); }
});

// A photo may be 8 MB, and it is held in the server's own memory while it is
// fetched and until its job has it. So it is fetched inside its site's line.
test('photo swaps at the same moment for one site: one photo is fetched at a time, and a swap the line has no room for fetches nothing', async () => {
  const van = makePng(640, 400, [30, 90, 160]);
  let open = 0, most = 0, hits = 0;
  const host = http.createServer((req, res) => {
    hits += 1; open += 1; most = Math.max(most, open);
    setTimeout(() => { open -= 1; res.writeHead(200, { 'content-type': 'image/png' }).end(van); }, 150);
  });
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${host.address().port}`;
  const w = await world({ live: false, limits: { workWaiting: 2 }, fetchAllowOrigins: [origin] });
  try {
    const swaps = await Promise.all(Array.from({ length: 6 }, (_, i) => tool(w.server, w.north, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_url: `${origin}/van-${i}.png`, description: 'Our survey van outside a warehouse' })));
    const refused = swaps.filter((r) => /still working through earlier requests for this site/.test(r.said));
    assert.equal(refused.length, 3, swaps.map((r) => r.said.slice(0, 60)).join(' | '));
    assert.equal(swaps.filter((r) => !r.isError).length >= 1, true, 'no swap was saved');
    assert.equal(hits, 3, 'a swap that was refused for want of room in the line fetched its photo first');
    assert.equal(most, 1, `${most} photos of one site were being fetched at the same moment`);
  } finally { await w.close(); await new Promise((resolve) => { host.closeAllConnections?.(); host.close(resolve); }); }
});

// The build-only check keeps the folder of its build for the publisher.
test('a build-only check that cannot hand its build on leaves no folder of it behind', async () => {
  const store = { site: { id: 'north' }, dir: tmp('no-store-') };
  const kept = (file) => { const dir = tmp('kept-'); fs.mkdirSync(path.join(dir, 'out')); if (file != null) fs.writeFileSync(path.join(dir, 'out', 'build.json'), file); return dir; };
  try {
    for (const file of ['not JSON', '{}', null]) {
      const dir = kept(file);
      await assert.rejects(buildOnlyCheck(store, 1, { work: { run: async () => ({ built: true, dir }) } }));
      assert.equal(fs.existsSync(dir), false, `the folder stayed behind (build.json: ${file})`);
    }
    const unbuilt = kept(null);
    const r = await buildOnlyCheck(store, 1, { work: { run: async () => ({ built: false, problems: ['It does not build'], dir: unbuilt }) } });
    assert.deepEqual([r.ran, r.passed, r.dir], [true, false, null]);
    assert.equal(fs.existsSync(unbuilt), false, 'the folder of a build that failed stayed behind');
    // A build that is handed on keeps its folder: the publisher needs it.
    const good = kept(JSON.stringify({ pages: [{ path: '/' }] }));
    const ok = await buildOnlyCheck(store, 1, { work: { run: async () => ({ built: true, dir: good }) } });
    assert.deepEqual([ok.passed, ok.dir, fs.existsSync(good)], [true, good, true]);
    fs.rmSync(good, { recursive: true, force: true });
  } finally { fs.rmSync(store.dir, { recursive: true, force: true }); }
});

test('a photo comes by address or from the library, always with a description', async () => {
  const van = makePng(1200, 800, [30, 90, 160]);
  const host = await webHost({ '/van.png': { type: 'image/png', body: van }, '/logo.svg': { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') }, '/page.html': { type: 'text/html', body: '<html><img src="van.png"></html>' } });
  const w = await world({ fetchAllowOrigins: [host.origin] });
  const S = w.server, T = w.north;
  try {
    const images = await tool(S, T, 'list_images');
    const old = images.data.images.find((i) => i.image === 'img/site-survey.jpg');
    assert.ok(old.used_on.some((u) => u.startsWith('/about/')));

    // No description, no swap.
    let r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_url: `${host.origin}/van.png` });
    assert.equal(r.isError, true);
    assert.match(r.said, /needs "description"/);
    // Not a photo.
    for (const bad of ['/logo.svg', '/page.html']) assert.match((await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', from_url: `${host.origin}${bad}`, description: 'Our survey van outside a warehouse' })).said, /did not return a photo/);
    // Not an address the server will fetch.
    for (const bad of ['http://example.com/van.png', 'https://127.0.0.1/van.png', 'https://169.254.169.254/latest/meta-data/', 'file:///etc/passwd', 'https://localhost/x.png']) {
      r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', from_url: bad, description: 'Our survey van outside a warehouse' });
      assert.equal(r.isError, true, bad);
    }
    // The logo is the design's.
    assert.match((await tool(S, T, 'swap_image', { current: 'logo.svg', from_url: `${host.origin}/van.png`, description: 'Our survey van outside a warehouse' })).said, /belong to the design/);
    // A description is words, not markup.
    assert.equal((await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', from_url: `${host.origin}/van.png`, description: 'A van"><script>alert(1)</script>' })).isError, true);
    assert.equal(w.stores.north.head(), 1);

    // The swap, on the one page the client named.
    r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_url: `${host.origin}/van.png`, description: 'Our survey van parked outside a client\'s warehouse' });
    assert.equal(r.isError, false, r.said);
    assert.deepEqual(r.data.swapped_on, ['/about/']);
    assert.match(r.data.image, /^img\/our-survey-van-parked-outside-a-client[a-z0-9-]*-[0-9a-f]{8}\.png$/);
    assert.deepEqual([r.data.width, r.data.height], [1200, 800]);
    const pre = await tool(S, T, 'preview');
    await tool(S, T, 'publish', { version: pre.data.version });
    const about = liveFile(w, 'north', 'about/index.html').toString();
    const img = /<img[^>]*alt="Our survey van parked outside a client&#39;s warehouse"[^>]*>|<img[^>]*alt="Our survey van parked outside a client's warehouse"[^>]*>/.exec(about)?.[0];
    assert.ok(img, 'the About page shows the new picture with its description');
    assert.match(img, /width="1200"/);
    assert.match(img, /height="800"/);
    const src = /src="([^"]+)"/.exec(img)[1];
    assert.ok(liveFile(w, 'north', src.replace(/^\//, '')).equals(van), 'the bytes on the page are the new photo\'s');
    assert.equal(about.includes('site-survey'), false, 'the old photo is off the About page');
    assert.ok(w.stores.north.readText(2, 'content/home.md').includes('src: img/site-survey.jpg'), 'the home page was not touched');
    // Where it came from is on record.
    const listed = (await tool(S, T, 'list_images')).data.images.find((i) => i.image === r.data.image);
    assert.equal(listed.came_from, `${host.origin}/van.png`);
    assert.deepEqual(listed.used_on, ['/about/ (in the text)']);

    // The same picture again, from the library, for the home page's opening section.
    r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: '/', from_library: r.data.image, description: 'Our survey van parked outside a warehouse' });
    assert.equal(r.isError, false, r.said);
    assert.ok(w.stores.north.readText(3, 'content/home.md').includes('our-survey-van'));
  } finally { await w.close(); await host.close(); }
});

// A swap writes the new picture and its description at every place the old
// picture is shown, so it could make a text longer than the door lets one be.
test('a swapped photo cannot make a text longer than a text may be', async () => {
  const host = await webHost({ '/van.png': { type: 'image/png', body: makePng(1200, 800, [30, 90, 160]) } });
  const w = await world({ fetchAllowOrigins: [host.origin] });
  const S = w.server, T = w.north;
  try {
    const body = `${'Words about the survey, at ordinary length. '.repeat(10)}\n\n${'![Survey](img/site-survey.jpg) '.repeat(1500)}`;
    assert.equal((await tool(S, T, 'save_post', { title: 'One picture in many places', description: 'A description of ordinary length that says what the page is about, in plain words.', topics: ['retrofit'], body })).isError, false);
    const swap = (description) => tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: 'one-picture-in-many-places', from_url: `${host.origin}/van.png`, description });
    const long = await swap(`Our survey van parked outside a warehouse on a grey morning in the north. ${'It is white. '.repeat(15)}`.trim());
    assert.equal(long.isError, true);
    assert.match(long.said, /the text of \/insights\/one-picture-in-many-places\/ would be \d+ characters long; the most it can be is 60000/);
    assert.equal(w.stores.north.head(), 2);
    const short = await swap('Our van');
    assert.equal(short.isError, false, short.said);
    assert.ok(w.stores.north.readText(3, 'content/articles/one-picture-in-many-places.md').length < 61000);
  } finally { await w.close(); await host.close(); }
});

test('arguments a tool does not take are refused, with words that help', async () => {
  const w = await world();
  try {
    let r = await tool(w.server, w.north, 'get_site', { site: 'south' });
    assert.equal(r.isError, true);
    assert.match(r.said, /has "site", which get_site does not take/);
    r = await tool(w.server, w.north, 'edit_page', { path: '/about/', html: '<b>x</b>' });
    assert.match(r.said, /has "html", which edit_page does not take/);
    r = await tool(w.server, w.north, 'edit_page', { path: '/about/', action: 'delete' });
    assert.match(r.said, /must be one of: change, create, remove, restore/);
    r = await tool(w.server, w.north, 'save_post', { slug: 'no-such-post', title: 'A new title for it' });
    assert.match(r.said, /leave "slug" out/);
    r = await tool(w.server, w.north, 'get_page', { path: '/nowhere/' });
    assert.equal(r.isError, true);
    r = await tool(w.server, w.north, 'undo', { to_version: 1 });
    assert.match(r.said, /must be an earlier version/);
    const raw = await mcp(w.server, w.north, 'tools/call', { name: 'get_site', arguments: [] });
    assert.equal(raw.json.result.isError, true);
    assert.equal(w.stores.north.head(), 1);
  } finally { await w.close(); }
});

test('find_text also sees the words the studio set, and says that no tool changes them', async () => {
  const w = await world();
  try {
    // The home page's list of services comes from the site's brief, not from a page.
    // (The joined sample's home page has the same words in one design direction's
    // list of services, which is the home page's own and is found as such.)
    let r = await tool(w.server, w.north, 'find_text', { text: 'reports a landlord or lender asks for' });
    assert.equal(r.data.places, 2, JSON.stringify(r.data));
    assert.deepEqual(r.data.found_in.map((f) => f.where), ['the home page (/)', 'the words the studio set for the site']);
    assert.match(r.data.note, /^1 of these are in the words the studio set for the site/);
    assert.match(r.data.note, /No tool here changes those/);
    // Proof the client has not agreed to show is not on the site, and is not searched.
    r = await tool(w.server, w.north, 'find_text', { text: 'Calder Mills' });
    assert.equal(r.data.places, 0);
    // Words of the client's own are found without that note.
    r = await tool(w.server, w.north, 'find_text', { text: 'thermal camera' });
    assert.equal(r.data.places > 0, true);
    assert.equal(r.data.note, undefined);
    // One character is enough: a currency sign, for example.
    r = await tool(w.server, w.north, 'find_text', { text: '%' });
    assert.equal(r.isError, false, r.said);
    r = await tool(w.server, w.north, 'find_text', { text: '   ' });
    assert.equal(r.isError, true);
  } finally { await w.close(); }
});

test('preview names the rules that only a person can judge', async () => {
  const check = async (store, n) => ({ ...(await buildOnlyCheck(store, n)), forAPerson: ['No stock photographs of handshakes'] });
  const w = await world({ check });
  try {
    await tool(w.server, w.north, 'edit_page', { path: '/about/', headline: 'Who walks round your building' });
    const first = await tool(w.server, w.north, 'preview');
    assert.deepEqual(first.data.check.for_a_person.rules, ['No stock photographs of handshakes']);
    assert.match(first.data.check.for_a_person.note, /do not stop a publish/);
    // The same version asked for again keeps them.
    const again = await tool(w.server, w.north, 'preview');
    assert.deepEqual(again.data.check.for_a_person.rules, ['No stock photographs of handshakes']);
    assert.equal((await tool(w.server, w.north, 'publish', { version: 2 })).data.live_version, 2);
  } finally { await w.close(); }
});
