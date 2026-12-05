// The door every word passes: plain text and Markdown only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plainText, markdownText, InputError, linkTarget, pageAddress, slugify } from '../src/text.js';

const refused = (fn, hint) => assert.throws(fn, (e) => e instanceof InputError, hint);

test('plain fields take ordinary writing', () => {
  for (const ok of ['Know where your building wastes energy before you spend a penny', 'Assessors who *sell no equipment*', 'Costs under £500 & pays back in < 2 years', 'A heat pump is 3 > 1', 'Rock & roll — “quoted”', 'Question? Yes: 100% (really).', 'Temperatures of -5 °C', 'x <3 y']) {
    assert.equal(plainText(ok, 'headline'), ok);
  }
  assert.equal(plainText('  two\n lines  ', 'title'), 'two lines');
});

test('plain fields refuse markup, script and links that are not addresses', () => {
  for (const bad of [
    '<script>alert(1)</script>', 'A <b>bold</b> claim', '<img src=x onerror=alert(1)>', 'x</title><script>1</script>', '<!-- note -->', '<?php echo 1 ?>',
    '<svg/onload=alert(1)>', '< script>alert(1)</ script>'.replace('< s', '<s'), '[click](javascript:alert(1))', '[click](JaVaScRiPt:alert(1))', '[x](data:text/html,<b>)', '[x](vbscript:msgbox)',
    '![a](https://evil.example/x.png)', '<javascript:alert(1)>', '<https://example.com>'.replace('https', 'javascript'),
  ]) refused(() => plainText(bad, 'headline'), bad);
});

test('control and direction characters are refused', () => {
  for (const bad of ['a\u0000b', 'a\u0007b', 'a\u202Eb', 'a\u2028b', 'a\u2066b', '\uFEFFa', 'a\u009Bb']) refused(() => plainText(bad, 'title'), JSON.stringify(bad));
  refused(() => markdownText('safe\u0000text', 'body'));
});

test('length limits are kept', () => {
  refused(() => plainText('x'.repeat(301), 'title'));
  refused(() => plainText('short', 'description', { min: 50 }));
  refused(() => plainText(42, 'title'));
  refused(() => markdownText('x'.repeat(60001), 'body'));
});

test('Markdown takes headings, lists, links, emphasis, tables and library images', () => {
  const md = ['Opening **words** with a [link](/about/) and [another](https://example.com/a?b=1).', '', '## A heading', '', '- one', '- two with `code`', '', '1. first', '2. second', '', '> A quote', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '![The survey van](img/van-1a2b3c4d.jpg)', '', 'Write to [us](mailto:hello@larkfield.example) or [call](tel:+441134960456).'].join('\n');
  assert.equal(markdownText(md, 'body'), md);
});

test('Markdown refuses raw HTML in every place it can hide', () => {
  for (const bad of [
    'Hello <script>alert(1)</script> world',
    '<div onclick="alert(1)">x</div>',
    'An inline <img src=x onerror=alert(1)> tag',
    '- a list item with <iframe src="https://evil.example"></iframe>',
    '> quoted <style>body{display:none}</style>',
    '| a |\n|---|\n| <b>cell</b> |',
    '## Heading <span>with a tag</span>',
    '<!-- a comment -->',
    'text\n\n<details><summary>x</summary>y</details>',
    '**bold <u>and tag</u>**',
    '[a link with <b>markup</b>](/about/)',
    '<a href="javascript:alert(1)">x</a>',
    '<svg><script>alert(1)</script></svg>',
    '<math><mtext></mtext></math>',
    '<base href="https://evil.example/">',
    '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    '</main><script src=https://evil.example/x.js></script>',
    // Written so that a Markdown reader sees text and a browser would see a tag.
    'Some words.\n\n"><svg/onload=alert(1)>\n\nMore words.',
    '<img/src=x/onerror=alert(1)>',
    'a tag cut short: <script src=//evil.example/x.js',
    'a comment left open: <!-- and then the rest of the page',
    '- in a list <body/onload=alert(1)>',
    '| a |\n|---|\n| <svg/onload=alert(1)> |',
    '[x](/about/ "<b>title</b>")',
    '![a van](img/van.jpg "<script>alert(1)</script>")',
  ]) refused(() => markdownText(bad, 'body'), bad);
  // A sign that is only a sign, and an escaped bracket, are still ordinary writing.
  for (const fine of ['Costs fell where x < y and a > b.', 'Use \\<angle brackets\\> sparingly.', 'Loads of <3 for old boilers.', '5 <6 is fine, and so is a <- arrow']) assert.equal(markdownText(fine, 'body'), fine);
});

test('Markdown refuses links and images that lead where they must not', () => {
  for (const bad of [
    '[x](javascript:alert(1))', '[x](JAVASCRIPT:alert(1))', '[x]( javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD4=)', '[x](vbscript:x)', '[x](//evil.example/path)', '[x](file:///etc/passwd)',
    '[x][ref]\n\n[ref]: javascript:alert(1)', '<javascript:alert(1)>',
    '![a](https://evil.example/track.gif)', '![a](//evil.example/x.png)', '![a](data:image/svg+xml,<svg/>)', '![a](../../site.json)', '![a](javascript:alert(1))',
    '![a][ref]\n\n[ref]: https://evil.example/x.png',
  ]) refused(() => markdownText(bad, 'body'), bad);
  refused(() => markdownText('![a](img/photo.jpg)', 'lead', { images: false }));
});

test('what looks like markup inside code is still text for the reader', () => {
  // Code spans and fences are escaped by any Markdown renderer; they are words, not markup.
  const md = 'Type `<b>` to make text bold.\n\n```\n<script>alert(1)</script>\n```';
  assert.equal(markdownText(md, 'body'), md);
});

test('menu and button addresses', () => {
  for (const ok of ['/about/', '/', '/insights/some-post/', '/contact/#form', 'https://example.com/path?x=1', 'mailto:hello@larkfield.example', 'tel:+441134960456']) assert.equal(linkTarget(ok), ok);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'http://example.com/', '//evil.example', 'data:text/html,x', '/About/', '/a b/', 'https://exa mple.com', 'https://example.com/"onclick="x', '/about/?x=<script>', 'about', 'tel:+44 113 496 0456', 42]) refused(() => linkTarget(bad), String(bad));
});

test('page addresses and slugs', () => {
  assert.equal(pageAddress('spring-offer'), '/spring-offer/');
  assert.equal(pageAddress('/offers/spring/'), '/offers/spring/');
  for (const bad of ['/Spring/', '/a b/', '/../x/', '/x.html', 'https://x.example/', '/a/../b/']) refused(() => pageAddress(bad), bad);
  assert.equal(slugify('A heating time clock: an hour out!'), 'a-heating-time-clock-an-hour-out');
  assert.equal(slugify('Café «Ünïcode»'), 'cafe-unicode');
});
