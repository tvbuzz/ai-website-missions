# Changelog of the shared core

Every site records the core version it was built with, in its `build.json` and in each page's `generator` tag. A change here reaches a site at its next build.

How versions move: a patch for a fix that changes no page's meaning; a minor version for something added to every site (a schema type, a head tag, a check); a major version when a site's folder must change to build again.

## 0.3.0

The generator builds a brief exactly as the intake's interview writes it. A site folder that built with 0.2.0 may be refused where its brief is not in the intake's format, each time by name.

- Format: `schema/brief.schema.json` and `schema/taste-tokens.json` are the intake's files, byte for byte. `schema/marks.json` lists the marks a page carries. `schema/format.lock.json` holds the digest of the three; a test fails when one changes without the lock, and the intake's receiving check fails when its copy differs.
- Rules: an optional line `scope` (`every_page`, `home_page`, `any_page`) says where a rule must hold, and is read before the rule's words. In the words, a "no" or "not" before "on every page" no longer makes it some pages, and "on all our pages" is every page. A rule whose words name some pages only fails when the thing is nowhere, passes when it is everywhere, and otherwise goes to a person. A test that names a `data-` mark no block writes goes to a person, with the reason.
- Marks: buttons carry `data-action` (primary, secondary), links to named pages `data-link`, lead forms `data-form`, figures `data-stat`, sources `data-source`. A content file names its page with `mark:`, a short name in small letters; anything else stops the build, and the name is written into a link as text whatever it holds.
- Content files: a field whose text has a set form in `schema/content.schema.json` (`mark`, a source's or an item's `href`, `leave_out`) is held to it, and a direction's block takes `sections` and `full_title` only. Before, the build passed such a fault over in silence. No kind of fault is passed over now.
- Figures: a figure names a line of the brief's proof (`proof:`) or its own `source` (label, href). Unconfirmed proof is left out of a build to publish and marked in a draft. The proof bar shows the brief's statistics with their sources. A proof line's note is never printed; a quotation's signer is read from its text; `quote:` places a quotation with any home section; `show:` picks the offers a section lists.
- Company: a remark in the brief's `legal_name` or `since` is set aside with a note; `site.json` holds the confirmed `organization.legal_name` and `organization.founding_date`. A site with no logo file shows its name in words.
- Draft: `--draft` or `"draft": true` in `site.json`. Every page shows a draft strip (`data-draft`), carries `noindex`, `robots.txt` shuts crawlers out, and `llms.txt` says it is a draft and marks unconfirmed figures; a build to publish leaves a key message with an unconfirmed number out of `llms.txt`.
- Pages: `page` (a plain page), `case_study` (facts, results with sources, an `Article` in the schema graph) and `case_studies` (the list). The home section `case_studies` falls back from the copy's items to the pages to the brief's proof.
- Directions: `directions:` in `content/home.md` holds the words that differ in one direction.
- Small mends: a control character in a content file, the brief or the settings is left out with a note, and none reaches a feed or the sitemap; a look setting of the wrong type (a list or a group where one value belongs) is named instead of tripping the build; the check counts a page's own social image from the build's record; the check's `--help` prints the usage; a brief's word to avoid that is a sentence is said once and not searched for.
- Accessibility: the movement on scroll (`motion: expressive`) moves and no longer fades. The fade lowered the contrast of text while it ran, which Lighthouse counted (97); it is 100 again.

## 0.2.0

Mends from the review of the first version. A site folder that built with 0.1.0 may now be refused, each time by name: the build says which file and which field.

- Content files: every front-matter field a template reads has a type (`schema/content.schema.json`). A field that should be text and is a list or a name with a value stops the build with the file, the field and the way out. Numbers stay as typed; an empty field counts as left out. As a backstop the escaper refuses to write anything that is not text.
- Files: a site is built only from plain files in its own folder. A symbolic link anywhere under it, a pipe or a device stops the build. The image script reads and writes the same way. Image names are read as names, never as patterns.
- Head: one list of rules for the head of a page (`foundation/head-rules.js`), used by the build on every page and by the check in the browser on every page: character set, viewport, four icons, title, description, canonical, both feed links, licence, Open Graph with image size, the Twitter card, article dates, the generator tag.
- Leaks: a page, feed, sitemap or crawler file that shows "[object Object]", "undefined", "null", "NaN", "Invalid Date" or "${", where no text of the site holds that word, stops the build. A paragraph that holds a block, and an empty heading, paragraph or list item, stop it too; a picture in running text now gets a line of its own.
- Output: a build empties its output folder only if a build made it (it leaves a marker, `.ai-website-build`), and never a folder that holds the site, the generator, the working folder or the home folder.
- Security header: tag and form hosts must be plain host names, so none can add a rule. `Strict-Transport-Security` no longer covers subdomains unless `security.hsts_include_subdomains` is set in `site.json`.
- Rules from the brief: one that says "on every page" must be met on every page, for words and for elements.
- JSON feed: icon addresses are full ones. Articles show the published date and, when it differs, the updated date; an updated date before the published one is refused. The consent panel says that counting is on when it is reopened where the tag already runs. A site with a tracking tag must have the privacy-choices control on every page.
- Lead form: the trap field is named `hold_blank`, a name no browser fills in. A lead that could not be delivered, or that no store is set for, is logged without the visitor's details.
- Addresses: a backslash or a control character in a link is refused ("/\\host/" is another host to a browser). Honest text that looks like a tag no longer stops a build.
- The build record holds a digest of the core's own files beside the version, so two different cores with one version number can be told apart.
- Markdown: words after a literal `<kbd>`, `<code>`, `<pre>` or `<script>` tag are escaped like all others. Before, the Markdown library took them for markup, and a tag typed after one (`<a/href=...>`, `<svg/onload=...>`) reached the page as a real tag. The page rules now also read an attribute that follows a slash or a closing quote.
- Files, again: a file with a second name somewhere else on the machine (a hard link) is refused like a shortcut. An asset with no file ending is refused by name.
- Search engines: a page that should be found may not carry `robots noindex`, a page kept out must carry it, and `noindex` on an article is refused (articles are in the feeds and the sitemap).
- Rules from the brief, again: words that name some pages only ("each page of the services section", "every page except...") are not read as "every page"; the rule is asked for somewhere on the site and its detail says that a person checks where.
- Left-out fields: a step, an item or a route without its text prints no empty paragraph; a field typed as `""` counts as left out; a file that opens with a byte-order mark is read. A site with nothing published yet says so and prints no empty list. An empty list, section or navigation stops the build like an empty paragraph.
- Ids: a heading named "Main" or "Offer" no longer takes the id the skip link or the offer link points at, and an id used twice on a page stops the build.
- Leaks, again: "{{" counts as a template's own text; "undefined", "null" or "NaN" as a piece of an address is named. A program-word in the brief, the settings or a title is said as a note at build, since there the build cannot tell it from a leak.
- Settings: an empty alt text for the social image is refused in `site.json`; a very long email address is answered at once.
- Lead form, again: the log line for a lead that was not delivered holds no address.

## 0.1.0

The first version.

- Foundation: page head (title, description, canonical, Open Graph, both feed links, licence), page shell with skip link and main landmark, one schema graph a page from typed node builders (Organization, WebSite, WebPage and its kinds, BreadcrumbList, Service, Blog, BlogPosting, ItemList, FAQPage, Person, the editorial team), RSS and JSON feeds with full text, sitemap with a modified date for each entry, robots file, llms.txt listing every page, security headers, redirects, the image helper, Markdown with no raw HTML, the lead form with its handler and Worker wrapper, the consent gate, the page invariants and the brief's own rules.
- Blocks: five first screens, four grids, two headers, sixteen home sections, templates for home, service, article, article listing, topic, about, contact, landing, legal, thank-you and not-found pages.
- Theme: taste settings and a design direction turned into design tokens and template choices, through the intake's table; contrast checked at build.
