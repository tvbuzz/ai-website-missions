// Inside pages: service or product, about, contact, landing, legal, thank-you, a plain page,
// a case study and the list of them, not found.
import { html, raw } from '../../foundation/util.js';
import { S } from '../../foundation/strings.js';
import { leadForm } from '../../foundation/forms/lead-form.js';
import { pageHero } from '../hero.js';
import { breadcrumb, a } from '../frame.js';
import { ctaBand, faq, people, offerBox } from '../sections.js';
import { section, sectionHead, grid, toConfirm } from '../parts.js';
import { figures, statedFigure, sourceOf } from '../figures.js';

const opening = (ctx, extra = {}) => {
  const s = ctx.page.source;
  return pageHero(ctx, { crumbs: breadcrumb(ctx), eyebrow: s.eyebrow, headline: s.headline || ctx.page.title, lead: s.lead || ctx.page.description, ...extra });
};
const prose = (ctx) => (ctx.page.bodyHtml ? html`<div class="prose">${raw(ctx.page.bodyHtml)}</div>` : '');
const offerFor = (ctx) => ctx.site.leadOffers.find((o) => o.key === [].concat(ctx.page.source.lead_offers || [])[0]);
const faqSection = (ctx) => (ctx.page.source.faq?.length ? section('faq', faq(ctx, ctx.page.source.faq), { cls: 'section--narrow' }) : '');

export function service(ctx) {
  const offer = offerFor(ctx);
  return html`${opening(ctx, { action: ctx.actions.primary })}
${section('body', html`${prose(ctx)}${offer ? offerBox(ctx, offer, { form: true, id: 'offer' }) : ''}`, { cls: 'section--narrow' })}
${faqSection(ctx)}
${ctaBand(ctx, ctx.page.source.cta)}`;
}

export function about(ctx) {
  const s = ctx.page.source;
  return html`${opening(ctx)}
${section('body', prose(ctx), { cls: 'section--narrow' })}
${ctx.site.people.length ? section('team', html`${sectionHead({ heading: s.people_heading || 'The people' })}${people(ctx)}`, { cls: 'tint' }) : ''}
${faqSection(ctx)}
${ctaBand(ctx, s.cta)}`;
}

export function contact(ctx) {
  const { site, page } = ctx;
  const s = page.source;
  const where = [site.address?.street, site.address?.locality, site.address?.region, site.address?.postal_code].filter(Boolean).join(', ');
  return html`${opening(ctx)}
${s.routes?.length ? section('routes', grid(ctx, s.routes, (r) => html`<h2 class="h3">${r.title}</h2>${r.text ? html`<p>${r.text}</p>` : ''}<p>${a({ href: r.href, label: r.label }, page)}</p>`)) : ''}
${section('contact_form', html`<div class="split"><div>${sectionHead({ heading: s.form_heading || 'Send us a message' })}${prose(ctx)}
<address class="contact-lines">${site.email ? html`<a href="mailto:${site.email}">${site.email}</a><br>` : ''}${site.telephone ? html`<a href="tel:${site.telephone.replace(/[^+\d]/g, '')}">${site.telephone}</a><br>` : ''}${where}</address></div>
${leadForm(ctx, { offers: [].concat(s.lead_offers || []), enquiry: true, button: s.button })}</div>`, { cls: 'tint' })}
${faqSection(ctx)}`;
}

export function landing(ctx) {
  const offer = offerFor(ctx);
  return html`${opening(ctx)}
${section('offer', html`<div class="split">${prose(ctx)}${offer ? offerBox(ctx, offer, { form: true, id: 'offer' }) : ''}</div>`)}
${faqSection(ctx)}`;
}

export function legal(ctx) {
  return html`${opening(ctx)}
${section('body', html`${prose(ctx)}<p class="meta">${S.updated} <time datetime="${ctx.page.modified}">${ctx.page.modifiedLong}</time></p>`, { cls: 'section--narrow' })}`;
}

export function thanks(ctx) {
  const next = ctx.page.source.next || [];
  return html`${opening(ctx)}
${section('body', html`${prose(ctx)}${next.length ? html`<ul class="next" role="list">${next.map((l) => html`<li>${a(l, ctx.page, 'btn btn--ghost')}</li>`)}</ul>` : ''}`, { cls: 'section--narrow' })}`;
}

// A page of words and nothing else the other kinds add: a method, a history, a statement.
export function page(ctx) {
  return html`${opening(ctx)}
${section('body', prose(ctx), { cls: 'section--narrow' })}
${faqSection(ctx)}
${ctaBand(ctx, ctx.page.source.cta)}`;
}

// One case study: what it was (facts), what came of it (results, each a figure with its
// source), then the account. A result that names no source of its own takes the page's,
// then the brief's for the proof line the page stands on; with none of those, the case
// study itself is where the figure comes from, and the page says so.
export function case_study(ctx) {
  const s = ctx.page.source;
  const item = ctx.page.caseStudy.item;
  // The brief's source for the proof line can be this very page: a link from a page to itself says nothing.
  const named = sourceOf(s.source, item);
  const fallback = named && ![ctx.page.url, ctx.page.path].includes(named.href) ? named : { label: S.fromThisCaseStudy };
  const results = figures(ctx, s.results, { cls: 'figures--row', fallback });
  return html`${opening(ctx, { eyebrow: s.eyebrow || S.caseStudy })}
${s.facts?.length || results ? section('results', html`${item?.may_show === 'confirm_first' ? html`<p class="case__state">${toConfirm(item, S)}</p>` : ''}
${s.facts?.length ? html`<dl class="facts">${s.facts.map((f) => html`<div><dt>${f.label}</dt><dd>${f.value}</dd></div>`)}</dl>` : ''}
${results}`, { cls: 'section--tight' }) : ''}
${section('body', prose(ctx), { cls: 'section--narrow' })}
${faqSection(ctx)}
${ctaBand(ctx, s.cta)}`;
}

// Every case study of the site, each with its first result.
export function case_studies(ctx) {
  const list = ctx.page.items;
  return html`${opening(ctx)}
${section('posts', html`${prose(ctx)}${list.length ? grid(ctx, list, (p) => html`<h2 class="h3"><a href="${p.path}">${p.title}</a></h2><p>${p.description}</p>${p.caseStudy.headline ? statedFigure(ctx, p.caseStudy.headline, { item: p.caseStudy.item, source: { label: S.theCaseStudy, href: p.path }, tag: 'p', cls: 'item__result' }) : ''}`) : html`<p>${S.noArticles}</p>`}`)}
${ctaBand(ctx, ctx.page.source.cta)}`;
}

export function notfound(ctx) {
  const { site } = ctx;
  const links = [{ href: '/', label: S.home }, { href: site.articles.path, label: site.articles.title }, ctx.actions.primary];
  return html`<section class="page-hero tint" data-section="hero"><div class="wrap"><h1>${S.notFoundTitle}</h1><p class="lead">${S.notFoundText}</p>
<ul class="next" role="list">${links.map((l) => html`<li><a class="btn btn--ghost" href="${l.href}">${l.label}</a></li>`)}</ul></div></section>`;
}
