# Changelog of the shared core

Every site records the core version it was built with, in its `build.json` and in each page's `generator` tag. A change here reaches a site at its next build.

How versions move: a patch for a fix that changes no page's meaning; a minor version for something added to every site (a schema type, a head tag, a check); a major version when a site's folder must change to build again.

## 0.1.0

The first version.

- Foundation: page head (title, description, canonical, Open Graph, both feed links, licence), page shell with skip link and main landmark, one schema graph a page from typed node builders (Organization, WebSite, WebPage and its kinds, BreadcrumbList, Service, Blog, BlogPosting, ItemList, FAQPage, Person, the editorial team), RSS and JSON feeds with full text, sitemap with a modified date for each entry, robots file, llms.txt listing every page, security headers, redirects, the image helper, Markdown with no raw HTML, the lead form with its handler and Worker wrapper, the consent gate, the page invariants and the brief's own rules.
- Blocks: five first screens, four grids, two headers, sixteen home sections, templates for home, service, article, article listing, topic, about, contact, landing, legal, thank-you and not-found pages.
- Theme: taste settings and a design direction turned into design tokens and template choices, through the intake's table; contrast checked at build.
