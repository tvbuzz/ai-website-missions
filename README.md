# ai-website-missions

A brief goes in, a complete static website comes out, and one command scores it.

This is the first working slice: a generator, the shared core that every site is built from, a sample site made from a fictional brief, a check that scores a built site in a real browser, and tests. Nothing here is deployed anywhere.

## Run it

Needs Node 22. The check and the image script also need Playwright with its Chromium on the machine; they install no browser.

```
npm install          # four small libraries, see "Dependencies"
npm run build        # sites/sample  ->  dist/sample
npm run serve        # http://127.0.0.1:8080, with the lead form working against a store kept in memory
npm run check        # build, serve, score in Chromium, print tables, exit 1 on any miss
npm test             # 67 tests for the core, the lead endpoint and the check itself
```

Any site folder works in place of the sample:

```
node bin/build.js <site folder> [--out <folder>] [--direction <id>] [--draft]
node bin/check.js <site folder> [--out <folder>] [--direction <id>] [--reference <url>] [--lighthouse]
```

- `--direction` builds one of the brief's design directions. Without it the build takes the one the brief's approval names.
- `--draft` builds from a brief that is not yet ready, shows proof marked "confirm first" with a visible mark, and keeps every page out of search engines.
- `--reference` scores one live page with the same scorer and prints it beside the built site. `npm run check` passes the home page of provalytics.com. If the network refuses it, the check says so and goes on.
- `--lighthouse` adds a Lighthouse run of the home page. Lighthouse is not a dependency: install it for one run with `npm install --no-save lighthouse`. It does run with the Chromium that Playwright installs (tried with Lighthouse 13.7.0).

The check's report is also saved as `dist/<site>/check-report.md`.

## What a site is

One folder for each site. The sample is `sites/sample`; a second, smaller one is `test/fixtures/minimal-site`.

| File | What it holds |
|---|---|
| `brief.json` | The merged brief, in the intake format (`core/schema/brief.schema.json`, copied unchanged from the intake design). Company, offers, proof, taste settings, must-haves and must-nots, home sections, design directions. |
| `site.json` | What a build needs and the intake brief has no place for: the site's address, navigation, people, the form's address, topics, lead offers, tracking tags, legal pages, icons, redirects (`core/schema/site.schema.json`). |
| `content/home.md` | The home page's words, one block for each home section. |
| `content/pages/*.md` | Service, about, contact, landing, legal and thank-you pages. Front matter names the template and the address. |
| `content/articles/*.md` | Articles. Front matter: title, description, date, updated, topics, author. |
| `assets/` | Logo, icons, social images, pictures. `npm run assets` draws the icons and social images. |

The generator refuses to build from one person's brief, from a brief with an open conflict, or from one that is not ready (unless `--draft`). It stops, with the file and the reason, on a missing description, an unknown topic, a missing or outside-hosted image, two pages at one address, text too faint to read, a colour or weight that is not one, a link that is a script, or a page that breaks one of the brief's own rules.

Content, the brief and the site settings are treated as untrusted: Markdown's raw HTML is escaped, every value in a template is escaped, design tokens are checked before they reach the stylesheet, and every finished page is scanned for addresses, scripts and elements that a page built here never holds.

## How the core is laid out

Everything shared is in `core/`, a package of its own (`@ai-website/core`, version in `core/package.json`, history in `core/CHANGELOG.md`). No file in it names a site, and a test keeps it so. It has three parts, and the split is the point:

```
core/
  foundation/   what a visitor does not choose and a client does not style. Updates on its own.
    head.js, shell.js         title, description, canonical, Open Graph, both feed links, skip link, main landmark
    jsonld/                   one schema graph a page, from one typed builder for each node
    outputs/                  RSS, JSON feed, sitemap, robots, llms.txt, security headers, redirects
    forms/                    the form, its small script, the lead handler and its Worker wrapper
    consent/                  the gate that holds every tracking tag back
    image.js, markdown.js     sized, lazy images; Markdown with no raw HTML
    invariants.js, rules.js   what every page must hold; the brief's own must-haves and must-nots
  blocks/       the visible building blocks: five first screens, four grids, two headers,
                sixteen home sections, the page templates
  theme/        a brief's taste turned into design tokens and template choices
  schema/       the brief format, the site settings format, the table from taste to tokens
  build.js      puts them together
```

- **Foundation** never reads a theme, so an update to it cannot change how a client's site looks.
- **Theme** belongs to the client's site. It is computed from the brief's taste settings and the chosen direction, through the intake's own table (`core/schema/taste-tokens.json`): colours, type scale, spacing, density, radius, motion, and which first screen, grid and header to use.
- **Blocks** are the fixed set that every design is put together from, so a core update reaches every site.

Each build records the core's version: in `build.json` beside the pages, and in each page's `generator` tag.

### Add it once

A new schema type is one new builder, registered in one place (`core/foundation/jsonld/nodes/index.js`):

```js
export default {
  name: 'speakable',
  when: (page) => page.kind === 'article',          // optional
  build: ({ page, site, id, ref }) => ({ '@type': 'SpeakableSpecification', '@id': id.of(page, 'speakable'), cssSelector: ['h1'] }),
};
```

At the next build it is in the graph of every page it applies to, on every site. `test/add-once.test.js` does exactly this and then reads every page of two unrelated sites. The build validates each graph (ids, references that resolve, dates, addresses, required properties), so a builder that points at a node that is not there stops the build.

### What is built

```
dist/<site>/
  public/            the static site: pages, hashed assets, feed.xml, feed.json, sitemap.xml,
                     robots.txt, llms.txt, 404.html, _headers, _redirects
  worker/            the lead endpoint, in the layout of Cloudflare Workers with static assets
  wrangler.example.jsonc
  build.json         core version, brief, theme, pages, the brief's rules and their results
```

The same input builds the same bytes: no clock, no random value.

## The lead form

A form posts to the address in `site.json` (`forms.action`). With scripts on, the page sends it in the background and shows the result in place; with scripts off, the browser posts it and lands on the thank-you page.

The endpoint is `core/foundation/forms/lead-handler.js`: a portable function that takes a standard `Request` and returns a standard `Response`. `worker.js` is a thin wrapper in the **Cloudflare Workers with static assets** layout (not the Pages functions layout): it sends the form's address to the handler and everything else to the static files. It checks that the post comes from the site itself, stops reading at 16 KB, validates each field and strips control characters, has a trap field that bots fill and people never see, refuses a form filled faster than a person can type, and never drops a lead quietly. If it runs on another host than the pages, `ALLOWED_ORIGIN` names the site: the handler then answers the browser's cross-origin checks for that one origin and sends people back to the site. The page holds no key: the store's address and token come from the host's own secret store at run time.

**It has never run on Cloudflare.** Only the tests and the check run it, on this machine, against a store kept in memory. What it still lacks:

- a rate limit, and a challenge such as Turnstile for when the trap is not enough;
- delivery to a real place: a CRM, an email or a queue, with a retry when that place is down;
- the reference site's cookie that remembers a returning lead and swaps the offers shown;
- a record of consent to marketing, where the law wants one;
- a deploy: `wrangler.example.jsonc` is a sketch written from memory and not tried.

## The check

`npm run check` builds the sample, serves it on this machine through the built Worker file, opens every page in headless Chromium and fails on any miss:

- for each page: compressed HTML under 25 KB, at most 7 first-party requests, no render-blocking or inline script, largest paint within a second and never a lazy image, no layout shift, one valid schema graph, one h1, a main landmark, a skip link, canonical, description, sized images with alt text, both feed links, no console error, no outside request before consent, no sideways scroll at 390 pixels;
- for the site: sitemap and RSS parsed by the browser, the JSON feed, robots, llms.txt listing every page, every sitemap address answering, no broken internal link or anchor, the trailing-slash redirect, the security header, social images;
- the lead form from a real page to the store, with scripts off, with the trap filled, from another site, with a bad address, and a search of every served file for a key;
- the consent gate as a visitor in Europe, one outside it, and one who sends Global Privacy Control;
- the brief's own must-haves and must-nots.

The targets come from the reference site as the project's notes recorded them. The numbers are a floor, not a public score: the pages are served over a loopback connection.

## Dependencies

Four, all without native code, all used only at build time:

| Library | Why |
|---|---|
| `marked` | Markdown. No dependencies of its own, and its renderer can be replaced, which is how raw HTML is escaped and images go through the image helper. |
| `yaml` | Front matter. Hand-parsing YAML is where content bugs come from. |
| `ajv` | Validates the brief against the intake's JSON Schema (draft 2020-12), so the generator and the intake cannot drift apart unseen. |
| `image-size` | Reads width and height from an image file's header, so every image states its size. |

No client-side framework, no bundler, no template engine: pages are built with a small tagged template that escapes every value. Tests use Node's own runner. Playwright is expected on the machine and is not declared here.

## Design directions: what there is, and what the full set needs

The intake design decided that directions differ in structure, not one layout in three colours. Today the generator has:

- five first screens (statement, words beside a picture, data-led, latest article, a customer's result), four grids (single column, cards, ruled columns, asymmetric) and two headers, chosen by the names in the taste table; a test checks that every name the table can produce exists;
- the order of home sections taken from the direction;
- a building block for each of the sixteen home section types the brief format names;
- the brief's rule that two directions must differ on enough main settings, checked at build;
- the sample's three directions, which build to three different first screens and all pass the check.

What the full template set would still take:

1. **Recipes.** The table's five starting recipes are not read. The generator builds whatever settings a direction holds; it does not start a direction from a recipe or check a recipe's `needs` (for example three recent articles for the journal).
2. **Inside pages.** Service, article, about and contact pages have one arrangement each. A direction changes their tokens, grid and header, not their structure.
3. **Fidelity to the mockups.** The first screens were built from the table's names, not from the intake's three mockups. The journal's masthead and its "more reading" list, and the drawn board of the second mockup, are not here.
4. **Pictures.** The "kind of picture" setting picks no picture: the first screen shows the image the content names, or none.
5. **The sample round.** The interview's twelve small first screens need a way to build one first screen alone from a table of settings. `buildSite` builds whole sites only.

## Assumptions

Where the project's notes on the reference sites were silent, or showed a fault not to copy, this is what was chosen:

- **Addresses** always end in a slash and are files named `index.html`. The reference mixes both forms.
- **Hosting files.** `_headers`, `_redirects` and the Worker config follow Cloudflare's conventions as I know them; none was tried against Cloudflare.
- **Consent** asks visitors in Europe and loads tags elsewhere unless Global Privacy Control is on, as the reference does. Europe is guessed from the browser's time zone; a zone that names no place is asked too. `site.json` can ask everyone instead. A choice made on the site outranks the browser's signal. Declining after accepting stops tags from the next page on, not ones already running. A tag that reports to a host other than its own is blocked by the security header until that host is added by hand. This is not legal advice.
- **Fonts** are system font stacks. No font is fetched from another host; self-hosted fonts are not built yet.
- **Styles** are in the page (16 KB before compression) until a site passes 40 pages, then one shared file. The security header allows that one style block by its hash.
- **Words the core writes** ("Skip to content", form labels, consent text) are English only.
- **Schema validity** means the graph's shape and wiring, as this repository's checker reads them. It is not Google's rich results test.
- **Dates.** A page's modified date is the `updated` line of its content file, which is required. Nothing is read from the file system or from git.
- **Images** are served as they are in `assets/`. The helper builds a source set from files named `<name>-640w.jpg`; nothing resizes or converts photographs.
- **Compression** in the local server is Brotli at level 5, a stand-in for what a host does.
- **The first image in a text** gets high priority if it comes within the first 1,500 characters, a guess at the first screen. The check catches the case where the guess is wrong.
- **Only the first reference site**, provalytics.com, was in the project's notes when this was built. The second could not be reached, so nothing here is modelled on it.

## Not here yet

No deploy, no CI workflow, no CMS or editor, no site search, no multi-language sites, no image pipeline, no real lead store, and no way to take articles from another system: they are Markdown files in the site's folder. Social images are not made at build time; `npm run assets` draws them and they are committed.
