// A first screen that leads with proof, as the build draws it, as the build records it, and as a
// person's eyes see it: the three agree. Proof is a case's own results under its name, a
// customer's words, or the names behind the company. A direction that asked for proof on a site
// with none to show gets the copy's own figures, drawn, recorded and seen as figures. Each site is
// the repository's invented sample, built here; nothing in it is a customer's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../../core/index.js';
import { sample, copyOf, tmp, browserTests } from '../../test/helpers.js';
import { builtFeatures } from '../src/taste.js';
import { serveFolder, openEyes } from '../src/eyes.js';

const { skip, need } = browserTests();
const HERO = '/taste/layout/hero';
const PROOF = ['testimonial', 'client_name', 'certification', 'award'];

// The sample with one direction set to lead with proof, and with less of the proof to show.
const variant = ({ align = 'left', cases = true, quotes = true, names = true, hero = 'proof_led' }) => copyOf(sample, (edit, dir) => {
  edit('brief.json', (b) => {
    Object.assign(b.directions.find((d) => d.id === 'd1').settings, { [HERO]: hero, '/taste/layout/align': align });
    for (const p of b.proof) {
      if (!quotes && p.type === 'testimonial') p.may_show = 'no';
      if (!names && PROOF.slice(1).includes(p.type)) p.may_show = 'no';
    }
  });
  if (!cases) {
    fs.rmSync(path.join(dir, 'content/pages/case-studies'), { recursive: true });
    fs.rmSync(path.join(dir, 'content/pages/case-studies.md'));
    edit('site.json', (s) => { s.navigation = s.navigation.filter((n) => n.href !== '/case-studies/'); });
  }
});

const CASES = [
  // [what, the site, the first screen drawn, the look it is]
  ['a case\'s results under its name', {}, 'result', 'proof_led'],
  ['a customer\'s words', { cases: false }, 'quote', 'proof_led'],
  ['the names behind the company', { cases: false, quotes: false }, 'names', 'proof_led'],
  ['no proof: the copy\'s figures', { cases: false, quotes: false, names: false }, 'panel', 'data_led'],
  ['centred, the names in a row', { align: 'centre', quotes: false }, 'names-wide', 'proof_led'],
  ['centred, no proof: the figures in a band', { align: 'centre', cases: false, quotes: false, names: false }, 'band', 'data_led'],
  ['a figures direction: figures with their sources are no proof', { hero: 'data_led' }, 'panel', 'data_led'],
];

test('a proof-led first screen is drawn, recorded and seen as the same thing', { skip }, async () => {
  need();
  const eyes = await openEyes();
  try {
    for (const [what, site, drawn, look] of CASES) {
      const b = await buildSite({ siteDir: variant(site), outDir: tmp('proof-screen'), quiet: true, direction: 'd1' });
      const record = JSON.parse(fs.readFileSync(path.join(b.out, 'build.json'), 'utf8'));
      assert.equal(record.theme.structure.first_screen, drawn, `${what}: drawn`);
      assert.equal(builtFeatures(record)[HERO], look, `${what}: the judge's reading`);
      const served = await serveFolder(b.pub);
      try {
        const { seen } = await eyes.see(`${served.url}/`);
        assert.equal(seen[HERO], look, `${what}: the eyes' reading`);
      } finally { await served.close(); }
    }
  } finally { await eyes.close(); }
});
