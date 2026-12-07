// The first screen. The theme's hero setting names one of five templates: one big sentence
// (hero-statement); words beside a picture (hero-split-media); headline figures
// (hero-data-led); the articles (hero-editorial-lead); proof up front (hero-proof-led).
// Each template has more than one first screen, fourteen in all. Which one a direction gets
// follows from the settings beside its hero setting (core/theme/structure.js) and from what
// the content can fill: a first screen is never drawn with a hole in it.
// All of them share the same words (eyebrow, one h1, lead, the two actions) and differ in what
// stands with the words, and where.
import { html } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { btn, eyebrow, line, toConfirm } from './parts.js';
import { figures, quotation, quoteFor, caseResults, anyShown } from './figures.js';
import { LOOK_OF_SCREEN } from '../theme/structure.js';

const NAMES = ['client_name', 'certification', 'award'];
// The picture of a first screen. It is the largest thing on it, so it is fetched first.
function media(ctx, d, { cls = '', sizes = '(min-width: 60rem) 45vw, 100vw' } = {}) {
  if (!d.image) return html`<div class="hero__media hero__media--plain" aria-hidden="true"></div>`;
  ctx.page.pictures += 1;
  return html`<figure class="hero__media ${cls}">${ctx.img(d.image.src, { alt: d.image.alt ?? '', priority: true, sizes })}</figure>`;
}
// The case study a proof-led first screen opens with: the one the copy names by its address
// (case: /case-studies/a-name/), else the first one this build shows.
function leadCase(ctx, d) {
  if (d.case) return ctx.caseStudies.find((p) => p.path === d.case) || null;
  return ctx.caseStudies.find((p) => p.source.results?.length) || null;
}
// The articles a front page opens with: the newest one large, and, where there are enough
// to leave some for the articles section below, the next three as a list.
function frontPage(ctx) {
  const [lead, ...rest] = ctx.articles;
  return { lead, more: ctx.articles.length > 4 ? rest.slice(0, 3) : [] };
}

// The names behind the company that this build may show: clients, certifications, awards.
const namesOf = (ctx) => ctx.proof.filter((p) => NAMES.includes(p.type));

// What each first screen needs from the content. One that cannot be filled gives way to the next,
// so that what a first screen is recorded as is what it shows. Proof is a case's own results, a
// customer's words or the names behind the company: the copy's headline figures are figures,
// and a screen of them is a figures screen, whatever the direction asked for.
const CAN = {
  'statement-drawing': (ctx, d) => Boolean(d.image),
  panel: (ctx, d) => anyShown(ctx, d.stats),
  band: (ctx, d) => anyShown(ctx, d.stats),
  front: (ctx) => ctx.articles.length > 0,
  side: (ctx) => ctx.articles.length > 0,
  result: (ctx, d) => { const from = leadCase(ctx, d); return Boolean(from && anyShown(ctx, from.source.results)); },
  quote: (ctx, d) => Boolean(quoteFor(ctx, d.quote, { first: true })),
  'quote-wide': (ctx, d) => Boolean(quoteFor(ctx, d.quote, { first: true })),
  names: (ctx) => namesOf(ctx).length > 0,
  'names-wide': (ctx) => namesOf(ctx).length > 0,
  row: (ctx) => ctx.articles.length >= 2,
};
// The first screen this page draws. Where a direction leads with proof and the site has none to
// show (no case with results, no customer's words, no names), the copy's own figures stand in,
// drawn and recorded as a figures screen: beside the words, or under them where they are centred.
// The site has no proof and no figures: the sentence alone.
export function firstScreenFor(ctx, d) {
  const { firstScreen, centred } = ctx.theme.structure;
  const found = firstScreen.find((v) => !CAN[v] || CAN[v](ctx, d));
  if (found) return found;
  const figuresInstead = centred ? 'band' : 'panel';
  if (firstScreen.some((v) => LOOK_OF_SCREEN[v] === 'proof_led') && CAN[figuresInstead](ctx, d)) return figuresInstead;
  return 'statement';
}

// What stands with the words. `under` is true when it stands below them at full width.
function side(ctx, d, variant) {
  const { articles } = ctx;
  switch (variant) {
    case 'statement-drawing': // hero-statement: the sentence, and one drawing that explains it
      return { part: media(ctx, d, { cls: 'hero__media--drawing', sizes: '(min-width: 60rem) 36vw, 100vw' }) };
    case 'split': // hero-split-media: words beside a picture
      return { part: media(ctx, d) };
    case 'stacked': // hero-split-media, centred: the picture under the words, wide
      return { part: media(ctx, d, { cls: 'hero__media--wide', sizes: '(min-width: 75rem) 72rem, 100vw' }), under: true };
    case 'panel': { // hero-data-led: figures in a panel beside the words
      const shown = figures(ctx, d.stats);
      return { part: shown ? html`<div class="hero__panel">${shown}</div>` : '' };
    }
    case 'band': { // hero-data-led with a grid of columns: figures in a row under the words
      const shown = figures(ctx, d.stats, { cls: 'figures--row' });
      return { part: shown ? html`<div class="hero__band">${shown}</div>` : '', under: true };
    }
    case 'side': { // hero-editorial-lead: the newest article in a panel
      const lead = articles[0];
      if (lead) ctx.page.ledWith = [lead];
      return { part: lead ? html`<div class="hero__panel hero__lead"><p class="eyebrow">${lead.article.topics[0].name}</p><p class="hero__lead-title"><a href="${lead.path}">${lead.title}</a></p><p>${lead.description}</p></div>` : '' };
    }
    case 'front': { // hero-editorial-lead: a front page, the newest article large and the next ones listed
      const { lead, more } = frontPage(ctx);
      ctx.page.ledWith = [lead, ...more];
      const when = (a) => html`<time datetime="${a.article.published}">${a.article.publishedLong}</time>`;
      return { under: true, part: html`<div class="hero__front">
<article class="lead-story"><p class="eyebrow">${lead.article.topics[0].name}</p><h2 class="lead-story__title"><a href="${lead.path}">${lead.title}</a></h2><p class="lead-story__text">${lead.description}</p><p class="meta">${when(lead)} · ${lead.article.minutes} ${S.minRead}</p></article>
${more.length ? html`<div class="more-reading"><h2 class="more-reading__title">${S.moreReading}</h2><ul role="list">${more.map((a) => html`<li><a href="${a.path}">${a.title}</a><span class="meta">${a.article.topics[0].name} · ${when(a)}</span></li>`)}</ul></div>` : ''}
</div>` };
    }
    case 'row': { // hero-editorial-lead, centred: the newest articles side by side under the words, none above another
      const row = articles.slice(0, 3);
      ctx.page.ledWith = row;
      const when = (a) => html`<time datetime="${a.article.published}">${a.article.publishedLong}</time>`;
      return { under: true, part: html`<ul class="hero__row" role="list">${row.map((a) => html`<li class="row-story"><p class="eyebrow">${a.article.topics[0].name}</p><h2 class="row-story__title"><a href="${a.path}">${a.title}</a></h2><p>${a.description}</p><p class="meta">${when(a)} · ${a.article.minutes} ${S.minRead}</p></li>`)}</ul>` };
    }
    case 'result': { // hero-proof-led: one case's outcome, as figures with their source, under the case's name
      const from = leadCase(ctx, d);
      const shown = caseResults(ctx, from, { cls: '', max: 2 });
      return { part: html`<div class="hero__panel hero__result"><p class="eyebrow">${from.source.eyebrow || S.caseStudy}</p><p class="hero__lead-title"><a href="${from.path}">${from.title}</a>${from.caseStudy.item ? toConfirm(from.caseStudy.item, S) : ''}</p>${shown}</div>` };
    }
    case 'quote': // hero-proof-led: a customer's own words
      return { part: quotation(ctx, quoteFor(ctx, d.quote, { first: true }), { cls: 'hero__panel' }) };
    case 'names': { // hero-proof-led: who stands behind the company
      const names = namesOf(ctx);
      for (const p of names) ctx.shown.add(p.id);
      return { part: names.length ? html`<ul class="hero__panel proof-list" role="list">${names.map((p) => html`<li>${p.text}${toConfirm(p, S)}</li>`)}</ul>` : '' };
    }
    case 'quote-wide': // hero-proof-led, centred: a customer's own words, wide under the words
      return { part: quotation(ctx, quoteFor(ctx, d.quote, { first: true }), { cls: 'hero__quote' }), under: true };
    case 'names-wide': { // hero-proof-led, centred: who stands behind the company, in a row under the words
      const names = namesOf(ctx);
      for (const p of names) ctx.shown.add(p.id);
      return { part: names.length ? html`<ul class="hero__band proof-list proof-list--row" role="list">${names.map((p) => html`<li>${p.text}${toConfirm(p, S)}</li>`)}</ul>` : '', under: true };
    }
    case 'statement': // hero-statement: words only, the headline carries the first screen
    default:
      return { part: '' };
  }
}

export function hero(ctx, d) {
  const { theme, actions } = ctx;
  const variant = firstScreenFor(ctx, d);
  const { part, under = false } = side(ctx, d, variant);
  ctx.page.firstScreen = variant;
  const template = theme.templates.hero.replace('hero-', '');
  return html`<section class="hero hero--${template} fs-${variant} ${part ? (under ? 'hero--has-under' : 'hero--has-side') : ''} ${theme.band ? 'band' : ''}" data-section="hero">
<div class="wrap hero__in">
<div class="hero__text">
${eyebrow(d.eyebrow)}
<h1>${line(ctx, d.headline)}</h1>
${d.lead ? html`<p class="lead">${line(ctx, d.lead)}</p>` : ''}
<p class="actions">${btn(actions.primary)}${btn(actions.secondary[0], 'btn--ghost')}</p>
</div>
${part}
</div>
</section>`;
}

// The opening of an inside page: the same words everywhere (trail, eyebrow, one h1, lead),
// arranged by the direction's family. `d.side` is what a layout places beside the words.
export function pageHero(ctx, d, { actions = true } = {}) {
  const layout = ctx.theme.structure.inside;
  return html`<section class="page-hero page-hero--${layout} ${d.side ? 'page-hero--has-side' : ''} ${ctx.theme.band ? 'band' : 'tint'}" data-section="hero">
<div class="wrap page-hero__in">
<div class="page-hero__text">
${d.crumbs || ''}
${eyebrow(d.eyebrow)}
<h1>${line(ctx, d.headline)}</h1>
${d.lead ? html`<p class="lead">${line(ctx, d.lead)}</p>` : ''}
${d.byline || ''}
${d.dateline || ''}
${actions && d.action ? html`<p class="actions">${btn(d.action)}</p>` : ''}
</div>
${d.side || ''}
</div>
</section>`;
}
