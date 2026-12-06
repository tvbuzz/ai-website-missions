// Pages in folders of their own: the joined generator keeps its case studies in
// content/pages/case-studies/, and site control reads, changes, removes, brings
// back and publishes them as it does any other page. On the stand-in publisher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, tool, liveFile } from './helpers.js';

const live = (w, site, rel = 'index.html') => liveFile(w, site, rel)?.toString('utf8') ?? null;
const CASE = '/case-studies/business-park-heating/';

test('a case study in a folder of its own is a page like any other: read, changed, removed, brought back, published', { timeout: 300000 }, async () => {
  const w = await world();
  const S = w.server, T = w.north;
  const ok = async (name, args) => { const r = await tool(S, T, name, args); assert.equal(r.isError, false, `${name}: ${r.said}`); return r.data; };
  try {
    // The sample was taken in whole, the files in the folder included, and is live.
    assert.ok(w.stores.north.has(1, 'content/pages/case-studies/business-park-heating.md'));
    assert.ok(w.stores.north.has(1, 'content/pages/case-studies/print-works-roof.md'));
    assert.match(live(w, 'north', 'case-studies/business-park-heating/index.html'), /A business park that heated empty units/);
    // The second case study waits on a figure the studio has not confirmed, so
    // the generator holds it back: it is a page of the draft, not of the site.
    assert.equal(live(w, 'north', 'case-studies/print-works-roof/index.html'), null);

    const site = await ok('get_site', {});
    const paths = site.pages.map((p) => p.path);
    for (const p of ['/case-studies/', CASE, '/case-studies/print-works-roof/']) assert.ok(paths.includes(p), `get_site lists ${p}: ${paths}`);
    assert.equal(site.pages.find((p) => p.path === CASE).template, 'case_study');
    const page = await ok('get_page', { path: CASE });
    assert.equal(page.title, 'A business park that heated empty units');

    // Changed: the file in the folder is rewritten, and nothing else.
    const changed = await ok('edit_page', { path: CASE, title: 'A business park that stopped heating empty units' });
    assert.equal(changed.page, CASE);
    const v2 = w.stores.north.head();
    assert.match(w.stores.north.readText(v2, 'content/pages/case-studies/business-park-heating.md'), /title: A business park that stopped heating empty units/);
    assert.deepEqual(w.stores.north.list(v2, 'content/pages/').filter((f) => !w.stores.north.list(1, 'content/pages/').includes(f)), []);

    // Removed: kept in the archive under its folder, and gone from the built site.
    const gone = await ok('edit_page', { path: '/case-studies/print-works-roof/', action: 'remove' });
    assert.equal(gone.removed, true);
    const v3 = w.stores.north.head();
    assert.equal(w.stores.north.has(v3, 'content/pages/case-studies/print-works-roof.md'), false);
    assert.ok(w.stores.north.has(v3, 'archive/pages/case-studies/print-works-roof.md'));
    assert.deepEqual((await ok('get_site', {})).removed.pages, ['/case-studies/print-works-roof/']);

    // The draft with both is previewed and published: the built pages show them.
    const pre = await ok('preview', {});
    assert.equal(pre.check.passed, true, JSON.stringify(pre.check));
    assert.deepEqual(pre.compared_with_live.pages_removed, []);
    assert.ok(pre.compared_with_live.pages_changed.includes(CASE));
    await ok('publish', { version: pre.version });
    assert.match(live(w, 'north', 'case-studies/business-park-heating/index.html'), /A business park that stopped heating empty units/);
    assert.equal(live(w, 'north', 'case-studies/print-works-roof/index.html'), null);

    // Brought back: to the same folder, and published again.
    const back = await ok('edit_page', { path: '/case-studies/print-works-roof/', action: 'restore' });
    assert.equal(back.restored, true);
    const v5 = w.stores.north.head();
    assert.ok(w.stores.north.has(v5, 'content/pages/case-studies/print-works-roof.md'));
    assert.equal(w.stores.north.has(v5, 'archive/pages/case-studies/print-works-roof.md'), false);
    const pre2 = await ok('preview', {});
    assert.equal(pre2.check.passed, true, JSON.stringify(pre2.check));
    await ok('publish', { version: pre2.version });
    assert.match(live(w, 'north', 'case-studies/business-park-heating/index.html'), /A business park that stopped heating empty units/);

    // A new page is still made at the top, whatever its address.
    const made = await ok('edit_page', { path: '/case-studies/spring-offer/', action: 'create', title: 'Spring offer for case-study readers', description: 'Book an energy audit in April and we check your heating controls free of charge, whatever the size of your building.', body: 'Book an audit in **April**.' });
    assert.equal(made.page, '/case-studies/spring-offer/');
    assert.ok(w.stores.north.has(w.stores.north.head(), 'content/pages/case-studies-spring-offer.md'));
  } finally { await w.close(); }
});
