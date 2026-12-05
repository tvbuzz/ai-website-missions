// The frame around every page: header, breadcrumb, footer. Two header
// templates, picked by the theme: a full menu, or a logo and one button.
// Neither needs script: on a small screen the full menu folds into a
// details element, which the browser opens and closes by itself.
import { html, attrs } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { isExternal } from '../foundation/urls.js';
import { btn } from './parts.js';

export const a = (link, page, cls) => html`<a${attrs({
  href: link.href, class: cls,
  'aria-current': link.href === page.path ? 'page' : null,
  rel: isExternal(link.href) && link.href.startsWith('http') ? 'noopener noreferrer' : null,
  target: isExternal(link.href) && link.href.startsWith('http') ? '_blank' : null,
})}>${link.label}</a>`;

export function header(ctx, { minimal = ctx.theme.templates.header === 'header-minimal' } = {}) {
  const { site, page, img } = ctx;
  const nav = site.navigation;
  const flat = nav.flatMap((n) => [n, ...(n.children || [])]);
  return html`<header class="site-header">
<div class="wrap site-header__in">
<a class="brand" href="/">${site.logoFile ? img(site.logoFile, { alt: site.name, eager: true }) : html`<span class="brand__name">${site.name}</span>`}</a>
${minimal ? '' : html`<nav class="nav" aria-label="${S.primaryNav}"><ul role="list">${nav.map((n) => html`<li>${a(n, page)}${n.children?.length ? html`<ul class="nav__sub" role="list">${n.children.map((c) => html`<li>${a(c, page)}</li>`)}</ul>` : ''}</li>`)}</ul></nav>`}
${btn(ctx.actions.primary, 'btn--sm site-header__cta')}
${minimal ? '' : html`<details class="nav-m"><summary>${S.menu}</summary><nav aria-label="${S.primaryNav} (${S.menu})"><ul role="list">${flat.map((n) => html`<li>${a(n, page)}</li>`)}</ul></nav></details>`}
</div>
</header>`;
}

export function breadcrumb(ctx) {
  const { page } = ctx;
  if (page.breadcrumbs.length < 2) return '';
  const last = page.breadcrumbs.length - 1;
  return html`<nav class="crumbs" aria-label="${S.breadcrumb}"><ol role="list">${page.breadcrumbs.map((c, i) => (i === last
    ? html`<li aria-current="page">${c.name}</li>`
    : html`<li><a href="${c.path}">${c.name}</a></li>`))}</ol></nav>`;
}

export function footer(ctx) {
  const { site, page, theme } = ctx;
  const columns = site.footerColumns;
  const legal = [
    { label: 'Privacy', href: site.urls.privacyPath },
    { label: 'Content licence', href: site.urls.licencePath },
    { label: 'Editorial standards', href: site.urls.standardsPath },
    { label: S.rss, href: site.urls.rssPath },
    { label: S.jsonFeed, href: site.urls.jsonFeedPath },
    { label: S.llms, href: site.urls.llmsPath },
  ];
  const where = [site.address?.locality, site.address?.region].filter(Boolean).join(', ');
  return html`<footer class="site-footer ${theme.band ? 'band' : 'tint'}">
<div class="wrap">
<div class="site-footer__top">
<div class="site-footer__brand">
<p class="site-footer__name">${site.name}</p>
<p>${site.oneLiner}</p>
<address>${site.email ? html`<a href="mailto:${site.email}">${site.email}</a><br>` : ''}${site.telephone ? html`<a href="tel:${site.telephone.replace(/[^+\d]/g, '')}">${site.telephone}</a><br>` : ''}${where}</address>
</div>
<nav class="site-footer__nav" aria-label="${S.footerNav}">${columns.map((c) => html`<div><p class="site-footer__title">${c.title}</p><ul role="list">${c.links.map((l) => html`<li>${a(l, page)}</li>`)}</ul></div>`)}</nav>
</div>
<ul class="site-footer__legal" role="list">${legal.map((l) => html`<li><a href="${l.href}">${l.label}</a></li>`)}${site.tags.length ? html`<li><button type="button" class="linklike" data-privacy-choices>${S.privacyChoices}</button></li>` : ''}</ul>
<p class="site-footer__note">© ${site.legalName || site.name}.${site.notice ? html` ${site.notice}` : ''}</p>
</div>
</footer>`;
}
