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
npm test             # 1101 tests: the core (with muted and moderate colour held to their limits, the company's social pages in the footer, the kinds of business and their opening hours, what a buyer asks first, the brief's named person, the next step on each page, two versions when a brief's people agree or one said plainly, the client's logo or a mark of the site's own, an SVG served only as its checked copy, and a version's own arrangement from a review round), the lead form's function, the lead store, a published site's form, a draft held to the go-live module, the places where these parts meet, Yomli's articles, the inbox and its feed pickup (and its hardening), the check, the scorecard and the assistant test's parts.
                     # Counted with the two end-to-end ones left out, each as one test skipped; run, the first of them adds its own steps. They need Cloudflare's local runtime first: see "The lead form"
```

The go-live module, which puts a built site on Cloudflare and takes it back, is in `publisher/`, with [a read-me](publisher/README.md) and tests of its own. The brief by chat, which asks the intake's questions through tools any assistant can call over MCP and merges several people's answers into one brief, is in `brief-chat/`, with [a read-me](brief-chat/README.md) and tests of its own. One command runs every part's tests in turn, and stops at the first part that fails: this folder's, which bring the lead store's with them, then the publisher's, then site control's (`mcp-server/`), then the client's review (`review/`), then the round of sample first screens (`samples/`), then the brief by chat's, then sign-up's (`signup/`, which needs Cloudflare's local runtime from its own `npm ci`), then the journey's (`journey/`), which carries one invented client through all of them, then the taste panels' (`taste-panels/`), which run invented clients with a hidden taste through the brief and the review rounds and say how close the approved site comes to it ([its read-me](taste-panels/README.md)). Each test runs once: this folder's run brings in every test file of the lead store, the same files that the lead store's own `npm test` runs, so the command leaves that one out, and a test holds it to that. (Here they run together in one process, there each file in its own.)

```
npm run test:all
```

Any site folder works in place of the sample:

```
node bin/build.js <site folder> [--out <folder>] [--direction <id>] [--draft]
node bin/check.js <site folder> [--out <folder>] [--direction <id>] [--draft] [--reference <url>] [--lighthouse]
node bin/handover.js <site folder> [--out <folder>] [--direction <id>]...
node bin/format-lock.js [--write | --compare <folder>]
node bin/yomli.js import <site folder> <file.json | -> [--no-build-check] [--no-images]
node bin/yomli.js release <site folder> <Yomli id>
node bin/yomli.js list <site folder>
node bin/review.js <site folder> [--out <folder>] [--as-of-round <n>] [--no-browser]
node bin/next-round.js <site folder> --outcome <file> [--write]
node bin/samples.js <site folder> [--out <folder>] [--before-first-look]
node bin/samples-apply.js <site folder> --record <file> [--write]
```

- `--direction` builds one of the brief's design directions, or a version of one (`d1-r1`: direction `d1` with the changes of the approval's round 1). Without it the build takes the version the brief's approval names, else the chosen direction's newest. See "The client's review".
- `--draft` (or `"draft": true` in `site.json`) builds a draft: see "A draft build".
- `bin/handover.js` makes a draft to hand over as files: every direction of the brief (or the ones named), each built as a draft, in one folder that opens from a disk, `dist/<site>-handover` unless `--out` names another. See "A draft to hand over".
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
| `site.json` | What a build needs and the intake brief has no place for: the site's address, navigation, people, the form's address, topics, lead offers, the next step each kind of page offers (`next_steps`, see "The next step"), tracking tags, legal pages, icons, redirects, and what is not confirmed yet beside the brief's own proof (`core/schema/site.schema.json`). |
| `content/home.md` | The home page's words, one block for each home section, and under `directions` the words that differ in one design direction. |
| `content/pages/**/*.md` | Service, about, contact, landing, legal and thank-you pages, a plain page (`page`), a case study (`case_study`) and the page that lists them (`case_studies`). Front matter names the template and the address. |
| `content/articles/*.md` | Articles. Front matter: title, description, date, updated, topics, author. The type of every field a template reads is in `core/schema/content.schema.json`. |
| `content/held/*.md` | Articles from Yomli that wait: for the client's yes, or because a build to publish would stop on them. No build reads this folder. See "Articles from Yomli". |
| `assets/` | Logo, icons, social images, pictures. `npm run assets` draws the icons and social images. The logo is the client's own, never another business's; without one the header shows the site's name with its icon before it (see "The logo"). |

**Who wrote it.** An article's `author` line, and a case study's, names who wrote it, in one of three forms. A person of `site.json` by id (`author: tom-akerele`): that person is the author, their page the about page. The person written out, as an expert's article from outside the site arrives:

```yaml
author:
  name: Dana Whitfield            # the one line it needs
  job_title: Head of research     # optional
  url: https://...                # optional: their own page
  same_as: [https://..., https://...]  # optional: their profiles elsewhere
```

Either way the schema data names that Person as the author, under one id for the same name on every page (`#person-dana-whitfield`, the same however it is capitalised or accented), with the job title, page and profiles the lines give; a written-out person is stated with nothing more (no employer, no page of ours). Where several articles name one person, every page states one node: the profiles of all of them, and the title and page the newest gives, with a note where two disagree. A written-out name that is a person of `site.json` is that person, as `site.json` gives them. The page shows "Written by" the name, linked to their page, and the job title; the JSON Feed gives the author's page. With no author line, or `author: team`, nothing changes: the editorial team or the business is the author, as before. The build never adds a name: a page that has none stays the business's. An address must start with `https://`; a case study is the only page beside an article that takes the line.

**A case study's day and writer, from the brief.** A case study's line of proof in the brief may give the day it was first published (`published`) and who wrote it (`author`: `name`, and `job_title` and up to five https `profiles` as given). Its page (`proof: p8`) takes them where it gives no `date` or `author` line of its own; what the page says wins. A page whose `updated` day is earlier than that day stops the build, by name. The articles are signed by the brief's named person when the brief says they sign them (`company.person.signs_articles`).

**What only the company can give.** Each build lists the facts its schema data lacks that nobody but the company can supply, each with what it costs on the scorecard's schema score: no pages elsewhere (sameAs, 3 points), a case study with no day or no writer, and articles that name no writer (each its share of the 10 points for complete articles, or of the 10 for authors who are people with a profile). The build returns the list and writes it to its manifest (`schema_facts`). The brief by chat and a pasted brief ask for each of them; the client's review lists what is still missing beside approval, and the round is not approved until the decision-maker gives each one or answers that there is none ([the review's read-me](review/README.md), "Facts only you can give").

The generator refuses to build from one person's brief, from a brief with an open conflict, or from one that is not ready (unless `--draft`). It stops, with the file and the reason, on a missing description, an unknown topic, a missing or outside-hosted image, two pages at one address, text too faint to read, a colour or weight that is not one, a link that is a script, or a page that breaks one of the brief's own rules.

It also stops on a field that should be text and is not. YAML reads `- Controls first: they cost least` as a name with a value, not as a sentence; printed, that is "[object Object]". The build names the file and the field and says to put the line in quotes. As a second net, every finished page, both feeds, the sitemap and `llms.txt` are searched for words only a program writes ("[object Object]", "undefined", "null", "NaN", "Invalid Date", "${"); one that no text of the site itself holds stops the build.

A site is built only from plain files in its own folder. A shortcut (symbolic link) anywhere under it stops the build, wherever it points, and so does a pipe, a device or a file with a second name somewhere else on the machine (a hard link). The image script reads and writes by the same rule.

Content, the brief and the site settings are treated as untrusted: Markdown's raw HTML is escaped, every value in a template is escaped, design tokens are checked before they reach the stylesheet, and every finished page is scanned for addresses, scripts and elements that a page built here never holds.

## What a brief's lines do on a page

**One format, in one place.** Three files state the format: `core/schema/brief.schema.json` (what a brief may hold), `taste-tokens.json` (what each look setting means) and `marks.json` (the marks a rule's test may look for). The intake keeps the same three files beside its receiving check. `core/schema/format.lock.json` holds the digest of each. A test here fails when a file no longer matches the lock, and the intake's receiving check fails by name when its copy does not. After a change made on purpose: `node bin/format-lock.js --write`, then copy the three files and the lock to the intake's folder (`--compare <folder>` says whether they agree). One test compares the two copies byte for byte; it runs when `INTAKE_FORMAT_DIR` names the intake's folder, and is listed as skipped otherwise.

**Proof and figures.** Every number a page shows is a figure (`data-stat`) and names where it comes from (`data-source`): a link, or plain words when there is no public page. A figure of the copy either names a line of the brief's proof (`proof: p3`; the brief then decides whether it may be shown, and gives the source) or carries its own `source` (`label`, and `href` when there is a page). A figure with neither is built and named in a note. A number in a headline, a lead or another short line of the copy is a figure with a line's source only where it states that line's fact: the same number, with the same unit and with two at least of the words the line puts with it (a word of the line's statement, the word that names what is counted, a small word such as "since" before it, another figure of the line); one that says the number went the other way, or names another whole it is a share of, states something else; "24/7" and a short year ("Q1 '24") hold no figure. Any other number stays plain. The writer can also say it, so that the source is given, or withheld, for sure: write the number as a link to its line, `[38%](proof:p8)`, in any of those lines of the copy. The number is then a figure with that line's source whatever words stand around it ("one site now runs its boilers [38%](proof:p8) less"), and `[38%](proof:none)` leaves it plain where the words would give it a line. The link's words are the number alone, as the sentence says it ("38%", "38 percent", "£2,400"), and the build stops when the line is not in the brief, or does not hold that number with that unit. A named line that waits is marked "to confirm" in a draft and stops a build to publish; one marked `no` stops every build. The name never reaches the page: a reader, and the rule on unconfirmed facts, read the number alone. Where nothing reads such a name (a title, a description, a page's text in Markdown, a field of plain words) it stops the build, so it can never stand on a page as typed. Copy that names no line is built as before. Proof marked `confirm_first` is left out of a build to publish and shown marked "to confirm" in a draft; proof marked `no` is never shown. A proof line's `note` is the interviewer's remark to the team and is never printed. A quotation is written as the intake writes it, the words in quotation marks and then who said them; `quote: p4` under any home section places it there, with a "Source" link when the brief gives that line one. A service page, the company's page, a landing page and a plain page take `figures:` (and `figures_heading:`) in their front matter, by the same rule, shown under the page's opening: a page needs no case-study template to show a figure.

**What nobody has confirmed.** A fact waits while the brief or the settings say so: a line of the brief's proof that is not `may_show: yes`, a person marked `to_confirm` in `site.json`, an entry of `unconfirmed` there. Such a fact can be typed anywhere: in a page's text, a headline, a description, an offer's one line, the company's own line, a picture's description. So the rule is kept at the build's exit, on what was written and not on how it came to be written (`core/foundation/unconfirmed.js`). Every page, both feeds, `llms.txt`, any other file of words, every picture the site draws in SVG and every file of words the site ships beside its pages (a list, a transcript) is read as a reader or a program reads it: its text, the words in its attributes, the strings and numbers of its schema data, its comments. A build to publish stops on any find and names the file, the place, the words and the line. It takes no mark for a way out, whoever wrote it: the words "(to confirm)" typed beside a fact in a picture's description, schema data, a feed, a line of text or a drawn picture, or an element that says `to-confirm`, would tell every visitor of the live site "to confirm", so the build stops there too and says that the mark is no way out. A draft marks each find "to confirm" where it stands (in text as the mark other figures carry, elsewhere as the words "(to confirm)"; a bare number in schema data is left out), and notes what it could not mark. A tab title takes no element, so there the mark is those words, and the check and the reading command take them as the mark. What the brief says may not be shown (`may_show: no`) stops a draft too. Nothing is registered for a new block, field or file: it is read like the rest. A test adds a footer line, an attribute, a schema key and a file to a copy of the generator and sees each one stopped.

What gives a waiting fact away: the line's own words; its figures that no confirmed line also holds (two digits or more, or one digit with its unit; a figure the line gives with a unit, such as "17%", "16x" or "$5", is looked for with a unit); each client's or partner's name in it; a case study's name; words it quotes. Words are compared without capitals, accents and punctuation, and across markup that stands inside a sentence or a word; a figure that the build shows inside a sentence, with its source link, is read as a word of that sentence, and the source link's words apart; a one-word name is found only with its capital. A figure is the same figure however its thousands are grouped, and as an ordinal ("400th"). `site.json` says the rest:

- `unconfirmed: [{ "proof": "p7", "words": ["four hundred or so"] }]` adds words for a line; with `"instead": true` they are looked for in place of what the build takes from the line, which is the way out when a figure such as "16" stands in sentences that say something else; `{ "id": "iso-certificate", "words": ["ISO 50001"] }` names a waiting fact the brief's proof does not hold.
- `people[].to_confirm: true`: the person is shown and marked in a draft, and left out of a build to publish (an article of theirs is signed by the team).
- `legal.to_confirm: true`: the content licence and the editorial standards are placeholders. A draft marks the lines that name them and leaves the licence out of the schema data; a build to publish stops.
- `organization.one_liner`, `organization.description`, `offers.<id>.one_liner`: other words for a line of the brief that states what waits. `organization.contact_type` names what the contact address is for; the schema data assumes none.

A date that waits. The build writes a page's dates itself, from the content file's `date` and `updated` lines: on the page (a `time` element), in the schema data, in the head, in both feeds and in the sitemap. An honest date must never stop a build, so the year of such a date is no figure, and a date is held only against the dates that wait. A date waits in two cases. An entry of `unconfirmed` has a word that is a date and nothing else, to the day or to the month: `{ "id": "first-article", "words": ["April 2018"] }`, or `"2018-04-01"`, `"1 April 2018"`, `"2018-04"`. Or a waiting line of the brief's proof gives a date to the day, and no confirmed line gives the same day. A month that a proof line names is looked for as words, and is held against no date of the build's: "420 clients as of May 2026" would otherwise stop every page that was updated in that month. A waiting month finds every day in it; a waiting day finds that day, and its month where no day is written, unless a confirmed line names that month. A date in an address or in a file's name is not read, like the rest of an address. A build to publish stops on such a date wherever it stands, and says how to settle it: confirm the date and take it off the list, or, where the page's date is another matter than the one that waits, give the entry more words than the date alone ("the release of April 2018"), which are looked for as words and held against no date. A draft marks it where a page shows it to a reader (the mark stands right after the `time` element). Where a program reads the date it takes no mark, because "2018-04-01 (to confirm)" is no date: `datePublished`, `dateModified` and the `copyrightYear` beside them in the schema data, `article:published_time` and `article:modified_time` in the head, the dates of both feeds, `lastmod` in the sitemap, and any other value that is one date in a program's form and nothing else ("2018-04-01T00:00:00Z"), under whatever name a later block writes it. Those a draft reports: in the build's notes, and under `unconfirmed.dates_not_marked` in `build.json`, apart from `not_marked`, which is a person's to read. Both feeds of a draft open their title with "Draft · ", as every page does.

A case-study page that stands on a waiting line is left out of a build to publish, and a link to it from any page, the menu or the footer stops that build. The build's record (`build.json`, `unconfirmed`) lists what was looked for and, in a draft, where a mark stands. The check reads what it serves once more by the same rule. A folder that was changed by hand after its build is seen by neither: `node bin/read-again.js <site folder> <built folder>` reads one as it stands, changes nothing, and ends with an error on a find. There a fact that carries a draft's mark passes, and one that may not be shown never does. A waiting date where a program reads it passes only in a file whose own title says that it is a draft (a page, a feed): the command and the check's row list how many they let through, and in any other file, the sitemap included, such a date is a find.

What this does not catch, and a person has to: a fact said in other words with no figure, name or listed word in it ("twice as many as last year", a number written out); a fact neither the brief nor the settings mark as waiting; words inside a photograph or another picture made of pixels, and inside a PDF or another file to download that is not plain text; a client named only in an address; a single digit without a unit; styles and scripts, which are the core's own. Of dates: a waiting date known only by its year, or only by a month that a line of the brief's proof names (list the month in `unconfirmed` to hold the build's dates against it); a date in figures alone ("04/05/2026"), or with a month's name that is not English, where it stands in running text; a date that falls on another day in another time zone, since dates are compared as they are written. In a picture drawn in SVG a mark counts for the `text` element it stands in, also from a span of its own, and not for another `text` element beside it. That span, like a title's words, is a mark for a draft and for the reading of a finished folder; a build to publish takes neither for one. `robots.txt`, `_headers` and `_redirects` hold addresses and settings and are not read; `sitemap.xml` is read for its dates and for nothing else. Addresses, email addresses and telephone numbers in international form are not read anywhere. The gate errs on the safe side: it will mark or stop on "400 mm of insulation" while "400 buildings" waits, until `site.json` narrows the line.

**Company facts.** The brief's `legal_name` and `since` are what the client's people said, remarks included ("to be confirmed with the accountant"). A remark is never printed. The confirmed values go in `site.json` (`organization.legal_name`, `organization.founding_date`), beside the site's address, navigation, people and form address. A plain year in `since` is the founding date in the schema data only while no waiting line of the proof holds the same year.

**Social pages.** The company's pages elsewhere (`organization.same_as` in `site.json`, then the brief's `company.profiles`) are the schema data's sameAs. Each that is a page on a social network (Instagram, Facebook, LinkedIn, X, TikTok, YouTube, Pinterest, Threads, Bluesky) is also a link in the footer of every page, in every design direction, read from the same list so that the two never differ (`core/foundation/social.js`). A link the decision-maker chose in a review round in place of a social feed we can't build (the brief's `approval.cannot_build`) is one of them; where no address on that network is given, the build says so by name.

**Rules.** A must-have or must-not carries a test. Where it must hold is read from the optional line `scope` first (`every_page`, `home_page`, `any_page`), and from the rule's own words when the line is absent. "On every page", "on all our pages", "everywhere" and "site-wide" mean every page, also after a "no" or "not" that belongs to the thing and not to the place ("say that we sell no equipment on every page"). Words that name some pages only are never passed on a guess: such a rule fails when the thing is nowhere, passes when it is on every page, and otherwise goes to a person. A test that looks for a `data-` mark must name one from `marks.json`: `data-section`, `data-part`, `data-action` (primary, secondary), `data-link` (home, about, contact, articles, or the name a content file gives itself with `mark: method`), `data-form` (contact, newsletter, download), `data-stat`, `data-source`, `data-draft`. A test that names any other mark would test nothing, so the rule goes to a person and the build says why.

**A draft build.** `--draft`, or `"draft": true` in `site.json`, marks the whole build: every page opens with a visible strip (`data-draft`; its words are `draft_notice` in `site.json`, or the core's own), one line that stays at the window's lower edge says which of the brief's directions the page is ("Draft · Direction 2 of 3: On site"), every page carries `noindex`, `robots.txt` shuts every crawler out, every page's title and share title open with "Draft · ", and `llms.txt` opens by saying it is a draft and marks a key message that states what is not confirmed "(to confirm)". In a build to publish such a key message is left out of `llms.txt`, with a note; one that states what may not be shown is left out of a draft too. `node bin/check.js <site> --draft` checks all of this, and a check without `--draft` fails if any page shows the strip.

**Case studies.** A content file with `template: case_study` is a page for one case: `proof: p8` ties it to the brief's proof line (so an unconfirmed case is built only in a draft), `facts` and `results` are its figures, `source` names where they come from. `template: case_studies` lists them; each card's figure is marked by its own line of the proof and links to its own source, and to the case page only when it has no other. The home section `case_studies` shows the copy's own items, else the case study pages, else the brief's case-study proof lines.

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
  blocks/       the visible building blocks: fourteen first screens, three headers, sixteen home
                sections and the page templates, each drawn by one function in every arrangement it has
  theme/        a brief's taste turned into design tokens and template choices
    structure.js              what a direction's settings mean for structure: its first screen, its header,
                              how its lists are arranged, how its inside pages are laid out
  schema/       the brief format, the site settings format, the table from taste to tokens
  build.js      puts them together
  handover.js   every direction as a draft, in one folder that opens from a disk
```

- **Foundation** decides nothing about how a site looks, but it is not blind to the theme: its rules file reads the theme's settings to test the brief's must-haves, and the base stylesheet uses the theme's values. So an update to it is meant to leave a client's design alone, and the check on each design direction is what shows that it did. Nothing enforces it beyond that.
- **Theme** belongs to the client's site. It is computed from the brief's taste settings and the chosen direction, through the intake's own table (`core/schema/taste-tokens.json`): colours, type scale, spacing, density, radius, motion, and which first screen, grid and header to use. From the same settings it works out the direction's structure (`theme/structure.js`): see "Design directions".
- **Blocks** are the fixed set that every design is put together from, so a core update reaches every site. A block that can be arranged in more than one way is still one function: the arrangement is a name it is handed, never a copy of the block for one direction. A test keeps it so.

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
  build.json         core version and digest, brief, theme, pages, the brief's rules and their results, the site's lead offers
```

The same input builds the same bytes: no clock, no random value.

### A draft to hand over

A built site opens through a server: every address starts at the site's root, and its form is sent to one. `node bin/handover.js <site folder>` makes the folder a client can be sent instead:

```
dist/<site>-handover/
  index.html         the cover: the directions, one line on each, and where to start
  d1/ d2/ d3/        each direction as a draft: the pages of `public/`, with addresses that lead from file to file
```

Each page is a draft build's own page, so it carries the draft strip, the line that names its direction, and "to confirm" on every unconfirmed fact. Three things are changed, and no word: addresses lead from file to file; a form's button is switched off and the form says so; the form's script, the script that asks before counting visits and the script that keeps a visitor's campaign tags are left out, so nothing is sent, no visit is counted and no tag is kept. The schema data keeps the site's real addresses. The cover is read by the rule on unconfirmed facts like any page: a waiting fact in a direction's name or line is marked there, and one that may not be shown stops the hand-over. The folder is written whole or not at all, and only where a build may write: it is written new beside the folder asked for and takes its place at the end, so a run that fails leaves an earlier folder as it was. A direction's id names its folder, so the brief's ids are plain names (letters, digits, `-` and `_`, like `d1`), and a build stops on any other before it writes.

### The round of sample first screens

Clients often turn down a site that is right for them, over its type, its colours, its spacing or its pictures. So before any version is built, each of the client's people (one to four) sees small first screens and marks each one "Like" or "Not for us", with a reason if they have one, from a link of their own. A sample is the top of a home page (the header, the first screen and the section after it), cut from the generator's own draft of the home page, so it holds only what the brief and the site's words hold, with every fact that waits marked "to confirm". There is one sample for each direction as it stands, and a few deliberate contrasts: one direction with one thing changed, one for each of type, colour, spacing and pictures, each taking where it can a value another direction has, never a setting the brief locks, and left out where it would look no different.

Nobody sees anyone else's reactions until they hand in theirs. The last person in closes the round; a person silent five working days after it opened is passed over, and the account holder can close it without them. The closed round is written into the brief (`sample_round`), and the generator reads it:

- a direction nobody liked, and somebody disliked, is set aside: the first look and the hand-over leave it out. A direction one person liked stays, however many disliked it.
- a sample with one thing changed that more people liked than its direction as it stands changes that direction's settings, unless the direction would then look like another one built; then it is held, with why.
- every sample one person liked and another disliked is a disagreement, shown and kept, never averaged away. If nobody liked anything, nothing changes, and the brief's reading of taste needs another look.

```
npm run samples          # the sample's round, as its brief stood before the first look -> dist/sample-samples
npm run samples:serve    # that round on this machine, with the store on the stand-in; prints each person's link
```

See [its read-me](samples/README.md).

### The client's review

The generator makes several versions; `review/` is where the client's people choose one. Each person opens a link of their own and sees the versions side by side (one at a time on a phone), scores each, and clicks any part of a page to mark it keep, change or drop, with which way where the build can make it (calmer colours, higher on the page). The one person the brief names as the decision-maker chooses a version, answers the list of changes the marks add up to, and sends it, or approves a version from their own link once they saw it at a desktop's and a phone's width and every rule and fact is clear. The store keeps every act; the outcome goes into the brief's approval in its own format, and the next build reads it: `node bin/build.js <site> --direction d1-r1` builds direction `d1` with round 1's changes. Nothing there is deployed. See [its read-me](review/README.md).

```
npm run review          # round 1 of the sample, as it stood before its directions were chosen
npm run review:serve    # that round on this machine, with the store on the stand-in; prints each person's link
```

### One client, from sign-up to a live site

`journey/` joins the parts for one client: a paid sign-up opens a brief, a ready brief and the studio's words become a site folder and round 1 of the review, each round's outcome goes into the brief and opens the next round or, on approval, puts the site live through site control and the go-live module, and going live starts the monthly fee in sign-up. Its conductor does whatever is due on a timer, so nobody types a command between the parts. Its test takes one invented client through all of it on stand-ins for Stripe and Cloudflare, ending in a first change made by conversation. See [its read-me](journey/README.md).

## Articles from Yomli

Yomli writes an expert's weekly long-form article from their best LinkedIn post. A client's site takes those articles as its own: each becomes an article file of the site, and from there the page, its schema data (BlogPosting with its author, FAQPage with its questions, the breadcrumb), both feeds, the sitemap, `llms.txt`, the list, the topic page and further reading are the core's, as for any article. The site then goes out as every site does: built, and published with the go-live module.

```
node bin/yomli.js import sites/sample test/fixtures/yomli/articles.json
```

**What arrives.** A file of JSON: one article, a list, or `{ "articles": [...] }`, in the shape of `core/schema/yomli-article.schema.json`. Its fields: `id`, `account` (the expert's Yomli account), `title`, `dek`, `teaser`, `why_it_matters`, `body`, `faq`, `sources`, `slug`, `topics`, `written_for`, `live_at`, `updated_at`, and `url`, the article's own address where it was first published: the same article by Yomli's hand-over and by the expert's feed is one page, matched on that address once normalised, and the second copy's receipt says `same`, naming the page and the route that has it. Yomli's sending side has not been read, and no feed or call of Yomli's that hands articles out is known: this is the shape the receiving side asks for. One file knows Yomli's fields, `core/foundation/inbound/yomli.js`; if Yomli sends another shape, that file changes. The body may be Markdown or HTML (`body_format`, or told from the text). The dek is the page's description where it is 50 to 170 characters long, else the teaser, else the opening, fitted; why it matters is the "In short" box; the questions are the page's questions and its FAQPage; the sources are a list at the foot, as links where they are https.

**What is cleaned.** The body is text from outside the site, so before it is written (`core/foundation/inbound/clean.js`): scripts, styles, frames, objects, forms, drawings and the like go with their content; every attribute goes, event handlers among them; pictures go, since a site shows only pictures of its own; a link stays a link only if it is plain https to a named host, and any other (a script, `data:`, a page's own address with no host) keeps its words; an address written as words (http://…, www.…, an email address) stays words, and does not become a link on the page; a heading that repeats the title goes. Markdown is read by the same library the build uses, made into HTML, and cleaned the same way, so what comes back is Markdown written afresh: a link, a picture or a block of code is found exactly where the build would find one, and nothing of the outside text's own marks is read a second time. Code stays as written; a table keeps its words, row by row. Plain fields (title, questions, answers) keep their words alone. The build's renderer escapes whatever reaches it all the same.

**Whose articles.** `site.json` says, and nothing in an article does:

```json
"yomli": {
  "publish": "on_arrival",
  "experts": [{ "account": "yomli-0001", "person": "priya-raman", "topics": ["energy-audits"], "reviewer": "tom-akerele" }]
}
```

Each expert is a Yomli account and who that is on this site: a person of `site.json` (`person`), or the person written out (`author`: `name`, and optionally `job_title`, `url`, `same_as`), as an expert from outside the business is. The page names them as the settings do, whatever name Yomli sends. Their articles go under `topics`, after any topic of the site that Yomli's own words name. An article from an account the settings do not name is refused; a site with no `yomli` settings is not touched.

**One article, one page.** The file is found by Yomli's id, so a second import of the same article updates its page, at the same address, whatever its title says now; its first day stays its date. The same text again changes nothing. The import writes a digest of the file into it (`yomli.written`): a file that was changed on the site after Yomli's last import is the client's, and Yomli's newer version is not written over it. Two files that carry one Yomli id stop the build.

**Live or held.** A new article goes live on arrival (`publish: on_arrival`, the default, as the goal has it), or waits in `content/held/` until the client says yes (`after_approval`, for the site or for one expert): `node bin/yomli.js release <site folder> <id>`. Either way, each article is first tried in a build to publish of the site, into a temporary folder. If the build would stop with it and does not without it, a new article is held with the build's reasons (`yomli.held_because`, and `node bin/yomli.js list` shows them), and an update is not taken, so the page stays as it was. The site itself always still builds. If the site does not build as it stands, no article can be tried: a new one is held, and one already held stays held (the next import that can try it takes it live); a release waits too. With `--no-build-check` nothing is tried: what was held stays held, and a new article goes where the settings say. A file the client's editor saved again with other line ends is no edit. If the client deletes the `yomli` lines from a file, the file is theirs alone, and Yomli's next version of that article comes as a new page beside it. A build to publish stops on a fact that waits to be confirmed exactly as before: the import only keeps such an article out of the way until someone settles it.

**Social images.** Where Playwright is on the machine, the import draws each new or changed article's social image (`node bin/render-assets.js <site folder> --articles <slug>` draws those alone); elsewhere it says how. Without one the page shares the site's image, and the check fails, as for any article.

**With no person: the inbox.** Yomli can hand an article over in one signed request, and it is received, written into the site, built and made live through the go-live module with no command run: [inbox/README.md](inbox/README.md). It is joined to site control (its read-me, "The Yomli inbox, joined"), and proven in tests against stand-ins for Cloudflare.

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

With scripts off, on a site that says it serves only places with no consent rule, the form function reads the tags from the address of the page the form was sent from (`CAMPAIGN_FROM_ADDRESS=on`, which the build writes into the sketch of the deploy settings for such a site alone). There they survive only if that page still carries them, and only where the function runs on the site's own host, since a browser names to another host the site and not the page's address. The function reads none for a browser that sends Global Privacy Control, which says so in a header (`Sec-GPC`); of a decline in the gate it cannot know with scripts off. And it reads that address only where the post says nothing of campaign tags at all, so a form whose page sent an empty list, after a no or after "Not you?", gets none from the address either. `npm run serve` and `npm run check` give the function that setting as the build wrote it. A site published with the go-live module gets the same: the module reads the site's way from the build (`form` in `build.json`), and for `unasked` sends both names (`publisher/`).

**What brought a lead.** Beside the tags, and by the same rule, the scripts note two more things of a visit: the first page of this site that the visit reached (a path alone) and, read only on that first page, the host of the site whose link led there (a host alone, never its address: `www.linkedin.com`, not the post). They are kept with the tags under `lead-campaign` and sent with a form inside its `campaign` field, and the form says in its field `source` whether the visitor's choice let it keep any (`recorded` or `withheld`). The form function works out one word for every lead from that, the visitor's choice and the site's way (`source_basis` in the lead store):

| | Stored with the lead |
|---|---|
| Before a yes, on a site that waits for one; a post that names no choice | the enquiry, its page and its offer; `withheld`; no tag, no landing page, no referring site |
| After a yes in the gate, or on a site whose settings say no consent rule applies and with no no | the same, `recorded`, and the tags, the landing page and the referring host |
| A decline in the gate, or a browser that sends Global Privacy Control (also after an Accept) | `withheld`; none of the three, whatever the post carries |
| A site that keeps no tags (no gate, as it comes) | `off`; none of the three |

The form function drops all three for any word but `recorded`, whoever sent the post, and the lead store drops them again on its side. The page the form was sent from and the offer asked for are part of the enquiry and go with every lead. The client's assistant counts the leads by what brought them through site control's `leads_by_source` (`mcp-server/`); leads whose source was not kept are counted apart, under "Not recorded". Whether a place wants a visitor's yes for any of this is the site owner's to settle; none of this is legal advice.

**A thank-you line for a returning visitor.** Only on a site whose settings ask to greet a returning visitor (`forms.visitor_cookie`, off as a site comes), and only where the tags may be kept, by the same rule: once a form for an offer has been sent from a browser, a later form for the same offer, on any page and on a later visit, shows "Thank you: you asked for this on 6 December 2026. If it has not reached you, send the form again" in its place, with a button that brings the form back. The note stays in the browser (`localStorage`, key `lead-sent`: each offer's key and the day, nothing of the person); nothing is sent anywhere, and no cookie is set for it. A decline, Global Privacy Control and "Not you?" take it away, and before a yes on a site that waits for one nothing is noted. A form with no offer is left as it is. The privacy page's list of what the browser keeps names it.

**The next step.** Every page offers the step that fits where it stands in a buyer's path, and every form the step that fits what it just asked for, chosen when the site is built (`core/foundation/next-steps.js`). Nothing about the visitor is read for it: every visitor of a page sees the same steps, written into the page, with no cookie, no storage, no tag in an address and no script that remembers anyone. The path has stages, and each kind of page a list of steps in order of preference; a page shows the first two that lead somewhere other than itself and other than what it already offers:

| Stage | Pages | Steps, as a site comes |
|---|---|---|
| learn | an article; the list of articles and a topic's page | the service its topic leads to, the brief's lighter action (the guide), the main action; the list and a topic start with the guide |
| compare | a service; a case study and their list; the company's page; a plain page such as the method | the main action, then pricing, the case studies or the method; a case study leads to the service its `offer` line names |
| decide | a page marked `mark: pricing` | the main action. The contact page and an offer's own page are a step themselves: their form is what they offer |
| after | the thank-you page of each kind of form, and the line a form shows in place once its script has sent it | after a guide, the main action and the case studies; after the newsletter, the guide and the main action; after an enquiry, the method and the case studies. Never what that form just asked for |

The home page offers the brief's main action and its first lighter one, as before; a legal page and the not-found page stand outside the path. The words of the steps are the brief's: `primary` is the brief's main action and `secondary` its first lighter one, at the addresses `site.json` gives them, so a brief that names other actions changes what every page offers, and one whose main action is itself a guide is not offered again after the guide. An article leads to the service that `next_steps.services` names for its topic in `site.json`, else to the one service page whose address shares the most words with the topic (`retrofit` leads to `/retrofit-plan/`), else to the brief's first service. `next_steps` can also give any kind of page its own list (`"article": ["case_studies", "primary"]`): a step is `primary`, `secondary`, `guide`, `newsletter`, `service`, `pricing`, `case_studies`, `method`, `articles` or the address of a page of the site. The client changes the same through site control (`update_settings`, `next_steps`). A step that names a thank-you page, a topic the site does not have or a service that is not one stops the build by name; a page the build leaves out is passed over with a note.

So that a thank-you page fits its form without anything in its address, each download and each newsletter gets a thank-you page of its own beside the site's (`/thanks/<offer key>/`, kept out of search engines and the sitemap), made from the site's thank-you page; its words can differ by offer or kind under `after` in that page's front matter. An enquiry, and an offer that names its own thank-you page (`lead_offers[].thanks`), keep theirs. With scripts on, the form shows the same steps in place once it is sent; they were in the page, hidden, from the start. `node bin/next-steps.js <built folder>` checks a built site: every page of the path offers a fitting step that it shows, every form leads to the thank-you page of its kind, and no step carries a query, a script or a handler (`check/next-steps.js`; `test/next-steps.test.js` runs it on the sample, and in Chromium sends a form with scripts on and off and finds the browser keeps nothing).

The form's function is `core/foundation/forms/lead-handler.js`: one file with no imports, which is also the whole of a site's Worker script in the **Cloudflare Workers with static assets** layout (not the Pages functions layout). It takes the form's address and hands every other request back to the static files, so an address that matches no file still gets the site's own not-found page. `worker.js` beside it only re-exports it.

For a form it checks that the post comes from the site itself, stops reading at 64 KB, validates each field and strips control characters, has a trap field that bots fill and people never see, refuses a form filled faster than a person can type, and passes the lead on, with the page it came from and the campaign tags, to the **lead store**. It sets no cookie, unless the site's settings ask for the one that recognises a returning visitor (`forms.visitor_cookie`); that one is set after a form was handed in and kept, and never before, and it goes by the visitor's choice. Every form of such a site tells the function of the choice in a hidden field, `consent`: `yes` or `no` once the visitor has chosen in the consent gate, and otherwise the word that the form came with, which is `unasked` on a site that does not wait for a yes (one whose settings say that it serves only places with no consent rule, and one with no gate) and empty on a site that does (one as it comes, with a gate). The function sets the cookie only for `yes` or `unasked`. After a no, by that field or by a browser's Global Privacy Control header, it sets none, takes away one that the browser still holds, and takes no campaign tag. The page does not wait for a form to tell of a no: at a click on Decline, and on the next page with a form after Global Privacy Control was turned on, it asks the function to forget the browser, so the cookie goes at once. A site built to keep no campaign tags (`CAMPAIGN_TAGS=none` in the sketch of the deploy settings, which the build always writes) has its function drop any tag that a post carries, whoever sent it. Whether a place wants a visitor's yes for such a cookie is the site owner's to settle. `npm run serve` and `npm run check` give the function these settings as the build wrote them. A site published with the go-live module gets the same: the build records them in `build.json` (`form`), from `site.json`, and the module reads them there and refuses a statement of its own that says otherwise (`publisher/`). It never drops a lead quietly. The page holds no key: the store and the site's token come from the host's own secret store at run time.

On a site that asks for that cookie, the page shows it (`core/foundation/forms/returning.js`; a site as it comes gets no line of this). Every form ends with a line that stays hidden until the function says that a form was sent from this browser before: "Welcome back. A form was sent from this browser before. Not you?" The function knows a browser and not a person, so nobody is named and no field is filled in. "Not you?" asks the function to forget the browser, and once it has, nothing that a page of the site holds of the earlier visitor shows again on that computer: every form of the page is set back to how it came, a page of the site open in another tab does the same at once, and so does a page that the Back button brings back; until the page's script has looked, the words in a form's fields stay unseen, so a page drawn early shows none of them (tried in Chromium only). For that the page leaves a mark at each press in the browser's lasting storage (`localStorage`, key `lead-forgotten`: a random number, nothing of the person) and notes in the tab's history which mark a page last went by; every page with a form reads the mark, and in a browser where nobody pressed, neither is written. A browser that refuses its lasting storage gets less: there a page that Back brings back comes back empty in any case, and a page left open learns of a press only when it is looked at again. What the browser itself offers to fill in is not the page's to forget. A browser that sends Global Privacy Control, a visitor who declined in the consent gate, and one whose gate did not load are not greeted, and the function is not asked whether it knows them. A cookie that such a browser still holds goes at once: at the click on Decline, on a page with a form or without, the page asks the function to forget the browser, quietly, with no form emptied; and a browser that turns Global Privacy Control on later is forgotten on the next page with a form, by a note in its lasting storage that the function knew it (key `lead-known`, the word `1`, nothing of the person), which goes again with the cookie. On a site as it comes, with a gate, a visitor who has made no choice is not greeted either and gets no cookie: such a site waits for the yes, which outside Europe means that the visitor opened "Privacy choices" and accepted. A site whose settings say that it serves only places with no consent rule, and a site with no gate, greet every visitor who did not say no. With scripts off nobody is greeted, and the form carries a plain "Forget this browser" button instead. "Not you?" also cuts every open tab of the site off from the campaign tags it gathered before the press, on a site that keeps any: what a tab kept is taken away, and a note in the tab's storage (key `lead-campaign-cut`) says where it was cut, so that the site's scripts read and keep only what the tab went to afterwards. The next person's form carries nothing of the link that brought the earlier visitor, from the tab it was pressed in, a tab on any page of the site, with a form or without, or a tab that was elsewhere and comes Back; and a campaign link that the next person opens afterwards counts again, also in that tab (on a site that waits for a yes, where they accept on the page that link opened). The page that led to a form is read only in a browser where nobody ever pressed "Not you?", so a tab opened from the earlier visitor's page carries nothing of theirs. What a tab keeps carries the mark of the last press it went by, so a tab that kept tags before a press it never heard of is cut on its next page of the site. Not reached: a tab that was on another site at the press and had kept no tags. A browser with no list of the tab's addresses (an older Safari or Firefox) counts only the page's own address after a cut, where a link or a typed address opened it. "Not you?" does not change the choice in the consent gate or a lead already in the store.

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
- offers that change for a returning visitor: a page of a site that asks for the cookie greets a browser it knows and carries "Not you?", and shows it nothing else. What a page offers next goes by the page and the form just sent, the same for everyone (see "The next step"), not by what a visitor did before;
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
- that no served page, feed or `llms.txt` states a fact that is not confirmed (in a draft: that each such fact carries its mark), read from what the server hands out;
- the count of pages that have a social image of their own, from the build's record.

Two of its answers come from the check's own stand-in server and say nothing about a real host: the redirect to a trailing slash, and the 404 for an unknown address. The report marks them.

The targets come from the reference site as the project's notes recorded them. The numbers are a floor, not a public score: the pages are served over a loopback connection.

## The scorecard

The check above says pass or fail. The scorecard gives four numbers, speed, schema, feeds and links, and page basics as a fifth beside them, each 0 to 100 with its parts shown, so two sites can stand side by side and a change can be seen to move them. A part shows all its points, and a score 100, only when nothing was lost; speed keeps Lighthouse's own rounding:

```
node bin/scorecard.js [label=]<target> ... [--direction <id>] [--draft] [--max-pages N] [--speed-pages N] [--runs N] [--json <file>] [--md <file>]
```

A target is a site folder (built first, into a temporary folder), a build of this generator, any folder of static files with an `index.html`, or a full `https` address of a live site. A live address is the one kind that reaches outside this machine; it goes through `HTTPS_PROXY` when that is set, and no script in `package.json` passes one. A site served here asks no other host: an address elsewhere that it names, in robots, its sitemap, a canonical, its feed or a redirect, is not asked, counts as not answering, and is listed in the report. `--max-pages`, `--speed-pages` and `--runs` take whole numbers of 1 or more; when the crawl stops at its page limit, or leaves link targets beyond its limit of 1,500 unchecked, the report says so.

- **Speed**: up to six pages, three loads each, in Chromium as a phone under Lighthouse's mobile throttling as Lighthouse applies it (562.5 ms per request, 1.44 Mbit/s, the processor four times slower), scored on Lighthouse's own curves and weights, with the Speed Index's 10 points given to the bytes sent. Requests to other hosts are stopped and listed.
- **Schema**: every crawled page's JSON-LD as the server hands it out, without running scripts: faults, the business as an organisation, the WebSite, page types, breadcrumbs, complete articles, and each page's data leading back to the business by `@id`.
- **Feeds**: the RSS or Atom feed the home page names: named in the heads, parses, complete items whose addresses answer, the newest posts in it, full text, authors, categories. A post is a page whose Open Graph type is `article`, or that sits one level under the feed's own listing; a page that types itself otherwise, such as a case study typed `website`, is not counted, whatever its data holds.
- **Links**: a crawl through every internal link, addresses compared without fragment or tracking tags (`utm_` and the like; any other query, such as `?page=2`, is kept): broken links, sitemap, robots (for Googlebot, Bingbot and four AI crawlers), canonical addresses, orphan pages, depth, links in a page's own text, pages open to indexing. A draft that closes itself loses the parts marked as its gate, and the report says how many points.
- **Totals**: the four added up, out of 400, as served, and beside it the publishable total: the same sum with only the links points a draft loses by closing itself to search on purpose set aside. Whether a site is such a draft is read from the site as served (its robots file and its pages' noindex), never from its name. A site open to search gets the same number twice; a fault of a draft's own still costs it in both.

The scoring functions are pure and tested on made-up inputs (`test/scorecard.test.js`); the end-to-end tests score a site built here twice and check that schema, feeds and links give the same parts each time. How each part is measured, and where its weight is a judgement, is written beside it in `check/scorecard.js` and at the foot of every report.

## The assistant test

The scorecard measures what a machine can read. The assistant test measures what an assistant then answers: a real assistant, allowed to read one site and no other host, is asked a fixed set of buyer questions, and each answer is graded right, partly, wrong or made up, three runs to a site. A copy of the site with its facts stripped out shows that the score comes from the site.

```
node bin/assistant-test.js sites/sample --questions check/assistant/questions/sample.json
```

It calls a real assistant, so it costs money and is in no `npm` script; its parts are tested without one (`test/assistant-test.test.js`). How it works, what it can reach and its limits: `check/assistant/README.md`.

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

The intake design decided that directions differ in structure, not one layout in three colours. A direction is a handful of the brief's taste settings. `core/theme/structure.js` reads those settings once more and says how every block that has more than one arrangement is drawn. Nothing there is a setting of its own, and the brief's format is not touched.

| A direction's setting | What it decides |
|---|---|
| First screen (`/taste/layout/hero`) | The family: statement, showcase, figures, journal or evidence. With it the first screen, the layout of every inside page, whether the header is a masthead, and how a heading's stressed words are set (upright in the main colour in a statement site, in italics in the second colour elsewhere) |
| Grid (`/taste/layout/grid`) | How lists are shaped: cards, ruled columns with numbers, rows, or the first entry large |
| Density, alignment, menu | Which of a family's first screens (centred words put a showcase's picture and a figures site's figures under them, and stand a statement's sentence alone); the method as a timeline; whether a statement or a journal sets its lists out by the grid (centred) or in its own way (set left); the smallest header |
| Amount of imagery | How many pictures a page may carry beside its words |
| Heading case | Whether the small labels are in capitals |

The brief's own rule makes any two directions shown together differ in their first-screen setting, so they are of two families, and differ in first screen, inside pages and lists.

Where the brief's people agreed on too much for that (the first screen locked, or fewer than four of the seven main settings free), two directions may share everything agreed, the first screen among it, and are of one family. The token table's rule for an agreed brief (`primary_dials.when_agreed`) then asks them to be put together differently: on at least three of the first screen, the header, the offers, the case studies, the method, the articles, the inside pages and the order of the home page, a list counting only where the home page shows it, and a first screen counting twice where the two can never show the same one. The core's check (`directionsDistinct`) holds every pair to it, and the brief by chat makes the second direction by moving only what nobody fixed: the first screen where it is free, the grid, the alignment and the density, and the order of the home page. Centred words are the lever that reaches every family: a centred site carries its name large over the menu (a masthead, centred), proof leads with a customer's words wide under the words (else the names behind it in a row) and sets its case studies by the grid, and a journal (unless airy) opens with its newest articles side by side under the words. Where nothing free changes enough (on a test set of 80 agreed briefs, 2: a journal with the grid agreed and a home page of four sections), one direction is made, and it says why on itself (`only_one`), in words the review screen shows the client: the format lets such a brief be shown, chosen and approved with that one version, and only such a brief.

- **Eleven first screens.** Statement: one sentence, with a drawing beside it when the copy has one. Showcase: the picture beside the words, or under them. Figures: in a panel beside the words, or in a band under them. Journal: a front page (the newest article large, three more listed), or the lead article in a panel. Evidence: one case's figures, else a customer's words, else names. One the content cannot fill gives way to the next, and the build's record says which was drawn.
- **Three headers:** the full one, the smallest (logo and button), and a journal's masthead.
- **The logo.** With the client's logo (`organization.logo`), the header shows it and the schema data names it. Without one, the header's brand is a wordmark, the name in the site's heading type with the site's icon before it, and the schema data names the icon's 192-pixel picture as the logo. A client's file passes `core/foundation/logo.js` before it is kept: a PNG, JPEG or WebP of at most 200 KB and at least 64 pixels on its shorter side, or an SVG of at most 100 KB that is only a drawing (no script, handler, outside link, document type or importing style); the build refuses any SVG in a site's assets that fails that check. Where no logo came, `core/foundation/mark.js` draws the icon from the company's initials, as an SVG and as PNGs, with no browser and no font, and a social card with the name.
- **Lists.** Offers as cards, numbered ruled columns or numbered rows. Case studies with the figure first, the first one large with its figures, or as a table. The method as steps, a timeline, or beside its heading. Articles as cards, ruled entries or a list.
- **Five layouts of an inside page,** from one function that every kind of page goes through: centred; split, with the form or the page's call beside the words; figures, with the questions beside the words; journal, with a date line, a list of the page's parts and more reading; evidence, with a customer's words under the opening and more case studies. Title, description, body, questions and schema data are the same in every direction; a page may give one direction an eyebrow, a headline or a lead of its own.
- The order of home sections taken from the direction, and a building block for each of the sixteen home section types the brief format names.
- The sample's three directions build to three first screens, three arrangements of each list and three layouts of an inside page, each with a headline of its own, and all pass the check.

What the full template set would still take:

1. **Recipes.** The table's five starting recipes are not read. The generator builds whatever settings a direction holds; it does not start a direction from a recipe or check a recipe's `needs` (for example three recent articles for the journal).
2. **Articles.** A single article has one reading layout in every direction. Only its header, type and colours change.
3. **Fidelity to the mockups.** The masthead, the front page with its "more reading" list, numbered rows, the case table and the result as large figures are here. Not here: a drawing made by the generator (the copy must name a picture), a result drawn as bars, filter chips on the case list, and a second link in the header such as a client login.
4. **Pictures.** The "kind of picture" setting picks no picture: a block shows the image the content names, or none.
5. **The sample round.** Here (see "The round of sample first screens"), but not as the interview drew it: a sample is a whole draft of the home page, cut to its first screen, so no second way to build is needed, and a round shows each direction and four contrasts (seven samples for three directions), not twelve, so that each of up to four people can react to every one.
6. **Styles for one direction only.** Every page carries the styles of every arrangement, 28 KB before compression, though it uses one of each. Leaving out what a direction does not use is not built.

## Assumptions

Where the project's notes on the reference sites were silent, or showed a fault not to copy, this is what was chosen:

- **Addresses** always end in a slash and are files named `index.html`. The reference mixes both forms.
- **Hosting files.** `_headers`, `_redirects` and the Worker config follow Cloudflare's conventions as I know them; none was tried against Cloudflare. Strict transport security covers the site's own host only; `security.hsts_include_subdomains` in `site.json` extends it to a client's other subdomains, for a year.
- **Consent** asks visitors in Europe and loads tags elsewhere unless Global Privacy Control is on, as the reference does. The footer's privacy-choices control is on every page of a site that sets a tracking tag, and on none of a site that sets none: there is then nothing to choose. Europe is guessed from the browser's time zone; a zone that names no place is asked too. `site.json` can ask everyone instead. A choice made on the site outranks the browser's signal. Declining after accepting stops tags from the next page on, not ones already running. On a site as it comes, a yes in the gate is also the yes for a visitor's campaign tags, and the panel says so (see "Campaign tags" above). A tag that reports to a host other than its own is blocked by the security header until that host is added by hand. This is not legal advice.
- **Fonts** are system font stacks. No font is fetched from another host; self-hosted fonts are not built yet.
- **Styles** are in the page (28 KB before compression) until a site passes 40 pages, then one shared file. The security header allows that one style block by its hash.
- **Words the core writes** ("Skip to content", form labels, consent text) are English only.
- **Schema validity** means the graph's shape and wiring, as this repository's checker reads them. It is not Google's rich results test.
- **Dates.** A page's modified date is the `updated` line of its content file, which is required. Nothing is read from the file system or from git. A case study may also give `date`, the day it was first published, from the company's own records; its article data states it as `datePublished`. Without it the data states no publication date (never the `updated` day, which is when the page last changed), and the build notes the case study by name.
- **Images** are served as they are in `assets/`. The helper builds a source set from files named `<name>-640w.jpg`; nothing resizes or converts photographs.
- **Compression** in the local server is Brotli at level 5, a stand-in for what a host does.
- **The first image in a text** gets high priority if it comes within the first 1,500 characters, a guess at the first screen. The check catches the case where the guess is wrong.
- **Only the first reference site**, provalytics.com, was in the project's notes when this was built. The second could not be reached, so nothing here is modelled on it.

## Not here yet

No deploy, no CI workflow, no CMS or editor, no site search, no multi-language sites, no image pipeline, no email provider behind the lead store's mail interface, no CRM adapter, and no way to take articles from another system but Yomli, whose articles come in as a file by command (see "Articles from Yomli"); the rest are Markdown files in the site's folder. Social images are not made at build time; `npm run assets` draws them and they are committed. The build notes an article that has none of its own and the check fails on it; neither can tell an image that is out of date from one that is not.
