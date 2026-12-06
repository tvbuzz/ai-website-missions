// The round's folder: each sample the top of the generator's own draft of the home page, running
// nothing, with the screen beside them; refused for a brief that is past the samples.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSamples, firstScreen } from '../build.js';
import { checkDefinition } from '../src/app.js';
import { sample, siteBefore, tmp } from './helpers.js';

let out, made;
before(async () => {
  out = tmp('round');
  made = await buildSamples({ siteDir: siteBefore(sample), outDir: out, quiet: true });
});
const read = (...p) => fs.readFileSync(path.join(out, ...p), 'utf8');

test('a sample for each direction as it stands, and one for each contrast that looks different', () => {
  const def = JSON.parse(read('round.json'));
  assert.deepEqual(checkDefinition(def), [], 'the store takes the definition as written');
  const own = def.samples.filter((s) => !s.contrast);
  assert.deepEqual(own.map((s) => s.direction).sort(), ['d1', 'd2', 'd3']);
  assert.deepEqual(def.samples.filter((s) => s.contrast).map((s) => s.contrast).sort(), ['colour', 'density', 'imagery', 'type']);
  assert.deepEqual(def.samples.map((s) => s.label), ['Sample A', 'Sample B', 'Sample C', 'Sample D', 'Sample E', 'Sample F', 'Sample G']);
  assert.deepEqual(def.people.map((p) => p.id), ['s1', 's2', 's3']);
  assert.deepEqual(Object.keys(def.bases), ['d1', 'd2', 'd3']);
  // The same brief gives the same letters.
  assert.deepEqual(made.definition.samples.map((s) => s.id), def.samples.map((s) => s.id));
});

test('each sample is the top of the home page: the draft strip naming the sample, the header, the first screen and one section; no script, no footer', () => {
  const def = JSON.parse(read('round.json'));
  const record = JSON.parse(read('samples.json'));
  for (const s of def.samples) {
    const html = read('public', 'samples', s.id, 'index.html');
    assert.match(html, new RegExp(`<p class="draft-strip__mark">Draft · ${s.label}</p>`));
    assert.match(html, /<header\b[^>]*class="[^"]*site-header/);
    assert.equal((html.match(/<section\b/g) || []).length, 2, `${s.label} shows the first screen and the section after it`);
    assert.match(html, /<section\b[^>]*data-section="hero"/);
    // No script that runs: the page's data for machines is a block of data.
    assert.doesNotMatch(html, /<script\b(?![^>]*type="application\/ld\+json")/);
    assert.doesNotMatch(html, /class="[^"]*site-footer/);
    assert.ok(!html.includes(`"${s.direction}"`) && !/direction/i.test(html.match(/<p class="draft-strip__mark">.*?<\/p>/)[0]), 'the strip names the sample, not the direction');
    // Every file it asks for is in the folder.
    for (const m of html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(out, 'public', m[1])), `${s.label} asks for ${m[1]}`);
    assert.deepEqual(record.samples.find((x) => x.id === s.id).sections, ['hero', record.samples.find((x) => x.id === s.id).sections[1]]);
  }
  // The contrast of pictures shows a picture where its direction shows none, or none where it shows one.
  const pic = def.samples.find((s) => s.contrast === 'imagery');
  const base = def.samples.find((s) => s.direction === pic.direction && !s.contrast);
  const count = (id) => (read('public', 'samples', id, 'index.html').match(/<main[\s\S]*<\/main>/)[0].match(/<img\b/g) || []).length;
  assert.notEqual(count(pic.id), count(base.id));
});

test('the samples run nothing and send nothing; the screen asks only its own host', () => {
  const headers = read('public', '_headers');
  const policy = (p) => new RegExp(`^${p.replace(/[.*]/g, '\\$&')}\\n(?:  .*\\n)*?  Content-Security-Policy: (.*)$`, 'm').exec(headers)?.[1];
  for (const s of JSON.parse(read('round.json')).samples) {
    const p = policy(`/samples/${s.id}/*`);
    for (const rule of ["script-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-ancestors 'self'"]) assert.ok(p.includes(rule), `${s.id}: ${rule}`);
  }
  const screen = policy('/');
  assert.match(screen, /default-src 'none'; script-src 'self'/);
  assert.match(read('public', 'index.html'), /<script src="\/_samples\/screen\.js" defer><\/script>/);
  assert.ok(fs.existsSync(path.join(out, 'public', '_samples', 'screen.css')));
  // The generator's own scripts (the form's, the consent's) are not in the folder.
  assert.ok(!fs.readdirSync(path.join(out, 'public', 'assets')).some((f) => /\.js$/.test(f)));
});

test('a brief past the samples, or holding a round already, is refused', async () => {
  // The sample site as it is: approved.
  await assert.rejects(buildSamples({ siteDir: sample, outDir: tmp('refused'), quiet: true }), /status is "approved"/);
  const done = siteBefore(sample, (b) => ({ ...b, sample_round: { opened_at: 'x' } }));
  await assert.rejects(buildSamples({ siteDir: done, outDir: tmp('refused'), quiet: true }), /already holds the outcome of its sample round|brief\.json/);
  const chosen = siteBefore(sample, (b) => ({ ...b, approval: { state: 'direction_chosen', chosen_direction: 'd1' } }));
  await assert.rejects(buildSamples({ siteDir: chosen, outDir: tmp('refused'), quiet: true }), /The first look has begun/);
});

test('a first screen is cut only from a home page whose main element is a list of marked sections', () => {
  const page = (inner) => `<html><body><p class="draft-strip__mark">Draft</p><main id="main">${inner}</main><footer class="site-footer">f</footer></body></html>`;
  const ok = firstScreen(page('<section data-section="hero">a</section><div class="quote">q</div><section data-section="offers">b</section><section data-section="faq">c</section>'), 'Sample A');
  assert.deepEqual(ok.sections, ['hero', 'offers']);
  assert.doesNotMatch(ok.html, /faq|site-footer/);
  assert.match(ok.html, /Draft · Sample A/);
  assert.throws(() => firstScreen(page('<section data-section="hero"><section data-section="x">a</section></section>'), 'A'), /holds another/);
  assert.throws(() => firstScreen(page('<p>first</p><section data-section="hero">a</section>'), 'A'), /not a list of marked sections/);
  assert.throws(() => firstScreen(page('<section>a</section>'), 'A'), /not a list of marked sections/);
});
