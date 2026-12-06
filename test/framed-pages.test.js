// A page inside a page, opened in the installed Chromium. The go-live module
// refuses a build whose page or drawing holds a frame whose page it does not
// read (publisher/src/draft.js, framedWhy). This test serves each case of
// publisher/test/frame-cases.js to the browser with its content type, looks
// in every frame for an element with data-draft, and holds both sides to the
// table: the browser builds the strip where the table says it does, and
// wherever it builds one, the go-live module finds the strip or names a
// reason. Where Playwright is missing the test fails; SKIP_BROWSER_TESTS=1
// leaves it out on purpose (see helpers.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserTests } from './helpers.js';
import { FRAME_CASES, INNER_PAGE } from '../publisher/test/frame-cases.js';
import { readingOf, readPage, readXmlFile } from '../publisher/src/draft.js';

const { chromium, skip, need } = browserTests();
const ORIGIN = 'http://frames.test';

test('wherever Chromium builds the strip in a frame, the go-live module finds it or refuses the page', { skip }, async () => {
  need();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/inner/**`, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: INNER_PAGE }));
    // Another site's page is never fetched.
    await page.route('https://example.invalid/**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: '<p>Another site.</p>' }));
    const differ = [];
    for (const [what, body, type, expected, builds] of FRAME_CASES) {
      await page.route(`${ORIGIN}/`, (route) => route.fulfill({ status: 200, headers: { 'content-type': type }, body }));
      await page.goto(`${ORIGIN}/`).catch(() => {});
      // Frames load on their own after the page; give them a moment.
      await page.waitForTimeout(400);
      let built = false;
      for (const frame of page.frames()) {
        built ||= await frame.evaluate(() => document.querySelector('[data-draft]') !== null).catch(() => false);
      }
      await page.unroute(`${ORIGIN}/`);
      await page.goto('about:blank');
      const bytes = Buffer.from(body);
      const read = readingOf(type) === 'html' ? readPage(bytes) : readXmlFile(bytes);
      const answer = read.strip ? 'strip' : read.why ? 'why' : 'none';
      if (built !== builds) differ.push(`${what}: Chromium ${built ? 'builds' : 'builds no'} strip, and the table says otherwise`);
      if (built && answer === 'none') differ.push(`${what}: Chromium builds the strip, and the go-live module finds nothing`);
      if (answer !== expected) differ.push(`${what}: the go-live module answers ${answer}, and the table ${expected}`);
    }
    assert.deepEqual(differ, []);
  } finally {
    await browser.close();
  }
});
