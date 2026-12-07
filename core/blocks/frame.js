// The frame around every page: header, breadcrumb, footer. No header needs
// script: on a small screen the menu folds into a details element, which the
// browser opens and closes by itself.
import { html, attrs } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { isExternal } from '../foundation/urls.js';
import { btn } from './parts.js';
import { mailLink } from '../foundation/email-off.js';

export const a = (link, page, cls) => html`<a${attrs({
  href: link.href, class: cls,
  'aria-current': link.href === page.path ? 'page' : null,
  rel: isExternal(link.href) && link.href.startsWith('http') ? 'noopener noreferrer' : null,
  target: isExternal(link.href) && link.href.startsWith('http') ? '_blank' : null,
})}>${link.label}</a>`;

// The header. Three templates, picked by the theme: a full menu (header-full); a logo and one
// button (header-minimal); or, for a direction that reads like a journal or sets its words in
// the middle, a masthead: the name large, the company's standing line and where it is, and the
// menu on a line of its own (centred, all three, where the words are).
export function header(ctx, { minimal = ctx.theme.structure.header === 'minimal' } = {}) {
  const { site, page, img, actions } = ctx;
  const masthead = !minimal && ctx.theme.structure.header === 'masthead';
  // The main button stands beside the menu: an entry of the menu that says the same words is
  // left out, so that the header does not offer one thing twice.
  const said = (t) => String(t).trim().toLowerCase();
  const nav = site.navigation.filter((n) => n.children?.length || said(n.label) !== said(actions.primary.label));
  const flat = nav.flatMap((n) => [n, ...(n.children || [])]);
  // With no logo, the name is the wordmark, set in the site's own heading type, with the site's
  // icon before it; the icon says nothing the name does not, so it has no words of its own.
  const mark = site.icons?.svg;
  const brand = site.logoFile
    ? html`<a class="brand" href="/">${img(site.logoFile, { alt: site.name, eager: true })}</a>`
    : html`<a class="brand brand--wordmark" href="/">${mark ? html`<img${attrs({ class: 'brand__mark', src: mark.url, width: mark.width, height: mark.height, alt: '', decoding: 'async' })}>` : ''}<span class="brand__name">${site.name}</span></a>`;
  const menu = minimal ? '' : html`<nav class="nav" aria-label="${S.primaryNav}"><ul role="list">${nav.map((n) => html`<li>${a(n, page)}${n.children?.length ? html`<ul class="nav__sub" role="list">${n.children.map((c) => html`<li>${a(c, page)}</li>`)}</ul>` : ''}</li>`)}</ul></nav>`;
  const folded = minimal ? '' : html`<details class="nav-m"><summary>${S.menu}</summary><nav aria-label="${S.primaryNav} (${S.menu})"><ul role="list">${flat.map((n) => html`<li>${a(n, page)}</li>`)}</ul></nav></details>`;
  const cta = btn(actions.primary, 'btn--sm site-header__cta');
  if (masthead) {
    const where = [site.address?.locality, site.address?.region].filter(Boolean).join(', ');
    return html`<header class="site-header site-header--masthead${ctx.theme.structure.centred ? ' site-header--centred' : ''}">
<div class="wrap masthead">
${brand}
<p class="masthead__line">${site.oneLiner}${where ? html` <span class="masthead__place">${where}</span>` : ''}</p>
</div>
<div class="wrap site-header__in masthead__bar">
${menu}
${cta}
${folded}
</div>
</header>`;
  }
  return html`<header class="site-header">
<div class="wrap site-header__in">
${brand}
${menu}
${cta}
${folded}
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

// One stretch of opening hours in words: "Dinner: Wednesday to Saturday, 18:00 to 22:00". Days
// that follow one another in the week are said as a run.
export function hoursLine(h) {
  const order = S.days;
  const at = [...new Set(h.days)].map((d) => order.indexOf(d)).sort((a, b) => a - b);
  const runs = [];
  for (const i of at) { const last = runs.at(-1); if (last && i === last.at(-1) + 1) last.push(i); else runs.push([i]); }
  const said = runs.flatMap((r) => (r.length >= 3 ? [`${order[r[0]]} ${S.to} ${order[r.at(-1)]}`] : r.map((i) => order[i])));
  const days = said.length > 1 ? `${said.slice(0, -1).join(', ')} ${S.and} ${said.at(-1)}` : said[0];
  return `${h.label ? `${h.label}: ` : ''}${days}, ${h.opens} ${S.to} ${h.closes}`;
}

export function footer(ctx) {
  const { site, page, theme } = ctx;
  const columns = site.footerColumns;
  const legal = [
    { label: 'Privacy', href: site.urls.privacyPath },
    // A regulated business's complaints procedure, which its regulator wants found from every page.
    ...(site.urls.complaintsPath ? [{ label: S.complaints, href: site.urls.complaintsPath }] : []),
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
<address>${site.email ? html`${mailLink(site.email)}<br>` : ''}${site.telephone ? html`<a href="tel:${site.telephone.replace(/[^+\d]/g, '')}">${site.telephone}</a><br>` : ''}${where}</address>
${site.openingHours?.length ? html`<p class="site-footer__hours"><strong>${S.openingHours}</strong>${site.openingHours.map((h) => html`<br>${hoursLine(h)}`)}</p>` : ''}
${site.social?.length ? html`<ul class="site-footer__social" role="list" aria-label="${S.socialPages}">${site.social.map((l) => html`<li><a href="${l.url}" rel="me" data-network="${l.id}">${l.label}</a></li>`)}</ul>` : ''}
</div>
<nav class="site-footer__nav" aria-label="${S.footerNav}">${columns.map((c) => html`<div><p class="site-footer__title">${c.title}</p><ul role="list">${c.links.map((l) => html`<li>${a(l, page)}</li>`)}</ul></div>`)}</nav>
</div>
<ul class="site-footer__legal" role="list">${legal.map((l) => html`<li><a href="${l.href}">${l.label}</a></li>`)}${site.tags.length ? html`<li><button type="button" class="linklike" data-privacy-choices>${S.privacyChoices}</button></li>` : ''}</ul>
<p class="site-footer__note">© ${site.legalName || site.name}.${site.notice ? html` ${site.notice}` : ''}</p>
</div>
</footer>`;
}
