# Changelog of the shared core

Every site records the core version it was built with, in its `build.json` and in each page's `generator` tag. A change here reaches a site at its next build.

How versions move: a patch for a fix that changes no page's meaning; a minor version for something added to every site (a schema type, a head tag, a check); a major version when a site's folder must change to build again.

## 0.7.0

A site as it comes keeps no campaign tag in a visitor's browser, reads none from it and sends none with a form before the visitor accepts. Before, every site kept the tags in the tab's storage and read the tab's list of addresses and the page that led to a form, and asked nobody. Why: what a site as it comes does with campaign tags should not, of itself, call for a consent banner anywhere, as 0.4.0 decided for the cookie that recognises a returning visitor, and the European regulators' guidance (EDPB Guidelines 2/2023 on Article 5(3) of the ePrivacy Directive, version 2 of 7 October 2024, paragraphs 44 and 49 to 51) reads the rule on what a site keeps in or reads from a browser broadly, links that carry a tag for tracking among them. It does not name campaign tags: that they fall under it is the careful reading that this default takes. Whether a place has such a rule is the site owner's to settle, and none of this is legal advice.

- Campaign tags are a setting of each site. `"serves": { "only_places_without_consent_rule": true }` in `site.json` states that the site serves only places with no consent rule; such a site keeps and sends the tags as 0.6.0 did, with the same two scripts, byte for byte. The build notes what the setting does. A site that says nothing is as it comes.
- A site as it comes, with no consent gate: no page loads `campaign.js`, so a page with no form loads no script again, and the form's script holds no line about campaign tags (1,661 bytes; it was 3,533). A lead carries no campaign tags.
- A site as it comes, with a consent gate: `campaign.js` and the form's script ask the gate before they read anything, each time anew, and do nothing without the visitor's own yes. A tag that loads unasked outside Europe is no yes, nor is a browser's Global Privacy Control signal, nor a gate whose script did not load. At a yes, the page reads its own address; afterwards the form's script looks where 0.6.0 looked. After a no, what was kept is taken away and nothing is read. A page that the Back button brings back as it was goes by the choice as it stands when the form is sent.
- The gate tells the site's other scripts of the visitor's choice (`consentChoice()`, and an event `consent:change` when the visitor clicks, on this page or in another tab of the same browser, and when the Back button brings a page back as it was, so that a page left open or set aside goes by a later choice at once). A choice that a browser could not keep is forgotten when its page is left. On a site where a yes covers campaign tags, both texts of its panel end with a sentence that says so.
- The form function reads campaign tags from the address of the page a form was sent from only with `CAMPAIGN_FROM_ADDRESS=on`. With no setting, an empty one or any other word it leaves that address unread, for a plain post and for the page's script alike. The build writes the setting into the sketch of the deploy settings only for a site that says it serves only places with no consent rule. What the page's own script sends is taken as before.
- A build records the way it took: `campaign_tags` in `build.json` is `none`, `after_yes` or `unasked`.
- The check reads the way from the site's settings, not from the build, and tries it in a watched browser: on a site as it comes, that before a yes nothing is kept, no script reaches for the tab's storage, the browser's lasting storage, the tab's list of addresses or the page that led here, and no tag goes with a form or is read with scripts off; with a gate, that after a yes the tags of the page the visitor landed on arrive, and that after a no they are gone, though the tab's list still names them.
- Not yet: the go-live module sends no plain settings to a site's script, so a published site that keeps tags unasked gets none with scripts off.
- The page's side of the cookie that recognises a returning visitor, for a site whose settings ask for it (`forms.visitor_cookie`) and whose form goes to its own host. A site as it comes gets none of it: its files are the same, byte for byte, and its pages ask the form function nothing that a visitor did not start.
  - Every form of such a site ends with a line that is hidden until the function says that a form was sent from this browser before: "Welcome back. A form was sent from this browser before." and a control, "Not you?". The function knows a browser, not a person, so the line names nobody and fills in no field. It keeps its place while hidden, so a form does not move when it appears.
  - "Not you?" asks the function to forget this browser (`DELETE` on the form's address, which takes the cookie away). Only when the function has answered that it did, the page says so ("Done. This site no longer recognises this browser, and the form has been cleared."), and every form of the page is set back to how it came: fields empty, no thank-you, the greeting gone, whoever typed what was in them. A page of the site that stands open in another tab does the same at once. A page that the Back button brings back, as it was or loaded anew with what the browser kept of its fields, does the same. A browser may draw such a page before the page's script has run, with the fields filled in again, so on these sites the words in a form's fields stay unseen until the script has looked at them; should the script never come, they show after three seconds, so that a form stays usable. Tried in Chromium only. A later visitor's own words on such a page stay.
  - How the other pages learn of a press: the page leaves a mark in the browser's lasting storage (`localStorage`, key `lead-forgotten`: a random number, new with every press, nothing of the person), and a page notes the mark it last went by in its entry in the tab's history. Every page with a form reads the mark, for every visitor, a decliner too, so the privacy page of such a site should name it; neither is written in a browser where nobody pressed. In a browser that refuses its lasting storage, a page that the Back button brings back comes back empty whoever wrote in it, and a page left open asks the function again each time it is looked at and empties itself when the answer has turned from yes to no; a page left open there that was never greeted is not reached.
  - Not greeted, and the function not asked about them: a browser that sends Global Privacy Control, a visitor who declined in the site's consent gate, and one whose gate did not load. A visitor who has made no choice in the gate is greeted: the site asked for this cookie in its settings, and whether that needs consent where it serves stays its owner's to settle, as the build's note says. The page's script never sets or clears the cookie by itself: a decline hides the greeting and leaves the cookie to the function.
  - With scripts off nobody is greeted. The form then ends with "On a shared computer?" and a plain button, "Forget this browser", which posts the function's field `forget`; the Enter key in a field still sends the form.
  - A form that was sent is emptied on such a site, so that the browser has nothing of its sender to fill in again.
  - It is a file of its own, `returning.js` (6.8 KB as served, 2.6 KB zipped, deferred, on pages with a form only). The form's script is untouched, so a site that keeps campaign tags unasked still ships 0.6.0's two scripts byte for byte.
  - The check walks the path on such a site (a form sent, the return, "Not you?", the next return), and on any other site holds the pages to showing no greeting and asking the function nothing but to take a form.
  - Not done: "Not you?" leaves the choice in the consent gate and the campaign tags kept in the tab as they are, and does not take a lead that was already sent out of the lead store. It cannot reach what the browser itself remembers of a form: the names and addresses that a browser offers to fill in are the browser's to forget. A form that is still on its way to the function when "Not you?" is pressed in another tab arrives, and sets the cookie again. The function still sets the cookie for a visitor who declined in the gate, since it cannot know of the choice, and such a visitor sees no "Not you?". A site published with the go-live module gets these pages but not the cookie yet, so its forms ask the function and are always told no.

A minor version, though a site as it comes now does less: every site's pages and form function behave differently after its next build, and no site's folder has to change to build again. A site whose owner states that it serves only places with no consent rule says so with the one line, and then keeps the tags as before, bar the reading with scripts off on a published site, named above.

## 0.6.0

A lead keeps its campaign tags when the visitor landed on a page with no form. Before, the tags were read only by the form's script, so a visitor who came from a campaign to a case study, the about page or any other page with no form, and wrote later from the contact page, reached the lead store with none.

- Every page with no form loads `campaign.js`, deferred: a few lines, under 600 bytes, one more request, for a file that a browser may keep for a year. Where the address carries campaign tags and none are kept yet, it keeps them in the tab's own storage (`sessionStorage`, key `lead-campaign`), where the form's script has always kept them. It sets no cookie, keeps nothing in any place that outlasts the tab, and sends nothing.
- The form's script, where nothing was kept, also looks in the tab's list of this site's addresses, oldest first, where the browser gives one, and in the address of the page that led to the form. So the tags arrive in a browser that refuses storage too, if it gives that list; one with neither carries them a single step, from the page it landed on to a form on the next.
- The tags are those of the first address of the visit that had any. Before, a first page with a form and no tags fixed "none" for the whole visit, and an empty entry was kept; now nothing is kept for a visit with no tags.
- The check sends a form after landing on a page with no form, as a browser with no such list would, and names a site where the tags are lost.

## 0.5.0

The generator builds a brief exactly as the intake's interview writes it. A site folder that built with 0.2.0 may be refused where its brief is not in the intake's format, each time by name.

On its own branch this entry was numbered 0.3.0, and a site built there recorded that number. Lead capture took 0.3.0 to 0.4.0 before the two were joined, so it is 0.5.0 here; the digest in a site's `build.json` tells the two cores numbered 0.3.0 apart. What this entry says of a site folder that built with 0.2.0 holds for a folder that built with any core before this one. It stays a minor version, as its author numbered it.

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


## 0.4.0

The cookie that recognises a returning visitor is off unless a site asks for it. Before, every site set it with the first form that was kept. Why: a cookie that recognises a visitor needs their consent in several countries, and a site should need no consent banner as it comes. No page changes; every site's form function does, at its next build.

- The form function sets and reads the cookie only with `VISITOR_COOKIE=on`. With no setting, an empty one or any other word it is off: none is set, none is read, a form carries no visitor number, and `GET` on the form's address answers `known: false`.
- A site asks for it in its settings: `forms.visitor_cookie: true` in `site.json`. The build then writes `VISITOR_COOKIE: "on"` into the sketch of the deploy settings, and notes that the privacy page has to state the cookie and that nothing here asks a visitor for consent.
- A site that was built with an earlier core had the cookie on. Built again with this one it is off, and a cookie that a browser still holds is taken away as 0.3.2 describes.
- The local server behind `npm run serve` and `npm run check` gives the function the setting as the build wrote it, so a site served there behaves as its settings say.
- A site that asks for the cookie while its form is sent to another host is told by the build that the setting does nothing there: the cookie is never set on another host than the pages. The setting is then not written into the sketch either.
- A form address written as a full address on the site's own origin (`forms.action`) is the site itself, not another host: the sketch names its path for the site's script, and the cookie can be asked for there. Before, the sketch named no path for it.
- Not yet: the go-live module sends no plain settings to a site's script, so a published site cannot have the cookie on until it does. The build's note says so.

A minor version, though nothing is added: every site's form behaves differently after its next build, and no site's folder has to change to build again.

## 0.3.2

A fix to the form's function for a site whose visitor cookie is switched off after it was on. No page changes.

- With `VISITOR_COOKIE=off`, a browser could keep an older `__Host-lv` cookie for up to 180 days: unread, but still there. Now every answer that the function builds for a request that carries one tells the browser to drop it: a form that is kept, a form that is refused, a look (`GET`) and a "forget me" alike. (Not the script's last word when the function itself fails, a 500, which is not built from the request; and not the answer to a browser's cross-origin check on another host than the pages, which carries no cookie.) A browser that holds none gets no cookie header at all.
- The browser has to reach the form's address for that. The pages are static files and cannot take a cookie away, so a visitor who never sends a form again keeps the unread cookie until it runs out.

## 0.3.1

A fix to the form's function for a site that is published before its token for the lead store is set. No page changes.

- With the lead store bound (`LEAD_STORE`) and no token (`LEAD_STORE_TOKEN`), a form is answered at once with "write to us directly" (503, `not_configured`), the same answer as with no store at all, and the host's log names the missing token. Before, the store was asked twice without a token, refused both, and the visitor was told to try again, which could not work. A store reached by address (`LEAD_STORE_URL`) is asked as before.

## 0.3.0

The lead form gets a real destination. The form's function (`foundation/forms/lead-handler.js`) is now one file with no imports that is also the whole of a site's Worker script, and it passes each lead to the lead store (`lead-store/` at the top of the repository). No page changes; a built site's `worker/` folder does.

- The script: the form's address goes to the function, every other request goes back to the static files, so an address that matches no file still gets the site's own not-found page. Every answer the script writes carries its own headers, since the site's header file does not reach them.
- The store: a lead is posted with the site's write token, over a service binding (`LEAD_STORE`) or to an address (`LEAD_STORE_URL`). The store reads the site from the token alone. A store that stumbles is tried once more with the same lead id, an entry the store finds at fault is not, and a store that does not answer is given up after eight seconds.
- Limits: an optional rate-limit binding (`LEAD_LIMITER`) as a first fence; the store's own limit reaches the visitor as "try again later". The sender reaches the store as a fingerprint keyed with the site's token, never as a network address.
- The cookie: `__Host-lv`, a random number and its signature, set only after a form was handed in and kept. `GET` on the form's address says whether the browser is known, `DELETE` forgets it. Not set, and not read, for a browser that sends Global Privacy Control, on another host than the pages, or with `VISITOR_COOKIE=off`.
- Campaign tags: from the page's script as before; for a plain form post, from the address of the page it was sent from, when that page is the site's own.
- At most 64 KB is read, up from 16: a plain form post writes one letter of many scripts as nine bytes.
- The email rule is the store's rule, kept the same by a test.
- The trap field's name and the cookie's name moved to `foundation/forms/names.js`: Cloudflare's runtime refuses a script whose entry file exports a string. `lead-form.js` imports the name from there.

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
