// The door every word passes: plain text and Markdown only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from 'marked';
import { plainText, markdownText, markdownFits, InputError, linkTarget, pageAddress, slugify, shapeOf, setTextLimits } from '../src/text.js';
import { LIMITS } from '../src/limits.js';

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

// A link or an image named once is built in full wherever its label stands.
// What counts is the sum of addresses and titles over every place of use.
test('the addresses and titles of links and images are counted at every place they are used', () => {
  const named = (uses, address, title = '') => `${Array(uses).fill('[x]').join(' ')}\n\n[x]: ${address}${title ? ` "${title}"` : ''}`;
  const address = `https://example.com/${'a'.repeat(100 - 'https://example.com/'.length)}`;
  // 600 places of 100 characters come to exactly the limit; one more is over it.
  assert.equal(markdownText(named(600, address), 'body'), named(600, address));
  refused(() => markdownText(named(601, address), 'body'));
  // A title counts like an address, and so does every way of using the label.
  refused(() => markdownText(named(601, 'https://example.com/', 'a'.repeat(80)), 'body'));
  for (const use of ['[words][x] ', '[x][] ', '![a van][x] ']) refused(() => markdownText(`${use.repeat(601)}\n\n[x]: ${use.startsWith('!') ? `img/${'a'.repeat(92)}.jpg` : address}`, 'body'), use);
  // A link written out where it stands is part of the text's own length, so the
  // longest such text still passes; and honest writing is far from the limit.
  assert.ok(markdownText(`[a](https://example.com/${'a'.repeat(30000)}) [b](https://example.com/${'b'.repeat(29000)})`, 'body'));
  assert.ok(markdownText(`${'Read [the guide][g] and [our prices](/prices/) first. '.repeat(200)}\n\n[g]: https://example.com/guide "A guide"`, 'body'));
  assert.throws(() => markdownText(named(601, address), 'body'), /"body" has links and images whose addresses and titles, counted at every place they are used, come to more than 60000 characters/);
  // The same two limits, for a text that the server rewrote itself.
  assert.equal(markdownFits(named(600, address), 'The text of /about/'), undefined);
  assert.throws(() => markdownFits(named(601, address), 'The text of /about/'), /The text of \/about\/ would have links and images whose addresses/);
  assert.throws(() => markdownFits('x'.repeat(60001), 'The text of /about/'), /The text of \/about\/ would be 60001 characters long; the most it can be is 60000/);
});

// The two shapes that cost far more than their length, refused before the
// Markdown library reads the text. Every row of a table is filled up to the
// width of its first line; a wide first line over many short rows was read
// into millions of cells from a few thousand characters.
const wideTable = (columns, rows) => `${'|a'.repeat(columns)}\n${'|-'.repeat(columns)}\n${'|x\n'.repeat(rows)}`;
const withLimits = (limits, fn) => { setTextLimits(limits); try { fn(); } finally { setTextLimits({ tableCells: LIMITS['table-cells'].is, nesting: LIMITS.nesting.is }); } };

test('a table\'s columns times rows are bounded before the library reads the text', () => {
  const big = wideTable(2000, 2000);
  assert.ok(big.length < 20000, 'the text itself is short');
  const started = Date.now();
  assert.throws(() => markdownText(big, 'body'), (e) => e instanceof InputError && /^"body" has a table, or tables, of more than 10000 cells in all \(columns times rows, counted from line 2 on\)\./.test(e.message));
  assert.throws(() => markdownFits(big, 'The text of /about/'), (e) => e instanceof InputError && /^The text of \/about\/ would have a table, or tables, of more than 10000 cells/.test(e.message));
  assert.ok(Date.now() - started < 1000, `the refusal took ${Date.now() - started} ms: the library read the text first`);
  // Ordinary tables are taken: a wide one, a long one, several in one text, one in a quote, one in a list,
  // and one written with a line of dashes under every row, which is counted as twice its rows and not as their square.
  const ruled = (columns, rows) => `${'| a '.repeat(columns)}|\n${`${'|---'.repeat(columns)}|\n${'| x '.repeat(columns)}|\n`.repeat(rows)}`;
  for (const ok of [wideTable(12, 40), wideTable(3, 2000), `${wideTable(6, 30)}\n\n${wideTable(6, 30)}\n\n${wideTable(4, 100)}`, wideTable(5, 10).replace(/^/gm, '> '), `- A list\n\n  ${wideTable(4, 6).replace(/\n/g, '\n  ')}`, ruled(5, 60), ruled(10, 200)]) assert.equal(markdownText(ok, 'body'), ok.trim());
  assert.equal(shapeOf(ruled(5, 60)).tableCells, 5 * 120);
  // The count is columns times rows, the first line included, over all tables of the text.
  withLimits({ tableCells: 100 }, () => {
    assert.equal(shapeOf(wideTable(10, 9)).tableCells, 100);
    markdownText(wideTable(10, 9), 'body');
    refused(() => markdownText(wideTable(10, 10), 'body'), 'one row more');
    refused(() => markdownText(`${wideTable(10, 4)}\n\n${wideTable(10, 5)}`, 'body'), 'two tables that pass the bound together');
    refused(() => markdownText(wideTable(10, 10).replace(/^/gm, '> > '), 'body'), 'inside a quote');
    refused(() => markdownText(`1. One\n   ${wideTable(10, 10).replace(/\n/g, '\n   ')}`, 'body'), 'inside a list');
    refused(() => markdownText(`a|b|c|d|e\n:-|-|:-:|-|-:\n${'x\n'.repeat(20)}`, 'body'), 'without bars at the ends');
    // A narrow line of dashes among a wide table's rows is one of its rows: the rows below it are as wide as the table.
    refused(() => markdownText(`${wideTable(10, 4)}|-|\n${'|x\n'.repeat(5)}`, 'body'), 'a line of dashes among the rows');
    markdownText(`${wideTable(10, 4)}|-|\n${'|x\n'.repeat(4)}`, 'body');
  });
});

// A quote inside a quote, a thousand deep on one line: the library reads the
// rest of the text again for every level.
test('how deep one line nests is bounded before the library reads the text', () => {
  const deep = `${'>'.repeat(1000)} ${'words '.repeat(2000)}`;
  const started = Date.now();
  assert.throws(() => markdownText(deep, 'body'), (e) => e instanceof InputError && /^"body" has line 1 nested 1000 levels deep, counting its quote marks \(>\), its list marks and its indentation; the most is 32\./.test(e.message));
  assert.ok(Date.now() - started < 1000, `the refusal took ${Date.now() - started} ms: the library read the text first`);
  for (const bad of [`${'> '.repeat(33)}x`, `${'- '.repeat(33)}x`, `${'1. '.repeat(33)}x`, `${'> - '.repeat(17)}x`, `intro\n\n${'\t'.repeat(17)}- x`, `intro\n\n${' '.repeat(64)}- x`, `ok\n\n${'>'.repeat(40)}`, `> - a list in a quote\n>${' '.repeat(66)}- and what could be a step of it, far in`]) refused(() => markdownText(bad, 'body'), JSON.stringify(bad.slice(0, 40)));
  // The count reads a line once, however many marks it has: a line of nothing
  // but list marks is as cheap to refuse as any other.
  for (const marks of ['- ', '* ', '+ ', '> ', '1. ', '- * ']) {
    const long = `intro\n\n${marks.repeat(Math.floor(58000 / marks.length))}x`;
    const began = Date.now();
    refused(() => markdownText(long, 'body'), `a line of "${marks}" marks`);
    assert.ok(Date.now() - began < 500, `a line of "${marks}" marks took ${Date.now() - began} ms to count`);
  }
  // Ordinary writing is taken: quotes and lists some levels deep, rules across the page, long lists.
  const steps = (n) => Array.from({ length: n }, (_, i) => `${'  '.repeat(i)}- level ${i + 1}`).join('\n');
  for (const ok of [`${'> '.repeat(32)}x`, steps(32), '> - A list in a quote\n>   - and a list in that\n>     1. with a numbered step', `Above\n\n${'- '.repeat(60).trim()}\n\nBelow`, `Above\n\n${'* '.repeat(60).trim()}\n\nBelow`, '- one\n'.repeat(3000), '5 - 3 = 2 and 1. is not a list here', `${' '.repeat(80)}far to the right, and no list`,
    // Wide space behind a mark opens nothing: the side of a box drawn with stars, a date set to the right in a quote, a line of a comparison.
    `A box:\n\n *${' '.repeat(68)}*\n * Words in the box${' '.repeat(51)}*`, `>${' '.repeat(65)}12 March\n> Dear reader`, `- ${' '.repeat(64)}taken out\n+ ${' '.repeat(64)}put in`]) assert.equal(markdownText(ok, 'body'), ok.trim());
  refused(() => markdownText(steps(33), 'body'), 'a list that goes one step deeper with every line');
  withLimits({ nesting: 3 }, () => {
    markdownText('> > > x', 'body');
    refused(() => markdownText('> > > > x', 'body'));
    assert.throws(() => markdownFits('- - - - x', 'The text of /about/'), (e) => e instanceof InputError && /^The text of \/about\/ would have line 1 nested 4 levels deep/.test(e.message));
  });
});

// Neither count may be less than what the library makes of the same text, or
// a text could pass the bound and still be read into more. Lines and tables
// put together at random, always the same ones, are read both ways.
test('the two counts are never below what the Markdown library makes: of one line\'s nesting, and of a table\'s cells', () => {
  const lexer = new Marked({ gfm: true });
  let seed = 7;
  const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  const pick = (list) => list[rnd(list.length)];
  const made = (tokens) => {
    let cells = 0;
    const depth = (list) => (list || []).reduce((most, t) => {
      if (t.type === 'table') cells += t.header.length * (t.rows.length + 1);
      return Math.max(most, (t.type === 'blockquote' || t.type === 'list' ? 1 : 0) + Math.max(depth(t.tokens), depth(t.items)));
    }, 0);
    const nesting = depth(tokens);
    return { nesting, tableCells: cells };
  };
  const PARTS = ['>', '> ', '- ', '* ', '+ ', '1. ', '2) ', '10. ', ' ', '  ', '   ', '    ', '     ', '\t', ' \t', '-', '*', '_', '- - -', '* * *', '>  ', '>    ', '>     ', '-   ', '-    ', '-     ', '1.    ', '1.     ', '-\t', '>\t', 'a', 'a ', '|', '-|-', '#'];
  let deepest = 0;
  for (let k = 0; k < 6000; k++) {
    let line = '';
    for (let i = 0, n = 1 + rnd(14); i < n; i++) line += pick(PARTS);
    line = (line + (rnd(3) ? 'x' : '')).replace(/[ \t]+$/, '');
    const is = made(lexer.lexer(line)).nesting;
    deepest = Math.max(deepest, is);
    assert.ok(shapeOf(line).nesting >= is, `${JSON.stringify(line)} nests ${is} deep and was counted as ${shapeOf(line).nesting}`);
  }
  assert.ok(deepest >= 8, 'the lines of this test nest too little to show anything');
  let largest = 0;
  // Tables: one or more before an empty line, lines of dashes among the rows, rows of any width.
  for (let k = 0; k < 1500; k++) {
    const before = pick(['', '', '> ', '  ', '> > ', '- ', '1. ']), below = before.replace(/[-0-9.]/g, ' ');
    const cell = () => pick(['a', '', 'bb', ' c ', '\\|', '`x`', '-', ':-']);
    const row = (n, ends) => (ends ? '|' : '') + Array.from({ length: n }, cell).join('|') + (ends ? '|' : '');
    const dashes = (n, ends) => (ends ? '|' : '') + Array.from({ length: n }, () => pick(['-', '--', ':-', '-:', ':-:', ' - '])).join('|') + (ends ? '|' : '');
    const lines = [];
    if (rnd(4) === 0) lines.push(pick(['text', '', '# h']));
    for (let tables = 1 + rnd(3); tables > 0; tables--) {
      const columns = 1 + rnd(8), bars = rnd(2) === 0;
      lines.push((lines.length ? below : before) + row(columns, bars), below + dashes(columns, bars));
      for (let r = rnd(10); r > 0; r--) lines.push(below + pick([row(pick([1, columns, columns + 2, 1 + rnd(columns)]), rnd(2) === 0), dashes(pick([1, columns, columns + 3, 1 + rnd(12)]), rnd(2) === 0)]));
      if (tables > 1) lines.push(pick(['# h', '', 'text', '---', '> q', '```', `${below}    code`, '<!-- -->']));
    }
    if (rnd(3) === 0) lines.push(pick(['', 'text', '> q', '# h']));
    const text = lines.join('\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
    const is = made(lexer.lexer(text)).tableCells;
    largest = Math.max(largest, is);
    assert.ok(shapeOf(text).tableCells >= is, `${JSON.stringify(text)} has ${is} cells and was counted as ${shapeOf(text).tableCells}`);
  }
  assert.ok(largest >= 40, 'the tables of this test are too small to show anything');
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
