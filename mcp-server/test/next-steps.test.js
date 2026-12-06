// The next step each kind of page offers, as the client changes it through update_settings
// (site.json, next_steps). The generator chooses the steps when it builds the site; these tests
// hold that what the tool writes is what the build reads, that a wrong step is refused before
// anything is saved, and that taking a page down takes it out of the steps as well. Every name
// and address below is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, tool, builtPage } from './helpers.js';

test('the next step of each kind of page, changed through update_settings', async () => {
  const w = await world({ live: false });
  const S = w.server, T = w.north;
  const ok = async (name, args) => { const r = await tool(S, T, name, args); assert.equal(r.isError, false, `${name}: ${r.said}`); return r.data; };
  const no = async (args, said) => { const r = await tool(S, T, 'update_settings', args); assert.equal(r.isError, true, JSON.stringify(args)); assert.match(r.said, said); };
  const stepsIn = (html) => [...(html.match(/<aside class="next-step"[\s\S]*?<\/aside>|<p class="actions next-step">[\s\S]*?<\/p>|<ul class="next next-step"[\s\S]*?<\/ul>/)?.[0] || '').matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  try {
    // What the sample sets: which service an article on each topic leads to.
    const before = await ok('get_site', {});
    assert.deepEqual(before.next_steps, { services: { 'energy-audits': '/energy-audit/', retrofit: '/retrofit-plan/', 'rules-and-certificates': '/certificates/' } });

    const changed = await ok('update_settings', { next_steps: { article: ['case_studies', 'primary'], after_download: ['/how-we-survey/', 'primary'], services: { retrofit: '/energy-audit/' } }, note: 'The client wants readers to see the work first' });
    assert.ok(changed.changed.includes('next step of article pages') && changed.changed.includes('which service each topic leads to'), changed.changed.join(', '));
    const after = await ok('get_site', {});
    assert.deepEqual(after.next_steps.article, ['case_studies', 'primary']);
    assert.deepEqual(after.next_steps.after_download, ['/how-we-survey/', 'primary']);
    assert.equal(after.next_steps.services.retrofit, '/energy-audit/', 'one topic changed');
    assert.equal(after.next_steps.services['rules-and-certificates'], '/certificates/', 'and the others kept');

    const pre = await ok('preview', {});
    assert.equal(pre.check.passed, true);
    assert.deepEqual(stepsIn(builtPage(w, 'north', pre.version, '/insights/heat-pumps-for-small-offices/')), ['/case-studies/', '/contact/']);
    assert.deepEqual(stepsIn(builtPage(w, 'north', pre.version, '/thanks/audit-checklist/')).slice(0, 2), ['/how-we-survey/', '/contact/']);

    // Refused, and nothing saved.
    const head = w.stores.north.head();
    await no({ next_steps: { article: ['somewhere'] } }, /a step is one of primary, secondary, guide/);
    await no({ next_steps: { article: ['/no-such-page/'] } }, /\/no-such-page\/, which is no page of the site/);
    await no({ next_steps: { service: ['/thanks/'] } }, /a page that thanks a visitor for a form/);
    await no({ next_steps: { article: [] } }, /give at least one step, or null|must NOT have fewer than 1 items/);
    await no({ next_steps: { article: ['primary', 'primary'] } }, /names a step twice/);
    await no({ next_steps: { services: { boilers: '/energy-audit/' } } }, /the topic "boilers", which the site does not have/);
    await no({ next_steps: { services: { retrofit: '/about/' } } }, /not a service page of the site\. They are: /);
    await no({ next_steps: { landing: ['primary'] } }, /landing|must NOT have additional properties/);
    assert.equal(w.stores.north.head(), head);

    // null puts back what such a page offers when nothing is set.
    await ok('update_settings', { next_steps: { article: null } });
    assert.equal((await ok('get_site', {})).next_steps.article, undefined);

    // A page taken down leaves the steps too: the topic that led to it leads to the first service.
    const gone = await ok('edit_page', { path: '/certificates/', action: 'remove' });
    assert.ok(gone.also.some((n) => /Articles on the topic "rules-and-certificates" now lead to the site's first service/.test(n)), gone.also.join(' | '));
    const steps = (await ok('get_site', {})).next_steps;
    assert.equal(steps.services['rules-and-certificates'], undefined);
    const pre2 = await ok('preview', {});
    assert.equal(pre2.check.passed, true);
    assert.deepEqual(stepsIn(builtPage(w, 'north', pre2.version, '/insights/reading-an-energy-performance-certificate/')).slice(0, 1), ['/energy-audit/']);
    // And a page named in a list leaves that list.
    await ok('update_settings', { next_steps: { about: ['/how-we-survey/', 'primary'] } });
    const gone2 = await ok('edit_page', { path: '/how-we-survey/', action: 'remove' });
    assert.ok(gone2.also.some((n) => /about pages no longer offer \/how-we-survey\//.test(n)), gone2.also.join(' | '));
    assert.deepEqual((await ok('get_site', {})).next_steps.about, ['primary']);
  } finally { await w.close(); }
});
