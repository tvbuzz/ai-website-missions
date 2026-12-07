// Articles: one article, the paged listing, and a topic's hub.
import { html, raw } from '../../foundation/util.js';
import { S } from '../../foundation/strings.js';
import { breadcrumb } from '../frame.js';
import { articleCard } from '../cards.js';
import { faq, offerBox } from '../sections.js';
import { section, author } from '../parts.js';
import { nextBox } from '../next.js';

// The offer box goes after the first section: before the second h2, or at the end of a short piece.
function withOffer(bodyHtml, box) {
  if (!box) return bodyHtml;
  const first = bodyHtml.indexOf('<h2');
  const second = first < 0 ? -1 : bodyHtml.indexOf('<h2', first + 3);
  return second < 0 ? bodyHtml + box : bodyHtml.slice(0, second) + box + bodyHtml.slice(second);
}

export function article(ctx) {
  const { page, site } = ctx;
  const a = page.article;
  const offer = site.leadOffers.find((o) => o.key === a.leadOffer) || site.leadOffers.find((o) => o.kind !== 'enquiry');
  const topic = a.topics[0];
  // What a reader of the article does next (foundation/next-steps.js): by default the service
  // it is about. The offer the article already carries twice is not offered a third time.
  const steps = ctx.next?.stepsFor(page, { shown: [offer?.page].filter(Boolean) }) || [];
  page.next = steps;
  return html`<article class="article">
<header class="article__head"><div class="wrap wrap--narrow">
${breadcrumb(ctx)}
<h1>${page.title}</h1>
<p class="lead">${page.description}</p>
<p class="byline">${S.writtenBy} ${author(ctx, a.author, a.byline)}${a.reviewer ? html` · ${S.reviewedBy} <strong>${a.reviewer.name}</strong>, ${a.reviewer.jobTitle}` : ''} · ${S.published} <time datetime="${a.published}">${a.publishedLong}</time>${page.modified !== a.published ? html` · ${S.updated} <time datetime="${page.modified}">${page.modifiedLong}</time>` : ''} · ${a.minutes} ${S.minRead}</p>
</div></header>
<div class="wrap wrap--narrow">
${a.inShort ? html`<aside class="in-short"><h2>${S.inShort}</h2><p>${a.inShort.text}</p>${a.inShort.points?.length ? html`<ul>${a.inShort.points.map((p) => html`<li>${p}</li>`)}</ul>` : ''}</aside>` : ''}
<div class="prose">${raw(withOffer(a.bodyHtml, String(offerBox(ctx, offer))))}</div>
${a.faq?.length ? faq(ctx, a.faq) : ''}
<ul class="tags" role="list" aria-label="${S.topics}">${a.topics.map((t) => html`<li><a href="${t.path}">${t.name}</a></li>`)}</ul>
<p class="meta">${S.standardsLine[0]}<a href="${site.urls.standardsPath}">${S.standardsLine[1]}</a>${S.standardsLine[2]}<a href="${site.urls.licencePath}">${S.standardsLine[3]}</a>${S.standardsLine[4]}${site.termsWait ? html` <span class="to-confirm">${S.toConfirm}</span>` : ''}</p>
${nextBox(steps)}
</div>
</article>
${a.related.length ? section('related', html`<h2>${S.related}</h2><ul class="grid grid--posts" role="list">${a.related.map((r) => html`<li class="item">${articleCard(r, 'h3')}</li>`)}</ul><p class="section__more"><a href="${topic.path}">${S.allIn} ${topic.name.toLowerCase()}</a></p>`, { cls: 'tint' }) : ''}
${offer ? section('offer', offerBox(ctx, offer, { form: true, id: 'offer' }), { cls: 'section--narrow' }) : ''}`;
}

// A site with no articles yet has no topic to link and no card to list: it says so, and prints no empty list.
const topicLinks = (ctx) => (ctx.site.topics.some((t) => t.count) ? topicList(ctx) : '');
const topicList = (ctx) => html`<ul class="tags" role="list" aria-label="${S.topics}">${ctx.site.topics.filter((t) => t.count).map((t) => html`<li><a href="${t.path}"${t.path === ctx.page.path ? raw(' aria-current="page"') : ''}>${t.name}</a></li>`)}</ul>`;

function pager(ctx) {
  const { page } = ctx;
  if (page.pageCount < 2) return '';
  return html`<nav class="pager" aria-label="Pages">${page.prevPath ? html`<a rel="prev" href="${page.prevPath}">${S.newer}</a>` : html`<span></span>`}<span>${page.pageNumber} / ${page.pageCount}</span>${page.nextPath ? html`<a rel="next" href="${page.nextPath}">${S.older}</a>` : html`<span></span>`}</nav>`;
}

// The list of articles takes the arrangement the direction gives articles everywhere.
const LISTED = { cards: 'grid--posts', ruled: 'grid--ruled posts', list: 'grid--list posts' };

export function listing(ctx) {
  const { page, site } = ctx;
  // A reader of the list, or of a topic's articles, is offered the next step after it.
  const steps = ctx.next?.stepsFor(page) || [];
  page.next = steps;
  // The opening is arranged as every inside page's is, by the direction's family.
  return html`<section class="page-hero page-hero--${ctx.theme.structure.inside} ${ctx.theme.band ? 'band' : 'tint'}" data-section="hero"><div class="wrap page-hero__in"><div class="page-hero__text">
${breadcrumb(ctx)}
<h1>${page.h1 || page.title}</h1>
<p class="lead">${page.description}</p>
<p class="meta">${S.feeds} <a href="${site.urls.rssPath}">${S.rss}</a>, <a href="${site.urls.jsonFeedPath}">${S.jsonFeed}</a></p>
${topicLinks(ctx)}
</div></div></section>
${section('posts', html`${page.items.length ? html`<ul class="grid ${LISTED[ctx.theme.structure.insights] || 'grid--posts'}" role="list">${page.items.map((it) => html`<li class="item">${articleCard(it, 'h2')}</li>`)}</ul>` : html`<p>${S.noArticles}</p>`}${pager(ctx)}${nextBox(steps)}`)}`;
}

export const topic = listing;
