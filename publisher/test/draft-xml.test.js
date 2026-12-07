// Files a browser reads by other rules than HTML's, and the draft strip in them.
//
// The publisher reads each file by the rules of the content type it is served
// with: HTML for a page, XML for a drawing, a feed or any other XML type. A
// _headers file that could change those types is refused. Each case below
// names what Chromium 158 builds from it, served with the type the test names;
// that was tried, one by one, before the test was written. Every name and text
// here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setUp, SAMPLE_SITE } from './helpers.js';
import { DraftRefused, readBuild, buildDigest, planPublish } from '../src/index.js';
import { carriesDraftStrip, headersUnread, readingOf, readXmlFile } from '../src/draft.js';
import { contentTypeOf } from '../src/mime.js';

const ESC = '\x1b';
const latin1 = (text) => Buffer.from(text, 'latin1');
const utf16le = (text, mark = true) => Buffer.concat([Buffer.from(mark ? [0xff, 0xfe] : []), Buffer.from(text, 'utf16le')]);
const utf16be = (text) => {
  const bytes = Buffer.from(text, 'utf16le').swap16();
  return Buffer.concat([Buffer.from([0xfe, 0xff]), bytes]);
};

test('a file is read by the rules of the type it is served with', () => {
  for (const [type, reading] of [
    ['text/html', 'html'],
    ['text/html; charset=utf-8', 'html'],
    ['application/xhtml+xml', 'xml'],
    ['image/svg+xml', 'xml'],
    ['application/xml', 'xml'],
    ['text/xml', 'xml'],
    ['application/rss+xml', 'xml'],
    ['application/atom+xml', 'xml'],
    ['text/xsl', 'xml'],
    ['IMAGE/SVG+XML; charset=utf-8', 'xml'],
    ['image/png', null],
    ['text/plain', null],
    ['application/json', null],
    ['application/octet-stream', null],
    ['', null],
  ]) {
    assert.equal(readingOf(type), reading, type);
  }
  // The types the upload gives, by name. A name that mime.js does not know is
  // sent as application/octet-stream, which a browser saves and does not show:
  // in Chromium 158 a page with the strip, served so, starts a download.
  assert.equal(readingOf(contentTypeOf('/a/logo.svg')), 'xml');
  assert.equal(readingOf(contentTypeOf('/feed.xml')), 'xml');
  assert.equal(readingOf(contentTypeOf('/feed.rss')), 'xml');
  assert.equal(readingOf(contentTypeOf('/index.html')), 'html');
  assert.equal(contentTypeOf('/page.xhtml'), 'application/octet-stream');
  assert.equal(contentTypeOf('/page.xht'), 'application/octet-stream');
  assert.equal(readingOf(contentTypeOf('/page.xhtml')), null);
});

// [what, bytes, what the reading answers]. "strip": Chromium 158 builds an
// element with data-draft, and the reading finds it. "why": Chromium 158 (or
// another browser, where said) can build one that no tag of the file writes,
// and the reading says it cannot vouch for the file. "none": Chromium 158
// builds none, and the reading finds none and has nothing to say.
const XML = [
  // The two of the earlier trial: an XHTML page served as XML.
  ['an XHTML page with the strip inside <style>', '<html xmlns="http://www.w3.org/1999/xhtml"><head><style><aside data-draft="1"/></style></head><body>x</body></html>', 'strip'],
  ['an XHTML page whose doctype declares the strip as an entity', '<!DOCTYPE html [<!ENTITY s "<aside data-draft=\'1\'>x</aside>">]><html xmlns="http://www.w3.org/1999/xhtml"><body>&s;</body></html>', 'why'],
  ['a drawing whose root carries it', '<svg xmlns="http://www.w3.org/2000/svg" data-draft="1"><rect width="9" height="9"/></svg>', 'strip'],
  ['a drawing with the strip in a foreignObject', '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="99" height="99"><div xmlns="http://www.w3.org/1999/xhtml" data-draft="1">x</div></foreignObject></svg>', 'strip'],
  ['plain XML with no namespace', '<r><a data-draft="1"/></r>', 'strip'],
  ['the name in capitals', '<r><a DATA-DRAFT="1"/></r>', 'strip'],
  ['the name with a namespace prefix', '<r xmlns:d="urn:x"><a d:data-draft="1"/></r>', 'strip'],
  ['an attribute value that holds ">" before it', '<r t=">"><a data-draft="1"/></r>', 'strip'],
  ['the strip, then a fault', '<r><a data-draft="1"/> & </r>', 'strip'],
  ['an entity that spells the strip with character references', '<!DOCTYPE r [<!ENTITY s "&#60;a data-draft=\'1\'/>">]><r>&s;</r>', 'why'],
  ['the same with a hexadecimal reference', '<!DOCTYPE r [<!ENTITY s "&#x3c;a data-draft=\'1\'/>">]><r>&s;</r>', 'why'],
  ['an attribute that the doctype gives by default', '<!DOCTYPE r [<!ATTLIST a data-draft CDATA "1">]><r><a/></r>', 'why'],
  // Chromium 158 builds nothing of the next three; they can declare either of the two above.
  ['a parameter entity', '<!DOCTYPE r [<!ENTITY % p "<!ENTITY s \'&#60;a data-draft=&#34;1&#34;/>\'>"> %p;]><r>&s;</r>', 'why'],
  ['an entity read from another file', '<!DOCTYPE r [<!ENTITY s SYSTEM "/e.xml">]><r>&s;</r>', 'why'],
  ['an XSLT style sheet (Chromium 158 no longer runs one; other browsers do)', '<?xml-stylesheet type="text/xsl" href="/t.xsl"?><r/>', 'why'],
  ['the strip inside CDATA', '<r><![CDATA[<a data-draft="1"/>]]></r>', 'none'],
  ['the strip inside a processing instruction', '<r><?x <a data-draft="1"/> ?></r>', 'none'],
  ['the strip inside a comment', '<r><!-- <a data-draft="1"/> --></r>', 'none'],
  ['a CSS style sheet, which the reading does not tell from an XSLT one', '<?xml-stylesheet type="text/css" href="/s.css"?><r/>', 'why'],
  ['an XSLT style sheet behind a second type in capitals', '<?xml-stylesheet TYPE="text/css" type="text/xsl" href="/t.xml"?><r/>', 'why'],
  ['an XSLT style sheet in the doctype', '<!DOCTYPE r [<?xml-stylesheet type="text/xsl" href="/t.xml"?>]><r/>', 'why'],
  ['a drawing program\'s entities of plain text, and an outside DTD', '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY ns_svg "http://www.w3.org/2000/svg"> <!ENTITY st "fill:#000;"> <!-- made up -->]><svg xmlns="&ns_svg;" style="&st;"><rect/></svg>', 'none'],
  ['an entity whose text spells "<" twice escaped', '<!DOCTYPE r [<!ENTITY s "&#38;#60;a data-draft=\'1\'/>">]><r>&s;</r>', 'none'],
  ['data-draft as text and in a value', '<r title="data-draft"><a>data-draft</a></r>', 'none'],
  // Encodings a browser takes from the bytes or the XML declaration.
  ['UTF-16 with no mark, "<?xml", two characters that spell "<!--", then the strip', utf16le('<?xml version="1.0"?><r>ℼⴭ<a data-draft="1"/></r>', false), 'strip'],
  ['UTF-16 with its mark', utf16le('<r><a data-draft="1"/></r>'), 'strip'],
  ['big-endian UTF-16 with its mark, two characters that spell "<!--"', utf16be('<r>㰡ⴭ<a data-draft="1"/></r>'), 'strip'],
  ['a declaration of UTF-16 over one-byte text', '<?xml version="1.0" encoding="UTF-16"?><r><a data-draft="1"/></r>', 'strip'],
  ['ISO-2022-JP, two characters whose bytes spell "<!--", then the strip', latin1(`<?xml version="1.0" encoding="ISO-2022-JP"?><r>${ESC}$B<!--${ESC}(B<a data-draft="1"/></r>`), 'strip'],
];

test('a file read as XML: the strip where a browser builds it, a reason where it could, and nothing where it builds none', () => {
  for (const [what, bytes, expected] of XML) {
    const read = readXmlFile(typeof bytes === 'string' ? Buffer.from(bytes) : bytes);
    const answer = read.strip ? 'strip' : read.why ? 'why' : 'none';
    assert.equal(answer, expected, `${what}: ${JSON.stringify(read)}`);
  }
});

test('the reasons are said in words', () => {
  assert.match(readXmlFile(Buffer.from('<!DOCTYPE r [<!ATTLIST a data-draft CDATA "1">]><r><a/></r>')).why, /gives elements attributes in its doctype/);
  assert.match(readXmlFile(Buffer.from('<!DOCTYPE r [<!ENTITY s "&#60;b/>">]><r>&s;</r>')).why, /declares an entity whose text holds markup/);
  assert.match(readXmlFile(Buffer.from('<!DOCTYPE r [<!FOO>]><r/>')).why, /has a doctype the check cannot read/);
});

test('a page read as HTML: one in ISO-2022-JP is read as the browser decodes it', () => {
  // A page that names ISO-2022-JP in a <meta charset>, served as text/html
  // with no charset: Chromium 158 builds the strip, since the four bytes that
  // spell "<!--" are two characters of text. Served with a UTF-8 charset it
  // builds none; the reading counts the strip either way.
  assert.equal(carriesDraftStrip(latin1(`<meta charset="iso-2022-jp">${ESC}$B<!--${ESC}(B<aside data-draft>x</aside>`)), true);
  // A strip whose bytes are characters of ISO-2022-JP: Chromium 158 builds
  // none, and the reading as it stands still sees one. The careful side.
  assert.equal(carriesDraftStrip(latin1(`<meta charset="iso-2022-jp">${ESC}$B<aside data-draft>${ESC}(B`)), true);
});

test('a reading of XML that never ends a comment, a value or a doctype stops, in time that grows with the file', () => {
  const timed = (what, read) => {
    const started = process.hrtime.bigint();
    read();
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    assert.ok(seconds < 2, `${what} took ${seconds} seconds`);
  };
  for (const shape of ['<!--', '<a b="', '<!DOCTYPE r [<!ENTITY s "', '<!DOCTYPE r [<!ENTITY s "%a', '<?x', '<![CDATA[', '<!DOCTYPE r [', '<a ', '</', '<!', "<?xml-stylesheet type='", '<?xml-stylesheet type="a', '&#60;']) {
    timed(`${JSON.stringify(shape)} repeated`, () => readXmlFile(Buffer.from(shape.repeat(200_000))));
  }
  timed('a _headers line of blanks', () => headersUnread(`/*\n${' '.repeat(2_000_000)}x`));
  timed('a _headers line of one long name', () => headersUnread(`/*\n  ${'a'.repeat(2_000_000)} b`));
});

test('a _headers file is refused where it could change how a browser reads a file', () => {
  const refused = (text) => headersUnread(text);
  // Let through: no such header, and types no browser shows as a page of elements.
  assert.deepEqual(refused('/*\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-store\n'), []);
  assert.deepEqual(refused('/data/*\n  Content-Type: application/json\n/notes.txt\n  Content-Type: text/plain; charset=utf-16\n/a.png\n  content-type: image/png\n'), []);
  assert.deepEqual(refused('# Content-Type: text/html\n/*\n  X-Note: Content-Type: text/html\n'), []);
  // Refused, each named with its line.
  for (const [text, words] of [
    ['/*\n  Content-Type: application/xhtml+xml\n', /^sets the Content-Type "application\/xhtml\+xml" \(line 2\)/],
    ['/feed.xml\n  Content-Type: text/html\n', /^sets the Content-Type "text\/html" \(line 2\)/],
    ['/*\n  Content-Type: text/html; charset=utf-16le\n', /^sets the Content-Type "text\/html; charset=utf-16le"/],
    ['/a.png\n  Content-Type: image/svg+xml\n', /^sets the Content-Type "image\/svg\+xml"/],
    ['/*\n  Content-Type: multipart/x-mixed-replace; boundary=x\n', /^sets the Content-Type "multipart/],
    ['/*\n  Content-Type:\n', /^sets the Content-Type ""/],
    ['/*\n  ! Content-Type\n', /^takes the Content-Type header away from the files it names \(line 2\)/],
    ['/*\n  Content-Encoding: gzip\n', /^sets the Content-Encoding header \(line 2\)/],
    ['/*\r\n\tTRANSFER-ENCODING: chunked\r\n', /^sets the TRANSFER-ENCODING header \(line 2\)/],
    ['\uFEFFContent-Type: text/html\n', /^sets the Content-Type "text\/html" \(line 1\)/],
    ['/*\n\u00a0 Content-Type: text/html\n', /^sets the Content-Type "text\/html" \(line 2\)/],
    ['/*\n\f\vContent-Type : text/html\n', /^sets the Content-Type "text\/html" \(line 2\)/],
    ['/*\n  Content-Type: text/html\u2028\n', /^sets the Content-Type "text\/html" \(line 2\)/],
    ['/*\n  !\u000bContent-Type\n', /^takes the Content-Type header away/],
    ['/*\n  Content-Type: image/svg+xml-compressed\n', /^sets the Content-Type "image\/svg\+xml-compressed"/],
  ]) {
    const found = refused(text);
    assert.equal(found.length, 1, text);
    assert.match(found[0], words);
  }
});

// A build as the generator lays it out, around the publisher's sample site:
// <name>/build.json and <name>/public/.
async function finalBuild(work, name, changes = {}) {
  const pub = join(work, name, 'public');
  await cp(SAMPLE_SITE, pub, { recursive: true });
  for (const [path, text] of Object.entries(changes)) {
    await mkdir(dirname(join(pub, path)), { recursive: true });
    await writeFile(join(pub, path), text);
  }
  await writeFile(join(work, name, 'build.json'), `${JSON.stringify({ core: { name: 'made-up-core', version: '0.0.0' }, draft: false, pages: [] })}\n`);
  return pub;
}
const refused = (pattern, { unknown }) => (error) => {
  assert.ok(error instanceof DraftRefused, `a refusal that names a draft, and not "${error.message}"`);
  assert.equal(error.unknown, unknown);
  assert.match(error.message, pattern);
  return true;
};

test('a build whose _headers file sets a page type, or whose drawing cannot be vouched for, is not published: whether it is a draft cannot be told', async (t) => {
  const { publisher, fake, work, settings } = await setUp(t);
  const headers = await finalBuild(work, 'headers', { _headers: '/*\n  X-Frame-Options: DENY\n\n/about/*\n  Content-Type: application/xhtml+xml\n' });
  const read = await readBuild(headers);
  assert.deepEqual(read.unread, [{ path: '/_headers', why: 'sets the Content-Type "application/xhtml+xml" (line 5), which a browser could read as a page by other rules than the file\'s own type' }]);
  const pattern =
    /^Whether this build of site "sample-site" is a draft cannot be told, so nothing is planned, and a real publish would save and send nothing: \/_headers sets the Content-Type "application\/xhtml\+xml" \(line 5\), which a browser could read as a page by other rules than the file's own type\. A browser could build a draft strip from what is named there that the check cannot see\. The generator writes no such file, no such header and no frame of that kind\. Take what is named out of the build, or build the site again with the generator\.$/;
  await assert.rejects(planPublish({ buildDir: headers, settings }), refused(pattern, { unknown: true }));
  const before = fake.calls.length;
  await assert.rejects(publisher.publish(headers), refused(/^Whether this build of site "sample-site" is a draft cannot be told, so nothing was saved and nothing was sent: \/_headers sets the Content-Type/, { unknown: true }));
  assert.equal(fake.calls.length, before, 'nothing was asked of Cloudflare');

  const drawing = await finalBuild(work, 'drawing', { 'assets/badge.svg': '<!DOCTYPE svg [<!ATTLIST svg data-draft CDATA "1">]><svg xmlns="http://www.w3.org/2000/svg"/>' });
  await assert.rejects(
    publisher.publish(drawing),
    refused(/cannot be told, so nothing was saved and nothing was sent: \/assets\/badge\.svg gives elements attributes in its doctype \(<!ATTLIST>\)/, { unknown: true }),
  );
  assert.equal(fake.calls.length, before);
  assert.equal(settings.site, 'sample-site');
});

test('a drawing or a feed that carries the strip makes the build a draft, and our copy of it says so when the record does not', async (t) => {
  const { publisher, fake, work, stateDir, settings } = await setUp(t);
  const strip = '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="9" height="9"><aside xmlns="http://www.w3.org/1999/xhtml" data-draft="">Draft</aside></foreignObject></svg>';
  const dir = await finalBuild(work, 'drawn', { 'assets/note.svg': strip });
  const read = await readBuild(dir);
  assert.deepEqual(read.draftPages, []);
  assert.deepEqual(read.draftDocuments, ['/assets/note.svg']);
  await assert.rejects(
    planPublish({ buildDir: dir, settings }),
    refused(
      /^This build of site "sample-site" is a draft, and a draft is not published: .* What marks it: a file that a browser shows as a page of XML carries the draft strip \(\/assets\/note\.svg\); build\.json beside the folder says "draft": false all the same/,
      { unknown: false },
    ),
  );
  // A feed's text is no element: the feed of the sample site, with the strip
  // as escaped text and in CDATA, is read as no strip.
  const feed = await readFile(join(SAMPLE_SITE, 'feed.xml'), 'utf8');
  const escaped = feed.replace('</channel>', '<item><description>&lt;aside data-draft&gt;</description><content><![CDATA[<aside data-draft>]]></content></item></channel>');
  assert.notEqual(escaped, feed);
  const plain = await readBuild(await finalBuild(work, 'feed', { 'feed.xml': escaped }));
  assert.deepEqual([plain.draftDocuments, plain.unread], [[], []]);
  // A page named .xhtml is sent as application/octet-stream, which a browser
  // saves: it is not read, and the build goes through.
  const saved = await readBuild(await finalBuild(work, 'saved', { 'old/page.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><aside data-draft="1"/></body></html>' }));
  assert.deepEqual([saved.draftPages, saved.draftDocuments, saved.unread], [[], [], []]);
  assert.equal(saved.files.find((file) => file.path === '/old/page.xhtml').contentType, 'application/octet-stream');

  // Up as a draft for a look; then, as a record from before the publisher knew
  // of drafts would hold it, with no word on it: our copy is read, and the
  // drawing decides.
  await publisher.publish(await finalBuild(work, 'clean'));
  await publisher.publish(dir, { draftForPreview: true });
  const recordPath = join(stateDir, settings.site, 'record.json');
  const data = JSON.parse(await readFile(recordPath, 'utf8'));
  for (const version of data.versions) delete version.draft;
  data.versions[1].digest = buildDigest({ files: read.files, special: read.special, workerSource: settings.worker.source, shape: data.versions[1].shape });
  await writeFile(recordPath, `${JSON.stringify(data, null, 2)}\n`);
  const before = fake.calls.length;
  await assert.rejects(
    publisher.makeLive(2),
    refused(/^Version 2 of site "sample-site" is a draft, and a draft is never made live: .* The record has no word on whether it is one, and 1 other file that a browser shows as a page of XML carries the draft strip \(\/assets\/note\.svg\)\./, { unknown: false }),
  );
  assert.equal(fake.calls.length, before);
});
