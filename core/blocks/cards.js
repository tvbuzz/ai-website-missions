// An article as a card, wherever articles are listed.
import { html, raw } from '../foundation/util.js';
import { S } from '../foundation/strings.js';

export function articleCard(a, level = 'h2') {
  const t = a.article.topics[0];
  return html`<article class="post-card"><p class="eyebrow">${t.name}</p><${raw(level)} class="post-card__title"><a href="${a.path}">${a.title}</a></${raw(level)}><p>${a.description}</p><p class="meta"><time datetime="${a.article.published}">${a.article.publishedLong}</time> · ${a.article.minutes} ${S.minRead}</p></article>`;
}
