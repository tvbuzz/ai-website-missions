// Small pieces the building blocks share.
import { html, raw } from '../foundation/util.js';
import { inlineMarkdown } from '../foundation/markdown.js';
import { line, toConfirm } from './figures.js';

export { line, toConfirm };

// The class of a list, by how it is arranged. The first four are the grid templates of the
// token table (grid-cards, grid-single-column, grid-ruled-columns, grid-asymmetric); the
// others are arrangements a block of its own kind can take (core/theme/structure.js).
const GRID = { 'grid-cards': 'grid--cards', 'grid-single-column': 'grid--single', 'grid-ruled-columns': 'grid--ruled', 'grid-asymmetric': 'grid--asym' };
const ARRANGED = { cards: 'grid--cards', ruled: 'grid--ruled', rows: 'grid--rows', feature: 'grid--asym', results: 'grid--cards grid--results', table: 'grid--table', list: 'grid--list' };
export const gridClass = (theme) => GRID[theme.templates.grid] || 'grid--cards';

// A button that carries one of the brief's actions says which (data-action), so a rule's test can find it.
export const btn = (a, cls = '') => (a ? html`<a class="btn ${cls}" href="${a.href}"${a.action ? raw(` data-action="${a.action === 'primary' ? 'primary' : 'secondary'}"`) : ''}>${a.label}</a>` : '');
export const eyebrow = (t) => (t ? html`<p class="eyebrow">${t}</p>` : '');
// Headings and short lines may carry *emphasis*; nothing else gets through. Where a block has
// the page's context at hand it uses line(ctx, text) instead, which also gives a number its source.
export const inline = (t) => raw(inlineMarkdown(t));
export const number = (i) => html`<p class="item__n" aria-hidden="true">${String(i + 1).padStart(2, '0')}</p>`;

export function sectionHead(ctx, d = {}, level = 'h2') {
  if (!d.heading) return '';
  return html`<div class="section__head">${eyebrow(d.eyebrow)}<${raw(level)}>${line(ctx, d.heading)}</${raw(level)}>${d.lead ? html`<p class="lead">${line(ctx, d.lead)}</p>` : ''}</div>`;
}

export function section(type, inner, { cls = '' } = {}) {
  return html`<section class="section section--${type} ${cls}" data-section="${type}"><div class="wrap">${inner}</div></section>`;
}

// A list of things, each drawn by `render`. Arranged by the theme's grid setting, or, where a
// block names one (as: 'rows'), by the arrangement the direction's structure gives that block.
export function grid(ctx, list, render, { cls = '', as } = {}) {
  return html`<ul class="grid ${ARRANGED[as] || gridClass(ctx.theme)} ${cls}" role="list">${list.map((x, i) => html`<li class="item">${render(x, i)}</li>`)}</ul>`;
}

// A picture beside a block's words (image: src, alt), while the direction's imagery setting
// leaves room for one more on this page. Past that limit the words stand alone, and the build says so.
export function picture(ctx, image, { cls = 'media', sizes = '(min-width: 60rem) 40vw, 100vw', priority = false } = {}) {
  if (!image) return '';
  if (ctx.page.pictures >= ctx.theme.structure.pictures) { ctx.page.picturesLeftOut.push(image.src); return ''; }
  ctx.page.pictures += 1;
  return html`<figure class="${cls}">${ctx.img(image.src, { alt: image.alt ?? '', sizes, priority })}</figure>`;
}
export function withPicture(ctx, image, inner) {
  const shown = picture(ctx, image);
  return shown ? html`<div class="with-media"><div>${inner}</div>${shown}</div>` : inner;
}

// Who wrote a page, for its byline: the person's name, linked to their page where there is one
// (their own for a person written out in the page's lines, the about page for one of site.json),
// and their job title. Without a person, the name given (the team's or the business's).
export function author(ctx, person, fallback) {
  if (!person) return html`<strong>${fallback}</strong>`;
  const href = person.written ? person.url : ctx.site.urls.aboutPath;
  const name = href ? html`<a href="${href}" rel="author">${person.name}</a>` : person.name;
  return html`<strong>${name}</strong>${person.jobTitle ? html`, ${person.jobTitle}` : ''}`;
}
