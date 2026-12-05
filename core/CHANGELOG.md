# Changelog of the shared core

Every site records the core version it was built with, in its `build.json` and in each page's `generator` tag. A change here reaches a site at its next build.

How versions move: a patch for a fix that changes no page's meaning; a minor version for something added to every site (a schema type, a head tag, a check); a major version when a site's folder must change to build again.

## 0.8.0

Four lines of work that were built apart, each from 0.5.0, are one core here. While they were apart, three of them numbered their own work: two wrote 0.6.0 and one went on to 0.7.0. No core ever held all of what those numbers named; this is the first that does, and its number is one step above every line's own. Each line's entry stands below as it was written, under a heading that says which number it gave itself. Where an entry says "0.6.0", or "as 0.6.0 did", it means the forms line's own 0.6.0, the second heading below; "this core" under the third heading is the generator line's.

What the join changed, where two lines met:

- A folder to hand over (`handover.js`) leaves out `campaign.js`, as it leaves out the form's script and the consent gate's. One line wrote the folder and another the script, so a handed-over page loaded it.
- The build notes a form whose path on the site is not `/api/lead` (`forms.action`). The check now serves such a form at its own path, and the go-live module, which hands a site's script no plain settings, would not answer it there.
- The check's server hands a site's script each plain setting that a build may write down for it: the form's path, the cookie that recognises a returning visitor, and the reading of campaign tags from a page's address. Where a form is sent to a full address, a row of the check says that what the pages keep and send of campaign tags is not tried in a browser.
- The form function's rule for an email address is the lead store's: letters of any script before the @, and no control character, no unseen mark and nothing else that shows as nothing. The address is read as it was typed, and one with such a mark is refused, never mended, so a spelling that needs a joining mark between two letters, as some Persian and Indic ones do, is refused too. This came with the lead-store line, which wrote no entry here.

A minor version, as each part below is one. No site's folder has to change to build again, bar a site whose content states what its brief marks as unconfirmed, which stops until that is settled (third heading).

### The hand-over keeps to its folder

- A direction's id in the brief must be a plain name: letters, digits, `-` and `_`, starting with a letter or a digit, at most 40 long, and no two alike but for capitals. The id names a folder of the drafts handed over, and one like `../x` wrote files beside the folder asked for. The brief's format is shared with the intake and still takes any text; the generator refuses the rest in plain words, before it writes, for a build and a hand-over alike.
- The hand-over writes its folder new beside the one asked for, and puts it in that one's place only when every file is in it. A run that fails leaves an earlier folder as it was, and leaves nothing beside it.
- A link whose address is not well formed, like one with a lone percent sign, is left as the build left it; the hand-over fell over on it after emptying the folder.

### Campaign tags wait for the visitor's yes (written as 0.7.0, on the forms line)

A site as it comes keeps no campaign tag in a visitor's browser, reads none from it and sends none with a form before the visitor accepts. Before, every site kept the tags in the tab's storage and read the tab's list of addresses and the page that led to a form, and asked nobody. Why: what a site as it comes does with campaign tags should not, of itself, call for a consent banner anywhere, as 0.4.0 decided for the cookie that recognises a returning visitor, and the European regulators' guidance (EDPB Guidelines 2/2023 on Article 5(3) of the ePrivacy Directive, version 2 of 7 October 2024, paragraphs 44 and 49 to 51) reads the rule on what a site keeps in or reads from a browser broadly, links that carry a tag for tracking among them. It does not name campaign tags: that they fall under it is the careful reading that this default takes. Whether a place has such a rule is the site owner's to settle, and none of this is legal advice.

- Campaign tags are a setting of each site. `"serves": { "only_places_without_consent_rule": true }` in `site.json` states that the site serves only places with no consent rule; such a site keeps and sends the tags as 0.6.0 did, with the same two scripts, byte for byte. The build notes what the setting does. A site that says nothing is as it comes.
- A site as it comes, with no consent gate: no page loads `campaign.js`, so a page with no form loads no script again, and the form's script holds no line about campaign tags (1,661 bytes; it was 3,533). A lead carries no campaign tags.
- A site as it comes, with a consent gate: `campaign.js` and the form's script ask the gate before they read anything, each time anew, and do nothing without the visitor's own yes. A tag that loads unasked outside Europe is no yes, nor is a browser's Global Privacy Control signal, nor a gate whose script did not load. At a yes, the page reads its own address; afterwards the form's script looks where 0.6.0 looked. After a no, what was kept is taken away and nothing is read. A page that the Back button brings back as it was goes by the choice as it stands when the form is sent.
- The gate tells the site's other scripts of the visitor's choice (`consentChoice()`, and an event `consent:change` when the visitor clicks, on this page or in another tab of the same browser, and when the Back button brings a page back as it was, so that a page left open or set aside goes by a later choice at once). A choice that a browser could not keep is forgotten when its page is left. On a site where a yes covers campaign tags, both texts of its panel end with a sentence that says so.
- The form function reads campaign tags from the address of the page a form was sent from only with `CAMPAIGN_FROM_ADDRESS=on`. With no setting, an empty one or any other word it leaves that address unread, for a plain post and for the page's script alike. The build writes the setting into the sketch of the deploy settings only for a site that says it serves only places with no consent rule. What the page's own script sends is taken as before.
- A build records the way it took: `campaign_tags` in `build.json` is `none`, `after_yes` or `unasked`.
- The check reads the way from the site's settings, not from the build, and tries it in a watched browser: on a site as it comes, that before a yes nothing is kept, no script reaches for the tab's storage, the browser's lasting storage, the tab's list of addresses or the page that led here, and no tag goes with a form or is read with scripts off; with a gate, that after a yes the tags of the page the visitor landed on arrive, and that after a no they are gone, though the tab's list still names them.
- Not yet: the go-live module sends no plain settings to a site's script, so a published site that keeps tags unasked gets none with scripts off.

A minor version, though a site as it comes now does less: every site's pages and form function behave differently after its next build, and no site's folder has to change to build again. A site whose owner states that it serves only places with no consent rule says so with the one line, and then keeps the tags as before, bar the reading with scripts off on a published site, named above.

### Campaign tags from a page with no form (written as 0.6.0, on the forms line)

A lead keeps its campaign tags when the visitor landed on a page with no form. Before, the tags were read only by the form's script, so a visitor who came from a campaign to a case study, the about page or any other page with no form, and wrote later from the contact page, reached the lead store with none.

- Every page with no form loads `campaign.js`, deferred: a few lines, under 600 bytes, one more request, for a file that a browser may keep for a year. Where the address carries campaign tags and none are kept yet, it keeps them in the tab's own storage (`sessionStorage`, key `lead-campaign`), where the form's script has always kept them. It sets no cookie, keeps nothing in any place that outlasts the tab, and sends nothing.
- The form's script, where nothing was kept, also looks in the tab's list of this site's addresses, oldest first, where the browser gives one, and in the address of the page that led to the form. So the tags arrive in a browser that refuses storage too, if it gives that list; one with neither carries them a single step, from the page it landed on to a form on the next.
- The tags are those of the first address of the visit that had any. Before, a first page with a form and no tags fixed "none" for the whole visit, and an empty entry was kept; now nothing is kept for a visit with no tags.
- The check sends a form after landing on a page with no form, as a browser with no such list would, and names a site where the tags are lost.

### Unconfirmed facts, small gaps and the design range (written as 0.6.0, on the generator line)

A fact that nobody has confirmed is in no build to publish, wherever it stands. Before, only a figure or a page that named its line of the brief's proof was left out; the same fact typed into a page, an offer's line or the company's own line went through. A site whose content states what its brief marks as unconfirmed built with 0.5.0 and stops with this core, each time with the file, the place and the line. A minor version, like 0.5.0: a site's folder needs no change of form, only of what it says.

- The gate (`foundation/unconfirmed.js`): after every page and file is made and before anything else is checked, all of it is read for each fact that waits: text, the words in attributes, schema data and data for scripts, comments, both feeds, `llms.txt`, any other file of words, the site's own SVG pictures and its own files of plain text. A build to publish stops on a find. A draft marks it where it stands. `may_show: no` stops a draft too. No block, field or file is registered for this: what the build writes is read.
- What waits: a line of the brief's proof that is not `yes` (its words, its figures, the names and quoted words in it), a person marked `to_confirm`, an entry of `unconfirmed` in `site.json`. `unconfirmed` adds words to a line, replaces what the build looks for (`instead`), or names a fact of its own.
- `site.json`: `unconfirmed`, `people[].to_confirm`, `legal.to_confirm`, `organization.one_liner`, `organization.description`, `organization.contact_type`, `offers.<id>.one_liner`. The brief's format is unchanged.
- Company: a plain year in the brief's `since` is no founding date in the schema data while a waiting line of the proof holds that year. A person marked `to_confirm` is left out of a build to publish. With `legal.to_confirm` a build to publish stops, and a draft marks the lines under an article, in the feed and in `llms.txt` that name the licence and the standards, and leaves `license` out of the schema data.
- Schema data: the contact point names a `contactType` only when `site.json` gives one (before: always "sales"). A case study's rows are no longer its `about`.
- Draft: every page's title, `og:title` and `twitter:title` open with "Draft · ". The mark "to confirm" stays on one line.
- Figures: a service page, the company's page, a landing page and a plain page take `figures:` and `figures_heading:`. A case study's page-level `source:` is read (before, the loader overwrote it with the file's name, and the line did nothing). On the list of case studies and in the home section, a card's figure is marked by the result's own line of the proof and links to the figure's own source; a quotation links to its source where the brief gives one.
- Links: a build to publish stops when a page, the menu or the footer links to a case study that this build leaves out. Before, it noted the page and built the link.
- `llms.txt`: a key message is left out of a build to publish when it states what waits, by name or wording as well as by figure; one that states what may not be shown is left out of a draft too.
- Said at build time: a description shorter than 50 or longer than 170 characters, which the check refuses. The check measures a description, and the schema check a headline, without a draft's mark.
- The check: one more row reads the served pages, feeds and `llms.txt` for unconfirmed facts again. `bin/read-again.js` reads a finished folder by the same rule, for one that was changed by hand after its build. The build's record lists what was looked for (`unconfirmed.watched`) and, in a draft, where a mark stands.
- Four small gaps in what a site's settings and brief may hold, none of which put markup on a page. `llms.txt`: the site's name is folded to one line, and a square bracket or a backslash in the name or in a page's title is written with a backslash before it, so that neither can start a heading or a link of its own. A colour in a direction's palette or among the brand colours must have six digits, as the brief's format already asks of the brief's own palette; a three-digit colour passed and was then measured for contrast as another colour. A look setting whose value is the name of a built-in of the language (`constructor`) is an unknown value like any other. A redirect's `to` that starts with two slashes, which a browser reads as another host, is refused; another host written in full with `https://` stays allowed.
- Small gaps from a review of lead capture. A full form address (`forms.action`) with a port above 65535 is refused in plain words (before: a raw error with a stack trace), and so is the site's own address with no path after it (before: deploy settings with the cookie on and no path for the form). `llms.txt`: a square bracket or a backslash in a page's description is written with a backslash before it, as in a name or a title, so a link typed into a description is no link in that entry. The check sends no test form to a full form address: on the site's own host only the plain posts are tried, at the address's path on its own server, and on another host nothing of the form is tried; a row says so. The check's own server takes the form at the path the site names (before: only at `/api/lead`, so a site with another path failed the check). The root asks for Node 22.13, which its tests already needed.

Also in this version, the design range: one direction now differs from another in structure on every page, not on the first screen alone. Nothing is asked of a brief. The structure is read from the settings a direction already has (`theme/structure.js`), and every arrangement is drawn by the one shared block of its kind. A site built before keeps its words and its addresses; its pages are arranged anew, so look at each direction again.

- First screens: eleven, from five. A statement takes a drawing beside the sentence; the picture of `split_media` stands beside the words or, where the brief centres its text, under them; `data_led` shows its figures in a panel or in a band; `editorial_lead` is a front page (the newest article large, three more listed) or the lead article in a panel; `proof_led` is one case's figures, else a customer's words, else names. One the content cannot fill gives way to the next. `hero.case` names the case a proof-led first screen opens with. An article the first screen opens with is not shown again in the articles section.
- Header: a journal carries a masthead (the name, the company's line, the place) above the menu. A menu entry that says the main button's words is left out.
- Lists: offers as cards, numbered ruled columns or numbered rows, in an order and with words of their own (`offers.items`); case studies with the figure first, the first one large with its figures, or as a table, in the order their pages give (`order`); the method as steps, a timeline or beside its heading, with a picture (`method.image`); articles as cards, ruled entries or a list.
- Inside pages: one function arranges every kind of page by the direction's family. Centred; split, with the form or the page's call beside the words and the page's picture beside the opening; figures, with the questions beside the words; journal, with a date line, a list of the page's parts and more reading; evidence, with a customer's words under the opening and more case studies. A page takes `image`, `proof_bar` and `directions` (an eyebrow, a headline or a lead for one direction). Title, description, body, questions and schema data are the same in every direction. A single article keeps one reading layout.
- Proof bar: a line of the proof that opens with its number is a numeral with a label; `stats` adds figures, each with a note and a source of its own; the bar stands on inside pages too, where it also lists press lines, partners and clients.
- Numbers in sentences: a number that a shown, confirmed line of the brief's proof holds, and that has a source, is a figure with that source where it stands in a headline, a lead or a closing line (`data-stat`, `data-source`). Once for a line of the proof in one text, and never on the page that is itself the source.
- Draft: one line at the window's lower edge says which direction a page is ("Draft · Direction 2 of 3: On site"); it never wraps, and on a phone the strip above is set smaller. A draft's mark stands on words a reader sees: where a figure and its source link's name for screen readers hold the same find, the figure takes it.
- `bin/handover.js` (`handover.js`): every direction as a draft in one folder that opens from a disk, with a cover page. Addresses lead from file to file, forms are switched off and no visit is counted. The cover is read by the rule on unconfirmed facts.
- Smaller: the closing band never repeats the button's words as its heading; the problem section may be a statement (`text`, no items); a home section takes a picture (`image`), and a page shows no more pictures than the imagery setting allows, the build saying which it left out; with no colours given, the main colour follows the brief's warmth and always reads on its background; small labels are in capitals only where the brief sets its headings in capitals; figures stand in even rows and read from the top; a switched-off button looks it; a statement site sets a heading's stressed words upright in the main colour, and in italics on a band, where that colour may be the text's own.
- Pages are larger: the styles in each page grew from 18 KB to 28 KB, and a page's compressed size from about 10 KB to about 12 KB, against a target of 25 KB.

Not caught, by its nature: a fact in other words that hold no figure, name or listed word; a fact that neither the brief nor the settings mark; words in a photograph or a file to download. The readme lists these.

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
