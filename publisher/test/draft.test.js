// A build that is a draft is not published and never made live.
//
// The generator writes a draft's mark in two places: "draft": true in
// build.json, beside the folder of pages, and a draft strip in every page.
// Here both are made by hand around the sample site, as the generator lays a
// build out: <name>/build.json and <name>/public/. A test at the top of the
// repository builds a real draft with the generator and holds the two parts
// to each other. Every name and text here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setUp, sampleSettings, callLines, cutAt, localOnlyFetch, noWait, SAMPLE_SITE, SAMPLE_SETTINGS, DOMAIN } from './helpers.js';
import {
  DraftRefused,
  DRAFT_PREVIEW_FLAG,
  carriesDraftStrip,
  readBuildJson,
  readBuild,
  buildDigest,
  planPublish,
  formatPlan,
  createCloudflareClient,
  createFetchTransport,
} from '../src/index.js';
import { run } from '../src/cli.js';

// The strip as the generator writes it into every page of a draft.
const STRIP = '<aside class="draft-strip" data-draft aria-label="Draft"><p>Draft, not for publication.</p></aside>';
const PAGES = ['404.html', 'about/index.html', 'blog/first-post/index.html', 'index.html'];
const exists = (path) => access(path).then(() => true, () => false);

// A build laid out as the generator lays it out. record: what build.json
// holds (an object is written as JSON, a string as it is, undefined: no
// file). strip: the pages that carry the draft strip, or 'all'. changes: files
// of the sample site with other content, or null for a file taken out.
async function layout(work, name, { record, strip = [], changes = {} } = {}) {
  const out = join(work, name);
  const pub = join(out, 'public');
  await cp(SAMPLE_SITE, pub, { recursive: true });
  for (const [path, text] of Object.entries(changes)) await (text === null ? rm(join(pub, path)) : writeFile(join(pub, path), text));
  for (const page of strip === 'all' ? PAGES : strip) {
    const at = join(pub, page);
    const html = await readFile(at, 'utf8');
    assert.ok(html.includes('<body>'), `${page} has a body to put the strip in`);
    await writeFile(at, html.replace('<body>', `<body>\n${STRIP}`));
  }
  if (record !== undefined) await writeFile(join(out, 'build.json'), typeof record === 'string' ? record : `${JSON.stringify(record, null, 2)}\n`);
  return pub;
}
const DRAFT = { core: { name: 'made-up-core', version: '0.0.0' }, draft: true, draft_notice: 'Draft, not for publication.', pages: [] };
const FINAL = { core: { name: 'made-up-core', version: '0.0.0' }, draft: false, pages: [] };
const draftBuild = (work, name = 'draft', more = {}) => layout(work, name, { record: DRAFT, strip: 'all', ...more });
const finalBuild = (work, name = 'final', more = {}) => layout(work, name, { record: FINAL, ...more });

const refusedAsDraft = (pattern, { unknown = false } = {}) => (error) => {
  assert.ok(error instanceof DraftRefused, `a refusal that names a draft, and not "${error.message}"`);
  assert.equal(error.name, 'DraftRefused');
  assert.equal(error.unknown, unknown);
  assert.match(error.message, pattern);
  return true;
};
const recordPath = (stateDir, settings) => join(stateDir, settings.site, 'record.json');
const readRecord = async (stateDir, settings) => JSON.parse(await readFile(recordPath(stateDir, settings), 'utf8'));
const writeRecord = (stateDir, settings, data) => writeFile(recordPath(stateDir, settings), `${JSON.stringify(data, null, 2)}\n`);
const switches = (fake, from = 0) => callLines(fake, from).filter((line) => /^POST .*\/deployments /.test(line));

async function cli(args, { env = {}, fetch = localOnlyFetch } = {}) {
  const out = [];
  const err = [];
  const code = await run(args, { env, fetch, out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const noNetwork = async () => {
  throw new Error('This command opened a connection');
};

test('the draft strip is an element with the attribute data-draft, and nothing that only looks like it', () => {
  for (const page of [
    STRIP,
    '<body><aside data-draft></aside></body>',
    '<div class="x" data-draft="">',
    '<ASIDE CLASS="draft-strip" DATA-DRAFT>',
    '<aside\n  class="draft-strip"\n  data-draft\n>',
    '<p data-draft/>',
    // As a browser reads a tag: no space is needed after a quoted value, a
    // slash parts attributes like a space, and a ">" inside a quoted value
    // does not end the tag.
    '<aside class="draft-strip"data-draft>',
    '<aside/data-draft>',
    '<aside title="a>b" data-draft>',
    "<aside title='a>b' data-draft='yes'>",
    '<aside lang=en data-draft>',
    // A page cut off inside the tag is read on the careful side.
    '<aside data-draft',
    // After a comment, a script or a style sheet, the page goes on.
    '<!-- a note --><aside data-draft>',
    '<script>var a = "<b>";</script><aside data-draft>',
    '<style>p > a { color: red }</style><title>A</title><aside data-draft>',
    // Pages written oddly, by hand. A browser shows the element in each.
    // Comments that end sooner than they look: "<!-->", "<!--->", "--!>".
    '<!--><div data-draft></div><!-- -->',
    '<!---><div data-draft></div><!-- -->',
    '<!-- a --!><div data-draft></div><!-- -->',
    // What a browser drops as a comment, up to the next ">", and an end tag
    // with something in it: a tag named in there opens nothing.
    '<![CDATA[<title>]]><div data-draft>',
    '<?php <title> ?><div data-draft>',
    '</ <script>><div data-draft>',
    '</p a="<script>"><div data-draft>',
    // An empty byte in a tag's name makes it another tag.
    '<scr\0ipt><div data-draft>',
    // A script ends at "</script" before a space, a slash or ">", and at
    // nothing else; and not inside "<!-- <script" within it.
    '<script>"</script\xa0>";"<style>"</script><div data-draft>',
    '<script><!--<script>a</script><title>--></script><div data-draft>',
    // <noscript> is text to one browser and elements to another.
    '<noscript><title></noscript><div data-draft>',
    '<noscript><aside data-draft></aside></noscript>',
    '<noscript><p>never closed</p><aside data-draft>',
    // Inside <svg> and <math>, <style> and <title> are elements like any other.
    '<svg><style></svg><div data-draft>',
    '<svg><title><aside data-draft></aside></title></svg>',
    '<math><title></math><p data-draft>',
    Buffer.from(`<!doctype html><html><body>${STRIP}</body></html>`),
    new Uint8Array(Buffer.from(`<html><body>${STRIP}</body></html>`)),
    // A page saved two bytes to a character.
    Buffer.from(`\ufeff<html><body>${STRIP}</body></html>`, 'utf16le'),
  ]) {
    assert.equal(carriesDraftStrip(page), true, String(page));
  }
  for (const page of [
    '<body><p>A page with no strip.</p></body>',
    '<p>The attribute data-draft marks a draft.</p>',
    '<pre>&lt;aside data-draft&gt;</pre>',
    '<style>[data-draft] { position: sticky } .draft-strip > p { margin: 0 }</style>',
    '<div data-drafty>',
    '<div x-data-draft>',
    '<a href="/data-draft">a link</a>',
    // The words inside another attribute's value, in a comment, or in an
    // element whose content is text.
    '<a title="x data-draft y">a link</a>',
    '<a title=\'<aside data-draft>\'>a link</a>',
    '<input value="<aside data-draft>">',
    '<a href=/x?data-draft>a link</a>',
    '<!-- <aside data-draft> -->',
    '<!-- a > b <aside data-draft> -->',
    '<!-- never closed <aside data-draft>',
    '<?xml <aside data-draft> ?>',
    '<script><!--<script></script><aside data-draft>--></script>',
    '<script>never closed <aside data-draft>',
    '<plaintext><aside data-draft>',
    '<svg/><title><aside data-draft></title>',
    '<svg><![CDATA[ a > b <aside data-draft> ]]></svg>',
    '<svg></svg><style><aside data-draft></style>',
    '<script>var strip = "<aside data-draft>";</script>',
    '<style>/* <aside data-draft> */</style>',
    '<textarea><aside data-draft></textarea>',
    '<title><aside data-draft></title>',
    '</aside data-draft>',
    '',
  ]) {
    assert.equal(carriesDraftStrip(page), false, String(page));
  }
});

test('where a browser may be reading by other rules than plain HTML\'s, both readings are followed, and a strip that either finds counts', () => {
  // The reading used to keep count of <svg> and </svg>, and took what was
  // inside for a drawing and what was outside for HTML. A browser does not:
  // a <p> ends an <svg> where it stands, an end tag can be passed over, and
  // inside <desc>, <foreignObject> or a formula's text a browser reads HTML
  // again. Each of the first eight pages was shown to Chromium 158: it
  // builds the element with data-draft in each, and the reading as it was
  // found none.
  for (const page of [
    '<svg><p><style><!--</style><aside data-draft>',
    '<svg><p><![CDATA[><aside data-draft>]]>',
    '<svg><desc><div></svg></div></desc><style><b data-draft></style>',
    '<svg></p><title><!--</title><aside data-draft>',
    '<math><annotation-xml encoding="text/html"><section><![CDATA[</section><aside data-draft>]]>',
    '<math><mi><style><!--</style><aside data-draft>',
    '<math><svg></math><style><a title="</style><aside data-draft>',
    '<frameset><style><frame data-draft></style>',
    // To a browser that runs no scripts, <noscript> holds elements, and the
    // drawing in it is still open after the </noscript> that it passes over.
    '<noscript><svg><desc><div></noscript></div></desc><style><b data-draft></style>',
    // An older browser passes over <style> inside <select>, so the element
    // after </select> is one to it. From the rules; no such browser was tried.
    '<select><style></select><aside data-draft></style>',
    // What the count got right before is still right.
    '<svg><foreignObject><textarea></svg></textarea><aside data-draft>',
    '<svg><style><b data-draft></b></style></svg>',
    '<svg><script><a data-draft></a></script></svg>',
    '<math><![CDATA[x]]><aside data-draft>',
    // Inside a formula <plaintext> is an element like any other.
    '<math><plaintext><mi data-draft>',
    // Five more that Chromium 158 builds the element in, one for each part
    // of the reading that no page above holds up. Inside a drawing's name a
    // browser reads HTML, so <style> there is text; the reading as it was
    // missed this one and the last one too.
    '<svg><title><style><!--</style><aside data-draft></aside>--></title></svg>',
    // Inside a formula "<![CDATA[" opens text that ends at "]]>", not at the
    // first ">".
    '<math><![CDATA[ > <!-- ]]><mi data-draft>',
    // After a formula a script is text again, up to the tag that closes it.
    '<math></math><script><!-- </script><aside data-draft>',
    // A drawing inside a drawing: the first </svg> closes the inner one, and
    // what follows is still drawing, where <style> holds elements.
    '<svg><svg></svg><style><g data-draft></g></style></svg>',
    // An end tag that names nothing open: "</p>" ends the drawing.
    '<svg></p><style><!--</style><aside data-draft>',
  ]) {
    assert.equal(carriesDraftStrip(page), true, page);
  }
  // A drawing of plain drawing elements, a name, a description and a style
  // sheet, and a <select> of options, leave the reading as sure as before:
  // the words in a script or a style sheet after them are not the attribute.
  for (const page of [
    '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg><script>var s = "<aside data-draft>";</script>',
    '<svg><g><circle r="1"></circle></g></svg><style>/* <aside data-draft> */</style>',
    '<svg role="img"><title>A name</title><desc>What it shows</desc><style>.a { fill: red }</style><path class="a" d="M0 0"></path></svg><title><aside data-draft></title>',
    '<svg><defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs><rect fill="url(#a)"/></svg><textarea><aside data-draft></textarea>',
    // An end tag closes what is still open inside the element it names.
    '<svg><g><path d="M0 0"></svg><title><aside data-draft></title>',
    '<svg><![CDATA[ <aside data-draft> ]]><title><![CDATA[ <aside data-draft> ]]></title></svg><script>"<aside data-draft>"</script>',
    '<select name="a"><option value="1">One</option><optgroup label="x"><option>Two</optgroup><hr><option>Three</select><textarea><aside data-draft></textarea>',
    '<select><option>a</select><script>var s = "<aside data-draft>";</script>',
    // Not sure, and still no strip: nothing in either reading is a tag with
    // the attribute.
    '<math><mi>x</mi></math><style>[data-draft] { color: red }</style><script>var s = "data-draft";</script>',
    '<svg><foreignObject><p>text</p></foreignObject></svg><!-- <aside data-draft> --><a title="<aside data-draft>">a</a>',
    '<svg><p><![CDATA[ <aside data-draft> ]]>',
    '<math><![CDATA[<aside data-draft>]]>',
  ]) {
    assert.equal(carriesDraftStrip(page), false, page);
  }
  // The price of following both: after such a place, a whole tag with the
  // attribute inside a script or a style sheet counts, though no browser
  // builds it. The readme says so.
  for (const page of [
    '<math></math><script>var s = "<aside data-draft>";</script>',
    '<svg><foreignObject></foreignObject></svg><style>/* <aside data-draft> */</style>',
    '<select><option><b>a</b></select><textarea><aside data-draft></textarea>',
  ]) {
    assert.equal(carriesDraftStrip(page), true, page);
  }
});

test('a slash with a blank before the bracket closes nothing, and a template that starts with a column passes over the tags that follow', () => {
  // Two shapes that the reading missed, both found by setting it against
  // Chromium 158 on pages made at random. Chromium builds the element with
  // data-draft in every page of this first list.
  for (const page of [
    // A tag is closed by itself only where its slash stands right before the
    // ">". "<svg / >" is an <svg> left open, and <style> in it holds elements.
    '<svg / ><style><b data-draft>x</b></style>',
    '<svg x="a" / ><style><b data-draft></b></style>',
    '<svg\t/\n><style><b data-draft></b></style>',
    // An unquoted value takes the slash as its own: the drawing stays open.
    '<svg x=a/><style><b data-draft></b></style>',
    '<svg><g / ><style><b data-draft></b></style></svg>',
    '<svg><path d="M0 0" / ><style><g data-draft></g></style></svg>',
    // A drawing's name left open reads HTML inside: "<![CDATA[" there is
    // dropped up to the first ">".
    '<svg><title / ><g><![CDATA[><aside data-draft>]]>',
    // Inside a <template>, a <col> before any other element puts a browser
    // in a column group's mode, where it passes over every other start tag:
    // <style>, <script>, <title>, <textarea>, <xmp>, <svg> open nothing, and
    // what follows them is tags.
    '<template><col><style></template><aside data-draft>x</aside></style>',
    '<template><col><script></template><aside data-draft>x</aside></script>',
    '<template><col><title></template><aside data-draft>x</aside></title>',
    '<template><col><textarea></template><aside data-draft>',
    '<template><col><svg><title></template><aside data-draft>',
    // Text, a comment, or a <style> of the template's own before the <col>
    // leave the mode to it.
    '<template>x<col><style></template><aside data-draft>',
    '<template><!-- c --><col><xmp></template><aside data-draft>',
    '<template><style>a</style><col><script></template><aside data-draft>',
    '<template><col><col><template></template><style></template><aside data-draft>',
  ]) {
    assert.equal(carriesDraftStrip(page), true, page);
  }
  // Chromium builds no such element in any of these, and the reading sees none.
  for (const page of [
    '<svg x="a"/><title><aside data-draft></title>',
    '<svg / ></svg><style><aside data-draft></style>',
    '<svg><path d="M0 0" / ></svg><title><aside data-draft></title>',
    // A table with no template, and a template with no part of a table,
    // leave the reading as sure as before.
    '<table><colgroup><col></colgroup><tr><td>a</td></tr></table><style>/* <aside data-draft> */</style>',
    '<template><p>a</p></template><style>/* <aside data-draft> */</style>',
  ]) {
    assert.equal(carriesDraftStrip(page), false, page);
  }
  // The price: after a template, any part of a table makes the reading
  // follow both rules to the end of the page, so a whole tag with the
  // attribute in a script or a style sheet counts, though Chromium builds
  // none here. Only <col> changes how Chromium 158 reads a template; the
  // other parts are taken in to err on the careful side.
  for (const page of [
    '<template><col></template><script>var s = "<aside data-draft>";</script>',
    '<template><tr><style><aside data-draft></style></template>',
  ]) {
    assert.equal(carriesDraftStrip(page), true, page);
  }
});

test('a page that starts with the mark of UTF-16 is read as UTF-16, as a browser reads it whatever the server says', () => {
  const little = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const big = (text) => Buffer.from(little(text)).swap16();
  // Two characters whose bytes spell "<!--", "<!--" in the other order, and
  // "<style>": text to a browser, which builds the strip after them in
  // Chromium 158, with the page served as text/html and as UTF-8 alike.
  for (const page of [
    little('ℼⴭ<aside data-draft>x</aside>'),
    big('㰡ⴭ<aside data-draft>x</aside>'),
    little('猼祴敬><aside data-draft>x</aside>'),
    little(`<!doctype html><html><body>${STRIP}</body></html>`),
    // An odd byte at the end is no character, and takes nothing with it.
    Buffer.concat([little(STRIP), Buffer.from([0x3c])]),
  ]) {
    assert.equal(carriesDraftStrip(page), true, page.toString('hex'));
  }
  assert.equal(carriesDraftStrip(little('<p>No strip.</p><!-- <aside data-draft> -->')), false);
  assert.equal(carriesDraftStrip(big('<p>No strip.</p><style>[data-draft] { color: red }</style>')), false);
});

test('a very large page, or one that repeats a tag without end, is read in one pass', () => {
  const kept = (text, times) => Buffer.from(text.repeat(times));
  const started = Date.now();
  for (const page of [
    kept('<a b=c d="e>f">x</a><!-- c --><script>var a = 1;</script><noscript><p>n</p></noscript><svg><title>t</title></svg>', 100000),
    kept('<', 5000000),
    kept('<noscript>', 200000),
    kept('<noscript><p>', 2000) + '</noscript>'.repeat(2000),
    kept('<script>', 200000),
    kept('<!--x', 200000),
    kept('<title></title>', 200000),
    kept('<svg>', 200000),
    // Where both readings are followed, two that meet are one from there on.
    kept('<math><style><!--</style><title><a b="</title><![CDATA[>]]><script><!--<script></script><noscript><svg><p></noscript>', 60000),
    Buffer.concat([Buffer.from('<math>'), kept('<style>', 200000)]),
    Buffer.concat([Buffer.from('<math>'), kept('<style><!--</style>', 100000)]),
    Buffer.concat([Buffer.from('<math>'), kept('<title><a b="</title>', 100000)]),
    Buffer.concat([Buffer.from('<math>'), kept('<![CDATA[', 300000)]),
    Buffer.concat([Buffer.from('<math>'), kept('<script><!--<script>', 100000), Buffer.from('</script>')]),
    Buffer.concat([Buffer.from('<math>'), kept('<', 3000000)]),
    kept('<noscript><svg><!--</noscript>-->', 100000),
    kept('<select><option>', 200000),
    // After a template and a part of a table, and with slashes and blanks.
    Buffer.concat([Buffer.from('<template><col>'), kept('<style><!--</style><title><a b="</title><script><!--<script></script>', 60000)]),
    kept('<template><col><noscript><style></noscript>', 100000),
    kept('<svg / ><title / >', 200000),
    // Scripts with no end among them, where every <script> is followed: the
    // way to their end was once read over for each, 35 seconds for 40,000.
    Buffer.concat([Buffer.from('<math>'), kept('<script>a', 200000), Buffer.from('</script>')]),
    Buffer.concat([Buffer.from('<template><col>'), kept('<script>a</script>', 200000)]),
  ]) {
    assert.equal(carriesDraftStrip(page), false);
  }
  assert.equal(carriesDraftStrip(Buffer.concat([kept('<noscript>', 200000), Buffer.from(STRIP)])), true);
  // Seconds, where reading the page over for each tag would take minutes.
  assert.ok(Date.now() - started < 20000, `took ${Date.now() - started} ms`);
});

test('reading a build tells which of its pages carry the draft strip, from the bytes it hashes', async (t) => {
  const { work } = await setUp(t);
  const none = await readBuild(SAMPLE_SITE);
  assert.deepEqual(none.draftPages, []);
  assert.equal(none.pageCount, 4);
  const some = await readBuild(await layout(work, 'some', { strip: ['index.html', 'about/index.html'] }));
  assert.deepEqual(some.draftPages, ['/about/index.html', '/index.html']);
  assert.equal(some.pageCount, 4);
  // A file that is no page is not read for it.
  const css = await readBuild(await layout(work, 'css', { changes: { 'assets/site.css': `/* ${STRIP} */\n` } }));
  assert.deepEqual(css.draftPages, []);
});

test('build.json beside the folder is read for its word, and for nothing else', async (t) => {
  const { work } = await setUp(t);
  assert.deepEqual(await readBuildJson(SAMPLE_SITE), { word: 'none' });
  const draft = await draftBuild(work);
  assert.deepEqual(await readBuildJson(draft), { word: 'draft', path: join(work, 'draft', 'build.json') });
  // The folder named with a slash at its end is the same folder.
  assert.equal((await readBuildJson(`${draft}/`)).word, 'draft');
  assert.equal((await readBuildJson(await finalBuild(work))).word, 'final');
  // Some editors put a byte-order mark before the first character.
  assert.equal((await readBuildJson(await layout(work, 'marked', { record: `\ufeff${JSON.stringify(DRAFT)}` }))).word, 'draft');
  // "Beside" is beside the folder itself, also when it is named through a link.
  await symlink(draft, join(work, 'alias'));
  assert.deepEqual(await readBuildJson(`${join(work, 'alias')}/`), { word: 'draft', path: join(work, 'draft', 'build.json') });
});

test('a folder named through a link is a draft by the build.json beside the folder itself', async (t) => {
  const { publisher, fake, work } = await setUp(t);
  // A draft by build.json alone, and no build.json beside the link.
  await symlink(await layout(work, 'word-only', { record: DRAFT }), join(work, 'alias'));
  await assert.rejects(publisher.publish(`${join(work, 'alias')}/`), refusedAsDraft(/What marks it: build\.json beside the folder says "draft": true\./));
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await publisher.listVersions(), []);
});

test('publish refuses a draft by name, and nothing is saved or sent', async (t) => {
  const { publisher, fake, work, stateDir, settings } = await setUp(t);
  const draft = await draftBuild(work);
  await assert.rejects(
    publisher.publish(draft),
    refusedAsDraft(/^This build of site "sample-site" is a draft, and a draft is not published: nothing was saved and nothing was sent\./),
  );
  await assert.rejects(publisher.publish(draft, { message: 'please' }), (error) => {
    // What marks it, what it would do live, and the two ways on.
    assert.match(error.message, /build\.json beside the folder says "draft": true/);
    assert.match(error.message, /all 4 of its pages carry the draft strip \(\/404\.html, \/about\/index\.html, \/blog\/first-post\/index\.html and 1 more\)/);
    assert.match(error.message, /Live, a draft would show its draft strip to every visitor, keep search engines out and show proof that nobody has confirmed\. To publish the site/);
    assert.doesNotMatch(error.message, /lead store/, 'this site has none');
    assert.match(error.message, /build it again without the draft setting/);
    assert.ok(error.message.includes(`("${DRAFT_PREVIEW_FLAG}")`));
    return true;
  });
  assert.equal(fake.calls.length, 0, 'no call reached Cloudflare');
  assert.equal(fake.hasWorker(settings.workerName), false);
  assert.equal(await exists(join(stateDir, settings.site, 'record.json')), false, 'the record holds nothing of it');
  assert.equal(await exists(join(stateDir, settings.site, 'blobs')), false, 'and no copy of its files');
  assert.deepEqual(await publisher.listVersions(), []);
});

test('either sign is enough: build.json alone, the pages alone, one page, and pages against a build.json that says no', async (t) => {
  const { publisher, fake, work } = await setUp(t);
  const cases = [
    // build.json says so, and somebody took the strip out of every page.
    ['word-only', { record: DRAFT }, /What marks it: build\.json beside the folder says "draft": true\. Live/],
    // build.json was lost, as when public/ is copied somewhere else.
    ['pages-only', { strip: 'all' }, /What marks it: all 4 of its pages carry the draft strip \([^)]+\)\. Live/],
    // One page of a draft was left in a build that is otherwise clean.
    ['one-page', { record: FINAL, strip: ['about/index.html'] }, /1 of its 4 pages carry the draft strip \(\/about\/index\.html\)/],
    // build.json was changed by hand, or is another build's.
    ['says-no', { record: FINAL, strip: 'all' }, /all 4 of its pages carry the draft strip \([^)]+\); build\.json beside the folder says "draft": false all the same, so that file was changed by hand or belongs to another build/],
  ];
  for (const [name, made, pattern] of cases) {
    await assert.rejects(publisher.publish(await layout(work, name, made)), refusedAsDraft(pattern), name);
  }
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await publisher.listVersions(), []);
});

test('a build.json that is there and cannot be read stops the publish: nobody can tell, and no word opens it', async (t) => {
  const { publisher, fake, work } = await setUp(t);
  const elsewhere = join(work, 'elsewhere.json');
  await writeFile(elsewhere, JSON.stringify(FINAL));
  const cases = [
    ['cut-short', '{ "draft": fal', /build\.json beside the folder is not JSON/],
    ['no-word', { core: { name: 'made-up-core' }, pages: [] }, /build\.json beside the folder does not say "draft": true or false/],
    ['a-string', { draft: 'false' }, /build\.json beside the folder says something other than true or false for "draft"/],
    ['a-number', { draft: 0 }, /says something other than true or false for "draft"/],
    ['a-list', '[{ "draft": false }]', /build\.json beside the folder does not hold what the generator writes/],
    ['nothing', 'null', /does not hold what the generator writes/],
    ['empty', '', /is not JSON/],
  ];
  for (const [name, record, pattern] of cases) {
    const dir = await layout(work, name, { record });
    await assert.rejects(publisher.publish(dir), refusedAsDraft(pattern, { unknown: true }), name);
    await assert.rejects(
      publisher.publish(dir, { draftForPreview: true }),
      refusedAsDraft(
        /^Whether this build of site "sample-site" is a draft cannot be told, so nothing was saved and nothing was sent: build\.json beside the folder .* \(.*build\.json\)\. The generator writes that file with every build, and says "draft": true or false in it\. Build the site again\. If that file is not the generator's, and this folder was built by something else, move the file away: with no build\.json beside the folder, the pages alone are read\.$/,
        { unknown: true },
      ),
      `${name}, asked for as a preview`,
    );
  }
  // A link in its place is not followed, whatever it leads to.
  const linked = await layout(work, 'linked', {});
  await symlink(elsewhere, join(work, 'linked', 'build.json'));
  for (const options of [{}, { draftForPreview: true }]) {
    await assert.rejects(publisher.publish(linked, options), refusedAsDraft(/build\.json beside the folder is a link, and the generator writes a plain file/, { unknown: true }));
  }
  // Nor is a folder of that name taken for "no file".
  const folder = await layout(work, 'folder', {});
  await mkdir(join(work, 'folder', 'build.json'));
  for (const options of [{}, { draftForPreview: true }]) {
    await assert.rejects(publisher.publish(folder, options), refusedAsDraft(/build\.json beside the folder is not a plain file/, { unknown: true }));
  }
  // Nor is a file read that is far larger than any the generator writes.
  const huge = await layout(work, 'huge', { record: FINAL });
  await truncate(join(work, 'huge', 'build.json'), 64 * 1024 * 1024 + 1);
  await assert.rejects(publisher.publish(huge), refusedAsDraft(/build\.json beside the folder is 67108865 bytes, far more than the generator writes/, { unknown: true }));
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await publisher.listVersions(), []);

  // The way out that the refusal names, for a file that is not the
  // generator's: with the file moved away, the pages decide.
  await rm(join(work, 'cut-short', 'build.json'));
  assert.equal((await publisher.publish(join(work, 'cut-short', 'public'))).version, 1);
});

test('an unreadable build.json beside pages that carry the strip is a draft: the pages say so', async (t) => {
  const { publisher, work } = await setUp(t);
  const dir = await layout(work, 'both', { record: '{ "draft": tr', strip: 'all' });
  await assert.rejects(publisher.publish(dir), refusedAsDraft(/is a draft, and a draft is not published.*all 4 of its pages carry the draft strip \([^)]+\); build\.json beside the folder is not JSON\./));
  const up = await publisher.publish(dir, { draftForPreview: true });
  assert.equal(up.draft, true);
});

test('the word for a preview is refused for a build that is no draft, so that it is not said out of habit', async (t) => {
  const { publisher, fake, work } = await setUp(t);
  await assert.rejects(
    publisher.publish(await finalBuild(work), { draftForPreview: true }),
    refusedAsDraft(/^"--draft-for-preview" was said, and this build of site "sample-site" is no draft: build\.json beside the folder says "draft": false, and none of the 4 pages carries the draft strip\. So nothing was saved and nothing was sent\. Leave the word out to publish this build; it is meant for a build that is a draft, and for nothing else\.$/),
  );
  await assert.rejects(
    publisher.publish(SAMPLE_SITE, { draftForPreview: true }),
    refusedAsDraft(/is no draft: there is no build\.json beside the folder, and none of the 4 pages carries the draft strip\./),
  );
  // A build of one page, and one with no page at all.
  const one = await layout(work, 'one-page', { changes: { 'about/index.html': null, 'blog/first-post/index.html': null, '404.html': null } });
  await assert.rejects(publisher.publish(one, { draftForPreview: true }), refusedAsDraft(/and its one page carries no draft strip\./));
  const none = join(work, 'no-page');
  await mkdir(none);
  await writeFile(join(none, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  await assert.rejects(publisher.publish(none, { draftForPreview: true }), refusedAsDraft(/and the build has no page that could carry the draft strip\./));
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(await publisher.listVersions(), []);
});

test('a build that is no draft is published and made live as before, and the record says so', async (t) => {
  const { publisher, fake, work, stateDir, settings, attachDomain } = await setUp(t);
  const one = await publisher.publish(await finalBuild(work));
  assert.equal(one.version, 1);
  assert.equal('draft' in one, false, 'an answer names a draft only for a draft');
  // With no build.json at all, the pages decide, and these carry no strip.
  const two = await publisher.publish(await layout(work, 'plain', { changes: { 'index.html': '<!doctype html><html><body><p>second</p></body></html>\n' } }));
  assert.equal(two.version, 2);
  assert.deepEqual((await readRecord(stateDir, settings)).versions.map((version) => version.draft), [false, false]);
  attachDomain();
  await publisher.makeLive(2);
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/`)).text(), '<!doctype html><html><body><p>second</p></body></html>\n');
  await publisher.takeBack({ to: 1 });
  assert.equal((await publisher.status()).recordLive, 1);
});

test('a draft asked for as a preview goes up to be looked at, and "live" refuses it whatever is said', async (t) => {
  const { publisher, fake, work, stateDir, settings, logs, attachDomain } = await setUp(t);
  const up = await publisher.publish(await draftBuild(work), { draftForPreview: true });
  assert.equal(up.version, 1);
  assert.equal(up.draft, true);
  assert.equal(up.live, false);
  assert.equal(up.status, 'uploaded');
  assert.equal((await readRecord(stateDir, settings)).versions[0].draft, true);
  assert.ok(logs.some((line) => /^Version 1 is a draft, sent to be looked at and for nothing else: "live" and "back" refuse it\. "preview 1" gives its address, which is public to whoever has it\.$/.test(line)), logs.join('\n'));
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.version, version.draft, version.live]), [[1, true, false]]);

  // It can be looked at on its own address, strip and all.
  const preview = await publisher.previewUrl(1);
  assert.equal(preview, up.previewUrl);
  assert.ok((await (await fake.siteFetch(`${preview}/`)).text()).includes(STRIP));
  // Nothing is live.
  attachDomain();
  assert.equal(fake.inspect(settings.workerName).liveVersionId, null);
  assert.equal((await fake.siteFetch(`${DOMAIN}/`)).status, 404);

  const before = fake.calls.length;
  const refused = refusedAsDraft(
    /^Version 1 of site "sample-site" is a draft, and a draft is never made live: it was not made live, and no copy was sent and no switch was asked for\. It went up to be looked at and for nothing else; "list" shows it as a draft\. Live, a draft would show its draft strip to every visitor, keep search engines out and show proof that nobody has confirmed\. To go live, build the site again without the draft setting, publish that build, and make that version live\.$/,
  );
  await assert.rejects(publisher.makeLive(1), refused);
  await assert.rejects(publisher.makeLive(1, { force: true }), refused);
  await assert.rejects(publisher.makeLive(1, { withoutToken: true, message: 'go' }), refused);
  await assert.rejects(publisher.makeLive(1, { draftForPreview: true }), refused);
  assert.equal(fake.calls.length, before, 'a refused "live" asks nothing of Cloudflare');
  assert.equal(fake.inspect(settings.workerName).liveVersionId, null);
  assert.equal((await readRecord(stateDir, settings)).live, null);
  assert.deepEqual(await publisher.history(), []);
  // "back" has nothing to go back from, and says that, as before.
  await assert.rejects(publisher.takeBack({ to: 1 }), /has no live version to take back/);
});

test('"back" never lands on a draft: named or not, the live site stays where it was', async (t) => {
  const { publisher, fake, work, stateDir, settings, attachDomain } = await setUp(t);
  const one = await publisher.publish(await finalBuild(work));
  attachDomain();
  await publisher.makeLive(1);
  await publisher.publish(await draftBuild(work), { draftForPreview: true });
  const liveId = one.cloudflareVersionId;
  const home = await (await fake.siteFetch(`${DOMAIN}/`)).text();
  assert.equal(home.includes(STRIP), false);

  // Named.
  let before = fake.calls.length;
  await assert.rejects(
    publisher.takeBack({ to: 2 }),
    refusedAsDraft(/^Version 2 of site "sample-site" is a draft, and a draft is never made live: the live site was not taken back to it, and no copy was sent and no switch was asked for\./),
  );
  await assert.rejects(publisher.takeBack({ to: 2, force: true, message: 'go' }), refusedAsDraft(/Version 2 .* is a draft/));
  assert.equal(fake.calls.length, before, 'a refused "back --to" asks nothing of Cloudflare');

  // Not named. No run of the publisher leaves a draft in the history, so the
  // record is written by hand here to say that version 2 was live before
  // version 1. "The version before" is then the draft, and the stop that
  // every switch passes through holds.
  const data = await readRecord(stateDir, settings);
  data.history = [
    { at: data.history[0].at, action: 'make-live', from: null, to: 2, cloudflareVersionId: data.versions[1].cloudflare[0].versionId, deploymentId: null, reuploaded: false },
    { ...data.history[0], from: 2 },
  ];
  await writeRecord(stateDir, settings, data);
  before = fake.calls.length;
  await assert.rejects(publisher.takeBack(), refusedAsDraft(/^Version 2 of site "sample-site" is a draft, and a draft is never made live: the live site was not taken back to it/));
  assert.deepEqual(switches(fake, before), [], 'Cloudflare was asked for no switch');
  assert.equal(callLines(fake, before).some((line) => /^POST .*\/versions/.test(line)), false, 'and was sent no copy');

  assert.equal(fake.inspect(settings.workerName).liveVersionId, liveId);
  assert.equal(await (await fake.siteFetch(`${DOMAIN}/`)).text(), home);
  const after = await readRecord(stateDir, settings);
  assert.equal(after.live.number, 1);
  assert.equal(after.pending, undefined, 'no switch was noted');
});

test('a "live" for a draft that was saved and never sent creates no Worker', async (t) => {
  const { connect, fake, work, settings } = await setUp(t);
  // The first request, the look at the Worker, is refused: the draft is in
  // the record and nothing is at Cloudflare.
  const cut = cutAt(1, 'refused');
  await assert.rejects(connect({ fetch: cut.fetch }).publish(await draftBuild(work), { draftForPreview: true }), /Authentication error|403/);
  assert.equal(cut.happened(), true);
  const publisher = connect();
  assert.deepEqual((await publisher.listVersions()).map((version) => [version.version, version.status, version.draft]), [[1, 'saved', true]]);
  const before = fake.calls.length;
  await assert.rejects(publisher.makeLive(1), refusedAsDraft(/Version 1 of site "sample-site" is a draft/));
  assert.equal(fake.calls.length, before);
  assert.equal(fake.hasWorker(settings.workerName), false);
});

test('a version with no word in the record is judged by our own copy of its pages', async (t) => {
  const { publisher, fake, work, stateDir, settings, attachDomain } = await setUp(t);
  await publisher.publish(await finalBuild(work));
  const draftDir = await draftBuild(work);
  await publisher.publish(draftDir, { draftForPreview: true });
  attachDomain();

  // As a record written before the publisher knew of drafts would hold them:
  // no word on either version, and each digest as it was made then.
  const built = await readBuild(draftDir);
  const data = await readRecord(stateDir, settings);
  for (const version of data.versions) delete version.draft;
  data.versions[1].digest = buildDigest({ files: built.files, special: built.special, workerSource: settings.worker.source, shape: data.versions[1].shape });
  await writeRecord(stateDir, settings, data);

  const before = fake.calls.length;
  await assert.rejects(
    publisher.makeLive(2),
    refusedAsDraft(/^Version 2 of site "sample-site" is a draft, and a draft is never made live: it was not made live, and no copy was sent and no switch was asked for\. The record has no word on whether it is one, and 4 of the 4 pages of our copy carry the draft strip \(\/404\.html, \/about\/index\.html, \/blog\/first-post\/index\.html and 1 more\)\./),
  );
  assert.equal(fake.calls.length, before);
  // The clean one goes live, as it would have before.
  await publisher.makeLive(1);
  assert.equal((await publisher.status()).recordLive, 1);
  await assert.rejects(publisher.takeBack({ to: 2 }), refusedAsDraft(/The record has no word on whether it is one/));

  // Anything but a plain true or false is no word.
  for (const word of ['false', 0, null, 'no']) {
    const again = await readRecord(stateDir, settings);
    again.versions[1].draft = word;
    await writeRecord(stateDir, settings, again);
    await assert.rejects(publisher.makeLive(2), refusedAsDraft(/The record has no word on whether it is one/), JSON.stringify(word));
  }
  assert.equal(fake.inspect(settings.workerName).liveVersionId, (await readRecord(stateDir, settings)).versions[0].cloudflare[0].versionId);
});

test('the same files as a draft and as a build to publish are two versions', async (t) => {
  const { publisher, work } = await setUp(t);
  // A draft by build.json alone, so that the files can be the same.
  const dir = await layout(work, 'same', { record: DRAFT });
  const draft = await publisher.publish(dir, { draftForPreview: true });
  assert.equal(draft.version, 1);
  await writeFile(join(work, 'same', 'build.json'), `${JSON.stringify(FINAL)}\n`);
  const final = await publisher.publish(dir);
  assert.equal(final.version, 2, 'not taken for the draft that went up before');
  assert.equal(final.unchanged, false);
  assert.notEqual(final.digest, draft.digest);
  await publisher.makeLive(2);
  await assert.rejects(publisher.makeLive(1), refusedAsDraft(/Version 1 .* is a draft/));
  // A digest without the word is what it was before the word existed.
  const built = await readBuild(dir);
  const settings = await sampleSettings();
  const shape = { compatibilityDate: settings.compatibilityDate, htmlHandling: settings.htmlHandling, notFoundHandling: settings.notFoundHandling, handlerPaths: settings.worker.paths };
  const plain = buildDigest({ files: built.files, special: built.special, workerSource: settings.worker.source, shape });
  assert.equal(plain, final.digest);
  // Worked out here once more, as it was made before the word existed: the
  // digest of a build that is no draft has not moved, so no version that is
  // in a record already is taken for a new one.
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const lines = ['build-digest-v1\n'];
  for (const file of built.files) lines.push(`${file.path}\0${file.sha256}\0${file.size}\n`);
  for (const name of Object.keys(built.special).sort()) lines.push(`special\0${name}\0${sha(built.special[name])}\n`);
  lines.push(`worker\0${sha(settings.worker.source)}\n`);
  lines.push(`shape\0${JSON.stringify([shape.compatibilityDate, shape.htmlHandling, shape.notFoundHandling, shape.handlerPaths])}\n`);
  assert.equal(plain, sha(lines.join('')));
  assert.equal(draft.digest, sha(`${lines.join('')}draft\n`));
  assert.equal(buildDigest({ files: built.files, special: built.special, workerSource: settings.worker.source, shape, draft: false }), plain);
  assert.equal(buildDigest({ files: built.files, special: built.special, workerSource: settings.worker.source, shape, draft: true }), draft.digest);
});

test('the same draft published again needs the word again, and then sends nothing', async (t) => {
  const { publisher, fake, work, logs } = await setUp(t);
  const dir = await draftBuild(work);
  await publisher.publish(dir, { draftForPreview: true });
  const before = fake.calls.length;
  await assert.rejects(publisher.publish(dir), refusedAsDraft(/is a draft, and a draft is not published/));
  logs.length = 0;
  const again = await publisher.publish(dir, { draftForPreview: true });
  assert.equal(again.version, 1);
  assert.equal(again.unchanged, true);
  assert.equal(again.draft, true);
  assert.equal(fake.calls.length, before);
  assert.ok(logs.some((line) => /^Version 1 is a draft, sent to be looked at and for nothing else/.test(line)), logs.join('\n'));
});

test('a draft of a site with a lead store goes up without the link to the store, and says that its form reaches no store', async (t) => {
  const { publisher, fake, work, logs, settings: own } = await setUp(t, { settings: { handler: './lead-form-to-store.js', leadStore: { service: 'lead-store' } } });
  fake.addWorker('lead-store');
  const up = await publisher.publish(await draftBuild(work), { draftForPreview: true });
  assert.equal(up.draft, true);
  assert.deepEqual(up.leadStore, { service: 'lead-store', token: 'not set', linked: false });
  // What went up beside the files: nothing. This fails when a draft is linked like any version.
  assert.deepEqual(fake.inspect(own.workerName).versions.map((version) => version.bindings), [[{ type: 'assets', name: 'ASSETS' }]]);
  assert.ok(
    logs.some((line) => /^Version 1 is a draft.* It is not linked to the lead store "lead-store": a form sent from its address tells the visitor to write to you directly, keeps nothing, and reaches no store\.$/.test(line)),
    logs.join('\n'),
  );
  // The refusals name the store, for a site that has one, and say what a draft's form would do.
  const keepsNothing = /show proof that nobody has confirmed, and its form would keep no enquiry: a draft goes up without the link to the lead store "lead-store"\. To /;
  await assert.rejects(publisher.makeLive(1, { withoutToken: true }), refusedAsDraft(keepsNothing));
  const dir = await draftBuild(work, 'again', { changes: { 'index.html': `<!doctype html><html><body>\n${STRIP}<p>again</p></body></html>\n` } });
  await assert.rejects(publisher.publish(dir), refusedAsDraft(keepsNothing));
  const settings = await sampleSettings({ handler: './lead-form-to-store.js', leadStore: { service: 'lead-store' } });
  await assert.rejects(planPublish({ buildDir: dir, settings }), refusedAsDraft(keepsNothing));
  const plan = await planPublish({ buildDir: dir, settings, draftForPreview: true });
  assert.match(plan.notes.at(-1), /The version's address is public to whoever has it\. It would go up without the link to the lead store "lead-store": a form sent from its address tells the visitor to write to you directly, keeps nothing, and reaches no store\.$/);
  // The plan's calls show the same: the token is asked for, the link is not named.
  const versions = plan.calls.filter((call) => call.step === 'create a version').map((call) => call.body.bindings);
  assert.deepEqual(versions, [
    [{ type: 'assets', name: 'ASSETS' }, { type: 'inherit', name: 'LEAD_STORE_TOKEN', version_id: 'latest' }],
    [{ type: 'assets', name: 'ASSETS' }],
  ]);
  assert.ok(plan.notes.some((note) => note.includes('A version that can go live names the link to it; this one is a draft and names none.')), plan.notes.join('\n'));
});

test('a draft that gets no address of its own says so, and promises none', async (t) => {
  const { publisher, work, logs } = await setUp(t, { settings: { previews: false } });
  const dir = await draftBuild(work);
  const up = await publisher.publish(dir, { draftForPreview: true });
  assert.equal(up.draft, true);
  assert.equal(up.previewUrl, null);
  assert.ok(
    logs.some((line) => /^Version 1 is a draft, sent to be looked at and for nothing else: "live" and "back" refuse it\. Cloudflare gave it no address to look at it on: version addresses are off for this Worker, or the account has no workers\.dev subdomain\.$/.test(line)),
    logs.join('\n'),
  );
  assert.equal(logs.some((line) => /"preview 1" gives its address/.test(line)), false);
  await assert.rejects(publisher.makeLive(1), (error) => {
    assert.ok(error instanceof DraftRefused);
    assert.doesNotMatch(error.message, /preview/);
    return true;
  });
  const plan = await planPublish({ buildDir: dir, settings: await sampleSettings({ previews: false }), draftForPreview: true });
  assert.match(plan.notes.at(-1), /holds no call that makes it live\. The settings switch version addresses off, so there would be no address to look at it on\.$/);
});

test('the dry run refuses a draft with the words of a real publish, and plans a preview without a call that makes it live', async (t) => {
  const { work } = await setUp(t);
  const settings = await sampleSettings();
  const draft = await draftBuild(work);
  await assert.rejects(
    planPublish({ buildDir: draft, settings }),
    refusedAsDraft(/^This build of site "sample-site" is a draft, and a draft is not published: nothing is planned, and a real publish would save and send nothing\. What marks it: build\.json beside the folder says "draft": true; all 4 of its pages carry the draft strip/),
  );
  await assert.rejects(planPublish({ buildDir: await layout(work, 'pages-only', { strip: ['index.html'] }), settings }), refusedAsDraft(/1 of its 4 pages carry the draft strip/));
  await assert.rejects(planPublish({ buildDir: await layout(work, 'cut-short', { record: '{' }), settings }), refusedAsDraft(/cannot be told/, { unknown: true }));
  await assert.rejects(planPublish({ buildDir: SAMPLE_SITE, settings, draftForPreview: true }), refusedAsDraft(/was said, and this build of site "sample-site" is no draft/));

  const plan = await planPublish({ buildDir: draft, settings, draftForPreview: true });
  assert.equal(plan.draft, true);
  assert.deepEqual(plan.calls.map((call) => [call.part, call.step]), [
    ['publish', 'look up the Worker'],
    ['publish', 'create the Worker'],
    ['publish', 'register the file list'],
    ['publish', 'upload files'],
    ['publish', 'create a version'],
  ]);
  // What was read about the draft is the plan's last note: the notes that
  // were there before keep their place.
  assert.match(plan.notes.at(-1), /^This build is a draft \(build\.json beside the folder says "draft": true; all 4 of its pages carry the draft strip \([^)]+\)\), and it was asked for as a preview\. It would go up as a version to look at; the record would say that it is a draft, and "live" and "back" refuse it\. So the plan ends at the version and holds no call that makes it live\. The version's address is public to whoever has it\.$/);
  assert.match(plan.notes[0], /^No record was named/);
  assert.equal(plan.notes.filter((note) => /draft/.test(note)).length, 1);
  const text = formatPlan(plan);
  assert.match(text, /^This build is a draft, asked for as a preview: it would go up to be looked at, and could never be made live\.$/m);
  assert.match(text, /After them the version exists, as a draft to look at\./);
  assert.doesNotMatch(text, /make a version live|Making that version live/);

  // A build that is no draft: the plan says what was read, and goes on to "live".
  const final = await planPublish({ buildDir: await finalBuild(work), settings });
  assert.equal('draft' in final, false);
  assert.equal(final.notes.at(-1), 'Not a draft: build.json beside the folder says "draft": false, and none of the 4 pages carries the draft strip.');
  assert.match(final.notes[0], /^No record was named/);
  assert.equal(final.calls.at(-1).step, 'make a version live');
  const plain = await planPublish({ buildDir: SAMPLE_SITE, settings });
  assert.equal(plain.notes.at(-1), "Not a draft, as far as the pages say: none of the 4 pages carries the draft strip. There is no build.json beside the folder, so the generator's own word on it was not read.");
  // But for that one note, the plan of a build that is no draft is what it
  // was: the same calls, with or without a build.json that says so. (This
  // made-up build.json records no form options, as one from before they were
  // recorded, and the plan says that too.)
  assert.deepEqual(final.calls.map((call) => call.step), plain.calls.map((call) => call.step));
  const older = /records no form options \(a build from before they were recorded\)/;
  assert.equal(final.notes.filter((note) => older.test(note)).length, 1);
  assert.deepEqual(final.notes.slice(0, -1).filter((note) => !older.test(note)), plain.notes.slice(0, -1));
  assert.equal(plain.calls.at(-1).step, 'make a version live');
});

test('the dry run of a draft that is in the record already says that it is one', async (t) => {
  const { publisher, work, stateDir } = await setUp(t);
  const settings = await sampleSettings();
  const draft = await draftBuild(work);
  await publisher.publish(draft, { draftForPreview: true });
  await assert.rejects(planPublish({ buildDir: draft, settings, stateDir }), refusedAsDraft(/is a draft, and a draft is not published/));
  const plan = await planPublish({ buildDir: draft, settings, stateDir, draftForPreview: true });
  assert.equal(plan.unchanged, true);
  assert.equal(plan.draft, true);
  assert.deepEqual(plan.calls, []);
  assert.match(plan.notes[0], /^This build is the same as version 1/);
  assert.match(plan.notes.at(-1), /^This build is a draft/);
  assert.match(formatPlan(plan), /^This build is a draft, asked for as a preview/m);
});

test('the commands: a draft is refused by dry-run, publish, live and back, and the word for a preview is taken by the first two alone', async (t) => {
  const { fake, work, stateDir, key, settings, attachDomain } = await setUp(t);
  const env = { CLOUDFLARE_API_TOKEN: key };
  const base = ['--settings', SAMPLE_SETTINGS, '--state', stateDir, '--api-base', fake.apiBase];
  const draft = await draftBuild(work);

  const dry = await cli(['dry-run', draft, '--settings', SAMPLE_SETTINGS], { fetch: noNetwork });
  assert.equal(dry.code, 1);
  assert.equal(dry.out, '', 'no plan is printed');
  assert.match(dry.err, /^publisher: This build of site "sample-site" is a draft, and a draft is not published: nothing is planned/);
  const dryJson = await cli(['dry-run', draft, '--settings', SAMPLE_SETTINGS, '--json'], { fetch: noNetwork });
  assert.equal(dryJson.code, 1);
  assert.equal(dryJson.out, '');
  const dryPreview = await cli(['dry-run', draft, '--settings', SAMPLE_SETTINGS, DRAFT_PREVIEW_FLAG], { fetch: noNetwork });
  assert.equal(dryPreview.code, 0);
  assert.match(dryPreview.out, /^This build is a draft, asked for as a preview/m);
  assert.doesNotMatch(dryPreview.out, /\/deployments/);
  const dryPreviewJson = JSON.parse((await cli(['dry-run', draft, '--settings', SAMPLE_SETTINGS, '--json', DRAFT_PREVIEW_FLAG], { fetch: noNetwork })).out);
  assert.equal(dryPreviewJson.draft, true);
  assert.equal(dryPreviewJson.calls.some((call) => call.part === 'make live'), false);

  const refused = await cli(['publish', draft, ...base], { env });
  assert.equal(refused.code, 1);
  assert.equal(refused.out, '');
  assert.match(refused.err, /^publisher: This build of site "sample-site" is a draft, and a draft is not published: nothing was saved and nothing was sent\./);
  assert.ok(refused.err.includes(`("${DRAFT_PREVIEW_FLAG}")`));
  assert.equal(fake.calls.length, 0);
  assert.equal(await exists(recordPath(stateDir, settings)), false);

  // A build to publish goes up and live first, so that "back" has a site.
  assert.equal((await cli(['publish', await finalBuild(work), ...base], { env })).code, 0);
  attachDomain();
  assert.equal((await cli(['live', '1', ...base], { env })).code, 0);

  const up = await cli(['publish', draft, ...base, DRAFT_PREVIEW_FLAG], { env });
  assert.equal(up.code, 0, up.err);
  assert.equal(JSON.parse(up.out).version, 2);
  assert.equal(JSON.parse(up.out).draft, true);
  assert.match(up.err, /Version 2 is a draft, sent to be looked at and for nothing else/);
  const listed = JSON.parse((await cli(['list', '--settings', SAMPLE_SETTINGS, '--state', stateDir])).out);
  assert.deepEqual(listed.map((version) => [version.version, version.draft === true, version.live]), [[1, false, true], [2, true, false]]);
  assert.match((await cli(['preview', '2', '--settings', SAMPLE_SETTINGS, '--state', stateDir])).out, /^https:\/\//);

  const before = fake.calls.length;
  for (const command of [['live', '2'], ['live', '2', '--force'], ['live', '2', '--form-without-token'], ['back', '--to', '2'], ['back', '--to', '2', '--force']]) {
    const result = await cli([...command, ...base], { env });
    assert.equal(result.code, 1, command.join(' '));
    assert.equal(result.out, '');
    assert.match(result.err, /^publisher: Version 2 of site "sample-site" is a draft, and a draft is never made live: /, command.join(' '));
  }
  // The word for a preview beside any other command is refused as a word
  // out of place, and is not passed over.
  for (const command of [['live', '2'], ['live', '1'], ['back', '--to', '2'], ['back'], ['list'], ['status'], ['preview', '2']]) {
    const result = await cli([...command, ...base, DRAFT_PREVIEW_FLAG], { env });
    assert.equal(result.code, 1, command.join(' '));
    assert.equal(result.err, 'publisher: --draft-for-preview goes with "publish" and "dry-run" only: it puts a draft up for a look. No word makes a draft live.', command.join(' '));
  }
  assert.equal(fake.calls.length, before, 'none of these asked anything of Cloudflare');
  assert.equal(fake.inspect(settings.workerName).liveVersionId, listed[0].cloudflareVersionId);

  const help = await cli(['help']);
  assert.ok(help.out.includes(`[${DRAFT_PREVIEW_FLAG}]`));
  assert.match(help.out, /A version that is a draft is refused, and no word changes that\./);
});

test('status says so when a draft was made live at Cloudflare by other hands', async (t) => {
  const { publisher, fake, work, env, settings, logs } = await setUp(t);
  await publisher.publish(await finalBuild(work));
  await publisher.makeLive(1);
  const draft = await publisher.publish(await draftBuild(work), { draftForPreview: true });
  assert.equal('draftIsLive' in (await publisher.status()), false);
  // Somebody deploys the draft's version in the dashboard. Not the publisher.
  const client = createCloudflareClient({ accountId: settings.accountId, apiBase: fake.apiBase, transport: createFetchTransport({ env, fetch: localOnlyFetch, sleep: noWait }) });
  await client.createDeployment(settings.workerName, { versionId: draft.cloudflareVersionId, message: 'by hand' });
  logs.length = 0;
  const status = await publisher.status();
  assert.equal(status.draftIsLive, true);
  assert.equal(status.inStep, false);
  assert.equal(status.cloudflareVersionIsOurVersion, 2);
  assert.ok(logs.some((line) => /^Cloudflare serves version 2 of site "sample-site", which is a draft: .*The publisher did not make it live\. Make the version live that should be, with "live <n>"\.$/.test(line)), logs.join('\n'));
  // The way out is the one it names.
  await publisher.makeLive(1);
  assert.equal('draftIsLive' in (await publisher.status()), false);

  // A share of the traffic is visitors too: a draft that gets one tenth shows.
  const one = (await publisher.listVersions())[0];
  const response = await localOnlyFetch(`${fake.apiBase}/accounts/${settings.accountId}/workers/scripts/${settings.workerName}/deployments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ percentage: 90, version_id: one.cloudflareVersionId }, { percentage: 10, version_id: draft.cloudflareVersionId }] }),
  });
  assert.equal(response.status, 200, await response.text());
  logs.length = 0;
  const shared = await publisher.status();
  assert.equal(shared.split, true);
  assert.equal(shared.draftIsLive, true);
  assert.ok(logs.some((line) => /^Cloudflare serves version 2 of site "sample-site", which is a draft/.test(line)), logs.join('\n'));
});

test('a version that the record says is no draft is switched to with no file opened', async (t) => {
  const { publisher, work, stateDir, settings } = await setUp(t);
  await publisher.publish(await finalBuild(work));
  await publisher.publish(await finalBuild(work, 'second', { changes: { 'index.html': '<!doctype html><html><body><p>second</p></body></html>\n' } }));
  // Our copy of the files is gone. Cloudflare has both versions.
  await rm(join(stateDir, settings.site, 'blobs'), { recursive: true });
  await rm(join(stateDir, settings.site, 'builds'), { recursive: true });
  await publisher.makeLive(1);
  await publisher.makeLive(2);
  await publisher.takeBack();
  await publisher.takeBack({ to: 2 });
  assert.equal((await publisher.status()).recordLive, 2);
});

test('with no word in the record: "back" to a version that was live before opens no file, and a copy that cannot be read is said in plain words', async (t) => {
  const { publisher, fake, work, stateDir, settings } = await setUp(t);
  await publisher.publish(await finalBuild(work));
  await publisher.publish(await finalBuild(work, 'second', { changes: { 'index.html': '<!doctype html><html><body><p>second</p></body></html>\n' } }));
  await publisher.publish(await finalBuild(work, 'third', { changes: { 'index.html': '<!doctype html><html><body><p>third</p></body></html>\n' } }));
  await publisher.makeLive(1);
  await publisher.makeLive(2);
  // A record from before the publisher knew of drafts, and our copy of the
  // files is gone.
  const data = await readRecord(stateDir, settings);
  for (const version of data.versions) delete version.draft;
  await writeRecord(stateDir, settings, data);
  await rm(join(stateDir, settings.site, 'blobs'), { recursive: true });

  // The way back does not wait on our copy: versions 1 and 2 were live.
  await publisher.takeBack();
  assert.equal((await publisher.status()).recordLive, 1);
  await publisher.takeBack({ to: 2 });
  assert.equal((await publisher.status()).recordLive, 2);

  // Version 3 was never live, and nothing says what it is.
  const before = fake.calls.length;
  for (const go of [() => publisher.makeLive(3), () => publisher.takeBack({ to: 3 }), () => publisher.makeLive(1)]) {
    await assert.rejects(go(), (error) => {
      assert.equal(error instanceof DraftRefused, false, 'nobody said that it is a draft');
      assert.match(error.message, /^Whether version [13] of site "sample-site" is a draft cannot be told, so nothing was switched: the record has no word on it, and our own copy of its pages could not be read \(.+\)\. Publish the build again, and make that version live\.$/);
      return true;
    });
  }
  assert.equal(fake.calls.length, before);
  assert.equal((await publisher.status()).recordLive, 2);
  // Nothing was written to the record by any of this.
  assert.deepEqual((await readRecord(stateDir, settings)).versions.map((version) => 'draft' in version), [false, false, false]);
});

test('"export" of a draft says that it is one', async (t) => {
  const { publisher, work, logs } = await setUp(t);
  await publisher.publish(await draftBuild(work), { draftForPreview: true });
  await publisher.publish(await finalBuild(work));
  logs.length = 0;
  assert.deepEqual(await publisher.exportBuild(1, join(work, 'out-1')), { version: 1, files: 11, draft: true });
  assert.deepEqual(logs, ['Version 1 is a draft. The folder holds its files and no build.json, so nothing beside the folder says so.']);
  logs.length = 0;
  assert.deepEqual(await publisher.exportBuild(2, join(work, 'out-2')), { version: 2, files: 11 });
  assert.deepEqual(logs, []);
  // What was written out is a draft still, by its pages.
  await assert.rejects(publisher.publish(join(work, 'out-1')), refusedAsDraft(/What marks it: all 4 of its pages carry the draft strip/));
});
