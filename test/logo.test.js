// The logo, in the core: the check a client's file must pass (its type by its first bytes, its
// size, and an SVG read element by element), the build's refusal of an unsafe SVG under any
// name, the header with a logo and without one, the schema data's logo either way, and the
// mark drawn from a company's name when there is no logo. Every company and logo here is
// invented, and every picture is drawn by the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from 'image-size';
import { buildSite } from '../core/index.js';
import { checkLogo, cleanSvg, svgProblem, LogoError, LOGO_LIMITS } from '../core/foundation/logo.js';
import { markSvg, markPng, socialCardPng, initials, drawable } from '../core/foundation/mark.js';
import { minimal, tmp, copyOf, read } from './helpers.js';

const C = { tile: '#2E6B4F', ink: '#FFFFFF' };
const graphOf = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])['@graph']);
const orgOf = (html) => graphOf(html).find((n) => String(n['@id']).endsWith('/#org'));

test('a PNG, JPEG or WebP is known by its first bytes, and held to the size limits', () => {
  const png = markPng('Harrow Quay', C, 160);
  assert.deepEqual(({ ...checkLogo(png), bytes: undefined }), { ext: 'png', media: 'image/png', width: 160, height: 160, bytes: undefined });
  assert.throws(() => checkLogo(markPng('Harrow Quay', C, 48)), /48 by 48 pixels; its shorter side should be at least 64/);
  assert.throws(() => checkLogo(png, { declared: 'image/webp' }), /sent as image\/webp, but it is a PNG/);
  assert.throws(() => checkLogo(Buffer.concat([png, Buffer.alloc(LOGO_LIMITS.rasterBytes)])), /at most 200 KB/);
  assert.throws(() => checkLogo(Buffer.from('GIF89a......')), /not a PNG, JPEG, WebP or SVG/);
  assert.throws(() => checkLogo(Buffer.alloc(0)), /empty/);
  // A JPEG's size is in its frame header; this one is 320 by 96, and the rest is left out.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x60, 0x01, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
  assert.deepEqual([checkLogo(jpeg).ext, checkLogo(jpeg).width, checkLogo(jpeg).height], ['jpg', 320, 96]);
});

test('an SVG is a drawing and nothing more: what runs or reaches out is refused, what an editor leaves is dropped', () => {
  const ok = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><defs><linearGradient id="g"><stop offset="0" stop-color="#123456"/></linearGradient><style>.a{fill:url(#g)}</style></defs><path class="a" d="M0 0h40v40z"/><text x="48" y="28">Harrow &amp; Quay</text></svg>';
  assert.equal(svgProblem(ok), null);
  for (const [bad, why] of [
    ['<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>', /<script> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><SCRIPT>x()</SCRIPT></svg>', /<SCRIPT> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>', /onload handler/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>', /<foreignObject> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:x()"><rect/></a></svg>', /<a> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="x"/></svg>', /<set> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><image href="https://elsewhere.example/p.png"/></svg>', /links to something outside itself/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><use href="https://elsewhere.example/s.svg#a"/></svg>', /links to something outside itself/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://elsewhere.example/f)"/></svg>', /links to something outside itself/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://elsewhere.example/a.css);</style></svg>', /imports or links/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(https://elsewhere.example/b)"/></svg>', /imports or links/],
    ['<!DOCTYPE svg [<!ENTITY b "boom">]><svg xmlns="http://www.w3.org/2000/svg">&b;</svg>', /document type or entities/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><metadata><script>x()</script></metadata></svg>', /<script> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg><script>x()</script>', /<script> element/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><blink/></svg>', /<blink> element, which is not part of a drawing/],
    ['<?php echo 1 ?><svg xmlns="http://www.w3.org/2000/svg"></svg>', /instruction to a program/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><g></svg>', /not closed in order/],
  ]) assert.match(svgProblem(bad) || 'accepted', why, bad);
  // Written out again from what was read: a CDATA section can't smuggle a tag, and an editor's notes go.
  const cleaned = cleanSvg('<?xml version="1.0"?><!-- made --><svg xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.example" viewBox="0 0 10 10" sodipodi:docname="x.svg"><sodipodi:namedview/><metadata>notes</metadata><text><![CDATA[<b>a</b>]]></text></svg>');
  assert.equal(cleaned, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>&lt;b&gt;a&lt;/b&gt;</text></svg>\n');
  const kept = checkLogo(Buffer.from(ok));
  assert.deepEqual([kept.ext, kept.width, kept.height], ['svg', 120, 40]);
  assert.throws(() => checkLogo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')), /states no size/);
  assert.throws(() => checkLogo(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${' '.repeat(LOGO_LIMITS.svgBytes)}</svg>`)), /at most 100 KB/);
  assert.ok(new LogoError('x') instanceof Error);
});

test('the build refuses an SVG in a site\'s assets that is not a plain drawing, under any name', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.writeFileSync(path.join(d, 'assets/icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>steal()</script></svg>'));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('svg-refused'), quiet: true }), /The image "icon\.svg" can't be served: it holds a <script> element/);
});

test('with a logo: the header shows it, and the schema data names it', async () => {
  const b = await buildSite({ siteDir: minimal, outDir: tmp('with-logo'), quiet: true });
  const home = read(b, 'index.html');
  assert.match(home, /<a class="brand" href="\/"[^>]*><img src="\/assets\/logo\.[0-9a-f]{8}\.svg" width="232" height="48" alt="Tidewater Bookkeeping"/);
  assert.match(orgOf(home).logo.url, /\/assets\/logo\.[0-9a-f]{8}\.svg$/);
});

test('without a logo: the name is the wordmark, with the site\'s icon before it, and the schema data names the icon', async () => {
  const dir = copyOf(minimal, (edit) => edit('site.json', (s) => { delete s.organization.logo; }));
  const b = await buildSite({ siteDir: dir, outDir: tmp('no-logo'), quiet: true });
  for (const p of b.manifest.pages) {
    const page = read(b, p.file);
    assert.match(page, /<a class="brand brand--wordmark" href="\/"[^>]*><img class="brand__mark" src="\/assets\/icon\.[0-9a-f]{8}\.svg" width="64" height="64" alt="" decoding="async"><span class="brand__name">Tidewater Bookkeeping<\/span><\/a>/, p.path);
    const org = orgOf(page);
    assert.ok(org, `${p.path} names the business`);
    assert.deepEqual({ ...org.logo, url: org.logo.url.replace(/\.[0-9a-f]{8}\./, '.') }, { '@type': 'ImageObject', url: 'https://tidewater.example/assets/icons/icon-192.png', width: 192, height: 192 }, p.path);
  }
});

test('the mark: initials from the name, drawn the same as an SVG and as PNGs, with no font and no browser', () => {
  assert.equal(initials('Harrow Quay Joinery'), 'HQ');
  assert.equal(initials('The Fennick & Wrenfield Partnership'), 'FW');
  assert.equal(initials('Rotaquill Ltd'), 'R');
  assert.equal(initials('9 Elms Dental'), '9E');
  assert.equal(initials('Ölund Bakery'), '', 'a letter the alphabet does not draw is never drawn as another');
  assert.equal(initials('株式会社'), '');
  const svg = markSvg('Harrow Quay', C);
  assert.equal(svgProblem(svg), null, 'the mark passes the core\'s own SVG check');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="Harrow Quay"><rect width="64" height="64" rx="15" fill="#2E6B4F"\/><path d="M[^"]+" fill="none" stroke="#FFFFFF"/);
  assert.match(markSvg('株式会社', C), /<circle cx="32" cy="32" r="12"/, 'no letter to draw: a ring');
  assert.throws(() => markSvg('X', { tile: 'green', ink: '#fff' }), /two colours/);
  for (const size of [48, 180, 192]) assert.deepEqual(imageSize(markPng('Harrow Quay', C, size)), { height: size, width: size, type: 'png' });
  const card = socialCardPng('Harrow Quay Joinery', { background: '#16181D', ink: '#F2F3F5', tile: C.tile, tileInk: C.ink, bar: C.tile });
  assert.deepEqual(imageSize(card), { height: 630, width: 1200, type: 'png' });
  assert.ok(card.length < 60 * 1024, 'a flat card stays small');
  assert.equal(drawable('Harrow Quay Joinery'), true);
  assert.equal(drawable('Fennick & Wrenfield'), false, 'an ampersand is not drawn half: the card shows the mark alone');
});
