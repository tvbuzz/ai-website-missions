// What nobody has confirmed yet, and the one place where a build is held to it.
//
// A fact waits while the brief or the settings say so: a line of the brief's proof whose
// may_show is not "yes", a person the settings mark to_confirm, an entry of the settings'
// own list (unconfirmed). A template that takes such a fact by its name (proof: p7) can
// leave it out or mark it. But the same fact can be typed: into a page's text, a headline,
// a description, an offer's one-liner, the company's own line. No template knows that.
//
// So the rule is kept at the build's exit, on what was written and not on how it came to
// be written. Every page, every feed and every other file of words the build is about to
// write is read as a reader or a program reads it (its text, the words in its attributes,
// the strings of its schema data), and looked through for each fact that waits.
//   - A build to publish stops on any find. No mark counts there, whoever wrote it: a page,
//     a feed or a picture that says "to confirm" would say it to every visitor.
//   - A draft marks each find "to confirm" where it stands, and says where it could not.
//   - What the brief says may not be shown at all stops every build.
// A block, a field or a file that is added later is read like the rest: nothing has to be
// registered here for it. What is left out of the reading is named below, each with its
// reason (addresses, pictures made of pixels).
//
// A date is read as a date. The build writes one from a page's own "date" or "updated" line,
// into a time element, the schema data, the head and the feeds, and an honest one must never
// stop a build: so the year of a date is no figure, and a date is held only against the dates
// that wait (see "Dates" below).
import { S } from './strings.js';
import { fromRunStarts } from './util.js';

// The words that mark a find in a place that takes no element: an attribute, a line, a string.
export const MARK = ` (${S.toConfirm})`;
// The same text without that mark, for a rule that measures a text's length.
export const unmarked = (t) => (typeof t === 'string' && t.endsWith(MARK) ? t.slice(0, -MARK.length) : t);

// --- Reading text ---------------------------------------------------------------------

const letterOrDigit = (c) => {
  const n = c.charCodeAt(0);
  if (n < 128) return (n > 47 && n < 58) || (n > 96 && n < 123);
  return /[\p{L}\p{N}]/u.test(c);
};

// Text folded for comparing: small letters without accents, and every run of anything else
// as one space, with a space at each end. `at[i]` is where in the text the folded
// character i came from, so that a find can be shown, and marked, where it stands.
// The folded text is gathered in a list and joined once, and whether it ends in a space is kept
// aside: asked of a string still being added to, endsWith() copied the whole of it each time, so a
// long text of short words ("1 1 1 …" in an article's code box) was read in time that grew with
// the square of its length.
export function fold(text) {
  const out = [' '];
  let spaced = true;
  const at = [0];
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    // A soft hyphen or a character of no width splits no word.
    if (/[\u00AD\u200B-\u200D\u2060\uFEFF]/.test(ch)) { i += ch.length; continue; }
    const plain = ch.charCodeAt(0) < 128 ? ch.toLowerCase() : ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (const c of plain) {
      if (letterOrDigit(c)) { out.push(c); spaced = false; at.push(i); } else if (!spaced) { out.push(' '); spaced = true; at.push(i); }
    }
    i += ch.length;
  }
  if (!spaced) { out.push(' '); at.push(text.length); }
  return { s: out.join(''), at };
}
export const folded = (t) => fold(String(t ?? '')).s.trim();

// A number as a reader would say it: "2,400", "35", "17%", "$5", "1.5m", "16x", "3 times".
// Not a part of a word or a code ("Q4", "480w", "v2"), nor a year cut short ("'24"): those
// are names, and a name is looked for as words. What follows or precedes the digits and
// says what they count in (a currency sign, a percent sign, "x", "k", "m", "bn", "times",
// "-fold") is the number's unit. Thousands are the same number however they are grouped
// ("2,400", "2.400", "2 400" with a space that does not break), and so is an ordinal ("400th").
const NUMBER = /(?<![\p{L}\p{N}.,'’])([£$€])?(\d{1,3}(?:[\u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d(?:[\d.,]*\d)?)(?:st|nd|rd|th)?(?:\s?(%)|\s(percent|per cent)(?!\p{L})|(x|×|k|m|bn)(?![\p{L}\p{N}])|[\s-](times|fold)(?!\p{L}))?(?![\p{L}\p{N}])/giu;
// A figure that counts time says in what ("30+ years", "30 minutes", "a 30-minute call"): the
// time word that follows it is its `per`. Two figures are the same fact only with the same time
// word, or where one of them has none: "30 minutes" says nothing of "30+ years", while "30+" and
// "30 years" still may.
const TIME = /^\+?[\s\u00a0-]*(?:more\s+|full\s+)?(years?|yrs?|months?|weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)(?![\p{L}\p{N}])/iu;
const TIME_NAMES = { yr: 'year', hr: 'hour', min: 'minute', sec: 'second' };
const timeAfter = (rest) => {
  const m = TIME.exec(rest);
  if (!m) return null;
  const w = m[1].toLowerCase().replace(/s$/, '');
  return TIME_NAMES[w] || w;
};
const numberOf = (m) => {
  const end = m.index + m[0].length;
  const per = m.input === undefined ? null : timeAfter(m.input.slice(end, end + 24));
  return { core: m[2].replace(/[,.\u00a0\u202f](?=\d{3}(?!\d))/g, ''), unit: Boolean(m[1] || m[3] || m[4] || m[5] || m[6]), ...(per ? { per } : {}), words: m[0], end };
};
// Whether a figure written in a text can be the figure that waits: with its unit where the
// waiting one has one, and with the same time word where both have one.
const sameFigure = (waits, written) => (!waits.unit || written.unit) && !(waits.per && written.per && waits.per !== written.per);
export const numbersOf = (text) => [...String(text ?? '').matchAll(NUMBER)].map(numberOf);
// A number is told apart from chance when it has two digits or more, or carries its unit
// ("6%", "$5"). A bare "3" or "7" is in too many sentences to mean one fact.
const telling = (n) => n.core.replace(/\D/g, '').length >= 2 || n.unit;
// "24/7" says "always", and counts nothing.
export const IDIOM = /(?<![\p{L}\p{N}])24\/7(?![\p{L}\p{N}])/g;

// What is an address or a moment and not a statement, by its form: left out of the reading
// for words and figures wherever it stands. The build writes these itself (links, the time a
// page changed). A moment is still read as a date: see "Dates".
const ADDRESSES = [
  /\b(?:https?:\/\/|mailto:|tel:)[^\s"'<>]+/gi,
  // Read from where a run of such characters starts: tried from each character of a long run
  // with no address in it (an article's code box), it read the rest of the run each time.
  fromRunStarts(String.raw`[^\s"'<>@()]+@[^\s"'<>@()]+\.[a-z]{2,}`, 'gi', String.raw`[^\s"'<>@()]`),
  /(?<![\p{L}\p{N}])\+\d[\d ().-]{6,}\d/gu, // a telephone number in its international form
];
const SHAPES = [
  ...ADDRESSES,
  IDIOM,
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
  /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}(?::\d{2})? (?:[+-]\d{4}|GMT|UTC)/g,
];
// Blanked, never cut: every find keeps its place in the text.
const blank = (t, shapes = SHAPES) => shapes.reduce((s, re) => s.replace(re, (m) => ' '.repeat(m.length)), t);
const ENTITY = [/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi];

// --- Dates ----------------------------------------------------------------------------

// A date as it is written: "2026-05-04", with its time or without; "4 May 2026", "4th of May
// 2026", "May 4, 2026"; and a month, "May 2026". The months' names are English, like all this
// file knows of a language; a time element, the schema data and the feeds carry a date in its
// ISO form whatever the site's language. A date in figures alone ("04/05/2026") is not read:
// it does not say which is the day. Nor is a date that is part of an address or of a file's
// name ("/2026-05-04-opening/"): an address says nothing, here as everywhere.
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE = new RegExp([
  String.raw`(?<![\p{L}\p{N}/_-])(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\p{L}\p{N}/_]|[.-][\p{L}\p{N}])`,
  String.raw`(?<![\p{L}\p{N}])(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+${MONTH}\.?,?\s+(\d{4})(?![\p{L}\p{N}])`,
  String.raw`(?<![\p{L}\p{N}])${MONTH}\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?![\p{L}\p{N}])`,
  String.raw`(?<![\p{L}\p{N}])${MONTH}\.?,?\s+(\d{4})(?![\p{L}\p{N}])`,
].join('|'), 'giu');
const monthOf = (name) => 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(name.slice(0, 3).toLowerCase()) / 3 + 1;
// Each date in a text: its year, its month and, where it names one, its day; the words; where they end.
export function datesOf(text) {
  const t = String(text ?? '');
  if (!/\d{4}/.test(t)) return [];
  const out = [];
  for (const m of t.matchAll(DATE)) {
    const [y, mo, d] = m[1] ? [m[1], Number(m[2]), m[3]] : m[4] ? [m[6], monthOf(m[5]), m[4]] : m[7] ? [m[9], monthOf(m[7]), m[8]] : [m[11], monthOf(m[10]), null];
    if (mo < 1 || mo > 12 || (d !== null && (Number(d) < 1 || Number(d) > 31))) continue;
    out.push({ y: Number(y), m: mo, d: d === null ? null : Number(d), words: m[0], end: m.index + m[0].length });
  }
  return out;
}
// A value that is one date and nothing else: a date line of the schema data, a time element's
// own date, a word of the settings' list. Here a month may be written "2026-05" as well.
const dateAlone = (value) => {
  const t = String(value ?? '').trim();
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(t);
  if (month) return { y: Number(month[1]), m: Number(month[2]), d: null, words: t, end: t.length };
  const found = datesOf(t);
  return found.length === 1 && found[0].words.length === t.length ? found[0] : null;
};
const dayKey = (d) => `${d.y}-${d.m}-${d.d}`;
// A date that waits and a date that is written are the same date when they name the same day,
// or when one of them names only the month and the other lies in it. A year alone is never
// held against a date: every date of that year would be a find.
// A day that waits is not held against its month written alone where a confirmed line of the
// brief names that month (month: false): "Member since May 2017" is confirmed, whatever day
// of that May another line still waits for.
const sameDate = (waits, written) => waits.y === written.y && waits.m === written.m && (waits.d === null || (written.d === null && waits.month !== false) || waits.d === written.d);

// --- What waits -----------------------------------------------------------------------

// The intake writes a quotation as one text: the words in quotation marks, then who said them.
const quoteParts = (text) => {
  const m = /^\s*["“«]([\s\S]+)["”»]\s*[,;:–—-]?\s*([^"“”«»]*)$/.exec(String(text));
  return m ? { words: m[1].trim(), signer: m[2].trim() } : { words: String(text).trim(), signer: '' };
};
const NAMES = new Set(['client_name', 'partner']);
const wordsOf = (t) => folded(t).split(' ').filter(Boolean);
// The names a line of names holds. The intake writes one as the name and then what it is
// ("Example Ltd, a firm of surveyors", "Example Ltd (their Leeds office)"), or as a list after
// a colon ("Clients who agreed: Example Ltd, Sample & Sons."). A name starts with a capital
// or a digit: the rest of such a line is description.
const namesIn = (text) => {
  const t = String(text);
  const parts = [t.split(/\s*[,(:;]\s*/)[0]];
  const colon = t.indexOf(': ');
  if (colon > 0) parts.push(...t.slice(colon + 2).replace(/[.\s]+$/, '').split(/\s*(?:[,;]|\sand\s)\s*/));
  return parts.map((x) => x.trim()).filter((x) => x.length > 1 && /^[\p{Lu}\p{N}]/u.test(x));
};
// Words a line quotes: a customer's sentence, a headline from the press.
const QUOTED = /["“«]([^"“”«»]+)["”»]/g;

// One entry of the settings' list, as words to look for, figures to look for and dates to look for.
function typed(words) {
  const phrases = [], numbers = [], dates = [];
  for (const w of words) {
    const n = numbersOf(w);
    // A figure typed with its unit ("47%") is looked for with it: a bare "47" elsewhere is then another matter.
    if (n.length === 1 && n[0].words.trim() === String(w).trim()) numbers.push({ core: n[0].core, unit: n[0].unit });
    else phrases.push(w);
    // A word that is a date and nothing else ("April 2018", "2018-04-01") says that this date
    // waits, wherever the build writes it as a date. It is still looked for as words too.
    const d = dateAlone(w);
    if (d) dates.push({ y: d.y, m: d.m, d: d.d, text: String(w).trim() });
  }
  return { phrases, numbers, dates };
}

// Every fact that waits, each with what gives it away in a text.
//   brief's proof line, not "yes":  its own words; the figures in it that no confirmed line
//     also holds; each client's or partner's name it holds, without what describes it; a case
//     study's name (the words before its colon); the words it quotes, and who signed a quotation.
//   site.json, unconfirmed:         other words for such a line (proof: p1), or a fact of
//     its own (id). With "instead": true the words are looked for in place of what the
//     build takes from the line itself: the way out when a figure such as "16" or a name
//     such as "Harvest" is found in sentences that say something else. A fact of its own
//     waits by each of its words, bar a figure that a confirmed line also gives.
//   site.json, a person to_confirm: the person's name.
// And the dates that wait, which are held against every date the build writes (a time
// element, the schema data, the head, the feeds):
//   site.json, unconfirmed:         a word that is a date and nothing else, to the day or to
//     the month ("2018-04-01", "1 April 2018", "April 2018", "2018-04").
//   brief's proof line, not "yes":  a date the line gives to the day, unless a confirmed line
//     gives the same day. A month the line names is looked for as words and as a year, like
//     any other figure, but is held against no date of the build's: "420 clients as of May
//     2026" would mark, or stop, every page that was updated in that month.
export function waitingFacts(brief, settings = {}) {
  const problems = [], notes = [], facts = [];
  const extra = settings.unconfirmed || [];
  const ids = new Set();
  extra.forEach((e, i) => {
    const at = `site.json: unconfirmed, item ${i + 1}`;
    if (!e.proof === !e.id) problems.push(`${at}: give either "proof" (the id of a line of the brief's proof that these words also say) or "id" (a name for a fact of its own), and not both`);
    if (e.proof && !brief.proof.some((p) => p.id === e.proof)) problems.push(`${at}: the brief has no proof line "${e.proof}" (it has: ${brief.proof.map((p) => p.id).join(', ') || 'none'})`);
    if (e.id && ids.has(e.id)) problems.push(`${at}: the name "${e.id}" is used twice`);
    if (e.id) ids.add(e.id);
    if (e.instead && !e.proof) problems.push(`${at}: "instead" belongs to an entry that names a proof line: it replaces what the build takes from that line`);
    if (e.field && !e.id) problems.push(`${at}: "field" belongs to an entry that names a fact of its own (id): it says where in the brief that fact stands`);
    for (const w of e.words) if (folded(w).length < 2) problems.push(`${at}: "${w}" has no letters or digits to look for`);
  });
  if (problems.length) return { facts, problems, notes };

  const sure = new Set(brief.proof.filter((p) => p.may_show === 'yes').flatMap((p) => numbersOf(p.text).map((n) => n.core)));
  const sureDays = new Set(brief.proof.filter((p) => p.may_show === 'yes').flatMap((p) => datesOf(p.text).filter((d) => d.d !== null).map(dayKey)));
  const sureMonths = new Set(brief.proof.filter((p) => p.may_show === 'yes').flatMap((p) => datesOf(p.text).map((d) => `${d.y}-${d.m}`)));
  const shielded = (dates) => dates.map((d) => (d.d !== null && sureMonths.has(`${d.y}-${d.m}`) ? { ...d, month: false } : d));
  for (const p of brief.proof) {
    if (p.may_show === 'yes') continue;
    const own = extra.filter((e) => e.proof === p.id);
    const given = typed(own.flatMap((e) => e.words));
    const narrowed = own.some((e) => e.instead === true);
    const phrases = new Set(given.phrases);
    let numbers = given.numbers;
    let dates = given.dates;
    if (!narrowed) {
      phrases.add(p.text);
      if (p.type === 'case_study' && p.text.indexOf(': ') > 0) phrases.add(p.text.slice(0, p.text.indexOf(': ')));
      if (p.type === 'testimonial') {
        const q = quoteParts(p.text);
        phrases.add(q.words);
        // A signature of one or two words is a job ("Finance director"), and is in other sentences too.
        if (wordsOf(q.signer).length >= 3) phrases.add(q.signer);
      }
      for (const [, said] of p.text.matchAll(QUOTED)) if (wordsOf(said).length >= 3) phrases.add(said);
      if (NAMES.has(p.type)) for (const name of namesIn(p.text)) phrases.add(name);
      // A figure the line gives with its unit ("16x", "$5", "17%") is looked for with a unit:
      // "16 months" on another page is then no find. One the line gives bare ("400 buildings") is found anywhere.
      numbers = [...numbers, ...numbersOf(p.text.replace(IDIOM, ' ')).filter((n) => !sure.has(n.core) && telling(n)).map((n) => ({ core: n.core, unit: n.unit, ...(n.per ? { per: n.per } : {}) }))];
      dates = [...dates, ...datesOf(p.text).filter((d) => d.d !== null && !sureDays.has(dayKey(d))).map((d) => ({ y: d.y, m: d.m, d: d.d, text: d.words }))];
    }
    facts.push(fact({ id: p.id, state: p.may_show, what: `line ${p.id} of the brief's proof`, origin: 'proof', phrases: [...phrases], numbers, dates: shielded(dates), narrowed }, notes));
  }
  for (const person of settings.people || []) {
    if (person.to_confirm === true) facts.push(fact({ id: `person:${person.id}`, state: 'confirm_first', what: `the entry "${person.id}" under people in site.json (marked to_confirm)`, origin: 'person', phrases: [person.name], numbers: [], dates: [] }, notes));
  }
  // A figure of a fact of its own (a year drafted from an old site, "1994") that a line the
  // client cleared to show also gives in the same sense ("Trading since 1994") is the client's
  // own word: it is shown wherever that line is (the proof on the home page, llms.txt), and is no
  // find. Only the same figure counts, with a unit where the waiting one has one, and only where
  // the entry names the place it fills (field) and that place has a sense a line can be read for
  // (SENSES): a bare "2011" beside "Winner, 2011 regional award" or "2,011 surveys" is another
  // fact, and still waits. Its words and its other figures still wait too, and so does every
  // figure of an entry with no such place, like the old words a review held back.
  const cleared = brief.proof.filter((p) => p.may_show === 'yes').flatMap((p) => {
    const text = p.text.replace(IDIOM, ' ');
    return numbersOf(text).map((n) => ({ ...n, line: p.id, before: text.slice(0, n.end - n.words.length) }));
  });
  for (const e of extra.filter((x) => x.id)) {
    const given = typed(e.words);
    const by = new Set();
    const sense = SENSES[e.field];
    const numbers = given.numbers.filter((n) => {
      const said = sense ? cleared.filter((c) => c.core === n.core && sameFigure(n, c) && sense.test(c.before)) : [];
      for (const c of said) by.add(c.line);
      return !said.length;
    });
    facts.push(fact({ id: e.id, state: 'confirm_first', what: `"${e.id}" in site.json's list of what is unconfirmed`, origin: 'settings', ...given, numbers, dates: shielded(given.dates), ...(by.size ? { cleared: [...by] } : {}) }, notes));
  }
  return { facts, problems, notes };
}

// The places in the brief whose drafted figure a cleared line can state, each with the words
// that must stand right before the figure in that line for it to say the same thing: the year a
// company started is "since 1998", "founded in 1998", "est. 1998". Any other place, and an entry
// that names none, is never cleared by a line: its figures wait until the client answers them.
const SENSES = {
  '/company/since': /(?:^|[^\p{L}\p{N}])(?:since|founded|established|est\.?|trading|started|began|opened|incorporated)\s+(?:in\s+)?$/iu,
};

// A fact of its own that the client's cleared lines state whole: every figure it waits by is
// one such a line also gives (the rule above), and it has no words or dates left that wait. It
// is the client's own word, and nobody is asked for it again: the lines' ids, or null. The
// review lists it as confirmed by those lines, and a build looks for nothing of it, so the two
// agree. A fact with anything still waiting is no such fact, whatever a line clears of it.
export const statedByProof = (f) => (f?.origin === 'settings' && f.cleared?.length && !f.phrases.length && !f.numbers.length && !f.dates.length ? [...f.cleared] : null);

function fact(f, notes) {
  const seen = new Set();
  const phrases = [];
  for (const text of f.phrases) {
    const words = folded(text);
    if (words.length < 2) { notes.push(`${f.what} is "${text}", which has no letters or digits a build could look for: nothing keeps it off a page but a reader`); continue; }
    if (seen.has(words)) continue;
    seen.add(words);
    // A name of one word that is also a common word ("Harvest", "Anchor") is found only as a name: written with its capital.
    const first = String(text).trim()[0];
    phrases.push({ text: String(text).trim(), f: ` ${words} `, capital: !words.includes(' ') && first !== first.toLowerCase() });
  }
  const numbers = [...new Map(f.numbers.map((n) => [`${n.core}|${n.unit}|${n.per || ''}`, n])).values()];
  const dates = [...new Map(f.dates.map((d) => [dayKey(d), d])).values()];
  return { ...f, phrases, numbers, dates };
}

// What the build looks for, for the build's record: a reader of build.json can see what
// was watched, and what an entry of the settings narrowed.
export const watchList = (facts) => facts.map((f) => ({ id: f.id, from: f.origin, state: f.state, words: f.phrases.map((p) => p.text), figures: f.numbers.map((n) => (n.unit ? `${n.core} with its unit` : n.core)), ...(f.dates.length ? { dates: f.dates.map((d) => d.text) } : {}), ...(f.narrowed ? { narrowed_in_settings: true } : {}), ...(f.cleared ? { figures_cleared_by_proof: f.cleared } : {}) }));

// A function that reads one text and returns each place where a waiting fact stands in it:
// { fact, words, end }, `end` being the place in the text right after the find. A find that
// is a date says so (dated). `look.dates` reads a text for the dates that wait and for
// nothing else: for a place that holds a date of the build's own.
export function watcher(facts) {
  const numbers = new Map();
  const phrases = [];
  const dates = [];
  for (const f of facts) {
    for (const n of f.numbers) numbers.set(n.core, [...(numbers.get(n.core) || []), { fact: f, unit: n.unit, per: n.per }]);
    for (const p of f.phrases) phrases.push({ ...p, fact: f });
    for (const d of f.dates || []) dates.push({ ...d, fact: f });
  }
  // Digits of full width are the same digits.
  const narrow = (t) => t.replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const waitingDates = (written) => {
    const out = [];
    for (const d of written) {
      const told = new Set();
      for (const w of dates) {
        if (!sameDate(w, d) || told.has(w.fact)) continue;
        told.add(w.fact);
        out.push({ fact: w.fact, words: d.words, end: d.end, dated: true, year: d.y });
      }
    }
    return out;
  };
  const look = (given, shapes = SHAPES) => {
    const text = String(given ?? '');
    if (!text.trim() || (!numbers.size && !phrases.length && !dates.length)) return [];
    const plain = narrow(text);
    const t = blank(plain, shapes);
    const out = [];
    if (numbers.size && /\d/.test(t)) {
      for (const m of t.matchAll(NUMBER)) {
        const n = numberOf(m);
        for (const w of numbers.get(n.core) || []) if (sameFigure(w, n)) out.push({ fact: w.fact, words: n.words.trim(), end: n.end });
      }
    }
    if (phrases.length) {
      const { s, at } = fold(t);
      for (const p of phrases) {
        for (let i = s.indexOf(p.f); i >= 0; i = s.indexOf(p.f, i + 1)) {
          const from = at[i + 1], end = at[i + p.f.length - 1];
          if (p.capital && text[from] === text[from].toLowerCase()) continue;
          out.push({ fact: p.fact, words: text.slice(from, end).replace(/\s+/g, ' ').trim(), end });
        }
      }
    }
    // A date is read before a moment is blanked, and after an address is: a date in an address
    // says nothing. Where its last words were found as words already ("June 2016" of "3 June
    // 2016", from the settings' list), the find is told once, as the date.
    if (dates.length) for (const h of waitingDates(datesOf(blank(plain, ADDRESSES)))) {
      const i = out.findIndex((o) => o.fact === h.fact && o.end === h.end);
      if (i < 0) out.push(h); else out[i] = h;
    }
    return out.sort((a, b) => a.end - b.end);
  };
  // In markup, "&amp;" is one character of the text and no word.
  look.markup = (text) => look(text, [...SHAPES, ...ENTITY]);
  // One value that is a date ("2026-05-04T00:00:00Z", "2026-05"), or a text that holds dates.
  look.dates = (given) => {
    if (!dates.length) return [];
    const text = narrow(String(given ?? ''));
    const alone = dateAlone(text);
    return waitingDates(alone ? [alone] : datesOf(text));
  };
  return look;
}

// --- Reading what the build wrote -------------------------------------------------------

const around = (text, end) => String(text).slice(Math.max(0, end - 60), end + 30).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// The place right after a find where a mark can stand: after the whole word ("400+", "17%"),
// and before the full stop or the closing quotation mark that ends it.
function markPlace(text, end) {
  let i = end;
  while (i < text.length && !/\s/.test(text[i])) i++;
  for (;;) {
    const ent = /&(?:quot|#39|amp|lt|gt|[a-z]+|#\d+);$/.exec(text.slice(Math.max(end, i - 10), i));
    if (ent) { if (/^&(?:quot|#39);$/.test(ent[0]) && i - ent[0].length >= end) { i -= ent[0].length; continue; } break; }
    if (i > end && /[.,;:!?)\]”’]/.test(text[i - 1])) { i--; continue; }
    break;
  }
  return i;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// The elements that hold one piece of text: a find in one is marked once, at its last word.
const BLOCKS = new Set(['p', 'li', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'blockquote', 'td', 'th', 'summary', 'label', 'address', 'caption', 'legend', 'button', 'option', 'title', 'textarea']);
// These take text and no element: the mark is written as words.
const PLAIN = new Set(['title', 'option', 'textarea']);
// Attributes that HTML itself gives a form: an address, a size, a name for a script or a
// stylesheet. Every other attribute is read as words, also one a later block invents.
const FORMAL = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'class', 'id', 'style', 'width', 'height', 'sizes', 'type', 'rel', 'target', 'datetime', 'for', 'name', 'role', 'lang', 'charset', 'property', 'loading', 'decoding', 'fetchpriority', 'tabindex', 'hidden', 'method', 'autocomplete', 'inputmode', 'pattern', 'integrity', 'crossorigin', 'media', 'as', 'hreflang', 'http-equiv', 'rows', 'cols', 'maxlength', 'minlength', 'required', 'defer', 'async', 'open', 'enctype', 'novalidate', 'colspan', 'rowspan', 'scope', 'start', 'download', 'xmlns', 'viewbox', 'aria-current', 'aria-hidden', 'aria-expanded', 'aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-live']);
// Head tags whose content is a setting, an address or a moment, not a sentence.
const FORMAL_META = new Set(['viewport', 'robots', 'generator', 'twitter:card', 'twitter:image', 'og:type', 'og:locale', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'article:published_time', 'article:modified_time']);
// Names in schema data and feeds under which the build writes a count, a size or a moment of its own.
const BUILT = new Set(['dateModified', 'datePublished', 'date_published', 'date_modified', 'width', 'height', 'position', 'numberOfItems', 'wordCount', 'copyrightYear']);
// Of those, the ones that hold a date, and the one that holds the year of the date beside it.
// The same for the head's tags. Each is read as a date, and held against the dates that wait.
const DATE_KEYS = new Set(['dateModified', 'datePublished', 'date_published', 'date_modified']);
const YEAR_KEYS = new Set(['copyrightYear']);
const DATE_META = new Set(['article:published_time', 'article:modified_time']);
// A date that a program reads takes no mark: "2026-05-04 (to confirm)" is no date, and the
// schema check, the head's rules and a feed reader each ask for one. So such a find is never
// changed. A build to publish stops on it; a draft reports it, and marks the same date where
// a page shows it to a person.
// A value that is one date in a program's form and nothing else ("2026-05-04T00:00:00Z", "Mon,
// 04 May 2026 00:00:00 +0000") is a program's date under any name, also one this file does not
// list ("uploadDate", a tag a later block adds): it is read as a date and never changed.
const PROGRAM_DATE = /^\s*(?:\d{4}-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)?|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}(?::\d{2})? (?:[+-]\d{4}|GMT|UTC))\s*$/;
const programDate = (v) => typeof v === 'string' && PROGRAM_DATE.test(v);
// The finds in such a value, as dates. With none, the value is read as ever (null).
const asProgramDate = (v, look) => { const hits = programDate(v) ? look.dates(v) : []; return hits.length ? hits : null; };
const forPrograms = (h, place, written) => ({ ...h, words: String(written).trim(), place, around: String(written).trim(), marked: false, machine: true });

// An attribute as it is written: in double quotes, in single quotes, or with none.
const attributesOf = (tag) => [...tag.matchAll(/\s([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)].map((m) => ({ name: m[1].toLowerCase(), written: m[1], value: m[2] ?? m[3] ?? m[4], quote: m[3] !== undefined ? '\'' : '"', whole: m[0] }));
const withMark = (a) => ` ${a.written}=${a.quote}${a.value}${MARK}${a.quote}`;
// A letter or a digit written as its number ("&#52;00") is that letter or digit.
const plainChars = (t) => (t.includes('&#') ? t.replace(/&#(?:(\d{1,7})|x([0-9a-f]{1,6}));/gi, (m, d, h) => {
  const n = d ? Number(d) : parseInt(h, 16);
  const c = n <= 0x10ffff ? String.fromCodePoint(n) : '';
  return /^[\p{L}\p{N}]$/u.test(c) ? c : m;
}) : t);
// Elements that stand inside a word or a sentence without ending it: "4<b>00</b>" is "400".
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr']);
const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<\/?[a-zA-Z][^>]*>|<![^>]*>/g;

// A reading of one file: `say` takes each find, `can(fact)` says whether this build may mark
// it there. Each reader returns the text, changed where a find was marked.
function readJson(value, key, ctx, beside = []) {
  const { look, say, can, where } = ctx;
  if (typeof key === 'string' && BUILT.has(key)) {
    // A count or a size says nothing. A date is held against the dates that wait, and the year
    // beside it ("copyrightYear") was taken from it: where that date waits, so does the year.
    const hits = DATE_KEYS.has(key) ? look.dates(value) : YEAR_KEYS.has(key) ? beside.filter((h) => String(h.year) === String(value)) : [];
    for (const h of hits) say(forPrograms(h, `${where}, "${key}"`, value));
    return value;
  }
  // "@type" and "@id" hold a name or an address of the vocabulary; "@graph" holds the nodes, and is read.
  if (typeof key === 'string' && key.startsWith('@') && (value === null || typeof value !== 'object')) return value;
  if (Array.isArray(value)) return value.map((v) => readJson(v, key, ctx)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    const dated = Object.entries(value).filter(([k]) => DATE_KEYS.has(k)).flatMap(([, v]) => look.dates(v));
    for (const [k, v] of Object.entries(value)) {
      const r = readJson(v, k, ctx, dated);
      // A list that lost its last entry goes with it: schema data holds no empty list.
      if (r !== undefined && !(Array.isArray(r) && !r.length && Array.isArray(v) && v.length)) out[k] = r;
    }
    return out;
  }
  if (typeof value === 'string' && /_html$/.test(key ?? '')) return readHtml(value, { ...ctx, where: `${where}, "${key}"` });
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const text = String(value);
  const place = `${where}, "${key}"`;
  const moment = asProgramDate(value, look);
  if (moment) { for (const h of moment) say(forPrograms(h, place, value)); return value; }
  const hits = look(text);
  if (!hits.length) return value;
  if (typeof value === 'string' && value.includes(MARK.trim())) { for (const h of hits) say({ ...h, place, around: around(text, h.end), marked: true }); return value; }
  const markable = hits.every((h) => can(h.fact));
  for (const h of hits) say({ ...h, place, around: around(text, h.end), marked: markable });
  if (!markable) return value;
  // A sentence takes the mark. A bare year or count cannot carry one, and is left out.
  return typeof value === 'string' && /\p{L}/u.test(value) ? value + MARK : undefined;
}

function readHtml(src, ctx) {
  const { look, say, can, where } = ctx;
  const parts = [];
  let last = 0;
  for (const m of src.matchAll(TOKEN)) {
    if (m.index > last) parts.push({ text: plainChars(src.slice(last, m.index)) });
    const tag = m[1] || m[0].startsWith('<!') ? m[0] : plainChars(m[0]);
    parts.push(m[1] ? { script: m[1].toLowerCase(), attrs: m[2], body: m[3], s: m[0] } : { tag, s: tag });
    last = m.index + m[0].length;
  }
  if (last < src.length) parts.push({ text: plainChars(src.slice(last)) });

  const root = { name: '#root', parent: null };
  let top = root;
  const scopes = new Map(); // the element that holds a piece of text -> the finds in it
  // Whether the text now read follows the text before it with nothing between them but
  // elements that end no word: the two are then one run of letters ("4<b>00</b>").
  let tight = false;
  let run = { name: '#text', marked: false };
  const clocks = []; // every time element: its own date, its text, and the tag that closes it
  const inside = (el, test) => { for (let a = el; a && a !== root; a = a.parent) if (test(a)) return a; return null; };
  const pieceOf = (el) => inside(el, (a) => a.apart || (a.own && !INLINE.has(a.name))) || inside(el, (a) => BLOCKS.has(a.name)) || inside(el, (a) => !INLINE.has(a.name));
  for (const part of parts) {
    if (part.script) {
      // Schema data and settings for a script: read as their strings. Styles and code are the core's own.
      tight = false;
      if (part.script !== 'script' || !/type\s*=\s*["']?application\/(ld\+)?json/i.test(part.attrs)) continue;
      let data;
      try { data = JSON.parse(part.body); } catch { continue; }
      const before = JSON.stringify(data);
      const after = JSON.stringify(readJson(data, null, { ...ctx, where: `${where}, the ${/ld\+json/.test(part.attrs) ? 'schema data' : 'data for a script'}` }));
      if (after !== before) part.s = `<script${part.attrs}>${after.replace(/</g, '\\u003c')}</script>`;
      continue;
    }
    if (part.tag) {
      const t = part.tag;
      if (t.startsWith('<!--')) {
        // A comment is not shown, and is read by anything that reads the file. It takes no mark.
        for (const h of look.markup(t.slice(4, -3))) say({ ...h, place: `${where}, a comment in the markup`, around: around(t.slice(4, -3), h.end), marked: false, picture: true });
        continue;
      }
      if (t.startsWith('<!')) continue;
      if (t.startsWith('</')) {
        const name = t.slice(2, -1).trim().toLowerCase();
        if (!INLINE.has(name)) tight = false;
        const el = inside(top, (a) => a.name === name);
        if (el?.clock) el.clock.close = part;
        if (el) top = el.parent;
        continue;
      }
      const name = /^<([a-zA-Z][^\s/>]*)/.exec(t)[1].toLowerCase();
      if (!INLINE.has(name)) tight = false;
      const attrs = attributesOf(t.slice(name.length + 1));
      const get = (n) => attrs.find((a) => a.name === n)?.value;
      const metaName = name === 'meta' ? get('name') || get('property') || '' : null;
      for (const a of attrs) {
        if (a.value === undefined || !a.value.trim() || FORMAL.has(a.name)) continue;
        if (name === 'meta' && (a.name !== 'content' || FORMAL_META.has(metaName))) {
          if (a.name === 'content' && DATE_META.has(metaName)) for (const h of look.dates(a.value)) say(forPrograms(h, `${where}, the ${metaName} tag`, a.value));
          continue;
        }
        const place = `${where}, ${metaName ? `the ${metaName} tag` : `"${a.name}" of a <${name}>`}`;
        const moment = asProgramDate(a.value, look);
        if (moment) { for (const h of moment) say(forPrograms(h, place, a.value)); continue; }
        const hits = look.markup(a.value);
        if (!hits.length) continue;
        const has = a.value.includes(MARK.trim());
        // A mark of the build's own (data-...) holds a name that tests look for, and a field's value
        // is sent with a form: both are read, and never changed.
        const markable = !has && !a.name.startsWith('data-') && a.name !== 'value' && hits.every((h) => can(h.fact));
        for (const h of hits) say({ ...h, place, around: around(a.value, h.end), marked: has || markable });
        if (markable) part.s = part.s.replace(a.whole, () => withMark(a));
      }
      // Words kept for a screen reader alone (class sr-only) are read like the rest, and take the mark last.
      const el = { name, parent: top, marked: false, own: attrs.some((a) => a.name === 'data-stat') || get('data-part') === 'quote', unseen: /(^|\s)sr-only(\s|$)/.test(get('class') || '') };
      // What names a figure's source (data-source) is the build's own label and another line's
      // words: a piece of its own, so that it never stands between a figure and the rest of its
      // sentence. It is covered by a mark of the piece it stands in.
      if (attrs.some((a) => a.name === 'data-source')) { el.apart = true; el.holder = pieceOf(top); }
      if (name === 'time') { el.clock = { date: get('datetime'), parts: [], close: null }; clocks.push(el.clock); }
      if (/(^|\s)to-confirm(\s|$)/.test(get('class') || '')) for (let a = top; a && a !== root; a = a.parent) a.marked = true;
      if (!VOID.has(name) && !t.endsWith('/>')) top = el;
      continue;
    }
    // Text. A time element is a date the build wrote from the page's own "updated" or "date"
    // line: its text belongs to the piece it stands in, and is read there as a date only.
    if (!part.text.trim()) { if (part.text) tight = false; continue; }
    const clock = inside(top, (a) => a.name === 'time')?.clock;
    if (clock) { part.clock = clock; clock.parts.push(part); }
    // A figure with its label, or a quotation with its signature, is one piece; else the nearest
    // paragraph, heading or list item; else the nearest element that is more than a few words in a
    // sentence. Text that stands in no element at all is one piece up to the next such element.
    // A figure inside a sentence (a span marked data-stat, as a headline or a lead shows a
    // number) is a word of that sentence, and is read with it; its source is read apart.
    const holder = pieceOf(top);
    if (!holder && !tight) run = { name: '#text', marked: false };
    const scope = holder || run;
    part.glue = tight;
    part.unseen = Boolean(inside(top, (a) => a.unseen));
    tight = true;
    scopes.set(scope, [...(scopes.get(scope) || []), part]);
  }
  // A source stands after the words of its figure, so the piece it stands in is read, and
  // marked, before it.
  for (const [scope, list] of scopes) {
    // The piece is read as one text, so that a name with a word of it in italics, or a
    // sentence with a link in it, is still the name and the sentence.
    const starts = [];
    let whole = '', words = '';
    for (const part of list) {
      const between = !whole.length || part.glue ? '' : ' ';
      starts.push(whole.length + between.length);
      whole += between + part.text;
      // The year of an honest date is no figure: a time element's text is not read for words.
      words += between + (part.clock ? ' '.repeat(part.text.length) : part.text);
    }
    const hits = look.markup(words);
    // A time element is one date: the one it gives a program (datetime), or else its text.
    list.forEach((part, k) => {
      const clock = part.clock;
      if (!clock || clock.parts.at(-1) !== part) return;
      const text = clock.parts.map((p) => p.text).join('');
      const told = new Set();
      for (const h of [...look.dates(clock.date), ...look.dates(text)]) {
        if (told.has(h.fact)) continue;
        told.add(h.fact);
        hits.push({ fact: h.fact, words: text.replace(/\s+/g, ' ').trim(), end: starts[k] + part.text.trimEnd().length, dated: true, clock });
      }
    });
    if (!hits.length) continue;
    hits.sort((a, b) => a.end - b.end);
    const place = `${where}, ${scope.name === 'title' ? 'the title' : scope.name.startsWith('#') ? 'its text' : `a <${scope.name}>`}`;
    // A block is marked by the element that says so. A title takes no element: there the mark is
    // its words, as a draft's build sets them. (A build to publish takes no mark at all: see the gate.)
    // What may not be shown at all is covered by no such words: a draft stops on it there, as before.
    const has = scope.marked || Boolean(scope.holder?.marked) || (PLAIN.has(scope.name) && whole.includes(MARK.trim()) && hits.every((h) => h.fact.state !== 'no'));
    const markable = !has && hits.every((h) => can(h.fact));
    for (const h of hits) say({ fact: h.fact, words: h.words, end: h.end, place, around: around(whole, h.end), marked: has || markable, dated: Boolean(h.dated) });
    if (!markable) continue;
    const mark = PLAIN.has(scope.name) ? MARK : ` <span class="to-confirm">${S.toConfirm}</span>`;
    scope.marked = true;
    // The mark stands after the last find, in the part of the text that find ends in. A draft's
    // mark is there to be seen: where the piece holds the find both in sight and in words for a
    // screen reader alone (a figure, and its source link's hidden name), the last one in sight takes it.
    // After a date it stands behind the time element, which holds a date and nothing else.
    const partAt = (end) => { let k = starts.length - 1; while (k > 0 && starts[k] >= end) k--; return k; };
    const inSight = hits.filter((h) => !list[partAt(h.end)].unseen);
    const last = (inSight.length ? inSight : hits).at(-1);
    if (last.clock?.close) { last.clock.close.s += mark; continue; }
    const end = last.end;
    const k = partAt(end);
    const part = list[k];
    const at = markPlace(part.text, Math.min(part.text.length, end - starts[k]));
    part.text = `${part.text.slice(0, at)}${mark}${part.text.slice(at)}`;
  }
  // A time element with no text shows a reader nothing: its date is one that only a program reads.
  for (const clock of clocks) if (!clock.parts.length) for (const h of look.dates(clock.date)) say(forPrograms(h, `${where}, "datetime" of a <time>`, clock.date));
  return parts.map((p) => (p.text !== undefined ? p.text : p.s)).join('');
}

// XML: a feed, or a picture drawn in SVG. Text is read where it stands; a CDATA section of a
// feed holds a page's markup and is read as one. In a picture nothing can be marked; in a draft
// a mark that the picture's maker drew counts for the whole text element it stands in, also from
// a span of its own (tspan), since a reader sees the element's words as one line. A build to
// publish takes no drawn mark either (see the gate): the live picture would say "to confirm".
const XML_TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[a-zA-Z][^>]*>|<![^>]*>/g;
// Elements whose text is a moment the build wrote, or code. A moment is read as a date.
const XML_BUILT = new Set(['lastmod', 'pubdate', 'lastbuilddate', 'updated', 'published', 'style', 'script']);
const XML_DATES = new Set(['lastmod', 'pubdate', 'lastbuilddate', 'updated', 'published']);
// Attributes of a feed that hold an address, a size or a setting. Every other one is read.
const XML_FORMAL = new Set(['xmlns', 'version', 'encoding', 'standalone', 'length', 'url', 'ispermalink', 'domain', 'xml:lang', 'xml:base']);
// A picture's attributes are measures and paths, bar the few that hold words for a reader.
const PICTURE_WORDS = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'title', 'alt', 'xlink:title']);
function readXml(src, ctx) {
  const { look, say, can, where, picture = false } = ctx;
  let out = '', last = 0;
  const open = [];
  let piece = null; // a picture's text element that is being read: its words, node by node
  const text = (given) => {
    if (!given.trim()) return given;
    if (XML_BUILT.has(open.at(-1))) {
      if (XML_DATES.has(open.at(-1))) for (const h of look.dates(given)) say({ ...forPrograms(h, `${where}, <${open.at(-1)}>`, given), picture });
      return given;
    }
    if (piece) { piece.push(plainChars(given)); return given; }
    const t = plainChars(given);
    const place = `${where}, ${open.length ? `<${open.at(-1)}>` : 'its text'}`;
    const moment = picture ? null : asProgramDate(t, look);
    if (moment) { for (const h of moment) say(forPrograms(h, place, t)); return t; }
    const hits = look.markup(t);
    if (!hits.length) return t;
    const has = t.includes(MARK.trim());
    const markable = !has && !picture && hits.every((h) => can(h.fact));
    for (const h of hits) say({ ...h, place, around: around(t, h.end), marked: has || markable, picture });
    return markable ? t.replace(/\s*$/, (end) => MARK + end) : t;
  };
  // A text element of a picture, read as a reader sees it: as one line of words. Its spans are
  // read as words side by side, and as letters side by side ("4" and "00" drawn apart are "400").
  const line = (nodes) => {
    const spaced = nodes.join(' '), joined = nodes.join('');
    const has = spaced.includes(MARK.trim());
    const told = new Set();
    for (const t of [spaced, joined]) for (const h of look.markup(t)) {
      const key = `${h.fact.id}\n${h.words}`;
      if (told.has(key)) continue;
      told.add(key);
      say({ ...h, place: `${where}, <text>`, around: around(t, h.end), marked: has, picture });
    }
  };
  for (const m of src.matchAll(XML_TOKEN)) {
    out += text(src.slice(last, m.index));
    last = m.index + m[0].length;
    // In a picture a CDATA section is text like any other; in a feed it holds a page's markup.
    if (m[1] !== undefined) { if (picture) { text(m[1]); out += m[0]; } else out += `<![CDATA[${readHtml(m[1], { ...ctx, where: `${where}, <${open.at(-1) || 'text'}>` })}]]>`; continue; }
    const tag = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(m[0]);
    if (!tag) { out += m[0]; continue; }
    const name = tag[2].toLowerCase();
    let written = m[0];
    for (const a of tag[1] ? [] : attributesOf(m[0].slice(tag[0].length))) {
      if (a.value === undefined || !a.value.trim()) continue;
      if (picture ? !PICTURE_WORDS.has(a.name) : FORMAL.has(a.name) || XML_FORMAL.has(a.name) || a.name.startsWith('xmlns:')) continue;
      const moment = picture ? null : asProgramDate(a.value, look);
      if (moment) { for (const h of moment) say(forPrograms(h, `${where}, "${a.name}" of a <${name}>`, a.value)); continue; }
      const hits = look.markup(plainChars(a.value));
      if (!hits.length) continue;
      const has = a.value.includes(MARK.trim());
      const markable = !has && !picture && hits.every((h) => can(h.fact));
      for (const h of hits) say({ ...h, place: `${where}, "${a.name}" of a <${name}>`, around: around(a.value, h.end), marked: has || markable, picture });
      if (markable) written = written.replace(a.whole, () => withMark(a));
    }
    out += written;
    if (tag[1]) {
      const i = open.lastIndexOf(name);
      if (i >= 0) open.length = i;
      if (piece && !open.includes('text')) { line(piece); piece = null; }
    } else if (!m[0].endsWith('/>')) {
      open.push(name);
      if (picture && name === 'text' && !piece) piece = [];
    }
  }
  out += text(src.slice(last));
  if (piece) line(piece);
  return out;
}

function readLines(src, ctx) {
  const { look, say, can, where, picture = false } = ctx;
  return src.split('\n').map((line) => {
    const hits = look(line);
    if (!hits.length) return line;
    const has = line.includes(MARK.trim());
    const markable = !has && hits.every((h) => can(h.fact));
    for (const h of hits) say({ ...h, place: where, around: around(line, h.end), marked: has || markable, picture });
    return markable ? line + MARK : line;
  }).join('\n');
}

// Files of addresses and settings: no sentence stands in them, and a digest in one would be
// read as a figure. (An address is not read anywhere: see the note at the gate.)
// Endings of a site's own files that hold words a program can read. Styles and scripts are the
// core's own; a photograph and a PDF hold no text this build could read.
const OWN_WORDS = /\.(txt|md|csv|tsv|vtt|srt|json|xml|html?|webmanifest|ics|rtf)$/i;
export const NOT_READ = { 'sitemap.xml': 'addresses, and dates that are read as dates and as nothing else', 'robots.txt': 'addresses only', _headers: 'settings for the host', _redirects: 'addresses only' };

// The gate. `pages` are the built pages ({ path, file, html }), `files` the other files by
// name, `pictures` the site's own SVG files by address. In a draft the pages and files are
// changed in place where a find was marked. `again` says that finished files are read once
// more (readAgain). In a draft and in that reading, a mark counts where no element can carry
// it: a title's own words, a span of its own in a picture's text.
// A build to publish counts no mark at all, wherever it stands and whoever wrote it: the words
// "(to confirm)" typed beside a fact in a description, a field of schema data, a feed, a line
// of text or a picture, or an element that says to-confirm. Each of them would tell every
// visitor of the live site "to confirm". So every find stops it. This is decided once, here,
// where every find is recorded, and not in each reader.
//   stops     finds that end this build: anything in a build to publish, marked or not; in a
//             draft, what the brief says may not be shown at all
//   marked    finds a draft carries with their mark (the build set it, or a block had)
//   unmarked  finds a draft could not mark: words inside a picture, or in a mark of the build's
//             own; a date where a program reads it (machine)
export function exitGate({ pages, files, pictures = new Map(), facts, draft, again = false }) {
  const finds = [];
  if (!facts.length) return { stops: [], marked: [], unmarked: [] };
  const look = watcher(facts);
  const can = (fact) => draft && fact.state !== 'no';
  // As a person reads it: "&amp;" in the file is "&" in the message.
  const shown = (t) => String(t).replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'' }[e]));
  // What the brief says may not be shown at all is never covered by a mark, wherever it stands:
  // a mark in the same heading, paragraph, attribute, line or picture is there for a fact that
  // waits, and says nothing of one the client refused. So every such find stops, in a draft too,
  // and in a reading of finished files, whatever stands beside it.
  const marks = draft || again;
  const ctx = (file, extra = {}) => ({ look, can, where: file, say: (f) => finds.push({ file, fact: f.fact, words: shown(f.words), place: f.place, around: shown(f.around), marked: marks && f.fact.state !== 'no' && Boolean(f.marked), typedMark: !marks && Boolean(f.marked), picture: Boolean(f.picture), dated: Boolean(f.dated), machine: Boolean(f.machine) }), ...extra });
  // For a file of addresses: no words are looked for in it, and its dates are read as dates.
  const datesOnly = Object.assign(() => [], { markup: () => [], dates: look.dates });
  for (const p of pages) p.html = readHtml(p.html, ctx(p.file));
  for (const [name, text] of Object.entries(files)) {
    if (typeof text !== 'string' || !text) continue;
    if (name in NOT_READ) { if (name.endsWith('.xml')) readXml(text, ctx(name, { look: datesOnly })); continue; }
    if (name.endsWith('.xml')) files[name] = readXml(text, ctx(name));
    else if (name.endsWith('.json')) {
      let data = null;
      try { data = JSON.parse(text); } catch { /* read as lines below */ }
      if (data === null) { files[name] = readLines(text, ctx(name)); continue; }
      const before = JSON.stringify(data);
      const after = readJson(data, null, ctx(name));
      if (JSON.stringify(after) !== before) files[name] = `${JSON.stringify(after, null, 1)}\n`;
    } else files[name] = readLines(text, ctx(name));
  }
  // The site's own files, which the build copies as they are: a picture drawn in SVG, and a
  // file of words (a list to download, a transcript). Nothing in them can be marked.
  for (const [url, buf] of pictures) {
    if (/\.svg$/i.test(url)) readXml(buf.toString('utf8'), ctx(url, { picture: true }));
    else if (OWN_WORDS.test(url)) readLines(buf.toString('utf8'), { ...ctx(url, { picture: true }), can: () => false });
  }
  const stops = finds.filter((f) => !f.marked && (!draft || f.fact.state === 'no'));
  return { stops, marked: finds.filter((f) => f.marked), unmarked: finds.filter((f) => !f.marked && !stops.includes(f)) };
}

// The same reading for files that are already written: what a server hands out, or a folder
// that was changed after its build. Nothing is changed. A find that carries its mark passes,
// unless the brief says that the fact may not be shown at all; the finds returned are those
// that stand there against the rule. `files` holds each file's text by name.
//
// A date takes no mark where a program reads it. In a file that says of itself that it is a
// draft, such a date is no find against the rule: it is handed back in `report.dates`, for the
// caller to say. A page shows the same date marked, and there the mark is asked for as ever.
export function readAgain(files, facts, report = {}) {
  const pages = [], rest = {}, pictures = new Map();
  const drafts = new Set();
  for (const [name, text] of Object.entries(files)) {
    if (saysDraft(name, text)) drafts.add(name);
    if (/\.html?$/i.test(name)) pages.push({ file: name, html: text });
    else if (/\.svg$/i.test(name)) pictures.set(name, Buffer.from(text));
    else rest[name] = text;
  }
  const read = exitGate({ pages, files: rest, pictures, facts, draft: false, again: true });
  const reported = (f) => f.machine && f.fact.state !== 'no' && drafts.has(f.file);
  report.dates = read.stops.filter(reported);
  // A find of what may not be shown at all is never marked (see the gate), so it is among the stops.
  return read.stops.filter((f) => !reported(f));
}
// A draft says so in its title: a page in its tab title, a feed in the feed's own. The build
// writes both (head.js, outputs/rss.js, outputs/jsonfeed.js).
export function saysDraft(name, text) {
  if (typeof text !== 'string') return false;
  if (/\.json$/i.test(name)) {
    try { const title = JSON.parse(text)?.title; return typeof title === 'string' && title.startsWith(S.draftTitle); } catch { return false; }
  }
  if (!/\.(html?|xml)$/i.test(name)) return false;
  const title = /<title\b[^>]*>\s*([^<]*)/i.exec(text);
  return Boolean(title) && title[1].startsWith(S.draftTitle);
}

// The finds as a build says them: one line for each file and fact, with the first words found.
export function sayFinds(finds, { limit = 40 } = {}) {
  const groups = new Map();
  for (const f of finds) {
    const key = `${f.file}\n${f.fact.id}`;
    const g = groups.get(key) || { ...f, n: 0, all: new Set() };
    g.n += 1; g.all.add(f.words);
    groups.set(key, g);
  }
  const lines = [...groups.values()].map((g) => `${g.file} states what ${g.fact.what} holds, which ${g.fact.state === 'no' ? 'may not be shown' : 'waits to be confirmed'}: ${[...g.all].slice(0, 3).map((w) => `"${w}"`).join(', ')} in ${g.place.startsWith(`${g.file}, `) ? g.place.slice(g.file.length + 2) : 'its text'} (near "${g.around}")${g.n > 1 ? `, and in ${g.n - 1} more place${g.n > 2 ? 's' : ''} of that file` : ''}`);
  return lines.length > limit ? [...lines.slice(0, limit), `and ${lines.length - limit} more of the same kind`] : lines;
}
// What to do about a date that stopped a build, said once after the ways out.
const DATE_WAY_OUT = 'A date among these may be one that the build wrote from a page\'s own "date" or "updated" line. Such a date is found because a word of unconfirmed in site.json is that day or its month and nothing else, or because a waiting line of the brief gives that day. Once the date is confirmed, take it off that list. Where the page\'s date is another matter than the one that waits, give the entry more words than the date alone ("the release of April 2018"): they are looked for as words, and held against no date';
export const WAYS_OUT = 'Each of these is settled in one of three ways. The company confirms the line, and the brief says so (may_show: yes). Or the words come out of the content, or a line of the brief is given other words in site.json (organization.one_liner, organization.description, offers). Or, where the words found say something else, site.json says what to look for in that line\'s place (unconfirmed: the line\'s id, words, and instead: true)';
// Said once where a find that stopped a build to publish carried the words "(to confirm)" or a block's mark.
const TYPED_WAY_OUT = `A find among these carries the mark "${MARK.trim()}" where it stands. A build to publish takes no mark for a way out, whoever wrote it: the live site would say "${S.toConfirm}" to every visitor. A draft (--draft) shows it marked`;
// The ways out for the finds that stopped a build: none where nothing stopped it.
export const waysOut = (stops) => (stops.length ? [WAYS_OUT, ...(stops.some((f) => f.dated) ? [DATE_WAY_OUT] : []), ...(stops.some((f) => f.typedMark) ? [TYPED_WAY_OUT] : [])] : []);
