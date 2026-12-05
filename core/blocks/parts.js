// Small pieces the building blocks share.
import { html, raw } from '../foundation/util.js';
import { inlineMarkdown } from '../foundation/markdown.js';

const GRID = { 'grid-cards': 'grid--cards', 'grid-single-column': 'grid--single', 'grid-ruled-columns': 'grid--ruled', 'grid-asymmetric': 'grid--asym' };
export const gridClass = (theme) => GRID[theme.templates.grid] || 'grid--cards';

// A button that carries one of the brief's actions says which (data-action), so a rule's test can find it.
export const btn = (a, cls = '') => (a ? html`<a class="btn ${cls}" href="${a.href}"${a.action ? raw(` data-action="${a.action === 'primary' ? 'primary' : 'secondary'}"`) : ''}>${a.label}</a>` : '');
export const eyebrow = (t) => (t ? html`<p class="eyebrow">${t}</p>` : '');
// Headings and short lines may carry *emphasis*; nothing else gets through.
export const inline = (t) => raw(inlineMarkdown(t));

export function sectionHead(d = {}, level = 'h2') {
  if (!d.heading) return '';
  return html`<div class="section__head">${eyebrow(d.eyebrow)}<${raw(level)}>${inline(d.heading)}</${raw(level)}>${d.lead ? html`<p class="lead">${inline(d.lead)}</p>` : ''}</div>`;
}

export function section(type, inner, { cls = '' } = {}) {
  return html`<section class="section section--${type} ${cls}" data-section="${type}"><div class="wrap">${inner}</div></section>`;
}

export function grid(ctx, list, render, { cls = '' } = {}) {
  return html`<ul class="grid ${gridClass(ctx.theme)} ${cls}" role="list">${list.map((x, i) => html`<li class="item">${render(x, i)}</li>`)}</ul>`;
}

export const toConfirm = (p, S) => (p.may_show === 'confirm_first' ? html` <span class="to-confirm">${S.toConfirm}</span>` : '');
