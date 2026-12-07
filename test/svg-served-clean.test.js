// The build's last guard on an SVG, after a review found two ways past it: a refused element is
// refused by its own name whatever prefix or namespace it wears, also inside what is dropped;
// CSS is read the way a browser reads it, escapes and comments and all, before any address in
// it is judged; and what the build serves is the copy the check wrote, never the file as it was.
// Every name, file and address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { checkLogo, cleanSvg, cssText, svgProblem } from '../core/foundation/logo.js';
import { minimal, tmp, copyOf } from './helpers.js';

const SVG = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';
const open = `<svg xmlns="${SVG}" width="64" height="64">`;

test('a refused element is refused under any prefix or namespace, and inside an editor\'s notes', () => {
  for (const bad of [
    `<svg xmlns="${SVG}" xmlns:x="${XHTML}" width="64" height="64"><x:script>steal()</x:script></svg>`,
    `<svg xmlns="${SVG}" xmlns:svg="${SVG}" width="64" height="64"><svg:script>steal()</svg:script></svg>`,
    `<svg xmlns="${SVG}" xmlns:inkscape="${SVG}" width="64" height="64"><inkscape:script>steal()</inkscape:script></svg>`,
    `${open}<metadata><h:script xmlns:h="${XHTML}">steal()</h:script></metadata></svg>`,
    `${open}<metadata><rdf:RDF xmlns:rdf="http://rdf.example/"><h:iframe xmlns:h="${XHTML}" src="https://elsewhere.example/"/></rdf:RDF></metadata></svg>`,
    `${open}<sodipodi:namedview xmlns:sodipodi="http://sodipodi.example/"><x:foreignObject xmlns:x="${SVG}"/></sodipodi:namedview></svg>`,
    `${open}<ns1:a xmlns:ns1="${SVG}" href="https://elsewhere.example/"><rect/></ns1:a></svg>`,
    `${open}<x:SET xmlns:x="${SVG}" attributeName="href" to="javascript:steal()"/></svg>`,
  ]) assert.match(svgProblem(bad) || 'accepted', /element, which can run or fetch something/, bad);
});

test('a handler is refused under any prefix, and a drawing may not move itself out of SVG', () => {
  assert.match(svgProblem(`<svg xmlns="${SVG}" xmlns:h="${XHTML}" width="64" height="64"><rect h:onclick="steal()"/></svg>`) || 'accepted', /handler, which runs a script/);
  assert.match(svgProblem(`${open}<g xmlns="${XHTML}"><style>a{}</style></g></svg>`) || 'accepted', /moves part of itself out of SVG/);
  assert.match(svgProblem(`<svg xmlns="${XHTML}" width="64" height="64"><rect/></svg>`) || 'accepted', /moves part of itself out of SVG/);
  assert.equal(svgProblem(`${open}<g xmlns="${SVG}"><rect/></g></svg>`), null, 'SVG\'s own namespace, said again, is fine');
});

test('CSS escapes and comments are read the way a browser reads them before an address is judged', () => {
  assert.equal(cssText('u\\72l(x)'), 'url(x)');
  assert.equal(cssText('u\\000072 l(x)'), 'url(x)', 'a six-digit escape and the one space after it');
  assert.equal(cssText('\\75\\72\\6c(x)'), 'url(x)');
  assert.equal(cssText('\\u\\r\\l(x)'), 'url(x)', 'a backslash before a letter that is not hex is the letter');
  assert.equal(cssText('ur/* a */l(x)'), 'url(x)');
  assert.equal(cssText('@\\69mport'), '@import');
  // The review's three: a style element, a style attribute, and two forms a browser fetches.
  const sample = `<svg xmlns="${SVG}" viewBox="0 0 10 10"><style>rect{fill:red;background:u\\72l(/ping?x=1)} svg{background-image:u\\72l(/ping?x=2)}</style><rect width="10" height="10" style="filter:u\\72l(/ping?x=3)"/></svg>`;
  assert.match(svgProblem(sample) || 'accepted', /style sheet imports or links something/);
  for (const [bad, why] of [
    [`${open}<rect style="filter:u\\72l(/ping)"/></svg>`, /a style in it imports or links something/],
    [`${open}<rect style="filter:u\\000072 l(/ping)"/></svg>`, /a style in it imports or links something/],
    [`${open}<rect fill="u\\72l(/ping)"/></svg>`, /links to something outside itself/],
    [`${open}<rect filter="ur/**/l(https://elsewhere.example/f)"/></svg>`, /links to something outside itself/],
    [`${open}<style>@\\69mport "https://elsewhere.example/a.css";</style></svg>`, /imports or links/],
    [`${open}<style>svg{background:image-set("https://elsewhere.example/a.png" 1x)}</style></svg>`, /imports or links/],
    [`${open}<style>svg{background:-webkit-image-set("/ping" 1x)}</style></svg>`, /imports or links/],
    [`${open}<rect style="mask:image(&quot;/ping&quot;)"/></svg>`, /imports or links/],
    [`${open}<style>@font-face{font-family:a;src:local(a)}</style></svg>`, /imports or links/],
    [`${open}<style><![CDATA[svg{background:u\\72l(/ping)}]]></style></svg>`, /imports or links/],
    [`${open}<style>svg{background:url(  "https://elsewhere.example/q")}</style></svg>`, /imports or links/],
    [`${open}<rect fill="url( 'https://elsewhere.example/q')"/></svg>`, /links to something outside itself/],
  ]) assert.match(svgProblem(bad) || 'accepted', why, bad);
  // What a drawing uses stays: a gradient by its fragment, written plainly or escaped.
  for (const ok of [
    `${open}<defs><linearGradient id="g"/></defs><style>.a{fill:url(#g)} .b{fill:url( '#g' )}</style><rect class="a" fill="url(#g)"/></svg>`,
    `${open}<defs><linearGradient id="g"/></defs><rect style="fill:u\\72l(#g)"/><text font-family="'Helvetica Neue', sans-serif">Ab</text></svg>`,
  ]) assert.equal(svgProblem(ok), null, ok);
});

test('the build serves the copy the check wrote: what the reading dropped is not in the served file', async () => {
  const source = `<?xml version="1.0"?><!-- drawn by hand --><svg xmlns="${SVG}" xmlns:x="http://notes.example/" xmlns:sodipodi="http://sodipodi.example/" width="64" height="64" sodipodi:docname="icon.svg"><sodipodi:namedview/><metadata><x:note>kept nowhere</x:note></metadata><x:extra><x:b>dropped too</x:b></x:extra><rect width="64" height="64" fill="#2E6B4F"/></svg>`;
  const dir = copyOf(minimal, (edit, d) => fs.writeFileSync(path.join(d, 'assets/icon.svg'), source));
  const b = await buildSite({ siteDir: dir, outDir: tmp('svg-served'), quiet: true });
  const served = fs.readdirSync(path.join(b.pub, 'assets')).filter((f) => /^icon\.[0-9a-f]{8}\.svg$/.test(f));
  assert.equal(served.length, 1, 'the icon is served once');
  const bytes = fs.readFileSync(path.join(b.pub, 'assets', served[0]), 'utf8');
  assert.equal(bytes, cleanSvg(source), 'byte for byte the cleaned copy');
  for (const gone of ['drawn by hand', 'kept nowhere', 'dropped too', 'sodipodi', 'metadata', 'x:', '<?xml']) assert.ok(!bytes.includes(gone), `${gone} is not served`);
  assert.match(bytes, /<rect width="64" height="64" fill="#2E6B4F"\/>/);
});

test('every SVG a build serves is its source\'s cleaned copy: the fixture\'s and the sample\'s', async () => {
  for (const siteDir of [minimal, path.join(path.dirname(minimal), '..', '..', 'sites', 'sample')]) {
    const b = await buildSite({ siteDir, outDir: tmp('svg-every'), quiet: true });
    const sources = new Map();
    const walk = (d, rel = '') => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name), `${rel}${e.name}/`); else if (e.name.endsWith('.svg')) sources.set(`${rel}${e.name}`, fs.readFileSync(path.join(d, e.name), 'utf8')); } };
    walk(path.join(siteDir, 'assets'));
    const servedSvgs = [];
    const walkOut = (d, rel = '') => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walkOut(path.join(d, e.name), `${rel}${e.name}/`); else if (e.name.endsWith('.svg')) servedSvgs.push(`${rel}${e.name}`); } };
    walkOut(path.join(b.pub, 'assets'));
    assert.ok(servedSvgs.length > 0, `${siteDir} serves an SVG`);
    for (const f of servedSvgs) {
      const src = sources.get(f.replace(/\.[0-9a-f]{8}\.svg$/, '.svg'));
      assert.ok(src != null, `${f} has a source`);
      assert.equal(fs.readFileSync(path.join(b.pub, 'assets', f), 'utf8'), cleanSvg(src), f);
    }
  }
});

test('the intake keeps the same cleaned copy the build would serve', () => {
  const source = `<svg xmlns="${SVG}" xmlns:i="http://illustrator.example/" width="120" height="40"><i:pgf>notes</i:pgf><rect width="120" height="40"/></svg>`;
  assert.equal(checkLogo(Buffer.from(source)).bytes.toString('utf8'), cleanSvg(source));
  assert.equal(cleanSvg(cleanSvg(source)), cleanSvg(source), 'cleaning twice changes nothing');
});
