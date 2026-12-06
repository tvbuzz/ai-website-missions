// A page inside a page: a frame whose page is written into it, or built from
// its address. The check does not read such a page; it refuses the build, as
// one it cannot vouch for (draft.js, framedWhy). What Chromium 158 builds from
// each case is in frame-cases.js, and the test at the top of the repository
// (test/framed-pages.test.js) holds the browser to it. Every name and text
// here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setUp, SAMPLE_SITE } from './helpers.js';
import { createHash } from 'node:crypto';
import { DraftRefused, readBuild, planPublish } from '../src/index.js';
import { readingOf, readPage, readXmlFile } from '../src/draft.js';
import { FRAME_CASES } from './frame-cases.js';

// What the check answers of one file, read by the rules of its type.
export function answerOf(body, type) {
  const bytes = Buffer.from(body);
  const read = readingOf(type) === 'html' ? readPage(bytes) : readXmlFile(bytes);
  return { answer: read.strip ? 'strip' : read.why ? 'why' : 'none', read };
}

test('a frame whose page the check does not read is named; a frame of a web address, or of the site, is not', () => {
  for (const [what, body, type, expected] of FRAME_CASES) {
    const { answer, read } = answerOf(body, type);
    assert.equal(answer, expected, `${what}: ${JSON.stringify(read)}`);
  }
});

test('the reasons are said in words', () => {
  assert.equal(readPage(Buffer.from('<iframe srcdoc="x"></iframe>')).why, 'holds a frame with a page written into it (<iframe srcdoc>), which a browser shows inside this one and the check does not read');
  assert.equal(
    readPage(Buffer.from('<embed src=" DATA:text/html,x">')).why,
    'holds a frame (<embed src>) whose address is a "DATA:" address and not a web address or one of the site\'s own: a browser can build a page from the address itself (as from data: and javascript:), and the check does not read it',
  );
  assert.match(readPage(Buffer.from('<iframe src="&#100;ata:text/html,x"></iframe>')).why, /^holds a frame \(<iframe src>\) whose address is spelled with a character reference or an entity before its first ":" or "\/"/);
  assert.match(readXmlFile(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><h:object xmlns:h="http://www.w3.org/1999/xhtml" data="javascript:x"/></svg>')).why, /^holds a frame \(<object data>\) whose address is a "javascript:" address/);
  // What a scheme shows of itself is cut short, and holds no quote.
  assert.match(readPage(Buffer.from(`<iframe src='a"b${'c'.repeat(40)}:x'></iframe>`)).why, /is a "a\?bc{17}:" address/);
});

test('a page in UTF-16, or in ISO-2022-JP, is read for frames as it is for the strip', () => {
  const wide = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<iframe srcdoc="x"></iframe>', 'utf16le')]);
  assert.match(readPage(wide).why, /srcdoc/);
  // A frame that only the reading without empty bytes sees: the careful side.
  assert.match(readPage(Buffer.from('<ifr\0ame src\0doc="x">')).why, /srcdoc/);
  // The strip outranks a frame, in whichever text it is found.
  assert.deepEqual(readPage(Buffer.from('<iframe srcdoc="x"></iframe><aside data-draft>')), { strip: true, why: 'holds a frame with a page written into it (<iframe srcdoc>), which a browser shows inside this one and the check does not read' });
});

test('reading a page for frames takes time that grows with the page', () => {
  for (const shape of ['<iframe srcdoc ', '<iframe src="&', '<object data="&#100;ata:', '<iframe src="' + ' '.repeat(50)]) {
    const started = process.hrtime.bigint();
    readPage(Buffer.from(shape.repeat(100_000)));
    readXmlFile(Buffer.from(shape.repeat(100_000)));
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    assert.ok(seconds < 3, `${JSON.stringify(shape)} repeated took ${seconds} seconds`);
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

test('a build whose page or drawing holds such a frame is not published, also as a draft for a look', async (t) => {
  const { publisher, fake, work, settings } = await setUp(t);
  const page = (await readFile(join(SAMPLE_SITE, 'about', 'index.html'), 'utf8')).replace('</main>', '<iframe title="Map" srcdoc="&lt;p&gt;A map&lt;/p&gt;"></iframe></main>');
  const framed = await finalBuild(work, 'framed', { 'about/index.html': page });
  const read = await readBuild(framed);
  assert.deepEqual(read.draftPages, []);
  assert.deepEqual(read.unread, [{ path: '/about/index.html', why: 'holds a frame with a page written into it (<iframe srcdoc>), which a browser shows inside this one and the check does not read' }]);
  const before = fake.calls.length;
  await assert.rejects(
    planPublish({ buildDir: framed, settings }),
    refused(/^Whether this build of site "sample-site" is a draft cannot be told, so nothing is planned, and a real publish would save and send nothing: \/about\/index\.html holds a frame with a page written into it \(<iframe srcdoc>\).* The generator writes no such file, no such header and no frame of that kind\./, { unknown: true }),
  );
  await assert.rejects(publisher.publish(framed), refused(/cannot be told, so nothing was saved and nothing was sent: \/about\/index\.html holds a frame/, { unknown: true }));
  await assert.rejects(publisher.publish(framed, { draftForPreview: true }), refused(/cannot be told, so nothing was saved and nothing was sent/, { unknown: true }));

  const drawn = await finalBuild(work, 'drawn', { 'assets/map.svg': '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="9" height="9"><iframe xmlns="http://www.w3.org/1999/xhtml" src="data:text/html,%3Cp%3EA%20map"/></foreignObject></svg>' });
  await assert.rejects(publisher.publish(drawn), refused(/cannot be told, so nothing was saved and nothing was sent: \/assets\/map\.svg holds a frame \(<iframe src>\) whose address is a "data:" address/, { unknown: true }));
  assert.equal(fake.calls.length, before, 'nothing was asked of Cloudflare');

  // A frame of a web address goes through, as the sample site's other pages do.
  const plain = await readBuild(await finalBuild(work, 'plain', { 'about/index.html': page.replace(/ srcdoc="[^"]*"/, ' src="https://example.invalid/map"') }));
  assert.deepEqual([plain.draftPages, plain.draftDocuments, plain.unread], [[], [], []]);
});

test('a version in the record with no word on drafts, whose copy holds such a frame, is not made live', async (t) => {
  const { publisher, fake, work, stateDir, settings } = await setUp(t);
  await publisher.publish(await finalBuild(work, 'one'));
  await publisher.publish(await finalBuild(work, 'two', { 'about/index.html': '<!doctype html><p>About, as written first.</p>' }));
  // As a record from before frames were read for would hold it: the second
  // version's page holds a frame, and the record has no word on drafts.
  const root = join(stateDir, settings.site);
  const framed = Buffer.from('<!doctype html><p>About.</p><iframe src="javascript:\'x\'"></iframe>');
  const sha256 = createHash('sha256').update(framed).digest('hex');
  await writeFile(join(root, 'blobs', sha256), framed);
  const listPath = join(root, 'builds', '2', 'files.json');
  const list = JSON.parse(await readFile(listPath, 'utf8'));
  const about = list.find((file) => file.path === '/about/index.html');
  Object.assign(about, { sha256, size: framed.length });
  await writeFile(listPath, `${JSON.stringify(list, null, 2)}\n`);
  const recordPath = join(root, 'record.json');
  const data = JSON.parse(await readFile(recordPath, 'utf8'));
  for (const version of data.versions) delete version.draft;
  await writeFile(recordPath, `${JSON.stringify(data, null, 2)}\n`);
  const before = fake.calls.length;
  await assert.rejects(publisher.makeLive(2), (error) => {
    assert.match(error.message, /^Whether version 2 of site "sample-site" is a draft cannot be told, so nothing was switched: the record has no word on it, no page of our copy carries the draft strip, and \/about\/index\.html holds a frame \(<iframe src>\) whose address is a "javascript:" address/);
    return true;
  });
  assert.equal(fake.calls.length, before, 'nothing was asked of Cloudflare');
});
