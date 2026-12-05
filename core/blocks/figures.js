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
import { toConfirm } from './parts.js';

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
  return { label: s.label, value: s.value, item, source };
}

// Headline figures, as a list of value and label. `fallback` is the source of a figure that names none.
export function figures(ctx, stats, { cls = '', fallback } = {}) {
  const list = (stats || []).map((s) => entry(ctx, s, fallback)).filter(Boolean);
  if (!list.length) return '';
  return html`<dl class="figures ${cls}">${list.map((s) => html`<div data-stat><dt>${s.label}${s.item ? toConfirm(s.item, S) : ''}</dt><dd>${s.value}</dd>${s.source ? html`<dd class="figure__source">${sourceMark(s.source, `${s.value} ${s.label}`)}</dd>` : ''}</div>`)}</dl>`;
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
  return html`<figure class="quote ${cls}" data-part="quote"><blockquote><p>${words}${toConfirm(item, S)}</p></blockquote>${signer ? html`<figcaption>${signer}</figcaption>` : ''}</figure>`;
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
