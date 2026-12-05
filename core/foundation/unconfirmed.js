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
//   - A build to publish stops on any find.
//   - A draft marks each find "to confirm" where it stands, and says where it could not.
//   - What the brief says may not be shown at all stops every build.
// A block, a field or a file that is added later is read like the rest: nothing has to be
// registered here for it. What is left out of the reading is named below, each with its
// reason (addresses, dates the build writes, pictures made of pixels).
import { S } from './strings.js';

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
export function fold(text) {
  let s = ' ';
  const at = [0];
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    // A soft hyphen or a character of no width splits no word.
    if (/[\u00AD\u200B-\u200D\u2060\uFEFF]/.test(ch)) { i += ch.length; continue; }
    const plain = ch.charCodeAt(0) < 128 ? ch.toLowerCase() : ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (const c of plain) {
      if (letterOrDigit(c)) { s += c; at.push(i); } else if (!s.endsWith(' ')) { s += ' '; at.push(i); }
    }
    i += ch.length;
  }
  if (!s.endsWith(' ')) { s += ' '; at.push(text.length); }
  return { s, at };
}
export const folded = (t) => fold(String(t ?? '')).s.trim();

// A number as a reader would say it: "2,400", "35", "17%", "$5", "1.5m", "16x", "3 times".
// Not a part of a word or a code ("Q4", "480w", "v2"), nor a year cut short ("'24"): those
// are names, and a name is looked for as words. What follows or precedes the digits and
// says what they count in (a currency sign, a percent sign, "x", "k", "m", "bn", "times",
// "-fold") is the number's unit. Thousands are the same number however they are grouped
// ("2,400", "2.400", "2 400" with a space that does not break), and so is an ordinal ("400th").
const NUMBER = /(?<![\p{L}\p{N}.,'’])([£$€])?(\d{1,3}(?:[\u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d(?:[\d.,]*\d)?)(?:st|nd|rd|th)?(?:\s?(%)|\s(percent|per cent)(?!\p{L})|(x|×|k|m|bn)(?![\p{L}\p{N}])|[\s-](times|fold)(?!\p{L}))?(?![\p{L}\p{N}])/giu;
const numberOf = (m) => ({ core: m[2].replace(/[,.\u00a0\u202f](?=\d{3}(?!\d))/g, ''), unit: Boolean(m[1] || m[3] || m[4] || m[5] || m[6]), words: m[0], end: m.index + m[0].length });
export const numbersOf = (text) => [...String(text ?? '').matchAll(NUMBER)].map(numberOf);
// A number is told apart from chance when it has two digits or more, or carries its unit
// ("6%", "$5"). A bare "3" or "7" is in too many sentences to mean one fact.
const telling = (n) => n.core.replace(/\D/g, '').length >= 2 || n.unit;
// "24/7" says "always", and counts nothing.
const IDIOM = /(?<![\p{L}\p{N}])24\/7(?![\p{L}\p{N}])/g;

// What is an address or a moment and not a statement, by its form: left out of the reading
// wherever it stands. The build writes these itself (links, the time a page changed).
const SHAPES = [
  /\b(?:https?:\/\/|mailto:|tel:)[^\s"'<>]+/gi,
  /[^\s"'<>@()]+@[^\s"'<>@()]+\.[a-z]{2,}/gi,
  /(?<![\p{L}\p{N}])\+\d[\d ().-]{6,}\d/gu, // a telephone number in its international form
  IDIOM,
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
  /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}(?::\d{2})? (?:[+-]\d{4}|GMT|UTC)/g,
];
// Blanked, never cut: every find keeps its place in the text.
const blank = (t, shapes = SHAPES) => shapes.reduce((s, re) => s.replace(re, (m) => ' '.repeat(m.length)), t);
const ENTITY = [/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi];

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

// One entry of the settings' list, as words to look for and figures to look for.
function typed(words) {
  const phrases = [], numbers = [];
  for (const w of words) {
    const n = numbersOf(w);
    // A figure typed with its unit ("47%") is looked for with it: a bare "47" elsewhere is then another matter.
    if (n.length === 1 && n[0].words.trim() === String(w).trim()) numbers.push({ core: n[0].core, unit: n[0].unit });
    else phrases.push(w);
  }
  return { phrases, numbers };
}

// Every fact that waits, each with what gives it away in a text.
//   brief's proof line, not "yes":  its own words; the figures in it that no confirmed line
//     also holds; each client's or partner's name it holds, without what describes it; a case
//     study's name (the words before its colon); the words it quotes, and who signed a quotation.
//   site.json, unconfirmed:         other words for such a line (proof: p1), or a fact of
//     its own (id). With "instead": true the words are looked for in place of what the
//     build takes from the line itself: the way out when a figure such as "16" or a name
//     such as "Harvest" is found in sentences that say something else.
//   site.json, a person to_confirm: the person's name.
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
    for (const w of e.words) if (folded(w).length < 2) problems.push(`${at}: "${w}" has no letters or digits to look for`);
  });
  if (problems.length) return { facts, problems, notes };

  const sure = new Set(brief.proof.filter((p) => p.may_show === 'yes').flatMap((p) => numbersOf(p.text).map((n) => n.core)));
  for (const p of brief.proof) {
    if (p.may_show === 'yes') continue;
    const own = extra.filter((e) => e.proof === p.id);
    const given = typed(own.flatMap((e) => e.words));
    const narrowed = own.some((e) => e.instead === true);
    const phrases = new Set(given.phrases);
    let numbers = given.numbers;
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
      numbers = [...numbers, ...numbersOf(p.text.replace(IDIOM, ' ')).filter((n) => !sure.has(n.core) && telling(n)).map((n) => ({ core: n.core, unit: n.unit }))];
    }
    facts.push(fact({ id: p.id, state: p.may_show, what: `line ${p.id} of the brief's proof`, origin: 'proof', phrases: [...phrases], numbers, narrowed }, notes));
  }
  for (const person of settings.people || []) {
    if (person.to_confirm === true) facts.push(fact({ id: `person:${person.id}`, state: 'confirm_first', what: `the entry "${person.id}" under people in site.json (marked to_confirm)`, origin: 'person', phrases: [person.name], numbers: [] }, notes));
  }
  for (const e of extra.filter((x) => x.id)) {
    const given = typed(e.words);
    facts.push(fact({ id: e.id, state: 'confirm_first', what: `"${e.id}" in site.json's list of what is unconfirmed`, origin: 'settings', ...given }, notes));
  }
  return { facts, problems, notes };
}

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
  const numbers = [...new Map(f.numbers.map((n) => [`${n.core}|${n.unit}`, n])).values()];
  return { ...f, phrases, numbers };
}

// What the build looks for, for the build's record: a reader of build.json can see what
// was watched, and what an entry of the settings narrowed.
export const watchList = (facts) => facts.map((f) => ({ id: f.id, from: f.origin, state: f.state, words: f.phrases.map((p) => p.text), figures: f.numbers.map((n) => (n.unit ? `${n.core} with its unit` : n.core)), ...(f.narrowed ? { narrowed_in_settings: true } : {}) }));

// A function that reads one text and returns each place where a waiting fact stands in it:
// { fact, words, end }, `end` being the place in the text right after the find.
export function watcher(facts) {
  const numbers = new Map();
  const phrases = [];
  for (const f of facts) {
    for (const n of f.numbers) numbers.set(n.core, [...(numbers.get(n.core) || []), { fact: f, unit: n.unit }]);
    for (const p of f.phrases) phrases.push({ ...p, fact: f });
  }
  const look = (given, shapes = SHAPES) => {
    const text = String(given ?? '');
    if (!text.trim() || (!numbers.size && !phrases.length)) return [];
    // Digits of full width are the same digits.
    const t = blank(text, shapes).replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const out = [];
    if (numbers.size && /\d/.test(t)) {
      for (const m of t.matchAll(NUMBER)) {
        const n = numberOf(m);
        for (const w of numbers.get(n.core) || []) if (!w.unit || n.unit) out.push({ fact: w.fact, words: n.words.trim(), end: n.end });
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
    return out.sort((a, b) => a.end - b.end);
  };
  // In markup, "&amp;" is one character of the text and no word.
  look.markup = (text) => look(text, [...SHAPES, ...ENTITY]);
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
// Head tags whose content is a setting or an address, not a sentence.
const FORMAL_META = new Set(['viewport', 'robots', 'generator', 'twitter:card', 'twitter:image', 'og:type', 'og:locale', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'article:published_time', 'article:modified_time']);
// Names in schema data and feeds under which the build writes a count, a size or a moment of its own.
const BUILT = new Set(['dateModified', 'datePublished', 'date_published', 'date_modified', 'width', 'height', 'position', 'numberOfItems', 'wordCount', 'copyrightYear']);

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
function readJson(value, key, ctx) {
  const { look, say, can, where } = ctx;
  if (typeof key === 'string' && BUILT.has(key)) return value;
  // "@type" and "@id" hold a name or an address of the vocabulary; "@graph" holds the nodes, and is read.
  if (typeof key === 'string' && key.startsWith('@') && (value === null || typeof value !== 'object')) return value;
  if (Array.isArray(value)) return value.map((v) => readJson(v, key, ctx)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const r = readJson(v, k, ctx);
      // A list that lost its last entry goes with it: schema data holds no empty list.
      if (r !== undefined && !(Array.isArray(r) && !r.length && Array.isArray(v) && v.length)) out[k] = r;
    }
    return out;
  }
  if (typeof value === 'string' && /_html$/.test(key ?? '')) return readHtml(value, { ...ctx, where: `${where}, "${key}"` });
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const text = String(value);
  const hits = look(text);
  if (!hits.length) return value;
  const place = `${where}, "${key}"`;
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
  const inside = (el, test) => { for (let a = el; a && a !== root; a = a.parent) if (test(a)) return a; return null; };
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
        if (name === 'meta' && (a.name !== 'content' || FORMAL_META.has(metaName))) continue;
        const hits = look.markup(a.value);
        if (!hits.length) continue;
        const place = `${where}, ${metaName ? `the ${metaName} tag` : `"${a.name}" of a <${name}>`}`;
        const has = a.value.includes(MARK.trim());
        // A mark of the build's own (data-...) holds a name that tests look for, and a field's value
        // is sent with a form: both are read, and never changed.
        const markable = !has && !a.name.startsWith('data-') && a.name !== 'value' && hits.every((h) => can(h.fact));
        for (const h of hits) say({ ...h, place, around: around(a.value, h.end), marked: has || markable });
        if (markable) part.s = part.s.replace(a.whole, () => withMark(a));
      }
      // Words kept for a screen reader alone (class sr-only) are read like the rest, and take the mark last.
      const el = { name, parent: top, marked: false, own: attrs.some((a) => a.name === 'data-stat') || get('data-part') === 'quote', unseen: /(^|\s)sr-only(\s|$)/.test(get('class') || '') };
      if (/(^|\s)to-confirm(\s|$)/.test(get('class') || '')) for (let a = top; a && a !== root; a = a.parent) a.marked = true;
      if (!VOID.has(name) && !t.endsWith('/>')) top = el;
      continue;
    }
    // Text. A time element is a date the build wrote from the page's own "updated" or "date" line.
    if (!part.text.trim()) { if (part.text) tight = false; continue; }
    if (inside(top, (a) => a.name === 'time')) continue;
    // A figure with its label, or a quotation with its signature, is one piece; else the nearest
    // paragraph, heading or list item; else the nearest element that is more than a few words in a
    // sentence. Text that stands in no element at all is one piece up to the next such element.
    const holder = inside(top, (a) => a.own) || inside(top, (a) => BLOCKS.has(a.name)) || inside(top, (a) => !INLINE.has(a.name));
    if (!holder && !tight) run = { name: '#text', marked: false };
    const scope = holder || run;
    part.glue = tight;
    part.unseen = Boolean(inside(top, (a) => a.unseen));
    tight = true;
    scopes.set(scope, [...(scopes.get(scope) || []), part]);
  }
  for (const [scope, list] of scopes) {
    // The piece is read as one text, so that a name with a word of it in italics, or a
    // sentence with a link in it, is still the name and the sentence.
    const starts = [];
    let whole = '';
    for (const part of list) {
      const between = !whole.length || part.glue ? '' : ' ';
      starts.push(whole.length + between.length);
      whole += between + part.text;
    }
    const hits = look.markup(whole);
    if (!hits.length) continue;
    const place = `${where}, ${scope.name === 'title' ? 'the title' : scope.name.startsWith('#') ? 'its text' : `a <${scope.name}>`}`;
    const has = scope.marked;
    const markable = !has && hits.every((h) => can(h.fact));
    for (const h of hits) say({ fact: h.fact, words: h.words, end: h.end, place, around: around(whole, h.end), marked: has || markable });
    if (!markable) continue;
    // The mark stands after the last find, in the part of the text that find ends in. A draft's
    // mark is there to be seen: where the piece holds the find both in sight and in words for a
    // screen reader alone (a figure, and its source link's hidden name), the last one in sight takes it.
    const partAt = (end) => { let k = starts.length - 1; while (k > 0 && starts[k] >= end) k--; return k; };
    const inSight = hits.filter((h) => !list[partAt(h.end)].unseen);
    const end = (inSight.length ? inSight : hits).at(-1).end;
    const k = partAt(end);
    const part = list[k];
    const at = markPlace(part.text, Math.min(part.text.length, end - starts[k]));
    part.text = `${part.text.slice(0, at)}${PLAIN.has(scope.name) ? MARK : ` <span class="to-confirm">${S.toConfirm}</span>`}${part.text.slice(at)}`;
    scope.marked = true;
  }
  return parts.map((p) => (p.text !== undefined ? p.text : p.s)).join('');
}

// XML: a feed, or a picture drawn in SVG. Text is read where it stands; a CDATA section of a
// feed holds a page's markup and is read as one. In a picture nothing can be marked.
const XML_TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[a-zA-Z][^>]*>|<![^>]*>/g;
// Elements whose text is a moment the build wrote, or code.
const XML_BUILT = new Set(['lastmod', 'pubdate', 'lastbuilddate', 'updated', 'published', 'style', 'script']);
// Attributes of a feed that hold an address, a size or a setting. Every other one is read.
const XML_FORMAL = new Set(['xmlns', 'version', 'encoding', 'standalone', 'length', 'url', 'ispermalink', 'domain', 'xml:lang', 'xml:base']);
// A picture's attributes are measures and paths, bar the few that hold words for a reader.
const PICTURE_WORDS = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'title', 'alt', 'xlink:title']);
function readXml(src, ctx) {
  const { look, say, can, where, picture = false } = ctx;
  let out = '', last = 0;
  const open = [];
  const text = (given) => {
    if (!given.trim() || XML_BUILT.has(open.at(-1))) return given;
    const t = plainChars(given);
    const hits = look.markup(t);
    if (!hits.length) return t;
    const place = `${where}, ${open.length ? `<${open.at(-1)}>` : 'its text'}`;
    const has = t.includes(MARK.trim());
    const markable = !has && !picture && hits.every((h) => can(h.fact));
    for (const h of hits) say({ ...h, place, around: around(t, h.end), marked: has || markable, picture });
    return markable ? t.replace(/\s*$/, (end) => MARK + end) : t;
  };
  for (const m of src.matchAll(XML_TOKEN)) {
    out += text(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) { out += picture ? m[0] : `<![CDATA[${readHtml(m[1], { ...ctx, where: `${where}, <${open.at(-1) || 'text'}>` })}]]>`; continue; }
    const tag = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(m[0]);
    if (!tag) { out += m[0]; continue; }
    const name = tag[2].toLowerCase();
    let written = m[0];
    for (const a of tag[1] ? [] : attributesOf(m[0].slice(tag[0].length))) {
      if (a.value === undefined || !a.value.trim()) continue;
      if (picture ? !PICTURE_WORDS.has(a.name) : FORMAL.has(a.name) || XML_FORMAL.has(a.name) || a.name.startsWith('xmlns:')) continue;
      const hits = look.markup(plainChars(a.value));
      if (!hits.length) continue;
      const has = a.value.includes(MARK.trim());
      const markable = !has && !picture && hits.every((h) => can(h.fact));
      for (const h of hits) say({ ...h, place: `${where}, "${a.name}" of a <${name}>`, around: around(a.value, h.end), marked: has || markable, picture });
      if (markable) written = written.replace(a.whole, () => withMark(a));
    }
    out += written;
    if (tag[1]) { const i = open.lastIndexOf(name); if (i >= 0) open.length = i; } else if (!m[0].endsWith('/>')) open.push(name);
  }
  return out + text(src.slice(last));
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
export const NOT_READ = { 'sitemap.xml': 'addresses and dates only', 'robots.txt': 'addresses only', _headers: 'settings for the host', _redirects: 'addresses only' };

// The gate. `pages` are the built pages ({ path, file, html }), `files` the other files by
// name, `pictures` the site's own SVG files by address. In a draft the pages and files are
// changed in place where a find was marked.
//   stops     finds that end this build: anything in a build to publish; in a draft, what
//             the brief says may not be shown at all
//   marked    finds a draft carries with their mark (the build set it, or a block had)
//   unmarked  finds a draft could not mark: words inside a picture, or in a mark of the build's own
export function exitGate({ pages, files, pictures = new Map(), facts, draft }) {
  const finds = [];
  if (!facts.length) return { stops: [], marked: [], unmarked: [] };
  const look = watcher(facts);
  const can = (fact) => draft && fact.state !== 'no';
  // As a person reads it: "&amp;" in the file is "&" in the message.
  const shown = (t) => String(t).replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'' }[e]));
  const ctx = (file, extra = {}) => ({ look, can, where: file, say: (f) => finds.push({ file, fact: f.fact, words: shown(f.words), place: f.place, around: shown(f.around), marked: f.marked, picture: Boolean(f.picture) }), ...extra });
  for (const p of pages) p.html = readHtml(p.html, ctx(p.file));
  for (const [name, text] of Object.entries(files)) {
    if (typeof text !== 'string' || !text || name in NOT_READ) continue;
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
export function readAgain(files, facts) {
  const pages = [], rest = {}, pictures = new Map();
  for (const [name, text] of Object.entries(files)) {
    if (/\.html?$/i.test(name)) pages.push({ file: name, html: text });
    else if (/\.svg$/i.test(name)) pictures.set(name, Buffer.from(text));
    else rest[name] = text;
  }
  const read = exitGate({ pages, files: rest, pictures, facts, draft: false });
  return [...read.stops, ...read.marked.filter((f) => f.fact.state === 'no')];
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
export const WAYS_OUT = 'Each of these is settled in one of three ways. The company confirms the line, and the brief says so (may_show: yes). Or the words come out of the content, or a line of the brief is given other words in site.json (organization.one_liner, organization.description, offers). Or, where the words found say something else, site.json says what to look for in that line\'s place (unconfirmed: the line\'s id, words, and instead: true)';
