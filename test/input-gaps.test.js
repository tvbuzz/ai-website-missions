// Four small gaps in how the generator took a site's settings and brief. None put markup
// on a page. Each test is the smallest case: it failed before its mend and passes with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite, resolveTheme } from '../core/index.js';
import { tokenTable } from '../core/foundation/load.js';
import { llmsTxt } from '../core/foundation/outputs/llms.js';
import { minimal, tmp, copyOf } from './helpers.js';

const brief = () => JSON.parse(fs.readFileSync(path.join(minimal, 'brief.json'), 'utf8'));
const table = tokenTable();
const urls = { rss: 'https://s.example/feed.xml', jsonFeed: 'https://s.example/feed.json', licence: 'https://s.example/content-licence/', standards: 'https://s.example/editorial-standards/' };

test('gap 1: llms.txt keeps the site\'s name on one line, and a page title cannot forge a link line', () => {
  const page = { kind: 'page', url: 'https://s.example/notes/', title: 'Notes](https://other.example/) [more', description: 'What we wrote down.' };
  const text = llmsTxt({ name: 'Larkfield\n\n## Pages\n\n- [Prices](https://other.example/): forged', oneLiner: 'Energy audits.', urls }, [page]);
  const lines = text.split('\n');
  assert.equal(lines[0], '# Larkfield ## Pages - \\[Prices\\](https://other.example/): forged', 'the name is one line, with no link in it');
  assert.equal(lines.filter((l) => l.startsWith('## ')).length, 1, 'the only heading is the build\'s own');
  const entries = lines.filter((l) => l.startsWith('- '));
  assert.deepEqual(entries, ['- [Notes\\](https://other.example/) \\[more](https://s.example/notes/): What we wrote down.']);
  // What a reader of the convention sees: one link in each entry, to the page's own address.
  const links = entries.flatMap((l) => [...l.matchAll(/(?<!\\)\[(?:\\.|[^\]\\])*\]\(([^)]*)\)/g)].map((m) => m[1]));
  assert.deepEqual(links, ['https://s.example/notes/']);
});

test('gap 2: a three-digit colour in a direction\'s palette is refused, not measured as another colour', () => {
  const b = brief();
  const palette = b.taste.colour.palette.value;
  b.directions[0].settings['/taste/colour/palette'] = { ...palette, ink: '#ff0' };
  assert.throws(() => resolveTheme(b, table, b.directions[0].id), /The palette colour "ink" must be a hex colour such as #1F6B4F, not "#ff0"/);
  // The same colour with all six digits is measured, and fails on contrast where the background is light.
  b.directions[0].settings['/taste/colour/palette'] = { ...palette, background: '#ffffff', ink: '#ffff00' };
  assert.match(resolveTheme(b, table, b.directions[0].id).problems.join('\n'), /Contrast of ink on background is 1\.1 to 1/);
});

test('gap 3: a look setting named like a built-in of the language is an unknown value', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const b = brief();
    b.directions[0].settings['/taste/layout/hero'] = name;
    const theme = resolveTheme(b, table, b.directions[0].id);
    assert.ok(theme.problems.includes(`/taste/layout/hero has the value "${name}", which the token table does not know`), `${name}: ${theme.problems.join(' | ') || 'no problem said'}`);
  }
});

test('gap 4: a redirect cannot point at another host by starting with two slashes', async () => {
  const build = (to) => buildSite({ siteDir: copyOf(minimal, (edit) => edit('site.json', (s) => { s.redirects = [{ from: '/old/', to }]; })), outDir: tmp('x'), quiet: true });
  for (const to of ['//other.example/', '//other.example', '/', '//']) {
    if (to === '/') { await build(to); continue; } // the site's own front page stays a target
    await assert.rejects(build(to), /site\.json\/redirects\/0\/to: must match pattern/, to);
  }
  await build('/new/');
  await build('https://other.example/new/'); // another host, said in full, is the owner's plain choice
});
