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
import { numbersOf } from '../foundation/unconfirmed.js';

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

// Headline figures, as a list of value and label. `fallback` is the source of a figure that names none.
// A figure may carry a note of its own (note: "by the client's own count"): it stands under
// that figure's label, and nowhere else. `max` shows the first few only.
export function figures(ctx, stats, { cls = '', fallback, max } = {}) {
  const list = (stats || []).map((s) => entry(ctx, s, fallback)).filter(Boolean).slice(0, max ?? Infinity);
  if (!list.length) return '';
  return html`<dl class="figures ${cls}">${list.map((s) => html`<div data-stat><dt>${s.label}${s.item ? toConfirm(s.item, S) : ''}</dt><dd>${s.value}</dd>${s.note ? html`<dd class="figure__note">${s.note}</dd>` : ''}${s.source ? html`<dd class="figure__source">${sourceMark(s.source, `${s.value} ${s.label}`)}</dd>` : ''}</div>`)}</dl>`;
}

// A short line of the copy: a headline, a lead, a heading, an item's sentence. It may carry
// *emphasis* and a link. A number in it that a line of the brief's proof holds is a figure like
// any other: it is marked data-stat and carries that line's source, and in a draft the mark of a
// line that waits. (In a build to publish a line that waits is not among ctx.proof: the number
// stays plain text, and the gate at the build's exit stops on it.) A number is the proof
// line's when it is the same number, with its unit where the line gives one: the gate's rule.
const telling = (n) => n.core.replace(/\D/g, '').length >= 2 || n.unit;
function knownFigures(ctx) {
  if (ctx.known) return ctx.known;
  const known = new Map();
  for (const item of ctx.proof || []) {
    const source = sourceOf(null, item);
    // A source that is this very page says nothing: the number is left as it is.
    if (!source || [ctx.page.url, ctx.page.path].includes(source.href)) continue;
    for (const n of numbersOf(item.text)) if (telling(n)) known.set(n.core, [...(known.get(n.core) || []), { item, unit: n.unit, source }]);
  }
  return (ctx.known = known);
}
export function line(ctx, text) {
  const markup = inlineMarkdown(text);
  if (!ctx?.proof || !/\d/.test(markup)) return raw(markup);
  const known = knownFigures(ctx);
  if (!known.size) return raw(markup);
  const sourced = new Set(); // a proof line's source is given once in a line, at its first number
  let inLink = 0;
  // Only the words between tags are read; an entity (&#39;) is no number, and a number that is
  // already the text of a link keeps its link.
  return raw(markup.replace(/<[^>]*>|&[a-z0-9#]+;|[^<&]+/gi, (part) => {
    if (part.startsWith('<')) { if (/^<a\b/i.test(part)) inLink += 1; else if (/^<\/a/i.test(part)) inLink -= 1; return part; }
    if (part.startsWith('&') || inLink > 0) return part;
    let out = '', last = 0;
    for (const n of numbersOf(part)) {
      const hit = (known.get(n.core) || []).find((k) => !k.unit || n.unit);
      if (!hit) continue;
      const words = n.words.trim();
      const start = n.end - n.words.length + n.words.indexOf(words);
      const first = !sourced.has(hit.item.id);
      sourced.add(hit.item.id);
      out += part.slice(last, start) + (first
        ? html`<span class="fig" data-stat>${raw(words)}${toConfirm(hit.item, S)}${sourceMark(hit.source, hit.item.text.length > 90 ? `${hit.item.text.slice(0, 90)}…` : hit.item.text)}</span>`
        : html`<span class="fig">${raw(words)}</span>`);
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
export function quoteFor(ctx, id, { first = false } = {}) {
  if (id != null) { const { item, shown } = proofFor(ctx, id); return shown ? item : null; }
  return first ? ctx.proof.find((p) => p.type === 'testimonial' && !ctx.shown.has(p.id)) || null : null;
}

// The ids a section's copy lists under "show", checked against what exists; null when it lists none.
export function shownIds(list, known, what) {
  if (!list) return null;
  const unknown = list.filter((id) => !known.includes(id));
  if (unknown.length) throw stop(`the copy lists ${unknown.map((x) => `"${x}"`).join(', ')} under "show", and the brief has no such ${what} (it has: ${known.join(', ') || 'none'})`);
  return list;
}
