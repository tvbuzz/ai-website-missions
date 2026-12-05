// The theme: a brief's taste turned into design tokens and template choices.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveTheme, themeCss, effectiveSettings, directionsDistinct } from '../core/index.js';
import { tokenTable } from '../core/foundation/load.js';
import { contrast, completePalette, pickOn } from '../core/theme/colour.js';
import { root, sample } from './helpers.js';

const brief = () => JSON.parse(fs.readFileSync(path.join(sample, 'brief.json'), 'utf8'));
const table = tokenTable();

test('the token table in the core is the intake\'s table: every taste setting of the brief has an entry', () => {
  const theme = resolveTheme(brief(), table);
  assert.deepEqual(theme.problems, []);
  for (const p of Object.keys(theme.settings)) assert.ok(table.settings[p], `no entry for ${p}`);
});

test('taste sets the tokens: colour, type scale, spacing and density all come from the brief', () => {
  const b = brief();
  const theme = resolveTheme(b, table, 'd1');
  const palette = b.taste.colour.palette.value;
  assert.equal(theme.vars['--color-primary'] ?? theme.vars['--primary'], palette.primary);
  assert.equal(theme.vars['--ratio'], String(b.taste.type.scale_ratio.value));
  const css = themeCss(theme);
  assert.match(css, /^:root\{/);
  assert.ok(css.includes(palette.background) && css.includes('--step-2:'));

  const airy = brief();
  airy.taste.density.value = airy.taste.density.value === 'airy' ? 'dense' : 'airy';
  for (const d of airy.directions) delete d.settings['/taste/density'];
  assert.notEqual(themeCss(resolveTheme(airy, table, 'd1')), css, 'changing density changes the tokens');
});

test('a direction changes templates and tokens, never a locked setting', () => {
  const b = brief();
  const [d1, d2, d3] = ['d1', 'd2', 'd3'].map((id) => resolveTheme(b, table, id));
  assert.equal(new Set([d1, d2, d3].map((t) => t.templates.hero)).size, 3);
  assert.equal(new Set([d1, d2, d3].map((t) => t.templates.grid)).size, 3);
  assert.equal(d3.scheme, 'dark');
  assert.deepEqual(directionsDistinct(b, table), []);

  const target = brief();
  target.taste.type.heading_class.locked = true;
  target.directions[1].settings['/taste/type/heading_class'] = 'slab';
  assert.match(effectiveSettings(target, target.directions[1]).problems.join('\n'), /overrides the locked setting \/taste\/type\/heading_class/);
});

test('directions that are one design in three colours are refused', () => {
  const b = brief();
  b.directions[1].settings = { ...b.directions[0].settings };
  assert.match(directionsDistinct(b, table).join('\n'), /too alike/);
});

test('text that cannot be read is a build problem, not a surprise', () => {
  const b = brief();
  b.taste.colour.palette.value.muted = '#E5E2D8';
  for (const d of b.directions) delete d.settings['/taste/colour/palette'];
  assert.match(resolveTheme(b, table, 'd1').problems.join('\n'), /Contrast of muted on background is [\d.]+ to 1; it must reach 4\.5/);
  const good = resolveTheme(brief(), table, 'd1');
  for (const c of good.contrasts) assert.ok(c.ratio >= c.needs, `${c.label}: ${c.ratio}`);
});

test('a value the table does not know is named', () => {
  const b = brief();
  b.directions[0].settings['/taste/layout/hero'] = 'hologram';
  assert.match(resolveTheme(b, table, 'd1').problems.join('\n'), /\/taste\/layout\/hero has the value "hologram"/);
});

test('colour helpers: a palette is completed without changing what was given', () => {
  const p = completePalette({ background: '#ffffff', ink: '#111111', primary: '#0a5f4a' }, 'light');
  assert.equal(p.primary, '#0a5f4a');
  assert.ok(contrast(p.muted, p.background) >= 4.5);
  assert.ok(contrast(p.on_primary, p.primary) >= 4.5);
  assert.equal(pickOn('#000000'), '#ffffff');
  assert.equal(pickOn('#ffffff'), '#111111');
  assert.equal(Number(contrast('#000000', '#ffffff').toFixed(0)), 21);
});

test('every hero and grid template the table can name exists in the building blocks', () => {
  const blocks = fs.readFileSync(path.join(root, 'core', 'blocks', 'hero.js'), 'utf8') + fs.readFileSync(path.join(root, 'core', 'blocks', 'styles', 'blocks.css'), 'utf8') + fs.readFileSync(path.join(root, 'core', 'blocks', 'parts.js'), 'utf8');
  for (const p of ['/taste/layout/hero', '/taste/layout/grid']) {
    for (const [value, hit] of Object.entries(table.settings[p].values)) {
      assert.ok(hit.template, `${p}=${value} names no template`);
      assert.ok(blocks.includes(hit.template), `${p}=${value} wants the template "${hit.template}", which the blocks do not have`);
    }
  }
});

test('every home section the brief format can name has a building block', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'core', 'schema', 'brief.schema.json'), 'utf8'));
  const find = (o) => { if (o && typeof o === 'object') { if (o.properties?.home_sections) return o.properties.home_sections; for (const v of Object.values(o)) { const r = find(v); if (r) return r; } } return null; };
  const types = find(schema).items.properties.type.enum;
  const source = fs.readFileSync(path.join(root, 'core', 'blocks', 'sections.js'), 'utf8');
  for (const t of types) assert.match(source, new RegExp(`\\n  ${t}[(:]`), `no building block for the section "${t}"`);
  const recipes = table.recipes?.list || [];
  for (const r of recipes) for (const t of r.section_order) assert.ok(types.includes(t), `recipe ${r.id} orders an unknown section "${t}"`);
});

test('nothing a brief holds can leave the stylesheet: bad weights, colours and ratios stop the build', () => {
  const attack = '600}</style><script defer src="https://evil.example/x.js"></script><style>:root{--x:0';
  const weight = brief();
  weight.directions[0].settings['/taste/type/heading_weight'] = attack;
  assert.throws(() => resolveTheme(weight, table, 'd1'), /heading_weight must be a whole number/);

  const colour = brief();
  colour.taste.colour.palette.value.accent = 'red;}</style><svg onload=alert(1)>';
  assert.throws(() => resolveTheme(colour, table, 'd1'), /palette colour "accent" must be a hex colour/);

  const ratio = brief();
  ratio.taste.type.scale_ratio.value = '1.2;--x:url(https://evil.example)';
  for (const d of ratio.directions) delete d.settings['/taste/type/scale_ratio'];
  assert.throws(() => resolveTheme(ratio, table, 'd1'), /scale_ratio must be a number/);

  // Whatever else gets into the tokens, the stylesheet writer refuses what could end a rule or the block.
  const theme = resolveTheme(brief(), table, 'd1');
  for (const bad of ['0}body{display:none', 'x</style>', 'url(javascript:1);', '1<2']) {
    assert.throws(() => themeCss({ ...theme, vars: { ...theme.vars, '--gap': bad } }), /must not hold/, bad);
  }
  assert.throws(() => themeCss({ ...theme, vars: { ...theme.vars, '--x}body{': '1' } }), /must not hold/);
});
