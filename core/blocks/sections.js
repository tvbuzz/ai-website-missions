// The sections a home page can be made of, one function each. A brief (or the
// chosen direction) lists which ones, in which order; the copy comes from the
// site's content; proof comes from the brief and is shown only if it may be.
// Each returns nothing when it has nothing to show.
import { html, raw } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { renderMarkdown } from '../foundation/markdown.js';
import { leadForm } from '../foundation/forms/lead-form.js';
import { btn, section, sectionHead, grid, inline, toConfirm } from './parts.js';
import { hero } from './hero.js';
import { figures, statedFigure, quotation, quoteFor, proofFor, sourceOf, sourceMark, shownIds, caseFigure } from './figures.js';
import { articleCard } from './cards.js';

// Proof that is a name, and proof that is a figure. A figure is shown with its source.
const NAMES = ['client_name', 'partner', 'certification', 'award', 'press', 'publication'];
const FIGURES = ['statistic', 'years_in_business'];
const pick = (list, ids) => (ids ? ids.map((id) => list.find((p) => p.id === id)).filter(Boolean) : list);

export const sections = {
  hero: (ctx, d) => hero(ctx, d),

  proof_bar(ctx, d) {
    // "show" picks which of the brief's proof lines stand here, and in which order.
    const ids = shownIds(d.show, ctx.brief.proof.map((p) => p.id), 'proof item');
    const all = pick(ctx.proof, ids);
    const figs = all.filter((p) => FIGURES.includes(p.type) && !ctx.shown.has(p.id));
    const names = all.filter((p) => NAMES.includes(p.type));
    if (!figs.length && !names.length) return null;
    return section('proof_bar', html`${d.heading ? html`<p class="proof-bar__label">${d.heading}</p>` : ''}
${figs.length ? html`<ul class="proof-bar proof-bar--figures" role="list">${figs.map((p) => statedFigure(ctx, p.text, { item: p }))}</ul>` : ''}
${names.length ? html`<ul class="proof-bar" role="list">${names.map((p) => html`<li>${p.text}${toConfirm(p, S)}${p.source_url ? html` ${sourceMark(sourceOf(null, p), p.text)}` : ''}</li>`)}</ul>` : ''}`, { cls: 'section--tight' });
  },

  problem(ctx, d) {
    if (!d.items?.length) return null;
    return section('problem', html`${sectionHead(d)}${grid(ctx, d.items, (it, i) => html`<p class="item__n" aria-hidden="true">${String(i + 1).padStart(2, '0')}</p><h3>${it.title}</h3>${it.text ? html`<p>${inline(it.text)}</p>` : ''}`)}`);
  },

  offers(ctx, d) {
    // "show" holds an offer back from the home page: only the listed ones stand here.
    const ids = shownIds(d.show, ctx.brief.offers.map((o) => o.id), 'offer');
    const list = [...ctx.brief.offers].filter((o) => !ids || ids.includes(o.id)).sort((x, y) => (x.priority ?? 99) - (y.priority ?? 99));
    if (!list.length) return null;
    return section('offers', html`${sectionHead(d)}${grid(ctx, list, (o) => {
      const to = ctx.servicePages.get(o.id);
      return html`<h3>${to ? html`<a href="${to}">${o.name}</a>` : o.name}</h3><p>${o.one_liner}</p>`;
    })}`, { cls: 'tint' });
  },

  method(ctx, d) {
    if (!d.steps?.length) return null;
    return section('method', html`${sectionHead(d)}<ol class="steps" role="list">${d.steps.map((s) => html`<li><h3>${s.title}</h3>${s.text ? html`<p>${inline(s.text)}</p>` : ''}</li>`)}</ol>`);
  },

  results(ctx, d) {
    const stats = figures(ctx, d.stats, { cls: 'figures--row' });
    // What an earlier section of this page has shown is not said twice.
    const said = ctx.proof.filter((p) => p.type === 'statistic' && !ctx.shown.has(p.id));
    const quote = quoteFor(ctx, d.quote, { first: true });
    if (!stats && !said.length && !quote) return null;
    return section('results', html`${sectionHead(d)}
${stats}
${said.length ? html`<ul class="said" role="list">${said.map((p) => statedFigure(ctx, p.text, { item: p }))}</ul>` : ''}
${quote ? quotation(ctx, quote) : ''}`);
  },

  case_studies(ctx, d) {
    // Three places to take them from, in this order: the copy's own list; the site's case
    // study pages; the case studies in the brief's proof. Each result is a figure with its source.
    const typed = (d.items || []).map((it) => {
      const { item, shown } = proofFor(ctx, it.proof);
      return shown ? { ...it, item, source: sourceOf(it.source, item) || (it.href ? { label: S.theCaseStudy, href: it.href } : null) } : null;
    }).filter(Boolean);
    const paged = ctx.caseStudies.map((p) => ({ title: p.title, text: p.description, href: p.path, item: p.caseStudy.item, result: p.caseStudy.headline, page: p }));
    // The brief writes one as "Offices, Leeds: bills down 31%": what it is, a colon, what came of it.
    const fromProof = ctx.proof.filter((p) => p.type === 'case_study').map((p) => {
      const at = p.text.indexOf(': ');
      const said = p.text.slice(at + 2);
      return at > 0 ? { title: p.text.slice(0, at), result: said.charAt(0).toUpperCase() + said.slice(1), item: p, source: sourceOf(null, p) } : { result: p.text, item: p, source: sourceOf(null, p) };
    });
    const list = d.items?.length ? typed : paged.length ? paged : fromProof;
    if (!list.length) return null;
    const more = ctx.caseStudiesIndex;
    return section('case_studies', html`${sectionHead(d)}${grid(ctx, list, (it) => html`${it.title ? html`<h3>${it.href ? html`<a href="${it.href}">${it.title}</a>` : it.title}${it.item && !it.result ? toConfirm(it.item, S) : ''}</h3>` : ''}${it.text ? html`<p>${inline(it.text)}</p>` : ''}${it.page ? caseFigure(ctx, it.page) : it.result ? statedFigure(ctx, it.result, { item: it.item, source: it.source, tag: 'p', cls: 'item__result' }) : ''}`)}${more ? html`<p class="section__more"><a href="${more.path}">${d.link_label || S.allCaseStudies}</a></p>` : ''}`);
  },

  insights(ctx, d) {
    const list = ctx.articles.slice(0, 3);
    if (!list.length) return null;
    return section('insights', html`${sectionHead(d)}${grid(ctx, list, (art) => articleCard(art, 'h3'))}<p class="section__more"><a href="${ctx.site.articles.path}">${d.link_label || `All ${ctx.site.articles.title.toLowerCase()}`}</a></p>`);
  },

  about(ctx, d) {
    if (!d.text) return null;
    return section('about', html`<div class="split">${sectionHead(d)}<div class="prose">${raw(renderMarkdown(d.text).html)}${ctx.site.urls.aboutPath ? html`<p><a href="${ctx.site.urls.aboutPath}">${d.link_label || `About ${ctx.site.name}`}</a></p>` : ''}</div></div>`);
  },

  team(ctx, d) {
    if (!ctx.site.people.length) return null;
    return section('team', html`${sectionHead(d)}${people(ctx)}`);
  },

  faq(ctx, d) {
    if (!d.items?.length) return null;
    return section('faq', faq(ctx, d.items, d.heading));
  },

  pricing(ctx, d) {
    if (!d.plans?.length) return null;
    return section('pricing', html`${sectionHead(d)}${grid(ctx, d.plans, (p) => html`<h3>${p.name}</h3><p class="price">${p.price}${p.period ? html` <span>${p.period}</span>` : ''}</p>${p.text ? html`<p>${p.text}</p>` : ''}${p.features?.length ? html`<ul>${p.features.map((f) => html`<li>${f}</li>`)}</ul>` : ''}`)}`, { cls: 'tint' });
  },

  cta_band: (ctx, d) => ctaBand(ctx, d),

  contact_form(ctx, d) {
    return section('contact_form', html`<div class="split">${sectionHead(d)}${leadForm(ctx, { offers: [d.offer].filter(Boolean), enquiry: true, button: ctx.actions.primary.label })}</div>`, { cls: 'tint' });
  },

  // A free guide or checklist, offered in exchange for an address.
  lead_magnet(ctx, d) {
    const offer = ctx.site.leadOffers.find((o) => o.key === d.offer) || ctx.site.leadOffers.find((o) => o.kind === 'download');
    if (!offer) return null;
    return section('lead_magnet', html`${d.heading ? sectionHead(d) : ''}${offerBox(ctx, offer)}`);
  },

  newsletter(ctx, d) {
    const offer = ctx.site.leadOffers.find((o) => o.key === d.offer) || ctx.site.leadOffers.find((o) => o.kind === 'newsletter');
    if (!offer) return null;
    return section('newsletter', html`<div class="split">${sectionHead({ heading: d.heading || offer.title, lead: d.text || offer.text })}${leadForm(ctx, { offers: [offer.key] })}</div>`);
  },
};

// Parts that inside pages use too.

export function ctaBand(ctx, d = {}) {
  const { actions, theme } = ctx;
  return html`<section class="section section--cta_band cta ${theme.band ? 'band' : 'tint'}" data-section="cta_band"><div class="wrap">
<h2>${inline(d.heading || actions.primary.label)}</h2>
${d.text ? html`<p class="lead">${inline(d.text)}</p>` : ''}
<p class="actions">${btn(actions.primary)}${btn(actions.secondary[0], 'btn--ghost')}</p>
</div></section>`;
}

// Questions shown on the page; the same list becomes the FAQPage node.
export function faq(ctx, items, heading) {
  ctx.page.faq = items.map((f) => ({ q: f.q, a: f.a }));
  return html`<div class="faq"><h2>${heading || S.faq}</h2><dl>${items.map((f) => html`<div><dt>${f.q}</dt><dd>${f.a}</dd></div>`)}</dl></div>`;
}

export function people(ctx) {
  return grid(ctx, ctx.site.people, (p) => html`${p.imageFile ? ctx.img(p.imageFile, { alt: '', cls: 'person__img', sizes: '6rem' }) : ''}<h3>${p.name}</h3><p class="person__role">${p.jobTitle}</p>${p.bio ? html`<p>${p.bio}</p>` : ''}`, { cls: 'people' });
}

// A lead offer as a box: its words, then either a link to its own page or the form itself.
export function offerBox(ctx, offer, { form = false, id } = {}) {
  if (!offer) return '';
  return html`<aside class="offer ${form ? 'offer--form' : ''}"${id ? raw(` id="${id}"`) : ''}>
<div><p class="eyebrow">${offer.kind === 'newsletter' ? 'Newsletter' : offer.kind === 'download' ? 'Free guide' : 'Talk to us'}</p><p class="offer__title">${offer.title}</p>${offer.text ? html`<p>${offer.text}</p>` : ''}</div>
${form ? leadForm(ctx, { offers: [offer.key], enquiry: offer.kind === 'enquiry' }) : html`<p><a class="btn btn--sm" href="${offer.page && offer.page !== ctx.page.path ? offer.page : '#offer'}">${offer.button}</a></p>`}
</aside>`;
}
