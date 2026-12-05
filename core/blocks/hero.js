// The first screen. Five templates, picked by the theme's hero setting:
// one big sentence; text beside a picture; headline figures; the lead
// article; or proof up front. All share the same text column and one h1.
import { html } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { btn, eyebrow, inline, toConfirm } from './parts.js';

const figures = (stats) => html`<dl class="figures">${stats.map((s) => html`<div><dt>${s.label}</dt><dd>${s.value}</dd></div>`)}</dl>`;

function aside(ctx, d) {
  const { theme, img, proof, articles } = ctx;
  switch (theme.templates.hero) {
    case 'hero-split-media':
      return d.image
        ? html`<figure class="hero__media">${img(d.image.src, { alt: d.image.alt ?? '', priority: true, sizes: '(min-width: 60rem) 45vw, 100vw' })}</figure>`
        : html`<div class="hero__media hero__media--plain" aria-hidden="true"></div>`;
    case 'hero-data-led':
      return d.stats?.length ? html`<div class="hero__panel">${figures(d.stats)}</div>` : '';
    case 'hero-editorial-lead': {
      const lead = articles[0];
      return lead ? html`<div class="hero__panel hero__lead"><p class="eyebrow">${lead.article.topics[0].name}</p><p class="hero__lead-title"><a href="${lead.path}">${lead.title}</a></p><p>${lead.description}</p></div>` : '';
    }
    case 'hero-proof-led': {
      const quote = proof.find((p) => p.type === 'testimonial');
      const names = proof.filter((p) => ['client_name', 'certification', 'award'].includes(p.type));
      if (quote) return html`<figure class="hero__panel quote"><blockquote><p>${quote.text}${toConfirm(quote, S)}</p></blockquote>${quote.note ? html`<figcaption>${quote.note}</figcaption>` : ''}</figure>`;
      return names.length ? html`<ul class="hero__panel proof-list" role="list">${names.map((p) => html`<li>${p.text}${toConfirm(p, S)}</li>`)}</ul>` : '';
    }
    case 'hero-statement': // words only: the headline carries the first screen
    default:
      return '';
  }
}

export function hero(ctx, d, { level = 'h1' } = {}) {
  const { theme, actions } = ctx;
  const side = aside(ctx, d);
  const variant = theme.templates.hero.replace('hero-', '');
  return html`<section class="hero hero--${variant} ${side ? 'hero--has-side' : ''} ${theme.band ? 'band' : ''}" data-section="hero">
<div class="wrap hero__in">
<div class="hero__text">
${eyebrow(d.eyebrow)}
<h1>${inline(d.headline)}</h1>
${d.lead ? html`<p class="lead">${inline(d.lead)}</p>` : ''}
<p class="actions">${btn(actions.primary)}${btn(actions.secondary[0], 'btn--ghost')}</p>
</div>
${side}
</div>
</section>`;
}

// The smaller opening of an inside page: same parts, no template choice.
export function pageHero(ctx, d, { actions = true } = {}) {
  return html`<section class="page-hero ${ctx.theme.band ? 'band' : 'tint'}" data-section="hero">
<div class="wrap">
${d.crumbs || ''}
${eyebrow(d.eyebrow)}
<h1>${inline(d.headline)}</h1>
${d.lead ? html`<p class="lead">${inline(d.lead)}</p>` : ''}
${actions && d.action ? html`<p class="actions">${btn(d.action)}</p>` : ''}
</div>
</section>`;
}
