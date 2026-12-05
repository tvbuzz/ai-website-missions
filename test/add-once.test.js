// The product's central promise: something new is added to the shared core in
// one place, and every page of every site has it at the next build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite, defaultRegistry, extractJsonLd, validateGraph } from '../core/index.js';
import { sample, minimal, tmp, read, htmlFiles, built } from './helpers.js';

// The one place: a node builder. Nothing else in the core, and nothing in either site, changes.
const speakable = {
  name: 'speakable',
  build: ({ page, id }) => ({
    '@type': 'SpeakableSpecification',
    '@id': id.of(page, 'speakable'),
    cssSelector: ['h1', '.lead'],
  }),
};

for (const [name, siteDir] of [['the sample site', sample], ['a second, unrelated site', minimal]]) {
  test(`a schema type registered once is on every page of ${name}`, async () => {
    const before = await built(siteDir);
    for (const file of htmlFiles(before)) assert.ok(!read(before, file).includes('SpeakableSpecification'), `${file} had it before it was added`);

    const registry = defaultRegistry().register(speakable);
    const after = await buildSite({ siteDir, outDir: tmp('added'), registry, quiet: true });
    assert.equal(after.manifest.pages.length, before.manifest.pages.length);
    assert.ok(after.manifest.schema_builders.includes('speakable'), 'the build record names the new builder');

    for (const page of after.manifest.pages) {
      const blocks = extractJsonLd(read(after, page.file)).map((text) => JSON.parse(text));
      assert.equal(blocks.length, 1, `${page.file} has one schema block`);
      const nodes = blocks[0]['@graph'].filter((n) => n['@type'] === 'SpeakableSpecification');
      assert.equal(nodes.length, 1, `${page.file} has the new node once`);
      assert.equal(nodes[0]['@id'], `${after.site.origin}${page.path}#speakable`);
      assert.deepEqual(validateGraph(blocks[0], { requireSiteNodes: true }), [], `${page.file} still has a valid graph`);
    }
  });
}

test('a builder with a condition lands only on the pages it applies to', async () => {
  const registry = defaultRegistry().register({
    name: 'howto',
    when: (page) => page.kind === 'article',
    build: ({ page, id }) => ({ '@type': 'HowTo', '@id': id.of(page, 'howto'), name: page.title }),
  });
  const b = await buildSite({ siteDir: sample, outDir: tmp('cond'), registry, quiet: true });
  for (const page of b.manifest.pages) {
    const has = read(b, page.file).includes('"HowTo"');
    assert.equal(has, page.kind === 'article', page.file);
  }
});

test('the registry refuses a second builder of the same name, and a node without an id', async () => {
  assert.throws(() => defaultRegistry().register({ name: 'organization', build: () => ({}) }), /already registered/);
  const registry = defaultRegistry().register({ name: 'broken', build: () => ({ '@type': 'Thing', name: 'no id' }) });
  await assert.rejects(buildSite({ siteDir: minimal, outDir: tmp('broken'), registry, quiet: true }), /without @id or @type/);
});

test('the default registry is not changed by a test that adds to its own copy', () => {
  assert.ok(!defaultRegistry().names().includes('speakable'));
});
