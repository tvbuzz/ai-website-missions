// A separate look at 960d3e3. Inside an attribute, XML turns a written line break into a space
// before the browser reads the CSS, but the SVG check reads it as a line's end. A quoted string
// with a line break in it then ends early for the check, and a "/*" after it hides an outside
// url() that the browser reads as live. The url() is written with an escape whose line break
// (\r\n) the second reading takes as one character too few, so neither reading sees it.
// Chromium, opening the served copy by itself, fetched all three addresses; with the site's
// security header it fetched none. Every address is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { svgProblem } from '../core/foundation/logo.js';
import { minimal, tmp, copyOf } from './helpers.js';

const open = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">';
const hidden = [
  `${open}<rect width="64" height="64" style="font-family:'a\n/*'; mask-image:\\75\r\nrl(https://elsewhere.example/a.png); font-family:'*/'"/></svg>`,
  `${open}<rect width="64" height="64" fill="red" style="font-family:'a\n/*'; cursor:\\75\r\nrl(https://elsewhere.example/c.png),auto; font-family:'*/'"/></svg>`,
  `${open}<rect width="64" height="64" style="x:'a\n/*';background-image:\\75\r\nrl(https://elsewhere.example/b.png);y:'*/'"/></svg>`,
];

test('the SVG check refuses an outside url() hidden behind a line break in an attribute', () => {
  for (const svg of hidden) assert.notEqual(svgProblem(svg), null, JSON.stringify(svg));
});

test('the build refuses such an SVG asset', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.writeFileSync(path.join(d, 'assets/icon.svg'), hidden[0]));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('svg-attr-newline'), quiet: true }), /can't be served/);
});

// The mend: the check reads an attribute's value as XML gives it to the browser (each typed tab or
// line break a space; a reference such as &#10; stays a line break), every line ending as LF, and
// CR LF after a hex escape as one space. What is served writes such a reference back as itself.
import { cleanSvg } from '../core/foundation/logo.js';

test('a line break given as a reference, or a lone CR, hides no outside url() either', () => {
  const ways = ['&#10;', '&#13;&#10;', '&#13;', '\r', '\t'];
  const escapes = ['\\75\r\n', '\\75&#13;&#10;', '\\75\r', '\\000075\r\n'];
  for (const b of ways) for (const e of escapes) {
    const svg = `${open}<rect width="64" height="64" style="font-family:'a${b}/*'; mask-image:${e}rl(https://elsewhere.example/a.png); font-family:'*/'"/></svg>`;
    assert.notEqual(svgProblem(svg), null, JSON.stringify(svg));
    const sheet = `${open}<style>rect{font-family:'a${b}/*';mask-image:${e}rl(https://elsewhere.example/a.png);font-family:'*/'}</style><rect width="64" height="64"/></svg>`;
    assert.notEqual(svgProblem(sheet), null, JSON.stringify(sheet));
  }
});

test('a plain drawing with line breaks typed in its attributes is kept, served as the browser reads it', () => {
  const svg = `${open}\r\n<rect width="64"\r\n height="64" style="fill:red;\r\n stroke:blue"/>\n<text x="1" font-family="A&#10;B">hi</text></svg>`;
  assert.equal(svgProblem(svg), null);
  const out = cleanSvg(svg);
  assert.ok(!out.includes('\r'), out);
  assert.match(out, /style="fill:red;  stroke:blue"/);
  assert.match(out, /font-family="A&#10;B"/);
});
