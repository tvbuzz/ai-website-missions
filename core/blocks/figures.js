// Figures and quotations: every number a page shows, and where it comes from.
//
// A figure is marked data-stat. What names its source sits inside it and is marked
// data-source: a link to the source, or plain words when there is no page to link to.
// A figure of the copy can name a line of the brief's proof (proof: p3). The brief then
// decides whether it may be shown at all, a draft marks it "to confirm", and the source
// is the one the brief gives. A proof item's note is the interviewer's remark to the
// team: no block prints it.
import { html, raw, BuildError } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { isExternal } from '../foundation/urls.js';
import { inlineMarkdown } from '../foundation/markdown.js';
import { numbersOf, folded, IDIOM } from '../foundation/unconfirmed.js';

// The mark beside what waits to be confirmed, in a draft.
export const toConfirm = (p, S0 = S) => (p.may_show === 'confirm_first' ? html` <span class="to-confirm">${S0.toConfirm}</span>` : '');

const stop = (message) => { const e = new BuildError(message); e.unplaced = true; return e; };

// The brief's proof item that a line of the copy names, and whether this build may show it.
export function proofFor(ctx, id) {
  if (id == null) return { item: null, shown: true };
  const item = ctx.brief.proof.find((p) => p.id === id);
  if (!item) throw stop(`the copy names the proof item "${id}", which the brief does not have (it has: ${ctx.brief.proof.map((p) => p.id).join(', ') || 'none'})`);
  const shown = ctx.proof.includes(item);
  if (!shown) ctx.page.held.add(id);
  return { item, shown };
}

// Where a figure comes from: the copy's own source, else the brief's. Nothing when neither names one.
export function sourceOf(given, item) {
  if (given?.label) return { label: given.label, href: given.href };
  if (item?.source_url) return { label: S.source, href: item.source_url };
  return null;
}

// `about` is read out after the visible words, so that ten links called "Source" can be told apart.
export function sourceMark(source, about) {
  if (!source) return '';
  if (!source.href) return html`<span class="source" data-source>${source.label}</span>`;
  const outside = isExternal(source.href);
  return html`<a class="source" data-source href="${source.href}"${outside ? raw(' rel="noopener noreferrer"') : ''}>${source.label}${about ? html`<span class="sr-only">: ${about}</span>` : ''}</a>`;
}

// One figure of the copy, { label, value, proof?, source? }, ready to show; null when its proof may not be shown.
function entry(ctx, s, fallback) {
  const { item, shown } = proofFor(ctx, s.proof);
  if (!shown) return null;
  if (item) ctx.shown.add(item.id);
  const source = sourceOf(s.source, item) || fallback || null;
  if (!source) ctx.page.unsourced.push(`${s.value} ${s.label}`);
  return { label: s.label, value: s.value, note: s.note, item, source };
}

// Whether a figure of these may be shown in this build, without marking any held or shown. One
// that names a line the brief does not have counts: drawing it stops the build with the reason.
export const anyShown = (ctx, stats) => (stats || []).some((s) => s.proof == null || !ctx.brief.proof.some((p) => p.id === s.proof) || ctx.proof.some((p) => p.id === s.proof));

// Headline figures, as a list of value and label. `fallback` is the source of a figure that names none.
// A figure may carry a note of its own (note: "by the client's own count"): it stands under
// that figure's label, and nowhere else. `max` shows the first few only.
export function figures(ctx, stats, { cls = '', fallback, max } = {}) {
  const list = (stats || []).map((s) => entry(ctx, s, fallback)).filter(Boolean).slice(0, max ?? Infinity);
  if (!list.length) return '';
  return html`<dl class="figures ${cls}">${list.map((s) => html`<div data-stat><dt>${s.label}${s.item ? toConfirm(s.item, S) : ''}</dt><dd>${s.value}</dd>${s.note ? html`<dd class="figure__note">${s.note}</dd>` : ''}${s.source ? html`<dd class="figure__source">${sourceMark(s.source, `${s.value} ${s.label}`)}</dd>` : ''}</div>`)}</dl>`;
}

// A short line of the copy: a headline, a lead, a heading, an item's sentence. It may carry
// *emphasis* and a link. A number in it that states what a line of the brief's proof states is a
// figure like any other: it is marked data-stat and carries that line's source, and in a draft the
// mark of a line that waits. (In a build to publish a line that waits is not among ctx.proof: the
// number stays plain text, and the gate at the build's exit reads it with its sentence.)
//
// The same number is not enough: "38% of owners never read their meter" says nothing of a case
// whose heating hours were cut 38%, and a street number or a telephone number that ends in 2012
// is not the year since when the company has worked. A visitor who follows the link must find a
// source that says what the sentence says. So the number must also be said the same way:
//   - with the same unit ("38%" is not "38 minutes", "£2012" is not the year 2012), and
//   - with the line's own words about it, two at least. They are counted in the statement that holds
//     the number on each side: up to a full stop or a semicolon, and in the line also up to a colon,
//     which the intake puts after the name of a case. Each word of the line's statement that the
//     sentence's statement also holds counts one, a small word ("since", "of") none. The word right
//     after the number, the same in both, counts one more: it most often says what is counted ("400
//     buildings"). The word right before it, where it is a small word and the same in both, counts
//     one ("since 2012", "from 240"). Another figure of the same line in the sentence counts two
//     ("from 240 to 60").
//   - A sentence that says the number went the other way ("up 27%" where the line says "down
//     27%": the word of a direction nearest the number) states another fact, whatever words it
//     shares. So does one that says what the number is a share of where the line says another
//     thing, or nothing ("38% of owners" against "heating hours cut 38%").
//   - "24/7" is a way of saying "at all hours", in a line or in a sentence: it holds no figure. And
//     a number is read as the rest of the build reads it, so "Q1 '24" holds no 24, also where the
//     apostrophe is written as an entity (&#39;) that ends a run of words.
// Where two lines hold the same number, the one the sentence states best gives the source. A
// number that states no line stays plain text, and is still read by the rule on unconfirmed facts.
// This reads words, not meaning: a sentence that repeats two of a line's words about the same
// number may still mean something else, and leaving a number plain is the safe side of a doubt.
const telling = (n) => n.core.replace(/\D/g, '').length >= 2 || n.unit;
// What a number counts in, as one word: "%", a currency's sign, "x" (times, -fold), "k", "m", "bn".
const unitOf = (n) => {
  const w = n.words.trim().toLowerCase();
  const sign = /[£$€]/.exec(w)?.[0] || '';
  const tail = /%|per ?cent/.test(w) ? '%' : /(?:x|×|times|fold)$/.test(w) ? 'x' : /\d\s?(k|m|bn)$/.exec(w)?.[1] || '';
  return sign + tail;
};
const figureKey = (n) => `${n.core}|${unitOf(n)}`;
// Words that say nothing of what a number counts: they are no evidence that two sentences say the same thing.
const SMALL = new Set('a an the and or but nor of in on at by for from to with without into onto over under about around after before since until than then as per via is are was were be been being has have had do does did it its our we us you your their they them this that these those there here which who what when where how all each every some any no not only also just still more less most least up down out off very so such one'.split(' '));
const ARTICLES = new Set(['a', 'an', 'the']);
// Words that say which way a number went.
const UP = new Set('up rise rises rose risen rising grew grow grows grown growth increase increased increases gain gained gains higher more lift lifted raise raised boost boosted'.split(' '));
const DOWN = new Set('down cut cuts fell fall falls fallen drop dropped drops decrease decreased decreases reduce reduced reduction lower less fewer smaller shrank saved'.split(' '));
const stem = (w) => (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
// Where a statement ends: in the copy, at a full stop, a question, an exclamation or a semicolon;
// in a line of the proof, also at a colon.
const ENDS_COPY = /;|[.!?](?=\s|$)/g;
const ENDS_LINE = /[;:]|[.!?](?=\s|$)/g;
// What a text says about the number that stands in it from `start` to `end`.
function saidAbout(text, start, end, ends) {
  let from = 0, to = text.length;
  for (const m of text.matchAll(ends)) {
    if (m.index < start) from = m.index + 1;
    else if (m.index >= end) { to = m.index; break; }
  }
  const before = folded(text.slice(from, start)).split(' ').filter(Boolean);
  const after = folded(text.slice(end, to)).split(' ').filter(Boolean);
  const all = [...before, ...after];
  const figures = numbersOf(text.slice(from, to)).filter((n) => from + n.end - n.words.length !== start && telling(n)).map(figureKey);
  // The way the number went: the word of a direction nearest it, on either side. None where two
  // words that disagree stand as near.
  const way = (w) => (UP.has(w) ? 'up' : DOWN.has(w) ? 'down' : null);
  let went = null;
  for (let i = 0; i < Math.max(before.length, after.length) && !went; i++) {
    const a = way(before[before.length - 1 - i]), b = way(after[i]);
    went = a && b && a !== b ? 'both' : a || b;
  }
  // What a share is of: "38% of owners".
  const of = after[0] === 'of' ? after.slice(1).find((w) => /\p{L}/u.test(w) && !SMALL.has(w)) : null;
  return {
    words: new Set(all.filter((w) => /\p{L}/u.test(w) && !SMALL.has(w)).map(stem)),
    // The word right before the number where it is a small word, and the word right after it where it is not.
    before: SMALL.has(before.at(-1)) && !ARTICLES.has(before.at(-1)) ? before.at(-1) : null,
    after: after[0] && /\p{L}/u.test(after[0]) && !SMALL.has(after[0]) ? stem(after[0]) : null,
    figures: new Set(figures),
    went: went === 'both' ? null : went,
    of: of ? stem(of) : null,
  };
}
// How well what the copy says about a number states what a line of the proof says about it; 0 for not at all.
function weight(copy, line) {
  if ((line.went && copy.went && line.went !== copy.went) || line.of !== copy.of) return 0;
  let n = 0;
  for (const w of line.words) if (copy.words.has(w)) n += 1;
  if (line.before && line.before === copy.before) n += 1;
  if (line.after && line.after === copy.after) n += 1;
  for (const f of line.figures) if (copy.figures.has(f)) n += 2;
  return n;
}
const ENOUGH = 2;
// "24/7" left out of a text, its length kept so that places in it stay where they are.
const blankIdiom = (t) => t.replace(IDIOM, (m) => ' '.repeat(m.length));
// Entities that stand for a character a number must not follow (NUMBER's own rule in
// foundation/unconfirmed.js): an apostrophe, as in "Q1 '24".
const APOSTROPHE = /^&(?:#0*39|#x0*27|apos|rsquo|lsquo|#0*821[67]|#x0*201[89]);$/i;
function knownFigures(ctx) {
  if (ctx.known) return ctx.known;
  const known = new Map();
  for (const item of ctx.proof || []) {
    const source = sourceOf(null, item);
    // A source that is this very page says nothing: the number is left as it is.
    if (!source || [ctx.page.url, ctx.page.path].includes(source.href)) continue;
    const text = blankIdiom(item.text);
    for (const n of numbersOf(text)) {
      if (!telling(n)) continue;
      known.set(n.core, [...(known.get(n.core) || []), { item, unit: unitOf(n), source, said: saidAbout(text, n.end - n.words.length, n.end, ENDS_LINE) }]);
    }
  }
  return (ctx.known = known);
}
// The copy can also say which line a number states, so that the source is given, or withheld,
// for sure: [38%](proof:p8). The link's words are the number alone, as the sentence says it; the
// line must be in the brief and must hold that number, with the same unit, or the build stops.
// Such a number is a figure with that line's source, whatever words stand around it, and the words
// rule above is not asked. A line that waits is marked "to confirm" in a draft, as any figure of a
// waiting line is, and stops a build to publish: the sentence states it, and cannot leave it out.
// A line the brief says may never be shown stops every build. Nothing of "proof:p8" reaches the
// page: the reader, and the gate at the build's exit, read the sentence with the number alone.
const NAMED = /^<x-proof ref="([^"]*)">$/;
// [38%](proof:none) says that the number states no line: it stays plain text, and the words rule is
// not asked either. So a writer can withhold a source for sure, as well as give one.
export const NO_LINE = 'none';
// The link's words as a reader reads them: no tags, and each entity as its character ("48&#37;" is
// "48%", "&rsquo;24" is "’24"), so that the number and its unit are read as they are shown. An
// entity not known here stays as typed, and so is no number alone.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', pound: '£', euro: '€', dollar: '$', percnt: '%', rsquo: '’', lsquo: '‘' };
const plainOf = (markup) => markup.replace(/<[^>]*>/g, '').replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (m, d, h, n) => {
  if (d || h) { const c = parseInt(d || h, d ? 10 : 16); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m; }
  return ENTITIES[n.toLowerCase()] ?? m;
}).trim();
function named(ctx, ref, inner) {
  const words = plainOf(inner);
  const shown = `[${words}](proof:${ref})`;
  const items = ctx?.brief?.proof || [];
  const said = numbersOf(blankIdiom(words));
  if (said.length !== 1 || said[0].words.trim() !== words) throw stop(`the copy names the proof line "${ref}" with the words "${words}" (${shown}): the link's words must be one number alone, as the sentence says it ("38%", "2012", "£2,400")`);
  if (ref === NO_LINE) {
    if (items.some((p) => p.id === NO_LINE)) throw stop(`the copy writes ${shown}, and "${NO_LINE}" is both a line of the brief's proof and the word for "no line": give that line another id`);
    return null;
  }
  const item = items.find((p) => p.id === ref);
  if (!item) throw stop(`the copy names the proof line "${ref}" for ${words} (${shown}), and the brief has no such line (it has: ${items.map((p) => p.id).join(', ') || 'none'}; "proof:${NO_LINE}" says the number states no line)`);
  const n = said[0];
  if (!numbersOf(blankIdiom(item.text)).some((m) => m.core === n.core && unitOf(m) === unitOf(n))) {
    throw stop(`the copy names the proof line "${ref}" for ${words} (${shown}), and that line does not hold ${words}: it says "${item.text.length > 120 ? `${item.text.slice(0, 120)}…` : item.text}"`);
  }
  const { shown: may } = proofFor(ctx, ref);
  if (!may) {
    throw stop(item.may_show === 'confirm_first'
      ? `the copy states ${words} as the proof line "${ref}" (${shown}), which waits to be confirmed: a build to publish does not state it (a draft shows it marked "to confirm"). Confirm the line in the brief, or take the number out of this sentence`
      : `the copy states ${words} as the proof line "${ref}" (${shown}), which the brief says may not be shown. Take the number out of this sentence`);
  }
  return item;
}
// A line of the copy printed as plain words in a second place (the closing band's heading beside a
// page's text): the name of a proof line is taken out, and the number stays as the sentence says it.
export const unnamed = (text) => (typeof text === 'string' ? text.replace(/\[([^\]]*)\]\(\s*<?\s*proof\\?:[^)]*\)/gi, '$1') : text);
export function line(ctx, text) {
  const markup = inlineMarkdown(text, { proofs: true });
  const names = markup.includes('<x-proof ');
  if (!names && (!ctx?.proof || !/\d/.test(markup))) return raw(markup);
  const known = ctx?.proof ? knownFigures(ctx) : new Map();
  if (!names && !known.size) return raw(markup);
  const PIECE = /<[^>]*>|&[a-z0-9#]+;|[^<&]+/gi;
  // The line as a reader reads it, without its markup, and where each run of its words starts there.
  let plain = '';
  const at = new Map();
  for (const m of markup.matchAll(PIECE)) {
    if (m[0].startsWith('<')) continue;
    at.set(m.index, plain.length);
    plain += !m[0].startsWith('&') ? m[0] : APOSTROPHE.test(m[0]) ? "'" : ' ';
  }
  const read = blankIdiom(plain);
  const sourced = new Set(); // a proof line's source is given once in a line, at its first number
  // A figure: the number, the mark of a line that waits, and the line's source where this line of
  // the copy has not given it yet.
  const figure = (words, item, source) => {
    const first = !sourced.has(item.id);
    sourced.add(item.id);
    return first
      ? html`<span class="fig" data-stat>${raw(words)}${toConfirm(item, S)}${sourceMark(source, item.text.length > 90 ? `${item.text.slice(0, 90)}…` : item.text)}</span>`
      : html`<span class="fig">${raw(words)}</span>`;
  };
  let inLink = 0;
  let naming = null; // the proof line a link of the copy names, and its words so far
  // Only the words between tags are read; an entity (&#39;) is no number, and a number that is
  // already the text of a link keeps its link.
  return raw(markup.replace(PIECE, (part, offset) => {
    if (naming) {
      if (part !== '</x-proof>') { naming.words += part; return ''; }
      const item = named(ctx, naming.ref, naming.words);
      if (!item) { const { words } = naming; naming = null; return words; }
      const source = sourceOf(null, item);
      const away = source && [ctx.page?.url, ctx.page?.path].includes(source.href); // a source that is this very page says nothing
      const { words } = naming;
      naming = null;
      if ((!source || away) && !sourced.has(item.id)) ctx.page?.unsourced.push(`${plainOf(words)}: ${away ? `${item.id}'s source is this page` : `${item.id} has no source_url`}`);
      return String(figure(words, item, away ? null : source));
    }
    const opens = NAMED.exec(part);
    if (opens) { naming = { ref: opens[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), words: '' }; return ''; }
    if (part.startsWith('<')) { if (/^<a\b/i.test(part)) inLink += 1; else if (/^<\/a/i.test(part)) inLink -= 1; return part; }
    if (part.startsWith('&') || inLink > 0) return part;
    let out = '', last = 0;
    for (const n of numbersOf(part)) {
      const candidates = (known.get(n.core) || []).filter((k) => k.unit === unitOf(n));
      if (!candidates.length) continue;
      const words = n.words.trim();
      const start = n.end - n.words.length + n.words.indexOf(words);
      const from = at.get(offset) + start;
      // A run of words starts after a tag or an entity: the number is read with what stands before
      // it, as it is in one run ("Q1 '24", "v2.<em>5</em>"). A number of "24/7" is none.
      if (/[\p{L}\p{N}.,'’]/u.test(read[from - 1] || '') || read.slice(from, from + words.length) !== words) continue;
      const copy = saidAbout(read, from, from + words.length, ENDS_COPY);
      let hit = null, best = ENOUGH - 1;
      for (const k of candidates) { const w = weight(copy, k.said); if (w > best) { hit = k; best = w; } }
      if (!hit) continue;
      out += part.slice(last, start) + figure(words, hit.item, hit.source);
      last = start + words.length;
    }
    return out + part.slice(last);
  }));
}

// A sentence that holds a figure: a statistic of the brief's proof, a case study's result.
export function statedFigure(ctx, text, { item, source, tag = 'li', cls = '' } = {}) {
  if (item) ctx.shown.add(item.id);
  const from = sourceOf(source, item);
  if (!from) ctx.page.unsourced.push(text);
  return html`<${raw(tag)}${cls ? raw(` class="${cls}"`) : ''} data-stat>${text}${item ? toConfirm(item, S) : ''}${from ? html` ${sourceMark(from, text)}` : ''}</${raw(tag)}>`;
}

// The intake writes a quotation as one text: the words in quotation marks, then who said them.
// (Its note is a remark to the team, such as "ask before we print the name", and is never the caption.)
export function quoteParts(text) {
  const m = /^\s*["“«]([\s\S]+)["”»]\s*[,;:–—-]?\s*([^"“”«»]*)$/.exec(String(text));
  return m ? { words: m[1].trim(), signer: m[2].trim() } : { words: String(text).trim(), signer: '' };
}

export function quotation(ctx, item, { cls = '' } = {}) {
  ctx.shown.add(item.id);
  const { words, signer } = quoteParts(item.text);
  // Where the brief gives the quotation a source, the page links to it, as it does for a figure.
  const from = sourceOf(null, item);
  return html`<figure class="quote ${cls}" data-part="quote"><blockquote><p>${words}${toConfirm(item, S)}</p></blockquote>${signer || from ? html`<figcaption>${signer}${from ? html`${signer ? ' ' : ''}${sourceMark(from, signer || words.slice(0, 60))}` : ''}</figcaption>` : ''}</figure>`;
}

// The figure a list shows for a case study's page: marked by its own line of the brief's
// proof, and sourced where the figure itself comes from (the result's own source, the
// page's, the brief's). Only when none of those names a source is the case study's page the
// source: a link called "Source" should not lead back into the site that makes the claim.
export function caseFigure(ctx, p) {
  const c = p.caseStudy;
  if (!c.headline) return '';
  const named = sourceOf(c.headlineSource || p.source.sourceGiven, c.headlineItem || c.item);
  const source = named && ![p.url, p.path].includes(named.href) ? named : { label: S.theCaseStudy, href: p.path };
  return statedFigure(ctx, c.headline, { item: c.headlineItem || c.item, source, tag: 'p', cls: 'item__result' });
}

// A case study's results as figures, for its own page and for a place that features it (the
// proof-led first screen, the first of a list). On the case's own page a result with no source
// says "from this case study"; anywhere else the case's page is where the figure comes from.
export function caseResults(ctx, p, { cls = 'figures--row', max } = {}) {
  const s = p.source;
  const item = p.caseStudy?.item;
  const own = ctx.page === p;
  const named = sourceOf(s.sourceGiven, item);
  const fallback = named && ![p.url, p.path].includes(named.href) ? named : own ? { label: S.fromThisCaseStudy } : { label: S.theCaseStudy, href: p.path };
  return figures(ctx, s.results, { cls, fallback, max });
}

// Figures on a page that is no case study: a service, the company's page, a plain page, a
// landing page. The same rule as everywhere: a figure names a line of the brief's proof or
// its own source, an unconfirmed one is left out of a build to publish and marked in a draft.
export function pageFigures(ctx) {
  const s = ctx.page.source;
  const list = figures(ctx, s.figures, { cls: 'figures--row' });
  if (!list) return '';
  return html`<section class="section section--results section--tight" data-section="results"><div class="wrap">${s.figures_heading ? html`<h2 class="h3">${s.figures_heading}</h2>` : ''}${list}</div></section>`;
}

// The quotation a section's copy asks for (quote: p12), or the first one the brief allows.
export function quoteFor(ctx, id, { first = false, leave } = {}) {
  if (id != null) { const { item, shown } = proofFor(ctx, id); return shown ? item : null; }
  return first ? ctx.proof.find((p) => p.type === 'testimonial' && !ctx.shown.has(p.id) && !leave?.includes(p.id)) || null : null;
}

// The ids a section's copy lists under "show", checked against what exists; null when it lists none.
export function shownIds(list, known, what) {
  if (!list) return null;
  const unknown = list.filter((id) => !known.includes(id));
  if (unknown.length) throw stop(`the copy lists ${unknown.map((x) => `"${x}"`).join(', ')} under "show", and the brief has no such ${what} (it has: ${known.join(', ') || 'none'})`);
  return list;
}
