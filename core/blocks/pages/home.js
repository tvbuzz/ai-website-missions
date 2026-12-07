// The home page: the sections the brief (or the chosen direction) lists, in that order.
import { html, BuildError } from '../../foundation/util.js';
import { sections } from '../sections.js';
import { quotation, quoteFor } from '../figures.js';

// One site's words, and where a direction says something of its own. The copy's "directions"
// may give any section other words for one direction (most often the first screen: its
// headline, lead and figures). They are laid over the shared words field by field, so three
// directions are one site's content with three openings, not three sites.
export function copyFor(source, direction) {
  const base = source.sections || {};
  const own = direction ? source.directions?.[direction.id]?.sections || {} : {};
  const out = { ...base };
  for (const [type, { leave_out: without = [], ...fields }] of Object.entries(own)) {
    out[type] = { ...(base[type] || {}), ...fields };
    // A direction may also leave a shared field out (leave_out: [eyebrow]).
    for (const field of without) if (!(field in fields)) delete out[type][field];
  }
  return out;
}

// The same for an inside page: the few words of its opening and its closing call that one
// direction says its own way. What a search engine or an AI assistant reads of the page (its
// title, its description, its questions, its figures) is one text in every direction.
export const PAGE_WORDS = ['eyebrow', 'headline', 'lead', 'full_title', 'cta', 'image', 'figures_heading', 'people_heading', 'form_heading', 'button'];
export function wordsFor(source, direction) {
  const own = direction ? source.directions?.[direction.id] : null;
  if (!own) return source;
  const { leave_out: without = [], ...fields } = own;
  const out = { ...source, ...fields };
  for (const field of without) if (!(field in fields) && PAGE_WORDS.includes(field)) delete out[field];
  return out;
}

export function home(ctx) {
  const { theme, page, brief } = ctx;
  const copy = copyFor(page.source, theme.direction);
  // Every home page says what it costs, how it starts and how to reach the business
  // (blocks/buying.js): before the closing band or the form, or last, where the order does not place it.
  const close = theme.sectionOrder.findIndex((t) => t === 'cta_band' || t === 'contact_form');
  const order = theme.sectionOrder.includes('buying') ? theme.sectionOrder
    : close < 0 ? [...theme.sectionOrder, 'buying'] : [...theme.sectionOrder.slice(0, close), 'buying', ...theme.sectionOrder.slice(close)];
  if (order.filter((t) => t === 'hero').length !== 1) throw new BuildError('The home page needs exactly one hero section; the section order has ' + order.filter((t) => t === 'hero').length);
  if (!copy.hero?.headline) throw new BuildError('content/home.md: sections.hero.headline is missing');
  const shown = [], empty = [];
  const out = order.map((type) => {
    if (!sections[type]) throw new BuildError(`The section order names "${type}", which the building blocks do not have (they have: ${Object.keys(sections).join(', ')})`);
    const d = copy[type] || {};
    const part = sections[type](ctx, d);
    (part ? shown : empty).push(type);
    if (!part) return '';
    // A customer's quotation that the copy places with this section (quote: p12). A section
    // that shows quotations itself has shown it already, and it is not said twice.
    const quote = d.quote != null && !ctx.shown.has(d.quote) ? quoteFor(ctx, d.quote) : null;
    return quote ? html`${part}<div class="section section--quote section--tight"><div class="wrap">${quotation(ctx, quote)}</div></div>` : part;
  });
  const missing = brief.content.home_sections.filter((s) => s.required && !shown.includes(s.type)).map((s) => s.type);
  if (missing.length) throw new BuildError(`The brief requires these home sections, and the build could not show them (not in the section order, or no content for them): ${missing.join(', ')}`);
  page.sections = shown;
  page.emptySections = empty;
  return html`${out}`;
}
