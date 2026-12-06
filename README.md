# ai-website-missions

A brief goes in, a complete static website comes out, and one command scores it.

This is the first working slice: a generator, the shared core that every site is built from, a sample site made from a fictional brief, a check that scores a built site in a real browser, and tests. Nothing here is deployed anywhere.

## Run it

Needs Node 22.13 or newer. The check, the image script and the tests of the check also need Playwright (1.50 or newer) with its Chromium on the machine; they install no browser. `package.json` declares it as an optional peer, so `npm install` does not fetch a second copy.

```
npm install          # four small libraries, see "Dependencies"
npm run build        # sites/sample  ->  dist/sample
npm run serve        # http://127.0.0.1:8080, with the lead form working against a store kept in memory
npm run check        # build, serve, score in Chromium, print tables, exit 1 on any miss. Asks no host but this machine
npm test             # 292 tests: the core, the lead form's function, the lead store, a published site's form, and the check itself.
                     # The end-to-end ones need Cloudflare's local runtime first: see "The lead form"
```

The go-live module, which puts a built site on Cloudflare and takes it back, is in `publisher/`, with [a read-me](publisher/README.md) and tests of its own. One command runs every part's tests in turn, and stops at the first part that fails: this folder's, which bring the lead store's with them, then the publisher's. Each test runs once: this folder's run brings in every test file of the lead store, the same files that the lead store's own `npm test` runs, so the command leaves that one out, and a test holds it to that. (Here they run together in one process, there each file in its own.)

```
npm run test:all
```

Any site folder works in place of the sample:

```
node bin/build.js <site folder> [--out <folder>] [--direction <id>] [--draft]
node bin/check.js <site folder> [--out <folder>] [--direction <id>] [--draft] [--reference <url>] [--lighthouse]
node bin/format-lock.js [--write | --compare <folder>]
```

- `--direction` builds one of the brief's design directions. Without it the build takes the one the brief's approval names.
- `--draft` (or `"draft": true` in `site.json`) builds a draft: see "A draft build".
- `--reference` is the one option that reaches outside this machine. It loads one live page, once, scores it with the same scorer and prints it beside the built site: `node bin/check.js sites/sample --reference https://<a live site>/`. It is off unless you type it; no script in `package.json` passes it, and a test keeps it so. If the network refuses the page, the check says so and goes on.
- `--lighthouse` adds a Lighthouse run of the home page. Lighthouse is not a dependency: install it for one run with `npm install --no-save lighthouse`. It does run with the Chromium that Playwright installs (tried with Lighthouse 13.7.0).

The check's report is also saved as `dist/<site>/check-report.md`.

A build empties its output folder first. It does so only in a folder a build made (it leaves a marker file, `.ai-website-build`) or an empty one, and never in a folder that is or holds the site, this repository, the working folder or your home folder.

The tests that open a browser fail where Playwright is missing, so a run cannot call the check tested when it was not. To leave them out on purpose: `SKIP_BROWSER_TESTS=1 npm test`; the run then lists each as skipped.

## What a site is

One folder for each site. The sample is `sites/sample`; a second, smaller one is `test/fixtures/minimal-site`.

| File | What it holds |
|---|---|
| `brief.json` | The merged brief, exactly as the intake's interview writes it (`core/schema/brief.schema.json`; see "One format, in one place"). Company, offers, proof, taste settings, must-haves and must-nots, home sections, design directions. It holds only what the client's people say. |
| `site.json` | What a build needs and the intake brief has no place for: the site's address, navigation, people, the form's address, topics, lead offers, tracking tags, legal pages, icons, redirects (`core/schema/site.schema.json`). |
| `content/home.md` | The home page's words, one block for each home section, and under `directions` the words that differ in one design direction. |
| `content/pages/**/*.md` | Service, about, contact, landing, legal and thank-you pages, a plain page (`page`), a case study (`case_study`) and the page that lists them (`case_studies`). Front matter names the template and the address. |
| `content/articles/*.md` | Articles. Front matter: title, description, date, updated, topics, author. The type of every field a template reads is in `core/schema/content.schema.json`. |
| `assets/` | Logo, icons, social images, pictures. `npm run assets` draws the icons and social images. |

The generator refuses to build from one person's brief, from a brief with an open conflict, or from one that is not ready (unless `--draft`). It stops, with the file and the reason, on a missing description, an unknown topic, a missing or outside-hosted image, two pages at one address, text too faint to read, a colour or weight that is not one, a link that is a script, or a page that breaks one of the brief's own rules.

It also stops on a field that should be text and is not. YAML reads `- Controls first: they cost least` as a name with a value, not as a sentence; printed, that is "[object Object]". The build names the file and the field and says to put the line in quotes. As a second net, every finished page, both feeds, the sitemap and `llms.txt` are searched for words only a program writes ("[object Object]", "undefined", "null", "NaN", "Invalid Date", "${"); one that no text of the site itself holds stops the build.

A site is built only from plain files in its own folder. A shortcut (symbolic link) anywhere under it stops the build, wherever it points, and so does a pipe, a device or a file with a second name somewhere else on the machine (a hard link). The image script reads and writes by the same rule.

Content, the brief and the site settings are treated as untrusted: Markdown's raw HTML is escaped, every value in a template is escaped, design tokens are checked before they reach the stylesheet, and every finished page is scanned for addresses, scripts and elements that a page built here never holds.

## What a brief's lines do on a page

**One format, in one place.** Three files state the format: `core/schema/brief.schema.json` (what a brief may hold), `taste-tokens.json` (what each look setting means) and `marks.json` (the marks a rule's test may look for). The intake keeps the same three files beside its receiving check. `core/schema/format.lock.json` holds the digest of each. A test here fails when a file no longer matches the lock, and the intake's receiving check fails by name when its copy does not. After a change made on purpose: `node bin/format-lock.js --write`, then copy the three files and the lock to the intake's folder (`--compare <folder>` says whether they agree). One test compares the two copies byte for byte; it runs when `INTAKE_FORMAT_DIR` names the intake's folder, and is listed as skipped otherwise.

**Proof and figures.** Every number a page shows is a figure (`data-stat`) and names where it comes from (`data-source`): a link, or plain words when there is no public page. A figure of the copy either names a line of the brief's proof (`proof: p3`; the brief then decides whether it may be shown, and gives the source) or carries its own `source` (`label`, and `href` when there is a page). A figure with neither is built and named in a note. Proof marked `confirm_first` is left out of a build to publish and shown marked "to confirm" in a draft; proof marked `no` is never shown. A proof line's `note` is the interviewer's remark to the team and is never printed. A quotation is written as the intake writes it, the words in quotation marks and then who said them; `quote: p4` under any home section places it there.

**Company facts.** The brief's `legal_name` and `since` are what the client's people said, remarks included ("to be confirmed with the accountant"). A remark is never printed. The confirmed values go in `site.json` (`organization.legal_name`, `organization.founding_date`), beside the site's address, navigation, people and form address.

**Rules.** A must-have or must-not carries a test. Where it must hold is read from the optional line `scope` first (`every_page`, `home_page`, `any_page`), and from the rule's own words when the line is absent. "On every page", "on all our pages", "everywhere" and "site-wide" mean every page, also after a "no" or "not" that belongs to the thing and not to the place ("say that we sell no equipment on every page"). Words that name some pages only are never passed on a guess: such a rule fails when the thing is nowhere, passes when it is on every page, and otherwise goes to a person. A test that looks for a `data-` mark must name one from `marks.json`: `data-section`, `data-part`, `data-action` (primary, secondary), `data-link` (home, about, contact, articles, or the name a content file gives itself with `mark: method`), `data-form` (contact, newsletter, download), `data-stat`, `data-source`, `data-draft`. A test that names any other mark would test nothing, so the rule goes to a person and the build says why.

**A draft build.** `--draft`, or `"draft": true` in `site.json`, marks the whole build: every page opens with a visible strip (`data-draft`; its words are `draft_notice` in `site.json`, or the core's own), every page carries `noindex`, `robots.txt` shuts every crawler out, and `llms.txt` opens by saying it is a draft and marks a key message that holds an unconfirmed number "(to confirm)". In a build to publish such a key message is left out of `llms.txt`, with a note. `node bin/check.js <site> --draft` checks all of this, and a check without `--draft` fails if any page shows the strip.

**Case studies.** A content file with `template: case_study` is a page for one case: `proof: p8` ties it to the brief's proof line (so an unconfirmed case is built only in a draft), `facts` and `results` are its figures, `source` names where they come from. `template: case_studies` lists them. The home section `case_studies` shows the copy's own items, else the case study pages, else the brief's case-study proof lines.

**Words for one direction.** Three directions are one site's content, not three sites. `content/home.md` holds the words once; under `directions: { d2: { sections: { hero: { heading: ... } } } }` it holds what differs in one direction, field by field. A direction the brief does not have is refused by name.

## How the core is laid out

Everything shared is in `core/`, a package of its own (`@ai-website/core`, version in `core/package.json`, history in `core/CHANGELOG.md`). No file in it names a site, and a test keeps it so. It has three parts, and the split is the point:

```
core/
  foundation/   what a visitor does not choose and a client does not style. Updates on its own.
    head.js, shell.js         title, description, canonical, icons, Open Graph, Twitter card, feed and licence links, skip link, main landmark
    head-rules.js, leaks.js   what every head must carry; words only a program writes. Read by the build and by the check
    files.js                  reading and writing inside one site's folder, never through a link
    jsonld/                   one schema graph a page, from one typed builder for each node
    outputs/                  RSS, JSON feed, sitemap, robots, llms.txt, security headers, redirects
    forms/                    the form, its small script, the lines for campaign tags that a site ships only as its settings say, the lead handler and its Worker wrapper
    consent/                  the gate that holds every tracking tag back
    image.js, markdown.js     sized, lazy images; Markdown with no raw HTML
    invariants.js, rules.js   what every page must hold; the brief's own must-haves and must-nots
  blocks/       the visible building blocks: five first screens, four grids, two headers,
                sixteen home sections, the page templates
  theme/        a brief's taste turned into design tokens and template choices
  schema/       the brief format, the site settings format, the table from taste to tokens
  build.js      puts them together
```

- **Foundation** decides nothing about how a site looks, but it is not blind to the theme: its rules file reads the theme's settings to test the brief's must-haves, and the base stylesheet uses the theme's values. So an update to it is meant to leave a client's design alone, and the check on each design direction is what shows that it did. Nothing enforces it beyond that.
- **Theme** belongs to the client's site. It is computed from the brief's taste settings and the chosen direction, through the intake's own table (`core/schema/taste-tokens.json`): colours, type scale, spacing, density, radius, motion, and which first screen, grid and header to use.
- **Blocks** are the fixed set that every design is put together from, so a core update reaches every site.

Each build records the core's version: in `build.json` beside the pages, and in each page's `generator` tag. The version is typed by hand in `core/package.json`, so `build.json` also holds a digest of the core's own files: two cores that differ have different digests even if nobody changed the number. A test fails if the changelog's newest entry, the lock file and the package file disagree.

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
  build.json         core version and digest, brief, theme, pages, the brief's rules and their results
```

The same input builds the same bytes: no clock, no random value.

## The lead form

A form posts to the address in `site.json` (`forms.action`). With scripts on, the page sends it in the background and shows the result in place; with scripts off, the browser posts it and lands on the thank-you page.

**Campaign tags.** What a site does with the campaign tags (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`) of the link that brought a visitor is a setting of the site. The build takes one of three ways and records which (`campaign_tags` in `build.json`):

| The site | What it does | `campaign_tags` |
|---|---|---|
| As it comes, with no consent gate (it sets no tracking tag) | Keeps no campaign tag in the browser, reads none from it and sends none with a form. A lead carries none. | `none` |
| As it comes, with a consent gate (it sets a tracking tag) | The same, until the visitor accepts in the gate. After a yes the tags are kept and go with a form. After a no, what was kept is taken away. | `after_yes` |
| Its settings say that it serves only places with no consent rule | Keeps the tags and sends them with a form without asking anyone. A visitor's no still holds: after a decline in the gate, or with Global Privacy Control, none is kept or sent. | `unasked` |

The setting is one line in `site.json`, and states a fact about the site as its owner gives it: `"serves": { "only_places_without_consent_rule": true }`. Left out or `false`, the site is as it comes. The build does not check the statement. It notes what the setting does each time such a site is built.

Why a site as it comes waits: what it does with campaign tags should not, of itself, call for a consent banner anywhere, as with the cookie that recognises a returning visitor. The European regulators' guidance on what a site keeps in or reads from a browser (EDPB Guidelines 2/2023 on Article 5(3) of the ePrivacy Directive, version 2 of 7 October 2024, paragraphs 44 and 49 to 51) reads that rule broadly: any information, any kind of storage, and links that carry a tag for tracking among them. It does not name campaign tags: that they fall under it is the careful reading that this default takes. Whether a place has such a rule, and what it asks of a site, is not judged here. It is the site owner's to settle, and none of this is legal advice.

*A site as it comes, with no consent gate.* No page loads a script for campaign tags: a page with no form loads no script at all, and the form's script holds no line about them. The form function leaves the address of the page a form was sent from unread.

*A site as it comes, with a consent gate.* Every page loads the gate first, then one script that asks it: `campaign.js` on a page with no form (deferred, about 1,380 bytes), the form's script on a page with one. Neither reads the tab's storage, the tab's list of addresses, the page that led here or the page's own address until the gate answers yes, and each asks the gate anew every time it would read.

- A yes is the visitor's own click on "Accept", on this visit or an earlier one in the same browser (the gate keeps the choice under `consent`). A tracking tag that loads unasked outside Europe is no yes. So with `analytics.consent` left at `ask_in_europe`, a visitor outside Europe is not asked, and their lead carries no campaign tags unless they open "Privacy choices" and accept; `ask_everyone` asks everyone. A browser that sends Global Privacy Control is not asked either, and for campaign tags its signal is a no also where the visitor accepted in the gate. Where the gate's script does not load, there is no yes. The yes is kept in the browser until the visitor changes it, so it also holds for other tabs and for later visits, by whatever link. A browser that refuses to keep it holds it for the page it was given on, and forgets it when that page is left, also when the Back button brings the page back.
- The panel says what a yes covers: both of its texts end with a sentence on the campaign tags.
- The tags of the page a visitor landed on, when they accept later in the visit: nothing was kept before the yes. At the yes, a page reads its own address. From then on the form's script also looks in the tab's list of this site's addresses (the Navigation API: in the current version of every main browser since January 2026, and in no older Safari or Firefox) and in the page that led to the form. So in a current browser the landing page's tags still arrive. In a browser with no such list they arrive only if the visitor accepted on the landing page itself, went from it straight to the form and accepted there, or came back to it with the Back button after the yes.
- After a no, also one that follows a yes, the only thing either script does is take away what was kept. A form page that was open while the yes stood, or that the Back button brings back as it was, sends none: it asks the gate when the form is sent. A page that stands open in another tab, or that the Back button brings back, is told of the choice, and takes away what that tab kept then.
- With scripts off no tag arrives: the gate cannot answer, and the form function cannot know of a yes.

*A site that says it serves only places with no consent rule.* A page with a form reads the tags in the form's own script. A page with no form (a case study, the about page, a legal page, the not-found page) loads `campaign.js`: one deferred file of about 1,400 bytes, which a browser may keep for a year like every file under `/assets/`, and asks for again only when a new core changes it. It keeps nothing unless the address carries a tag. The tags are those of the first address of the visit that had any. Nobody is asked, and a visitor's no still holds: for one who declined in the site's consent gate, whose browser sends Global Privacy Control, or whose gate did not load, both scripts keep none, take away what was kept (at the click, for a decline) and send none with a form, though the tab's list of addresses still names the tags. A visitor who has made no choice has them kept and sent. A site of this kind with no gate has nobody to decline to: there only the browser's signal is a no. The build's note says so.

What is kept, in the two ways that keep anything: the five tags, cut at 100 letters each, in the tab's own storage (`sessionStorage`, key `lead-campaign`), which a browser keeps for as long as the tab lives; one that reopens a closed tab may bring it back with the tab. No cookie is set, nothing is kept for a visit with no tags, and neither script sends anything until the visitor sends a form. Where nothing was kept, because the browser refuses storage or the small script did not run, the form's script looks for the tags in the tab's list of this site's addresses, then in the address of the page that led to the form, then in the form page's own. A browser with neither storage nor that list carries the tags one step only, from the page it landed on to a form on the next. On a site that waits for a yes, a browser that refuses storage keeps no yes either: every page asks again, and the form's script looks only once the visitor has accepted on the form page itself. The same holds for a form opened in a new tab: the tab starts with empty storage and a list of its own, so the tags arrive only if the page that opened it still carried them in its address.

With scripts off, on a site that says it serves only places with no consent rule, the form function reads the tags from the address of the page the form was sent from (`CAMPAIGN_FROM_ADDRESS=on`, which the build writes into the sketch of the deploy settings for such a site alone). There they survive only if that page still carries them, and only where the function runs on the site's own host, since a browser names to another host the site and not the page's address. The function reads none for a browser that sends Global Privacy Control, which says so in a header (`Sec-GPC`); of a decline in the gate it cannot know with scripts off. And it reads that address only where the post says nothing of campaign tags at all, so a form whose page sent an empty list, after a no or after "Not you?", gets none from the address either. `npm run serve` and `npm run check` give the function that setting as the build wrote it. A site published with the go-live module does not get it yet, whatever its settings say: that module sends no plain settings to a site's script.

The form's function is `core/foundation/forms/lead-handler.js`: one file with no imports, which is also the whole of a site's Worker script in the **Cloudflare Workers with static assets** layout (not the Pages functions layout). It takes the form's address and hands every other request back to the static files, so an address that matches no file still gets the site's own not-found page. `worker.js` beside it only re-exports it.

For a form it checks that the post comes from the site itself, stops reading at 64 KB, validates each field and strips control characters, has a trap field that bots fill and people never see, refuses a form filled faster than a person can type, and passes the lead on, with the page it came from and the campaign tags, to the **lead store**. It sets no cookie, unless the site's settings ask for the one that recognises a returning visitor (`forms.visitor_cookie`); that one is set after a form was handed in and kept, and never before, and it goes by the visitor's choice. Every form of such a site tells the function of the choice in a hidden field, `consent`: `yes` or `no` once the visitor has chosen in the consent gate, and otherwise the word that the form came with, which is `unasked` on a site that does not wait for a yes (one whose settings say that it serves only places with no consent rule, and one with no gate) and empty on a site that does (one as it comes, with a gate). The function sets the cookie only for `yes` or `unasked`. After a no, by that field or by a browser's Global Privacy Control header, it sets none, takes away one that the browser still holds, and takes no campaign tag. The page does not wait for a form to tell of a no: at a click on Decline, and on the next page with a form after Global Privacy Control was turned on, it asks the function to forget the browser, so the cookie goes at once. A site built to keep no campaign tags (`CAMPAIGN_TAGS=none` in the sketch of the deploy settings, which the build always writes) has its function drop any tag that a post carries, whoever sent it; a site published with the go-live module does not get that setting yet either. Whether a place wants a visitor's yes for such a cookie is the site owner's to settle. `npm run serve` and `npm run check` give the function that setting as the build wrote it. A site published with the go-live module does not get the cookie yet, whatever its settings say: that module sends no plain settings to a site's script. It never drops a lead quietly. The page holds no key: the store and the site's token come from the host's own secret store at run time.

On a site that asks for that cookie, the page shows it (`core/foundation/forms/returning.js`; a site as it comes gets no line of this). Every form ends with a line that stays hidden until the function says that a form was sent from this browser before: "Welcome back. A form was sent from this browser before. Not you?" The function knows a browser and not a person, so nobody is named and no field is filled in. "Not you?" asks the function to forget the browser, and once it has, nothing that a page of the site holds of the earlier visitor shows again on that computer: every form of the page is set back to how it came, a page of the site open in another tab does the same at once, and so does a page that the Back button brings back; until the page's script has looked, the words in a form's fields stay unseen, so a page drawn early shows none of them (tried in Chromium only). For that the page leaves a mark at each press in the browser's lasting storage (`localStorage`, key `lead-forgotten`: a random number, nothing of the person) and notes in the tab's history which mark a page last went by; every page with a form reads the mark, and in a browser where nobody pressed, neither is written. A browser that refuses its lasting storage gets less: there a page that Back brings back comes back empty in any case, and a page left open learns of a press only when it is looked at again. What the browser itself offers to fill in is not the page's to forget. A browser that sends Global Privacy Control, a visitor who declined in the consent gate, and one whose gate did not load are not greeted, and the function is not asked whether it knows them. A cookie that such a browser still holds goes at once: at the click on Decline, on a page with a form or without, the page asks the function to forget the browser, quietly, with no form emptied; and a browser that turns Global Privacy Control on later is forgotten on the next page with a form, by a note in its lasting storage that the function knew it (key `lead-known`, the word `1`, nothing of the person), which goes again with the cookie. On a site as it comes, with a gate, a visitor who has made no choice is not greeted either and gets no cookie: such a site waits for the yes, which outside Europe means that the visitor opened "Privacy choices" and accepted. A site whose settings say that it serves only places with no consent rule, and a site with no gate, greet every visitor who did not say no. With scripts off nobody is greeted, and the form carries a plain "Forget this browser" button instead. "Not you?" also cuts every open tab of the site off from the campaign tags it gathered before the press, on a site that keeps any: what a tab kept is taken away, and a note in the tab's storage (key `lead-campaign-cut`) says where it was cut, so that the site's scripts read and keep only what the tab went to afterwards. The next person's form carries nothing of the link that brought the earlier visitor, from the tab it was pressed in, a tab on any page of the site, with a form or without, or a tab that was elsewhere and comes Back; and a campaign link that the next person opens afterwards counts again, also in that tab (on a site that waits for a yes, where they accept on the page that link opened). The page that led to a form is read only in a browser where nobody ever pressed "Not you?", so a tab opened from the earlier visitor's page carries nothing of theirs. What a tab keeps carries the mark of the last press it went by, so a tab that kept tags before a press it never heard of is cut on its next page of the site. Not reached: a tab that was on another site at the press and had kept no tags. A browser with no list of the tab's addresses (an older Safari or Firefox) counts only the page's own address after a cut, where a link or a typed address opened it. "Not you?" does not change the choice in the consent gate or a lead already in the store. On a site published with the go-live module, which does not get the cookie yet, the forms ask and are always told no.

The lead store is a service of its own for all sites, in `lead-store/`: it keeps each lead under its site, so that one site can never read another's, has export and delete for the client, lets old leads expire, limits how often one sender can send, and sends a notice to the client's address through one small mail interface. [Its read-me](lead-store/README.md) says what is kept and for how long, what a privacy page could state, and what only a real trial on Cloudflare settles.

**None of it has run on Cloudflare.** The tests run it on this machine: in Node, and end to end in Cloudflare's own local runtime with a built sample site, a second site, the store and a local database (`test/lead-capture.test.js`). A site that went up through the go-live module's own upload path is tried the same way, against that module's stand-in for Cloudflare and then in the local runtime from what was uploaded (`test/published-lead.test.js`). The runtime is not a dependency. Install it for a run, or the end-to-end tests fail by name (`SKIP_RUNTIME_TESTS=1` leaves them out on purpose):

```
npm install --no-save miniflare@4     # tried with 4.20260730.0
npm test
```

`npm run serve` and `npm run check` still use a store kept in memory. What is still missing:

- an email provider behind the mail interface: none is chosen, and until one is, each notice waits in the store;
- a CRM adapter: there is the interface, and no CRM;
- a challenge such as Turnstile for when the trap and the limits are not enough;
- offers that change for a returning visitor: a page of a site that asks for the cookie greets a browser it knows and carries "Not you?", and shows it nothing else;
- a record of a visitor's consent to marketing: nothing keeps one, and whether a client needs one is theirs to settle;
- a deploy: both `wrangler.example.jsonc` files are sketches and not tried. The go-live module now names the store in each version it uploads and has Cloudflare carry the site's token from one version to the next; the token itself is set at Cloudflare after a site's first publish, by a person or a later step, never by the go-live module ([its read-me](publisher/README.md#the-lead-store) says how, and `test/published-lead.test.js` tries it on this machine).

## The check

`npm run check` builds the sample, serves it on this machine through the built Worker file, opens every page in headless Chromium and fails on any miss:

- for each page: compressed HTML under 25 KB, at most 7 first-party requests, no render-blocking or inline script, largest paint within a second and never a lazy image, no layout shift, one valid schema graph, one h1, a main landmark, a skip link, canonical, description, sized images with alt text, both feed links, no console error, no outside request before consent, no sideways scroll at 390 pixels;
- for each page, the whole head, by one list the build uses too (`core/foundation/head-rules.js`): character set, viewport, four icons that are the site's own files, title, description, canonical, both feed links, the licence link, Open Graph with site name and image size, the Twitter card, article dates. A missing, doubled, empty or wrong tag is named, on every page;
- for each page, what a visitor would see as broken: a word only a program writes, in the text, an attribute, the title or the schema; Markdown shown as typed; an empty heading, link, button, paragraph or list item; one id on two elements;
- for the site: sitemap and RSS parsed by the browser, the JSON feed, robots, llms.txt listing every page, every sitemap address answering, no broken internal link or anchor, the security header with each rule once, social images, each article's own social image, feeds that list every article and hold no program's word, full addresses in the JSON feed;
- that at least one page carries the lead form, then the form from a real page to the store, the campaign tags as the site's settings have them (on a site as it comes: none kept in the browser, read from it or sent before a visitor accepts, then the tags of the page they landed on after a yes in the consent gate, and none again after a no; on a site that keeps them unasked: the tags of a page with no form in a form sent later from another page, and none after a decline in its gate; on every site that keeps any: none for a browser that sends Global Privacy Control), with scripts off, with the trap filled, from another site, with a bad address, and a search of every served file for a key;
- the consent gate as a visitor in Europe, one outside it (who is told that counting is on when the panel is reopened), and one who sends Global Privacy Control;
- the brief's own must-haves and must-nots, each where it must hold (the rule's `scope` line, else its words; see "Rules" above). A rule that only a person can check, or whose test names a mark no page carries, is listed as such with the reason and is never counted as passed;
- in a draft, the draft strip, `noindex` and the closed `robots.txt` on every page; in a build to publish, that no page shows the strip;
- the count of pages that have a social image of their own, from the build's record.

Two of its answers come from the check's own stand-in server and say nothing about a real host: the redirect to a trailing slash, and the 404 for an unknown address. The report marks them.

The targets come from the reference site as the project's notes recorded them. The numbers are a floor, not a public score: the pages are served over a loopback connection.

## Dependencies

Four, all without native code, all used only at build time:

| Library | Why |
|---|---|
| `marked` | Markdown. No dependencies of its own, and its renderer can be replaced, which is how raw HTML is escaped and images go through the image helper. |
| `yaml` | Front matter. Hand-parsing YAML is where content bugs come from. |
| `ajv` | Validates the brief against the intake's JSON Schema (draft 2020-12), so the generator and the intake cannot drift apart unseen. |
| `image-size` | Reads width and height from an image file's header, so every image states its size. |

No client-side framework, no bundler, no template engine: pages are built with a small tagged template that escapes every value. Tests use Node's own runner. Playwright is expected on the machine and declared as an optional peer; nothing here installs it or a browser.

## Design directions: what there is, and what the full set needs

The intake design decided that directions differ in structure, not one layout in three colours. Today the generator has:

- five first screens (statement, words beside a picture, data-led, latest article, a customer's result), four grids (single column, cards, ruled columns, asymmetric) and two headers, chosen by the names in the taste table; a test checks that every name the table can produce exists;
- the order of home sections taken from the direction;
- a building block for each of the sixteen home section types the brief format names;
- the brief's rule that two directions must differ on enough main settings, checked at build;
- the sample's three directions, which build to three different first screens, each with a headline of its own, and all pass the check.

What the full template set would still take:

1. **Recipes.** The table's five starting recipes are not read. The generator builds whatever settings a direction holds; it does not start a direction from a recipe or check a recipe's `needs` (for example three recent articles for the journal).
2. **Inside pages.** Service, article, about and contact pages have one arrangement each. A direction changes their tokens, grid and header, not their structure.
3. **Fidelity to the mockups.** The first screens were built from the table's names, not from the intake's three mockups. The journal's masthead and its "more reading" list, and the drawn board of the second mockup, are not here.
4. **Pictures.** The "kind of picture" setting picks no picture: the first screen shows the image the content names, or none.
5. **The sample round.** The interview's twelve small first screens need a way to build one first screen alone from a table of settings. `buildSite` builds whole sites only.

## Assumptions

Where the project's notes on the reference sites were silent, or showed a fault not to copy, this is what was chosen:

- **Addresses** always end in a slash and are files named `index.html`. The reference mixes both forms.
- **Hosting files.** `_headers`, `_redirects` and the Worker config follow Cloudflare's conventions as I know them; none was tried against Cloudflare. Strict transport security covers the site's own host only; `security.hsts_include_subdomains` in `site.json` extends it to a client's other subdomains, for a year.
- **Consent** asks visitors in Europe and loads tags elsewhere unless Global Privacy Control is on, as the reference does. The footer's privacy-choices control is on every page of a site that sets a tracking tag, and on none of a site that sets none: there is then nothing to choose. Europe is guessed from the browser's time zone; a zone that names no place is asked too. `site.json` can ask everyone instead. A choice made on the site outranks the browser's signal. Declining after accepting stops tags from the next page on, not ones already running. On a site as it comes, a yes in the gate is also the yes for a visitor's campaign tags, and the panel says so (see "Campaign tags" above). A tag that reports to a host other than its own is blocked by the security header until that host is added by hand. This is not legal advice.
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

No deploy, no CI workflow, no CMS or editor, no site search, no multi-language sites, no image pipeline, no email provider behind the lead store's mail interface, no CRM adapter, and no way to take articles from another system: they are Markdown files in the site's folder. Social images are not made at build time; `npm run assets` draws them and they are committed. The build notes an article that has none of its own and the check fails on it; neither can tell an image that is out of date from one that is not.
