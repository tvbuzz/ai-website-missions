// The site index (core 0.20.0): a page that site.json's site_index names lists every page of the
// site below its own words, and every page that nothing else reaches, so that no page is left
// that only the sitemap finds. The site is the invented minimal one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { minimal, tmp, copyOf, read } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('index'), quiet: true, ...options });
const unreached = (b) => b.warnings.filter((n) => /^no link leads to/.test(n));
const INDEX = `---
title: "Every page"
description: "Every page of Tidewater's site, by section."
updated: "2026-10-02"
template: "page"
path: "/every-page/"
---

Every page of the site, by section.
`;
// The minimal site with an index page, linked from its footer, and some changes of a test's own.
function withIndex(change) {
  return copyOf(minimal, (edit, at) => {
    fs.writeFileSync(path.join(at, 'content/pages/every-page.md'), INDEX);
    edit('site.json', (s) => {
      s.site_index = '/every-page/';
      s.footer = { columns: [{ title: 'More', links: [{ label: 'Every page', href: '/every-page/' }] }] };
      change?.(s);
    });
  });
}
const linksOf = (html) => [...html.matchAll(/<ul class="site-index">([\s\S]*?)<\/ul>/g)].flatMap(([, ul]) => [...ul.matchAll(/href="([^"]+)"/g)].map(([, h]) => h));

test('the site index lists every page that is no article, list or topic, below its own words, and a page the menu misses is reached through it', async () => {
  const b = await build(withIndex((s) => { s.navigation = s.navigation.filter((n) => n.href !== '/bookkeeping/'); }));
  const html = read(b, 'every-page/index.html');
  assert.match(html, /Every page of the site, by section\./, 'the page\'s own words stay, first');
  const links = linksOf(html);
  for (const p of b.pages.filter((x) => !['article', 'listing', 'topic', 'notfound', 'thanks'].includes(x.kind) && x.path !== '/every-page/' && x.source?.noindex !== true)) {
    assert.ok(links.includes(p.path), `${p.path} is listed`);
  }
  assert.ok(!links.includes('/every-page/'), 'the index does not list itself');
  assert.ok(!links.some((h) => h.startsWith('/notes/')), 'the articles, their list and topics are reached by the menu, so they are not listed');
  assert.ok(links.includes('/bookkeeping/'), 'the page the menu left out is listed');
  assert.match(html, /<h2 id="index-pages">Pages<\/h2>/);
  assert.deepEqual(unreached(b), [], b.warnings.join(' | '));
  // Every other page links the index from its footer.
  assert.match(read(b, 'index.html'), /href="\/every-page\/"/);
  assert.equal(b.pages.find((p) => p.path === '/every-page/').siteIndex, links.length);
});

test('a page that only the index would lead to is listed too, even an article, and the build then names no page that nothing reaches', async () => {
  const noWayIn = (s) => { s.navigation = s.navigation.filter((n) => n.href !== s.articles.path); s.next_steps = { ...s.next_steps, after_enquiry: ['/about/'] }; };
  const without = await build(copyOf(minimal, (edit) => edit('site.json', noWayIn)));
  assert.equal(unreached(without).length, 1, 'without the index, the notes are reached by nothing');
  const b = await build(withIndex(noWayIn));
  const links = linksOf(read(b, 'every-page/index.html'));
  assert.ok(links.includes('/notes/'), 'the list of articles is listed');
  for (const a of b.articles) assert.ok(links.includes(a.path), `${a.path} is listed`);
  assert.deepEqual(unreached(b), [], b.warnings.join(' | '));
  // The same in a draft, whose pages are all marked noindex for search engines.
  const draft = await build(withIndex(noWayIn), { draft: true });
  assert.deepEqual(unreached(draft), [], draft.warnings.join(' | '));
  for (const a of draft.articles) assert.ok(linksOf(read(draft, 'every-page/index.html')).includes(a.path));
});

test('pages in a folder stand under the title of the folder\'s own page', async () => {
  const dir = withIndex();
  fs.writeFileSync(path.join(dir, 'content/pages/bookkeeping-monthly.md'), `---\ntitle: "Monthly books"\ndescription: "Monthly bookkeeping for a kitchen, closed by the fifth working day."\nupdated: "2026-10-02"\ntemplate: "page"\npath: "/bookkeeping/monthly/"\n---\n\nThe month's books, closed by the fifth working day.\n`);
  const b = await build(dir);
  const html = read(b, 'every-page/index.html');
  const own = b.pages.find((p) => p.path === '/bookkeeping/');
  const heading = own.source.nav_title || own.title;
  assert.match(html, new RegExp(`<h2 id="index-bookkeeping">${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h2>\\n<ul class="site-index"><li><a href="/bookkeeping/monthly/">Monthly books</a></li></ul>`));
  assert.ok(html.indexOf('id="index-pages"') < html.indexOf('id="index-bookkeeping"'), 'the site\'s own pages stand first');
});

test('a site_index that names no page of the site, or one of another template, stops the build', async () => {
  await assert.rejects(build(copyOf(minimal, (edit) => edit('site.json', (s) => { s.site_index = '/every-page/'; }))), /site_index names \/every-page\/, and no page of the site has that address/);
  await assert.rejects(build(copyOf(minimal, (edit) => edit('site.json', (s) => { s.site_index = '/about/'; }))), /site_index names \/about\/, which is a page of the template "about"/);
  await assert.rejects(build(copyOf(minimal, (edit) => edit('site.json', (s) => { s.site_index = 'every page'; }))), /site_index/);
});
