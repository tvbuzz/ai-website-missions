// The sections a home page can be made of, one function each. A brief (or the
// chosen direction) lists which ones, in which order; the copy comes from the
// site's content; proof comes from the brief and is shown only if it may be.
// Each returns nothing when it has nothing to show.
import { html, raw } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { renderMarkdown } from '../foundation/markdown.js';
import { leadForm } from '../foundation/forms/lead-form.js';
import { BuildError } from '../foundation/util.js';
import { numbersOf, folded } from '../foundation/unconfirmed.js';
import { btn, section, sectionHead, grid, line, number, toConfirm, picture, withPicture } from './parts.js';
import { hero } from './hero.js';
import { figures, statedFigure, quotation, quoteFor, proofFor, sourceOf, sourceMark, shownIds, caseFigure, caseResults } from './figures.js';
import { articleCard } from './cards.js';
import { buying } from './buying.js';
import { stepButtons } from './next.js';

// Proof that is a name, and proof that is a figure. A figure is shown with its source.
const NAMES = ['client_name', 'partner', 'certification', 'award', 'press', 'publication'];
const FIGURES = ['statistic', 'years_in_business'];
const pick = (list, ids) => (ids ? ids.map((id) => list.find((p) => p.id === id)).filter(Boolean) : list);
const stop = (message) => { const e = new BuildError(message); e.unplaced = true; return e; };

// A line of the brief's proof that opens with its number ("Over 400 buildings surveyed",
// "38% fewer heating hours") is drawn in the proof bar as a large numeral with the rest as
// its label. A line whose number stands inside the sentence stays a sentence.
// "Over 400" is drawn as "400+". A line that hedges its number ("about 30") stays a sentence.
const OPENS = /^(?:(?:over|more than)\s+)?/i;
export function numeral(text) {
  const t = String(text).trim().replace(/\.$/, '');
  const lead = OPENS.exec(t)[0];
  const n = numbersOf(t.slice(lead.length))[0];
  if (!n || n.end !== n.words.length) return null;
  let rest = t.slice(lead.length + n.end);
  // A sign written against the number belongs to it: "40+ kitchens", "12%of food costs".
  const sign = /^[+%×]+/.exec(rest)?.[0] || '';
  rest = rest.slice(sign.length).trim();
  if (!rest || /[.;:]/.test(rest)) return null; // more than one statement: a sentence, not a figure
  return { value: `${n.words.trim()}${sign}${lead && !sign.includes('+') ? '+' : ''}`, label: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

// A line of the brief's proof that names several clients or partners after saying what they are:
// "Clients include: Northgate Mills, the Corn Exchange and Hallam Library." Its words before the
// colon, and each name. Null for any other line: one name, a sentence, or names run together with
// no comma between them, which only the client can split.
export function namesOf(text) {
  const t = String(text).trim();
  const at = t.indexOf(': ');
  if (at < 3 || at > 160) return null;
  // Split at commas (semicolons, dots between); "and" ends a list only where commas went before it,
  // so that a name such as "Marks and Spencer" stays whole.
  const names = t.slice(at + 2).replace(/\.$/, '').split(/\s*[,;·|]\s*/).map((x) => x.trim()).filter(Boolean);
  if (names.length > 1) { const last = names.pop(); names.push(...last.replace(/^and\s+/, '').split(/\s+and\s+(?=[^\s]+(?:\s+[^\s]+){0,5}$)/)); }
  if (names.length < 2 || names.some((x) => x.length > 60 || x.split(/\s+/).length > 6 || /[.:!?]/.test(x))) return null;
  return { label: t.slice(0, at), names };
}

// The case studies a list shows, drawn in the arrangement the direction gives them. The same
// block draws the home section and the page that lists them all.
export function caseList(ctx, list, { level = 'h3' } = {}) {
  const as = ctx.theme.structure.cases;
  const h = (it) => (it.title ? html`<${raw(level)}${level === 'h3' ? '' : raw(' class="h3"')}>${it.href ? html`<a href="${it.href}">${it.title}</a>` : it.title}${it.item && !it.result ? toConfirm(it.item, S) : ''}</${raw(level)}>` : '');
  const result = (it) => (it.page ? caseFigure(ctx, it.page) : it.result ? statedFigure(ctx, it.result, { item: it.item, source: it.source, tag: 'p', cls: 'item__result' }) : '');
  return grid(ctx, list, (it, i) => {
    // The first of a featured list shows the case's own figures, large, where it has a page that holds them.
    const lead = as === 'feature' && i === 0 && it.page?.source.results?.length ? caseResults(ctx, it.page, { cls: 'figures--row', max: 3 }) : '';
    // `words` is a page's description: plain text, as typed. `text` is a line of the copy.
    return html`${h(it)}${it.words ? html`<p>${it.words}</p>` : it.text ? html`<p>${line(ctx, it.text)}</p>` : ''}${lead || result(it)}`;
  }, { as, cls: 'cases' });
}

export const sections = {
  hero: (ctx, d) => hero(ctx, d),

  proof_bar(ctx, d) {
    // "show" picks which of the brief's proof lines stand here, and in which order.
    const ids = shownIds(d.show, ctx.brief.proof.map((p) => p.id), 'proof item');
    const all = pick(ctx.proof, ids).filter((p) => !d.leave?.includes(p.id));
    const figs = all.filter((p) => FIGURES.includes(p.type) && !ctx.shown.has(p.id));
    // A name the first screen has shown is not said twice.
    const names = all.filter((p) => NAMES.includes(p.type) && !ctx.shown.has(p.id));
    // Figures as large numerals, each with its label, a note of its own and its source: the
    // copy's own (stats), then every line of the proof that opens with its number.
    const drawn = figs.map((p) => ({ p, n: numeral(p.text) })).filter((x) => x.n);
    const numerals = figures(ctx, [...(d.stats || []), ...drawn.map(({ p, n }) => ({ ...n, proof: p.id }))], { cls: 'figures--row figures--bar' });
    const said = figs.filter((p) => !drawn.some((x) => x.p === p));
    if (!numerals && !said.length && !names.length) return null;
    for (const p of names) ctx.shown.add(p.id);
    // A line that lists names after what they are ("Clients include: A, B, C") is drawn as its own
    // words over a row of the names; any other line of names stands in the shared row.
    const listed = names.map((p) => ({ p, n: namesOf(p.text) }));
    const source = (p) => (p.source_url ? html` ${sourceMark(sourceOf(null, p), p.text)}` : '');
    const rows = listed.filter((x) => x.n).map(({ p, n }) => html`<p class="proof-bar__label">${n.label}${toConfirm(p, S)}${source(p)}</p>
<ul class="proof-bar proof-bar--names" role="list">${n.names.map((name) => html`<li>${name}</li>`)}</ul>`);
    const single = listed.filter((x) => !x.n).map((x) => x.p);
    return section('proof_bar', html`${d.heading ? html`<p class="proof-bar__label">${d.heading}</p>` : ''}
${numerals}
${said.length ? html`<ul class="proof-bar proof-bar--figures" role="list">${said.map((p) => statedFigure(ctx, p.text, { item: p }))}</ul>` : ''}
${single.length ? html`<ul class="proof-bar" role="list">${single.map((p) => html`<li>${p.text}${toConfirm(p, S)}${source(p)}</li>`)}</ul>` : ''}
${rows}`, { cls: `section--tight proof--${ctx.theme.structure.proofBar}` });
  },

  problem(ctx, d) {
    // With a list, the problem is its items. With none, it is a statement: a heading, and the
    // sentences under it.
    if (!d.items?.length && !d.heading) return null;
    const words = d.items?.length
      ? grid(ctx, d.items, (it, i) => html`${number(i)}<h3>${it.title}</h3>${it.text ? html`<p>${line(ctx, it.text)}</p>` : ''}`)
      : d.text ? html`<div class="prose">${raw(renderMarkdown(d.text).html)}</div>` : '';
    return section('problem', html`${sectionHead(ctx, d)}${withPicture(ctx, d.image, words)}`, { cls: d.items?.length ? '' : 'section--statement' });
  },

  offers(ctx, d) {
    // "show" holds an offer back from the home page: only the listed ones stand here.
    const known = ctx.brief.offers.map((o) => o.id);
    const ids = shownIds(d.show, known, 'offer');
    // The copy may give an offer other words in this section (items: offer, title, text): a
    // step of a path, say, in place of the offer's name. Listed so, they stand in that order.
    const own = (d.items || []).filter((it) => it.offer);
    const unknown = own.filter((it) => !known.includes(it.offer));
    if (unknown.length) throw stop(`the copy gives words to the offer ${unknown.map((x) => `"${x.offer}"`).join(', ')}, which the brief does not have (it has: ${known.join(', ') || 'none'})`);
    const at = (o) => { const i = own.findIndex((it) => it.offer === o.id); return i < 0 ? 99 : i; };
    const list = [...ctx.brief.offers].filter((o) => !ids || ids.includes(o.id)).sort((x, y) => (at(x) - at(y)) || ((x.priority ?? 99) - (y.priority ?? 99)));
    if (!list.length) return null;
    const as = ctx.theme.structure.offers;
    return section('offers', html`${sectionHead(ctx, d)}${grid(ctx, list, (o, i) => {
      const to = ctx.servicePages.get(o.id);
      const words = own.find((it) => it.offer === o.id) || {};
      const title = words.title || o.name;
      // An offer whose one line is only its name again ("Weekend brunch", "Weekend brunch") says it once.
      const text = words.text ? line(ctx, words.text) : (folded(o.one_liner) === folded(title) ? '' : o.one_liner);
      return html`${as === 'rows' || as === 'ruled' ? number(i) : ''}<h3>${to ? html`<a href="${to}">${title}</a>` : title}</h3>${text ? html`<p>${text}</p>` : ''}`;
    }, { as, cls: 'offers' })}`, { cls: 'tint' });
  },

  method(ctx, d) {
    if (!d.steps?.length) return null;
    // The same steps, three ways: side by side; down the page along a line; or beside the
    // section's own words.
    const as = ctx.theme.structure.method;
    const steps = html`<ol class="steps steps--${as}" role="list">${d.steps.map((s) => html`<li><h3>${s.title}</h3>${s.text ? html`<p>${line(ctx, s.text)}</p>` : ''}</li>`)}</ol>`;
    // A picture stands beside the steps; where the section's words have a column of their own, under them.
    const inner = as === 'split' ? html`<div class="split split--head"><div>${sectionHead(ctx, d)}${picture(ctx, d.image)}</div>${steps}</div>` : html`${sectionHead(ctx, d)}${withPicture(ctx, d.image, steps)}`;
    return section('method', inner);
  },

  results(ctx, d) {
    const stats = figures(ctx, d.stats, { cls: 'figures--row' });
    // What an earlier section of this page has shown is not said twice.
    // A section the core placed (blocks/pages/home.js) leaves out what the copy held back elsewhere.
    const said = ctx.proof.filter((p) => p.type === 'statistic' && !ctx.shown.has(p.id) && !d.leave?.includes(p.id));
    const quote = quoteFor(ctx, d.quote, { first: true, leave: d.leave });
    if (!stats && !said.length && !quote) return null;
    return section('results', html`${sectionHead(ctx, d)}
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
    const list = d.items?.length ? typed : paged.length ? paged : fromProof.filter((it) => !d.leave?.includes(it.item.id));
    if (!list.length) return null;
    const more = ctx.caseStudiesIndex;
    return section('case_studies', html`${sectionHead(ctx, d)}${caseList(ctx, list)}${more ? html`<p class="section__more"><a href="${more.path}">${d.link_label || S.allCaseStudies}</a></p>` : ''}`);
  },

  insights(ctx, d) {
    // An article the first screen already opens with is not shown again here, while others are left.
    const led = ctx.page.ledWith || [];
    const rest = ctx.articles.filter((a) => !led.includes(a));
    const list = (rest.length ? rest : ctx.articles).slice(0, 3);
    if (!list.length) return null;
    return section('insights', html`${sectionHead(ctx, d)}${grid(ctx, list, (art) => articleCard(art, 'h3'), { as: ctx.theme.structure.insights, cls: 'posts' })}<p class="section__more"><a href="${ctx.site.articles.path}">${d.link_label || `All ${ctx.site.articles.title.toLowerCase()}`}</a></p>`);
  },

  about(ctx, d) {
    if (!d.text) return null;
    return section('about', withPicture(ctx, d.image, html`<div class="split">${sectionHead(ctx, d)}<div class="prose">${raw(renderMarkdown(d.text).html)}${ctx.site.urls.aboutPath ? html`<p><a href="${ctx.site.urls.aboutPath}">${d.link_label || `About ${ctx.site.name}`}</a></p>` : ''}</div></div>`));
  },

  team(ctx, d) {
    if (!ctx.site.people.length) return null;
    return section('team', html`${sectionHead(ctx, d)}${people(ctx)}`);
  },

  faq(ctx, d) {
    if (!d.items?.length) return null;
    return section('faq', faq(ctx, d.items, d.heading));
  },

  pricing(ctx, d) {
    if (!d.plans?.length) return null;
    return section('pricing', html`${sectionHead(ctx, d)}${grid(ctx, d.plans, (p) => html`<h3>${p.name}</h3><p class="price">${p.price}${p.period ? html` <span>${p.period}</span>` : ''}</p>${p.text ? html`<p>${p.text}</p>` : ''}${p.features?.length ? html`<ul>${p.features.map((f) => html`<li>${f}</li>`)}</ul>` : ''}`)}`, { cls: 'tint' });
  },

  cta_band: (ctx, d) => ctaBand(ctx, d),

  // What it costs, how it starts, how to reach the business: on every home page (pages/home.js).
  buying: (ctx) => buying(ctx),

  contact_form(ctx, d) {
    return section('contact_form', html`<div class="split">${sectionHead(ctx, d)}${leadForm(ctx, { offers: [d.offer].filter(Boolean), enquiry: true, button: ctx.actions.primary.label })}</div>`, { cls: 'tint' });
  },

  // A free guide or checklist, offered in exchange for an address.
  lead_magnet(ctx, d) {
    const offer = ctx.site.leadOffers.find((o) => o.key === d.offer) || ctx.site.leadOffers.find((o) => o.kind === 'download');
    if (!offer) return null;
    return section('lead_magnet', html`${d.heading ? sectionHead(ctx, d) : ''}${offerBox(ctx, offer)}`);
  },

  newsletter(ctx, d) {
    const offer = ctx.site.leadOffers.find((o) => o.key === d.offer) || ctx.site.leadOffers.find((o) => o.kind === 'newsletter');
    if (!offer) return null;
    return section('newsletter', html`<div class="split">${sectionHead(ctx, { heading: d.heading || offer.title, lead: d.text || offer.text })}${leadForm(ctx, { offers: [offer.key] })}</div>`);
  },
};

// Parts that inside pages use too.

// The closing band. Its heading is the page's own, else the one the home page closes with,
// else the core's words: never the button's own words, said twice. An inside page gives the
// steps it offers next (foundation/next-steps.js); the home page's band offers the brief's
// main action and its first lighter one.
export function ctaBand(ctx, d = {}, steps = []) {
  const { actions, theme } = ctx;
  const heading = [d.heading, ctx.home?.cta_band?.heading, S.ctaHeading].find((t) => t && t.trim().toLowerCase() !== actions.primary.label.trim().toLowerCase());
  return html`<section class="section section--cta_band cta ${theme.band ? 'band' : 'tint'}" data-section="cta_band"><div class="wrap">
<h2>${line(ctx, heading)}</h2>
${d.text ? html`<p class="lead">${line(ctx, d.text)}</p>` : ''}
${steps.length ? html`<p class="actions next-step">${stepButtons(steps)}</p>` : html`<p class="actions">${btn(actions.primary)}${btn(actions.secondary[0], 'btn--ghost')}</p>`}
</div></section>`;
}

// Questions shown on the page; the same list becomes the FAQPage node.
// A page that shows other questions too (the buying block's) keeps them: each joins the list.
export function faq(ctx, items, heading) {
  ctx.page.faq = [...(ctx.page.faq || []), ...items.map((f) => ({ q: f.q, a: f.a }))];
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
