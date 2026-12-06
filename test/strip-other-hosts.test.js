// The assistant test's stripped copy and addresses on other hosts. A brief's company.profiles
// become the organisation's sameAs on every page, and an author's profiles the person's; such an
// address often carries the business's name and trade (as a company page on a professional
// network does). The stripped copy keeps the other site's host, which says what kind of link it
// is, and gives the rest a neutral path. Every name here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { stripSite, makeRewriter } from '../check/assistant/strip.js';
import { sample, tmp, copyOf } from './helpers.js';

test('an address on another host keeps its host and loses its words, the same way each time', () => {
  const rewrite = makeRewriter(new Map([['/about/', '/page-1/']]), ['larkfield.example']);
  assert.equal(rewrite('https://larkfield.example/about/'), 'https://larkfield.example/page-1/', 'the site\'s own address moves as before');
  const a = rewrite('https://profiles.example/company/larkfield-energy-audits');
  assert.equal(a, 'https://profiles.example/link-1');
  assert.equal(rewrite('https://profiles.example/company/larkfield-energy-audits'), a, 'the same address, the same neutral one');
  assert.equal(rewrite('https://register.example/larkfield?ref=energy#audits'), 'https://register.example/link-2', 'query and fragment go too');
  assert.equal(rewrite('//cdn.example/larkfield/energy.css'), '//cdn.example/link-3');
  assert.equal(rewrite('https://Profiles.example/company/larkfield-energy-audits'), 'https://Profiles.example/link-1', 'a host is the same in any case');
  for (const kept of ['https://ruthcalder.example/', 'https://analytics.example', 'https://schema.org', 'https://schema.org/InStock', 'https://jsonfeed.org/version/1.1', 'http://www.w3.org/2005/Atom', 'http://purl.org/rss/1.0/modules/content/']) assert.equal(rewrite(kept), kept, `${kept} stays`);
});

test('a profile address on another host carries none of the business\'s words into the stripped copy', async () => {
  const dir = copyOf(sample, (edit) => edit('brief.json', (b) => { b.company.profiles = ['https://profiles.example/company/larkfield-energy-audits-leeds']; }));
  const out = tmp('profile-built');
  await buildSite({ siteDir: dir, outDir: out, direction: 'd1', quiet: true });
  const to = tmp('profile-stripped');
  stripSite(out, to, { hosts: ['larkfield.example'] });
  const text = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(html|xml|json|txt)$/.test(e.name)) text.push(fs.readFileSync(p, 'utf8')); } };
  walk(path.join(to, 'public'));
  const all = text.join('\n').toLowerCase();
  for (const word of ['energy', 'audits', 'leeds', 'ruth-calder']) assert.ok(!all.includes(word), `"${word}" is still in the stripped copy`);
  assert.ok(all.includes('https://profiles.example/link-'), 'the profile keeps its host');
  for (const page of text.filter((t) => t.includes('application/ld+json'))) {
    for (const m of page.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) JSON.parse(m[1]);
  }
});
