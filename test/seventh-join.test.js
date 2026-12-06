// Where the seventh join settled a conflict by hand, outside a part's own tests.
//
// The buying line numbered its core work 0.12.0, which the sixth join had taken, and the
// schema-points line numbered its own 0.13.0; the business line and the next steps rode on
// 0.12.0 with no number. The join made one 0.13.0 with each line's entry under its own heading,
// and left 0.12.0 as the sixth join wrote it. In the footer, the buying line's guarded mail link
// and the business line's opening hours met on one line. Every company here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { minimal, tmp, copyOf, read, root } from './helpers.js';

const text = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('0.13.0 holds the four lines of the seventh round, and 0.12.0 stays as the sixth join wrote it', () => {
  const log = text('core', 'CHANGELOG.md');
  // A later line may number the core past it (the logo line's 0.14.0); 0.13.0 stays as joined.
  assert.ok(Number(JSON.parse(text('core', 'package.json')).version.split('.')[1]) >= 13);
  const entry = (v) => log.split(/^## /m).find((s) => s.startsWith(`${v}\n`));
  const linesOf = (v) => [...entry(v).matchAll(/^### .*\(the (.+) line(?:, continued)?\)$/gm)].map((m) => m[1]);
  assert.deepEqual(linesOf('0.13.0'), ['buying', 'schema-points', 'business', 'funnel']);
  assert.deepEqual(linesOf('0.12.0'), ['taste', 'funnel']);
  assert.match(entry('0.13.0'), /^### A next step that fits each page \(the funnel line, continued\)$/m);
  // No line still says that it waits for a number.
  assert.doesNotMatch(log, /a join gives it one|a join that takes both renumbers one/);
});

test('a local business\'s footer keeps its address from Cloudflare\'s rewrite and still says when it is open', async () => {
  const hours = [{ label: 'Counter', days: ['Monday', 'Tuesday', 'Wednesday'], opens: '09:00', closes: '15:00' }];
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => {
    s.organization = { ...s.organization, type: 'Bakery', email: 'counter@quayloaf.example', telephone: '01632 960 771', address: { street: '3 Mill Lane', locality: 'Harrowmere', country: 'GB' }, opening_hours: hours };
  }));
  const b = await buildSite({ siteDir: dir, outDir: tmp('seventh'), quiet: true });
  for (const p of b.manifest.pages) {
    const page = read(b, p.file);
    const footer = page.slice(page.indexOf('<footer'));
    assert.match(footer, /<address><!--email_off--><a href="mailto:counter@quayloaf\.example">counter@quayloaf\.example<\/a><!--\/email_off--><br>/, `${p.path}: the mail link is guarded`);
    assert.match(footer, /<p class="site-footer__hours"><strong>Opening hours<\/strong><br>Counter: Monday to Wednesday, 09:00 to 15:00<\/p>/, `${p.path}: the hours follow`);
  }
});
