// Inside pages: service or product, about, contact, landing, legal, thank-you, a plain page,
// a case study and the list of them, not found.
//
// Each kind of page says what it is made of: its opening, the strips under it, its body, what
// stands with the body, and what follows. One function, layout(), then arranges those parts
// by the direction's family (core/theme/structure.js): centred, split, figures, journal or
// evidence. So the same service page is five different pages in five directions, and still one
// set of parts: a change to a part reaches every arrangement of it.
import { html, raw } from '../../foundation/util.js';
import { S } from '../../foundation/strings.js';
import { leadForm } from '../../foundation/forms/lead-form.js';
import { pageHero } from '../hero.js';
import { breadcrumb, a } from '../frame.js';
import { sections, ctaBand, faq, people, offerBox, caseList } from '../sections.js';
import { section, sectionHead, grid, toConfirm, picture, btn, author } from '../parts.js';
import { quotation, quoteFor, pageFigures, caseResults, unnamed } from '../figures.js';
import { articleCard } from '../cards.js';
import { buying } from '../buying.js';
import { mailLink } from '../../foundation/email-off.js';
import { stepButton, thanksNext } from '../next.js';

const prose = (ctx) => (ctx.page.bodyHtml ? html`<div class="prose">${raw(ctx.page.bodyHtml)}</div>` : '');
const offerFor = (ctx) => ctx.site.leadOffers.find((o) => o.key === [].concat(ctx.page.source.lead_offers || [])[0]);
const questions = (ctx) => (ctx.page.source.faq?.length ? faq(ctx, ctx.page.source.faq) : '');
// The proof bar on an inside page (proof_bar: heading, show, stats): press lines, a partner,
// a list of clients or figures, by the same block as the home page's.
const proofBar = (ctx) => (ctx.page.source.proof_bar ? sections.proof_bar(ctx, ctx.page.source.proof_bar) || '' : '');

// The parts of a page, arranged.
//   open     words of the opening that differ from the page's own (eyebrow, action); dateline: false leaves the date out
//   strips   sections right under the opening
//   body     the page's main words
//   offer    the lead offer's box, with its form
//   faq      the page's questions and answers
//   tail     sections after the body
//   cta      the closing band's words, or false for none
//   more     true where the family may add its own closing list (more reading, more case studies)
function layout(ctx, { open = {}, strips = [], body = '', offer = '', faq: asked = '', tail = [], cta = false, more = false, proof = false }) {
  const { page, theme, articles } = ctx;
  const s = page.source;
  // What the page offers next, by where it sits in a buyer's path (foundation/next-steps.js):
  // its closing band's buttons. The band carries the brief's main action in any case.
  const steps = cta ? closingSteps(ctx) : [];
  const as = theme.structure.inside;
  const { dateline = true, ...words } = open;
  const head = { crumbs: breadcrumb(ctx), eyebrow: s.eyebrow, headline: s.headline || page.title, lead: s.lead || page.description, ...words };
  // The page's picture: beside the opening's words where the layout is split, else above the body.
  let lede = '';
  if (as === 'split') head.side = picture(ctx, s.image, { cls: 'page-hero__media', sizes: '(min-width: 60rem) 40vw, 100vw', priority: true });
  else lede = picture(ctx, s.image, { cls: 'figure page-figure', sizes: '(min-width: 48rem) 46rem, 100vw', priority: true });
  if (as === 'journal' && dateline) head.dateline = html`<p class="meta page-hero__date">${S.updated} <time datetime="${page.modified}">${page.modifiedLong}</time></p>`;

  const after = [...tail];
  let main;
  // What stands beside the words comes after them in the page, except a list of what the page
  // holds, which comes first: the order on the screen is the order a keyboard and a screen reader meet.
  const rail = (side, cls, inner, first = false) => section('body', html`<div class="with-rail ${cls}">${first ? side : ''}<div class="with-rail__main">${inner}</div>${first ? '' : side}</div>`);
  const toc = as === 'journal' && page.headings?.length > 1
    ? html`<nav class="rail toc" aria-label="${S.onThisPage}"><p class="eyebrow">${S.onThisPage}</p><ol role="list">${page.headings.map((h) => html`<li><a href="#${h.id}">${raw(h.text)}</a></li>`)}</ol></nav>` : '';
  if (as === 'split' && body && (offer || cta)) {
    // The words, and beside them what to do next: the offer with its form, or the page's call.
    const next = offer || html`<aside class="offer offer--next"><p class="offer__title">${unnamed(cta.heading || ctx.home?.cta_band?.heading) || S.ctaHeading}</p><p>${steps.length ? stepButton(steps[0], 0, 'btn--sm') : btn(ctx.actions.primary, 'btn--sm')}</p></aside>`;
    main = rail(html`<div class="rail rail--sticky">${next}</div>`, 'with-rail--right', html`${lede}${body}`);
    if (asked) after.unshift(section('faq', asked, { cls: 'section--faq-wide' }));
  } else if (as === 'figures' && asked && body) {
    // The words, and beside them the questions they raise.
    main = rail(html`<section class="rail rail--faq" data-section="faq">${asked}</section>`, 'with-rail--even', html`${lede}${body}${offer}`);
  } else if (toc) {
    // The words, and before them what the page holds.
    main = rail(toc, 'with-rail--left', html`${lede}${body}${offer}`, true);
    if (asked) after.unshift(section('faq', asked, { cls: 'section--inset' }));
  } else {
    main = body || offer || lede ? section('body', html`${lede}${body}${offer}`, { cls: `section--narrow ${as === 'centred' ? 'section--centred' : ''}` }) : '';
    if (asked) after.unshift(section('faq', asked, { cls: 'section--narrow' }));
  }

  // What a family adds of its own. Evidence: a customer's words under the opening, and other
  // cases before the close. A journal: more to read.
  const quote = as === 'evidence' && proof ? quoteFor(ctx, s.quote, { first: true }) : null;
  const others = ctx.caseStudies.filter((p) => p !== page).slice(0, 3);
  if (more && as === 'evidence' && others.length) after.push(section('related', html`${sectionHead(ctx, { heading: S.moreCases })}${caseList(ctx, others.map(caseItem))}`, { cls: 'tint' }));
  if (more && as === 'journal' && articles.length) after.push(section('related', html`${sectionHead(ctx, { heading: S.moreReading })}${grid(ctx, articles.slice(0, 3), (art) => articleCard(art, 'h3'), { as: 'list', cls: 'posts' })}`, { cls: 'tint' }));

  return html`${pageHero(ctx, head)}
${quote ? html`<div class="section section--quote section--tight"><div class="wrap">${quotation(ctx, quote)}</div></div>` : ''}
${strips}
${main}
${after}
${cta ? ctaBand(ctx, cta, steps) : ''}`;
}
function closingSteps(ctx) {
  const { page, actions } = ctx;
  const steps = ctx.next?.stepsFor(page) || [];
  const main = actions.primary;
  if (steps.length && main?.href && main.href !== page.path && !steps.some((x) => x.action === 'primary')) steps.splice(1, 1, { step: 'primary', ...main });
  page.next = steps;
  return steps;
}
// A case study's page as an entry of a list.
const caseItem = (p) => ({ title: p.title, words: p.description, href: p.path, item: p.caseStudy.item, result: p.caseStudy.headline, page: p });

export function service(ctx) {
  const offer = offerFor(ctx);
  return layout(ctx, {
    open: { action: ctx.actions.primary },
    strips: [proofBar(ctx), pageFigures(ctx)],
    body: prose(ctx), offer: offer ? offerBox(ctx, offer, { form: true, id: 'offer' }) : '',
    faq: questions(ctx), cta: ctx.page.source.cta || {}, more: true, proof: true,
  });
}

export function about(ctx) {
  const s = ctx.page.source;
  return layout(ctx, {
    strips: [proofBar(ctx), pageFigures(ctx)],
    body: prose(ctx),
    tail: [ctx.site.people.length ? section('team', html`${sectionHead(ctx, { heading: s.people_heading || 'The people' })}${people(ctx)}`, { cls: 'tint' }) : ''],
    faq: questions(ctx), cta: s.cta || {}, proof: true,
  });
}

export function contact(ctx) {
  const { site, page } = ctx;
  const s = page.source;
  const where = [site.address?.street, site.address?.locality, site.address?.region, site.address?.postal_code].filter(Boolean).join(', ');
  return layout(ctx, {
    strips: [
      s.routes?.length ? section('routes', grid(ctx, s.routes, (r) => html`<h2 class="h3">${r.title}</h2>${r.text ? html`<p>${r.text}</p>` : ''}<p>${a({ href: r.href, label: r.label }, page)}</p>`)) : '',
      section('contact_form', html`<div class="split"><div>${sectionHead(ctx, { heading: s.form_heading || 'Send us a message' })}${prose(ctx)}
<address class="contact-lines">${site.email ? html`${mailLink(site.email)}<br>` : ''}${site.telephone ? html`<a href="tel:${site.telephone.replace(/[^+\d]/g, '')}">${site.telephone}</a><br>` : ''}${where}</address></div>
${leadForm(ctx, { offers: [].concat(s.lead_offers || []), enquiry: true, button: s.button })}</div>`, { cls: 'tint' }),
      buying(ctx, { cls: '' }),
    ],
    faq: questions(ctx),
  });
}

export function landing(ctx) {
  const offer = offerFor(ctx);
  return layout(ctx, {
    strips: [proofBar(ctx), pageFigures(ctx), section('offer', html`<div class="split">${prose(ctx)}${offer ? offerBox(ctx, offer, { form: true, id: 'offer' }) : ''}</div>`)],
    faq: questions(ctx),
  });
}

export function legal(ctx) {
  return layout(ctx, { open: { dateline: false }, body: html`${prose(ctx)}<p class="meta">${S.updated} <time datetime="${ctx.page.modified}">${ctx.page.modifiedLong}</time></p>` });
}

export function thanks(ctx) {
  // First what fits the form that led here (foundation/next-steps.js), then the page's own links.
  const steps = ctx.next?.stepsFor(ctx.page) || [];
  ctx.page.next = steps;
  return layout(ctx, { open: { dateline: false }, body: html`${prose(ctx)}${thanksNext(steps, ctx.page.source.next || [], (l) => a(l, ctx.page, 'btn btn--ghost'))}` });
}

// A page of words and nothing else the other kinds add: a method, a history, a statement.
export function page(ctx) {
  return layout(ctx, { strips: [proofBar(ctx), pageFigures(ctx)], body: prose(ctx), faq: questions(ctx), cta: ctx.page.source.cta || {}, more: true, proof: true });
}

// One case study: what it was (facts), what came of it (results, each a figure with its
// source), then the account. A result that names no source of its own takes the page's,
// then the brief's for the proof line the page stands on; with none of those, the case
// study itself is where the figure comes from, and the page says so.
export function case_study(ctx) {
  const s = ctx.page.source;
  const item = ctx.page.caseStudy.item;
  const results = caseResults(ctx, ctx.page);
  return layout(ctx, {
    open: { eyebrow: s.eyebrow || S.caseStudy, byline: ctx.page.caseStudy.author ? html`<p class="byline">${S.writtenBy} ${author(ctx, ctx.page.caseStudy.author)}</p>` : '' },
    strips: [s.facts?.length || results ? section('results', html`${item?.may_show === 'confirm_first' ? html`<p class="case__state">${toConfirm(item, S)}</p>` : ''}
${s.facts?.length ? html`<dl class="facts">${s.facts.map((f) => html`<div><dt>${f.label}</dt><dd>${f.value}</dd></div>`)}</dl>` : ''}
${results}`, { cls: 'section--tight' }) : ''],
    body: prose(ctx), faq: questions(ctx), cta: s.cta || {}, more: true,
  });
}

// Every case study of the site, each with its first result.
export function case_studies(ctx) {
  const list = ctx.page.items;
  return layout(ctx, {
    strips: [section('posts', html`${prose(ctx)}${list.length ? caseList(ctx, list.map(caseItem), { level: 'h2' }) : html`<p>${S.noArticles}</p>`}`)],
    cta: ctx.page.source.cta || {},
  });
}

export function notfound(ctx) {
  const { site } = ctx;
  const links = [{ href: '/', label: S.home }, { href: site.articles.path, label: site.articles.title }, ctx.actions.primary];
  return html`<section class="page-hero tint" data-section="hero"><div class="wrap"><h1>${S.notFoundTitle}</h1><p class="lead">${S.notFoundText}</p>
<ul class="next" role="list">${links.map((l) => html`<li><a class="btn btn--ghost" href="${l.href}">${l.label}</a></li>`)}</ul></div></section>`;
}
