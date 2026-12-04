// The home page: the sections the brief (or the chosen direction) lists, in that order.
import { html, BuildError } from '../../foundation/util.js';
import { sections } from '../sections.js';

export function home(ctx) {
  const { theme, page, brief } = ctx;
  const copy = page.source.sections || {};
  const order = theme.sectionOrder;
  if (order.filter((t) => t === 'hero').length !== 1) throw new BuildError('The home page needs exactly one hero section; the section order has ' + order.filter((t) => t === 'hero').length);
  if (!copy.hero?.headline) throw new BuildError('content/home.md: sections.hero.headline is missing');
  const shown = [], empty = [];
  const out = order.map((type) => {
    if (!sections[type]) throw new BuildError(`The section order names "${type}", which the building blocks do not have (they have: ${Object.keys(sections).join(', ')})`);
    const part = sections[type](ctx, copy[type] || {});
    (part ? shown : empty).push(type);
    return part || '';
  });
  const missing = brief.content.home_sections.filter((s) => s.required && !shown.includes(s.type)).map((s) => s.type);
  if (missing.length) throw new BuildError(`The brief requires these home sections, and the build could not show them (not in the section order, or no content for them): ${missing.join(', ')}`);
  page.sections = shown;
  page.emptySections = empty;
  return html`${out}`;
}
