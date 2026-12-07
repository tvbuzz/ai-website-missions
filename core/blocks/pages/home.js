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

// Every home page has a place for the business's proof: its figures, the names behind it and its
// cases. A section order that leaves them out (a brief drafted from an old site, say, or one
// direction's order) gets them where the direction's family puts them (theme/structure.js,
// proofAt): the proof bar, the case studies, and then a closing word from a customer with any
// figure not yet shown. Each is drawn only when the brief has proof this build may show, so a
// brief with none gets no empty section. What the copy says of a section (its heading, which lines
// it shows) is kept. Returns the order and the sections it added.
export const PROOF_SECTIONS = ['proof_bar', 'case_studies', 'results'];
const PICKED_KINDS = ['statistic', 'years_in_business', 'client_name', 'partner', 'certification', 'award', 'press', 'publication'];

// Where the copy picks the lines of proof a section shows, a line it picked in none of `copies`
// was held back on purpose: a section the core placed leaves it out too, and so does the file for
// AI assistants. A "show" list picks among figures and names (the proof bar's); a case-study list
// whose items name their lines (items: proof: p10) picks among the cases. Only lines of a kind the
// copy picks among are held back. The ids, or none where no copy picks.
export function heldBack(brief, copies) {
  const parts = copies.flatMap((c) => Object.entries(c || {}));
  const ids = new Set(brief.proof.map((p) => p.id));
  const shown = parts.flatMap(([, x]) => (Array.isArray(x?.show) ? x.show : [])).filter((id) => ids.has(id));
  const cases = parts.filter(([type]) => type === 'case_studies').flatMap(([, x]) => (Array.isArray(x?.items) ? x.items.map((it) => it?.proof) : [])).filter((id) => ids.has(id));
  return brief.proof.filter((p) => (shown.length && PICKED_KINDS.includes(p.type) && !shown.includes(p.id))
    || (cases.length && p.type === 'case_study' && !cases.includes(p.id))).map((p) => p.id);
}
export function withProof(order, proofAt = {}) {
  const out = [...order];
  const added = [];
  const place = (type, after) => {
    if (out.includes(type)) return;
    const at = (after || []).map((t) => out.indexOf(t)).find((i) => i >= 0);
    out.splice((at ?? out.indexOf('hero')) + 1, 0, type);
    added.push(type);
  };
  place('proof_bar', proofAt.bar);
  place('case_studies', proofAt.cases);
  place('results', ['case_studies']);
  return { order: out, added };
}

export function home(ctx) {
  const { theme, page, brief } = ctx;
  const copy = copyFor(page.source, theme.direction);
  const placed = withProof(theme.sectionOrder, theme.structure.proofAt);
  // Every home page says what it costs, how it starts and how to reach the business
  // (blocks/buying.js): before the closing band or the form, or last, where the order does not place it.
  const close = placed.order.findIndex((t) => t === 'cta_band' || t === 'contact_form');
  const order = placed.order.includes('buying') ? placed.order
    : close < 0 ? [...placed.order, 'buying'] : [...placed.order.slice(0, close), 'buying', ...placed.order.slice(close)];
  if (order.filter((t) => t === 'hero').length !== 1) throw new BuildError('The home page needs exactly one hero section; the section order has ' + order.filter((t) => t === 'hero').length);
  if (!copy.hero?.headline) throw new BuildError('content/home.md: sections.hero.headline is missing');
  const leave = heldBack(brief, [copy]);
  const shown = [], empty = [];
  const out = order.map((type) => {
    if (!sections[type]) throw new BuildError(`The section order names "${type}", which the building blocks do not have (they have: ${Object.keys(sections).join(', ')})`);
    const d = placed.added.includes(type) && leave.length ? { ...(copy[type] || {}), leave } : copy[type] || {};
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
  // A place for proof that the core added and the brief had nothing for is no section the order asked for.
  page.emptySections = empty.filter((t) => !placed.added.includes(t));
  page.proofPlaced = placed.added.filter((t) => shown.includes(t));
  return html`${out}`;
}
