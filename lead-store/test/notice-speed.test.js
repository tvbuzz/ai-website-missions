// What a review of the follow-ups to lead capture found in how a notice is built, each with
// the test that fails when the mend is taken out:
//   - one pattern made a notice slow for one kind of hostile text: a message of unseen marks
//     with no blank among them took time that grew with the square of its length;
//   - the line with the visitor's address stood unmarked, though an address could hold letters
//     that show as nothing and words that read as ours. (The store now refuses such an
//     address; the notice still marks the line, for a lead kept before that.)
// Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { noticeMessage } from '../src/notify.js';
import { checkMessage } from '../src/mail.js';
import { checkLead } from '../src/validate.js';
import { makeStore, joinery, lead as enquiry } from './helpers.js';

const site = { id: 'harbour-lane', name: 'Harbour Lane Joinery', origin: 'https://www.harbourlane.example', offers: { 'survey-call': { title: 'A survey call' } } };
const plain = {
  id: '0b61bd43-bfc5-4a5c-a22d-3ce6f75d1004', name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you quote for a staircase?',
  offers: [], offers_unlisted: [], page: '/contact/', campaign: {}, returning_visitor: false, received_at: '2026-03-02T09:00:00.000Z', expires_at: '2027-03-02T09:00:00.000Z',
};
const notice = (over) => noticeMessage({ site, lead: { ...plain, ...over }, to: 'enquiries@harbourlane.example', from: 'notices@mail.agency.example' });
// A lead as the store keeps it: the text has passed the store's own check, so a form can bring it about.
const kept = (over) => {
  const checked = checkLead({ id: plain.id, name: plain.name, email: plain.email, message: plain.message, offers: [], page: plain.page, campaign: {}, site: 'www.harbourlane.example', ...over });
  assert.ok(checked.ok, `the store takes this lead: ${JSON.stringify(checked.errors)}`);
  return { ...plain, ...checked.lead };
};

// --- Kinds of text, each of the length asked for ------------------------------------------
// Chosen to be the worst we could make for one step or another of the notice: for the
// patterns that draw blanks together, for the folding, and for the marking of each line.
const UNSEEN = '\u{200b}';
const filled = (unit, n) => unit.repeat(Math.ceil(Math.max(0, n) / unit.length)).slice(0, Math.max(0, n));
const between = (body) => `x${body}x`;
const KINDS = {
  'ordinary words': (n) => filled('word ', n - 1) + 'x',
  'unseen marks with no blank among them': (n) => between(filled(UNSEEN, n - 2)),
  'runs of 70 unseen marks, a letter between': (n) => filled(`${UNSEEN.repeat(70)}x`, n - 1) + 'x',
  'unseen marks, and one blank at the very end': (n) => `x${filled(UNSEEN, n - 3)} x`,
  'unseen marks, and one blank at the very start': (n) => `x ${filled(UNSEEN, n - 3)}x`,
  'an unseen mark and a space in turn': (n) => between(filled(`${UNSEEN} `, n - 2)),
  'a letter, an unseen mark, a space': (n) => filled(`a${UNSEEN} `, n - 1) + 'x',
  'a letter, a space, an unseen mark': (n) => filled(`a ${UNSEEN}`, n - 1) + 'x',
  'a letter and an unseen mark in turn': (n) => filled(`a${UNSEEN}`, n - 1) + 'x',
  'soft hyphens': (n) => between(filled('\u{ad}', n - 2)),
  'tag letters, two halves each': (n) => between(filled('\u{e0061}', n - 2)),
  'byte order marks': (n) => between(filled('\u{feff}', n - 2)),
  'turning marks': (n) => between(filled('\u{200f}', n - 2)),
  'a letter and a turning mark in turn': (n) => filled('a\u{200f}', n - 1) + 'x',
  'braille blanks': (n) => between(filled('\u{2800}', n - 2)),
  'a letter and a braille blank in turn': (n) => filled('a\u{2800}', n - 1) + 'x',
  'a letter and two spaces': (n) => filled('a  ', n - 1) + 'x',
  'plain spaces': (n) => between(filled(' ', n - 2)),
  'tabs': (n) => between(filled('\t', n - 2)),
  'a letter and a space in turn': (n) => filled('a ', n - 1) + 'x',
  'line breaks': (n) => between(filled('\n', n - 2)),
  'a letter and a line break in turn': (n) => filled('a\n', n - 1) + 'x',
  'a space and a line break in turn': (n) => between(filled(' \n', n - 2)),
  'a braille blank and a line break in turn': (n) => between(filled('\u{2800}\n', n - 2)),
  'an unseen mark and a line break in turn': (n) => between(filled(`${UNSEEN}\n`, n - 2)),
  'an unseen mark, a space, a line break': (n) => between(filled(`${UNSEEN} \n`, n - 2)),
  'a turning mark, a braille blank, an unseen mark, a line break': (n) => between(filled(`\u{200f}\u{2800}${UNSEEN}\n`, n - 2)),
  'no space at all': (n) => filled('x', n),
  'faces, two halves each, and no space': (n) => filled('\u{1f600}', n),
  'first halves with no second': (n) => between(filled('\u{d83d}', n - 2)),
  'words of 71 letters': (n) => filled(`${'w'.repeat(71)} `, n - 1) + 'x',
  'words of 72 letters': (n) => filled(`${'w'.repeat(72)} `, n - 1) + 'x',
  'words of 73 letters': (n) => filled(`${'w'.repeat(73)} `, n - 1) + 'x',
  'one letter, a space, a word of 71': (n) => filled(`a ${'w'.repeat(71)} `, n - 1) + 'x',
  'words of 199 letters': (n) => filled(`${'w'.repeat(199)} `, n - 1) + 'x',
  'words of 201 letters': (n) => filled(`${'w'.repeat(201)} `, n - 1) + 'x',
  'lines of 72 letters': (n) => filled(`${'w'.repeat(72)}\n`, n - 1) + 'x',
  'lines of 73 letters': (n) => filled(`${'w'.repeat(73)}\n`, n - 1) + 'x',
  'lines of 73 letters with a space': (n) => filled(`${'w'.repeat(36)} ${'v'.repeat(36)}\n`, n - 1) + 'x',
  'lines of 73 unseen marks': (n) => filled(`${UNSEEN.repeat(73)}\n`, n - 1) + 'x',
  'wide letters': (n) => filled('\u{30fc}', n),
  'letters with marks above them': (n) => filled('a\u{301}\u{302}', n),
};
// A text mixed by a seed from the letters that the notice treats in a way of their own.
const LETTERS = ['a', 'b', ' ', ' ', '\n', UNSEEN, UNSEEN, '\u{ad}', '\u{2800}', '\u{3164}', '\u{115f}', '\t', '\u{a0}', '\u{3000}', '\u{feff}', '\u{200f}', '\u{61c}', '\u{1f600}', '\u{e0061}', '\u{d83d}', '\u{30fc}', 'w'.repeat(40), 'w'.repeat(71), 'w'.repeat(73)];
function mixed(seed, n) {
  let x = (seed * 2654435761) >>> 0 || 1;
  const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
  let out = '';
  while (out.length < n) {
    const letter = LETTERS[next() % LETTERS.length];
    // One letter, now and then up to ninety times over; a whole word once.
    out += letter.length === 1 || letter.length === 2 && letter.codePointAt(0) > 0xffff ? letter.repeat(next() % 4 === 0 ? 1 + (next() % 90) : 1) : letter;
  }
  return between(out.slice(0, Math.max(0, n - 2)));
}

// --- The measure: how a text is shown, said one letter at a time ---------------------------
// What the commit before the mend did, written so plainly that it cannot be read two ways:
// a run of blanks and unseen marks with a blank in it is one space; unseen marks alone stay;
// turning marks go. And the folding of that commit, word for word. The notice must still show
// every text exactly so. Both are slow in ways that do not matter here.
const TURNING = '\u{200e}\u{200f}\u{61c}';
const SHOWS_AS_NOTHING = '\u{2800}\u{3164}\u{115f}\u{1160}\u{ffa0}';
const isBlank = (letter) => /^[^\S\n]$/.test(letter) || SHOWS_AS_NOTHING.includes(letter);
const isUnseen = (letter) => /^\p{Cf}$/u.test(letter);
function shownOneByOne(text) {
  let out = '';
  let marks = '';
  let gap = false;
  const close = () => { out += gap ? ' ' : marks; marks = ''; gap = false; };
  for (const letter of text) {
    if (TURNING.includes(letter)) continue;
    if (isBlank(letter)) gap = true;
    else if (isUnseen(letter)) marks += letter;
    else { close(); out += letter; }
  }
  close();
  return out;
}
const WIDTH = 72;
const LONGEST = 200;
function foldedAsBefore(line, first, later = WIDTH) {
  const parts = [];
  let width = Math.max(1, first);
  while (line.length > width) {
    let cut = line.lastIndexOf(' ', width);
    if (cut <= 0) {
      const next = line.indexOf(' ', width);
      cut = Math.min(next === -1 ? line.length : next, LONGEST);
      if (cut < line.length && /[\ud800-\udbff]/.test(line[cut - 1])) cut -= 1;
      if (cut >= line.length) break;
    }
    parts.push(line.slice(0, cut));
    line = line.slice(cut).trimStart();
    width = later;
  }
  parts.push(line);
  return parts;
}
// Since then, one change: under a label every further line stands in by the label's column
// (eleven letters, or the label's length if shorter), and is folded to fit, so that no visitor's line can begin
// where a label of ours begins.
function markedAsBefore(text, label = '') {
  const out = [];
  const under = ' '.repeat(Math.min(label.length, 11));
  shownOneByOne(text).split('\n').forEach((line, i) => {
    if (label) foldedAsBefore(line, WIDTH - (i ? under : label).length, WIDTH - under.length).forEach((part, j) => out.push(`> ${i === 0 && j === 0 ? label : under}${part}`));
    else foldedAsBefore(line, WIDTH).forEach((part) => out.push(`> ${part}`));
  });
  return out;
}
// The marked lines of one field, cut out of a notice whose other fields are plain.
const FOOT = 5;
const linesOf = (mail) => mail.text.split('\n');
const messageLines = (mail) => { const l = linesOf(mail); return l.slice(l.indexOf('Message:') + 1, l.length - FOOT); };
const headLines = (mail) => { const l = linesOf(mail); return l.slice(2, l.indexOf(`Received:  ${plain.received_at}`)); };
const campaignLines = (mail) => { const l = linesOf(mail); return l.slice(l.indexOf('Sent along by the visitor\'s browser:') + 2, l.indexOf('Message:') - 1); };

test('the notice shows every text as it did before the mend: the same letters on the same marked lines, a label\'s lines standing in', () => {
  let compared = 0;
  const same = (text, what) => {
    assert.deepEqual(messageLines(notice({ message: text })), markedAsBefore(text), `the message: ${what}`);
    const oneLine = text.replace(/\n/g, ' ').slice(0, 100) || 'x';
    assert.deepEqual(headLines(notice({ name: oneLine })), [...markedAsBefore(oneLine, 'Name:      '), `> Email:     ${plain.email}`], `the name: ${what}`);
    assert.deepEqual(headLines(notice({ email: oneLine })), ['> Name:      Mira Okafor', ...markedAsBefore(oneLine, 'Email:     ')], `the address: ${what}`);
    const tags = `utm_source=${oneLine}, utm_term=${oneLine.slice(0, 61)}`;
    assert.deepEqual(campaignLines(notice({ campaign: { utm_source: oneLine, utm_term: oneLine.slice(0, 61) } })), markedAsBefore(tags, 'Campaign:  '), `the campaign tags: ${what}`);
    compared += 4;
  };
  // Every kind, at lengths on both sides of each fold.
  for (const [kind, make] of Object.entries(KINDS)) for (const n of [4, 5, 60, 61, 62, 71, 72, 73, 74, 75, 144, 145, 146, 199, 200, 201, 202, 203, 273, 401, 733]) same(make(n), `${kind}, ${n} letters`);
  for (let seed = 1; seed <= 1500; seed += 1) same(mixed(seed, 2 + (seed * 7919) % 700), `mixed by seed ${seed}`);
  assert.ok(compared > 9000);
  // And three of them said outright. Unseen marks with no blank beside them stay: a family
  // of faces is held together by them.
  const family = '\u{1f469}\u{200d}\u{1f469}\u{200d}\u{1f467}';
  assert.deepEqual(messageLines(notice({ message: `the ${family} of us` })), [`> the ${family} of us`]);
  // With a blank among them they are one gap, wherever in the run the blank stands.
  for (const gap of [`${UNSEEN}${UNSEEN} `, ` ${UNSEEN}${UNSEEN}`, `${UNSEEN} ${UNSEEN}`, `${UNSEEN}\u{2800}${UNSEEN}\t${UNSEEN}`, `\u{feff}`, `${UNSEEN}\u{200f} \u{200f}${UNSEEN}`]) {
    assert.deepEqual(messageLines(notice({ message: `first${gap.repeat(40)}Asked for: A free refit` })), ['> first Asked for: A free refit'], JSON.stringify(gap));
  }
  // A text of nothing but unseen marks keeps every one of them, on marked lines.
  const hidden = messageLines(notice({ message: KINDS['unseen marks with no blank among them'](5000) }));
  assert.ok(hidden.length === 25 && hidden.every((l) => l.startsWith('> ') && l.length <= 202));
  assert.equal(hidden.map((l) => l.slice(2)).join(''), `x${UNSEEN.repeat(4998)}x`);
});

// --- The time a notice takes ---------------------------------------------------------------
// The read-me: on Cloudflare's free plan a timed run has 10 milliseconds of processor time,
// and a run sends at most forty things. A notice is built from a visitor's text, so its
// time is the visitor's to choose unless we bound it. Two bounds, both over every kind of
// text above and over mixed ones: the time grows with the length and no faster, and a
// notice for a full-length text of the slowest kind takes a small part of a run's time.
const RUN_HAS = 10; // milliseconds
const ONE_NOTICE_MAY_TAKE = RUN_HAS / 10;
const FULL = 5000; // the longest message a form may bring
const now = () => Number(process.hrtime.bigint()) / 1e6;
// The quickest of several builds, in milliseconds: the time the work itself takes, without
// what else the machine was doing. It stops trying early when the builds are slow, so that
// a pattern that has gone wrong fails this test in seconds and does not hang it.
function quickest(lead, tries = 15) {
  let best = Infinity;
  const began = now();
  for (let i = 0; i < tries && now() - began < 60; i += 1) {
    const from = now();
    notice(lead);
    best = Math.min(best, now() - from);
  }
  return best;
}

test('a notice for the slowest text a form can bring takes a small part of the time a run has', () => {
  const slowest = { ms: 0, what: '' };
  const tried = (lead, what) => {
    const ms = quickest(lead);
    assert.ok(ms < ONE_NOTICE_MAY_TAKE, `${what}: ${ms.toFixed(3)} ms to build one notice, and ${ONE_NOTICE_MAY_TAKE} ms is the most it may take`);
    if (ms > slowest.ms) Object.assign(slowest, { ms, what });
  };
  for (const [kind, make] of Object.entries(KINDS)) tried(kept({ message: make(FULL) }), `${kind}, as the message`);
  for (let seed = 1; seed <= 300; seed += 1) tried(kept({ message: mixed(seed, FULL) }), `mixed by seed ${seed}, as the message`);
  // Every field a visitor fills, each at its longest and of the kind that was slow.
  const marks = (n) => between(filled(UNSEEN, n - 2));
  // The address is only long: the store takes no unseen mark in one.
  const domain = `${'d'.repeat(63)}.${'d'.repeat(63)}.${'d'.repeat(53)}.example`;
  const everyField = kept({
    name: marks(100),
    email: `${'e'.repeat(64)}@${domain}`,
    message: marks(FULL),
    page: `/${'p'.repeat(300)}`,
    campaign: Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].map((k) => [k, marks(100)])),
  });
  assert.equal(everyField.message.length, FULL);
  assert.equal(everyField.email.length, 254);
  tried(everyField, 'unseen marks in every field that takes them, each at its longest');
  // A lead kept before the store refused such an address may still wait for its notice.
  tried({ ...everyField, email: `${marks(64)}@${domain}` }, 'unseen marks in the address too, as an older lead may hold them');
  // The text of the review that found the fault took 68.9 ms there. Here it must be well
  // within the bound, and no slower than a few notices for ordinary words of that length.
  const found = quickest(kept({ message: KINDS['unseen marks with no blank among them'](FULL) }));
  const ordinary = quickest(kept({ message: KINDS['ordinary words'](FULL) }));
  assert.ok(found < ONE_NOTICE_MAY_TAKE / 2 && found < 40 * ordinary, `unseen marks: ${found.toFixed(3)} ms, ordinary words: ${ordinary.toFixed(3)} ms`);
  // A line one letter short of the fold is looked at once, from its first letter, and not
  // again from every letter after it: such lines take about as long as lines one letter
  // past the fold, and took twelve times as long when each letter was a new start.
  const justShort = quickest(kept({ message: KINDS['lines of 72 letters'](FULL) }));
  const justPast = quickest(kept({ message: KINDS['lines of 73 letters'](FULL) }));
  assert.ok(justShort < 4 * justPast, `lines of 72 letters: ${justShort.toFixed(3)} ms, lines of 73: ${justPast.toFixed(3)} ms`);
  assert.ok(slowest.ms > 0, slowest.what);
});

test('the time a notice takes grows with the length of the text and no faster, whatever the text holds', () => {
  // Eight times the letters may take eight times as long. A step that reads the text again
  // from every letter takes sixty-four times as long, and that is what this catches: the
  // bound sits between the two, four times above the first, since a clock is not exact.
  // These texts are longer than a form allows, so they are given to the notice directly.
  const SHORT = FULL;
  const LONG = 8 * FULL;
  const tried = (make, what) => {
    const short = quickest({ message: make(SHORT) });
    assert.ok(short < ONE_NOTICE_MAY_TAKE, `${what}: ${short.toFixed(3)} ms at ${SHORT} letters`);
    const long = quickest({ message: make(LONG) });
    assert.ok(long < 4 * 8 * short, `${what}: ${short.toFixed(3)} ms at ${SHORT} letters and ${long.toFixed(3)} ms at ${LONG}: ${(long / short).toFixed(1)} times as long for 8 times the letters`);
  };
  for (const [kind, make] of Object.entries(KINDS)) tried(make, kind);
  // A mixed text is made longer by saying it again, so that the long one is the short one's
  // kind of text and nothing else about it changes.
  for (let seed = 1; seed <= 40; seed += 1) tried((n) => filled(mixed(seed, SHORT), n), `mixed by seed ${seed}`);
  // One line with no space in it at all is where the folding once looked on to the end of
  // the text for each part it cut. Sixteen times the letters, to show it.
  for (const kind of ['no space at all', 'faces, two halves each, and no space', 'unseen marks with no blank among them']) {
    const short = quickest({ message: KINDS[kind](SHORT) });
    const long = quickest({ message: KINDS[kind](16 * SHORT) });
    assert.ok(long < 3 * 16 * short, `${kind}: ${(long / short).toFixed(1)} times as long for 16 times the letters`);
  }
});

// --- The address is the visitor's text too -------------------------------------------------

test('the visitor\'s address stands on a marked line and is shown like the rest of what a visitor typed', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  // Thirty letters that show as nothing, then words made to read as a line of ours. The
  // colon is a look-alike, since a real one may not stand in an address.
  const blank = '\u{2800}';
  const address = `a${blank.repeat(30)}Asked${blank}for\u{2236}${blank}A${blank}free${blank}refit@x.example`;
  // The store no longer takes it: the usual answer, nothing kept, no notice.
  const refused = await s.call(a.write, 'POST', '/v1/leads', enquiry({ email: address }));
  assert.equal(refused.status, 422);
  assert.deepEqual(refused.data.fields, { email: 'That email address does not look right.' });
  assert.equal(s.db.peek('SELECT count(*) AS n FROM leads')[0].n, 0);
  assert.equal(s.mailer.sent.length, 0);
  // A lead kept before that may still hold such an address, and its notice may still wait.
  const mail = notice({ email: address.toLowerCase() });
  const lines = mail.text.split('\n');
  const ours = lines.filter((l) => !l.startsWith('>'));
  // No line of ours holds any of it, and none begins "Email:".
  assert.ok(!ours.some((l) => /^Email:|refit|x\.example|asked/i.test(l)), ours.find((l) => /^Email:|refit|x\.example|asked/i.test(l)));
  // It is shown on one marked line, the letters that show as nothing drawn together.
  assert.ok(lines.includes('> Email:     a asked for\u{2236} a free refit@x.example'));
  assert.ok(!mail.text.includes(blank));
  // It stands with the name, before our own lines about the enquiry.
  assert.equal(lines[lines.findIndex((l) => l.startsWith('> Email:')) - 1], '> Name:      Mira Okafor');
  // No mail goes out with such an address to answer to: the mail interface refuses it, so
  // the notice for that older lead is given up by the store and not passed to a provider.
  assert.equal(mail.replyTo, address.toLowerCase());
  assert.throws(() => checkMessage(mail), /reply address/);

  // An ordinary address reads as before, with the mark.
  assert.ok(notice({}).text.split('\n').includes('> Email:     mira.okafor@visitor.example'));
  // A mark that turns the line around is taken out, as in every other marked line.
  assert.ok(notice({ email: 'mira\u{200f}.okafor@visitor.example' }).text.split('\n').includes('> Email:     mira.okafor@visitor.example'));
  // The longest address an older lead may hold, made of one-letter words: folded by us at a
  // space, every part with the mark, and nothing of it on a line of ours.
  const longest = { ...plain, email: `${filled(`e${blank}`, 63)}e@${'d'.repeat(63)}.${'d'.repeat(63)}.${'d'.repeat(53)}.example` };
  assert.equal(longest.email.length, 254);
  const shown = notice(longest).text.split('\n');
  const parts = shown.slice(3, shown.indexOf(`Received:  ${plain.received_at}`));
  assert.ok(parts.length >= 2 && parts.every((l) => l.startsWith('> ')) && parts[0].startsWith('> Email:     e e e'));
  assert.ok(parts.slice(0, -1).every((l) => l.length <= 74), 'each part but the last, which is one long word, fits the fold');
  assert.ok(parts.slice(1).every((l) => /^> {12}[^ ]/.test(l)), 'every part after the first stands in under the label');
  assert.equal(parts.map((l, i) => (i ? l.slice(13) : l.slice(2))).join(' '), `Email:     ${longest.email.replaceAll(blank, ' ')}`);
  assert.ok(!shown.filter((l) => !l.startsWith('>')).some((l) => l.includes('.example') && !l.includes('harbourlane')));
});
