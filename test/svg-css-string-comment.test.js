// A review's test against d4f9541. The SVG check reads CSS "the way a browser reads it", but it
// removes /* ... */ even where the "/*" sits inside a quoted string, where a browser sees no
// comment. Whatever stands between such a string and a later "*/" is hidden from the check: here
// an outside url(), which the build then serves and Chromium fetches when the picture is opened
// by itself. It runs no script; the security header every built site sends stops the fetch on
// the live host. Every name and address is invented.
// The tenth join mends it (core/foundation/logo.js, cssText): a comment starts only where a
// browser starts one, never inside a quoted string or an unquoted url(...). The last two tests
// are the join's: the same trick through an unquoted url(), and comments that must still go.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { cssText, svgProblem } from '../core/foundation/logo.js';
import { minimal, tmp, copyOf } from './helpers.js';

const open = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">';
const hidden = [
  `${open}<style>svg{font-family:"/*"} svg{cursor:url(https://elsewhere.example/c.png),auto} svg{font-family:"*/"}</style><rect width="64" height="64"/></svg>`,
  `${open}<rect width="64" height="64" style="font-family:'/*'; mask-image:url(https://elsewhere.example/a.png); font-family:'*/'"/></svg>`,
  `${open}<style>svg{fill:url(#a/*)} svg{cursor:url(https://elsewhere.example/c.png),auto} svg{fill:url(#b*/)}</style><rect width="64" height="64"/></svg>`,
  `${open}<style>svg{font-family:"x\\"/*"} svg{background:url(https://elsewhere.example/b.png)} svg{font-family:"*/"}</style><rect width="64" height="64"/></svg>`,
  // A separate read of the mend: "#url(" is one name to a browser, not a url(, and a backslash
  // before a line's end ends a name; either way the check's reading must not hide what follows.
  `${open}<style>svg{fill:#url(#")/*");background-image:url(https://elsewhere.example/p.png)}/**/</style><rect width="64" height="64"/></svg>`,
  `${open}<style>svg{fill:x\\\nurl(#a/*);background-image:url(https://elsewhere.example/p.png)}/**/</style><rect width="64" height="64"/></svg>`,
  `${open}<style>svg{fill:@url(#")/*");cursor:url(https://elsewhere.example/c.png),auto}/**/</style><rect width="64" height="64"/></svg>`,
];

test('a "/*" inside a CSS string is not a comment', () => {
  assert.match(cssText('a{x:"/*"} b{y:url(https://elsewhere.example/)} c{x:"*/"}'), /url\(https/);
});

test('the SVG check refuses an outside url() that a quoted "/*" hides', () => {
  for (const svg of hidden) assert.notEqual(svgProblem(svg), null, svg);
});

test('the build refuses an SVG asset whose outside url() a quoted "/*" hides', async () => {
  const dir = copyOf(minimal, (edit, d) => fs.writeFileSync(path.join(d, 'assets/icon.svg'), hidden[0]));
  await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('svg-css-string'), quiet: true }), /can't be served/);
});

test('a "/*" inside an unquoted url() is part of the address, not a comment', () => {
  assert.match(cssText('a{fill:url(#a/*)} b{cursor:url(https://elsewhere.example/)} c{fill:url(#b*/)}'), /url\(https/);
});

test('comments outside strings still read as nothing, escapes still decode, and a plain drawing still passes', () => {
  assert.equal(cssText('a{fill:/* a note */#123}'), 'a{fill:#123}');
  assert.equal(cssText('a{b:u\\72l(x)}'), 'a{b:url(x)}');
  assert.match(cssText('a{b:ur/**/l(https://elsewhere.example/)}'), /url\(https/);
  assert.equal(cssText('a{b:"\\2f*"}'), 'a{b:"/*"}');
  const plain = `${open}<style>/* made by hand */ .a{fill:url(#g)} .b{font-family:"Inter, /* not a comment */ sans-serif"}</style><linearGradient id="g"/><rect class="a" width="64" height="64"/></svg>`;
  assert.equal(svgProblem(plain), null);
});
