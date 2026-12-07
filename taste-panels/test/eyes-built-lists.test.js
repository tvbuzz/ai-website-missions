// The eyes read every way of setting out lists as the core actually draws it, on pages the core
// builds from the sample site (an invented company). What the build drew is the judge's own
// record (taste.js builtFeatures); the eyes see only the served page. Each case is one the eyes
// once misread:
//   - ruled columns on an airy page: the page has room for one column, so the blocks stand one
//     under another, each under a rule with its heading over its words; read as rows before;
//   - the first one large with two items: the large one over the other, one under another;
//     read as cards before;
//   - a centred journal: its newest articles side by side in the first screen were taken for
//     the page's lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildSite } from '../../core/build.js';
import { builtFeatures } from '../src/taste.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* told below */ }
const skip = process.env.SKIP_BROWSER_TESTS === '1' ? 'left out on purpose (SKIP_BROWSER_TESTS=1)' : false;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GRID = '/taste/layout/grid';
const HERO = '/taste/layout/hero';
const GRIDS = ['cards', 'ruled_columns', 'single_column', 'asymmetric'];

// The sample, with the first direction set to these settings; the other two kept apart from it,
// so the brief's own check that directions differ still passes.
function siteWith(work, { grid, hero = 'data_led', align = 'left', density = 'balanced', offers = 3, leaveOut = [] }) {
  const site = path.join(work, 'site');
  fs.cpSync(path.join(root, 'sites', 'sample'), site, { recursive: true });
  const brief = JSON.parse(fs.readFileSync(path.join(site, 'brief.json'), 'utf8'));
  brief.taste.density.value = density;
  const [d1, d2, d3] = brief.directions;
  d1.settings = { ...d1.settings, [GRID]: grid, [HERO]: hero, '/taste/layout/align': align };
  d1.section_order = d1.section_order.filter((p) => !leaveOut.includes(p));
  const heroes = ['data_led', 'proof_led', 'statement'].filter((h) => h !== hero);
  const grids = GRIDS.filter((g) => g !== grid);
  d2.settings = { ...d2.settings, [HERO]: heroes[0], [GRID]: grids[0] };
  d3.settings = { ...d3.settings, [HERO]: heroes[1], [GRID]: grids[1] };
  fs.writeFileSync(path.join(site, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
  const home = path.join(site, 'content', 'home.md');
  const shown = ['energy-audit', 'retrofit-plan', 'certificates'].slice(0, offers);
  const text = fs.readFileSync(home, 'utf8');
  assert.ok(text.includes('show: [energy-audit, retrofit-plan, certificates]'), 'the sample shows its three offers on the home page');
  fs.writeFileSync(home, text.replace('show: [energy-audit, retrofit-plan, certificates]', `show: [${shown.join(', ')}]`));
  return site;
}

async function seenAndBuilt(eyes, serveFolder, settings) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-panels-built-lists-'));
  try {
    const built = await buildSite({ siteDir: siteWith(work, settings), outDir: path.join(work, 'out'), direction: 'd1', draft: true, quiet: true });
    const served = await serveFolder(built.pub);
    try {
      return { seen: (await eyes.see(`${served.url}/`)).seen[GRID], built: builtFeatures(built.manifest)[GRID], offers: built.manifest.theme.structure.offers };
    } finally { await served.close(); }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

test('every way of setting out lists, as the core draws it, is read as the build drew it', { skip }, async () => {
  assert.ok(chromium, 'Playwright is not installed: set SKIP_BROWSER_TESTS=1 to leave this test out on purpose.');
  const { openEyes, serveFolder } = await import('../src/eyes.js');
  const eyes = await openEyes();
  try {
    const cases = [
      // Each way on a balanced page and on an airy one, which has room for one column.
      ...GRIDS.flatMap((grid) => ['balanced', 'airy'].map((density) => ({ grid, density }))),
      // The first one large with two items, and nothing longer on the page to read instead.
      { grid: 'asymmetric', offers: 2, leaveOut: ['insights'] },
      { grid: 'asymmetric', offers: 2, leaveOut: ['insights'], density: 'airy' },
      // A centred journal opens with its newest articles side by side; its lists follow the grid.
      ...GRIDS.map((grid) => ({ grid, hero: 'editorial_lead', align: 'centre' })),
    ];
    for (const c of cases) {
      const r = await seenAndBuilt(eyes, serveFolder, c);
      // The case is the one meant: the build set the offers out the asked way.
      assert.equal(r.built, c.grid, `${JSON.stringify(c)}: built as ${r.built} (offers ${r.offers})`);
      assert.equal(r.seen, r.built, `${JSON.stringify(c)}: the eyes saw ${r.seen}, the build drew ${r.built}`);
    }
  } finally { await eyes.close(); }
});
