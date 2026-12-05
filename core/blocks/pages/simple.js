// Inside pages: service or product, about, contact, landing, legal, thank-you, not found.
import { html, raw } from '../../foundation/util.js';
import { S } from '../../foundation/strings.js';
import { leadForm } from '../../foundation/forms/lead-form.js';
import { pageHero } from '../hero.js';
import { breadcrumb, a } from '../frame.js';
import { ctaBand, faq, people, offerBox } from '../sections.js';
import { section, sectionHead, grid } from '../parts.js';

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

export function notfound(ctx) {
  const { site } = ctx;
  const links = [{ href: '/', label: S.home }, { href: site.articles.path, label: site.articles.title }, ctx.actions.primary];
  return html`<section class="page-hero tint" data-section="hero"><div class="wrap"><h1>${S.notFoundTitle}</h1><p class="lead">${S.notFoundText}</p>
<ul class="next" role="list">${links.map((l) => html`<li><a class="btn btn--ghost" href="${l.href}">${l.label}</a></li>`)}</ul></div></section>`;
}
